import { config } from './config.mjs';
import { json } from './llm.mjs';

// Shared judge routing for both sides (config.matcher):
//   cascade:          cheap model first; only scores inside the band go to the main model (Trust-or-Escalate style)
//   selfConsistency:  extra samples averaged, only when the main score sits in the uncertain band
// Both are off by default; enable only after they pass the eval.

export const inBand = (x, [lo, hi]) => x >= lo && x <= hi;

/**
 * request: json() arguments. scoreOf(output) -> 0..100. merge(outputs[]) -> output. side: 'candidate' | 'employer'.
 * Returns { output, route } where route records what ran (kept in the audit trail and on the record).
 */
export async function routedJudge({ request, scoreOf, merge, side, call = json, matcher = config().matcher }) {
  const m = matcher;
  const effort = m.effort || request.effort;
  const route = [];
  if (m.cascade.enabled) {
    const cheap = await call({ ...request, effort, model: m.cascade.cheapModel });
    route.push(`cheap:${m.cascade.cheapModel}=${Math.round(scoreOf(cheap))}`);
    if (!inBand(scoreOf(cheap), m.cascade[`${side}Band`])) return { output: cheap, route };
  }
  let output = await call({ ...request, effort });
  route.push(`main=${Math.round(scoreOf(output))}`);
  const k = m.selfConsistency.samples;
  if (k > 1 && inBand(scoreOf(output), m.selfConsistency[`${side}Band`])) {
    const extra = await Promise.all(Array.from({ length: k - 1 }, () => call({ ...request, effort })));
    output = merge([output, ...extra]);
    route.push(`samples:${k}=${Math.round(scoreOf(output))}`);
  }
  return { output, route };
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const majority = (xs) => { const c = new Map(); for (const x of xs) c.set(x, (c.get(x) || 0) + 1); return [...c].sort((a, b) => b[1] - a[1])[0][0]; };

/** Candidate JobFit samples: average the numeric parts (fitScore is linear in them), majority verdict, keep the first's text. */
export function mergeFits(fits) {
  return {
    ...fits[0],
    skillFit: mean(fits.map((f) => Number(f.skillFit) || 0)),
    preferenceFit: mean(fits.map((f) => Number(f.preferenceFit) || 0)),
    careerValue: mean(fits.map((f) => Number(f.careerValue) || 0)),
    // a dealbreaker counts only if most samples saw one
    dealbreakersHit: fits.filter((f) => f.dealbreakersHit?.length).length > fits.length / 2 ? fits.find((f) => f.dealbreakersHit?.length).dealbreakersHit : [],
    verdict: majority(fits.map((f) => f.verdict)),
    samples: fits.length,
  };
}

/** Employer Screening samples: per criterion, mean of known scores (null if most samples say unknown); knockouts by majority. */
export function mergeScreenings(ss) {
  const ids = ss[0].criteria.map((c) => c.id);
  const criteria = ids.map((id) => {
    const cs = ss.map((s) => s.criteria.find((c) => c.id === id)).filter(Boolean);
    const known = cs.filter((c) => c.score != null);
    return { ...cs[0], score: known.length > cs.length / 2 ? mean(known.map((c) => Number(c.score))) : null };
  });
  const knockouts = ss[0].knockouts.map((k) => ({ ...k, status: majority(ss.map((s) => s.knockouts.find((x) => x.id === k.id)?.status || 'unknown')) }));
  return { ...ss[0], criteria, knockouts, samples: ss.length };
}
