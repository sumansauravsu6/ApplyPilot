import { db } from '../store.mjs';
import { countryOf } from '../sponsors.mjs';

// Honest funnel + response-rate analytics, computed from data ApplyPilot already collects (applications and the
// jobs they point at) - nothing new to track, just surfaced. Every competitor worth copying (Teal, Huntr) leads
// with this; ApplyPilot didn't show it at all before, so "is this working" required reading the tracker by hand.

const RESPONSE_STATUSES = ['interviewing', 'offer', 'rejected'];

function tally(apps) {
  const n = apps.length;
  const applied = apps.filter((a) => a.appliedAt);
  const responded = applied.filter((a) => RESPONSE_STATUSES.includes(a.status) || a.history?.some((h) => RESPONSE_STATUSES.includes(h.to)));
  const interviewing = applied.filter((a) => a.status === 'interviewing' || a.status === 'offer' || a.history?.some((h) => h.to === 'interviewing'));
  const offers = applied.filter((a) => a.status === 'offer' || a.history?.some((h) => h.to === 'offer'));
  return {
    shortlisted: n, applied: applied.length, responded: responded.length, interviewing: interviewing.length, offers: offers.length,
    applyRate: n ? round(applied.length / n) : null,
    responseRate: applied.length ? round(responded.length / applied.length) : null,
    interviewRate: applied.length ? round(interviewing.length / applied.length) : null,
  };
}
const round = (x) => Math.round(x * 100) / 100;

/** Median days from applying to the first status change after it (any reply counts: received, interview,
 * rejection...). Only counts applications whose history actually shows a later change, so a pile of
 * still-waiting applications doesn't quietly drag this down or up. */
function medianDaysToFirstResponse(apps) {
  const days = [];
  for (const a of apps) {
    if (!a.appliedAt || !a.history?.length) continue;
    const appliedAt = Date.parse(a.appliedAt);
    const next = a.history.find((h) => Date.parse(h.at) > appliedAt && h.to !== 'applied');
    if (next) days.push((Date.parse(next.at) - appliedAt) / 864e5);
  }
  if (!days.length) return null;
  days.sort((x, y) => x - y);
  const mid = Math.floor(days.length / 2);
  return round(days.length % 2 ? days[mid] : (days[mid - 1] + days[mid]) / 2);
}

function groupBy(apps, keyFn, minN = 1) {
  const groups = new Map();
  for (const a of apps) {
    const k = keyFn(a) || 'unknown';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(a);
  }
  return [...groups.entries()].filter(([, list]) => list.length >= minN)
    .map(([key, list]) => ({ key, ...tally(list) }))
    .sort((x, y) => (y.responseRate ?? -1) - (x.responseRate ?? -1) || y.applied - x.applied);
}

const portalOf = (source) => String(source || '').split(':')[0] || 'unknown';

export function analytics() {
  const apps = db.applications.list((a) => a.status !== 'skipped');
  const withJob = apps.map((a) => ({ ...a, job: db.jobs.get(a.jobId) || {} }));
  const applied = withJob.filter((a) => a.appliedAt);
  return {
    overall: tally(withJob),
    medianDaysToFirstResponse: medianDaysToFirstResponse(applied),
    // Small groups (one or two applications) are noise, not a signal - only shown once there's enough to read.
    byPortal: groupBy(applied, (a) => portalOf(a.job.source || a.source), 2),
    byCountry: groupBy(applied, (a) => countryOf(a.job.location || a.location) || 'unknown', 2),
  };
}
