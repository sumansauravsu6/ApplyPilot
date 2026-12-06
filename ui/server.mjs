#!/usr/bin/env node
// ApplyPilot local app: a web UI over the same harness the CLI uses. Listens on 127.0.0.1 only.
// Run: npm run ui   (then open http://127.0.0.1:4317)
// The automation browser stays in the background; the person only sees it when they choose to sign in somewhere.

import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { account, config, homePath } from '../src/config.mjs';
import * as accounts from '../src/accounts.mjs';
import * as oidc from '../src/auth/oidc.mjs';
import { activeBackend, activeModel, json, usageTotals } from '../src/llm.mjs';
import { detect, publicConnection, saveConnection } from '../src/connection.mjs';
import { setApprover, setAsker } from '../src/policy.mjs';
import { db, hash, readAudit } from '../src/store.mjs';
import { flags } from '../src/sources.mjs';
import { importProfile } from '../src/candidate/profile.mjs';
import { discover, evaluateJob, evaluateOne, TIER_LABEL } from '../src/candidate/jobs.mjs';
import { readPosting, recordPosting, validUrl } from '../src/candidate/fromurl.mjs';
import { apply, tailor } from '../src/candidate/apply.mjs';
import { prepPack, setStatus, STAGES, followups } from '../src/candidate/outreach.mjs';
import { analytics } from '../src/candidate/analytics.mjs';
import { draftOnboarding, JOB_TYPES, QUESTIONS, REMOTE, ROLE_TYPES, defaultFitRules, knownAnswer, qkey, rememberAnswer, saveOnboarding } from '../src/candidate/onboarding.mjs';
import { resumeForForms, RESUME_TYPES } from '../src/candidate/resume.mjs';
import * as autopilot from '../src/candidate/autopilot.mjs';
import * as gmail from '../src/gmail.mjs';
import * as webmail from '../src/webmail.mjs';
import { addPortal, catalog, listSources, removePortal, saveSourceKeys, saveSourceSettings, searchPlan, sourceSettings } from '../src/discovery.mjs';
import { register, registerStatus } from '../src/sponsors.mjs';
import { setWatching, watching } from '../src/browser.mjs';
import * as activity from '../src/activity.mjs';
import * as simple from '../src/candidate/simple.mjs';

const PORT = Number(process.env.APPLYPILOT_UI_PORT || 4317);
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const PAGE = new URL('./index.html', import.meta.url);
const ADVANCED = new URL('./advanced.html', import.meta.url);
const REDIRECT = `http://127.0.0.1:${PORT}/oauth/google/callback`;
const AUTH_REDIRECT = `http://127.0.0.1:${PORT}/auth/callback`;

// ---------- accounts ----------
// Each request runs inside account.run({ home, userId }); work it starts (searches, applications, Gmail checks)
// carries that context along, so it reads and writes that person's data only.
const me = () => account.getStore()?.userId || null;
const ctxOf = (userId) => ({ userId, home: accounts.homeOf(userId) });
// One automation browser per computer: while it works for one account, another account's searches and
// applications wait (and are told why) instead of mixing in.
let workOwner = null;
const machineBusy = () => autopilot.isRunning() || autopilot.searchStatus().running || draining || Boolean(activity.current());
const mineOrIdle = () => !machineBusy() || workOwner === me();
function claimMachine() {
  if (!mineOrIdle()) throw new Error('ApplyPilot is busy searching or applying for another account on this computer. It carries on with yours when that finishes; try again in a few minutes.');
  workOwner = me();
}
const WORK = new Set(['POST /api/find', 'POST /api/apply-all', 'POST /api/apply-all/resume', 'POST /api/apps/:id/apply', 'POST /api/apps/:id/retry', 'POST /api/autopilot/run', 'POST /api/search', 'POST /api/discover', 'POST /api/apply-url']);
const mineOnly = (list) => list.filter((x) => x.userId === me());

// ---------- background tasks (model calls take seconds to minutes) ----------
const tasks = new Map();
function startTask(label, fn) {
  const t = { id: randomUUID().slice(0, 8), label, status: 'running', startedAt: Date.now(), userId: me() };
  tasks.set(t.id, t);
  Promise.resolve().then(fn).then(
    (result) => Object.assign(t, { status: 'done', result, endedAt: Date.now() }),
    (e) => Object.assign(t, { status: 'error', error: e.message, endedAt: Date.now() }),
  );
  return { task: t.id };
}

// ---------- the person in the loop ----------
// Autopilot submissions are pre-approved by turning autopilot on. A one-off "Apply" the person starts asks first,
// unless they ticked "submit without asking". Questions never block: they are parked on the application ("Needs you").
const pending = new Map();
const manualAuto = new Set(); // application ids the person sent with "submit without asking"
let manualApp = null;
const waitFor = (item) => new Promise((resolve) => { const id = randomUUID().slice(0, 8); pending.set(id, { id, ...item, userId: me(), at: Date.now(), resolve }); });
setApprover((action, summary, details) => {
  if (action === 'submit_application' && (autopilot.isRunning() || manualAuto.has(manualApp))) return true;
  return waitFor({ kind: 'approval', action, summary, details });
});
setAsker(() => 'Saved under "Action needed" for the candidate; they answer it later and this application is retried then. Do not wait: keep filling everything else. If another field also needs the candidate, call ask_human for it too (one question per call). Do not submit; when the rest is done, finish with status needs_user_input.');

// ---------- helpers ----------
const profileSummary = () => {
  const p = db.profiles.get('me');
  if (!p) return null;
  return { name: p.facts.name, headline: p.facts.headline, email: p.facts.email, skills: (p.facts.skills || []).map((s) => s.name), experience: (p.facts.experience || []).length, resume: basename(p.resumePath || ''), resumePdf: p.resumePdf ? basename(p.resumePdf) : null, contact: { phone: p.facts.phone, location: p.facts.location, links: p.facts.links || [] }, education: (p.facts.education || []).map((e) => [e.degree, e.institution, e.year].filter(Boolean).join(', ')), roles: (p.facts.experience || []).slice(0, 4).map((e) => [e.title, e.company].filter(Boolean).join(' at ')), onboarded: Boolean(p.onboardedAt), flags: p.ingestionFlags };
};

function uploadsDir() { const d = homePath('uploads'); mkdirSync(d, { recursive: true }); return d; }
const safeName = (n) => basename(String(n || 'resume.md')).replace(/[^\w.-]+/g, '_').slice(0, 80);

async function postingFrom({ url, text, company, title, location, applyUrl }) {
  if (text) {
    const j = { id: `job_${hash(text)}`, source: 'manual', company: company || 'Unknown', title: title || 'Unknown', location: location || '', url: applyUrl || '', applyUrl: applyUrl || null, description: text };
    return { ...j, flags: flags(j) };
  }
  if (!/^https?:\/\//.test(url || '')) throw new Error('give a job posting URL (http/https) or paste the posting text');
  const { workTab } = await import('../src/browser.mjs');
  const page = await workTab('search', url);
  try {
    const r = await page.read(15000);
    const j = { id: `job_${hash(url)}`, source: 'manual', company: company || new URL(url).host.replace(/^www\./, ''), title: title || r.title || 'Unknown', location: location || '', url, applyUrl: applyUrl || url, description: r.text || JSON.stringify(r) };
    return { ...j, flags: flags(j) };
  } finally { await page.close(); }
}

const appRow = (a) => {
  const job = db.jobs.get(a.jobId) || {};
  return {
    id: a.id, company: a.company, title: a.title, status: a.status, score: a.score, verdict: a.verdict, tier: TIER_LABEL[a.verdict],
    location: job.location || '', source: job.source || a.channel || '', url: job.url || '', salary: job.salary || null, postedAt: job.postedAt || null,
    appliedAt: a.appliedAt || null, updatedAt: a.updatedAt || a.history?.at(-1)?.at || null, questions: (a.questions || []).length,
    note: a.lastOutcome?.notes || a.lastEmail?.summary || '', flags: a.flags || [],
    visa: a.sponsor?.abroad ? (a.sponsor.verdict === 'ok' ? 'sponsors visas' : 'visa unclear') : null,
  };
};
const appView = (a) => {
  const job = db.jobs.get(a.jobId) || {};
  return { ...a, tier: TIER_LABEL[a.verdict], job: { url: job.url, applyUrl: job.applyUrl, location: job.location, source: job.source, native: !!job.native, salary: job.salary, postedAt: job.postedAt, description: (job.description || '').slice(0, 20000) }, emails: db.emails.list((e) => e.appId === a.id).map(({ body, ...e }) => e) };
};

const todo = () => {
  const questions = new Map(); const handoffs = [];
  for (const a of db.applications.list((x) => x.status === 'needs_attention' && !continuing.some((c) => c.id === x.id) && x.id !== activity.current()?.appId)) {
    const open = (a.questions || []).filter((q) => !q.answeredAt);
    for (const q of open) {
      const k = qkey(q.question);
      const e = questions.get(k) || { question: q.question, at: q.at, apps: [], options: [] };
      if (q.options?.length && !e.options.length) e.options = q.options;
      e.apps.push({ id: a.id, company: a.company, title: a.title }); questions.set(k, e);
    }
    if (!open.length) handoffs.push({ id: a.id, company: a.company, title: a.title, reason: a.lastOutcome?.notes || '', url: db.jobs.get(a.jobId)?.url || '' });
  }
  return { questions: [...questions.values()].sort((x, y) => y.apps.length - x.apps.length || String(x.at).localeCompare(String(y.at))), handoffs };
};
// Closes every open question the profile can now answer (given before, or a standard answer such as LinkedIn or
// notice period), and questions about a previous person's details (`stale`: their name). Applications left with
// nothing open go back in the queue and autopilot carries on. Returns how many went back.
function resolveKnown(direct = {}, { stale } = {}) {
  const p = db.profiles.get('me'); if (!p) return 0;
  const old = stale && String(stale).toLowerCase(); let requeued = 0; const now = new Date().toISOString();
  for (const a of db.applications.list((x) => (x.questions || []).some((q) => !q.answeredAt))) {
    let changed = false;
    const questions = a.questions.map((q) => {
      if (q.answeredAt) return q;
      if (old && q.question.toLowerCase().includes(old)) { changed = true; return { ...q, answeredAt: now, answer: '(no longer applies: the profile was corrected)' }; }
      const ans = direct[qkey(q.question)] || knownAnswer(p, q.question);
      if (!ans) return q;
      changed = true; return { ...q, answer: ans, answeredAt: now };
    });
    if (!changed) continue;
    db.applications.put({ id: a.id, questions, requeuedAt: now });
    if (a.status === 'needs_attention' && questions.every((q) => q.answeredAt)) { continueApp(a.id); requeued++; }
  }
  if (requeued) autopilot.tick();
  return requeued;
}
// Goes on with an application that waited for the person, in the tab it was filled in, as soon as they answer.
// During an autopilot round it joins that round's queue; otherwise it starts right away (one at a time).
const continuing = [];
let draining = false;
function continueApp(id) {
  db.applications.put({ id, requeuedAt: new Date().toISOString() });
  if (autopilot.isRunning()) {
    setStatus(id, 'shortlisted', { note: 'answered; continuing in this round' });
    if (autopilot.queueStatus()?.live) autopilot.applyAll([id]);
    return 'queued in the running round';
  }
  if (!continuing.some((c) => c.id === id)) continuing.push({ id, ctx: account.getStore() });
  drain();
  return 'continuing now';
}
async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (continuing.length) {
      if (autopilot.isRunning()) { for (const c of continuing.splice(0)) account.run(c.ctx, () => { setStatus(c.id, 'shortlisted', { note: 'answered; continuing in this round' }); if (autopilot.queueStatus()?.live) autopilot.applyAll([c.id]); }); break; }
      const { id, ctx } = continuing[0];
      workOwner = ctx?.userId || workOwner;
      await account.run(ctx, () => applyContinued(id));
      continuing.shift();
    }
  } finally { draining = false; }
}
async function applyContinued(id) {
  const a = db.applications.get(id);
  if (!a || a.appliedAt) return;
  // Submitting without asking again when autopilot is on (the person chose that); otherwise they approve it.
  if (autopilot.settings().enabled) manualAuto.add(id);
  manualApp = id;
  try { await apply(id, { force: true }); } catch (e) { db.applications.put({ id, status: 'needs_attention', lastOutcome: { status: 'failed', notes: e.message } }); }
  finally { manualAuto.delete(id); manualApp = null; }
}
// The search on the Dashboard: what it is doing now, and the jobs it judged so far (or last time), best first.
function searchView() {
  const s = autopilot.searchStatus();
  const id = s.running ? s.id : s.last?.searchId;
  const jobs = id ? db.applications.list((a) => a.searchId === id).map(appRow).sort((a, b) => (b.score || 0) - (a.score || 0)) : [];
  const waiting = db.applications.list((a) => a.status === 'shortlisted' && !a.appliedAt && a.searchId !== id && a.verdict !== 'skip').length;
  return { ...s, lines: s.lines.slice(-12), jobs, olderWaiting: waiting };
}
const needsYou = () => db.applications.list((a) => a.status === 'needs_attention').map((a) => ({
  id: a.id, company: a.company, title: a.title, score: a.score, questions: (a.questions || []).filter((q) => !q.answeredAt).map((q) => q.question), reason: a.lastOutcome?.notes || '', url: db.jobs.get(a.jobId)?.url || '',
}));

function stats() {
  const apps = db.applications.list();
  const since = (d) => Date.now() - d * 864e5;
  const count = (s) => apps.filter((a) => a.status === s).length;
  return {
    appliedToday: apps.filter((a) => a.appliedAt?.startsWith(new Date().toISOString().slice(0, 10))).length,
    appliedWeek: apps.filter((a) => a.appliedAt && Date.parse(a.appliedAt) > since(7)).length,
    appliedTotal: apps.filter((a) => a.appliedAt).length,
    queued: apps.filter((a) => a.status === 'shortlisted').length,
    interviewing: count('interviewing'), offers: count('offer'), rejected: count('rejected'), needsYou: count('needs_attention'),
    skipped: count('skipped'),
  };
}

const onboardingView = () => {
  const p = db.profiles.get('me');
  return { preferences: p?.preferences || {}, answers: p?.answers || {}, extraAnswers: p?.extraAnswers || [], questions: QUESTIONS, options: { roleTypes: ROLE_TYPES, jobTypes: JOB_TYPES, remote: REMOTE }, fitDefaults: defaultFitRules(p?.answers || {}) };
};

const TestReply = z.object({ ok: z.boolean(), reply: z.string() });

// ---------- routes ----------
const routes = {
  // ---- the simple app: countries -> matches -> apply (review first or autonomous) -> tracker ----
  'GET /api/home': () => {
    const c = publicConnection();
    return {
      connection: { backend: c.backend, label: c.connections?.[c.backend]?.label || c.backend, model: activeModel() },
      profile: profileSummary(),
      setup: simple.setupView(),
      progress: mineOrIdle() ? simple.progress() : null,
      busyOther: !mineOrIdle(),
      me: accounts.getUser(me()),
      googleReady: gmail.googleReady(),
      matches: simple.matches(),
      lastSearch: (({ lines, ...s }) => s)(autopilot.searchStatus()),
      queue: autopilot.queueStatus(),
      autopilot: (({ log, ...a }) => a)(autopilot.status()),
      todo: todo(),
      stats: stats(),
      gmail: webmail.mailStatus(),
      pending: mineOnly([...pending.values()]).map(({ resolve, ...p }) => p),
      feed: mineOrIdle() ? activity.snapshot().feed.slice(-8) : [],
    };
  },
  'POST /api/setup': (b) => { const r = simple.saveSetup(b); resolveKnown(); autopilot.tick(); return r; },
  'POST /api/mode': (b) => {
    simple.setMode(b.mode, { stretch: b.stretch });
    if (b.dailyCap !== undefined) autopilot.saveSettings({ dailyCap: Math.max(0, Number(b.dailyCap) || 0) });
    if (b.everyHours) autopilot.saveSettings({ everyHours: Math.max(1, Math.min(48, Number(b.everyHours) || 6)) });
    autopilot.tick();
    return simple.setupView();
  },
  'POST /api/find': () => simple.find(),
  'GET /api/advanced': () => ({ ...simple.advancedView(), questions: QUESTIONS, watch: watching() }),
  'POST /api/advanced': (b) => { const r = simple.saveAdvanced(b); if (b.answers) resolveKnown(); if (typeof b.watch === 'boolean') setWatching(b.watch); autopilot.tick(); return { ...r, questions: QUESTIONS, watch: watching() }; },
  'POST /api/answers/forget-one': (b) => { const p = db.profiles.get('me'); db.profiles.put({ id: 'me', extraAnswers: (p?.extraAnswers || []).filter((x) => x.question !== b.question) }); return simple.advancedView(); },
  'POST /api/account/password': (b) => accounts.changePassword(me(), b),
  'GET /api/tracker': () => simple.tracker(),
  'POST /api/apps/:id/dismiss': (_, id) => appRow(simple.dismiss(id)),
  'GET /api/state': () => ({
    connection: { ...publicConnection(), model: activeModel() },
    profile: profileSummary(),
    stats: stats(),
    autopilot: autopilot.status(),
    search: searchView(),
    queue: autopilot.queueStatus(),
    browserWatch: watching(),
    activity: { ...activity.snapshot(), continuing: continuing.filter((c) => c.ctx?.userId === me()).map(({ id }) => { const a = db.applications.get(id); return { id, company: a?.company, title: a?.title }; }) },
    gmail: webmail.mailStatus(),
    needsYou: needsYou(),
    todo: todo(),
    actions: db.emails.list((e) => e.actionNeeded && !e.done).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8).map(({ body, ...e }) => e),
    pending: mineOnly([...pending.values()]).map(({ resolve, ...p }) => p),
    tasks: mineOnly([...tasks.values()]).filter((t) => t.status === 'running').map(({ result, ...t }) => t),
    usage: usageTotals(),
  }),

  // connection
  'GET /api/detect': () => detect(),
  'POST /api/connection': (b) => saveConnection(b),
  'POST /api/connection/test': () => startTask(`Test ${activeBackend()} connection`, async () => {
    const t0 = Date.now();
    const out = await json({ task: 'connection.test', schema: TestReply, effort: 'low', system: 'You are a connectivity check. Answer briefly.', prompt: 'Set ok to true and reply with one short sentence saying which model you are.' });
    return { ...out, backend: activeBackend(), model: activeModel(), seconds: Math.round((Date.now() - t0) / 100) / 10 };
  }),

  // resume → profile → drafted onboarding (preferences + the questions portals ask)
  'POST /api/profile': (b) => {
    const dir = uploadsDir();
    let resume;
    if (b.resumeBase64) { resume = join(dir, safeName(b.resumeName)); writeFileSync(resume, Buffer.from(b.resumeBase64, 'base64')); }
    else if (b.resumeText) { resume = join(dir, 'resume.md'); writeFileSync(resume, b.resumeText); }
    else throw new Error('upload a resume first');
    const prefsFile = join(dir, 'preferences.json');
    writeFileSync(prefsFile, JSON.stringify(db.profiles.get('me')?.preferences || {}, null, 2));
    return startTask('Reading your resume', async () => {
      const old = db.profiles.get('me');
      await importProfile({ resume, preferences: prefsFile });
      if (old?.answers) db.profiles.put({ id: 'me', answers: old.answers, extraAnswers: old.extraAnswers, onboardedAt: old.onboardedAt });
      // A new resume replaces what came from the old one (name, contact, links, current role, education); answers to
      // other questions stay. A resume of a different person also redrafts roles, keywords and stack, and drops the
      // cover notes written from the old profile so they are written again.
      const person = (x) => String(x || '').toLowerCase().replace(/[^a-z]/g, '');
      const name = person(db.profiles.get('me').facts.name);
      const newPerson = Boolean(name) && [old?.facts?.name, old?.answers?.fullName].some((n) => n && person(n) !== name);
      const draft = await draftOnboarding('me', { newResume: Boolean(old), newPerson });
      if (old?.onboardedAt) db.profiles.put({ id: 'me', answers: draft.answers, ...(newPerson && { preferences: draft.preferences }) });
      if (newPerson) for (const a of db.applications.list((x) => !x.appliedAt && x.tailoring)) db.applications.put({ id: a.id, tailoring: null, unverifiedClaims: [] });
      resolveKnown({}, { stale: [old?.answers?.fullName, old?.facts?.name].find((n) => n && person(n) !== name) });
      return { profile: profileSummary(), draft, newPerson };
    });
  },
  'POST /api/onboarding/draft': () => startTask('Drafting your answers', () => draftOnboarding()),
  'GET /api/onboarding': () => onboardingView(),
  'POST /api/onboarding': (b) => { saveOnboarding({ preferences: b.preferences || {}, answers: b.answers || {} }); resolveKnown(); return onboardingView(); },
  'POST /api/answers/forget': (b) => { const p = db.profiles.get('me'); db.profiles.put({ id: 'me', extraAnswers: (p.extraAnswers || []).filter((x) => x.question !== b.question) }); return onboardingView(); },

  // autopilot
  'GET /api/autopilot': () => autopilot.status(),
  'POST /api/autopilot': (b) => { autopilot.saveSettings(b); autopilot.tick(); return autopilot.status(); },
  'POST /api/autopilot/run': () => { if (autopilot.isRunning()) throw new Error('a round is already running'); autopilot.runOnce({ manual: true }).catch(() => {}); return autopilot.status(); },

  // jobs and applications
  'GET /api/apps': () => db.applications.list().map(appRow).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))),
  // How the search is actually converting: applied -> responded -> interviewing -> offers, by portal and country.
  'GET /api/analytics': () => analytics(),
  'GET /api/followups': () => followups({ dryRun: true }),
  'POST /api/followups': () => followups(),
  // Search now: one at a time, progress and each judged job shown as it happens (see searchView).
  'POST /api/discover': () => autopilot.searchNow(),
  'POST /api/search': () => autopilot.searchNow(),
  'POST /api/search/stop': () => autopilot.stopSearch(),
  'GET /api/search': () => searchView(),
  // Apply all: a saved list worked through one by one; pause, stop and resume where it left off.
  'POST /api/apply-all': (b) => autopilot.applyAll(Array.isArray(b.ids) ? b.ids.map(String) : []),
  'POST /api/apply-all/pause': () => autopilot.pauseQueue(),
  'POST /api/apply-all/resume': () => autopilot.resumeQueue(),
  'POST /api/apply-all/stop': () => autopilot.stopQueue(),
  // Job links the person found themselves: read each posting, check it was never applied to, judge it, then queue it
  // for applying (or just add it to the matches when review is true).
  'POST /api/apply-url': (b) => {
    const bad = []; const ok = (u) => { try { return validUrl(u); } catch { bad.push(u); return null; } };
    const urls = [...new Set(String(b.urls ?? b.url ?? '').split(/[\s,]+/).filter(Boolean).map(ok).filter(Boolean))].slice(0, 20);
    if (!urls.length) throw new Error('paste at least one full job link, starting with https://');
    if (!db.profiles.get('me')) throw new Error('set up your profile first (Settings)');
    return startTask(urls.length > 1 ? `Reading ${urls.length} job links` : 'Reading the job link', async () => {
      const out = bad.map((url) => ({ url, status: 'not a link', note: 'paste the full link, starting with https://' })); const queue = [];
      for (const url of urls) {
        try {
          const job = await readPosting(url);
          let judged = {};
          try { const e = await evaluateJob(job, db.profiles.get('me')); judged = { fit: e.fit, score: e.score, verdict: e.verdict === 'skip' ? 'stretch' : e.verdict }; } catch { /* no AI connected: applied as pasted */ }
          const r = recordPosting(job, judged);
          if (r.blocked) { out.push({ url, status: 'already applied', note: r.blocked }); continue; }
          if (!b.review) queue.push(r.app.id);
          out.push({ url, id: r.app.id, company: job.company, title: job.title, location: job.location, score: r.app.score, verdict: r.app.verdict, status: b.review ? 'added to matches' : 'queued to apply', note: judged.fit && judged.fit.verdict === 'skip' ? `weak fit: ${String(judged.fit.why || '').slice(0, 160)}` : '' });
        } catch (e) { out.push({ url, status: 'could not read', note: e.message }); }
      }
      if (queue.length) autopilot.applyAll(queue);
      return { results: out, queued: queue.length };
    });
  },
  'POST /api/eval': (b) => startTask('Checking a posting', async () => appView(await evaluateOne(await postingFrom(b)))),
  'GET /api/apps/:id': (_, id) => { const a = db.applications.get(id); if (!a) throw new Error('no such application'); return appView(a); },
  'POST /api/apps/:id/tailor': (_, id) => startTask('Tailoring', () => tailor(id).then(appView)),
  // The person's controls over work in progress.
  'POST /api/activity/pause': (b) => { if (!mineOrIdle()) throw new Error('that work belongs to another account'); const on = b.paused !== false; if (autopilot.queueStatus()?.live) on ? autopilot.pauseQueue() : autopilot.resumeQueue(); return activity.setPaused(on); },
  'POST /api/activity/cancel': () => { if (!mineOrIdle()) throw new Error('that work belongs to another account'); return activity.cancelCurrent(); },
  'POST /api/activity/stop': () => { if (!mineOrIdle()) throw new Error('that work belongs to another account'); continuing.splice(1); autopilot.stopSearch(); if (autopilot.queueStatus()?.live) autopilot.stopQueue(); return activity.stopRound(); },
  'POST /api/apps/:id/apply': (b, id) => startTask('Applying', async () => {
    if (b.auto) manualAuto.add(id);
    manualApp = id;
    try { const r = await apply(id, { force: true }); return { ...r, app: appView(db.applications.get(id)) }; }
    finally { manualAuto.delete(id); manualApp = null; }
  }),
  // Answers to "Needs you" questions: remembered for every future form, then the application goes back in the queue.
  'POST /api/apps/:id/answers': (b, id) => {
    const a = db.applications.get(id);
    if (!a) throw new Error('no such application');
    for (const x of b.answers || []) if (x.question && String(x.answer || '').trim()) rememberAnswer(x.question, String(x.answer).trim());
    const given = new Map((b.answers || []).filter((x) => String(x.answer || '').trim()).map((x) => [x.question, String(x.answer).trim()]));
    db.applications.put({ id, questions: (a.questions || []).map((q) => (given.has(q.question) ? { ...q, answer: given.get(q.question), answeredAt: new Date().toISOString() } : q)) });
    // Other applications that asked the same thing are answered too; each one with nothing left open carries on now.
    resolveKnown(Object.fromEntries([...given].map(([q, v]) => [qkey(q), v])));
    const now = db.applications.get(id);
    if (now.status === 'needs_attention' && (now.questions || []).every((q) => q.answeredAt)) continueApp(id);
    return appView(db.applications.get(id));
  },
  // One answer from "Action needed": remembered for every future form; each application that was waiting only on
  // answers goes back in the queue, and autopilot carries on.
  'POST /api/questions/answer': (b) => {
    const question = String(b.question || '').trim(); const answer = String(b.answer || '').trim();
    if (!question || !answer) throw new Error('type an answer first');
    rememberAnswer(question, answer);
    const requeued = resolveKnown({ [qkey(question)]: answer });
    return { requeued, todo: todo() };
  },
  'POST /api/apps/:id/retry': (_, id) => ({ how: continueApp(id), app: appView(db.applications.get(id)) }),
  'GET /api/resume/info': () => { const p = db.profiles.get('me'); return { pdf: p?.resumePdf ? basename(p.resumePdf) : null, source: p?.resumePath ? basename(p.resumePath) : null, types: RESUME_TYPES }; },
  'POST /api/resume/pdf': () => startTask('Making your resume PDF', async () => { const p = db.profiles.get('me'); if (!p) throw new Error('upload a resume first'); const f = await resumeForForms(p); return { pdf: basename(f) }; }),
  'POST /api/apps/:id/status': (b, id) => appView(setStatus(id, b.status, { note: b.note })),
  'POST /api/apps/:id/prep': (_, id) => startTask('Interview prep pack', async () => { const { file } = await prepPack(id); return { markdown: readFileSync(file, 'utf8') }; }),

  // sources
  'GET /api/sources': () => {
    const c = catalog();
    return { sources: listSources(), settings: sourceSettings(), companies: (c.companies || []).length, ats: Object.keys(c.ats || {}), customBoards: db.portals.list((p) => p.kind === 'board').length };
  },
  // where autopilot searches, country by country (from the saved preferences, or a draft being edited)
  'GET /api/plan': () => searchPlan(db.profiles.get('me')?.preferences || {}),
  'POST /api/plan': (b) => searchPlan(b.preferences || {}),
  'GET /api/registers': () => registerStatus(),
  'POST /api/registers/refresh': (b) => startTask(`Refresh visa sponsor list (${b.country})`, async () => {
    const r = await register(b.country, { refresh: true });
    if (r.error) throw new Error(r.error);
    return { size: r.size };
  }),
  'POST /api/sources/toggle': (b) => {
    const s = sourceSettings();
    const disabled = new Set(s.disabled);
    if (b.enabled) disabled.delete(b.id); else disabled.add(b.id);
    return saveSourceSettings({ disabled: [...disabled] });
  },
  'POST /api/sources/add': (b) => addPortal(b),
  'POST /api/sources/remove': (b) => removePortal(b.id),
  'POST /api/sources/keys': (b) => ({ saved: saveSourceKeys(b) }),
  'POST /api/sources/settings': (b) => saveSourceSettings(Object.fromEntries(Object.entries(b).filter(([k]) => ['companiesPerRun', 'perPortal', 'browserPerPortal', 'portalsPerRun'].includes(k)).map(([k, v]) => [k, Math.max(1, Math.min(500, Number(v) || 1))]))),

  // gmail (read-only)
  'GET /api/gmail': () => ({ ...webmail.mailStatus(), redirectUri: REDIRECT }),
  // Gmail read in ApplyPilot's own browser, with the person's permission (asked once). That browser has one Gmail
  // signed in, so only the first account on this computer can use it; others connect through Google instead.
  'POST /api/gmail/browser': (b) => {
    const u = accounts.getUser(me());
    if (b.allow && u && !u.owner) throw new Error('ApplyPilot\'s browser reads the Gmail of the first account on this computer; connect your own Gmail through Google instead');
    const st = webmail.setAllowed(b.allow === true);
    if (st.allowed && !gmail.status().connected && !machineBusy()) startTask('Checking Gmail', () => webmail.checkMail());
    return webmail.mailStatus();
  },
  'POST /api/gmail/client': (b) => { if (gmail.googleReady() && !accounts.getUser(me())?.owner) throw new Error('only the first account on this computer can change the Google app client'); return gmail.saveClient(b); },
  'POST /api/gmail/auth': () => ({ url: gmail.authUrl(REDIRECT) }),
  'POST /api/gmail/sync': () => { if (webmail.via() === 'browser' && !mineOrIdle()) throw new Error('ApplyPilot\'s browser is busy for another account; try again in a few minutes'); return startTask('Checking Gmail', () => webmail.checkMail()); },
  'POST /api/gmail/disconnect': () => gmail.disconnect(),
  'GET /api/emails': () => db.emails.list().map(({ body, ...e }) => ({ ...e, app: e.appId ? appRow(db.applications.get(e.appId) || {}) : null })).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 300),
  'POST /api/emails/:id/track': (_, id) => appRow(gmail.trackFromEmail(id)),
  'POST /api/emails/:id/done': (_, id) => db.emails.put({ id, done: true }),

  // misc
  'GET /api/tasks/:id': (_, id) => { const t = tasks.get(id); if (!t || t.userId !== me()) throw new Error('no such task'); return t; },
  'POST /api/pending/:id': (b, id) => {
    const p = pending.get(id);
    if (!p || p.userId !== me()) throw new Error('already answered');
    pending.delete(id);
    p.resolve(p.kind === 'approval' ? b.approve === true : String(b.answer || ''));
    return { ok: true };
  },
  // show the automation browser while it works (off: it stays minimized)
  'POST /api/browser/watch': (b) => setWatching(b.watch === true),
  'POST /api/browser/signin': (b) => startTask('Opening the ApplyPilot browser', async () => {
    const { showWindow } = await import('../src/browser.mjs');
    const url = /^https:\/\//.test(b.url || '') ? b.url : 'https://accounts.google.com/';
    return showWindow(url);
  }),
  'GET /api/audit': () => readAudit().slice(-80).reverse(),
};

function match(method, path) {
  for (const [key, fn] of Object.entries(routes)) {
    const [m, pattern] = key.split(' ');
    if (m !== method) continue;
    const re = new RegExp(`^${pattern.replace(':id', '([\\w-]+)')}$`);
    const hit = path.match(re);
    if (hit) return Object.assign((body) => fn(body, hit[1]), { work: WORK.has(key) });
  }
  return null;
}

async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 20e6) throw new Error('request too large'); chunks.push(c); }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const donePage = (title, text) => `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title><body style="font:16px system-ui;display:grid;place-items:center;height:90vh;color:#1f2430"><div style="text-align:center"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(text)}</p><p><a href="/">Back to ApplyPilot</a></p></div>`;

const redirect = (res, to, cookie) => { res.writeHead(302, { location: to, 'cache-control': 'no-store', ...(cookie && { 'set-cookie': cookie }) }); res.end(); };
const sendWithCookie = (res, body, cookie) => { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'set-cookie': cookie }); res.end(JSON.stringify(body)); };

// Sign-in, sign-up, sign-out and "Continue with Google". Returns true when it answered the request.
async function authRoute(req, res, url, user) {
  const p = url.pathname;
  if (req.method === 'GET' && p === '/api/auth/me') { send(res, 200, { user: user && accounts.getUser(user.id), anyUsers: accounts.anyUsers(), googleReady: gmail.googleReady(), hosted: oidc.ready() ? oidc.authConfig().provider : null }); return true; }
  // Hosted sign-in (Auth0): Google, email, and whatever else is switched on there, on the provider's own screen.
  if (req.method === 'GET' && p === '/auth/login') {
    try {
      const connection = /^[\w-]{1,40}$/.test(url.searchParams.get('with') || '') ? url.searchParams.get('with') : undefined;
      return redirect(res, oidc.loginUrl(AUTH_REDIRECT, { connection, signup: url.searchParams.get('signup') === '1' })), true;
    } catch (e) { send(res, 400, donePage('Sign-in is not set up', e.message), 'text/html; charset=utf-8'); return true; }
  }
  // One-time link from the AI tool (MCP "open_dashboard"): becomes a normal session, then goes to the page asked for.
  if (req.method === 'GET' && p === '/auth/handoff') {
    const s = accounts.redeemHandoff(url.searchParams.get('t') || '');
    const next = /^\/(#[\w-]*)?$/.test(url.searchParams.get('next') || '') ? url.searchParams.get('next') : '/';
    if (!s) { send(res, 400, donePage('This link has expired', 'Ask your AI tool to open the dashboard again.'), 'text/html; charset=utf-8'); return true; }
    return redirect(res, next, s.cookie), true;
  }
  if (req.method === 'GET' && p === '/auth/callback') {
    try {
      const { identity } = await oidc.finishLogin(Object.fromEntries(url.searchParams));
      const who = accounts.fromIdentity(identity);
      return redirect(res, '/', accounts.startSession(who.id).cookie), true;
    } catch (e) { send(res, 400, donePage('Sign-in did not finish', e.message), 'text/html; charset=utf-8'); return true; }
  }
  if (req.method === 'GET' && p === '/oauth/google/callback') {
    try {
      const x = await gmail.exchange(Object.fromEntries(url.searchParams));
      let who = user; let cookie;
      if (x.login) {
        if (!x.identity?.email) throw new Error('Google did not share a verified email address');
        who = accounts.fromGoogle(x.identity);
        cookie = accounts.startSession(who.id).cookie;
      }
      if (!who) throw new Error('sign in to ApplyPilot first, then connect Gmail');
      // Gmail read-only goes into that person's own folder; their first mail check starts right away.
      if (x.gmailGranted && x.token.refresh_token) await account.run(ctxOf(who.id), async () => { await gmail.saveToken(x.token); gmail.sync().catch(() => {}); });
      else if (!x.login) throw new Error('Gmail access was not ticked on the Google screen; connect again and allow "Read your email"');
      return redirect(res, x.gmailGranted ? '/#tracker' : '/', cookie), true;
    } catch (e) { send(res, 400, donePage('Google sign-in did not finish', e.message), 'text/html; charset=utf-8'); return true; }
  }
  if (req.method !== 'POST' || !p.startsWith('/api/auth/')) return false;
  const origin = req.headers.origin;
  if ((origin && !HOSTS.has(origin.replace(/^https?:\/\//, ''))) || !String(req.headers['content-type']).startsWith('application/json')) { send(res, 403, { error: 'forbidden origin' }); return true; }
  try {
    const b = await readBody(req);
    if (p === '/api/auth/register') { const u = accounts.register(b); return sendWithCookie(res, { user: u }, accounts.startSession(u.id).cookie), true; }
    if (p === '/api/auth/login') { const u = accounts.login(b); return sendWithCookie(res, { user: u }, accounts.startSession(u.id).cookie), true; }
    if (p === '/api/auth/logout') { const hosted = user && accounts.getUser(user.id)?.signIn !== 'password' && oidc.ready(); return sendWithCookie(res, { ok: true, ...(hosted && { next: oidc.logoutUrl(`http://127.0.0.1:${PORT}/`) }) }, user ? accounts.endSession(user.token).cookie : `${accounts.COOKIE}=; Path=/; Max-Age=0`), true; }
    if (p === '/api/auth/google') { send(res, 200, { url: gmail.authUrl(REDIRECT, { login: !user }) }); return true; }
    send(res, 404, { error: 'not found' }); return true;
  } catch (e) { send(res, 400, { error: e.message }); return true; }
}

createServer(async (req, res) => {
  // Only this machine, only this page: blocks DNS rebinding and cross-site requests to the local API.
  if (!HOSTS.has(req.headers.host)) return send(res, 403, { error: 'forbidden host' });
  const url = new URL(req.url, `http://${req.headers.host}`);
  const user = accounts.sessionUser(req.headers.cookie);
  if (await authRoute(req, res, url, user)) return;
  if (!user && url.pathname !== '/' && url.pathname !== '/index.html') {
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) return redirect(res, '/');
    return send(res, 401, { error: 'sign in first' });
  }
  if (user) return account.run(ctxOf(user.id), () => serve(req, res, url));
  return serve(req, res, url);
}).listen(PORT, '127.0.0.1', () => console.log(`ApplyPilot: http://127.0.0.1:${PORT}  (model connection: ${activeBackend()})`));

async function serve(req, res, url) {
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return send(res, 200, readFileSync(PAGE, 'utf8'), 'text/html; charset=utf-8');
  if (req.method === 'GET' && url.pathname === '/api/export.csv') { res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="applypilot-applications.csv"', 'cache-control': 'no-store' }); return res.end(simple.applicationsCsv()); }
  if (req.method === 'GET' && (url.pathname === '/advanced' || url.pathname === '/advanced.html')) return send(res, 200, readFileSync(ADVANCED, 'utf8'), 'text/html; charset=utf-8');
  if (req.method === 'GET' && url.pathname === '/resume.pdf') {
    const p = db.profiles.get('me'); const f = p?.resumePdf || (extname(p?.resumePath || '') === '.pdf' ? p.resumePath : null);
    if (!f || !existsSync(f)) return send(res, 404, { error: 'no resume PDF yet' });
    res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${basename(f).replace(/"/g, '')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    return res.end(readFileSync(f));
  }
  const handler = match(req.method, url.pathname);
  if (!handler) return send(res, 404, { error: 'not found' });
  if (req.method === 'POST') {
    const origin = req.headers.origin;
    if ((origin && !HOSTS.has(origin.replace(/^https?:\/\//, ''))) || !String(req.headers['content-type']).startsWith('application/json')) return send(res, 403, { error: 'forbidden origin' });
  }
  try {
    if (handler.work) claimMachine();
    send(res, 200, await handler(req.method === 'POST' ? await readBody(req) : {}));
  } catch (e) { send(res, 400, { error: e.message }); }
}

// Scheduler: autopilot rounds when due, and a Gmail check every two hours when connected.
// Every account in turn: its autonomous round when due (one account at a time on the shared browser), and its
// Gmail check every two hours. Before any account exists, the existing data folder is used as it was.
const gmailTry = new Map();
let mailBusy = false;
function schedule() {
  const users = accounts.listUsers();
  const each = users.length ? users.map((u) => ctxOf(u.id)) : [{ userId: null, home: config().home }];
  for (const ctx of each) {
    account.run(ctx, () => {
      if (!machineBusy()) { autopilot.tick(); if (autopilot.isRunning()) workOwner = ctx.userId; }
      const g = webmail.mailStatus();
      const last = Math.max(gmailTry.get(ctx.userId) || 0, Date.parse(g.lastSyncAt || 0) || 0);
      if (!g.via || autopilot.isRunning() || Date.now() - last < 2 * 3600e3) return;
      // The browser way uses the shared browser: only when it is free, and never two checks at once.
      if (g.via === 'browser' && (machineBusy() || mailBusy)) return;
      gmailTry.set(ctx.userId, Date.now());
      mailBusy = g.via === 'browser';
      webmail.checkMail().catch(() => {}).finally(() => { mailBusy = false; });
    });
  }
}
setInterval(schedule, 60e3);
setTimeout(schedule, 5000);
