import { existsSync, readFileSync } from 'node:fs';

// Per-pair features -> a 0-100 score with a small logistic model, plus a must-have gate.
// Few, readable weights; fitted on labelled eval data (eval/v2/fit.mjs) and stored in weights.json.

export const FEATURES = ['must', 'nice', 'mustNotMet', 'unclear', 'roleOverall', 'roleSeniority', 'roleTrajectory'];
export const DEFAULT_WEIGHTS = { bias: -4, must: 2.5, nice: 0.5, mustNotMet: -2, unclear: -0.5, roleOverall: 4, roleSeniority: 0.5, roleTrajectory: 0 };

const WEIGHTS_FILE = new URL('./weights.json', import.meta.url);
export const loadWeights = () => (existsSync(WEIGHTS_FILE) ? { ...DEFAULT_WEIGHTS, ...JSON.parse(readFileSync(WEIGHTS_FILE, 'utf8')).weights } : DEFAULT_WEIGHTS);

const wmean = (rows, f) => { const k = rows.filter((r) => f(r) != null); const w = k.reduce((s, r) => s + r.weight, 0); return w ? k.reduce((s, r) => s + r.weight * f(r), 0) / w : null; };

export function features(results, roleFit) {
  const must = results.filter((r) => r.importance !== 'nice');
  const nice = results.filter((r) => r.importance === 'nice');
  const wsum = (rs) => rs.reduce((s, r) => s + r.weight, 0) || 1;
  return {
    must: wmean(must, (r) => r.credit) ?? 0.5,
    nice: wmean(nice, (r) => r.credit) ?? 0.5,
    mustNotMet: must.filter((r) => r.verdict === 'not_met').reduce((s, r) => s + r.weight, 0) / wsum(must),
    unclear: results.length ? results.filter((r) => r.verdict === 'unclear').length / results.length : 0,
    roleOverall: (roleFit?.overall ?? 50) / 100,
    roleSeniority: (roleFit?.seniority ?? 50) / 100,
    roleTrajectory: (roleFit?.trajectory ?? 50) / 100,
  };
}

// Sums over whatever features the weights define, so fitted models with extra or fewer features score correctly.
export const logit = (x, w) => Object.entries(w).reduce((s, [f, v]) => (f === 'bias' ? s + v : s + v * (x[f] ?? 0)), 0);
export const score = (x, w = loadWeights()) => Math.round(100 / (1 + Math.exp(-logit(x, w))));

/** gate: knockout failed / a must-have is clearly not met / clear. A gate never auto-rejects; it decides who a human must look at. */
export function gate(results) {
  if (results.some((r) => r.importance === 'knockout' && r.verdict === 'not_met')) return 'knockout';
  if (results.some((r) => r.importance === 'must' && r.verdict === 'not_met' && r.weight >= 7)) return 'missing_core_must';
  return 'clear';
}
