import { db } from '../store.mjs';
import { countryOf } from '../sponsors.mjs';
import { countryCodes, countryName, COUNTRY_CHOICES } from '../discovery.mjs';
import { appliedBefore } from './ledger.mjs';
import { saveOnboarding } from './onboarding.mjs';
import * as autopilot from './autopilot.mjs';
import * as activity from '../activity.mjs';

// The simple app: the person picks countries, ApplyPilot searches and judges fit, shows the matches, and applies when
// told to (Review first) or on its own (Autonomous). Everything here is a view over what the harness already keeps;
// nothing new is stored except the mode.

// ---------- mode ----------
// review: search on demand, the person picks what to apply to. auto: search every few hours and apply to every
// strong (and, if they like, stretch) match without asking.
export function mode() { return autopilot.settings().enabled ? 'auto' : 'review'; }
export function setMode(m, { stretch } = {}) {
  if (!['review', 'auto'].includes(m)) throw new Error('mode is review or auto');
  const include = stretch === undefined ? autopilot.settings().include : stretch ? ['apply', 'stretch'] : ['apply'];
  autopilot.saveSettings({ enabled: m === 'auto', include });
  return mode();
}

// ---------- setup ----------
/** The three things the simple setup asks: countries, roles, visa need. Everything else was drafted from the resume. */
export function saveSetup({ countries, roles, needsSponsorship, mode: m } = {}) {
  const p = db.profiles.get('me');
  if (!p) throw new Error('upload your resume first');
  const list = (x) => [...new Set((Array.isArray(x) ? x : []).map((s) => String(s).trim()).filter(Boolean))];
  const cs = list(countries);
  if (!cs.length) throw new Error('pick at least one country');
  const unknown = cs.filter((c) => !countryCodes({ countries: [c] }).length);
  if (unknown.length) throw new Error(`not a country ApplyPilot can search yet: ${unknown.join(', ')}`);
  const preferences = { countries: cs };
  const rs = list(roles);
  if (roles !== undefined) { if (!rs.length) throw new Error('add at least one role'); preferences.roles = rs; }
  const answers = needsSponsorship ? { needsSponsorship } : {};
  saveOnboarding({ preferences, answers });
  if (m) setMode(m);
  return setupView();
}
export function setupView() {
  const p = db.profiles.get('me');
  const prefs = p?.preferences || {};
  return {
    countries: prefs.countries || [], roles: prefs.roles || [], needsSponsorship: p?.answers?.needsSponsorship || '',
    choices: COUNTRY_CHOICES, mode: mode(), stretch: autopilot.settings().include.includes('stretch'),
    everyHours: autopilot.settings().everyHours, dailyCap: autopilot.settings().dailyCap,
  };
}

// ---------- matches: what the person reviews ----------
const ageDays = (iso) => (iso ? Math.floor((Date.now() - Date.parse(iso)) / 864e5) : null);
/** Jobs that fit and are not applied to, nor the same job applied to under another link. Best first. */
export function matches() {
  const applied = new Set();
  return db.applications.list((a) => a.status === 'shortlisted' && !a.appliedAt && ['apply', 'stretch'].includes(a.verdict))
    .filter((a) => { const job = db.jobs.get(a.jobId) || a; if (appliedBefore(job, a.id)) { applied.add(a.id); return false; } return true; })
    .map((a) => {
      const job = db.jobs.get(a.jobId) || {};
      const age = ageDays(job.postedAt);
      return {
        id: a.id, company: a.company, title: a.title, score: a.score, verdict: a.verdict, location: job.location || '', country: countryOf(job.location) || '',
        salary: job.salary || null, postedDays: age, fresh: age != null && age <= 7, stale: age != null && age > 30, url: job.url || '',
        why: a.fit?.why ? String(a.fit.why).slice(0, 220) : '', visa: a.sponsor?.abroad ? (a.sponsor.verdict === 'ok' ? 'sponsors visas' : 'visa unclear') : null,
        inQueue: inQueue(a.id), seenAt: a.createdAt || null,
      };
    })
    // Strong before stretch, then fit, then fresher postings first: ghost jobs sink.
    .sort((x, y) => (x.verdict === y.verdict ? 0 : x.verdict === 'apply' ? -1 : 1) || (y.score || 0) - (x.score || 0) || (x.postedDays ?? 99) - (y.postedDays ?? 99));
}
const inQueue = (id) => { const q = autopilot.queueStatus(); return Boolean(q && !['finished', 'stopped'].includes(q.status) && q.ids.includes(id) && !q.done[id]); };

export function dismiss(id) {
  const a = db.applications.get(id);
  if (!a) throw new Error('no such job');
  if (a.appliedAt) throw new Error('already applied; change its status in the tracker instead');
  return db.applications.put({ id, status: 'skipped', dismissedAt: new Date().toISOString(), history: [...(a.history || []), { at: new Date().toISOString(), from: a.status, to: 'skipped', note: 'not interested' }] });
}

// ---------- progress: one bar for search → match → apply ----------
const fraction = (text) => { const m = String(text || '').match(/(\d+)\s*\/\s*(\d+)/); return m && Number(m[2]) ? Math.min(1, Number(m[1]) / Number(m[2])) : null; };
/** What ApplyPilot is doing right now, as a step of the pipeline with a fraction when it is known. */
export function progress() {
  const s = autopilot.searchStatus();
  const q = autopilot.queueStatus();
  const act = activity.snapshot();
  const ap = autopilot.status();
  const now = act.now ? { company: act.now.company, title: act.now.title, step: act.now.step || '' } : null;
  if (s.running) {
    const t = s.progress || '';
    const matching = /^(Judging|Strong match|Stretch|Not a fit|Checking visa)/.test(t);
    return { step: matching ? 'match' : 'search', text: t, fraction: fraction(t), stopping: s.stopping };
  }
  if (q && ['running', 'paused', 'waiting'].includes(q.status)) {
    const done = q.total - q.left;
    return { step: 'apply', text: now ? `Applying to ${now.company} · ${now.title}` : q.status === 'paused' ? 'Paused' : 'Starting the next application', detail: now?.step || '', fraction: q.total ? done / q.total : null, done, total: q.total, paused: q.status === 'paused' || act.paused, tally: q.tally };
  }
  if (ap.running) {
    const t = act.phase?.text || ap.log.at(-1)?.text || 'Working';
    const applying = Boolean(now) || /^Apply/.test(t);
    return { step: applying ? 'apply' : /^(Judging|Strong|Stretch)/.test(t) ? 'match' : 'search', text: now ? `Applying to ${now.company} · ${now.title}` : t, detail: now?.step || '', fraction: fraction(t), auto: true, paused: act.paused };
  }
  return null;
}

// ---------- the tracker ----------
// One line per application, from "applying" to an outcome, with how far along it is and whether it has gone quiet.
export const PIPELINE = ['applied', 'heard', 'interviewing', 'offer'];
export const COLUMNS = [
  ['applying', 'Applying'], ['applied', 'Applied'], ['interviewing', 'Interviewing'], ['offer', 'Offer'], ['closed', 'Closed'],
];
const QUIET_DAYS = 14; // no reply after two weeks: time for the one follow-up that research says helps
const GHOSTED_DAYS = 30; // a month of silence: most people never hear back after this
function columnOf(a) {
  if (a.status === 'interviewing') return 'interviewing';
  if (a.status === 'offer') return 'offer';
  if (['rejected', 'withdrawn'].includes(a.status)) return 'closed';
  if (a.appliedAt) return 'applied';
  if (a.status === 'needs_attention' || inQueue(a.id) || autopilot.currentApp() === a.id) return 'applying';
  return null;
}
export function trackerRow(a) {
  const job = db.jobs.get(a.jobId) || {};
  // Heard back: a real reply (assessment, interview, offer or rejection), not the automatic "we received it".
  const heard = ['interviewing', 'offer', 'rejected'].includes(a.status) || (a.history || []).some((h) => ['interviewing', 'offer', 'rejected'].includes(h.to));
  const stage = a.status === 'offer' ? 3 : a.status === 'interviewing' ? 2 : heard || a.status === 'rejected' ? 1 : a.appliedAt ? 0 : -1;
  const since = a.appliedAt ? ageDays(a.appliedAt) : null;
  const waiting = a.status === 'applied' && since != null;
  return {
    id: a.id, company: a.company, title: a.title, status: a.status, column: columnOf(a), stage, score: a.score,
    location: job.location || '', url: job.url || '', appliedAt: a.appliedAt || null, daysSinceApplied: since,
    quiet: waiting && since >= QUIET_DAYS && since < GHOSTED_DAYS, ghosted: waiting && since >= GHOSTED_DAYS,
    lastEmail: a.lastEmail ? { summary: a.lastEmail.summary, at: a.lastEmail.at } : null,
    action: (db.emails.list((e) => e.appId === a.id && e.actionNeeded && !e.done).sort((x, y) => String(y.date).localeCompare(String(x.date)))[0] || {}).actionNeeded || '',
    questions: (a.questions || []).filter((q) => !q.answeredAt).length, note: a.status === 'needs_attention' ? a.lastOutcome?.notes || '' : '',
    followupsSent: a.followupsSent || 0, updatedAt: a.updatedAt || a.history?.at(-1)?.at || a.appliedAt || null,
  };
}
export function tracker() {
  const rows = db.applications.list().map(trackerRow).filter((r) => r.column)
    .sort((x, y) => String(y.updatedAt || '').localeCompare(String(x.updatedAt || '')));
  const applied = rows.filter((r) => r.appliedAt);
  const count = (f) => applied.filter(f).length;
  return {
    columns: COLUMNS.map(([id, label]) => ({ id, label, rows: rows.filter((r) => r.column === id) })),
    funnel: {
      applied: applied.length, heard: count((r) => r.stage >= 1), interviewing: count((r) => r.stage >= 2), offers: count((r) => r.stage >= 3),
      rejected: count((r) => r.status === 'rejected'), quiet: count((r) => r.quiet), ghosted: count((r) => r.ghosted),
      responseRate: applied.length ? Math.round((count((r) => r.stage >= 1) / applied.length) * 100) : null,
    },
    countries: Object.entries(applied.reduce((m, r) => { const c = countryOf(r.location) || 'Other'; m[c] = (m[c] || 0) + 1; return m; }, {})).map(([code, n]) => ({ code, name: code === 'Other' ? code : countryName(code), n })).sort((x, y) => y.n - x.n),
  };
}

// ---------- the one button ----------
/** "Find jobs": search the person's countries. In Autonomous mode this is a full round now: search, judge, apply. */
export function find() {
  const p = db.profiles.get('me');
  if (!p?.preferences?.countries?.length) throw new Error('pick your countries first');
  if (autopilot.isRunning()) throw new Error('ApplyPilot is already working; wait for it to finish or press Stop');
  if (mode() === 'auto') {
    autopilot.runOnce({ manual: true }).catch(() => {});
    return { started: 'round' };
  }
  return autopilot.searchNow();
}

// ---------- advanced settings ----------
// Everything past countries/roles/mode, in one place: which jobs count, how autonomous applies, and the answers
// forms ask. Each maps onto what the matcher, prefilter and autopilot already read.
const list = (x) => (Array.isArray(x) ? x : String(x || '').split(',')).map((s) => String(s).trim()).filter(Boolean);
const num = (x, lo, hi) => { if (x === '' || x == null) return null; const n = Number(x); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : null; };
export function advancedView() {
  const p = db.profiles.get('me') || {};
  const pr = p.preferences || {}; const fr = pr.fitRules || {};
  const ap = autopilot.settings();
  return {
    filters: {
      remote: pr.remote || 'any', cities: pr.cities || [], excludeCompanies: pr.excludeCompanies || [], avoidTitleKeywords: pr.avoidTitleKeywords || [],
      dealbreakers: pr.dealbreakers || [], maxPostingAgeDays: pr.maxPostingAgeDays || null, requireSalary: Boolean(pr.requireSalary),
      maxRequiredYears: fr.maxRequiredYears ?? null, payFloor: fr.payFloor || '', jobTypesHome: fr.jobTypesHome || ['full-time'], jobTypesAbroad: fr.jobTypesAbroad || ['full-time', 'contract'],
      excludeRoleTypes: fr.excludeRoleTypes || [], abroadRequiresSponsorship: fr.abroadRequiresSponsorship !== false,
    },
    applying: { minScore: ap.minScore || 0, perCompany30d: ap.perCompany30d || 0, activeFrom: ap.activeFrom ?? null, activeTo: ap.activeTo ?? null },
    answers: p.answers || {}, extraAnswers: (p.extraAnswers || []).map(({ question, answer }) => ({ question, answer })),
  };
}
export function saveAdvanced({ filters, applying, answers } = {}) {
  const p = db.profiles.get('me');
  if (!p) throw new Error('upload your resume first');
  if (filters) {
    const f = filters;
    const fitRules = { ...(p.preferences?.fitRules || {}) };
    if ('maxRequiredYears' in f) fitRules.maxRequiredYears = num(f.maxRequiredYears, 0, 60);
    if ('payFloor' in f) fitRules.payFloor = String(f.payFloor || '').trim();
    for (const k of ['jobTypesHome', 'jobTypesAbroad', 'excludeRoleTypes']) if (k in f) fitRules[k] = list(f[k]);
    if ('abroadRequiresSponsorship' in f) fitRules.abroadRequiresSponsorship = Boolean(f.abroadRequiresSponsorship);
    const preferences = { fitRules };
    if ('remote' in f) { if (!['any', 'hybrid_ok', 'remote_only', 'onsite_only'].includes(f.remote)) throw new Error('unknown work style'); preferences.remote = f.remote; }
    for (const k of ['cities', 'excludeCompanies', 'avoidTitleKeywords', 'dealbreakers']) if (k in f) preferences[k] = list(f[k]);
    if ('maxPostingAgeDays' in f) preferences.maxPostingAgeDays = num(f.maxPostingAgeDays, 1, 365);
    if ('requireSalary' in f) preferences.requireSalary = Boolean(f.requireSalary);
    saveOnboarding({ preferences, answers: {} });
  }
  if (applying) {
    const a = applying; const out = {};
    if ('minScore' in a) out.minScore = num(a.minScore, 0, 100) || 0;
    if ('perCompany30d' in a) out.perCompany30d = num(a.perCompany30d, 0, 50) || 0;
    for (const k of ['activeFrom', 'activeTo']) if (k in a) out[k] = num(a[k], 0, 23);
    autopilot.saveSettings(out);
  }
  if (answers) saveOnboarding({ preferences: {}, answers: Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, String(v ?? '').trim()])) });
  return advancedView();
}

/** Every application as CSV, for a spreadsheet: the person's own record of their search. */
export function applicationsCsv() {
  // A cell starting with = + - @ would run as a formula in Excel or Sheets; prefix it so it stays text.
  const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const head = ['Company', 'Role', 'Location', 'Status', 'Fit', 'Applied on', 'Last update', 'Last email', 'Link'];
  const rows = db.applications.list((a) => a.status !== 'skipped').map((a) => {
    const j = db.jobs.get(a.jobId) || {};
    return [a.company, a.title, j.location || '', a.status, a.score ?? '', (a.appliedAt || '').slice(0, 10), (a.updatedAt || '').slice(0, 10), a.lastEmail?.summary || '', j.url || ''];
  }).sort((x, y) => String(y[5]).localeCompare(String(x[5])));
  return [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}
