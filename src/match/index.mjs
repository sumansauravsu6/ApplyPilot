import { extractEvidence, extractRequirements } from './extract.mjs';
import { adjudicate } from './adjudicate.mjs';
import { applyAdjudication, compare, verifyEvidence } from './match.mjs';
import { features, gate, score } from './aggregate.mjs';

// v2 decision harness: extract once per document, compare in code, adjudicate only what code can't settle,
// aggregate with readable weights. The result is a per-requirement Fit & Gap both sides can read.

/** Pure part (no model calls): used by matchPair and by the eval, which supplies extractions/adjudications itself. */
export function decide(reqSet, evidenceRaw, resumeText, adjudication = null, opts = {}) {
  const evi = verifyEvidence(evidenceRaw, resumeText);
  const { results, toAdjudicate } = compare(reqSet, evi, opts);
  const final = adjudication ? applyAdjudication(results, adjudication, evi) : results;
  const x = features(final, adjudication?.roleFit);
  return { score: score(x, opts.weights), gate: gate(final), features: x, results: final, toAdjudicate, roleFit: adjudication?.roleFit || null, droppedEvidence: evi.droppedEvidence, evidence: evi };
}

export async function matchPair(jdText, resumeText) {
  const [reqSet, evidenceRaw] = await Promise.all([extractRequirements(jdText), extractEvidence(resumeText)]);
  const first = decide(reqSet, evidenceRaw, resumeText);
  const adjudication = await adjudicate(reqSet, first.evidence, first.results, first.toAdjudicate);
  return { reqSet, ...decide(reqSet, evidenceRaw, resumeText, adjudication) };
}

/** Human-readable Fit & Gap: one line per requirement with verdict, evidence quotes and reason. */
export function fitAndGap(reqSet, decision) {
  const ev = new Map(decision.evidence.evidence.map((e) => [e.id, e]));
  return reqSet.requirements.map((r) => {
    const d = decision.results.find((x) => x.id === r.id);
    return { requirement: r.text, importance: r.importance, verdict: d?.verdict, decidedBy: d?.source, evidence: (d?.evidenceIds || []).map((id) => ev.get(id)?.quote).filter(Boolean), reason: d?.reason };
  });
}
