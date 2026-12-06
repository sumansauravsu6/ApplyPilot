import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// How long a search takes (told to the AI up front), waiting for it to end, and search sizes that keep it to minutes.
process.env.APPLYPILOT_HOME = mkdtempSync(join(tmpdir(), 'applypilot-searchtime-'));
const { db } = await import('../src/store.mjs');
const autopilot = await import('../src/candidate/autopilot.mjs');
const { sourceSettings, saveSourceSettings } = await import('../src/discovery.mjs');

test('before any search: a first guess, more for more countries, within sane bounds', () => {
  const one = autopilot.searchEstimate({ judge: false, countries: 1 });
  assert.equal(one.basis, 'a typical first search');
  assert.ok(one.expectedSeconds >= 120 && one.expectedSeconds <= 600, String(one.expectedSeconds));
  assert.ok(autopilot.searchEstimate({ judge: false, countries: 3 }).expectedSeconds > one.expectedSeconds);
  assert.ok(autopilot.searchEstimate({ judge: true, countries: 1 }).expectedSeconds >= one.expectedSeconds);
  assert.ok(autopilot.searchEstimate({ judge: true, countries: 50 }).expectedSeconds <= 45 * 60);
});

test('after searches: learns the time per country, kept apart for who judges', () => {
  db.settings.put({ id: 'search-times', runs: [
    { seconds: 400, countries: 2, judge: false }, { seconds: 600, countries: 2, judge: false }, { seconds: 500, countries: 2, judge: false },
    { seconds: 1800, countries: 2, judge: true },
  ] });
  const e = autopilot.searchEstimate({ judge: false, countries: 1 });
  assert.equal(e.expectedSeconds, 250); // median 500 s for two countries = 250 s each
  assert.match(e.basis, /your last 3 searches/);
  assert.equal(autopilot.searchEstimate({ judge: true, countries: 1 }).expectedSeconds, 900);
});

test('waiting with no search running returns at once', async () => {
  const t0 = Date.now();
  assert.equal(await autopilot.waitForSearch(30e3), true);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(autopilot.searchStatus().eta, null);
});

test('one search checks a slice of career sites and portals, not all of them; an old "0" means the default now', () => {
  const s = sourceSettings();
  assert.ok(s.companiesPerRun > 0 && s.companiesPerRun <= 100, String(s.companiesPerRun));
  assert.ok(s.portalsPerRun > 0 && s.portalsPerRun <= 10, String(s.portalsPerRun));
  db.settings.put({ id: 'sources', companiesPerRun: 0, portalsPerRun: 0 });
  assert.equal(sourceSettings().companiesPerRun, s.companiesPerRun);
  assert.equal(sourceSettings().portalsPerRun, s.portalsPerRun);
  saveSourceSettings({ companiesPerRun: 25 });
  assert.equal(sourceSettings().companiesPerRun, 25);
});
