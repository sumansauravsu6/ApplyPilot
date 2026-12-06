import { createHash } from 'node:crypto';
import { showWindow, workTab } from './browser.mjs';
import * as gmail from './gmail.mjs';
import { audit, db } from './store.mjs';

// Gmail read in ApplyPilot's own browser, the way a person would: open Gmail (already signed in there), search, read.
// No Google Cloud setup. Only with the person's permission, asked once. For job updates it reads the inbox list
// (sender, subject, first lines) without opening anything, so nothing is marked read; for a verification code or
// link during an application it opens that one email. It never sends, deletes, archives or changes mail.
//
// When the Gmail API is connected (Google Cloud client), that is used instead: it works with the browser closed.

const KEY = 'mail-browser';
const BASE = 'https://mail.google.com/mail/u/0/';
const state = () => db.settings.get(KEY) || {};

/** { allowed: true | false | null (not asked yet), mailbox, lastSyncAt, lastResult } */
export function status() {
  const s = state();
  return { allowed: s.allowed ?? null, mailbox: s.mailbox || null, lastSyncAt: s.lastSyncAt || null, lastResult: s.lastResult || null, lastError: s.lastError || null };
}
export function setAllowed(allow) {
  db.settings.put({ id: KEY, allowed: Boolean(allow), decidedAt: new Date().toISOString() });
  audit(allow ? 'mail_browser_allowed' : 'mail_browser_declined', {});
  return status();
}
const allowed = () => state().allowed === true;

/** How mail is read now: 'api' (Google Cloud), 'browser' (permission given), or null. */
export function via() { return gmail.status().connected ? 'api' : allowed() ? 'browser' : null; }
/** Gmail status for the app: the API's, plus the browser way. `checking` is true when either can read mail. */
export function mailStatus() {
  const g = gmail.status(); const b = status();
  return { ...g, browser: b, via: via(), checking: g.connected || b.allowed === true, lastSyncAt: g.connected ? g.lastSyncAt : b.lastSyncAt, lastResult: g.connected ? g.lastResult : b.lastResult };
}

// ---------- the Gmail page ----------
// Gmail's own markup (stable for years): list rows tr.zA, sender span[email], subject .bog, first lines .y2,
// time td.xW span[title], thread id [data-legacy-thread-id]; an open email's text is .a3s.
const READ_LIST = (max) => `(() => {
  if (location.hostname !== 'mail.google.com') return { state: 'signed_out' };
  const main = document.querySelector('div[role=main]');
  if (!main) return { state: 'loading' };
  const shown = (el) => el && el.offsetParent !== null;
  const rows = [...main.querySelectorAll('tr.zA')].filter(shown);
  const mailbox = (document.title.match(/[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+/) || [])[0] || null;
  const empty = !rows.length && [...main.querySelectorAll('td.TC, .TC')].some((x) => shown(x) && x.innerText.trim());
  const when = (t) => { const d = t ? new Date(t) : null; return d && !isNaN(d) ? d.toISOString() : null; };
  return {
    state: rows.length ? 'ok' : empty ? 'empty' : 'loading', mailbox,
    rows: rows.slice(0, ${Number(max)}).map((r) => {
      const who = r.querySelector('span[email]');
      const tid = r.querySelector('[data-legacy-thread-id]')?.getAttribute('data-legacy-thread-id') || (r.querySelector('[data-thread-id]')?.getAttribute('data-thread-id') || '').replace(/^#?thread-f:/, '');
      return {
        thread: tid, unread: r.classList.contains('zE'),
        from: who ? (who.getAttribute('name') || who.innerText) + ' <' + who.getAttribute('email') + '>' : '',
        subject: (r.querySelector('.bog')?.innerText || '').trim(),
        snippet: (r.querySelector('.y2')?.innerText || '').replace(/^\\s*[-\\u2013]\\s*/, '').trim(),
        date: when(r.querySelector('td.xW span[title], .xW span[title]')?.getAttribute('title')),
      };
    }),
  };
})()`;
const READ_OPEN = `(() => {
  const bodies = [...document.querySelectorAll('.a3s')].filter((el) => el.offsetParent !== null && el.innerText.trim());
  const last = bodies[bodies.length - 1];
  if (!last) return { state: location.hostname === 'mail.google.com' ? 'loading' : 'signed_out' };
  return { state: 'ok', subject: document.querySelector('h2.hP')?.innerText || '', text: last.innerText.slice(0, 6000), html: last.innerHTML.slice(0, 60000) };
})()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function poll(page, expr, ms = 25e3) {
  const t0 = Date.now(); let r;
  for (;;) {
    r = await page.e.evaluate(page.s, expr, { isolated: false }).catch(() => ({ state: 'loading' }));
    if (r?.state !== 'loading' || Date.now() - t0 > ms) return r;
    await sleep(700);
  }
}
const SIGNED_OUT = 'ApplyPilot\'s browser is not signed in to Gmail. A window opened: sign in to your Gmail there once, then try again.';

/** Opens Gmail on a search and reads the result list (newest first). Fresh load each time, so no old rows linger. */
async function search(q, { max = 50 } = {}) {
  const page = await workTab('mail');
  try {
    await page.goto('about:blank');
    await page.goto(`${BASE}#search/${encodeURIComponent(q)}`);
    const r = await poll(page, READ_LIST(max));
    if (r?.state === 'signed_out') { showWindow('https://mail.google.com/').catch(() => {}); throw new Error(SIGNED_OUT); }
    if (!r || r.state === 'loading') throw new Error('Gmail did not finish loading in ApplyPilot\'s browser; try again in a minute');
    if (r.mailbox && r.mailbox !== state().mailbox) db.settings.put({ id: KEY, mailbox: r.mailbox });
    return { page, rows: r.rows || [], mailbox: r.mailbox };
  } catch (e) { await page.close(); throw e; }
}
async function openThread(page, thread) {
  await page.goto('about:blank');
  await page.goto(`${BASE}#all/${thread}`);
  const r = await poll(page, READ_OPEN, 20e3);
  return r?.state === 'ok' ? r : null;
}
const fresh = (row, minutes) => !row.date || Date.now() - Date.parse(row.date) <= minutes * 60e3;

/** The newest verification code a site emailed in the last `minutes`, read in the browser. */
export async function browserCode({ from = '', minutes = 15 } = {}) {
  const { page, rows } = await search(gmail.CODE_QUERY(from), { max: 5 });
  try {
    for (const row of rows.filter((x) => fresh(x, minutes))) {
      let code = gmail.pickCode(`${row.subject} ${row.snippet}`);
      if (!code && row.thread) code = gmail.pickCode((await openThread(page, row.thread))?.text);
      if (code) { audit('gmail_code_read', { from: row.from, via: 'browser' }); return { status: 'found', code, from: row.from, subject: row.subject }; }
    }
    return { status: 'not_found', hint: 'wait a few seconds and try once more, then ask_human' };
  } finally { await page.close(); }
}
/** The link in the newest verify / activate / reset / sign-in email from a site, read in the browser. */
export async function browserLink({ from = '', minutes = 30 } = {}) {
  const { page, rows } = await search(gmail.LINK_QUERY(from), { max: 5 });
  try {
    for (const row of rows.filter((x) => fresh(x, minutes) && x.thread)) {
      const link = gmail.pickLink((await openThread(page, row.thread))?.html);
      if (link) { audit('gmail_link_read', { from: row.from, via: 'browser' }); return { status: 'found', link, from: row.from, subject: row.subject }; }
    }
    return { status: 'not_found' };
  } finally { await page.close(); }
}

// A thread's newest message shows in the list, so a reply in the same thread (an interview invite after
// "we received your application") gets its own id: thread plus a hash of what the row shows.
export const rowId = (row) => `w_${row.thread || 'x'}_${createHash('sha1').update(`${row.subject}|${row.snippet}|${row.date || ''}`).digest('hex').slice(0, 10)}`;

/** Job updates from the inbox list (nothing is opened or marked read): new ones are sorted and applied. */
export async function browserSync({ days = 30, max = 40 } = {}) {
  try {
    const { page, rows } = await search(gmail.SEARCH(days), { max: 50 });
    await page.close();
    const news = rows.map((r) => ({ ...r, id: rowId(r) })).filter((r) => !db.emails.get(r.id)).slice(0, max)
      .map((r) => ({ id: r.id, threadId: r.thread, from: r.from, subject: r.subject, date: r.date || new Date().toISOString(), snippet: r.snippet, body: r.snippet }));
    const updated = news.length ? await gmail.classifyAndApply(news) : 0;
    const lastResult = { fetched: news.length, updated };
    db.settings.put({ id: KEY, lastSyncAt: new Date().toISOString(), lastResult, lastError: null });
    audit('gmail_sync', { ...lastResult, via: 'browser' });
    return lastResult;
  } catch (e) {
    db.settings.put({ id: KEY, lastError: e.message, lastSyncAt: new Date().toISOString() });
    throw e;
  }
}

// ---------- what the rest of the app calls ----------
const NOT_SET = { status: 'gmail_not_connected', hint: 'ask_human for the code, and say that allowing ApplyPilot to check Gmail (Settings › Gmail) lets it read these itself' };
export async function latestCode(o) {
  const v = via();
  if (v === 'api') return gmail.latestCode(o);
  if (v === 'browser') return browserCode(o).catch((e) => ({ status: 'gmail_not_connected', hint: `${e.message}; ask_human for the code` }));
  return NOT_SET;
}
export async function latestLink(o) {
  const v = via();
  if (v === 'api') return gmail.latestLink(o);
  if (v === 'browser') return browserLink(o).catch((e) => ({ status: 'gmail_not_connected', hint: `${e.message}; ask_human` }));
  return NOT_SET;
}
/** Check for job updates the best way available. */
export async function checkMail(o) {
  const v = via();
  if (v === 'api') return gmail.sync(o);
  if (v === 'browser') return browserSync(o);
  throw new Error('allow ApplyPilot to check your Gmail first (Settings › Gmail)');
}
export { search as searchMail };
