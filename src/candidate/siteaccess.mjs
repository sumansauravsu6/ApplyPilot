import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { homePath } from '../config.mjs';
import { audit } from '../store.mjs';

// Getting past a career site's sign-in without the person: "Sign in with Google" with the Google account already
// signed in to ApplyPilot's Chrome, and site accounts (Workday, Oracle, iCIMS, SuccessFactors…) created with a strong
// password that ApplyPilot keeps on this computer and types itself. The password never goes to the AI model: the
// tool only says how many fields it filled. Phone codes, CAPTCHAs and Google's own "verify it's you" stay with the
// person; those are the only things that need them.

const VAULT = () => homePath('vault', 'site-accounts.json');
const load = () => (existsSync(VAULT()) ? JSON.parse(readFileSync(VAULT(), 'utf8')) : {});
function save(v) {
  mkdirSync(dirname(VAULT()), { recursive: true });
  writeFileSync(`${VAULT()}.tmp`, JSON.stringify(v, null, 2), { mode: 0o600 });
  renameSync(`${VAULT()}.tmp`, VAULT());
}

/** One account per site host (each Workday or Oracle tenant is its own site). */
export const siteOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };

/** A password most sites accept: 18+ characters with upper, lower, digit and symbol, no look-alikes. */
export function strongPassword() {
  const pick = (s) => s[randomInt(s.length)];
  const chars = [pick('ABCDEFGHJKLMNPQRSTUVWXYZ'), pick('abcdefghijkmnopqrstuvwxyz'), pick('23456789'), pick('!@#$%*?'),
    // Always 14 more (18 in all): no look-alike characters (l I O 0 o 1), so a person can read it off the screen.
    ...Array.from({ length: 14 }, () => pick('ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'))];
  for (let i = chars.length - 1; i > 0; i--) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}

/** The saved password for a site, or a new one (saved before it is typed, so it is never lost). */
export function sitePassword(site, { email, fresh = false } = {}) {
  const v = load(); const had = v[site];
  if (had && !fresh) return { password: had.password, created: false };
  const password = strongPassword();
  v[site] = { email: email || had?.email || '', password, createdAt: had?.createdAt || new Date().toISOString(), ...(had && { changedAt: new Date().toISOString() }) };
  save(v);
  audit(had ? 'site_password_reset' : 'site_account_created', { site });
  return { password, created: true };
}
export const siteAccounts = () => Object.entries(load()).map(([site, a]) => ({ site, email: a.email, createdAt: a.createdAt, changedAt: a.changedAt || null }));

/** Types the site's password into every visible password box (new account, sign-in, or "confirm password"). */
export async function fillPasswords(page, { email, fresh = false } = {}) {
  const url = await page.url().catch(() => '');
  const site = siteOf(url);
  if (!site) throw new Error('no page open');
  const n = await page.e.evaluate(page.s, `(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
    const boxes = [...document.querySelectorAll('input[type=password]')].filter(vis);
    boxes.forEach((e, i) => e.setAttribute('data-ap-pw', String(i)));
    return boxes.length;
  })()`, { isolated: false });
  if (!n) return { filled: 0, note: 'no password box on this page' };
  const { password, created } = sitePassword(site, { email, fresh });
  for (let i = 0; i < n; i++) await page.typeText({ selector: `[data-ap-pw="${i}"]` }, password);
  return { filled: n, site, account: created ? 'new password made and saved for this site' : 'the password saved for this site', next: created ? 'finish creating the account (submit), then check email with email_code if the site sends a code or link' : 'sign in' };
}

// ---------- Sign in with Google ----------
const GOOGLE = /accounts\.google\.com/;
const STEP = `(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const text = document.body?.innerText || '';
  const buttons = [...document.querySelectorAll('button,[role=button],[role=link],a,li,div[data-identifier],div[data-email]')].filter(vis).map((e) => (e.getAttribute('data-identifier') || e.getAttribute('data-email') || e.innerText || '').trim()).filter((t) => t && t.length < 80);
  return { url: location.href, password: !![...document.querySelectorAll('input[type=password]')].find(vis), phone: /verify it.?s you|2-step|2‑step|confirm it.?s you|check your phone|security key|enter the code/i.test(text), captcha: /captcha|i.?m not a robot|type the text/i.test(text), buttons: [...new Set(buttons)].slice(0, 40) };
})()`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function pages(page) { return (await (await fetch(`http://127.0.0.1:${page.e.PORT}/json/list`)).json()).filter((t) => t.type === 'page'); }

/**
 * Clicks the site's Google button, then steps through Google's screens in the popup or the same tab: picks the
 * candidate's account, presses Continue / Allow. Returns signed_in, needs_person (password, phone, CAPTCHA) or
 * not_found.
 */
export async function googleSignIn(page, { email = '' } = {}) {
  const before = new Set((await pages(page)).map((t) => t.id));
  let clicked = '';
  for (const text of ['Sign in with Google', 'Continue with Google', 'Sign up with Google', 'Log in with Google', 'Login with Google', 'Apply with Google', 'Google']) {
    try { await page.realClick({ text }); clicked = text; break; } catch { /* try the next wording */ }
  }
  if (!clicked) { try { await page.realClick({ selector: 'iframe[src*="accounts.google.com/gsi"], div[id^="g_id_signin"], .g_id_signin, [data-provider="google"], [aria-label*="Google" i]' }); clicked = 'Google button'; } catch { /* none */ } }
  if (!clicked) return { status: 'not_found', note: 'no Google sign-in button on this page' };

  // Google opens in a popup or takes over this tab.
  let s = null; let popup = false;
  for (let i = 0; i < 20 && !s; i++) {
    await sleep(500);
    const fresh = (await pages(page)).find((t) => !before.has(t.id) && GOOGLE.test(t.url));
    if (fresh) { s = await page.e.session(fresh.id); popup = true; break; }
    if (GOOGLE.test(await page.url().catch(() => ''))) s = page.s;
  }
  if (!s) return { status: 'signed_in', note: 'the site signed in without asking Google again (or the button did nothing): read the page to check' };

  const lower = email.toLowerCase();
  for (let step = 0; step < 8; step++) {
    await sleep(1200);
    let st;
    try { st = await page.e.evaluate(s, STEP, { isolated: false }); } catch { break; } // popup closed: done
    if (!GOOGLE.test(st.url)) break;
    if (st.password || st.phone || st.captcha) {
      audit('google_signin_needs_person', { why: st.password ? 'password' : st.phone ? 'phone' : 'captcha' });
      return { status: 'needs_person', ask: st.password ? 'Google wants your Google password in the ApplyPilot Chrome window (one time; it stays signed in after).' : st.phone ? 'Google wants to confirm it is you (phone prompt or code) in the ApplyPilot Chrome window.' : 'Google shows a CAPTCHA in the ApplyPilot Chrome window.' };
    }
    const choice = st.buttons.find((b) => lower && b.toLowerCase().includes(lower))
      || st.buttons.find((b) => /^(continue|allow|confirm|i understand|accept|next|yes)$/i.test(b))
      || st.buttons.find((b) => /@/.test(b) && !/use another/i.test(b));
    if (!choice) {
      if (st.buttons.some((b) => /use another account|add account/i.test(b))) return { status: 'needs_person', ask: `Sign in to Google${email ? ` as ${email}` : ''} once in the ApplyPilot Chrome window; after that ApplyPilot signs in to sites with it.` };
      break;
    }
    await page.e.realClick(s, { text: choice }).catch(() => {});
  }
  if (!popup) for (let i = 0; i < 10 && GOOGLE.test(await page.url().catch(() => '')); i++) await sleep(800);
  audit('google_signin', { site: siteOf(await page.url().catch(() => '')) });
  return { status: 'signed_in', note: 'read the page (or read_fields) to check you are signed in and continue to the form' };
}
