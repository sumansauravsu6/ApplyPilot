import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Site sign-in without the person: strong per-site passwords kept on this computer, and the right link picked from a
// "verify your email" message.
const HOME = mkdtempSync(join(tmpdir(), 'applypilot-sites-'));
process.env.APPLYPILOT_HOME = HOME;
const { siteOf, sitePassword, siteAccounts, strongPassword } = await import('../src/candidate/siteaccess.mjs');
const { pickLink } = await import('../src/gmail.mjs');

test('passwords are strong and differ every time', () => {
  for (let i = 0; i < 50; i++) {
    const p = strongPassword();
    assert.ok(p.length >= 16, p);
    assert.match(p, /[A-Z]/); assert.match(p, /[a-z]/); assert.match(p, /[0-9]/); assert.match(p, /[!@#$%*?]/);
  }
  assert.notEqual(strongPassword(), strongPassword());
});

test('one saved password per site; a reset makes a new one; the list never shows passwords', () => {
  const site = siteOf('https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1002/job/1');
  assert.equal(site, 'jpmc.fa.oraclecloud.com');
  const a = sitePassword(site, { email: 'priya@example.com' });
  assert.equal(a.created, true);
  assert.deepEqual(sitePassword(site), { password: a.password, created: false });
  const b = sitePassword(site, { fresh: true });
  assert.notEqual(b.password, a.password);
  assert.equal(sitePassword(site).password, b.password);
  const list = siteAccounts();
  assert.equal(list[0].email, 'priya@example.com');
  assert.ok(!JSON.stringify(list).includes(b.password));
  const file = join(HOME, 'vault', 'site-accounts.json');
  assert.ok(readFileSync(file, 'utf8').includes(b.password));
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o077, 0);
});

test('the verify / reset link is picked from an email, not unsubscribe or logos', () => {
  const html = `<a href="https://acme.com/unsubscribe?u=1">Unsubscribe</a><img src="https://acme.com/logo.png">
    <a href="https://acme.wd5.myworkdayjobs.com/activate?token=abc&amp;x=1">Verify your email</a> <a href="https://acme.com/privacy">Privacy</a>`;
  assert.equal(pickLink(html), 'https://acme.wd5.myworkdayjobs.com/activate?token=abc&x=1');
  assert.equal(pickLink('Reset your password: https://jobs.example.com/reset-password/xyz thanks'), 'https://jobs.example.com/reset-password/xyz');
  assert.equal(pickLink('<a href="https://acme.com/careers">Careers</a>'), null);
});
