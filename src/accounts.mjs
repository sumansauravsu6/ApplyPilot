import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { config, sharedPath } from './config.mjs';

// Accounts for the local app: who is using ApplyPilot, each with their own data folder (profile, jobs,
// applications, Gmail token). The first account keeps the data that was already there, so nothing moves.
// Passwords are stored as scrypt hashes; sessions as hashes of a random token kept in an HttpOnly cookie.
// "Continue with Google" signs in with the Google identity and, in the same step, connects Gmail read-only.

const USERS = () => sharedPath('accounts', 'users.json');
const SESSIONS = () => sharedPath('accounts', 'sessions.json');
const SESSION_DAYS = 30;
export const COOKIE = 'ap_session';

const load = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {});
function save(f, data) {
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(`${f}.tmp`, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(`${f}.tmp`, f);
}
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const normEmail = (e) => String(e || '').trim().toLowerCase();
const publicUser = (u) => u && { id: u.id, email: u.email, name: u.name || '', owner: Boolean(u.owner), google: Boolean(u.googleSub) || u.authVia === 'google-oauth2', signIn: u.authVia || (u.googleSub ? 'google' : 'password'), hasPassword: Boolean(u.pass), createdAt: u.createdAt };

export const anyUsers = () => Object.keys(load(USERS())).length > 0;
export const listUsers = () => Object.values(load(USERS())).map(publicUser);
export const getUser = (id) => publicUser(load(USERS())[id]);
const byEmail = (email) => Object.values(load(USERS())).find((u) => u.email === normEmail(email));

/** Where this person's data lives. The owner (first account) keeps the base folder that existed before accounts. */
export function homeOf(id) {
  const u = load(USERS())[id];
  if (!u) throw new Error('no such account');
  return u.owner ? config().home : join(config().home, 'users', u.id);
}

function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return { salt, hash: scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex') };
}
function checkPassword(u, password) {
  if (!u?.pass) return false;
  const { hash } = hashPassword(password, u.pass.salt);
  return timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(u.pass.hash, 'hex'));
}
function validEmail(e) { if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error('enter a valid email address'); return e; }

function create({ email, name, password, googleSub, authSub, authVia }) {
  const users = load(USERS());
  const e = validEmail(normEmail(email));
  if (Object.values(users).some((u) => u.email === e)) throw new Error('an account with that email already exists; sign in instead');
  const id = `u_${randomBytes(6).toString('hex')}`;
  const owner = !Object.keys(users).length;
  users[id] = { id, email: e, name: String(name || '').trim().slice(0, 80), owner, createdAt: new Date().toISOString(), ...(password && { pass: hashPassword(password) }), ...(googleSub && { googleSub }), ...(authSub && { authSub, authVia }) };
  save(USERS(), users);
  mkdirSync(homeOf(id), { recursive: true });
  return users[id];
}

export function register({ email, name, password }) {
  if (String(password || '').length < 8) throw new Error('use a password of at least 8 characters');
  return publicUser(create({ email, name, password }));
}

// A small brake on password guessing: after 5 wrong tries an email waits a minute, then each further miss doubles it.
const misses = new Map();
export function login({ email, password }) {
  const e = normEmail(email);
  const m = misses.get(e);
  if (m && m.until > Date.now()) throw new Error(`too many tries; wait ${Math.ceil((m.until - Date.now()) / 1000)} seconds`);
  const u = byEmail(e);
  if (!u || !checkPassword(u, password)) {
    const n = (m?.n || 0) + 1;
    misses.set(e, { n, until: n >= 5 ? Date.now() + 60e3 * 2 ** (n - 5) : 0 });
    throw new Error(u && !u.pass ? 'this account signs in with Google' : 'wrong email or password');
  }
  misses.delete(e);
  return publicUser(u);
}

/** Google identity → the account with that Google id, else the one with that email (linked now), else a new one. */
export function fromGoogle({ sub, email, name }) {
  if (!sub || !email) throw new Error('Google did not share an email address');
  const users = load(USERS());
  let u = Object.values(users).find((x) => x.googleSub === sub) || Object.values(users).find((x) => x.email === normEmail(email));
  if (u && !u.googleSub) { u.googleSub = sub; u.name ||= name || ''; save(USERS(), users); }
  if (!u) u = create({ email, name, googleSub: sub });
  return publicUser(u);
}

/**
 * A sign-in through the hosted provider (Google, email, GitHub… via Auth0) → the account with that provider id,
 * else the one with that email when the provider has verified the email (linked now), else a new account.
 * An unverified email never links to an existing account: that would let anyone sign up as someone else.
 */
export function fromIdentity({ sub, email, emailVerified, name, via }) {
  if (!sub || !email) throw new Error('the sign-in did not share an email address');
  const users = load(USERS());
  let u = Object.values(users).find((x) => x.authSub === sub);
  if (!u) {
    const same = Object.values(users).find((x) => x.email === normEmail(email));
    if (same && !emailVerified) throw new Error(`an account with ${normEmail(email)} already exists; confirm your email address first (check your inbox), or sign in with Google`);
    if (same) { same.authSub = sub; same.authVia = via || ''; same.name ||= name || ''; save(USERS(), users); u = same; }
  }
  if (!u) u = create({ email, name, authSub: sub, authVia: via || '' });
  return publicUser(u);
}

export function changePassword(id, { current, next }) {
  const users = load(USERS()); const u = users[id];
  if (!u) throw new Error('no such account');
  if (u.pass && !checkPassword(u, current)) throw new Error('your current password is not right');
  if (String(next || '').length < 8) throw new Error('use a password of at least 8 characters');
  u.pass = hashPassword(next); save(USERS(), users);
  return publicUser(u);
}

// ---------- sessions ----------
export function startSession(userId) {
  const token = randomBytes(32).toString('base64url');
  const sessions = load(SESSIONS());
  const now = Date.now();
  for (const [k, s] of Object.entries(sessions)) if (s.expires < now) delete sessions[k];
  sessions[sha(token)] = { userId, created: new Date(now).toISOString(), expires: now + SESSION_DAYS * 864e5 };
  save(SESSIONS(), sessions);
  return { token, cookie: `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}` };
}
export function sessionUser(cookieHeader) {
  const token = String(cookieHeader || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === COOKIE)?.[1];
  if (!token) return null;
  const s = load(SESSIONS())[sha(token)];
  if (!s || s.expires < Date.now()) return null;
  return getUser(s.userId) ? { ...getUser(s.userId), token } : null;
}
// ---------- hand-off from the AI tool (MCP) to the dashboard ----------
// "Open my dashboard" from Claude Code / Copilot: a one-time link, good for two minutes, that becomes a normal
// session in the browser. Stored as a hash; used once, then gone.
const HANDOFFS = () => sharedPath('accounts', 'handoffs.json');
export function issueHandoff(userId) {
  if (!getUser(userId)) throw new Error('no such account');
  const token = randomBytes(24).toString('base64url');
  const all = load(HANDOFFS()); const now = Date.now();
  for (const [k, v] of Object.entries(all)) if (v.expires < now) delete all[k];
  all[sha(token)] = { userId, expires: now + 120e3 };
  save(HANDOFFS(), all);
  return token;
}
export function redeemHandoff(token) {
  const all = load(HANDOFFS()); const k = sha(token); const h = all[k];
  if (!h) return null;
  delete all[k]; save(HANDOFFS(), all);
  return h.expires >= Date.now() && getUser(h.userId) ? startSession(h.userId) : null;
}

export function endSession(token) {
  const sessions = load(SESSIONS());
  delete sessions[sha(token)];
  save(SESSIONS(), sessions);
  return { cookie: `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` };
}
