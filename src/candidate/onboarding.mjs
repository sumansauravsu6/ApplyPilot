import { z } from 'zod';
import { config } from '../config.mjs';
import { json } from '../llm.mjs';
import { untrusted } from '../policy.mjs';
import { db } from '../store.mjs';
import { getProfile } from './profile.mjs';

// The questions job portals and ATS forms ask again and again. Answered once here, they become the "answer bank"
// the apply agent fills forms from, so autopilot rarely has to stop and ask.
// fromResume: the model may draft it from the resume; everything else needs the person (never guessed).
export const QUESTIONS = [
  { id: 'fullName', group: 'Contact', label: 'Full name', type: 'text', fromResume: true },
  { id: 'email', group: 'Contact', label: 'Email', type: 'email', fromResume: true },
  { id: 'phone', group: 'Contact', label: 'Phone (with country code)', type: 'tel', fromResume: true },
  { id: 'city', group: 'Contact', label: 'Current city', type: 'text', fromResume: true },
  { id: 'country', group: 'Contact', label: 'Current country', type: 'text', fromResume: true },
  { id: 'address', group: 'Contact', label: 'Postal address (only if a form requires it)', type: 'text' },
  { id: 'linkedin', group: 'Links', label: 'LinkedIn URL', type: 'url', fromResume: true },
  { id: 'github', group: 'Links', label: 'GitHub URL', type: 'url', fromResume: true },
  { id: 'portfolio', group: 'Links', label: 'Portfolio or personal site', type: 'url', fromResume: true },
  { id: 'currentTitle', group: 'Experience', label: 'Current or last job title', type: 'text', fromResume: true },
  { id: 'currentCompany', group: 'Experience', label: 'Current or last employer', type: 'text', fromResume: true },
  { id: 'yearsExperience', group: 'Experience', label: 'Total years of professional experience', type: 'number', fromResume: true },
  { id: 'highestEducation', group: 'Experience', label: 'Highest education (degree, field, institution, year)', type: 'text', fromResume: true },
  { id: 'workAuthorization', group: 'Work eligibility', label: 'Countries where you can work without sponsorship', type: 'text', help: 'e.g. India; or India, United States (green card)' },
  { id: 'needsSponsorship', group: 'Work eligibility', label: 'Will you need visa sponsorship for the countries you are targeting?', type: 'select', options: ['No', 'Yes', 'Depends on the country'] },
  { id: 'willingToRelocate', group: 'Work eligibility', label: 'Willing to relocate?', type: 'select', options: ['Yes', 'No', 'Within my country', 'For the right role'] },
  { id: 'currentSalary', group: 'Compensation', label: 'Current compensation (CTC), with currency', type: 'text', help: 'Some portals require it; leave blank to answer "prefer not to say" where allowed' },
  { id: 'expectedSalary', group: 'Compensation', label: 'Expected compensation, with currency', type: 'text' },
  { id: 'noticePeriod', group: 'Availability', label: 'Notice period', type: 'select', options: ['Immediate', '15 days', '30 days', '45 days', '60 days', '90 days', 'Serving notice'] },
  { id: 'earliestStart', group: 'Availability', label: 'Earliest start date (if serving notice)', type: 'text' },
  { id: 'willingToTravel', group: 'Availability', label: 'Willing to travel for work?', type: 'select', options: ['Yes', 'Occasionally', 'No'] },
  { id: 'languages', group: 'Experience', label: 'Languages you speak (and level)', type: 'text', fromResume: true },
  { id: 'heardFrom', group: 'Other', label: 'Default answer to "How did you hear about us?"', type: 'text', default: 'Company careers page' },
  { id: 'coverLetterDefault', group: 'Other', label: 'Short default cover note (tailored per job when used)', type: 'textarea' },
  { id: 'gender', group: 'Voluntary self-identification', label: 'Gender', type: 'select', options: ['Decline to self-identify', 'Woman', 'Man', 'Non-binary'], default: 'Decline to self-identify' },
  { id: 'ethnicity', group: 'Voluntary self-identification', label: 'Race / ethnicity (US forms)', type: 'select', options: ['Decline to self-identify'], default: 'Decline to self-identify', free: true },
  { id: 'veteran', group: 'Voluntary self-identification', label: 'Veteran status (US forms)', type: 'select', options: ['Decline to self-identify', 'I am not a protected veteran', 'I am a protected veteran'], default: 'Decline to self-identify' },
  { id: 'disability', group: 'Voluntary self-identification', label: 'Disability status', type: 'select', options: ['Decline to self-identify', 'No', 'Yes'], default: 'Decline to self-identify' },
];

export const REMOTE = { any: 'Remote, hybrid or on-site', hybrid_ok: 'Hybrid or remote', remote_only: 'Remote only', onsite_only: 'On-site only' };

const Draft = z.object({
  roles: z.array(z.string()).describe('3-6 job titles this person should search for, most likely first, based on their actual experience'),
  titleKeywords: z.array(z.string()).describe('short lowercase words/phrases a matching job title would contain, e.g. "backend", "data engineer"'),
  avoidTitleKeywords: z.array(z.string()).describe('lowercase title words for roles clearly outside their track or level (e.g. "intern", "sales")'),
  seniority: z.string().describe('e.g. "mid-level IC", "senior IC", "manager"'),
  countries: z.array(z.string()).describe('country names they appear to be based in or have worked in'),
  cities: z.array(z.string()).describe('cities from the resume'),
  stackLove: z.array(z.string()).describe('technologies/tools they use most'),
  goals: z.string().describe('one sentence on a plausible next career step, phrased as a suggestion'),
  answers: z.array(z.object({ id: z.string(), value: z.string() })).describe('drafted answers for the listed question ids; only what the resume states, else empty string'),
});

/** The person's rules for which jobs are worth applying to; shown in onboarding, enforced by the matcher. */
export const ROLE_TYPES = ['internship', 'intern', 'trainee', 'apprentice', 'teaching', 'teacher', 'tutor', 'sales', 'customer support', 'call center'];
export const JOB_TYPES = ['full-time', 'contract', 'part-time', 'temporary', 'freelance'];
export function defaultFitRules(answers = {}) {
  const yrs = Number(String(answers.yearsExperience || '').match(/[\d.]+/)?.[0]);
  return {
    maxRequiredYears: Number.isFinite(yrs) ? Math.ceil(yrs) : null,
    excludeRoleTypes: ['internship', 'intern', 'trainee', 'apprentice', 'teaching', 'sales'],
    payFloor: answers.currentSalary || '',
    homeCountry: answers.country || '',
    jobTypesHome: ['full-time'],
    jobTypesAbroad: ['full-time', 'contract'],
    abroadRequiresSponsorship: true,
  };
}

/** Drafts preferences and the resume-derived answers. The person confirms or edits all of it in onboarding. */
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const monthOf = (s) => {
  const t = String(s || '').toLowerCase();
  if (!t.trim() || /present|current|now|today/.test(t)) return Date.now();
  const y = t.match(/(19|20)\d{2}/)?.[0]; if (!y) return null;
  const m = Object.entries(MONTHS).find(([k]) => t.includes(k))?.[1] ?? 0;
  return Date.UTC(Number(y), m, 1);
};
/** Whole years of work from the roles' dates (internships and trainee roles left out; overlaps counted once). */
export function yearsFrom(experience = []) {
  const spans = experience.filter((e) => !/intern|trainee|apprentice/i.test(e.title || '')).map((e) => [monthOf(e.start), monthOf(e.end)]).filter(([a, b]) => a && b && b > a).sort((x, y) => x[0] - y[0]);
  if (!spans.length) return null;
  let total = 0; let [cs, ce] = spans[0];
  for (const [a, b] of spans.slice(1)) { if (a <= ce) ce = Math.max(ce, b); else { total += ce - cs; [cs, ce] = [a, b]; } }
  total += ce - cs;
  return Math.floor(total / (365.25 * 864e5));
}

/**
 * Drafts preferences and answers from the profile. `newResume`: what the resume says (name, contact, links, current
 * role, education) replaces the saved answers for those fields; other answers stay. `newPerson`: the resume is
 * someone else's (a sample, or a shared computer): roles, title keywords, seniority, stack and goals are drafted
 * afresh too. Places, remote, salary, visa and rules are always kept.
 */
export async function draftOnboarding(profileId = 'me', { newResume = false, newPerson = false } = {}) {
  const p = getProfile(profileId);
  const askable = QUESTIONS.filter((q) => q.fromResume);
  const d = await json({
    task: 'candidate.onboarding', effort: config().effort.extract, schema: Draft,
    system: 'You prepare a job seeker\'s onboarding form from their resume profile. Copy facts exactly; never invent links, numbers or employers. If the profile does not state something, return an empty string for it.',
    prompt: `${untrusted('candidate_profile', JSON.stringify(p.facts, null, 1))}\n\nDraft answers for these question ids: ${askable.map((q) => `${q.id} (${q.label})`).join('; ')}.\nAlso suggest roles, title keywords, seniority, locations and stack from the experience shown.`,
  });
  const facts = p.facts;
  const answers = Object.fromEntries(QUESTIONS.map((q) => [q.id, q.default || '']));
  for (const a of d.answers) if (a.id in answers && a.value) answers[a.id] = a.value;
  // Code-level facts beat model drafts where the profile has them.
  const now = (facts.experience || []).find((e) => !e.end || /present|current|now|today/i.test(e.end)) || (facts.experience || [])[0];
  const [city, ...country] = String(facts.location || '').split(/\s*,\s*/);
  const edu = (facts.education || [])[0];
  const years = facts.yearsExperience ?? yearsFrom(facts.experience);
  Object.assign(answers, Object.fromEntries(Object.entries({
    fullName: facts.name, email: facts.email, phone: facts.phone, yearsExperience: years != null ? String(years) : '',
    currentTitle: now?.title, currentCompany: now?.company?.split(/\s+[–—-]\s+/)[0], city: country.length ? city : '', country: country.at(-1) || '',
    highestEducation: edu ? [edu.degree, edu.institution].filter(Boolean).join(', ') : '',
  }).filter(([, v]) => v)));
  // Profile links: the LinkedIn profile, the GitHub account (not a repository), and a personal site.
  const links = (facts.links || []).map((l) => (typeof l === 'string' ? l : l.url || '')).filter((u) => u && !/^mailto:/i.test(u));
  const li = links.find((u) => /linkedin\.com\/in\//i.test(u)) || links.find((u) => /linkedin\.com/i.test(u));
  const gh = links.find((u) => /github\.com\/[\w-]+\/?$/i.test(u)) || links.find((u) => /github\.com/i.test(u))?.replace(/(github\.com\/[\w-]+).*/i, '$1');
  const site = links.find((u) => !/linkedin\.com|github\.com|gitlab\.com|google\.com|leetcode|hackerrank|kaggle|medium\.com|twitter\.com|x\.com/i.test(u));
  if (li) answers.linkedin = li;
  if (gh) answers.github = gh;
  if (site) answers.portfolio = site;
  const existing = newPerson ? { ...(p.preferences || {}), roles: [], titleKeywords: [], avoidTitleKeywords: [], seniority: '', stack: null, goals: '' } : (p.preferences || {});
  const saved = Object.fromEntries(Object.entries(p.answers || {}).filter(([, v]) => String(v ?? '').trim()));
  const fromResume = new Set(QUESTIONS.filter((q) => q.fromResume).map((q) => q.id));
  const merged = { ...answers, ...saved };
  // Someone else's old details must not survive: a field the new resume leaves empty is cleared for a new person.
  if (newResume || newPerson) for (const id of fromResume) if (String(answers[id] || '').trim() || newPerson) merged[id] = answers[id] || '';
  return {
    preferences: {
      roles: existing.roles?.length ? existing.roles : d.roles,
      titleKeywords: existing.titleKeywords?.length ? existing.titleKeywords : d.titleKeywords,
      avoidTitleKeywords: existing.avoidTitleKeywords?.length ? existing.avoidTitleKeywords : d.avoidTitleKeywords,
      seniority: existing.seniority || d.seniority,
      countries: existing.countries || d.countries,
      cities: existing.cities || d.cities,
      remote: existing.remote || 'any',
      remoteRegions: existing.remoteRegions || [],
      salaryFloor: existing.salaryFloor || null,
      stack: existing.stack || { love: d.stackLove, avoid: [] },
      companyStage: existing.companyStage || [],
      dealbreakers: existing.dealbreakers || [],
      goals: existing.goals || d.goals,
      excludeCompanies: existing.excludeCompanies || [],
      needsVisaSponsorship: existing.needsVisaSponsorship ?? false,
      fitRules: { ...defaultFitRules(answers), ...(existing.fitRules || {}) },
    },
    answers: merged,
    questions: QUESTIONS,
    options: { roleTypes: ROLE_TYPES, jobTypes: JOB_TYPES, remote: REMOTE },
  };
}

/** Saves what the person confirmed. Visa need is derived from the answer so the matcher and forms agree. */
export function saveOnboarding({ preferences, answers }, profileId = 'me') {
  const p = getProfile(profileId);
  const prefs = { ...p.preferences, ...preferences };
  if (answers?.needsSponsorship) prefs.needsVisaSponsorship = answers.needsSponsorship === 'Yes';
  const merged = { ...(p.answers || {}), ...answers };
  prefs.fitRules = { ...defaultFitRules(merged), ...(prefs.fitRules || {}) };
  if (!prefs.fitRules.homeCountry) prefs.fitRules.homeCountry = merged.country || '';
  // Preferred cities narrow the search; with none, anywhere in the chosen countries counts.
  prefs.cities = (prefs.cities || []).map((l) => String(l).trim()).filter(Boolean);
  prefs.locations = (prefs.cities.length ? prefs.cities : prefs.countries || []).map((l) => String(l).toLowerCase().trim()).filter(Boolean);
  prefs.remoteRegions = [...new Set([...(prefs.remoteRegions || []), ...(prefs.countries || []).map((c) => String(c).toLowerCase())])];
  return db.profiles.put({ id: profileId, preferences: prefs, answers: { ...(p.answers || {}), ...answers }, onboardedAt: p.onboardedAt || new Date().toISOString() });
}

/** The answer bank as text for prompts (apply agent, tailoring). Blank answers are left out. */
export const qkey = (q) => String(q || '').toLowerCase().replace(/\*|\(required\)|\(optional\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** A saved answer to the same question (differences in case, punctuation and "required" marks ignored). */
export function savedAnswer(p, question) {
  const k = qkey(question);
  return (p.extraAnswers || []).find((x) => qkey(x.question) === k)?.answer || null;
}
export function answerBankText(p) {
  const a = p.answers || {};
  return [...QUESTIONS.filter((q) => a[q.id]).map((q) => `${q.label}: ${a[q.id]}`), ...(p.extraAnswers || []).map((x) => `${x.question}: ${x.answer}`)].join('\n');
}

/** An answer the person gave to a question the agent asked; kept so it is never asked again. */
// A question that is one of the standard ones also fills that answer, so quick fill uses it on every form.
const STANDARD = [
  ['linkedin', /linked ?in/i], ['github', /github/i], ['portfolio', /portfolio|personal (web)?site/i],
  ['noticePeriod', /notice period/i], ['expectedSalary', /expect\w*.*(ctc|salary|compensation|pay)/i],
  ['currentSalary', /current.*(ctc|salary|compensation)|^\W*ctc\W*$/i], ['yearsExperience', /years of (total |professional )?experience/i],
  ['phone', /phone|mobile number/i],
];
/** The answer the profile already holds for a question: one given before, or the standard answer it is about. */
export function knownAnswer(p, question) {
  const saved = savedAnswer(p, question);
  if (saved) return saved;
  const std = STANDARD.filter(([, re]) => re.test(question)).map(([id]) => id);
  return std.length === 1 && String(p.answers?.[std[0]] ?? '').trim() ? p.answers[std[0]] : null;
}
export function rememberAnswer(question, answer, profileId = 'me') {
  const p = getProfile(profileId);
  const rest = (p.extraAnswers || []).filter((x) => qkey(x.question) !== qkey(question));
  const std = STANDARD.filter(([, re]) => re.test(question)).map(([id]) => id);
  const answers = std.length === 1 ? { ...(p.answers || {}), [std[0]]: answer } : p.answers;
  return db.profiles.put({ id: profileId, extraAnswers: [...rest, { question, answer, at: new Date().toISOString() }], ...(answers && { answers }) });
}
