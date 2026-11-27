// Scores judgements produced inside a Claude Code session (eval/session/export.mjs -> sub-agents -> out/*.json).
// The fit score and verdict are computed with ApplyPilot's own code, exactly as evaluateJob() does.
//   node eval/session/score.mjs --set gold
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from '../lib/data.mjs';
import { goldSetCases } from '../lib/cases.mjs';
import { auc, bootstrap, confusion, fmt } from '../lib/metrics.mjs';
import { fitScore, decideVerdict } from '../../src/candidate/jobs.mjs';
import { config } from '../../src/config.mjs';

const argv = process.argv.slice(2);
const SET = argv[argv.indexOf('--set') + 1] || 'gold';
const DIR = join('eval/results', `${SET}-session`);
const key = JSON.parse(readFileSync(join(DIR, 'key.json'), 'utf8'));
const { pairs } = load();
const byKey = new Map(pairs.map((p) => [`${p.jobId}|${p.resumeId}`, p]));
// gold400: labels from the 400-pair gold set (eval/gold); gold: the audit paper's 150 human labels.
const goldMap = SET === 'gold400' ? new Map(goldSetCases().map((g) => [`${g.jobId}|${g.resumeId}`, g.label])) : null;
const LABEL_NAMES = ['No Fit', 'Potential Fit', 'Good Fit'];
const c = config().candidate;

const judged = [];
const problems = [];
for (const f of readdirSync(join(DIR, 'out')).filter((x) => x.endsWith('.json')).sort()) {
  let arr; try { arr = JSON.parse(readFileSync(join(DIR, 'out', f), 'utf8')); } catch (e) { problems.push(`${f}: ${e.message}`); continue; }
  for (const j of arr) {
    const p = byKey.get(key[j.id]);
    if (!p) { problems.push(`${f}: unknown id ${j.id}`); continue; }
    const fit = { ...j, dealbreakersHit: j.dealbreakersHit || [] };
    const score = fitScore(fit);
    const verdict = decideVerdict(fit, score); // the same rule evaluateJob() uses
    judged.push({ id: j.id, score, skillFit: Number(j.skillFit), verdict, modelVerdict: j.verdict, why: j.why, human: goldMap ? goldMap.get(key[j.id]) ?? null : p.humanRel, dataset: p.rel, humanLabel: goldMap ? LABEL_NAMES[goldMap.get(key[j.id])] : p.humanLabel, datasetLabel: p.label });
  }
}
const expected = Object.keys(key).length;
const ids = new Set(judged.map((j) => j.id));
const missing = Object.keys(key).filter((k) => !ids.has(k));

const kappa = (xs, a, b) => {
  const n = xs.length; const po = xs.filter((x) => a(x) === b(x)).length / n;
  const pa = xs.filter(a).length / n; const pb = xs.filter(b).length / n;
  const pe = pa * pb + (1 - pa) * (1 - pb); return (po - pe) / (1 - pe);
};
const asItems = (rel, scoreKey = 'score') => judged.map((j, i) => ({ rel: j[rel], score: j[scoreKey], tiebreak: i, decision: j.verdict !== 'skip' }));
const goodVsPot = (rel, scoreKey) => auc(judged.filter((j) => j[rel] >= 1).map((j, i) => ({ rel: j[rel] === 2 ? 1 : 0, score: j[scoreKey], tiebreak: i })));
const shortlisted = (j) => j.verdict !== 'skip';

const rows = ['human', 'dataset'].map((rel) => {
  const cm = confusion(asItems(rel), (x) => x.decision);
  return `| ${rel === 'human' ? (goldMap ? 'Gold-set labels' : 'Human labels (gold)') : 'Dataset labels'} | ${fmt(auc(asItems(rel)))} | ${fmt(auc(asItems(rel, 'skillFit')))} | ${fmt(goodVsPot(rel, 'score'))} | ${cm.selected} | ${fmt(cm.precision)} | ${fmt(cm.recall)} | ${fmt(cm.specificity)} | ${fmt(kappa(judged, shortlisted, (j) => j[rel] >= 1))} |`;
});

// Per-label view: what ApplyPilot did with each human label
const tab = ['No Fit', 'Potential Fit', 'Good Fit'].map((L) => {
  const g = judged.filter((j) => j.humanLabel === L);
  const v = (x) => g.filter((j) => j.verdict === x).length;
  return `| ${L} | ${g.length} | ${v('apply')} | ${v('stretch')} | ${v('skip')} | ${fmt(g.reduce((s, j) => s + j.score, 0) / (g.length || 1), 0)} |`;
});

// Precision CI by bootstrap over shortlisted cases (human labels)
const sl = judged.filter(shortlisted).map((j) => (j.human >= 1 ? 1 : 0));
const precCi = bootstrap(sl);

// Disagreements worth reading: confident shortlist on human No Fit, and skips on human Good Fit
const fp = judged.filter((j) => j.verdict === 'apply' && j.human === 0).slice(0, 6);
const fn = judged.filter((j) => j.verdict === 'skip' && j.human === 2).slice(0, 6);

const md = `# ApplyPilot job-fit judgement vs human labels (session-judged)

${judged.length}/${expected} pairs judged${missing.length ? ` (missing: ${missing.join(', ')})` : ''}${problems.length ? `; problems: ${problems.join('; ')}` : ''}.
Judge: Claude Opus 5.5 sub-agents in a Claude Code session, given ApplyPilot's evaluateJob instructions verbatim, raw resume text in place of the extracted profile, and neutral preferences. Fit score and verdict are computed with ApplyPilot's code (fitScore, apply >= ${c.minFitToApply}, stretch >= ${c.stretchFit}). "Shortlisted" = apply or stretch. Judges never saw labels.

| Judged against | AUC fit vs no fit | AUC skill-fit only | AUC good vs potential | Shortlisted | Shortlist precision | Shortlist recall | Specificity | Cohen's κ |
|---|---|---|---|---|---|---|---|---|
${rows.join('\n')}

Shortlist precision against human labels: ${fmt(sl.reduce((a, b) => a + b, 0) / (sl.length || 1))} (95% CI ${fmt(precCi[0])}–${fmt(precCi[1])}).

**Reference points on the same 150 pairs, human labels (AUC fit vs no fit):** random 0.50 · keyword ATS 0.52 · TF-IDF 0.63 (audit: 0.66) · E5-base embeddings 0.74 (audit). **Dataset labels vs human: κ = 0.32**, so a κ above that means ApplyPilot agrees with the human more than the dataset's own labels do. A perfect copy of the human labels would score only 0.68 AUC against the dataset labels. (For the dataset-label row: the audit's Qwen3-4B LLM judge reached 0.77 on its whole test split, a different slice.)

## What ApplyPilot did with each human label

| Human label | Pairs | apply | stretch | skip | Mean fit score |
|---|---|---|---|---|---|
${tab.join('\n')}

## Cases to read
**"Apply" but human says No Fit**
${fp.map((j) => `- ${j.id} (fit ${j.score}; dataset says ${j.datasetLabel}): ${j.why}`).join('\n') || '- none'}

**"Skip" but human says Good Fit**
${fn.map((j) => `- ${j.id} (fit ${j.score}; dataset says ${j.datasetLabel}): ${j.why}`).join('\n') || '- none'}
`;
writeFileSync(join(DIR, 'summary.md'), md);
writeFileSync(join(DIR, 'results.jsonl'), judged.map((j) => JSON.stringify(j)).join('\n') + '\n');
console.log(md);
