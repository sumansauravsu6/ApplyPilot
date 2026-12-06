import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Accounts: sign-up, sign-in, sessions, each person's own data folder, Google sign-in; and the new filters.
const HOME = mkdtempSync(join(tmpdir(), 'applypilot-accounts-'));
process.env.APPLYPILOT_HOME = HOME;
const accounts = await import('../src/accounts.mjs');
const { account, homePath, sharedPath } = await import('../src/config.mjs');
const { db } = await import('../src/store.mjs');

test('the first account is the owner and keeps the existing folder; later ones get their own', () => {
  assert.equal(accounts.anyUsers(), false);
  const a = accounts.register({ email: ' Ana@Example.com ', name: 'Ana', password: 'correct horse' });
  assert.equal(a.email, 'ana@example.com');
  assert.equal(a.owner, true);
  assert.equal(accounts.homeOf(a.id), HOME);
  const b = accounts.register({ email: 'ben@example.com', password: 'battery staple' });
  assert.equal(b.owner, false);
  assert.equal(accounts.homeOf(b.id), join(HOME, 'users', b.id));
  assert.ok(existsSync(accounts.homeOf(b.id)));
  assert.throws(() => accounts.register({ email: 'ana@example.com', password: 'whatever123' }), /already exists/);
  assert.throws(() => accounts.register({ email: 'c@example.com', password: 'short' }), /8 characters/);
  assert.throws(() => accounts.register({ email: 'not-an-email', password: 'long enough' }), /valid email/);
});

test('passwords are hashed, sign-in checks them, and repeated misses slow down', () => {
  const raw = readFileSync(sharedPath('accounts', 'users.json'), 'utf8');
  assert.ok(!raw.includes('correct horse'));
  assert.equal(accounts.login({ email: 'ANA@example.com', password: 'correct horse' }).email, 'ana@example.com');
  for (let i = 0; i < 5; i++) assert.throws(() => accounts.login({ email: 'ben@example.com', password: 'nope' }), /wrong email or password/);
  assert.throws(() => accounts.login({ email: 'ben@example.com', password: 'battery staple' }), /too many tries/);
});

test('sessions: a cookie maps to its person until sign-out; only a hash of the token is stored', () => {
  const u = accounts.login({ email: 'ana@example.com', password: 'correct horse' });
  const { token, cookie } = accounts.startSession(u.id);
  assert.match(cookie, /^ap_session=.+; HttpOnly; SameSite=Lax; Path=\//);
  assert.ok(!readFileSync(sharedPath('accounts', 'sessions.json'), 'utf8').includes(token));
  assert.equal(accounts.sessionUser(`other=1; ap_session=${token}`).id, u.id);
  assert.equal(accounts.sessionUser('ap_session=forged'), null);
  accounts.endSession(token);
  assert.equal(accounts.sessionUser(`ap_session=${token}`), null);
});

test('Google sign-in links to the account with that email, or creates one without a password', () => {
  const linked = accounts.fromGoogle({ sub: 'g-1', email: 'Ana@example.com', name: 'Ana A' });
  assert.equal(linked.email, 'ana@example.com');
  assert.equal(linked.google, true);
  assert.equal(accounts.fromGoogle({ sub: 'g-1', email: 'renamed@example.com' }).id, linked.id);
  const fresh = accounts.fromGoogle({ sub: 'g-2', email: 'dee@example.com', name: 'Dee' });
  assert.equal(fresh.hasPassword, false);
  assert.throws(() => accounts.login({ email: 'dee@example.com', password: 'anything1' }), /signs in with Google/);
  accounts.changePassword(fresh.id, { next: 'now has one' });
  assert.equal(accounts.login({ email: 'dee@example.com', password: 'now has one' }).id, fresh.id);
  assert.throws(() => accounts.changePassword(fresh.id, { current: 'wrong', next: 'another one' }), /current password/);
});

test('each person reads and writes only their own data', () => {
  const [ana, ben] = [accounts.login({ email: 'ana@example.com', password: 'correct horse' }), accounts.listUsers().find((u) => u.email === 'ben@example.com')];
  account.run({ userId: ana.id, home: accounts.homeOf(ana.id) }, () => db.applications.put({ id: 'x1', company: 'Acme', title: 'Engineer', status: 'applied' }));
  account.run({ userId: ben.id, home: accounts.homeOf(ben.id) }, () => {
    assert.equal(db.applications.get('x1'), undefined);
    assert.ok(homePath('x').startsWith(join(HOME, 'users', ben.id)));
    assert.equal(sharedPath('x'), join(HOME, 'x'));
  });
  account.run({ userId: ana.id, home: accounts.homeOf(ana.id) }, () => assert.equal(db.applications.get('x1').company, 'Acme'));
});

test('autonomous active hours, including a range over midnight', async () => {
  const { inActiveHours } = await import('../src/candidate/autopilot.mjs');
  const at = (hh) => new Date(2026, 0, 5, hh, 30);
  assert.equal(inActiveHours({ activeFrom: null, activeTo: null }, at(3)), true);
  assert.equal(inActiveHours({ activeFrom: 9, activeTo: 18 }, at(10)), true);
  assert.equal(inActiveHours({ activeFrom: 9, activeTo: 18 }, at(18)), false);
  assert.equal(inActiveHours({ activeFrom: 22, activeTo: 6 }, at(23)), true);
  assert.equal(inActiveHours({ activeFrom: 22, activeTo: 6 }, at(5)), true);
  assert.equal(inActiveHours({ activeFrom: 22, activeTo: 6 }, at(12)), false);
});

test('filters: excluded companies match loosely, old postings and no-salary postings can be dropped', async () => {
  const { prefilter } = await import('../src/sources.mjs');
  const days = (n) => new Date(Date.now() - n * 864e5).toISOString();
  const jobs = [
    { id: 1, company: 'Acme Technologies Pvt Ltd', title: 'Backend Engineer', location: 'Remote', postedAt: days(2), salary: '$100k' },
    { id: 2, company: 'Beta', title: 'Backend Engineer', location: 'Remote', postedAt: days(40), salary: '$100k' },
    { id: 3, company: 'Gamma', title: 'Backend Engineer', location: 'Remote', postedAt: days(3), description: 'Great team.' },
    { id: 4, company: 'Delta', title: 'Backend Engineer', location: 'Remote', postedAt: days(3), description: 'Salary: 30 LPA' },
  ];
  const kept = prefilter(jobs, { excludeCompanies: ['acme'], maxPostingAgeDays: 21, requireSalary: true }).map((j) => j.id);
  assert.deepEqual(kept, [4]);
  assert.deepEqual(prefilter(jobs, {}).map((j) => j.id), [1, 2, 3, 4]);
});

test('advanced settings save and read back, and the CSV never holds a live formula', async () => {
  const simple = await import('../src/candidate/simple.mjs');
  const ana = accounts.listUsers().find((u) => u.owner);
  await account.run({ userId: ana.id, home: accounts.homeOf(ana.id) }, async () => {
    db.profiles.put({ id: 'me', onboarded: true, preferences: { countries: ['Germany'], roles: ['Backend Engineer'] }, answers: {} });
    const v = simple.saveAdvanced({
      filters: { remote: 'remote_only', excludeCompanies: ['Acme'], maxPostingAgeDays: 21, requireSalary: true, maxRequiredYears: 8, jobTypesHome: ['full-time', 'contract'] },
      applying: { minScore: 70, perCompany30d: 2, activeFrom: 9, activeTo: 18 },
      answers: { noticePeriod: ' 30 days ' },
    });
    assert.equal(v.filters.remote, 'remote_only');
    assert.deepEqual(v.filters.excludeCompanies, ['Acme']);
    assert.equal(v.filters.maxPostingAgeDays, 21);
    assert.equal(v.filters.maxRequiredYears, 8);
    assert.deepEqual(v.applying, { minScore: 70, perCompany30d: 2, activeFrom: 9, activeTo: 18 });
    assert.equal(v.answers.noticePeriod, '30 days');
    assert.equal(db.profiles.get('me').preferences.countries[0], 'Germany');
    assert.throws(() => simple.saveAdvanced({ filters: { remote: 'moon' } }), /work style/);
    db.applications.put({ id: 'csv1', company: '=HYPERLINK("http://x")', title: 'Engineer, "Platform"', status: 'applied' });
    const csv = simple.applicationsCsv();
    assert.ok(csv.includes(`"'=HYPERLINK(""http://x"")"`));
    assert.ok(csv.includes('"Engineer, ""Platform"""'));
  });
});
