import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The simple app's views: matches to review, never the same job twice, the tracker's stages, setup and mode.
process.env.APPLYPILOT_HOME = mkdtempSync(join(tmpdir(), 'applypilot-simple-'));
const { db } = await import('../src/store.mjs');
const simple = await import('../src/candidate/simple.mjs');

const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString();
function seed(id, { company = 'Acme', title = 'Backend Engineer', location = 'Berlin, Germany', status = 'shortlisted', verdict = 'apply', score = 80, appliedAt, postedAt, history } = {}) {
  db.jobs.put({ id: `job_${id}`, company, title, location, url: `https://example.com/${id}`, postedAt: postedAt || null });
  return db.applications.put({ id, jobId: `job_${id}`, company, title, status, verdict, score, appliedAt: appliedAt || null, history: history || [] });
}

test('matches: strong first, then fit, and a job already applied to under another link is hidden', () => {
  seed('a1', { company: 'Acme GmbH', title: 'Backend Engineer', status: 'applied', appliedAt: daysAgo(3) });
  seed('a2', { company: 'Acme', title: 'Backend Engineer (m/w/d)' }); // same job, another portal
  seed('a3', { company: 'Beta', title: 'Platform Engineer', verdict: 'stretch', score: 90, postedAt: daysAgo(2) });
  seed('a4', { company: 'Gamma', title: 'Data Engineer', score: 70, postedAt: daysAgo(45) });
  seed('a5', { company: 'Delta', title: 'Sales Lead', verdict: 'skip', score: 20 });
  const m = simple.matches();
  assert.deepEqual(m.map((x) => x.id), ['a4', 'a3']);
  assert.equal(m.find((x) => x.id === 'a4').stale, true);
  assert.equal(m.find((x) => x.id === 'a3').fresh, true);
});

test('dismiss hides a match for good but refuses an application already sent', () => {
  simple.dismiss('a4');
  assert.equal(db.applications.get('a4').status, 'skipped');
  assert.ok(!simple.matches().some((x) => x.id === 'a4'));
  assert.throws(() => simple.dismiss('a1'), /already applied/);
});

test('tracker: columns, pipeline stage, and silence after two weeks and after a month', () => {
  seed('t1', { company: 'Q', status: 'applied', appliedAt: daysAgo(16) });
  seed('t2', { company: 'R', status: 'applied', appliedAt: daysAgo(40) });
  seed('t3', { company: 'S', status: 'interviewing', appliedAt: daysAgo(10), history: [{ at: daysAgo(4), to: 'interviewing', note: 'email: invite' }] });
  seed('t4', { company: 'T', status: 'rejected', appliedAt: daysAgo(9), history: [{ at: daysAgo(2), to: 'rejected' }] });
  seed('t5', { company: 'U', status: 'needs_attention' });
  const t = simple.tracker();
  const col = (id) => t.columns.find((c) => c.id === id).rows.map((r) => r.id);
  assert.deepEqual(col('interviewing'), ['t3']);
  assert.deepEqual(col('closed'), ['t4']);
  assert.ok(col('applying').includes('t5'));
  assert.ok(col('applied').includes('t1') && col('applied').includes('t2'));
  const row = (id) => t.columns.flatMap((c) => c.rows).find((r) => r.id === id);
  assert.equal(row('t1').quiet, true); assert.equal(row('t1').ghosted, false);
  assert.equal(row('t2').ghosted, true);
  assert.equal(row('t3').stage, 2);
  assert.equal(row('t4').stage, 1); // a rejection is still a reply
  assert.equal(row('a1').stage, 0);
  assert.equal(t.funnel.interviewing, 1);
  assert.equal(t.funnel.heard, 2);
  assert.equal(t.funnel.quiet + t.funnel.ghosted, 2);
});

test('setup needs a resume and real countries; mode switches autopilot on and off', () => {
  assert.throws(() => simple.saveSetup({ countries: ['Germany'] }), /resume/);
  db.profiles.put({ id: 'me', facts: { name: 'Priya Raman' }, preferences: { roles: ['Backend Engineer'] } });
  assert.throws(() => simple.saveSetup({ countries: [] }), /at least one country/);
  assert.throws(() => simple.saveSetup({ countries: ['Atlantis'] }), /Atlantis/);
  const v = simple.saveSetup({ countries: ['Germany', 'Netherlands'], needsSponsorship: 'Yes' });
  assert.deepEqual(v.countries, ['Germany', 'Netherlands']);
  assert.deepEqual(v.roles, ['Backend Engineer']);
  assert.equal(db.profiles.get('me').preferences.needsVisaSponsorship, true);
  assert.ok(v.choices.some((c) => c.code === 'DE' && c.name === 'Germany'));
  assert.equal(simple.setMode('auto', { stretch: false }), 'auto');
  assert.deepEqual(simple.setupView().stretch, false);
  assert.equal(simple.setMode('review'), 'review');
  assert.throws(() => simple.setMode('yolo'));
});
