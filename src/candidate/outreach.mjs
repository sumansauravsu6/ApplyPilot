import { readFileSync } from 'node:fs';
import { config } from '../config.mjs';
import { json, text } from '../llm.mjs';
import { approve, untrusted } from '../policy.mjs';
import { companyBrief } from '../research.mjs';
import { OutreachDraft } from '../schemas.mjs';
import { db, id, transition, writeArtifact } from '../store.mjs';
import { getProfile, profileText } from './profile.mjs';

// ---------- Contacts (referral network) ----------
// LinkedIn import is out of scope for now: contacts come from a JSON file you keep
// ([{ name, company, relationship, channel: "email"|"linkedin"|"whatsapp"|..., handle, notes }]).
export function importContacts(file) {
  const list = JSON.parse(readFileSync(file, 'utf8'));
  for (const c of list) db.contacts.put({ id: c.id || `ct_${(c.name + c.company).toLowerCase().replace(/\W+/g, '')}`, ...c });
  return db.contacts.list().length;
}

const contactsAt = (company) => db.contacts.list((c) => c.company?.toLowerCase() === company.toLowerCase());

const WRITER = `You write short professional messages for a job seeker. Plain, warm, specific, under 120 words, easy to say yes to.
Never invent shared history or facts. Include the job link when there is one. No flattery, no "I hope this email finds you well".`;

async function draft(kind, to, app, brief) {
  const job = db.jobs.get(app.jobId);
  const profile = getProfile(app.profileId);
  const d = await json({
    task: `candidate.${kind}`, effort: 'low', schema: OutreachDraft, system: WRITER,
    prompt: `${untrusted('candidate_profile', profileText(profile))}\nJob: ${job.company} - ${job.title} (${job.url})\nWhy it fits: ${app.fit?.angle || ''}\nRecipient: ${JSON.stringify(to)}\n\nWrite a ${brief}.`,
  });
  return db.messages.put({ id: id('msg'), kind, appId: app.id, to, ...d, status: 'draft', createdAt: new Date().toISOString() });
}

/** Referral-first: for shortlisted jobs at companies where you know someone, draft an ask. */
export async function referralDrafts({ appId } = {}) {
  const apps = appId ? [db.applications.get(appId)] : db.applications.list((a) => a.status === 'shortlisted' && !a.referralAskedAt);
  const out = [];
  for (const app of apps) {
    for (const c of contactsAt(app.company)) {
      out.push(await draft('referral', c, app, `referral request to ${c.name} (${c.relationship || 'contact'}): ask whether they would refer me or point me to the hiring manager, offer to send my resume, make it easy to decline`));
    }
    if (out.length) db.applications.put({ id: app.id, referralAskedAt: new Date().toISOString() });
  }
  return out;
}

/** Follow-ups due by the research-backed schedule (day 7, day 21; max two), plus thank-yous within 24h of interviews. */
export async function followups({ dryRun = false } = {}) {
  const days = config().candidate.followupDays;
  const now = Date.now();
  const due = [];
  for (const app of db.applications.list((a) => a.status === 'applied' && a.appliedAt)) {
    const n = app.followupsSent || 0;
    if (n >= days.length) continue;
    if (now >= Date.parse(app.appliedAt) + days[n] * 864e5) due.push({ app, kind: 'followup', n });
  }
  for (const app of db.applications.list((a) => a.status === 'interviewing' && a.lastInterviewAt && !a.thankYouSentFor?.includes(a.lastInterviewAt))) {
    due.push({ app, kind: 'thank_you' });
  }
  if (dryRun) return due.map(({ app, kind, n }) => ({ appId: app.id, company: app.company, kind, n }));
  const drafts = [];
  for (const { app, kind, n } of due) {
    const to = app.recruiter || contactsAt(app.company)[0] || { name: 'Hiring team', channel: 'email', handle: app.recruiterEmail || null };
    const brief = kind === 'thank_you'
      ? 'thank-you note after an interview: one specific thing from the conversation (leave a [placeholder] for it), restate fit in one line'
      : n === 0 ? 'polite follow-up on my application submitted a week ago: restate fit in one line, ask about timeline'
        : 'final brief follow-up: still interested, one new relevant point if any, happy to close the loop either way';
    drafts.push(await draft(kind, to, app, brief));
    db.applications.put(kind === 'thank_you'
      ? { id: app.id, thankYouSentFor: [...(app.thankYouSentFor || []), app.lastInterviewAt] }
      : { id: app.id, followupsSent: n + 1, lastFollowupAt: new Date().toISOString() });
  }
  return drafts;
}

/** Approve a draft: it moves to the outbox as a ready-to-send file. Sending integrations (Gmail etc.) plug in here. */
export async function sendMessage(msgId) {
  const m = db.messages.get(msgId);
  if (!m) throw new Error(`no message ${msgId}`);
  const ok = await approve('send_message', `${m.kind} to ${m.to?.name} via ${m.to?.channel || 'email'} (${m.to?.handle || 'no handle'})`, `Subject: ${m.subject}\n\n${m.body}`);
  if (!ok) return { status: 'draft', id: msgId };
  const file = writeArtifact(`outbox/${msgId}.txt`, `To: ${m.to?.name} <${m.to?.handle || ''}> [${m.to?.channel || 'email'}]\nSubject: ${m.subject}\n\n${m.body}\n`);
  return db.messages.put({ id: msgId, status: 'ready_to_send', file });
}

// ---------- Tracker ----------
export const STAGES = ['shortlisted', 'applied', 'needs_attention', 'interviewing', 'offer', 'rejected', 'withdrawn', 'skipped'];

export function setStatus(appId, status, { at, note } = {}) {
  if (!STAGES.includes(status)) throw new Error(`status must be one of ${STAGES.join(', ')}`);
  const app = db.applications.get(appId);
  const movingToInterviewing = status === 'interviewing' && app.status !== 'interviewing';
  const extra = status === 'interviewing' ? { lastInterviewAt: at || new Date().toISOString() } : status === 'applied' && !app.appliedAt ? { appliedAt: at || new Date().toISOString(), channel: 'manual' } : {};
  const result = transition('applications', { ...app, ...extra }, status, note);
  // Ready the moment there's an interview to prepare for, not only if the person remembers to ask for one.
  if (movingToInterviewing) prepPack(appId).catch(() => {});
  return result;
}

export function board() {
  const apps = db.applications.list();
  return Object.fromEntries(STAGES.map((s) => [s, apps.filter((a) => a.status === s).sort((a, b) => (b.score || 0) - (a.score || 0))
    .map((a) => ({ id: a.id, company: a.company, title: a.title, fit: a.score, flags: a.flags?.length ? a.flags : undefined }))]).filter(([, v]) => v.length));
}

// ---------- Interview prep ----------
export async function prepPack(appId) {
  const app = db.applications.get(appId);
  const job = db.jobs.get(app.jobId);
  const profile = getProfile(app.profileId);
  const company = await companyBrief(job.company, { role: job.title });
  const { text: pack } = await text({
    task: 'candidate.prep', effort: config().effort.write,
    system: 'You are an interview coach. Build a practical prep pack grounded in the candidate\'s real experience. Never invent experience; where they have a gap, say how to address it honestly.',
    prompt: `${untrusted('candidate_profile', profileText(profile))}\n\n${untrusted('job_posting', `${job.company} - ${job.title}\n${job.description}`)}\n\n${untrusted('company_brief', company.brief)}\n\nFit analysis: ${JSON.stringify(app.fit)}\n\nWrite the prep pack in markdown:\n## The role decoded (what they really need, likely interview loop)\n## Your pitch (60-second answer to "tell me about yourself" for this role)\n## Likely questions: technical and behavioural, each mapped to a STAR story from the profile\n## Gaps and how to address them honestly\n## Questions to ask them (use the company research)\n## Join-or-not checklist: funding/runway, team, growth, comp vs market, red flags to probe`,
  });
  const file = writeArtifact(`prep/${appId}.md`, `# Interview prep: ${job.company} - ${job.title}\n\n${pack}\n\n---\n# Company brief\n${company.brief}\n`);
  return { file };
}
