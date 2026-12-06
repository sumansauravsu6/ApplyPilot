import { audit, db } from '../store.mjs';
import { discover } from './jobs.mjs';
import { apply, tailor } from './apply.mjs';
import * as activity from '../activity.mjs';

// Autopilot: search → judge fit → tailor → apply, on a schedule. No caps by default (0 = no limit), like the person's
// own AutoForms workflow; they can set some in Settings. It never blocks on
// the person: questions it can't answer truthfully, logins and CAPTCHAs park that application under "Needs you"
// and it moves on. Submissions inside an autopilot run are pre-approved by the person's choice to turn it on.

export const DEFAULTS = {
  enabled: false,
  include: ['apply', 'stretch'], // strong and stretch matches (full autopilot)
  // Not 0 (no limit) by default: every reviewed auto-apply tool that ships unlimited-volume tiers (LazyApply's
  // 1,500/year) draws both the worst user reviews and the platform bans - quality over volume is the whole design
  // here (see docs/MARKET_RESEARCH.md). Raise or zero these out in Settings if you want to.
  dailyCap: 15,
  perCompany30d: 3,
  everyHours: 6,
  evaluatePerRun: 0, // 0 = judge every posting that passes the filters
  stepsPerApplication: 0, // 0 = no limit on the browser steps one application may take
  minScore: 0, // autonomous: apply only at or above this fit score (0 = any strong or stretch match)
  activeFrom: null, activeTo: null, // autonomous: only start rounds between these hours (local time), like a person's day
  browserPortals: true,
};
export const settings = () => ({ ...DEFAULTS, ...(db.settings.get('autopilot') || {}) });
export function saveSettings(s) {
  const merged = { ...settings(), ...s };
  if (s.enabled && !settings().enabled) merged.nextRunAt = new Date().toISOString(); // first run right away
  return db.settings.put({ id: 'autopilot', ...merged });
}

const state = { running: false, currentAppId: null, log: [], lastSummary: null };
export const status = () => ({ ...settings(), running: state.running, log: state.log.slice(-40), lastSummary: state.lastSummary });
export const isRunning = () => state.running;
export const currentApp = () => state.currentAppId;

function say(text) {
  state.log.push({ at: new Date().toISOString(), text });
  if (state.log.length > 200) state.log.shift();
  activity.note(text);
}

const today = () => new Date().toISOString().slice(0, 10);
const appliedToday = () => db.applications.list((a) => a.appliedAt?.startsWith(today())).length;

/** One full pass. Safe to call any time; a second call while running is ignored. */
export async function runOnce({ afterSearch, manual = false } = {}) {
  if (state.running) return { status: 'already_running' };
  state.running = true;
  activity.clearStopRound();
  const s = settings();
  const summary = { startedAt: new Date().toISOString(), found: 0, evaluated: 0, applied: 0, skipped: 0, needsYou: 0, errors: [] };
  try {
    say('Searching your sources…');
    const d = await discover({ auto: true, limit: s.evaluatePerRun, browser: s.browserPortals, onProgress: (t) => { say(t); if (activity.roundStopRequested()) throw new activity.Cancelled('round stopped by you'); } });
    Object.assign(summary, { found: d.found, evaluated: d.evaluated });
    summary.errors.push(...d.errors.slice(0, 20));
    say(`Found ${d.found} postings; ${d.afterFilter} fit your filters; judged ${d.evaluated}.`);
    if (afterSearch) await afterSearch();

    // Best fit first. An application tried earlier in this round comes back only if the person answered its
    // questions since ("Action needed"), so answers given while autopilot works are used in the same round.
    const tried = new Map();
    const next = () => db.applications.list((a) => a.status === 'shortlisted' && s.include.includes(a.verdict) && !a.appliedAt && (a.score || 0) >= (Number(s.minScore) || 0)
      && (!tried.has(a.id) || Date.parse(a.requeuedAt || 0) > tried.get(a.id)))
      .sort((a, b) => (b.score || 0) - (a.score || 0))[0];
    const limits = { maxApplicationsPerDay: s.dailyCap, maxApplicationsPerCompanyPer30Days: s.perCompany30d };
    for (let app = next(); app; app = next()) {
      // Pause holds here between applications; "Stop round" ends the round.
      await activity.checkpoint().catch(() => {});
      if (activity.roundStopRequested()) { say('Round stopped by you.'); break; }
      tried.set(app.id, Date.now());
      if (!settings().enabled && !manual) { say('Autopilot was paused.'); break; }
      if (s.dailyCap > 0 && appliedToday() >= s.dailyCap) { say(`Daily cap reached (${s.dailyCap}). The rest wait for tomorrow.`); break; }
      state.currentAppId = app.id;
      try {
        if (!app.tailoring) { say(`Tailoring for ${app.company} · ${app.title}`); await tailor(app.id); }
        say(`Applying to ${app.company} · ${app.title} (fit ${app.score})`);
        const r = await apply(app.id, { force: true, limits });
        if (r.status === 'applied') { summary.applied++; say(`Applied: ${app.company} · ${app.title}`); }
        else if (r.status === 'blocked') { summary.skipped++; say(`Skipped ${app.company}: ${r.reason}`); }
        else { summary.needsYou++; say(`Needs you: ${app.company} · ${app.title}${r.lastOutcome?.notes ? ` (${r.lastOutcome.notes})` : ''}`); }
      } catch (e) {
        summary.errors.push(`${app.company}: ${e.message}`);
        db.applications.put({ id: app.id, status: 'needs_attention', lastOutcome: { status: 'failed', notes: e.message } });
        say(`Could not apply to ${app.company}: ${e.message}`);
      } finally { state.currentAppId = null; }
    }
  } catch (e) {
    summary.errors.push(e.message);
    say(`Run stopped: ${e.message}`);
  } finally {
    state.running = false;
    activity.clearStopRound();
    activity.phase(null);
    summary.endedAt = new Date().toISOString();
    state.lastSummary = summary;
    const next = new Date(Date.now() + settings().everyHours * 3600e3).toISOString();
    db.settings.put({ id: 'autopilot', lastRunAt: summary.endedAt, nextRunAt: next, lastSummary: summary });
    audit('autopilot_run', summary);
    say(`Round done: ${summary.applied} applied, ${summary.skipped} skipped, ${summary.needsYou} need you.`);
    // An Apply all queue that was waiting behind this round (runQueue() bailed out while we were running) never
    // restarts on its own otherwise, and would sit there looking "paused" even though the person never paused it.
    const q = queue(); if (q && q.status === 'running') runQueue().catch(() => {});
  }
  return summary;
}

/** Call every minute; starts a run when one is due. */
/** Inside the person's chosen hours (or always, when none are set). Handles ranges over midnight (22 to 6). */
export function inActiveHours(s = settings(), now = new Date()) {
  const from = s.activeFrom; const to = s.activeTo;
  if (from == null || to == null || from === '' || to === '' || Number(from) === Number(to)) return true;
  const h = now.getHours();
  return Number(from) < Number(to) ? h >= Number(from) && h < Number(to) : h >= Number(from) || h < Number(to);
}
export function tick() {
  const s = settings();
  if (s.enabled && !state.running && inActiveHours(s) && (!s.nextRunAt || Date.parse(s.nextRunAt) <= Date.now())) runOnce().catch(() => {});
}

// ---------- Search now ----------
// The person's "Search now": one search at a time, its progress shown as it goes, and every job shown the moment it
// is judged (each is tagged with the search's id). Only jobs never seen before are judged.
const search = { running: false, id: null, startedAt: null, progress: null, lines: [], stop: false, judge: true, countries: 1, finished: null };
const lastSearch = () => db.settings.get('last-search') || null;

// How long a search takes: learnt from this person's finished searches that found something (time per country, kept
// apart for "ApplyPilot judges" and "your AI judges", which skips the slow part). Until there is one, a first guess
// from a typical full search (about 15 minutes for a few countries, judging included).
const TIMES = 'search-times';
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
export function searchEstimate({ judge = true, countries = 1 } = {}) {
  const past = (db.settings.get(TIMES)?.runs || []).filter((r) => r.countries > 0);
  const same = past.filter((r) => r.judge === judge);
  const perCountry = median((same.length ? same : past).map((r) => r.seconds / r.countries));
  const basis = perCountry ? `your last ${(same.length ? same : past).length} search${(same.length ? same : past).length > 1 ? 'es' : ''}` : 'a typical first search';
  const raw = (perCountry || (judge ? 300 : 180)) * Math.max(1, countries);
  return { expectedSeconds: Math.round(Math.min(45 * 60, Math.max(120, raw))), basis };
}
function remember(record, { judge, countries }) {
  const seconds = (Date.parse(record.endedAt) - Date.parse(record.startedAt)) / 1000;
  if (record.status !== 'done' || !(record.found > 0) || !(seconds > 0)) return;
  const runs = [...(db.settings.get(TIMES)?.runs || []), { seconds: Math.round(seconds), countries, judge, at: record.endedAt }].slice(-10);
  db.settings.put({ id: TIMES, runs });
}
/** While a search runs: about how long it takes in all and how long is left (never "0" while it still runs). */
function eta() {
  if (!search.running) return null;
  const { expectedSeconds, basis } = searchEstimate({ judge: search.judge, countries: search.countries });
  const elapsed = (Date.now() - Date.parse(search.startedAt)) / 1000;
  const left = expectedSeconds - elapsed;
  return { expectedSeconds, elapsedSeconds: Math.round(elapsed), remainingSeconds: Math.round(left > 60 ? left : Math.max(60, expectedSeconds * 0.2)), overdue: left <= 60, basis };
}
/** Resolves when the running search ends (or at once if none runs), or after `maxMs`. True when it ended. */
export function waitForSearch(maxMs) {
  if (!search.running) return Promise.resolve(true);
  let timer;
  return Promise.race([search.finished.then(() => true), new Promise((r) => { timer = setTimeout(() => r(false), maxMs); })]).finally(() => clearTimeout(timer));
}
export function searchStatus() {
  const { stop, finished, ...s } = search;
  const last = lastSearch();
  // Cut off by a restart of ApplyPilot: the jobs judged until then stay listed.
  return { ...s, stopping: stop, eta: eta(), last: last && last.status === 'running' && !search.running ? { ...last, status: 'interrupted' } : last };
}
export function stopSearch() { if (search.running) { search.stop = true; activity.note('Stopping the search after this step.'); } return searchStatus(); }
export function searchNow({ judge = true } = {}) {
  if (search.running) return searchStatus();
  const id = `s_${Date.now().toString(36)}`;
  let ended;
  const countries = db.profiles.get('me')?.preferences?.countries?.length || 1;
  Object.assign(search, { running: true, id, startedAt: new Date().toISOString(), progress: 'Starting the search', lines: [], stop: false, judge, countries, finished: new Promise((r) => { ended = r; }) });
  const progress = (t) => {
    search.progress = t; search.lines.push({ at: new Date().toISOString(), text: t }); if (search.lines.length > 60) search.lines.shift();
    activity.note(t);
    if (search.stop) throw new activity.Cancelled('search stopped by you');
  };
  const s = settings();
  // Every field set, so nothing from the previous search (its error, its counts) carries over.
  const record = { searchId: id, startedAt: search.startedAt, status: 'running', error: null, found: null, afterFilter: null, evaluated: null, errors: [], endedAt: null };
  db.settings.put({ ...record, id: 'last-search' });
  (async () => {
    try {
      progress('Searching your sources for your roles and countries');
      const d = await discover({ auto: true, limit: s.evaluatePerRun, browser: s.browserPortals, searchId: id, onProgress: progress, judge });
      Object.assign(record, { status: 'done', found: d.found, afterFilter: d.afterFilter, evaluated: d.evaluated, errors: d.errors.slice(0, 40) });
      activity.note(`Search done: ${d.found} postings, ${d.afterFilter} new that fit your filters, ${d.evaluated} judged.`);
    } catch (e) {
      Object.assign(record, { status: e instanceof activity.Cancelled ? 'stopped' : 'failed', error: e.message });
      activity.note(e instanceof activity.Cancelled ? 'Search stopped by you. The jobs judged so far are listed.' : `Search failed: ${e.message}`);
    } finally {
      record.endedAt = new Date().toISOString();
      db.settings.put({ ...record, id: 'last-search' });
      audit('search_now', record);
      remember(record, { judge, countries });
      search.running = false; search.stop = false; search.progress = null;
      ended();
      if (!activity.current()) activity.phase(null);
    }
  })();
  return searchStatus();
}

// ---------- Apply all ----------
// A queue the person starts from the search results. It is saved, so Pause/Stop (and even a restart of ApplyPilot)
// lose nothing: Resume goes on with the next job, and an application stopped half-way goes on in its filled-in tab.
const QUEUE = 'apply-all';
const queue = () => db.settings.get(QUEUE) || null;
const saveQueue = (q) => db.settings.put({ ...q, id: QUEUE });
// Done, unless the person answered its questions since (then it comes back, and goes on where it stopped).
const isDone = (q, id) => {
  const d = q.done?.[id]; if (!d) return false;
  const a = db.applications.get(id);
  return !(a && a.status === 'shortlisted' && !a.appliedAt && Date.parse(a.requeuedAt || 0) > Date.parse(d.at));
};
export function queueStatus() {
  const q = queue(); if (!q) return null;
  const left = q.ids.filter((id) => !isDone(q, id));
  const live = state.running && state.mode === 'queue';
  // Blocked behind an autopilot round: it will resume by itself once that round ends (see runOnce()'s finally),
  // so it's "waiting", not "paused" - the person didn't pause anything. Only when nothing else is running either
  // (e.g. ApplyPilot was closed and reopened) does it need a person to hit Resume, so that's shown as paused.
  const status = live ? (activity.isPaused() ? 'paused' : 'running')
    : q.status === 'running' ? (state.running ? 'waiting' : 'paused') : q.status;
  const tally = Object.values(q.done || {}).reduce((t, d) => ({ ...t, [d.outcome]: (t[d.outcome] || 0) + 1 }), {});
  return {
    status, live, total: q.ids.length, left: left.length, ids: q.ids, done: q.done || {}, tally, startedAt: q.startedAt, endedAt: q.endedAt || null,
    next: left.slice(0, 3).map((id) => { const a = db.applications.get(id); return { id, company: a?.company, title: a?.title }; }),
  };
}
/** Adds jobs to the queue (a new queue if the last one finished) and starts it. */
export function applyAll(ids) {
  const want = [...new Set(ids)].filter((id) => { const a = db.applications.get(id); return a && !a.appliedAt; });
  if (!want.length) throw new Error('nothing left to apply to in that list');
  let q = queue();
  if (!q || q.status === 'finished') q = { ids: [], done: {}, startedAt: new Date().toISOString() };
  q.ids = [...q.ids, ...want.filter((id) => !q.ids.includes(id))];
  for (const id of want) if (q.done[id] && q.done[id].outcome !== 'applied') delete q.done[id]; // picked again: try again
  q.status = 'running'; q.endedAt = null;
  saveQueue(q);
  activity.setPaused(false);
  runQueue();
  return queueStatus();
}
export function pauseQueue() { activity.setPaused(true); const q = queue(); if (q) saveQueue({ ...q, status: 'paused' }); return queueStatus(); }
export function resumeQueue() {
  const q = queue(); if (!q) throw new Error('no Apply all list to resume');
  saveQueue({ ...q, status: 'running', endedAt: null });
  activity.setPaused(false);
  if (!(state.running && state.mode === 'queue')) runQueue();
  return queueStatus();
}
export function stopQueue() {
  const q = queue(); if (q) saveQueue({ ...q, status: 'stopped' });
  if (state.running && state.mode === 'queue') { activity.setPaused(false); activity.stopRound(); }
  return queueStatus();
}

async function runQueue() {
  if (state.running) { say('Apply all starts when the current round ends.'); return; }
  state.running = true; state.mode = 'queue';
  activity.clearStopRound();
  const s = settings();
  const limits = { maxApplicationsPerDay: s.dailyCap, maxApplicationsPerCompanyPer30Days: s.perCompany30d };
  const mark = (id, outcome, note = '') => { const q = queue(); saveQueue({ ...q, done: { ...q.done, [id]: { outcome, note: String(note || '').slice(0, 200), at: new Date().toISOString() } } }); };
  try {
    for (;;) {
      await activity.checkpoint().catch(() => {});
      const q = queue();
      if (activity.roundStopRequested() || !q || q.status === 'stopped') { say('Apply all stopped. Resume goes on from the next job.'); break; }
      const id = q.ids.find((x) => !isDone(q, x));
      if (!id) { saveQueue({ ...q, status: 'finished', endedAt: new Date().toISOString() }); say('Apply all finished.'); break; }
      const app = db.applications.get(id);
      if (!app) { mark(id, 'gone'); continue; }
      if (app.appliedAt) { mark(id, 'applied', 'applied before'); continue; }
      if (s.dailyCap > 0 && appliedToday() >= s.dailyCap) { saveQueue({ ...q, status: 'paused' }); say(`Daily cap reached (${s.dailyCap}). Resume tomorrow.`); break; }
      state.currentAppId = id;
      try {
        say(`Apply all (${q.ids.filter((x) => isDone(q, x)).length + 1} of ${q.ids.length}): ${app.company} · ${app.title}`);
        if (!app.tailoring) await tailor(id);
        const r = await apply(id, { force: true, limits });
        const out = r.lastOutcome?.status;
        // Stopped with "Stop" (the whole list): not done, so Resume finishes it in its filled-in tab.
        if (out === 'stopped' && activity.roundStopRequested()) continue;
        if (r.status === 'applied') mark(id, 'applied');
        else if (r.status === 'blocked') mark(id, 'skipped', r.reason);
        else mark(id, out === 'stopped' ? 'stopped' : 'needs you', r.lastOutcome?.notes);
      } catch (e) {
        db.applications.put({ id, status: 'needs_attention', lastOutcome: { status: 'failed', notes: e.message } });
        mark(id, 'failed', e.message);
        say(`Could not apply to ${app.company}: ${e.message}`);
      } finally { state.currentAppId = null; }
    }
  } finally {
    state.running = false; state.mode = null;
    activity.clearStopRound();
    if (!activity.current()) activity.phase(null);
  }
}
