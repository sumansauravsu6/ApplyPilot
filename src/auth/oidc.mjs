import { createHash, createPublicKey, randomBytes, verify as verifySig } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { config } from '../config.mjs';

// Sign-in through a hosted identity provider (Auth0 by default): "Continue with Google", email and password, and any
// other provider switched on in its dashboard, on one screen the provider hosts. ApplyPilot runs on the person's own
// computer, so it is a public client: Authorization Code with PKCE and a 127.0.0.1 redirect, no client secret.
// The ID token's signature, issuer, audience, expiry and nonce are all checked before anyone is signed in.
//
// Settings, first found wins: AUTH0_DOMAIN / AUTH0_CLIENT_ID in the environment, "auth" in applypilot.config.json,
// then config/auth.json shipped with ApplyPilot (so people who install it sign in with no setup).
// Only public values: the domain and the client ID of a Native app; there is no secret.

const SHIPPED = new URL('../../config/auth.json', import.meta.url);
export function authConfig() {
  const shipped = existsSync(SHIPPED) ? JSON.parse(readFileSync(SHIPPED, 'utf8')) : {};
  const c = { ...shipped, ...(config().auth || {}) };
  const domain = String(process.env.AUTH0_DOMAIN || c.domain || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const clientId = process.env.AUTH0_CLIENT_ID || c.clientId || '';
  // APPLYPILOT_LOCAL_SIGNIN=1: local accounts only (offline, or a computer only one person uses).
  const off = /^(1|true|yes)$/i.test(process.env.APPLYPILOT_LOCAL_SIGNIN || '');
  return { domain, clientId, ready: !off && Boolean(domain && clientId), provider: c.provider || 'Auth0' };
}
export const ready = () => authConfig().ready;

const b64url = (b) => Buffer.from(b).toString('base64url');
const pending = new Map(); // state -> { verifier, nonce, redirectUri, at, next }
const PENDING_MS = 10 * 60e3;

/**
 * The URL that opens the provider's sign-in screen. `connection` jumps straight to one option (e.g.
 * "google-oauth2"); `signup` opens on the sign-up tab. `next` is carried back to the caller after sign-in.
 */
export function loginUrl(redirectUri, { connection, signup = false, next = '/' } = {}) {
  const c = authConfig();
  if (!c.ready) throw new Error('sign-in is not set up: add AUTH0_DOMAIN and AUTH0_CLIENT_ID');
  for (const [k, v] of pending) if (Date.now() - v.at > PENDING_MS) pending.delete(k);
  const verifier = b64url(randomBytes(32)); const state = b64url(randomBytes(16)); const nonce = b64url(randomBytes(16));
  pending.set(state, { verifier, nonce, redirectUri, at: Date.now(), next });
  const q = new URLSearchParams({
    response_type: 'code', client_id: c.clientId, redirect_uri: redirectUri, scope: 'openid profile email',
    state, nonce, code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
    ...(connection && { connection }), ...(signup && { screen_hint: 'signup' }),
  });
  return `https://${c.domain}/authorize?${q}`;
}

let jwks = null; let jwksAt = 0;
async function keyFor(kid) {
  const c = authConfig();
  const fresh = async () => { const r = await fetch(`https://${c.domain}/.well-known/jwks.json`); if (!r.ok) throw new Error(`could not read the sign-in keys (${r.status})`); jwks = (await r.json()).keys || []; jwksAt = Date.now(); };
  if (!jwks || Date.now() - jwksAt > 3600e3) await fresh();
  let k = jwks.find((x) => x.kid === kid);
  if (!k) { await fresh(); k = jwks.find((x) => x.kid === kid); } // keys rotated since the last read
  if (!k) throw new Error('the sign-in token was signed with an unknown key');
  return createPublicKey({ key: k, format: 'jwk' });
}

/** Checks an ID token and returns its claims. Exported for tests (pass `key` to skip the network). */
export async function verifyIdToken(token, { nonce, key, now = Date.now() } = {}) {
  const c = authConfig();
  const [h, p, s] = String(token || '').split('.');
  if (!h || !p || !s) throw new Error('malformed sign-in token');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
  if (header.alg !== 'RS256') throw new Error(`unexpected sign-in token algorithm ${header.alg}`);
  const ok = verifySig('RSA-SHA256', Buffer.from(`${h}.${p}`), key || await keyFor(header.kid), Buffer.from(s, 'base64url'));
  if (!ok) throw new Error('the sign-in token signature is not valid');
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== `https://${c.domain}/`) throw new Error('the sign-in token came from another issuer');
  if (!aud.includes(c.clientId)) throw new Error('the sign-in token is for another app');
  if (!(claims.exp * 1000 > now - 60e3)) throw new Error('the sign-in token has expired; sign in again');
  if (nonce !== undefined && claims.nonce !== nonce) throw new Error('the sign-in token does not match this sign-in');
  return claims;
}

/** Back from the provider: exchange the code, check the ID token, return who signed in. */
export async function finishLogin({ code, state, error, error_description }) {
  if (error) throw new Error(`sign-in was not completed: ${error_description || error}`);
  const p = pending.get(state);
  if (!p || Date.now() - p.at > PENDING_MS) throw new Error('this sign-in link expired; start again from ApplyPilot');
  pending.delete(state);
  const c = authConfig();
  const r = await fetch(`https://${c.domain}/oauth/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: c.clientId, code, code_verifier: p.verifier, redirect_uri: p.redirectUri }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`sign-in failed: ${d.error_description || d.error || r.status}`);
  const claims = await verifyIdToken(d.id_token, { nonce: p.nonce });
  if (!claims.email) throw new Error('the sign-in did not share an email address');
  return {
    identity: { sub: claims.sub, email: claims.email, emailVerified: claims.email_verified === true, name: claims.name && claims.name !== claims.email ? claims.name : '', via: String(claims.sub).split('|')[0] },
    next: p.next,
  };
}

/** The provider's sign-out, so the next "Continue with Google" asks again instead of reusing the provider session. */
export function logoutUrl(returnTo) {
  const c = authConfig();
  return c.ready ? `https://${c.domain}/v2/logout?${new URLSearchParams({ client_id: c.clientId, returnTo })}` : returnTo;
}
