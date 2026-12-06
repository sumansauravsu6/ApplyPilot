import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PORT = Number(process.env.CDP_PORT || 9333);
const CORE = readFileSync(new URL('./vendor/core.js', import.meta.url), 'utf8');
const BROWSERS = {
  chrome: ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'],
  edge: ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'],
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const http = async (path, method = 'GET') => {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
};

export async function isUp() {
  try { await http('/json/version'); return true; } catch { return false; }
}

// Chrome ignores --remote-debugging-port on the everyday profile, so this uses its own profile (logins persist there).
export async function launch(browser = 'chrome', url = 'about:blank') {
  if (await isUp()) return { status: 'already_running', ...(await http('/json/version')) };
  const exe = (BROWSERS[browser] || []).find(existsSync);
  if (!exe) throw new Error(`${browser} not found`);
  const profile = join(process.env.LOCALAPPDATA || '.', `autoforms-cdp-${browser}`);
  // Keep timers and rendering at full speed when the window is in the background or covered.
  const noThrottle = ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'];
  spawn(exe, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', ...(FOREGROUND ? [] : ['--start-minimized']), ...noThrottle, url],
    { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 50 && !(await isUp()); i++) await sleep(200);
  return { status: 'launched', profile, ...(await http('/json/version')) };
}

export async function tabs() {
  return (await http('/json/list')).filter((t) => t.type === 'page').map(({ id, title, url }) => ({ id, title, url }));
}

// /json/new, /json/activate and Page.bringToFront raise the browser window over the user's work, so tabs are
// created in the background and stay there; set AUTOFORMS_FOREGROUND=1 to bring them to the front instead.
const FOREGROUND = process.env.AUTOFORMS_FOREGROUND === '1';

export async function newTab(url = 'about:blank') {
  if (FOREGROUND) return (await http(`/json/new?${encodeURI(url)}`, 'PUT')).id;
  const { webSocketDebuggerUrl } = await http('/json/version');
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  try {
    return await new Promise((r, j) => {
      ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) d.error ? j(new Error(d.error.message)) : r(d.result.targetId); };
      ws.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url, background: true } }));
    });
  } finally { ws.close(); }
}

export const activate = (id) => (FOREGROUND ? fetch(`http://127.0.0.1:${PORT}/json/activate/${id}`) : Promise.resolve());

class Session {
  constructor(ws, tab) {
    this.ws = ws; this.tab = tab; this.seq = 0; this.pending = new Map(); this.listeners = new Set();
    this.worldId = null; // isolated world holding FormTools for the current document
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.method) {
        if (m.method === 'Page.frameNavigated' && !m.params.frame.parentId) this.worldId = null;
        for (const l of this.listeners) l(m);
        return;
      }
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    });
    ws.addEventListener('close', () => { for (const p of this.pending.values()) p.reject(new Error('Inspected target navigated or closed')); this.pending.clear(); });
  }
  get open() { return this.ws.readyState === WebSocket.OPEN; }
  send(method, params = {}) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  waitFor(method, test = () => true, ms = 30000) {
    return new Promise((resolve) => {
      const done = (v) => { clearTimeout(timer); this.listeners.delete(fn); resolve(v); };
      const fn = (m) => { if (m.method === method && test(m.params)) done(m.params); };
      const timer = setTimeout(() => done(null), ms);
      this.listeners.add(fn);
    });
  }
  close() { this.ws.close(); }
}

export async function connect(tabId) {
  const list = await http('/json/list');
  const pages = list.filter((t) => t.type === 'page');
  const tab = tabId ? pages.find((t) => t.id === tabId) : pages.find((t) => !t.url.startsWith('devtools://')) || pages[0];
  if (!tab) throw new Error(tabId ? `no tab ${tabId}` : 'no open tab');
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  const s = new Session(ws, { id: tab.id, title: tab.title, url: tab.url });
  await s.send('Page.enable'); // page lifecycle events only; nothing is exposed to page scripts
  return s;
}

// Long-lived sessions for the MCP server: one connection per tab, reused across tool calls.
const sessions = new Map();
export async function session(tabId) {
  const cached = tabId && sessions.get(tabId);
  if (cached?.open) return cached;
  const s = await connect(tabId);
  // A background tab then behaves as focused: real mouse/key events and screenshots work without raising the window.
  await s.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  sessions.set(s.tab.id, s);
  return s;
}

// Runs in an isolated world, like an extension content script: page scripts can't see FormTools, and
// Runtime.enable is never called, so the page gets no console-binding side effects to detect.
// The engine is loaded once per document and reused until the main frame navigates.
async function world(s) {
  if (s.worldId) return s.worldId;
  const { frameTree } = await s.send('Page.getFrameTree');
  const { executionContextId } = await s.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'autoforms', grantUniveralAccess: false });
  const r = await s.send('Runtime.evaluate', { expression: CORE, contextId: executionContextId, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return (s.worldId = executionContextId);
}

export async function evaluate(s, expression, { isolated = true } = {}) {
  for (let attempt = 0; ; attempt++) {
    const contextId = isolated ? await world(s) : undefined;
    try {
      const r = await s.send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    } catch (e) {
      // The cached world belonged to a document that is gone (e.g. a navigation we didn't see): rebuild once.
      if (isolated && attempt === 0 && /Cannot find context/i.test(e.message)) { s.worldId = null; continue; }
      throw e;
    }
  }
}

export async function formTools(s, call) {
  try {
    return await evaluate(s, `(async () => ${call})()`);
  } catch (e) {
    // A submit that loads a new page destroys the world the call was running in.
    if (!/navigated|context was destroyed|Cannot find context/i.test(e.message)) throw e;
    s.worldId = null;
    for (let i = 0; i < 100; i++) {
      await sleep(100);
      if ((await evaluate(s, 'document.readyState', { isolated: false }).catch(() => '')) === 'complete') break;
    }
    return { status: 'navigated', url: await evaluate(s, 'location.href', { isolated: false }).catch(() => undefined) };
  }
}

export async function navigate(s, url) {
  const loaded = s.waitFor('Page.loadEventFired');
  const { loaderId, errorText } = await s.send('Page.navigate', { url });
  if (errorText) throw new Error(`navigation failed: ${errorText}`);
  if (loaderId) await loaded; // same-document navigations (hash changes) fire no load event
  s.worldId = null;
  return { url: await evaluate(s, 'location.href', { isolated: false }), title: await evaluate(s, 'document.title', { isolated: false }) };
}

// Real (trusted) input: Input.dispatch* events arrive with isTrusted = true, like a person's mouse and keyboard.
// Finds the target by CSS selector, or by visible text / aria-label when `text` is given.
async function centerOf(s, { selector, text }) {
  const find = selector
    ? `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })`
    : `(() => { const want = ${JSON.stringify((text || '').trim().toLowerCase())};
        const all = [...document.querySelectorAll('a,button,[role=button],[role=option],[role=radio],[role=checkbox],[role=tab],[role=menuitem],label,li,input[type=submit],input[type=button],summary,span,div')];
        const name = (e) => (e.getAttribute('aria-label') || e.innerText || e.value || '').trim().toLowerCase();
        const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        return all.find((e) => vis(e) && name(e) === want) || all.find((e) => vis(e) && name(e).includes(want) && e.children.length === 0); })()`;
  const box = await evaluate(s, `(() => { const e = ${find}; if (!e) return null; e.scrollIntoView({ block: 'center', inline: 'center' });
    const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, tag: e.tagName, label: (e.innerText || e.value || e.getAttribute('aria-label') || '').trim().slice(0, 80) }; })()`);
  if (!box) throw new Error(`no visible element for ${selector ? `selector ${selector}` : `text "${text}"`}`);
  return box;
}

export async function realClick(s, target) {
  if (FOREGROUND) await s.send('Page.bringToFront');
  const { x, y, tag, label } = await centerOf(s, target);
  const base = { x, y, button: 'left', clickCount: 1 };
  await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 30, y: y - 12 });
  await sleep(40);
  await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
  await sleep(60);
  await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
  return { status: 'clicked', tag, label };
}

const key = (s, type, k, code, vk, modifiers = 0) => s.send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, modifiers });

export async function typeText(s, target, text, { clear = true } = {}) {
  await realClick(s, target);
  if (clear) {
    await s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
    await key(s, 'keyUp', 'a', 'KeyA', 65, 2);
    await key(s, 'keyDown', 'Backspace', 'Backspace', 8); await key(s, 'keyUp', 'Backspace', 'Backspace', 8);
  }
  for (const ch of text) {
    // Pages that listen for keydown/keyup (type-aheads) read keyCode/code, so send them like a real keyboard does.
    const up = ch.toUpperCase();
    const vk = /[a-z0-9]/i.test(ch) ? up.charCodeAt(0) : ch === ' ' ? 32 : 0;
    const code = /[a-z]/i.test(ch) ? `Key${up}` : /\d/.test(ch) ? `Digit${ch}` : ch === ' ' ? 'Space' : '';
    const ev = { key: ch, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: ch !== ch.toLowerCase() ? 8 : 0 };
    await s.send('Input.dispatchKeyEvent', { type: 'keyDown', ...ev, text: ch, unmodifiedText: ch });
    await s.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev });
    await sleep(15 + Math.random() * 35);
  }
  const value = await evaluate(s, `document.activeElement && ('value' in document.activeElement ? document.activeElement.value : document.activeElement.innerText)`);
  return { status: 'typed', value };
}

export async function pressKey(s, k) {
  const keys = { Enter: ['Enter', 13], Tab: ['Tab', 9], Escape: ['Escape', 27], ArrowDown: ['ArrowDown', 40], ArrowUp: ['ArrowUp', 38], Backspace: ['Backspace', 8] };
  const [code, vk] = keys[k] || [k, 0];
  if (FOREGROUND) await s.send('Page.bringToFront');
  await s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(k === 'Enter' ? { text: '\r' } : {}) });
  await s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
  return { status: 'pressed', key: k };
}

export async function screenshot(s) {
  const { data } = await s.send('Page.captureScreenshot', { format: 'jpeg', quality: 70 });
  return data;
}

export const signals = (s) => evaluate(s, `({
  webdriver: navigator.webdriver,
  userAgent: navigator.userAgent,
  brands: (navigator.userAgentData?.brands || []).map((b) => b.brand).join(', '),
  plugins: navigator.plugins.length,
  languages: navigator.languages.join(','),
  formToolsVisibleToPage: typeof window.FormTools !== 'undefined',
})`, { isolated: false });
