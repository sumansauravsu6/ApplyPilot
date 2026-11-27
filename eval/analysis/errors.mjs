// Error analysis of the matcher on the 150 human-labelled pairs: where does it go wrong, and why?
//   node eval/analysis/errors.mjs
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { load } from '../lib/data.mjs';
import { auc, fmt } from '../lib/metrics.mjs';
import { totalMonths } from '../../src/match/timeline.mjs';
import { LEVELS } from '../../src/match/schemas.mjs';

const { jobs, resumes } = load();
const v1Key = JSON.parse(readFileSync('eval/results/gold-session/key.json', 'utf8'));
const v1 = readFileSync('eval/results/gold-session/results.jsonl', 'utf8').trim().split('\n').map(JSON.parse).map((r) => ({ ...r, key: v1Key[r.id] }));
const v2 = new Map(readFileSync('eval/results/v2-gold/results.jsonl', 'utf8').trim().split('\n').map(JSON.parse).map((r) => [r.key, r]));
const D = 'eval/results/v2-gold';
const ext = Object.assign({}, ...readdirSync(`${D}/extract/out`).map((f) => JSON.parse(readFileSync(`${D}/extract/out/${f}`, 'utf8'))));
const blind = Object.fromEntries(Object.entries(JSON.parse(readFileSync(`${D}/doc-key.json`, 'utf8'))).map(([b, id]) => [id, b]));
const NOW = new Date('2024-06-01'); // resumes in this dataset predate 2024; "Present" is anchored to the dataset era

const lvl = (l) => ({ entry: 0, mid: 1, senior: 2, lead: 3, manager: 3, director_plus: 4 }[l] ?? null);
const words = (s) => new Set(String(s).toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3));
const overlap = (a, b) => { const A = words(a); const B = words(b); return [...A].filter((w) => B.has(w)).length / Math.max(1, Math.min(A.size, B.size)); };

// cheap lexical similarity (TF-IDF cosine) for the prefilter question
const STOP = new Set('with from that this have will your their they were been into about which experience work team skills ability years must strong including'.split(' '));
const tok = (t) => String(t).toLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').split(' ').filter((w) => w.length > 2 && !STOP.has(w));
const docs = [...jobs.values(), ...resumes.values()].map((t) => new Set(tok(t)));
const df = new Map(); for (const d of docs) for (const w of d) df.set(w, (df.get(w) || 0) + 1);
const vec = (t) => { const tf = new Map(); for (const w of tok(t)) tf.set(w, (tf.get(w) || 0) + 1); const v = new Map(); let n = 0; for (const [w, c] of tf) { const x = (1 + Math.log(c)) * Math.log(docs.length / (df.get(w) || 1)); v.set(w, x); n += x * x; } n = Math.sqrt(n) || 1; for (const [w, x] of v) v.set(w, x / n); return v; };
const cos = (a, b) => { let s = 0; for (const [w, x] of a) if (b.has(w)) s += x * b.get(w); return s; };

const rows = v1.map((r) => {
  const [jobId, resumeId] = r.key.split('|');
  const req = ext[blind[jobId]]; const evi = ext[blind[resumeId]]; const w = v2.get(r.key);
  const jl = lvl(req.role.level); const cl = lvl(evi.profile.currentLevel);
  const minYears = Math.max(0, ...req.requirements.map((q) => q.minYears || 0));
  const years = totalMonths(evi.roles, NOW) / 12;
  return {
    id: r.id, human: r.human, dataset: r.dataset, v1: r.score, verdict: r.verdict, why: r.why,
    levelGap: jl != null && cl != null ? cl - jl : null, // negative = candidate below the role's level
    yearsShort: minYears ? Math.max(0, minYears - years) : 0, minYears, years,
    functionMatch: overlap(req.role.function, evi.profile.functions.join(' ')),
    roleOverall: w?.x.roleOverall ?? null, mustMissing: w?.x.mustNotMet ?? null, nReq: req.requirements.length,
    tfidf: cos(vec(jobs.get(jobId)), vec(resumes.get(resumeId))),
  };
});

const rel = (r) => r.human >= 1;
const sl = (r) => r.verdict !== 'skip';
const FN = rows.filter((r) => rel(r) && !sl(r)); const FP = rows.filter((r) => !rel(r) && sl(r)); const TP = rows.filter((r) => rel(r) && sl(r)); const TN = rows.filter((r) => !rel(r) && !sl(r));
const mean = (a, f) => (a.length ? a.reduce((s, r) => s + (f(r) ?? 0), 0) / a.length : NaN);
const share = (a, f) => (a.length ? a.filter(f).length / a.length : NaN);
const profile = (name, a) => `| ${name} | ${a.length} | ${fmt(mean(a, (r) => r.v1), 0)} | ${fmt(share(a, (r) => r.levelGap != null && r.levelGap < 0))} | ${fmt(share(a, (r) => r.yearsShort >= 2))} | ${fmt(mean(a, (r) => r.functionMatch))} | ${fmt(share(a, (r) => (r.human >= 1) !== (r.dataset >= 1)))} | ${fmt(mean(a, (r) => r.tfidf))} |`;

const A = (f) => fmt(auc(rows.map((r, i) => ({ rel: r.human, score: f(r), tiebreak: i }))));
// Where are the hard cases? Score bands.
const bands = [[0, 15], [15, 35], [35, 60], [60, 101]].map(([lo, hi]) => { const g = rows.filter((r) => r.v1 >= lo && r.v1 < hi); return `| ${lo}–${hi - 1} | ${g.length} | ${fmt(share(g, rel))} |`; });
// Cheap-prefilter question: if TF-IDF skips the bottom X% of pairs, what share of relevant ones is lost?
const byT = [...rows].sort((a, b) => a.tfidf - b.tfidf);
const pre = [0.2, 0.3, 0.5].map((p) => { const cut = byT.slice(0, Math.round(rows.length * p)); return `| bottom ${p * 100}% by TF-IDF | ${cut.length} | ${cut.filter(rel).length} of ${rows.filter(rel).length} relevant lost (${fmt((100 * cut.filter(rel).length) / rows.filter(rel).length, 0)}%) |`; });
const byV1 = [...rows].sort((a, b) => a.v1 - b.v1);
const pre1 = [0.3, 0.5].map((p) => { const cut = byV1.slice(0, Math.round(rows.length * p)); return `| bottom ${p * 100}% by v1 score (for comparison) | ${cut.length} | ${cut.filter(rel).length} relevant lost (${fmt((100 * cut.filter(rel).length) / rows.filter(rel).length, 0)}%) |`; });
// Disagreement between v1 and v2's role judgement: who is right?
const dis = rows.filter((r) => r.roleOverall != null && (r.v1 >= 35) !== (r.roleOverall >= 0.5));
const v1Right = dis.filter((r) => (r.v1 >= 35) === rel(r)).length;

const md = `# Error analysis: where the matcher goes wrong (150 human-labelled pairs)

Shortlist = v1 verdict apply/stretch (current thresholds). Level, years and function come from the v2 extractions; years are computed from role dates.

| Group | Pairs | Mean v1 score | Candidate below role level | ≥2 years short of stated minimum | Function word overlap | Dataset label disagrees with human | TF-IDF similarity |
|---|---|---|---|---|---|---|---|
${profile('Missed relevant (FN)', FN)}
${profile('Wrongly shortlisted (FP)', FP)}
${profile('Correct shortlist (TP)', TP)}
${profile('Correct skip (TN)', TN)}

## Single signals (AUC vs human labels)
| Signal | AUC |
|---|---|
| v1 score | ${A((r) => r.v1)} |
| v2 role overall | ${A((r) => r.roleOverall ?? 0.5)} |
| level gap (candidate − role) | ${A((r) => r.levelGap ?? 0)} |
| years short of minimum (negated) | ${A((r) => -r.yearsShort)} |
| function overlap | ${A((r) => r.functionMatch)} |
| TF-IDF similarity | ${A((r) => r.tfidf)} |

## Where the hard cases sit (v1 score bands)
| v1 score | Pairs | Share relevant |
|---|---|---|
${bands.join('\n')}

## Could a cheap prefilter skip pairs before the LLM?
| Skip | Pairs skipped | Relevant lost |
|---|---|---|
${pre.join('\n')}
${pre1.join('\n')}

## v1 vs v2 role judgement disagreements
${dis.length} pairs where they disagree on shortlist/skip; v1 is right on ${v1Right}, v2 role judgement on ${dis.length - v1Right}.

## The missed relevant pairs (FN), with v1's own reason
${FN.slice(0, 25).map((r) => `- ${r.id} (human ${r.human === 2 ? 'Good' : 'Potential'}, dataset ${['No', 'Potential', 'Good'][r.dataset]}, v1 ${r.v1}, level gap ${r.levelGap}, ${r.minYears ? `${r.years.toFixed(1)}/${r.minYears} yrs` : 'no min years'}): ${r.why}`).join('\n')}
`;
mkdirSync('eval/results/analysis', { recursive: true });
writeFileSync('eval/results/analysis/errors.md', md);
writeFileSync('eval/results/analysis/errors.jsonl', rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(md);
