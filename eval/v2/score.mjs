// Scores the v2 matcher against human labels and compares it with v1 on the same pairs.
//   node eval/v2/score.mjs --set gold [--write-weights]
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from '../lib/data.mjs';
import { auc, bootstrap, confusion, fmt } from '../lib/metrics.mjs';
import { decide, fitAndGap } from '../../src/match/index.mjs';
import { Adjudication, EvidenceSet, RequirementSet } from '../../src/match/schemas.mjs';
import { DEFAULT_WEIGHTS, FEATURES } from '../../src/match/aggregate.mjs';
import { crossValPredict, fitLogistic } from '../../src/match/fit.mjs';

const SET = process.argv.includes('--set') ? process.argv[process.argv.indexOf('--set') + 1] : 'gold';
const DIR = join('eval/results', `v2-${SET}`);
const readOut = (sub) => Object.assign({}, ...readdirSync(join(DIR, sub, 'out')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(DIR, sub, 'out', f), 'utf8'))));
const docKey = JSON.parse(readFileSync(join(DIR, 'doc-key.json'), 'utf8'));
const blindOf = Object.fromEntries(Object.entries(docKey).map(([b, id]) => [id, b]));
const pairKey = JSON.parse(readFileSync(join(DIR, 'pair-key.json'), 'utf8'));
const ext = readOut('extract'); const adj = readOut('adjudicate');
const { pairs, resumes } = load();
const byKey = new Map(pairs.map((p) => [`${p.jobId}|${p.resumeId}`, p]));
// v1 judgements on the same pairs (from eval/session), keyed by "jobId|resumeId"
const V1DIR = 'eval/results/gold-session';
const v1Key = existsSync(join(V1DIR, 'key.json')) ? JSON.parse(readFileSync(join(V1DIR, 'key.json'), 'utf8')) : {};
const v1 = existsSync(join(V1DIR, 'results.jsonl')) ? new Map(readFileSync(join(V1DIR, 'results.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).map((r) => [v1Key[r.id], r])) : new Map();

const rows = []; const problems = [];
for (const [pid, key] of Object.entries(pairKey)) {
  const [jobId, resumeId] = key.split('|'); const p = byKey.get(key);
  const a = Adjudication.safeParse(adj[pid]);
  if (!a.success) { problems.push(`${pid}: ${adj[pid] ? 'invalid adjudication' : 'missing adjudication'}`); continue; }
  const req = RequirementSet.parse(ext[blindOf[jobId]]); const evi = EvidenceSet.parse(ext[blindOf[resumeId]]);
  const d = decide(req, evi, resumes.get(resumeId), a.data, { weights: DEFAULT_WEIGHTS });
  const settled = d.results.filter((r) => r.source === 'code').length;
  rows.push({ pid, key, rel: SET === 'gold' ? p.humanRel : p.rel, datasetRel: p.rel, x: d.features, v2default: d.score, gate: d.gate, nReq: d.results.length, settled, unclear: d.results.filter((r) => r.verdict === 'unclear').length, dropped: d.droppedEvidence, v1: v1.get(key)?.score ?? null, v1skill: v1.get(key)?.skillFit ?? null, fit: fitAndGap(req, d), roleNote: a.data.roleFit.note });
}
const y = rows.map((r) => (r.rel >= 1 ? 1 : 0));
const cv = (features) => crossValPredict(rows.map((r) => r.x), y, { features });
const PRED = {
  'v2 all features (fitted, 5-fold CV)': cv(FEATURES),
  'v2 requirements only (CV)': cv(['must', 'nice', 'mustNotMet', 'unclear']),
  'v2 role judgement only (CV)': cv(['roleOverall', 'roleSeniority', 'roleTrajectory']),
};
const A = (scores, rel = (r) => r.rel) => auc(rows.map((r, i) => ({ rel: rel(r), score: scores[i], tiebreak: i })));
const v1s = rows.map((r) => r.v1 ?? 0); const v2d = rows.map((r) => r.v2default); const v2cv = PRED['v2 all features (fitted, 5-fold CV)'];

// Precision/recall at matched shortlist sizes (same number of picks as v1's current shortlist)
const pr = (scores, k) => { const order = scores.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0]).slice(0, k).map(([, i]) => i); const tp = order.filter((i) => rows[i].rel >= 1).length; const pos = rows.filter((r) => r.rel >= 1).length; return { p: tp / k, r: tp / pos }; };
const ks = [30, 55, 75];
const prRows = [['v1 (shipped)', v1s], ['v2 default weights', v2d], ['v2 fitted (CV)', v2cv]].map(([n, s]) => `| ${n} | ${ks.map((k) => { const x = pr(s, k); return `${fmt(x.p)} / ${fmt(x.r)}`; }).join(' | ')} |`);

const gates = rows.reduce((o, r) => ((o[r.gate] = (o[r.gate] || 0) + 1), o), {});
const gateRel = Object.fromEntries(Object.keys(gates).map((g) => [g, fmt(rows.filter((r) => r.gate === g && r.rel >= 1).length / gates[g])]));
const settledShare = rows.reduce((s, r) => s + r.settled, 0) / rows.reduce((s, r) => s + r.nReq, 0);
const unclearShare = rows.reduce((s, r) => s + r.unclear, 0) / rows.reduce((s, r) => s + r.nReq, 0);
const finalW = fitLogistic(rows.map((r) => r.x), y);
const aucCi = (scores) => { const b = []; let s = 5; const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31); for (let it = 0; it < 1000; it++) { const idx = rows.map(() => Math.floor(rnd() * rows.length)); b.push(auc(idx.map((i, j) => ({ rel: rows[i].rel, score: scores[i], tiebreak: j })))); } b.sort((a, c) => a - c); return `[${fmt(b[25])}, ${fmt(b[975])}]`; };
const example = rows.find((r) => r.rel === 2 && r.nReq >= 6) || rows[0];

const md = `# v2 decision harness vs v1: ${SET} set

${rows.length} pairs${problems.length ? ` (problems: ${problems.join('; ')})` : ''}. Labels: ${SET === 'gold' ? 'human (hand-labelled by the benchmark audit)' : 'dataset'}. v2 = extract once, compare in code, adjudicate only unsettled requirements, plus a role-level judgement; aggregation weights fitted with 5-fold cross-validation (every v2-fitted number below is out-of-sample).

## Ranking quality (AUC, fit vs no fit)

| Matcher | AUC | 95% CI |
|---|---|---|
| v1 shipped fit score | ${fmt(A(v1s))} | ${aucCi(v1s)} |
| v1 skill-fit only | ${fmt(A(rows.map((r) => r.v1skill ?? 0)))} | |
| v2, hand-set default weights | ${fmt(A(v2d))} | ${aucCi(v2d)} |
${Object.entries(PRED).map(([n, s]) => `| ${n} | ${fmt(A(s))} | ${n.startsWith('v2 all') ? aucCi(s) : ''} |`).join('\n')}
| v2 role "overall" alone (raw) | ${fmt(A(rows.map((r) => r.x.roleOverall)))} | |
| v2 must-have credit alone (raw) | ${fmt(A(rows.map((r) => r.x.must)))} | |

## Shortlist quality at the same shortlist size (precision / recall, human labels)

| Matcher | top 30 | top 55 | top 75 |
|---|---|---|---|
${prRows.join('\n')}

## How v2 decided
- Requirements per job: ${fmt(rows.reduce((s, r) => s + r.nReq, 0) / rows.length, 1)} on average. **${fmt(settledShare * 100, 0)}% settled by code** (no model call); the rest adjudicated. ${fmt(unclearShare * 100, 0)}% ended "unclear" (e.g. work authorization not stated).
- Evidence items dropped because their "verbatim" quote was not in the resume: ${rows.reduce((s, r) => s + r.dropped, 0)} across ${rows.length} pairs (per-resume extraction is shared across pairs, so this counts repeats).
- Gate: ${Object.entries(gates).map(([g, n]) => `${g} ${n} (${gateRel[g]} relevant)`).join(', ')}.
- Fitted weights (all ${rows.length} pairs): ${Object.entries(finalW).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ')}.

## Example Fit & Gap (${example.pid}, human label ${example.rel === 2 ? 'Good Fit' : example.rel === 1 ? 'Potential Fit' : 'No Fit'}, v2 score ${example.v2default})
| Requirement | Importance | Verdict | Decided by | Evidence |
|---|---|---|---|---|
${example.fit.map((f) => `| ${f.requirement.slice(0, 70).replace(/\|/g, '/')} | ${f.importance} | ${f.verdict} | ${f.decidedBy} | ${(f.evidence[0] || f.reason || '').slice(0, 80).replace(/\|/g, '/')} |`).join('\n')}

Role judgement: ${example.roleNote}
`;
writeFileSync(join(DIR, 'summary.md'), md);
writeFileSync(join(DIR, 'results.jsonl'), rows.map(({ fit, ...r }) => JSON.stringify(r)).join('\n') + '\n');
if (process.argv.includes('--write-weights')) {
  writeFileSync(new URL('../../src/match/weights.json', import.meta.url), JSON.stringify({ fittedOn: `${SET} (${rows.length} pairs, human labels)`, at: new Date().toISOString().slice(0, 10), cvAuc: Number(A(v2cv).toFixed(3)), weights: finalW }, null, 1));
  console.log('wrote src/match/weights.json');
}
console.log(md);
