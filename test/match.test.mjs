import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// v2 decision harness: deterministic parts only (no model calls).
process.env.APPLYPILOT_HOME = mkdtempSync(join(tmpdir(), 'applypilot-match-'));
const { canonical, relation, known } = await import('../src/match/glossary.mjs');
const { parseDate, mergedMonths, monthsIn } = await import('../src/match/timeline.mjs');
const { compare, verifyEvidence, applyAdjudication } = await import('../src/match/match.mjs');
const { features, gate, score, DEFAULT_WEIGHTS } = await import('../src/match/aggregate.mjs');
const { fitLogistic, crossValPredict } = await import('../src/match/fit.mjs');
const { decide } = await import('../src/match/index.mjs');

const NOW = new Date('2026-11-01');

test('glossary: aliases are the same skill, related skills get partial credit, unknowns stay distinct', () => {
  assert.equal(canonical('Golang'), 'go');
  assert.equal(canonical('Apache Kafka'), 'event streaming');
  assert.equal(relation('Postgres', 'PostgreSQL'), 1);
  assert.equal(relation('Pulsar', 'Kafka'), 1); // both event streaming
  assert.equal(relation('PostgreSQL', 'MySQL'), 0); // siblings are not related directly
  assert.equal(relation('PostgreSQL', 'relational databases'), 0.6);
  assert.equal(relation('experience with Spring Boot', 'Java'), 0.6);
  assert.equal(relation('Rust', 'Go'), 0);
  assert.ok(known('SFDC') && !known('quantum widgets'));
});

test('timeline: dates parse in common formats and overlapping roles are not double counted', () => {
  assert.equal(parseDate('Jan 2019'), 2019 * 12);
  assert.equal(parseDate('05/2017'), 2017 * 12 + 4);
  assert.equal(parseDate('September 2020'), 2020 * 12 + 8);
  assert.equal(parseDate('Present', NOW), 2026 * 12 + 10);
  assert.equal(mergedMonths([[0, 11], [6, 17], [30, 35]]), 24); // 0-17 merged (18) + 30-35 (6)
  const roles = [{ index: 0, start: 'Jan 2020', end: 'Present' }, { index: 1, start: 'Jun 2021', end: 'Dec 2022' }, { index: 2, start: '2015', end: '2017' }];
  assert.equal(monthsIn(roles, new Set([0, 1]), NOW).months, 83); // Jan 2020..Nov 2026, the overlapping job adds nothing
});

const reqSet = {
  role: { title: 'Backend Engineer', function: 'backend', level: 'senior', scope: 'owns services', domain: 'payments' },
  requirements: [
    { id: 'r1', text: 'Go or Java', category: 'skill', importance: 'must', weight: 9, skills: ['Go'], minYears: null },
    { id: 'r2', text: 'Event streaming', category: 'skill', importance: 'must', weight: 7, skills: ['Kafka'], minYears: null },
    { id: 'r3', text: 'Relational DB tuning', category: 'skill', importance: 'must', weight: 7, skills: ['PostgreSQL'], minYears: 5 },
    { id: 'r4', text: 'Kubernetes', category: 'skill', importance: 'nice', weight: 3, skills: ['Kubernetes'], minYears: null },
    { id: 'r5', text: 'Eligible to work in India', category: 'logistics', importance: 'knockout', weight: 10, skills: [], minYears: null },
    { id: 'r6', text: 'Payments domain', category: 'domain', importance: 'nice', weight: 4, skills: [], minYears: null },
  ],
};
const resume = 'Systems Engineer 2019 - Present. Moved seat allocation to Apache Pulsar at 45k writes/sec. Wrote services in Golang. Redesigned MariaDB schema, report time fell from 11 s to 300 ms. Skills: Docker.';
const evi = {
  profile: { currentLevel: 'senior', functions: ['backend'], statedYears: 7 },
  roles: [{ index: 0, title: 'Systems Engineer', level: 'senior', start: '2019', end: 'Present', domain: 'rail ticketing', scope: '8M bookings/day' }],
  evidence: [
    { id: 'e1', claim: 'event streaming at scale', skills: ['Apache Pulsar'], grade: 'quantified', roleIndex: 0, quote: 'Moved seat allocation to Apache Pulsar at 45k writes/sec' },
    { id: 'e2', claim: 'Go services', skills: ['Golang'], grade: 'used', roleIndex: 0, quote: 'Wrote services in Golang' },
    { id: 'e3', claim: 'schema redesign', skills: ['MariaDB'], grade: 'quantified', roleIndex: 0, quote: 'Redesigned MariaDB schema, report time fell from 11 s to 300 ms' },
    { id: 'e4', claim: 'docker', skills: ['Docker'], grade: 'listed', roleIndex: null, quote: 'Skills: Docker' },
    { id: 'e5', claim: 'invented', skills: ['Kubernetes'], grade: 'used', roleIndex: 0, quote: 'Ran Kubernetes clusters for 200 services' },
  ],
  credentials: [],
};

test('evidence whose quote is not in the resume is dropped', () => {
  const v = verifyEvidence(evi, resume);
  assert.equal(v.droppedEvidence, 1);
  assert.ok(!v.evidence.some((e) => e.id === 'e5'));
});

test('compare: aliases settle in code, related/unknown go to adjudication, absent known skills are not met', () => {
  const { results, toAdjudicate } = compare(reqSet, verifyEvidence(evi, resume), { now: NOW });
  const r = Object.fromEntries(results.map((x) => [x.id, x]));
  assert.equal(r.r1.verdict, 'met'); // Golang == Go
  assert.equal(r.r2.verdict, 'met'); // Pulsar == Kafka (event streaming), quantified
  assert.equal(r.r3.verdict, 'unclear'); // MariaDB vs PostgreSQL: not the same skill, a judgement call
  assert.equal(r.r4.verdict, 'unclear'); // "Kubernetes" only as a related Docker mention -> adjudicate
  assert.equal(r.r5.verdict, 'unclear'); // logistics always need a judgement (usually unknown)
  assert.deepEqual(toAdjudicate.sort(), ['r3', 'r4', 'r5', 'r6']);
});

test('adjudication: a positive verdict without real evidence ids is downgraded to unclear', () => {
  const v = verifyEvidence(evi, resume);
  const { results } = compare(reqSet, v, { now: NOW });
  const adj = { verdicts: [{ id: 'r3', verdict: 'met', evidenceIds: ['e3'], reason: 'MariaDB tuning transfers' }, { id: 'r4', verdict: 'met', evidenceIds: ['e5'], reason: 'invented' }, { id: 'r5', verdict: 'unclear', evidenceIds: [], reason: 'not stated' }, { id: 'r6', verdict: 'not_met', evidenceIds: [], reason: 'rail, not payments' }], roleFit: { seniority: 80, trajectory: 80, overall: 82, note: '' } };
  const out = Object.fromEntries(applyAdjudication(results, adj, v).map((x) => [x.id, x]));
  assert.equal(out.r3.verdict, 'met');
  assert.equal(out.r4.verdict, 'unclear'); // e5 was dropped as unverifiable
  assert.equal(out.r6.credit, 0);
});

test('years are computed from role dates and only from roles where the skill was used', () => {
  const r = { ...reqSet, requirements: [{ id: 'y', text: '10 years of Go', category: 'skill', importance: 'must', weight: 8, skills: ['Go'], minYears: 10 }] };
  const { results } = compare(r, verifyEvidence(evi, resume), { now: NOW });
  assert.equal(results[0].verdict, 'partial'); // ~7.8 years since 2019
});

test('soft skills are marked not assessed in code, never guessed, and do not count toward the score', () => {
  const r = { ...reqSet, requirements: [{ id: 's1', text: 'Excellent communication skills', category: 'skill', importance: 'must', weight: 6, skills: ['communication', 'teamwork'], minYears: null }] };
  const { results, toAdjudicate } = compare(r, verifyEvidence(evi, resume), { now: NOW });
  assert.equal(results[0].verdict, 'not_assessed');
  assert.equal(toAdjudicate.length, 0);
  assert.equal(features(results, null).unclear, 0);
});

test('gate and score: knockouts and core must-haves gate; better evidence scores higher', () => {
  const base = [{ id: 'a', importance: 'must', weight: 9, verdict: 'met', credit: 1 }, { id: 'b', importance: 'nice', weight: 3, verdict: 'partial', credit: 0.5 }];
  assert.equal(gate(base), 'clear');
  assert.equal(gate([...base, { id: 'k', importance: 'knockout', weight: 10, verdict: 'not_met', credit: 0 }]), 'knockout');
  assert.equal(gate([...base, { id: 'c', importance: 'must', weight: 8, verdict: 'not_met', credit: 0 }]), 'missing_core_must');
  const good = score(features(base, { overall: 85, seniority: 80, trajectory: 80 }), DEFAULT_WEIGHTS);
  const weak = score(features([{ id: 'a', importance: 'must', weight: 9, verdict: 'not_met', credit: 0 }], { overall: 30, seniority: 30, trajectory: 40 }), DEFAULT_WEIGHTS);
  assert.ok(good > 60 && weak < 30, `${good} ${weak}`);
});

test('decide() runs end to end without a model (pre-adjudication) and reports what it could not settle', () => {
  const d = decide(reqSet, evi, resume, null, { now: NOW });
  assert.equal(d.droppedEvidence, 1);
  assert.equal(d.toAdjudicate.length, 4);
  assert.ok(Number.isFinite(d.score));
});

test('logistic fit recovers the direction of a clear signal and cross-validation is out-of-sample', () => {
  const X = []; const y = [];
  for (let i = 0; i < 80; i++) { const v = (i % 10) / 10; X.push({ must: v, nice: 0.5, mustNotMet: 1 - v, unclear: 0.2, roleOverall: v, roleSeniority: 0.5, roleTrajectory: 0.5 }); y.push(v > 0.45 ? 1 : 0); }
  const w = fitLogistic(X, y);
  assert.ok(w.must > 0 && w.roleOverall > 0 && w.mustNotMet < 0);
  const p = crossValPredict(X, y);
  assert.equal(p.length, 80);
  assert.ok(p.every((x) => x >= 0 && x <= 100));
});
