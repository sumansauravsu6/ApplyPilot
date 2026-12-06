import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Deterministic parts of the harness: no model calls, no browser.
process.env.APPLYPILOT_HOME = mkdtempSync(join(tmpdir(), 'applypilot-test-'));
const { redact, stripProtected, canApply, approve, setApprover } = await import('../src/policy.mjs');
const { aggregate, keywordScore, recommend, rankCohort, tierOf } = await import('../src/employer/screen.mjs');
const { fitScore, decideVerdict, TIER_LABEL } = await import('../src/candidate/jobs.mjs');
const { prefilter, flags } = await import('../src/sources.mjs');
const { db, transition, readAudit } = await import('../src/store.mjs');
const { report } = await import('../src/employer/decide.mjs');
const { decide } = await import('../src/employer/decide.mjs');

const rubric = {
  criteria: [
    { id: 'backend', name: 'Backend', type: 'must_have', weight: 5, keywords: ['go', 'golang'] },
    { id: 'db', name: 'Postgres', type: 'must_have', weight: 3, keywords: ['postgresql'] },
    { id: 'stream', name: 'Streaming', type: 'nice_to_have', weight: 2, keywords: ['kafka'] },
  ],
};

test('redact removes contact details and protected statements', () => {
  const out = redact('Meera, meera@x.com, +91 98450 00000. DOB: 12/04/1990. Gender: female. Married.');
  assert.ok(!out.includes('meera@x.com'));
  assert.ok(!out.includes('98450'));
  assert.ok(!/12\/04\/1990/.test(out));
  assert.ok(!/female/i.test(out));
  assert.ok(!/married/i.test(out));
});

test('stripProtected drops protected fields at any depth', () => {
  const out = stripProtected({ name: 'x', skills: ['go'], stated: { gender: 'f', location: 'Pune' }, list: [{ age: 30, role: 'eng' }] });
  assert.deepEqual(out, { skills: ['go'], stated: { location: 'Pune' }, list: [{ role: 'eng' }] });
});

test('aggregate treats unknown as unknown, not zero, and reports coverage', () => {
  const r = aggregate(rubric, { criteria: [{ id: 'backend', score: 4 }, { id: 'db', score: null }, { id: 'stream', score: 2 }] });
  assert.equal(r.score, Math.round((100 * (5 * 1 + 2 * 0.5)) / 7)); // 86
  assert.equal(r.coverage, 70);
  assert.deepEqual(r.missingMustHaves, []);
  assert.deepEqual(aggregate(rubric, { criteria: [{ id: 'backend', score: 0 }, { id: 'db', score: 4 }, { id: 'stream', score: 4 }] }).missingMustHaves, ['Backend']);
});

test('keyword ATS score matches whole words only', () => {
  assert.equal(keywordScore(rubric, 'I write Go and PostgreSQL. Kafka too.'), 75); // go, postgresql, kafka of 4
  assert.equal(keywordScore(rubric, 'Rust, Pulsar, MariaDB, gopher fan'), 0);
});

test('recommend never auto-rejects on knockouts and holds when coverage is thin', () => {
  assert.equal(recommend({ score: 90, coverage: 100, missingMustHaves: [] }, [{ status: 'fail' }]), 'review_knockout');
  assert.equal(recommend({ score: 90, coverage: 40, missingMustHaves: [] }, []), 'hold_need_info');
  assert.equal(recommend({ score: 90, coverage: 100, missingMustHaves: ['x'] }, []), 'hold');
  assert.equal(recommend({ score: 75, coverage: 100, missingMustHaves: [] }, []), 'eligible'); // the shortlist is decided per role
  assert.equal(recommend({ score: 30, coverage: 100, missingMustHaves: [] }, []), 'not_selected');
});

test('shortlist is the top N eligible per role; hidden gems are rank-based within the role', () => {
  const e = { shortlistSize: 2, hiddenGemTopShare: 0.25, hiddenGemKeywordShare: 0.5 };
  const items = [
    { id: 'a', score: 90, keywordAtsScore: 10, base: 'eligible' }, { id: 'b', score: 80, keywordAtsScore: 90, base: 'eligible' },
    { id: 'c', score: 70, keywordAtsScore: 80, base: 'eligible' }, { id: 'd', score: 60, keywordAtsScore: 70, base: 'hold' },
    { id: 'e', score: 40, keywordAtsScore: 60, base: 'not_selected' }, { id: 'f', score: 30, keywordAtsScore: 50, base: 'not_selected' },
    { id: 'g', score: 20, keywordAtsScore: 40, base: 'not_selected' }, { id: 'h', score: 10, keywordAtsScore: 30, base: 'review_knockout' },
  ];
  const r = Object.fromEntries(rankCohort(items, e).map((x) => [x.id, x]));
  assert.equal(r.a.recommendation, 'advance'); assert.equal(r.b.recommendation, 'advance');
  assert.equal(r.c.recommendation, 'hold'); // eligible but outside the top 2
  assert.equal(r.h.recommendation, 'review_knockout'); // knockouts always go to a human
  assert.deepEqual(Object.values(r).filter((x) => x.hiddenGem).map((x) => x.id), ['a']); // top score, bottom-half keywords
  assert.ok(rankCohort(items.slice(0, 3), e).every((x) => !x.hiddenGem)); // too few applicants to rank
});

test('candidate verdict: the score decides, a model "skip" only caps it, dealbreakers always skip', () => {
  const c = { minFitToApply: 60, stretchFit: 35 };
  assert.equal(decideVerdict({ verdict: 'apply', dealbreakersHit: [] }, 75, c), 'apply');
  assert.equal(decideVerdict({ verdict: 'skip', dealbreakersHit: [] }, 75, c), 'stretch'); // model caution caps, no veto
  assert.equal(decideVerdict({ verdict: 'stretch', dealbreakersHit: [] }, 40, c), 'stretch');
  assert.equal(decideVerdict({ verdict: 'apply', dealbreakersHit: [] }, 30, c), 'skip');
  assert.equal(decideVerdict({ verdict: 'apply', dealbreakersHit: ['onsite'] }, 90, c), 'skip');
});

test('fit score is capped when a dealbreaker is hit', () => {
  assert.equal(fitScore({ skillFit: 90, preferenceFit: 80, careerValue: 70, dealbreakersHit: [] }), 83);
  assert.equal(fitScore({ skillFit: 90, preferenceFit: 80, careerValue: 70, dealbreakersHit: ['onsite'] }), 40);
});

test('prefilter applies titles, avoid-list, locations and remote', () => {
  const jobs = [
    { title: 'Backend Engineer', company: 'A', location: 'Bengaluru' },
    { title: 'Backend Engineer', company: 'B', location: 'Berlin' },
    { title: 'Backend Engineer', company: 'C', location: 'Remote - Anywhere' },
    { title: 'Engineering Manager, Backend', company: 'D', location: 'Bengaluru' },
    { title: 'Designer', company: 'E', location: 'Bengaluru' },
  ];
  jobs.push({ title: 'Backend Engineer', company: 'F', location: 'US-Remote' }, { title: 'Backend Engineer', company: 'G', location: 'Remote, APAC' });
  const out = prefilter(jobs, { titleKeywords: ['backend'], avoidTitleKeywords: ['manager'], locations: ['bengaluru'], remoteRegions: ['apac'] });
  assert.deepEqual(out.map((j) => j.company), ['A', 'C', 'G']);
});

test('flags stale postings and missing salary', () => {
  const f = flags({ description: 'x'.repeat(500), postedAt: new Date(Date.now() - 90 * 864e5).toISOString() });
  assert.ok(f.some((x) => x.includes('stale')));
  assert.ok(f.includes('no salary posted'));
});

test('canApply blocks duplicates, daily volume and per-company volume', () => {
  const today = new Date().toISOString();
  const job = { id: 'job_1', company: 'Acme' };
  assert.equal(canApply([{ jobId: 'job_1', appliedAt: today }], job).ok, false);
  const caps = { maxApplicationsPerDay: 15, maxApplicationsPerCompanyPer30Days: 3 };
  assert.match(canApply(Array.from({ length: 3 }, (_, i) => ({ jobId: `j${i}`, company: 'acme', appliedAt: today })), job, caps).reason, /Acme/);
  assert.match(canApply(Array.from({ length: 15 }, (_, i) => ({ jobId: `j${i}`, company: `c${i}`, appliedAt: today })), job, caps).reason, /daily/);
  // Defaults are now a sane non-zero cap (not "no limit"): unlimited volume correlates with both platform
  // bans and the worst competitor reviews (see docs/MARKET_RESEARCH.md), so the same-company cap kicks in
  // with no explicit caps passed.
  const sameCompany = Array.from({ length: 4 }, (_, i) => ({ jobId: `j${i}`, company: 'acme', appliedAt: today }));
  assert.match(canApply(sameCompany, job).reason, /Acme/);
  // 0 explicitly still means no limit, for anyone who wants the old unlimited behaviour back.
  assert.equal(canApply(sameCompany, job, { maxApplicationsPerDay: 0, maxApplicationsPerCompanyPer30Days: 0 }).ok, true);
  assert.equal(canApply([], job).ok, true);
});

test('store transitions keep history; approvals are audited', async () => {
  db.applications.put({ id: 'app_t', status: 'shortlisted' });
  const a = transition('applications', db.applications.get('app_t'), 'applied', 'test');
  assert.equal(a.history.at(-1).from, 'shortlisted');
  setApprover(async () => false);
  assert.equal(await approve('send_message', 'test'), false);
  assert.ok(readAudit((e) => e.event === 'approval' && e.decision === 'declined_or_queued').length >= 1);
});

test('rejections always need a human, even when auto-approved in config', async () => {
  const { config } = await import('../src/config.mjs');
  config().autoApprove.push('reject_candidate');
  db.applicants.put({ id: 'cand_r', requisitionId: 'req_x', contact: { name: 'R' }, status: 'screened' });
  setApprover(async () => false); // the human declines
  const r = await decide('cand_r', 'reject');
  assert.equal(r.status, 'pending');
  config().autoApprove.pop();
});

test('report computes four-fifths adverse impact from self-identification', () => {
  const mk = (i, group, adv) => db.applicants.put({ id: `cand_${i}`, requisitionId: 'req_ai', status: adv ? 'advanced' : 'not_selected', selfId: { gender: group }, decision: { decision: adv ? 'advance' : 'reject', agreedWithAgent: true } });
  for (let i = 0; i < 10; i++) mk(`m${i}`, 'm', i < 5); // 50%
  for (let i = 0; i < 10; i++) mk(`f${i}`, 'f', i < 3); // 30% -> ratio 0.6
  const r = report('req_ai');
  assert.equal(r.adverseImpact.gender.f.impactRatio, 0.6);
  assert.equal(r.adverseImpact.gender.f.flag, 'below four-fifths');
  assert.equal(r.adverseImpact.gender.m.flag, undefined);
});

test('tiers: candidate defaults are strong >= 45, stretch 25-44, otherwise not a fit', () => {
  const f = { verdict: 'stretch', dealbreakersHit: [] };
  assert.equal(decideVerdict({ ...f, verdict: 'apply' }, 45), 'apply');
  assert.equal(decideVerdict(f, 44), 'stretch');
  assert.equal(decideVerdict(f, 25), 'stretch');
  assert.equal(decideVerdict(f, 24), 'skip');
  assert.deepEqual(Object.keys(TIER_LABEL), ['apply', 'stretch', 'skip']);
});

test('tiers: employer review band starts at 35, every recommendation maps to one tier', () => {
  assert.equal(recommend({ score: 40, coverage: 100, missingMustHaves: ['x'] }, []), 'hold'); // reviewed, not dropped
  assert.equal(recommend({ score: 35, coverage: 100, missingMustHaves: [] }, []), 'hold');
  assert.equal(recommend({ score: 34, coverage: 100, missingMustHaves: [] }, []), 'not_selected');
  assert.equal(tierOf('advance'), 'strong');
  for (const r of ['hold', 'hold_need_info', 'review_knockout']) assert.equal(tierOf(r), 'review');
  assert.equal(tierOf('not_selected'), 'below');
});
