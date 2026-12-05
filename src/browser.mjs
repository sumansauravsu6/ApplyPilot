import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { config } from './config.mjs';
import { db } from './store.mjs';

// Thin adapter over the AutoForms CDP engine (autoforms-cdp/cdp.mjs). AutoForms turns each page's forms
// and result lists into typed tools; this file adds what a job-application harness needs on top:
// a dedicated tab per task and resume upload into <input type=file>, which AutoForms skips on purpose.
let enginePromise;
export function engine() {
  return (enginePromise ||= (async () => {
    const file = join(config().autoforms.path, 'cdp.mjs');
    if (!existsSync(file)) throw new Error(`AutoForms CDP engine not found at ${file}. Set autoforms.path in applypilot.config.json or AUTOFORMS_CDP_PATH.`);
    return import(pathToFileURL(file).href);
  })());
}

export async function openTab(url = 'about:blank') {
  const e = await engine();
  await e.launch(config().autoforms.browser);
  const tabId = await e.newTab('about:blank');
  const s = await e.session(tabId);
  // "Watch it work": the automation window comes up and each new tab is shown, so the person sees every step.
  if (watching()) await showTab(s).catch(() => {});
  if (url !== 'about:blank') await e.navigate(s, url);
  return new Page(e, s);
}

// Work tabs, as in the person's AutoForms scripts: one tab per kind of work ("search", "apply") that is opened once and
// then navigated from job to job, instead of a tab opened and closed for every page. A lane busy with another task
// gets a temporary tab; a tab that must stay for the person (CAPTCHA, password) is handed over with keep().
const lanes = new Map();
export async function workTab(lane, url = 'about:blank') {
  const e = await engine();
  await e.launch(config().autoforms.browser);
  const open = new Set((await (await fetch(`http://127.0.0.1:${e.PORT}/json/list`)).json()).filter((t) => t.type === 'page').map((t) => t.id));
  let l = lanes.get(lane);
  if (l && !open.has(l.id)) { lanes.delete(lane); l = null; } // the person closed it
  if (l?.busy) { const p = await openTab(url); return p; }
  if (!l) { l = { id: await e.newTab('about:blank'), busy: false }; lanes.set(lane, l); }
  l.busy = true;
  const s = await e.session(l.id);
  if (watching()) await showTab(s).catch(() => {});
  if (url !== 'about:blank') await e.navigate(s, url);
  const page = new Page(e, s);
  page.lane = lane;
  return page;
}

/**
 * Takes back a tab that was left open for the person (an application waiting on their answers), so the work goes
 * on in the form as it was filled. Null when the tab is gone (closed, or the browser was restarted).
 */
export async function adoptTab(tabId) {
  if (!tabId) return null;
  const e = await engine();
  if (!(await e.isUp())) return null;
  const open = (await (await fetch(`http://127.0.0.1:${e.PORT}/json/list`)).json()).some((t) => t.type === 'page' && t.id === tabId);
  if (!open) return null;
  const s = await e.session(tabId);
  if (watching()) await showTab(s).catch(() => {});
  return new Page(e, s);
}

// By default the automation browser stays minimized (the person works on the same PC). Watch mode shows it.
export function watching() { return Boolean(db.settings.get('browser-view')?.watch); }
async function showTab(s) {
  const { windowId } = await s.send('Browser.getWindowForTarget');
  await s.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
  await s.send('Page.bringToFront');
}
/** Turns watch mode on (window restored, the working tab in front) or off (window minimized again). */
export async function setWatching(watch) {
  db.settings.put({ id: 'browser-view', watch: Boolean(watch) });
  const e = await engine();
  if (!(await e.isUp())) return { watch: Boolean(watch) };
  const pages = (await (await fetch(`http://127.0.0.1:${e.PORT}/json/list`)).json()).filter((t) => t.type === 'page');
  if (pages.length) {
    const s = await e.session(pages[0].id);
    const { windowId } = await s.send('Browser.getWindowForTarget');
    await s.send('Browser.setWindowBounds', { windowId, bounds: { windowState: watch ? 'normal' : 'minimized' } });
    if (watch) await s.send('Page.bringToFront').catch(() => {});
  }
  return { watch: Boolean(watch) };
}

export class Page {
  constructor(e, s) { this.e = e; this.s = s; }
  get id() { return this.s.tab.id; }
  goto(url) { return this.e.navigate(this.s, url); }
  tools() { return this.e.formTools(this.s, 'FormTools.scan()'); }
  fill(tool, args, submit = false) {
    return this.e.formTools(this.s, `FormTools.execute(${JSON.stringify(tool)}, ${JSON.stringify(args)}, ${JSON.stringify({ submit })})`);
  }
  read(maxChars = 6000) { return this.e.formTools(this.s, `FormTools.readPage(${Number(maxChars)})`); }
  items(maxItems = 30, loadAll = false) {
    return this.e.formTools(this.s, `FormTools.items(${Number(maxItems)}, ${!!loadAll})`);
  }
  click(text) { return this.e.formTools(this.s, `FormTools.click(${JSON.stringify(text)})`); }
  realClick(target) { return this.e.realClick(this.s, target); }
  typeText(target, text) { return this.e.typeText(this.s, target, text); }
  url() { return this.e.evaluate(this.s, 'location.href', { isolated: false }); }

  /** List file inputs (label + accept) so the agent can pick the resume/cover-letter slot. */
  async fileInputs() {
    return this.e.evaluate(this.s, `[...document.querySelectorAll('input[type=file]')].map((el, i) => ({
      index: i, name: el.name || el.id || '', accept: el.accept || '',
      label: (el.labels?.[0]?.innerText || el.getAttribute('aria-label') || el.closest('[class*=field],[class*=upload],div')?.innerText || '').trim().slice(0, 120),
      hasFile: el.files?.length > 0 }))`);
  }

  /** Set a local file on the Nth file input via DOM.setFileInputFiles (fires input/change like a real pick). */
  async upload(filePath, index = 0) {
    const abs = resolve(filePath);
    if (!existsSync(abs)) throw new Error(`file not found: ${abs}`);
    const { root } = await this.s.send('DOM.getDocument', { depth: -1, pierce: true });
    const { nodeIds } = await this.s.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'input[type=file]' });
    if (!nodeIds.length) throw new Error('no file input on this page');
    const nodeId = nodeIds[Math.min(index, nodeIds.length - 1)];
    await this.s.send('DOM.setFileInputFiles', { files: [abs], nodeId });
    return { status: 'uploaded', file: abs, input: index };
  }

  async close() {
    // A work tab stays open for the next job, like the person's scripts navigating one tab from search to search.
    if (this.lane) { const l = lanes.get(this.lane); if (l?.id === this.id) l.busy = false; return; }
    if (this.kept) return;
    const e = await engine();
    this.s.close();
    await fetch(`http://127.0.0.1:${e.PORT}/json/close/${this.id}`).catch(() => {});
  }

  /** Leaves this tab open for the person (a CAPTCHA, password or code to finish); the lane gets a new tab next time. */
  keep() {
    if (this.lane) { const l = lanes.get(this.lane); if (l?.id === this.id) lanes.delete(this.lane); this.lane = null; }
    this.kept = true;
  }
}

/**
 * Shows a page in a normal, visible window of the ApplyPilot browser profile, for the one-time sign-ins the person
 * does themselves (Google, job portals). Chrome hands the URL to the running instance, which opens a new window.
 */
export async function showWindow(url) {
  const e = await engine();
  const browser = config().autoforms.browser || 'chrome';
  await e.launch(browser);
  const exe = { chrome: ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'], edge: ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'] }[browser]?.find(existsSync);
  if (!exe) throw new Error(`${browser} not found`);
  const { spawn } = await import('node:child_process');
  spawn(exe, [`--user-data-dir=${join(process.env.LOCALAPPDATA || '.', `autoforms-cdp-${browser}`)}`, '--new-window', url], { detached: true, stdio: 'ignore' }).unref();
  return { status: 'opened', url };
}
