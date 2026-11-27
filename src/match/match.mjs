import { known, near, relation, tokens } from './glossary.mjs';
import { monthsIn, totalMonths } from './timeline.mjs';

// Deterministic, per-requirement comparison of extracted requirements and extracted evidence.
// Only what code can settle is settled here; everything else is marked "unclear" for adjudication.

const GRADE = { listed: 0.5, used: 0.85, quantified: 1 }; // proof beats mention (also blunts keyword stuffing)
export const VERDICT_CREDIT = { met: 1, partial: 0.5, not_met: 0 };

const SOFT = /^(communication|communication skills|written communication|verbal communication|oral communication|written and verbal communication|teamwork|team player|collaboration|interpersonal|interpersonal skills|time management|multitasking|multi-tasking|organization|organisation|organizational skills|organisational skills|problem solving|problem-solving|analytical skills|analytical thinking|critical thinking|attention to detail|detail oriented|detail-oriented|prioritization|prioritisation|self-motivated|self motivated|work ethic|adaptability|flexibility|english|fluent english|customer focus|presentation skills|positive attitude|initiative|creativity)$/;
export const isSoft = (s) => SOFT.test(String(s).toLowerCase().trim());

const normText = (s) => String(s).toLowerCase().replace(/[^a-z0-9%$.+#]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Drops evidence whose "verbatim" quote is not actually in the resume (guards against invented evidence). */
export function verifyEvidence(evidenceSet, resumeText) {
  const hay = normText(resumeText);
  const ok = []; const dropped = [];
  for (const e of evidenceSet.evidence) {
    const q = normText(e.quote);
    // allow minor whitespace/punctuation drift: require the first and last 6 words to appear
    const words = q.split(' ');
    const head = words.slice(0, 6).join(' '); const tail = words.slice(-6).join(' ');
    (q && (hay.includes(q) || (hay.includes(head) && hay.includes(tail))) ? ok : dropped).push(e);
  }
  return { ...evidenceSet, evidence: ok, droppedEvidence: dropped.length };
}

function skillMatch(req, evidence) {
  // best credit over evidence items: relation(skill) x grade
  let best = { credit: 0, items: [], relation: 0 };
  for (const e of evidence) {
    let rel = 0;
    for (const rs of req.skills) for (const es of e.skills) rel = Math.max(rel, relation(rs, es));
    if (!rel) continue;
    const credit = rel * GRADE[e.grade];
    if (credit > best.credit) best = { credit, items: [e.id], relation: rel };
    else if (credit === best.credit) best.items.push(e.id);
  }
  return best;
}

/**
 * Compare one requirement set with one evidence set.
 * Returns per-requirement { id, verdict, credit, source: 'code'|'pending', evidenceIds, reason } and the requirement ids to adjudicate.
 */
export function compare(reqSet, evi, { now = new Date() } = {}) {
  const resumeTokens = new Set([...evi.evidence.flatMap((e) => [...tokens(`${e.claim} ${e.skills.join(' ')} ${e.quote}`)]), ...evi.credentials.flatMap((c) => [...tokens(c.name)])]);
  const out = [];
  for (const r of reqSet.requirements) {
    const base = { id: r.id, importance: r.importance, weight: Math.max(1, Math.min(10, Number(r.weight) || 5)), category: r.category };
    // Soft skills can't be verified from a resume: don't let a model guess them; probe them in the interview.
    if ((r.category === 'skill' || r.category === 'experience') && r.skills.length && r.skills.every(isSoft)) {
      out.push({ ...base, verdict: 'not_assessed', credit: null, source: 'code', evidenceIds: [], reason: 'soft skill: not verifiable from a resume, probe in interview' });
      continue;
    }
    if (r.category === 'skill' && r.skills.length) {
      const m = skillMatch(r, evi.evidence);
      let verdict = m.credit >= 0.8 ? 'met' : m.credit >= 0.4 ? 'partial' : null;
      let reason = m.items.length ? `${m.relation === 1 ? 'same skill' : 'related skill'}, best evidence ${m.items.join(', ')}` : '';
      // Years: computed from role dates, only over roles where the skill was used (not merely listed).
      if (verdict && r.minYears) {
        const roles = new Set(evi.evidence.filter((e) => m.items.includes(e.id) || e.skills.some((s) => r.skills.some((rs) => relation(rs, s) === 1))).filter((e) => e.grade !== 'listed' && e.roleIndex != null).map((e) => e.roleIndex));
        const { months } = monthsIn(evi.roles, roles, now);
        if (months < r.minYears * 12 * 0.8) { verdict = 'partial'; reason += `; ~${(months / 12).toFixed(1)} of ${r.minYears} years`; }
      }
      // Related-only matches are a judgement call: let the adjudicator confirm them.
      if (verdict && m.relation < 1) verdict = null;
      if (verdict) { out.push({ ...base, verdict, credit: VERDICT_CREDIT[verdict], source: 'code', evidenceIds: m.items, reason }); continue; }
      // No match at all on recognised skills, and none of the requirement's words appear anywhere: not met.
      const reqTokens = tokens(`${r.text} ${r.skills.join(' ')}`);
      const overlap = [...reqTokens].some((t) => resumeTokens.has(t));
      const sibling = evi.evidence.some((e) => e.skills.some((s) => r.skills.some((rs) => near(rs, s))));
      if (!m.items.length && !sibling && r.skills.every(known) && !overlap) {
        out.push({ ...base, verdict: 'not_met', credit: 0, source: 'code', evidenceIds: [], reason: 'no evidence of this skill or a related one' });
        continue;
      }
    }
    if (r.category === 'experience' && r.minYears && !r.skills.length) {
      const months = totalMonths(evi.roles, now);
      if (months && months < r.minYears * 12 * 0.5) {
        out.push({ ...base, verdict: 'not_met', credit: 0, source: 'code', evidenceIds: [], reason: `~${(months / 12).toFixed(1)} years in total vs ${r.minYears} required` });
        continue;
      }
    }
    out.push({ ...base, verdict: 'unclear', credit: null, source: 'pending', evidenceIds: [], reason: '' });
  }
  return { results: out, toAdjudicate: out.filter((x) => x.source === 'pending').map((x) => x.id) };
}

/** Applies adjudicated verdicts; a verdict citing evidence ids that don't exist is downgraded to unclear. */
export function applyAdjudication(results, adjudication, evi) {
  const ids = new Set(evi.evidence.map((e) => e.id));
  const by = new Map(adjudication.verdicts.map((v) => [v.id, v]));
  return results.map((r) => {
    if (r.source !== 'pending') return r;
    const v = by.get(r.id);
    if (!v) return { ...r, source: 'missing' };
    const cited = v.evidenceIds.filter((x) => ids.has(x));
    const verdict = (v.verdict === 'met' || v.verdict === 'partial') && !cited.length ? 'unclear' : v.verdict; // a positive verdict must cite real evidence
    return { ...r, verdict, credit: verdict in VERDICT_CREDIT ? VERDICT_CREDIT[verdict] : null, source: 'llm', evidenceIds: cited, reason: v.reason };
  });
}
