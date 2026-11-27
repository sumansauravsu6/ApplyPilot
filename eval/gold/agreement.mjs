// Agreement between annotators, how far each can be trusted, the tie-break worklist, and the gold set.
//   node eval/gold/agreement.mjs
// Inputs:  eval/gold/labels/<annotator>.jsonl   lines {"pairId":"g001","label":0|1|2,"note":"..."}  (one file per annotator)
//          eval/gold/adjudicated.jsonl          optional tie-break lines {"pairId":"g012","label":1,"note":"..."} or {"pairId":"g012","exclude":true}
// Outputs: eval/gold/trust.md                   each annotator vs the audit's human labels and vs the dataset
//          eval/gold/adjudicate.md, eval/gold/tiebreak/batch.json   the disagreements, for a person or a third model
//          eval/gold/gold.jsonl                  ONLY when every pair has every label and no disagreement is pending
//          eval/gold/gold.partial.jsonl          otherwise (the runners then use agreed pairs only; see eval/lib/cases.mjs)
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { krippendorffAlpha, fmt } from '../lib/metrics.mjs';
import { load } from '../lib/data.mjs';

const list = JSON.parse(readFileSync('eval/gold/pairs.json', 'utf8'));
// Annotator files live in eval/gold/labels/ (people) and/or eval/gold/llm-labels/ (models). Derived summary files
// written by labelling tools (agreed/comparison/disagreements) are not annotators and are skipped.
const LABEL_DIRS = ['eval/gold/labels', 'eval/gold/llm-labels'];
const DERIVED = /^llm-(agreed|comparison|disagreement)/;
const files = LABEL_DIRS.flatMap((d) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.jsonl') && !DERIVED.test(f)).map((f) => `${d}/${f}`) : [])).sort();
if (!files.length) { console.log('no labels yet: one file per annotator in eval/gold/labels/ or eval/gold/llm-labels/'); process.exit(0); }
const annotators = files.map((f) => f.split('/').pop().replace(/\.jsonl$/, '')); // the file is the annotator, whatever the records call themselves
const labels = new Map(); // pairId -> { annotator: record }
const bad = [];
for (const [i, f] of files.entries()) {
  for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let r; try { r = JSON.parse(line); } catch { bad.push(`${f}: unparseable line`); continue; }
    if (![0, 1, 2].includes(Number(r.label)) || !r.pairId) { bad.push(`${f}: ${r.pairId || '?'} has label ${r.label}`); continue; }
    (labels.get(r.pairId) || labels.set(r.pairId, {}).get(r.pairId))[annotators[i]] = { ...r, label: Number(r.label) };
  }
}
const adj = new Map(existsSync('eval/gold/adjudicated.jsonl') ? readFileSync('eval/gold/adjudicated.jsonl', 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).map((r) => [r.pairId, r]) : []);
const { pairs, jobs, resumes } = load();
const byKey = new Map(pairs.map((p) => [`${p.jobId}|${p.resumeId}`, p]));
const ref = (p) => byKey.get(`${p.jobId}|${p.resumeId}`);
const lab = (p, an) => labels.get(p.pairId)?.[an]?.label;

// ---------- agreement between annotators ----------
const ordinal = (a, b) => (a - b) ** 2;
const units = list.map((p) => annotators.map((an) => lab(p, an) ?? null));
const allLabelled = list.filter((p) => annotators.every((an) => lab(p, an) != null));
const disagree = allLabelled.filter((p) => new Set(annotators.map((an) => lab(p, an))).size > 1);

// ---------- gold assembly ----------
const gold = []; const pending = []; let excluded = 0;
for (const p of allLabelled) {
  const d = adj.get(p.pairId); const ls = annotators.map((an) => lab(p, an));
  if (d?.exclude) { excluded++; continue; }
  if (d && d.label != null) gold.push({ ...p, label: Number(d.label), how: 'adjudicated' });
  else if (new Set(ls).size === 1) gold.push({ ...p, label: ls[0], how: 'agreed' });
  else pending.push(p);
}
const complete = annotators.length >= 2 && allLabelled.length === list.length && pending.length === 0;
if (complete) { writeFileSync('eval/gold/gold.jsonl', gold.map((g) => `${JSON.stringify(g)}\n`).join('')); rmSync('eval/gold/gold.partial.jsonl', { force: true }); }
else { writeFileSync('eval/gold/gold.partial.jsonl', gold.map((g) => `${JSON.stringify(g)}\n`).join('')); rmSync('eval/gold/gold.jsonl', { force: true }); }

// ---------- trust: each annotator vs the audit's human labels (150 pairs) and vs the dataset ----------
const kappaBin = (xs, ys) => { const n = xs.length; if (!n) return NaN; const po = xs.filter((x, i) => x === ys[i]).length / n; const px = xs.filter(Boolean).length / n; const py = ys.filter(Boolean).length / n; const pe = px * py + (1 - px) * (1 - py); return pe === 1 ? 1 : (po - pe) / (1 - pe); };
const trustRow = (name, getLabel) => {
  const rows = list.map((p) => ({ l: getLabel(p), r: ref(p) })).filter((x) => x.l != null);
  const aud = rows.filter((x) => x.r?.humanLabel);
  const fitA = aud.map((x) => x.l >= 1); const fitH = aud.map((x) => x.r.humanRel >= 1);
  return `| ${name} | ${rows.length} | ${aud.length} | ${aud.length ? fmt(aud.filter((_, i) => fitA[i] === fitH[i]).length / aud.length) : '–'} | ${fmt(kappaBin(fitA, fitH))} | ${fmt(krippendorffAlpha(aud.map((x) => [x.l, x.r.humanRel]), ordinal))} | ${fmt(kappaBin(rows.map((x) => x.l >= 1), rows.map((x) => x.r.rel >= 1)))} |`;
};
const goldBy = new Map(gold.map((g) => [g.pairId, g.label]));
const tieNames = [...new Set([...adj.values()].map((d) => d.annotator).filter(Boolean))].join(', ') || 'tie-break';
const trust = [...annotators.map((an) => trustRow(an, (p) => lab(p, an))), trustRow(`${tieNames} (tie-broken pairs only)`, (p) => (adj.get(p.pairId)?.exclude ? null : adj.get(p.pairId)?.label ?? null)), trustRow('**gold so far**', (p) => goldBy.get(p.pairId)), trustRow('dataset labels (reference)', (p) => ref(p).rel)];
const [A1, A2] = annotators;
const both12 = list.filter((p) => lab(p, A1) != null && lab(p, A2) != null);
const conf = [0, 1, 2].map((i) => [0, 1, 2].map((j) => both12.filter((p) => lab(p, A1) === i && lab(p, A2) === j).length));

// ---------- tie-break worklist ----------
mkdirSync('eval/gold/tiebreak', { recursive: true });
const tieCases = pending.map((p) => ({ pairId: p.pairId, annotations: annotators.map((an) => labels.get(p.pairId)?.[an]).map(({ label, note }, i) => ({ annotator: annotators[i], label, note })), job_posting: jobs.get(p.jobId).replace(/\s+/g, ' ').trim(), resume: resumes.get(p.resumeId).replace(/\s+/g, ' ').trim() }));
writeFileSync('eval/gold/tiebreak/batch.json', JSON.stringify({
  guidelines: readFileSync('eval/gold/GUIDELINES.md', 'utf8'),
  task: 'For each case decide the final label (0, 1 or 2) by the guidelines, independently. The annotators\' labels and notes are input, not votes: pick either or neither. Append one JSON line per case to eval/gold/adjudicated.jsonl: {"pairId":"gXXX","label":0|1|2,"note":"why","annotator":"tiebreak-<who>"}; if the evidence cannot support any label: {"pairId":"gXXX","exclude":true}.',
  cases: tieCases,
}, null, 1));
writeFileSync('eval/gold/adjudicate.md', `# Disagreements to tie-break (${pending.length})\n\nAppend one line per pair to eval/gold/adjudicated.jsonl: {"pairId":"gXXX","label":0|1|2,"note":"why"} or {"pairId":"gXXX","exclude":true}. Machine-readable batch: eval/gold/tiebreak/batch.json\n\n${tieCases.map((c) => `## ${c.pairId}\n${c.annotations.map((a) => `- **${a.annotator}**: ${a.label}${a.note ? ` (${a.note})` : ''}`).join('\n')}\n`).join('\n')}`);

const status = complete ? 'COMPLETE: eval/gold/gold.jsonl is final' : `in progress: ${allLabelled.length}/${list.length} pairs labelled by all ${annotators.length} annotators; ${pending.length} disagreements to tie-break; runners use the ${gold.length} settled pairs provisionally`;
writeFileSync('eval/gold/trust.md', `# Annotator trust report

How well does each annotator match the audit paper's human labels (150 pairs) and the noisy dataset labels? For reference, the dataset's own labels agree with the human on fit vs no fit 67% of the time (kappa 0.32). Model annotators are a silver standard: treat them as trustworthy only as far as this table shows.

| Annotator | Labelled | Overlap with human labels | Fit/no-fit agreement with human | Kappa vs human | Ordinal alpha vs human | Kappa vs dataset |
|---|---|---|---|---|---|---|
${trust.join('\n')}

${A2 ? `Agreement between annotators on ${both12.length} pairs: Krippendorff alpha ordinal ${fmt(krippendorffAlpha(units, ordinal))}, nominal ${fmt(krippendorffAlpha(units))}.

${A1} (rows) vs ${A2} (columns):

| | 0 | 1 | 2 |
|---|---|---|---|
${conf.map((r, i) => `| **${i}** | ${r.join(' | ')} |`).join('\n')}
` : ''}
Status: ${status}.${excluded ? ` Excluded by tie-break: ${excluded}.` : ''}${bad.length ? `\n\nRejected label lines: ${bad.slice(0, 10).join('; ')}${bad.length > 10 ? ' …' : ''}` : ''}
`);
console.log(`annotators: ${annotators.join(', ')}  (${annotators.map((an) => `${an}: ${list.filter((p) => lab(p, an) != null).length}`).join(', ')})
labelled by all: ${allLabelled.length}/${list.length}; disagreements: ${disagree.length}; tie-broken: ${gold.filter((g) => g.how === 'adjudicated').length}; excluded: ${excluded}
${status}
reports: eval/gold/trust.md, eval/gold/adjudicate.md, eval/gold/tiebreak/batch.json${bad.length ? `\nWARNING: ${bad.length} label lines rejected (see trust.md)` : ''}`);
