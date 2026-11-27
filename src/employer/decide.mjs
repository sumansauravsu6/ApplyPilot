import { config } from '../config.mjs';
import { json } from '../llm.mjs';
import { approve } from '../policy.mjs';
import { Feedback } from '../schemas.mjs';
import { audit, db, id, transition, writeArtifact } from '../store.mjs';

// The agent recommends; a person decides. Every decision records whether the human agreed with the agent,
// which is the data an override-rate or bias audit needs.
const DECISIONS = { advance: 'advanced', hold: 'on_hold', reject: 'not_selected' };

export async function decide(applicantId, decision, { note, by = process.env.USERNAME || process.env.USER || 'reviewer' } = {}) {
  if (!DECISIONS[decision]) throw new Error(`decision must be ${Object.keys(DECISIONS).join(' | ')}`);
  const a = db.applicants.get(applicantId);
  const s = db.screenings.get(`scr_${applicantId}`);
  const action = decision === 'reject' ? 'reject_candidate' : 'advance_candidate';
  const humanRequired = decision === 'reject' && config().employer.requireHumanReviewForReject;
  const ok = await approve(action, `${decision.toUpperCase()} ${a.contact?.name || applicantId} (score ${s?.score}, agent recommended ${s?.recommendation})`, note, { humanRequired });
  if (!ok) return { status: 'pending', applicantId };
  const agreed = s ? (decision === 'advance') === (s.recommendation === 'advance') && (decision === 'reject') === (s.recommendation === 'not_selected') : null;
  audit('employer.decision', { applicantId, requisitionId: a.requisitionId, decision, by, agentRecommendation: s?.recommendation, agreedWithAgent: agreed, note });
  const updated = transition('applicants', { ...a, decision: { decision, by, at: new Date().toISOString(), agreedWithAgent: agreed, note } }, DECISIONS[decision], note);
  syncCandidateSide(updated, decision);
  return updated;
}

// Two-sided loop: a candidate who applied through ApplyPilot sees the outcome in their own tracker.
function syncCandidateSide(applicant, decision, feedback) {
  if (!applicant.candidateProfileId) return;
  const app = db.applications.list((x) => x.applicantId === applicant.id)[0];
  if (!app) return;
  const status = decision === 'reject' ? 'rejected' : decision === 'advance' ? 'interviewing' : app.status;
  transition('applications', { ...app, employerUpdate: { decision, at: new Date().toISOString(), ...(feedback && { feedback }) } }, status, `employer: ${decision}`);
}

const FEEDBACK_SYSTEM = `You write candidate feedback on behalf of a hiring team. Most candidates never hear back; yours will, and they should come away with something useful.
- Specific and job-related: reference the role's criteria and what the application did or did not show. Never mention or hint at protected characteristics, age, or personal life.
- Kind and direct: 2-3 genuine strengths, the 1-3 gaps that mattered most, and concrete ways to close them.
- Suggest alternate open roles at this company only if the evidence supports them, and say why. You may also name role types elsewhere that fit better (requisitionId null).
- Do not promise outcomes. Mention they can request a human review of the decision.`;

export async function feedback(applicantId) {
  const a = db.applicants.get(applicantId);
  const s = db.screenings.get(`scr_${applicantId}`);
  const req = db.requisitions.get(a.requisitionId);
  const others = db.requisitions.list((r) => r.status === 'open' && r.id !== req.id && r.company === req.company)
    .map((r) => ({ requisitionId: r.id, title: r.rubric.title, summary: r.rubric.summary, mustHaves: r.rubric.criteria.filter((c) => c.type === 'must_have').map((c) => c.name) }));
  const outcome = a.decision?.decision === 'advance' ? 'advance' : a.decision?.decision === 'hold' ? 'hold' : 'not_selected';
  const fb = await json({
    task: 'employer.feedback', effort: config().effort.write, schema: Feedback, system: FEEDBACK_SYSTEM,
    prompt: `Company: ${req.company}\nRole: ${req.rubric.title}\nOutcome: ${outcome}\nCandidate first name: ${(a.contact?.name || '').split(' ')[0] || 'there'}\n\nRubric criteria:\n${JSON.stringify(req.rubric.criteria.map(({ id: cid, name, type, description }) => ({ id: cid, name, type, description })), null, 1)}\n\nScreening (blind):\n${JSON.stringify({ criteria: s.screening.criteria, strengths: s.screening.strengths, concerns: s.screening.concerns, profile: s.blind }, null, 1)}\n\nOther open roles here:\n${JSON.stringify(others, null, 1)}`,
  });
  const msg = db.messages.put({ id: id('msg'), kind: 'candidate_feedback', applicantId, to: { name: a.contact?.name, channel: 'email', handle: a.contact?.email }, subject: `Your application for ${req.rubric.title} at ${req.company}`, body: fb.message, feedback: fb, status: 'draft' });
  db.applicants.put({ id: applicantId, feedbackMessageId: msg.id, alternateRoles: fb.alternateRoles });
  return msg;
}

export async function sendFeedback(msgId) {
  const m = db.messages.get(msgId);
  const ok = await approve('send_feedback', `Feedback to ${m.to.name} <${m.to.handle || 'no email'}>`, `Subject: ${m.subject}\n\n${m.body}`);
  if (!ok) return { status: 'draft' };
  const file = writeArtifact(`outbox/${msgId}.txt`, `To: ${m.to.name} <${m.to.handle || ''}>\nSubject: ${m.subject}\n\n${m.body}\n`);
  const a = db.applicants.get(m.applicantId);
  if (a?.decision) syncCandidateSide(a, a.decision.decision, m.feedback);
  return db.messages.put({ id: msgId, status: 'ready_to_send', file });
}

/** Funnel, hidden gems, override rate and adverse impact (four-fifths rule) for one requisition. */
export function report(reqId) {
  const apps = db.applicants.list((a) => a.requisitionId === reqId);
  const scr = db.screenings.list((s) => s.requisitionId === reqId);
  const decided = apps.filter((a) => a.decision);
  const advanced = (a) => a.decision?.decision === 'advance';
  // Voluntary self-identification is stored on the applicant as selfId and is never passed to any model.
  const groups = {};
  for (const a of apps.filter((x) => x.selfId)) {
    for (const [dim, val] of Object.entries(a.selfId)) {
      const g = ((groups[dim] ||= {})[val] ||= { applicants: 0, advanced: 0 });
      g.applicants++; if (advanced(a)) g.advanced++;
    }
  }
  const adverseImpact = Object.fromEntries(Object.entries(groups).map(([dim, gs]) => {
    const rates = Object.fromEntries(Object.entries(gs).map(([v, g]) => [v, g.applicants ? g.advanced / g.applicants : 0]));
    const max = Math.max(...Object.values(rates));
    return [dim, Object.fromEntries(Object.entries(rates).map(([v, r]) => [v, { ...gs[v], selectionRate: +r.toFixed(3), impactRatio: max ? +(r / max).toFixed(3) : null, flag: max && r / max < 0.8 && gs[v].applicants >= 5 ? 'below four-fifths' : undefined }]))];
  }));
  return {
    requisition: reqId,
    funnel: Object.fromEntries(['received', 'screened', 'advanced', 'on_hold', 'not_selected'].map((st) => [st, apps.filter((a) => a.status === st).length])),
    avgScore: scr.length ? Math.round(scr.reduce((n, s) => n + s.score, 0) / scr.length) : null,
    avgKeywordAts: scr.length ? Math.round(scr.reduce((n, s) => n + s.keywordAtsScore, 0) / scr.length) : null,
    hiddenGems: scr.filter((s) => s.hiddenGem).map((s) => s.applicantId),
    wouldBeMissedByKeywordAts: scr.filter((s) => s.recommendation === 'advance' && s.keywordAtsScore < 50).length,
    humanOverrideRate: decided.length ? +(decided.filter((a) => a.decision.agreedWithAgent === false).length / decided.length).toFixed(2) : null,
    feedbackSent: apps.filter((a) => a.feedbackMessageId && db.messages.get(a.feedbackMessageId)?.status === 'ready_to_send').length,
    adverseImpact,
  };
}
