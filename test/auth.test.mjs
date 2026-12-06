import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Hosted sign-in (Auth0): the ID token checks, and how a provider identity maps to an account on this computer.
process.env.APPLYPILOT_HOME = mkdtempSync(join(tmpdir(), 'applypilot-auth-'));
process.env.AUTH0_DOMAIN = 'example.eu.auth0.com';
process.env.AUTH0_CLIENT_ID = 'client123';
const oidc = await import('../src/auth/oidc.mjs');
const accounts = await import('../src/accounts.mjs');

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims, { alg = 'RS256', key = privateKey } = {}) {
  const head = b64({ alg, kid: 'k1', typ: 'JWT' }); const body = b64(claims);
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
}
const good = { iss: 'https://example.eu.auth0.com/', aud: 'client123', sub: 'google-oauth2|42', email: 'priya@example.com', email_verified: true, nonce: 'n1', exp: Math.floor(Date.now() / 1000) + 600 };

test('a valid ID token passes; wrong issuer, audience, nonce, expiry or signature fail', async () => {
  assert.equal((await oidc.verifyIdToken(token(good), { key: publicKey, nonce: 'n1' })).sub, 'google-oauth2|42');
  await assert.rejects(oidc.verifyIdToken(token({ ...good, iss: 'https://evil.example/' }), { key: publicKey, nonce: 'n1' }), /issuer/);
  await assert.rejects(oidc.verifyIdToken(token({ ...good, aud: 'other' }), { key: publicKey, nonce: 'n1' }), /another app/);
  await assert.rejects(oidc.verifyIdToken(token(good), { key: publicKey, nonce: 'n2' }), /does not match/);
  await assert.rejects(oidc.verifyIdToken(token({ ...good, exp: 1000 }), { key: publicKey, nonce: 'n1' }), /expired/);
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await assert.rejects(oidc.verifyIdToken(token(good, { key: other }), { key: publicKey, nonce: 'n1' }), /signature/);
  await assert.rejects(oidc.verifyIdToken(token(good, { alg: 'HS256' }), { key: publicKey, nonce: 'n1' }), /algorithm/);
});

test('the sign-in URL uses PKCE, a nonce and the 127.0.0.1 redirect; a stale state is refused', async () => {
  const u = new URL(oidc.loginUrl('http://127.0.0.1:4317/auth/callback', { connection: 'google-oauth2' }));
  assert.equal(u.host, 'example.eu.auth0.com');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(u.searchParams.get('nonce') && u.searchParams.get('state'));
  assert.equal(u.searchParams.get('connection'), 'google-oauth2');
  assert.equal(u.searchParams.get('redirect_uri'), 'http://127.0.0.1:4317/auth/callback');
  await assert.rejects(oidc.finishLogin({ code: 'x', state: 'never-issued' }), /expired/);
  await assert.rejects(oidc.finishLogin({ error: 'access_denied' }), /not completed/);
});

test('provider identities: new account, same account next time, verified email links, unverified does not', () => {
  const a = accounts.fromIdentity({ sub: 'google-oauth2|42', email: 'Priya@Example.com', emailVerified: true, name: 'Priya', via: 'google-oauth2' });
  assert.equal(a.email, 'priya@example.com');
  assert.equal(a.google, true);
  assert.equal(accounts.fromIdentity({ sub: 'google-oauth2|42', email: 'priya@example.com', emailVerified: true }).id, a.id);
  const local = accounts.register({ email: 'sam@example.com', password: 'longenough1' });
  assert.throws(() => accounts.fromIdentity({ sub: 'auth0|9', email: 'sam@example.com', emailVerified: false, via: 'auth0' }), /confirm your email/);
  assert.equal(accounts.fromIdentity({ sub: 'github|7', email: 'sam@example.com', emailVerified: true, via: 'github' }).id, local.id);
  assert.notEqual(accounts.fromIdentity({ sub: 'auth0|10', email: 'new@example.com', emailVerified: false, via: 'auth0' }).id, local.id);
});
