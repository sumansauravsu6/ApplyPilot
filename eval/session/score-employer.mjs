// Scores employer-side session judgements with ApplyPilot's own code (aggregate -> recommend), exactly as screenApplicant does.
//   node eval/session/score-employer.mjs
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from '../lib/data.mjs';
import { auc, confusion, fmt } from '../lib/metrics.mjs';
import { employerMetrics, employerTable } from '../lib/report.mjs';
import { aggregate, keywordScore, recommend, rankCohort } from '../../src/employer/screen.mjs';
import { config } from '../../src/config.mjs';
import { Rubric } from '../../src/schemas.mjs';

const DIR = 'eval/results/employer-session';
const key = JSON.parse(readFileSync(join(DIR, 'key.json'), 'utf8'));
const roles = JSON.parse(readFileSync(join(DIR, 'roles.json'), 'utf8'));
const rubrics = Object.fromEntries(Object.keys(roles).map((r) => [r, Rubric.parse(JSON.parse(readFileSync(join(DIR, 'rubrics', `${r}.json`), 'utf8')))]));
const { pairs, resumes, jobs } = load();
const byKey = new Map(pairs.map((p) => [`${p.jobId}|${p.resumeId}`, p]));
const e = config().employer;

const rows = []; const problems = [];
for (const f of readdirSync(join(DIR, 'out')).filter((x) => x.endsWith('.json')).sort()) {
  let arr; try { arr = JSON.parse(readFileSync(join(DIR, 'out', f), 'utf8')); } catch (err) { problems.push(`${f}: ${err.message}`); continue; }
  for (const s of arr) {
    const k = key[s.id]; const p = byKey.get(k);
    if (!p) { problems.push(`${f}: unknown id ${s.id}`); continue; }
    const role = s.id.split('-')[0]; const rubric = rubrics[role];
    const agg = aggregate(rubric, s);
    const ats = keywordScore(rubric, resumes.get(p.resumeId)); // the raw resume, as screenApplicant does
    rows.push({ id: s.id, role, rel: p.rel, label: p.label, humanRel: p.humanRel, ...agg, ats, base: recommend(agg, s.knockouts || []), strengths: s.strengths, concerns: s.concerns });
  }
}
// Role-relative shortlist and hidden gems: the same rankCohort() screenApplicant uses.
for (const role of Object.keys(roles)) {
  const g = rows.filter((x) => x.role === role);
  const ranked = new Map(rankCohort(g.map((x) => ({ id: x.id, score: x.score, keywordAtsScore: x.ats, base: x.base }))).map((r) => [r.id, r]));
  for (const x of g) Object.assign(x, ranked.get(x.id));
}
const expected = Object.keys(key).length;
const missing = Object.keys(key).filter((k) => !rows.some((r) => r.id === k));

const groups = Object.keys(roles).map((r) => rows.filter((x) => x.role === r).map((x, i) => ({ ...x, tiebreak: i, decision: x.recommendation === 'advance' })));
const names = Object.keys(roles).map((r) => `${r}: ${rubrics[r].title}`.slice(0, 48).replace(/\|/g, '/'));
const per = employerMetrics(groups);
const all = groups.flat();
const adv = confusion(all, (x) => x.decision); const advGood = confusion(all, (x) => x.decision, 2);
const recByLabel = ['Good Fit', 'Potential Fit', 'No Fit'].map((L) => {
  const g = all.filter((x) => x.label === L); const c = (r) => g.filter((x) => x.recommendation === r).length;
  return `| ${L} | ${g.length} | ${c('advance')} | ${c('hold')} | ${c('hold_need_info')} | ${c('review_knockout')} | ${c('not_selected')} | ${fmt(g.reduce((s, x) => s + x.score, 0) / (g.length || 1), 0)} |`;
});
const gems = all.filter((x) => x.hiddenGem);
const gold = all.filter((x) => x.humanRel != null);
const goldLine = gold.length ? `${gold.length} of these pairs also have a human label: AUC ${fmt(auc(gold.map((x) => ({ ...x, rel: x.humanRel }))))} against the human labels vs ${fmt(auc(gold))} against the dataset labels.` : 'None of these pairs has a human label.';
const sweep = [40, 50, 60, 70, 80].map((t) => { const c = confusion(all, (x) => x.score >= t); return `| ${t} | ${c.selected} | ${fmt(c.precision)} | ${fmt(confusion(all, (x) => x.score >= t, 2).precision)} | ${fmt(c.recall)} |`; });

// Baselines on the same three roles (eval/results/baselines.md)
const base = { 'Keyword ATS': [[0.30, 0.50, 0.60], [0.49, 0.47, 0.49]], 'TF-IDF': [[0.30, 0.50, 0.20], [0.47, 0.67, 0.39]], Random: [[0.50, 0.30, 0.50], [0.56, 0.51, 0.47]] };

const md = `# ApplyPilot employer screening vs labels (session-judged)

${rows.length}/${expected} applicants screened${missing.length ? ` (missing ${missing.length})` : ''}${problems.length ? `; problems: ${problems.join('; ')}` : ''}.
Pipeline: rubric built from each JD with createRequisition's prompt (used as generated, no human edits); each resume redacted in code, then scored by Claude Opus 5.5 sub-agents with screenApplicant's blind-profile and scoring prompts (folded into one pass); overall score, coverage, missing must-haves and recommendation computed by ApplyPilot's aggregate() and recommend() (advance = top ${e.shortlistSize} per role among applicants scoring >= ${e.advanceFloor} with every must-have shown and coverage >= 60%; review >= ${e.holdAt}). Judges never saw labels. Ground truth = dataset labels (noisy: they agree with a human only 67% of the time on fit vs no fit).

${employerTable([['ApplyPilot', per]], names)}

**Across all three roles:** ${adv.selected} of ${all.length} applicants advanced; **${fmt(adv.precision * 100, 0)}% of them are qualified** (Good or Potential Fit) and ${fmt(advGood.precision * 100, 0)}% are Good Fit. ${fmt(adv.recall * 100, 0)}% of all qualified applicants were advanced.

| Same roles, baselines | Top-10 qualified (r1 / r2 / r3) | AUC fit (r1 / r2 / r3) |
|---|---|---|
| **ApplyPilot** | **${per.map((p) => fmt(p.p10fit)).join(' / ')}** | **${per.map((p) => fmt(p.aucFit)).join(' / ')}** |
${Object.entries(base).map(([k, [p10, a]]) => `| ${k} | ${p10.map((x) => fmt(x)).join(' / ')} | ${a.map((x) => fmt(x)).join(' / ')} |`).join('\n')}

## What ApplyPilot recommended for each dataset label

| Dataset label | Applicants | advance | hold | hold (need info) | knockout review | not selected | Mean score |
|---|---|---|---|---|---|---|---|
${recByLabel.join('\n')}

## Advance threshold sweep (all roles)

| Absolute cut (for comparison): score >= | Advanced | Qualified share | Good-fit share | Recall of qualified |
|---|---|---|---|---|
${sweep.join('\n')}

## Hidden gems and keyword ATS
Keyword-ATS score (share of the rubric's literal keywords found) averaged ${fmt(all.reduce((s, x) => s + x.ats, 0) / all.length, 0)} vs ApplyPilot's ${fmt(all.reduce((s, x) => s + x.score, 0) / all.length, 0)}. Hidden gems flagged: ${gems.length}, of which ${gems.filter((x) => x.rel >= 1).length} are labelled qualified. Advanced applicants a keyword filter would have ranked low (ATS < 50): ${all.filter((x) => x.decision && x.ats < 50).length}, of whom ${all.filter((x) => x.decision && x.ats < 50 && x.rel >= 1).length} are qualified.

${goldLine}
`;
writeFileSync(join(DIR, 'summary.md'), md);
writeFileSync(join(DIR, 'results.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(md);
