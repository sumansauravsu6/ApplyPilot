// Builds the gold-set pair list (IDs only; text is loaded from the dataset at labelling time).
//   node eval/gold/sample.mjs [--n 400]
// Composition: the 150 audit-labelled pairs (so our standard can be compared with theirs) + new pairs from any split, stratified by dataset label, at most 3 pairs per job and 2 per resume (no single job or resume dominates).
import { writeFileSync } from 'node:fs';
import { load } from '../lib/data.mjs';
import { shuffle } from '../lib/metrics.mjs';

const N = process.argv.includes('--n') ? Number(process.argv[process.argv.indexOf('--n') + 1]) : 400;
const { pairs } = load();
const key = (p) => `${p.jobId}|${p.resumeId}`;
const audit = pairs.filter((p) => p.humanLabel);
const chosen = new Map(audit.map((p) => [key(p), { ...p, source: 'audit150' }]));
const perJob = new Map(); const perRes = new Map();
const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
for (const p of audit) { bump(perJob, p.jobId); bump(perRes, p.resumeId); }

// Any split: nothing is trained on the gold set, it is only used to evaluate.
const pool = shuffle(pairs.filter((p) => !chosen.has(key(p))).sort((a, b) => key(a).localeCompare(key(b))), 77);
const want = N - chosen.size; const perLabel = Math.ceil(want / 3);
const taken = { 0: 0, 1: 0, 2: 0 };
for (const p of pool) {
  if (chosen.size >= N) break;
  if (taken[p.rel] >= perLabel) continue;
  if ((perJob.get(p.jobId) || 0) >= 3 || (perRes.get(p.resumeId) || 0) >= 2) continue;
  chosen.set(key(p), { ...p, source: 'new' }); taken[p.rel]++; bump(perJob, p.jobId); bump(perRes, p.resumeId);
}
// Second pass: fill any remaining slots regardless of label (still respecting the per-job and per-resume caps).
for (const p of pool) {
  if (chosen.size >= N) break;
  if (chosen.has(key(p)) || (perJob.get(p.jobId) || 0) >= 3 || (perRes.get(p.resumeId) || 0) >= 2) continue;
  chosen.set(key(p), { ...p, source: 'new' }); taken[p.rel]++; bump(perJob, p.jobId); bump(perRes, p.resumeId);
}
// Labelling order: shuffled, so annotators don't see audit pairs as a block or pairs of one job back to back.
const list = shuffle([...chosen.values()].sort((a, b) => key(a).localeCompare(key(b))), 3).map((p, i) => ({ n: i + 1, pairId: `g${String(i + 1).padStart(3, '0')}`, jobId: p.jobId, resumeId: p.resumeId, source: p.source }));
writeFileSync('eval/gold/pairs.json', JSON.stringify(list, null, 1));
console.log(`${list.length} pairs (${audit.length} audit-labelled + ${list.length - audit.length} new: ${JSON.stringify(taken)} by dataset label) from ${new Set(list.map((p) => p.jobId)).size} jobs, ${new Set(list.map((p) => p.resumeId)).size} resumes -> eval/gold/pairs.json`);
