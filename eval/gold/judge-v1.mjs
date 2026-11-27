// v1 matcher judgements for the 400 gold pairs (judged in a Claude Code session; labels are only needed for scoring).
//   node eval/gold/judge-v1.mjs export   -> batches for the pairs not yet judged (reuses the 150 from eval/results/gold-session)
//   node eval/gold/judge-v1.mjs score    -> v1 vs the gold labels (final or provisional), overall and by source
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from '../lib/data.mjs';
import { goldSetCases } from '../lib/cases.mjs';
import { auc, confusion, fmt, shuffle, pairedAucDiff } from '../lib/metrics.mjs';
import { fitScore, decideVerdict } from '../../src/candidate/jobs.mjs';

const OUT = 'eval/results/gold400-session'; const PREV = 'eval/results/gold-session';
const step = process.argv[2];
const k = (j, r) => `${j}|${r}`;
const prevKey = JSON.parse(readFileSync(join(PREV, 'key.json'), 'utf8')); // c001 -> "job|resume"
const judgedKeys = new Set(Object.values(prevKey));

if (step === 'export') {
  const { jobs, resumes } = load();
  const list = JSON.parse(readFileSync('eval/gold/pairs.json', 'utf8')).filter((p) => !judgedKeys.has(k(p.jobId, p.resumeId)));
  const src = JSON.parse(readFileSync(join(PREV, 'batches', readdirSync(join(PREV, 'batches'))[0]), 'utf8'));
  const key = {}; const cases = shuffle(list, 17).map((p, i) => { const id = `n${String(i + 1).padStart(3, '0')}`; key[id] = k(p.jobId, p.resumeId); return { id, candidate_resume: resumes.get(p.resumeId).replace(/\s+/g, ' ').trim(), candidate_preferences: src.cases[0].candidate_preferences, job_posting: jobs.get(p.jobId).replace(/\s+/g, ' ').trim() }; });
  mkdirSync(join(OUT, 'batches'), { recursive: true }); mkdirSync(join(OUT, 'out'), { recursive: true });
  let b = 0; for (let i = 0; i < cases.length; i += 18) writeFileSync(join(OUT, 'batches', `g4_${String(++b).padStart(2, '0')}.json`), JSON.stringify({ system_prompt: src.system_prompt, task: src.task, output_fields: src.output_fields, cases: cases.slice(i, i + 18) }, null, 1));
  writeFileSync(join(OUT, 'key.json'), JSON.stringify(key, null, 1));
  console.log(`${cases.length} new pairs to judge -> ${b} batches (${judgedKeys.size} reused from ${PREV})`);
} else if (step === 'score') {
  const rows = new Map();
  const ingest = (dir, keyMap) => { if (!existsSync(join(dir, 'out'))) return; for (const f of readdirSync(join(dir, 'out')).filter((x) => x.endsWith('.json'))) for (const j of JSON.parse(readFileSync(join(dir, 'out', f), 'utf8'))) { const key = keyMap[j.id]; if (!key) continue; const fit = { ...j, dealbreakersHit: j.dealbreakersHit || [] }; const s = fitScore(fit); rows.set(key, { score: s, skillFit: Number(j.skillFit), shortlisted: decideVerdict(fit, s) !== 'skip' }); } };
  ingest(PREV, prevKey); ingest(OUT, existsSync(join(OUT, 'key.json')) ? JSON.parse(readFileSync(join(OUT, 'key.json'), 'utf8')) : {});
  const gold = goldSetCases();
  const src = new Map(JSON.parse(readFileSync('eval/gold/pairs.json', 'utf8')).map((p) => [k(p.jobId, p.resumeId), p.source]));
  // --pilot: only the pilot pairs (eval/results/gold400-session/pilot30.json)
  const pilotKeys = process.argv.includes('--pilot') ? new Set(JSON.parse(readFileSync(join(OUT, 'pilot30.json'), 'utf8')).map((id) => JSON.parse(readFileSync(join(OUT, 'key.json'), 'utf8'))[id])) : null;
  const items = gold.map((g, i) => ({ ...g, ...rows.get(k(g.jobId, g.resumeId)), source: src.get(k(g.jobId, g.resumeId)), tiebreak: i })).filter((x) => x.score != null && (!pilotKeys || pilotKeys.has(k(x.jobId, x.resumeId))));
  const block = (name, xs) => { if (!xs.length) return `| ${name} | 0 | – | – | – | – | – |`; const c = confusion(xs, (x) => x.shortlisted); const cg = confusion(xs.filter((x) => x.rel >= 1), (x) => x.shortlisted, 2); return `| ${name} | ${xs.length} | ${fmt(auc(xs))} | ${fmt(auc(xs.map((x) => ({ ...x, rel: x.datasetRel }))))} | ${fmt(c.precision)} | ${fmt(c.recall)} | ${fmt(auc(xs.filter((x) => x.rel >= 1).map((x) => ({ ...x, rel: x.rel === 2 ? 1 : 0 }))))} |`; };
  const skill = pairedAucDiff(items.map((x) => x.rel), items.map((x) => x.score), items.map((x) => x.skillFit));
  const md = `# v1 matcher vs the 400-pair gold set${gold.provisional ? ' (PROVISIONAL: agreed pairs only)' : ''}

Gold labels: ${gold.provisional ? `${gold.length} pairs where all model annotators agree (${gold.excluded} disagreements excluded until tie-break)` : `${gold.length} final pairs (agreed + adjudicated)`}. Judged pairs available: ${rows.size}/400.
Labels come from model annotators (silver), validated in eval/gold/trust.md against the audit's human labels.

| Slice | Pairs | AUC vs gold | AUC vs dataset | Shortlist precision | Shortlist recall | AUC good vs potential |
|---|---|---|---|---|---|---|
${block('All', items)}
${block('Audit-150 pairs', items.filter((x) => x.source === 'audit150'))}
${block('New pairs', items.filter((x) => x.source === 'new'))}
${block('Tie-broken gold labels', items.filter((x) => x.goldHow === 'adjudicated'))}
${block('Agreed gold labels', items.filter((x) => x.goldHow === 'agreed'))}

Shipped fit score vs skill-fit only: AUC difference ${fmt(skill.diff, 3)} (95% CI ${fmt(skill.ci[0], 3)}..${fmt(skill.ci[1], 3)}).
`;
  writeFileSync(pilotKeys ? 'eval/results/gold400-v1-pilot30.md' : 'eval/results/gold400-v1.md', md); console.log(md);
} else console.log('usage: node eval/gold/judge-v1.mjs export|score');
