// Free baselines (no model calls) on the same case sets ApplyPilot is evaluated on.
//   node eval/baselines.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { load } from './lib/data.mjs';
import { candidateCases, employerCases, humanGoldCases } from './lib/cases.mjs';
import { auc, fmt, shuffle } from './lib/metrics.mjs';
import { candidateMetrics, candidateTable, employerMetrics, employerTable } from './lib/report.mjs';

const { jobs, resumes, pairs } = load();

// ---------- TF-IDF over every job and resume ----------
const STOP = new Set('a an and are as at be by for from has have in is it its of on or that the this to was were will with you your we our us they their who what not all can may must should would job role work team experience years skills ability strong including'.split(' '));
const tok = (t) => String(t).toLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').split(' ').filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w));
const docs = new Map([...jobs, ...resumes].map(([id, t]) => [id, tok(t)]));
const df = new Map();
for (const ws of docs.values()) for (const w of new Set(ws)) df.set(w, (df.get(w) || 0) + 1);
const N = docs.size;
const vecCache = new Map();
const vec = (id) => {
  if (vecCache.has(id)) return vecCache.get(id);
  const tf = new Map(); for (const w of docs.get(id)) tf.set(w, (tf.get(w) || 0) + 1);
  const v = new Map(); let norm = 0;
  for (const [w, c] of tf) { const x = (1 + Math.log(c)) * Math.log(N / (df.get(w) || 1)); v.set(w, x); norm += x * x; }
  norm = Math.sqrt(norm) || 1; for (const [w, x] of v) v.set(w, x / norm);
  vecCache.set(id, v); return v;
};
const cosine = (a, b) => { const va = vec(a); const vb = vec(b); let s = 0; for (const [w, x] of va) if (vb.has(w)) s += x * vb.get(w); return s; };

// ---------- "Keyword ATS": share of the JD's 25 most distinctive terms found in the resume ----------
const keywords = (jobId) => [...vec(jobId)].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([w]) => w);
const keywordAts = (jobId, resumeId) => { const kw = keywords(jobId); const rs = new Set(docs.get(resumeId)); return kw.filter((w) => rs.has(w)).length / kw.length; };

// ---------- Label-leak shortcuts (they never read the other side): how much the labels reward memorising ----------
const byResume = new Map(); const byJob = new Map();
for (const p of pairs) { (byResume.get(p.resumeId) || byResume.set(p.resumeId, []).get(p.resumeId)).push(p); (byJob.get(p.jobId) || byJob.set(p.jobId, []).get(p.jobId)).push(p); }
const looMean = (list, self) => { const o = list.filter((x) => x !== self); return o.length ? o.reduce((s, x) => s + x.rel, 0) / o.length : 0; };

let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const METHODS = {
  Random: () => rnd(),
  'Keyword ATS (top-25 JD terms)': (p) => keywordAts(p.jobId, p.resumeId),
  'TF-IDF cosine': (p) => cosine(p.jobId, p.resumeId),
};
const score = (fn, ps) => ps.map((p, i) => ({ rel: p.rel, score: fn(p), tiebreak: i }));

// Candidate question
const cand = candidateCases();
const candRows = Object.entries({ ...METHODS, 'Job-popularity shortcut (ignores the resume)': (p) => looMean(byJob.get(p.jobId), p) })
  .map(([name, fn]) => [name, candidateMetrics(cand.map((c) => score(fn, c.pairs)))]);

// Employer question
const emp = employerCases();
const jobNames = emp.map((c) => jobs.get(c.jobId).replace(/\s+/g, ' ').slice(0, 40).replace(/\|/g, '/'));
const empRows = Object.entries({ ...METHODS, 'Resume-prior shortcut (ignores the job)': (p) => looMean(byResume.get(p.resumeId), p) })
  .map(([name, fn]) => [name, employerMetrics(emp.map((c) => score(fn, c.pairs)))]);

// Human-gold check (fit vs no fit, judged against the hand labels)
const gold = humanGoldCases();
const goldRows = Object.entries(METHODS).map(([name, fn]) => {
  const s = gold.map((p, i) => ({ ...p, score: fn(p), tiebreak: i }));
  return `| ${name} | ${fmt(auc(s))} | ${fmt(auc(s.map((x) => ({ ...x, rel: x.datasetRel }))))} |`;
});
const agree = gold.filter((p) => (p.rel >= 1) === (p.datasetRel >= 1)).length / gold.length;

const md = `# Baselines (no model calls)

Data: cnamuangtoun/resume-job-description-fit (7,987 clean pairs, 351 jobs, 643 resumes), with the human re-labels
and split from the benchmark audit. "Relevant/qualified" = Potential Fit or Good Fit.

## Candidate: one person, 30 jobs: how many are really relevant?
${cand.length} candidates × 30 labelled jobs each (seed 42).

${candidateTable(candRows)}

## Employer: ~100 applicants for one role: are the top picks qualified?
${empRows[0][1].length} roles with the most labelled applicants.

${employerTable(empRows, jobNames)}

## Human-gold check (150 hand-labelled pairs)
The dataset's own labels agree with the human labels on fit-vs-no-fit for only ${fmt(agree * 100, 0)}% of these pairs, so every number above carries that much label noise.

| Method | AUC vs human labels | AUC vs dataset labels |
|---|---|---|
${goldRows.join('\n')}
`;
mkdirSync('eval/results', { recursive: true });
writeFileSync('eval/results/baselines.md', md);
console.log(md);
