import { load } from './data.mjs';
import { shuffle } from './metrics.mjs';

// Case sets for the two questions, chosen deterministically (seed 42) so every run uses the same data.
//
// Candidate: "a candidate gets 30 jobs: how many are really relevant?"
//   resumes with >= 30 labelled JDs that include at least 3 relevant and 3 irrelevant JDs; 30 JDs each.
// Employer: "100 applicants for one role: are the ones we select really qualified?"
//   the JDs with the most labelled resumes (all three label levels present); up to 100 resumes each.
// Human gold: the 150 pairs the benchmark audit re-labelled by hand (the more trustworthy labels).

const group = (pairs, key) => {
  const m = new Map();
  for (const p of pairs) (m.get(p[key]) || m.set(p[key], []).get(p[key])).push(p);
  return m;
};
const count = (ps, thr = 1) => ps.filter((p) => p.rel >= thr).length;

export function candidateCases({ resumes = 10, jobsPer = 30 } = {}) {
  const { pairs } = load();
  const eligible = [...group(pairs, 'resumeId')].filter(([, ps]) => ps.length >= jobsPer && count(ps) >= 3 && ps.length - count(ps) >= 3);
  return shuffle(eligible.sort(([a], [b]) => a.localeCompare(b))).slice(0, resumes)
    .map(([resumeId, ps]) => ({ resumeId, pairs: shuffle([...ps].sort((a, b) => a.jobId.localeCompare(b.jobId)), 7).slice(0, jobsPer) }));
}

export function employerCases({ jobs = 3, resumesPer = 100 } = {}) {
  const { pairs } = load();
  const eligible = [...group(pairs, 'jobId')].filter(([, ps]) => ps.length >= 60 && new Set(ps.map((p) => p.rel)).size === 3 && count(ps, 2) >= 5);
  return eligible.sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, jobs)
    .map(([jobId, ps]) => ({ jobId, pairs: shuffle([...ps].sort((a, b) => a.resumeId.localeCompare(b.resumeId)), 11).slice(0, resumesPer) }));
}

export function humanGoldCases() {
  return load().pairs.filter((p) => p.humanLabel).map((p) => ({ ...p, rel: p.humanRel, datasetRel: p.rel }));
}

// ---------- The 400-pair gold set (eval/gold) ----------
// Uses eval/gold/gold.jsonl when it exists (agreed + adjudicated). Before adjudication it falls back to the annotator
// files in eval/gold/labels/: pairs where all annotators agree are used, disagreements are left out (and counted).
import { existsSync as _exists, readdirSync as _readdir, readFileSync as _read } from 'node:fs';
export function goldSetCases() {
  const { pairs } = load();
  const byKey = new Map(pairs.map((p) => [`${p.jobId}|${p.resumeId}`, p]));
  const meta = (p, label, how) => ({ ...byKey.get(`${p.jobId}|${p.resumeId}`), rel: label, label, datasetRel: byKey.get(`${p.jobId}|${p.resumeId}`).rel, pairId: p.pairId, goldHow: how });
  if (_exists('eval/gold/gold.jsonl')) {
    const rows = _read('eval/gold/gold.jsonl', 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    return Object.assign(rows.map((g) => meta(g, g.label, g.how)), { provisional: false, excluded: 0 });
  }
  const files = ['eval/gold/labels', 'eval/gold/llm-labels'].flatMap((d) => (_exists(d) ? _readdir(d).filter((f) => f.endsWith('.jsonl') && !/^llm-(agreed|comparison|disagreement)/.test(f)).map((f) => `${d}/${f}`) : []));
  if (files.length < 2) throw new Error('gold set not ready: need eval/gold/gold.jsonl or 2+ annotator files in eval/gold/labels/ or llm-labels/');
  const labels = new Map();
  for (const f of files) for (const l of _read(f, 'utf8').trim().split('\n').filter(Boolean)) { const r = JSON.parse(l); (labels.get(r.pairId) || labels.set(r.pairId, new Map()).get(r.pairId)).set(f, Number(r.label)); }
  const list = JSON.parse(_read('eval/gold/pairs.json', 'utf8'));
  const adjLines = _exists('eval/gold/adjudicated.jsonl') ? _read('eval/gold/adjudicated.jsonl', 'utf8').split(/\r?\n/).filter((l) => l.trim()) : [];
  const adj = new Map(adjLines.map((l) => JSON.parse(l)).map((r) => [r.pairId, r]));
  const out = []; let excluded = 0;
  for (const p of list) {
    const ls = [...(labels.get(p.pairId)?.values() || [])];
    if (ls.length < files.length) continue; // not labelled by everyone yet
    const d = adj.get(p.pairId);
    if (d?.exclude) { excluded++; continue; }
    if (new Set(ls).size === 1) out.push(meta(p, ls[0], 'agreed'));
    else if (d && d.label != null) out.push(meta(p, Number(d.label), 'adjudicated'));
    else excluded++;
  }
  return Object.assign(out, { provisional: true, excluded });
}
