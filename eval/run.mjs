#!/usr/bin/env node
// Runs ApplyPilot's real matching code on labelled data and scores it against the labels.
//
//   node eval/run.mjs --set candidate            show the plan and estimated cost (spends nothing)
//   node eval/run.mjs --set candidate --yes      run it (needs ANTHROPIC_API_KEY or an `ant auth login` profile)
//   node eval/run.mjs --set candidate --limit 2  pilot: first 2 groups only (measure real cost first)
//   node eval/run.mjs --set candidate --report   rebuild the summary from results already on disk
//   backend comes from .env (APPLYPILOT_BACKEND=api | claude-code | openai) or --backend <name>
//
// Sets:  candidate  10 candidates × 30 jobs: is what ApplyPilot shortlists really relevant?   (importProfile + evaluateJob)
//        employer   3 roles × ~100 applicants: are the candidates it advances really qualified? (createRequisition + screenApplicant)
//        gold       150 hand-labelled pairs: candidate-side fit judgement against human labels    (importProfile + evaluateJob)
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import '../src/env.mjs'; // .env: backend, endpoint and key (never printed)

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true; };
const SET = opt('set');
if (!['candidate', 'employer', 'gold', 'gold400'].includes(SET)) { console.log('usage: node eval/run.mjs --set candidate|employer|gold|gold400 [--limit N] [--concurrency 4] [--yes] [--report]'); process.exit(1); }
const MOCK = opt('mock'); // oracle | null: checks the runner and metrics end to end without any model call
const OUT = resolve('eval/results', MOCK ? `${SET}-mock-${MOCK}` : SET);
mkdirSync(join(OUT, 'inputs'), { recursive: true });
process.env.APPLYPILOT_HOME = join(OUT, 'store'); // isolated store: the eval never touches your real pipeline
const LIMIT = opt('limit') ? Number(opt('limit')) : Infinity;
const CONC = Number(opt('concurrency', 4));
const TIMEOUT_S = Number(opt('timeout-s', 300));

const { load } = await import('./lib/data.mjs');
const { candidateCases, employerCases, humanGoldCases, goldSetCases } = await import('./lib/cases.mjs');
const { candidateMetrics, candidateTable, employerMetrics, employerTable } = await import('./lib/report.mjs');
const { auc, confusion, fmt } = await import('./lib/metrics.mjs');
const { jobs, resumes } = load();

// ---------- cases ----------
const groups = SET === 'candidate' ? candidateCases().map((c) => ({ id: c.resumeId, pairs: c.pairs }))
  : SET === 'employer' ? employerCases().map((c) => ({ id: c.jobId, pairs: c.pairs }))
    : SET === 'gold400' ? [{ id: 'gold400', pairs: goldSetCases() }] : [{ id: 'gold', pairs: humanGoldCases() }];
const selected = groups.slice(0, LIMIT);
const allPairs = selected.flatMap((g) => g.pairs.map((p) => ({ ...p, group: g.id, key: `${p.jobId}|${p.resumeId}` })));
const pairs = opt('pairs') ? allPairs.slice(0, Number(opt('pairs'))) : allPairs; // --pairs N: pilot on the first N pairs

// ---------- files ----------
const RESULTS = join(OUT, 'results.jsonl'); const ERRORS = join(OUT, 'errors.jsonl'); const SETUP = join(OUT, 'setup.jsonl');
const readJsonl = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const done = new Map(readJsonl(RESULTS).map((r) => [r.key, r]));
const inputFile = (id, text) => { const f = join(OUT, 'inputs', `${id}.txt`); if (!existsSync(f)) writeFileSync(f, text); return f; };

// ---------- prices (USD per million tokens; first-party API) ----------
const PRICES = { 'claude-opus-5-5': [4, 20], 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5], 'claude-fable-5-2': [8, 40] };
// Non-Claude models: prices from OPENAI_PRICE_IN / OPENAI_PRICE_OUT in .env, else cost is reported as unknown (null).
const priceFor = (model) => PRICES[model] || (process.env.OPENAI_PRICE_IN && process.env.OPENAI_PRICE_OUT ? [Number(process.env.OPENAI_PRICE_IN), Number(process.env.OPENAI_PRICE_OUT)] : null);
const cost = (u, model) => { const p = priceFor(model); if (!p) return null; const [i, o] = p; return (u.input * i + u.output * o + u.cacheRead * i * 0.1 + (u.cacheWrite || 0) * i * 1.25) / 1e6; };

// ---------- plan / consent gate ----------
const setupCalls = SET === 'employer' ? selected.length : new Set(pairs.map((p) => p.resumeId)).size;
const perPairCalls = SET === 'employer' ? 2 : 1;
const todo = pairs.filter((p) => !done.has(p.key));
const planLine = `${SET}: ${selected.length} group(s), ${pairs.length} pairs (${todo.length} still to run) -> ~${todo.length * perPairCalls + setupCalls} Claude calls`;
if (!MOCK && !opt('yes') && !opt('report')) {
  const est = SET === 'employer' ? 0.14 : 0.10; // rough $/pair before any pilot measurement; replace with the pilot's measured figure
  console.log(`${planLine}\nRough estimate before measurement: ~$${(todo.length * est + setupCalls * 0.05).toFixed(0)} at Claude Opus 5.5 prices (assumes ~4k in / ~4k out tokens per judgement; other models: see the pilot).\nRun a pilot first (--limit 1 --yes); it prints the measured cost per pair. Nothing was spent.`);
  process.exit(0);
}

if (MOCK && !opt('report')) {
  for (const p of todo) {
    const y = p.rel >= 1; const sc = MOCK === 'oracle' ? p.rel * 40 + 10 : 50;
    const row = { key: p.key, group: p.group, jobId: p.jobId, resumeId: p.resumeId, label: p.humanLabel || p.label, rel: p.rel, datasetRel: p.datasetRel ?? p.rel, score: sc, skillFit: sc, verdict: MOCK === 'oracle' ? (y ? 'apply' : 'skip') : 'apply', recommendation: MOCK === 'oracle' ? (y ? 'advance' : 'not_selected') : 'advance', hiddenGem: false, usage: { input: 0, output: 0, cacheRead: 0, models: ['mock'] }, model: 'mock', cost_usd: 0, status: 'ok' };
    appendFileSync(RESULTS, `${JSON.stringify(row)}\n`); done.set(p.key, row);
  }
} else if (!opt('report')) {
  if (opt('backend')) process.env.APPLYPILOT_BACKEND = opt('backend');
  if (process.env.APPLYPILOT_BACKEND === 'openai') {
    const oa = await import('../src/backends/openai.mjs');
    if (!oa.configured()) { console.error('openai backend: fill in OPENAI_BASE_URL, OPENAI_API_KEY and OPENAI_MODEL in .env (copy .env.example), then retry.'); process.exit(2); }
  } else if (process.env.APPLYPILOT_BACKEND === 'claude-code') {
    const { execFileSync } = await import('node:child_process');
    let st = {}; try { st = JSON.parse(execFileSync('claude', ['auth', 'status'], { encoding: 'utf8' })); } catch {}
    if (!st.loggedIn) { console.error('Claude Code CLI is not signed in: run "claude auth login" once, then retry.'); process.exit(2); }
  } else if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN && !process.env.ANTHROPIC_PROFILE) {
    const hasProfile = existsSync(join(process.env.USERPROFILE || process.env.HOME || '.', '.config', 'anthropic'));
    if (!hasProfile) { console.error('No Claude credentials: set ANTHROPIC_API_KEY (or run `ant auth login`) and retry.'); process.exit(2); }
  }
  const { withUsage, activeModel, activeBackend } = await import('../src/llm.mjs');
  console.log(`backend: ${activeBackend()}, model: ${activeModel()}`);
  const { config } = await import('../src/config.mjs');
  const { db } = await import('../src/store.mjs');
  const { importProfile, getProfile } = await import('../src/candidate/profile.mjs');
  const { evaluateJob } = await import('../src/candidate/jobs.mjs');
  const { createRequisition, approveRubric } = await import('../src/employer/requisition.mjs');
  const { screenApplicant } = await import('../src/employer/screen.mjs');

  // The dataset has no preferences, so candidates are "open to any role that fits my background": the eval measures fit.
  const prefsFile = join(OUT, 'inputs', 'neutral-preferences.json');
  writeFileSync(prefsFile, JSON.stringify({ goals: 'Open to any role that genuinely fits my background and level. No location, salary or company constraints.', dealbreakers: [] }));

  const timed = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error(`timeout after ${TIMEOUT_S}s`), { kind: 'timeout' })), TIMEOUT_S * 1000))]);
  const setupOnce = new Map();
  const once = (key, fn) => { if (!setupOnce.has(key)) setupOnce.set(key, fn()); return setupOnce.get(key); };
  const logSetup = (what, id, u) => appendFileSync(SETUP, JSON.stringify({ at: new Date().toISOString(), what, id, model: u.models[0], usage: u, cost_usd: cost(u, u.models[0]) }) + '\n');

  const profileFor = (resumeId) => once(`p:${resumeId}`, async () => {
    if (db.profiles.get(resumeId)) return getProfile(resumeId);
    const { value, usage } = await withUsage(() => importProfile({ resume: inputFile(resumeId, resumes.get(resumeId)), preferences: prefsFile, id: resumeId }));
    logSetup('profile', resumeId, usage); return value;
  });
  const reqFor = (jobId) => once(`r:${jobId}`, async () => {
    const existing = db.requisitions.list((r) => r.evalJobId === jobId)[0];
    if (existing) return existing;
    const { value, usage } = await withUsage(async () => {
      const r = await createRequisition({ company: 'Eval employer', jd: inputFile(jobId, jobs.get(jobId)) });
      db.requisitions.put({ id: r.reqId, evalJobId: jobId });
      return approveRubric(r.reqId); // rubric used as generated: no human edits, so this is the unassisted baseline
    });
    logSetup('rubric', jobId, usage); return value;
  });

  async function runPair(p) {
    const t0 = Date.now();
    if (SET === 'employer') {
      const req = await reqFor(p.jobId);
      const { value: s, usage } = await withUsage(async () => {
        const id = `cand_${p.jobId}_${p.resumeId}`;
        db.applicants.put({ id, requisitionId: req.id, source: 'eval', resumePath: inputFile(p.resumeId, resumes.get(p.resumeId)), contact: { name: null }, status: 'received' });
        return screenApplicant(id);
      });
      return { score: s.score, coverage: s.coverage, recommendation: s.recommendation, keywordAts: s.keywordAtsScore, hiddenGem: s.hiddenGem, usage, latency_s: (Date.now() - t0) / 1000 };
    }
    const profile = await profileFor(p.resumeId);
    const job = { id: `job_${p.jobId}`, source: 'eval', company: 'See posting', title: 'See posting', location: '', url: `dataset://${p.jobId}`, description: jobs.get(p.jobId), salary: null, postedAt: null };
    const { value: r, usage } = await withUsage(() => evaluateJob(job, profile));
    return { score: r.score, verdict: r.verdict, skillFit: r.fit.skillFit, preferenceFit: r.fit.preferenceFit, careerValue: r.fit.careerValue, why: r.fit.why, usage, latency_s: (Date.now() - t0) / 1000 };
  }

  console.log(planLine);
  let i = 0; let ok = 0; let failed = 0; const t0 = Date.now();
  const worker = async () => {
    while (i < todo.length) {
      const p = todo[i++];
      try {
        const r = await timed(runPair(p));
        const model = r.usage.models[0];
        if (model && !model.toLowerCase().startsWith(activeModel().toLowerCase()) && !activeModel().toLowerCase().startsWith(model.toLowerCase())) throw Object.assign(new Error(`served model ${model} != requested ${activeModel()}`), { kind: 'model_mismatch' });
        const row = { key: p.key, group: p.group, jobId: p.jobId, resumeId: p.resumeId, label: p.humanLabel || p.label, rel: p.rel, datasetRel: p.datasetRel ?? p.rel, ...r, model, cost_usd: cost(r.usage, model), status: 'ok' };
        appendFileSync(RESULTS, JSON.stringify(row) + '\n'); done.set(p.key, row); ok++;
      } catch (e) {
        failed++;
        appendFileSync(ERRORS, JSON.stringify({ at: new Date().toISOString(), key: p.key, kind: e.kind || e.constructor?.name || 'error', message: e.message, usage: e.usage }) + '\n');
      }
      if ((ok + failed) % 10 === 0) console.log(`  ${ok + failed}/${todo.length} (${failed} failed, ${((Date.now() - t0) / 1000).toFixed(0)}s)`);
    }
  };
  await Promise.all(Array.from({ length: CONC }, worker));
  console.log(`done: ${ok} ok, ${failed} failed in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}

// ---------- summary ----------
const rows = [...done.values()].filter((r) => pairs.some((p) => p.key === r.key));
if (!rows.length) { console.log('no results yet'); process.exit(0); }
const setupCost = readJsonl(SETUP).reduce((s, r) => s + (r.cost_usd || 0), 0);
const tokens = rows.reduce((t, r) => ({ in: t.in + (r.usage?.input || 0), out: t.out + (r.usage?.output || 0) }), { in: 0, out: 0 });
const latencies = rows.map((r) => r.latency_s).filter(Boolean).sort((a, b) => a - b);
const pairCosts = rows.map((r) => r.cost_usd).filter((c) => c != null).sort((a, b) => a - b);
const costLine = `Models: ${[...new Set(rows.map((r) => r.model))].join(', ')}. Tokens: ${tokens.in} in / ${tokens.out} out across ${rows.length} pairs (median ${fmt(latencies[latencies.length >> 1], 1)}s per pair). ` + (pairCosts.length ? `Measured cost: $${(pairCosts.reduce((a, b) => a + b, 0) + setupCost).toFixed(2)} total ($${fmt(pairCosts[0], 3)} / $${fmt(pairCosts[pairCosts.length >> 1], 3)} / $${fmt(pairCosts.at(-1), 3)} min/median/max per pair, plus $${setupCost.toFixed(2)} setup). Errors: ${readJsonl(ERRORS).length}.` : `Cost: unknown (set OPENAI_PRICE_IN/OUT in .env). Errors: ${readJsonl(ERRORS).length}.`);
const byGroup = selected.map((g) => rows.filter((r) => r.group === g.id).map((r, i) => ({ ...r, tiebreak: i })));
let md = `# ApplyPilot matching eval: ${SET}\n\n${rows.length} of ${pairs.length} pairs scored. ${costLine}\n\n`;

if (SET === 'candidate') {
  const shipped = byGroup.map((g) => g.map((r) => ({ ...r, decision: r.verdict !== 'skip' })));
  const skill = byGroup.map((g) => g.map((r) => ({ ...r, score: r.skillFit, decision: undefined })));
  md += `"Relevant" = Potential or Good Fit in the dataset. The shortlist is every job ApplyPilot did not mark "skip" (apply + stretch).\n\n${candidateTable([['ApplyPilot fit score (shipped)', candidateMetrics(shipped)], ['ApplyPilot skill-fit only', candidateMetrics(skill)]])}\n\nCompare with eval/results/baselines.md (random, keyword ATS, TF-IDF, job-popularity shortcut).\n`;
} else if (SET === 'employer') {
  const per = employerMetrics(byGroup.map((g) => g.map((r) => ({ ...r, decision: r.recommendation === 'advance' }))));
  const names = selected.map((g) => jobs.get(g.id).replace(/\s+/g, ' ').slice(0, 40).replace(/\|/g, '/'));
  const all = byGroup.flat();
  const adv = confusion(all.map((r) => ({ ...r })), (r) => r.recommendation === 'advance');
  const advGood = confusion(all, (r) => r.recommendation === 'advance', 2);
  const gems = all.filter((r) => r.hiddenGem);
  md += `"Advanced" = ApplyPilot recommended advance (score >= ${70}, no missing must-have, coverage >= 60%).\n\n${employerTable([['ApplyPilot screen', per]], names)}\n\nAcross all roles: ${adv.selected} advanced; ${fmt(adv.precision * 100, 0)}% of them are qualified (Good or Potential Fit) and ${fmt(advGood.precision * 100, 0)}% are Good Fit; ${fmt(adv.recall * 100, 0)}% of all qualified applicants were advanced.\nHidden gems flagged: ${gems.length}, of which ${gems.filter((r) => r.rel >= 1).length} are labelled qualified.\nRecommendations: ${JSON.stringify(all.reduce((o, r) => ((o[r.recommendation] = (o[r.recommendation] || 0) + 1), o), {}))}\n`;
} else {
  const items = rows.map((r, i) => ({ ...r, tiebreak: i }));
  const dec = confusion(items, (r) => r.verdict !== 'skip');
  md += `| Judged against | AUC (fit vs no fit) | AUC skill-fit only | Shortlist precision | Shortlist recall |\n|---|---|---|---|---|\n| Human labels | ${fmt(auc(items))} | ${fmt(auc(items.map((r) => ({ ...r, score: r.skillFit }))))} | ${fmt(dec.precision)} | ${fmt(dec.recall)} |\n| Dataset labels | ${fmt(auc(items.map((r) => ({ ...r, rel: r.datasetRel }))))} | ${fmt(auc(items.map((r) => ({ ...r, rel: r.datasetRel, score: r.skillFit }))))} | ${fmt(confusion(items.map((r) => ({ ...r, rel: r.datasetRel })), (r) => r.verdict !== 'skip').precision)} | – |\n\nReference points from the benchmark audit (same 150 pairs, human labels): TF-IDF 0.66, E5-base embeddings 0.74; human-vs-dataset agreement kappa 0.32.\n`;
}
writeFileSync(join(OUT, 'summary.md'), md);
console.log(`\n${md}`);
process.exit(0);
