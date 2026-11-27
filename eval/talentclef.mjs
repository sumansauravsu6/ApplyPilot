// TalentCLEF 2026 Task A (job -> person matching), external benchmark. CC-BY-4.0, Zenodo records 18449283 / 19652670.
// Development split (English): 10 job descriptions (queries), 472 resumes (corpus), qrels with the relevant resumes
// per job (unlisted = not relevant). Test qrels are hidden by the organisers.
//   node eval/talentclef.mjs            free baselines + prefilter recall (how many relevant survive a cheap top-k)
//   node eval/talentclef.mjs export K   blind batches for an LLM judge on each job's top-K by the cheap retriever
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fmt, mean } from './lib/metrics.mjs';

const DIR = 'eval/data/talentclef/traindev/TaskA/development/en';
if (!existsSync(DIR)) { console.error('missing TalentCLEF data: see eval/README.md (download TaskA.zip from Zenodo record 18449283 and extract with a zip tool that keeps extension-less files)'); process.exit(1); }
const read = (sub) => Object.fromEntries(readdirSync(join(DIR, sub)).map((f) => [f, readFileSync(join(DIR, sub, f), 'utf8')]));
const queries = read('queries'); const corpus = read('corpus');
const qrels = new Map();
for (const line of readFileSync(join(DIR, 'qrels.tsv'), 'utf8').trim().split('\n')) { const [q, , d, rel] = line.split('\t'); if (Number(rel) > 0) (qrels.get(q) || qrels.set(q, new Set()).get(q)).add(d); }

// --- cheap retrievers ---
const STOP = new Set('with from that this have will your their they were been into about which experience work team skills ability years must strong including role position company candidate'.split(' '));
const tok = (t) => String(t).toLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').split(' ').filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));
const all = [...Object.values(queries), ...Object.values(corpus)].map((t) => new Set(tok(t)));
const df = new Map(); for (const d of all) for (const w of d) df.set(w, (df.get(w) || 0) + 1);
const vec = (t) => { const tf = new Map(); for (const w of tok(t)) tf.set(w, (tf.get(w) || 0) + 1); const v = new Map(); let n = 0; for (const [w, c] of tf) { const x = (1 + Math.log(c)) * Math.log(all.length / (df.get(w) || 1)); v.set(w, x); n += x * x; } n = Math.sqrt(n) || 1; for (const [w, x] of v) v.set(w, x / n); return v; };
const cos = (a, b) => { let s = 0; for (const [w, x] of a) if (b.has(w)) s += x * b.get(w); return s; };
const cvec = new Map(Object.entries(corpus).map(([id, t]) => [id, vec(t)]));
// Title match: the job title (first line of the query) against the resume's role titles.
const titleOf = (q) => q.split('\n')[0];
const titleScore = (q, r) => { const qt = new Set(tok(titleOf(q))); const rt = tok(r.split(/\n/).filter((l) => /^[A-Z][A-Za-z/&,\- ]{3,60}$/.test(l.trim())).join(' ')); return rt.filter((w) => qt.has(w)).length / Math.max(1, qt.size); };

const rank = (qid, scorer) => Object.keys(corpus).map((d) => ({ d, s: scorer(qid, d) })).sort((a, b) => b.s - a.s).map((x) => x.d);
const ap = (ranked, rel) => { let hits = 0; let sum = 0; ranked.forEach((d, i) => { if (rel.has(d)) { hits++; sum += hits / (i + 1); } }); return rel.size ? sum / rel.size : NaN; };
const ndcg10 = (ranked, rel) => { const dcg = ranked.slice(0, 10).reduce((s, d, i) => s + (rel.has(d) ? 1 / Math.log2(i + 2) : 0), 0); const ideal = Array.from({ length: Math.min(10, rel.size) }, (_, i) => 1 / Math.log2(i + 2)).reduce((a, b) => a + b, 0); return ideal ? dcg / ideal : NaN; };
const recallAt = (ranked, rel, k) => ranked.slice(0, k).filter((d) => rel.has(d)).length / rel.size;

const METHODS = {
  'Random': (q, d) => (parseInt(d, 10) * 2654435761 + parseInt(q, 10)) % 1000003,
  'TF-IDF cosine': (q, d) => cos(vec(queries[q]), cvec.get(d)),
  'Title overlap': (q, d) => titleScore(queries[q], corpus[d]),
  'TF-IDF + title': (q, d) => cos(vec(queries[q]), cvec.get(d)) + 0.5 * titleScore(queries[q], corpus[d]),
};

if (process.argv[2] === 'export') {
  const K = Number(process.argv[3] || 50);
  const OUT = 'eval/results/talentclef'; mkdirSync(join(OUT, 'batches'), { recursive: true }); mkdirSync(join(OUT, 'out'), { recursive: true });
  const src = JSON.parse(readFileSync(join('eval/results/gold-session/batches', readdirSync('eval/results/gold-session/batches')[0]), 'utf8'));
  const cases = []; const key = {}; let n = 0;
  for (const q of Object.keys(queries)) for (const d of rank(q, METHODS['TF-IDF + title']).slice(0, K)) { const id = `t${String(++n).padStart(4, '0')}`; key[id] = { q, d }; cases.push({ id, candidate_resume: corpus[d], candidate_preferences: src.cases[0].candidate_preferences, job_posting: queries[q] }); }
  for (let i = 0, b = 0; i < cases.length; i += 15) writeFileSync(join(OUT, 'batches', `tc_${String(++b).padStart(2, '0')}.json`), JSON.stringify({ system_prompt: src.system_prompt, task: src.task, output_fields: src.output_fields, cases: cases.slice(i, i + 15) }, null, 1));
  writeFileSync(join(OUT, 'key.json'), JSON.stringify(key, null, 1));
  console.log(`${cases.length} judgements (top-${K} per job) -> ${Math.ceil(cases.length / 15)} batches in ${OUT}/batches`);
} else {
  const rows = Object.entries(METHODS).map(([name, f]) => {
    const per = Object.keys(queries).map((q) => { const r = rank(q, f); const rel = qrels.get(q) || new Set(); return { ap: ap(r, rel), nd: ndcg10(r, rel), r50: recallAt(r, rel, 50), r100: recallAt(r, rel, 100), r200: recallAt(r, rel, 200) }; });
    return `| ${name} | ${fmt(mean(per.map((p) => p.ap)))} | ${fmt(mean(per.map((p) => p.nd)))} | ${fmt(mean(per.map((p) => p.r50)))} | ${fmt(mean(per.map((p) => p.r100)))} | ${fmt(mean(per.map((p) => p.r200)))} |`;
  });
  const relPer = mean([...qrels.values()].map((s) => s.size));
  const md = `# TalentCLEF 2026 Task A (development, English): free baselines

${Object.keys(queries).length} jobs, ${Object.keys(corpus).length} resumes, ~${fmt(relPer, 0)} relevant resumes per job (${fmt((100 * relPer) / Object.keys(corpus).length, 0)}%). Each method ranks all resumes for each job.

| Method | MAP | nDCG@10 | Recall@50 | Recall@100 | Recall@200 |
|---|---|---|---|---|---|
${rows.join('\n')}

Recall@K answers the prefilter question: if the LLM only judges each job's top-K by this cheap method, what share of the relevant resumes does it ever see?
`;
  mkdirSync('eval/results', { recursive: true }); writeFileSync('eval/results/talentclef-baselines.md', md); console.log(md);
}
