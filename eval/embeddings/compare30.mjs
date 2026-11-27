// Embedding matchers vs the v1 LLM judge on 30 human-labelled pairs (held out), plus a threshold fix tuned on the other 120.
//   cd eval/embeddings && npm install && node compare30.mjs [model ...]
// Free and local (transformers.js, CPU). Models download once into eval/embeddings/.models.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline, env } from '@huggingface/transformers';
import { load } from '../lib/data.mjs';
import { auc, confusion, fmt, shuffle } from '../lib/metrics.mjs';
import { fitScore } from '../../src/candidate/jobs.mjs';

process.chdir(join(import.meta.dirname, '..', '..'));
env.cacheDir = join(import.meta.dirname, '.models');
const MODELS = process.argv.slice(2).length ? process.argv.slice(2) : ['Xenova/bge-base-en-v1.5', 'Xenova/bge-large-en-v1.5'];
const QUERY = 'Represent this sentence for searching relevant passages: '; // bge retrieval instruction (JD side)

// ---------- data: the 150 human-labelled pairs, v1 judgements already on disk ----------
const { pairs, jobs, resumes } = load();
const k = (j, r) => `${j}|${r}`;
const key = JSON.parse(readFileSync('eval/results/gold-session/key.json', 'utf8'));
const v1 = new Map();
for (const f of readdirSync('eval/results/gold-session/out').filter((x) => x.endsWith('.json'))) for (const j of JSON.parse(readFileSync(join('eval/results/gold-session/out', f), 'utf8'))) {
  if (!key[j.id]) continue; const fit = { ...j, dealbreakersHit: j.dealbreakersHit || [] }; v1.set(key[j.id], { score: fitScore(fit), dealbreaker: fit.dealbreakersHit.length > 0 });
}
const human = pairs.filter((p) => p.humanLabel).map((p) => ({ ...p, rel: p.humanRel, v1: v1.get(k(p.jobId, p.resumeId)) })).filter((p) => p.v1);
// 30 held-out cases, stratified like the full set (Good / Potential / No in proportion), seed 42.
const by = (r) => shuffle(human.filter((p) => p.rel === r).sort((a, b) => k(a.jobId, a.resumeId).localeCompare(k(b.jobId, b.resumeId))), 42);
const quota = { 2: 8, 1: 7, 0: 15 };
const test = [2, 1, 0].flatMap((r) => by(r).slice(0, quota[r]));
const testKeys = new Set(test.map((p) => k(p.jobId, p.resumeId)));
const train = human.filter((p) => !testKeys.has(k(p.jobId, p.resumeId)));

// ---------- 1) threshold fix: tune on the 120, measure on the 30 ----------
const pick = (T) => (x) => !x.v1.dealbreaker && x.v1.score >= T;
const sweep = []; for (let T = 10; T <= 70; T++) { const c = confusion(train, pick(T)); sweep.push({ T, ...c, f1: (2 * c.precision * c.recall) / (c.precision + c.recall) }); }
// Candidate side: most recall while precision stays >= 0.80. Employer side: best F1 (balanced).
const candT = sweep.filter((s) => s.precision >= 0.8).sort((a, b) => b.recall - a.recall || b.T - a.T)[0];
const empT = [...sweep].sort((a, b) => b.f1 - a.f1 || b.T - a.T)[0];

// ---------- 2) embedding variants ----------
const words = (t) => t.toLowerCase().match(/[a-z][a-z+#.]{1,}/g) || [];
const STOP = new Set('the and for with you our are will your this that from have has who all can not but they their its was were been more any may such other into also about able work working team using use including within new well must role job company'.split(' '));
const docs = [...jobs.values(), ...resumes.values()];
const df = new Map(); for (const d of docs) for (const w of new Set(words(d))) df.set(w, (df.get(w) || 0) + 1);
const idf = (w) => Math.log(docs.length / (1 + (df.get(w) || 0)));
const tfidf = (t) => { const tf = new Map(); for (const w of words(t)) if (!STOP.has(w) && w.length > 2) tf.set(w, (tf.get(w) || 0) + 1); return new Map([...tf].map(([w, c]) => [w, c * idf(w)])); };
const keywords = (t, n = 25) => [...tfidf(t)].sort((a, b) => b[1] - a[1]).slice(0, n).map(([w]) => w);
const cosMap = (a, b) => { let d = 0, na = 0, nb = 0; for (const [w, x] of a) { na += x * x; if (b.has(w)) d += x * b.get(w); } for (const [, y] of b) nb += y * y; return d / Math.sqrt(na * nb || 1); };
const sentences = (t) => t.split(/(?<=[.!?;•])\s+|\s+[•·▪●-]\s+/).map((s) => s.trim()).filter((s) => s.length >= 25 && s.length <= 500);
const REQ = /\b(experience|years?|required|requirements?|qualifications?|must|proficien|knowledge|skills?|degree|ability|familiar|expert|certif|background|bachelor|master)\b/i;
const reqs = (jd) => { const s = sentences(jd); const r = s.filter((x) => REQ.test(x)); return (r.length >= 3 ? r : s).slice(0, 40); };
const chunks = (cv) => { const s = sentences(cv); const out = []; for (let i = 0; i < s.length; i += 2) out.push(s.slice(i, i + 2).join(' ')); return (out.length ? out : [cv.slice(0, 1500)]).slice(0, 80); };
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

const results = { 'TF-IDF cosine (no model)': test.map((p) => cosMap(tfidf(jobs.get(p.jobId)), tfidf(resumes.get(p.resumeId)))) };
for (const model of MODELS) {
  const t0 = Date.now();
  const fe = await pipeline('feature-extraction', model, { dtype: 'q8' });
  const cache = new Map();
  const emb = async (texts) => { const todo = [...new Set(texts.filter((t) => !cache.has(t)))]; for (let i = 0; i < todo.length; i += 16) { const o = await fe(todo.slice(i, i + 16), { pooling: 'cls', normalize: true }); const v = o.tolist(); todo.slice(i, i + 16).forEach((t, j) => cache.set(t, v[j])); } return texts.map((t) => cache.get(t)); };
  const short = model.split('/').pop();
  const whole = [], kw = [], req = [];
  for (const p of test) {
    const jd = jobs.get(p.jobId), cv = resumes.get(p.resumeId);
    const [a, b] = await emb([QUERY + jd, cv]); whole.push(dot(a, b)); // model truncates at 512 tokens
    const [c, d] = await emb([QUERY + keywords(jd).join(', '), keywords(cv).join(', ')]); kw.push(dot(c, d));
    const R = await emb(reqs(jd).map((x) => QUERY + x)); const C = await emb(chunks(cv));
    req.push(R.reduce((s, r) => s + Math.max(...C.map((c2) => dot(r, c2))), 0) / R.length); // requirement coverage
  }
  results[`${short}: whole text`] = whole;
  results[`${short}: keywords only (top-25 TF-IDF terms)`] = kw;
  results[`${short}: requirement coverage (each JD requirement vs best resume chunk)`] = req;
  console.log(`${short}: ${((Date.now() - t0) / 1000).toFixed(0)}s, ${cache.size} texts embedded`);
}

// ---------- 3) hybrid: v1 plus embedding coverage, rank-averaged with a fixed weight (not tuned on the test set) ----------
const rank = (xs) => { const o = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]); const r = Array(xs.length); o.forEach(([, i], j) => { r[i] = j / (xs.length - 1); }); return r; };
const v1s = test.map((p) => p.v1.score);
const bestEmb = Object.keys(results).filter((n) => n.includes('requirement coverage')).sort((a, b) => auc(test.map((p, i) => ({ rel: p.rel, score: results[b][i] }))) - auc(test.map((p, i) => ({ rel: p.rel, score: results[a][i] }))))[0];
results['v1 LLM judge (shipped)'] = v1s;
if (bestEmb) { const rv = rank(v1s), re = rank(results[bestEmb]); results[`hybrid: 0.8 x v1 + 0.2 x ${bestEmb.split(':')[0]} coverage`] = rv.map((x, i) => 0.8 * x + 0.2 * re[i]); }

// ---------- report ----------
const row = (name, xs) => `| ${name} | ${fmt(auc(test.map((p, i) => ({ rel: p.rel, score: xs[i] }))))} | ${fmt(auc(test.filter((p) => p.rel >= 1).map((p) => ({ rel: p.rel === 2 ? 1 : 0, score: xs[test.indexOf(p)] }))))} |`;
const cRow = (name, f) => { const c = confusion(test, f); return `| ${name} | ${c.selected} | ${fmt(c.precision)} | ${fmt(c.recall)} | ${c.fn} |`; };
const md = `# Embeddings and the threshold fix vs the v1 LLM judge (30 human-labelled pairs)

Test set: 30 of the audit's 150 human-labelled pairs, held out and stratified (Good ${quota[2]} / Potential ${quota[1]} / No ${quota[0]}; 15 fit, 15 no fit). Thresholds are tuned on the other 120 only.
With 30 cases one AUC point is about ±0.10 (95% CI half-width ≈ 0.15): read big gaps, not small ones.

## Ranking: does the method put real fits above non-fits?

| Method | AUC fit vs no fit | AUC good vs potential |
|---|---|---|
${Object.entries(results).map(([n, xs]) => row(n, xs)).join('\n')}

## Threshold fix (v1 judgements unchanged, only the cut-off moves)

Tuned on the 120 training pairs: precision-first = most recall while precision ≥ 0.80 → shortlist at score ≥ **${candT?.T}** (train precision ${fmt(candT?.precision)}, recall ${fmt(candT?.recall)}); recall-first = best F1 → score ≥ **${empT.T}** (train precision ${fmt(empT.precision)}, recall ${fmt(empT.recall)}). Shipped: stretch ≥ 35.

| On the 30 held-out pairs | Shortlisted | Precision | Recall | Real fits missed |
|---|---|---|---|---|
${cRow('Shipped (score ≥ 35)', pick(35))}
${candT ? cRow(`Tuned, precision-first (score ≥ ${candT.T})`, pick(candT.T)) : ''}
${cRow(`Tuned, recall-first (score ≥ ${empT.T})`, pick(empT.T))}
`;
writeFileSync('eval/results/embeddings-30.md', md); console.log(md);
