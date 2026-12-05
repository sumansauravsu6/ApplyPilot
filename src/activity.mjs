// What ApplyPilot is doing right now, for the dashboard, and the person's controls over it.
// Long work (an application, an autopilot round) calls checkpoint() between steps: a pause holds it there, with the
// browser left exactly as it is, and a cancel ends the current application at that point (the filled-in tab stays).

const state = { now: null, phase: null, feed: [], paused: false, pausedAt: null, cancel: null, stopRound: false };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Cancelled extends Error {
  constructor(reason = 'stopped by you') { super(reason); this.name = 'Cancelled'; }
}

function push(text, kind = 'info') {
  state.feed.push({ at: new Date().toISOString(), text: String(text).slice(0, 300), kind, appId: state.now?.appId || null });
  if (state.feed.length > 120) state.feed.shift();
}

/** A phase of work that is not one application ("Searching your sources", "Judging fit 3/20"). */
export function phase(text) { state.phase = text ? { text, at: new Date().toISOString() } : null; if (text) push(text, 'phase'); }
export const note = (text) => { if (text) { push(text); if (!state.now) state.phase = { text, at: new Date().toISOString() }; } };

/** One application starts: shown as "Applying to <company>" with each step under it. */
export function begin({ appId, company, title, url, score, resuming = false }) {
  state.phase = null; // the application is what is shown now, not an earlier phase
  state.now = { appId, company, title, url, score, resuming, startedAt: new Date().toISOString(), steps: 0, step: resuming ? 'Opening the form you already filled' : 'Opening the posting', tool: null };
  if (state.cancel === appId) state.cancel = null;
  push(`${resuming ? 'Finishing' : 'Applying to'} ${company} · ${title}`, 'start');
}
export function step(text, tool) {
  if (!state.now) return;
  state.now.steps++; state.now.step = text; state.now.tool = tool || null; state.now.stepAt = new Date().toISOString();
  push(text, tool === 'ask_human' ? 'ask' : 'step');
}
export function end(outcome, notes = '') {
  if (!state.now) return;
  const n = state.now;
  push(`${n.company}: ${outcome}${notes ? ` (${String(notes).slice(0, 160)})` : ''}`, outcome === 'applied' ? 'ok' : outcome === 'stopped' ? 'stop' : 'end');
  state.now = null;
  if (state.cancel === n.appId) state.cancel = null;
}

/** Between steps: waits while paused; throws Cancelled when the person stopped this application. */
export async function checkpoint() {
  for (;;) {
    if (state.now && state.cancel === state.now.appId) throw new Cancelled();
    if (!state.paused) return;
    await sleep(400);
  }
}

export function setPaused(on) {
  if (Boolean(on) === state.paused) return snapshot();
  state.paused = Boolean(on); state.pausedAt = on ? new Date().toISOString() : null;
  push(on ? 'Paused by you. Everything waits where it is; nothing is submitted.' : 'Resumed.', 'control');
  return snapshot();
}
/** Stops the application in progress (the next ones go on). */
export function cancelCurrent() {
  if (!state.now) return snapshot();
  state.cancel = state.now.appId;
  push(`Stopping ${state.now.company} at the next step…`, 'control');
  return snapshot();
}
/** Stops the application in progress and the rest of the round. */
export function stopRound() { state.stopRound = true; cancelCurrent(); push('Stopping this round after the current step.', 'control'); return snapshot(); }
export const roundStopRequested = () => state.stopRound;
export const clearStopRound = () => { state.stopRound = false; };
export const busy = () => Boolean(state.now);
export const current = () => state.now;
export const isPaused = () => state.paused;

export const snapshot = () => ({ now: state.now, phase: state.now ? null : state.phase, paused: state.paused, pausedAt: state.pausedAt, stopping: Boolean(state.cancel) || state.stopRound, feed: state.feed.slice(-30) });
