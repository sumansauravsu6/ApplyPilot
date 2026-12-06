import { db } from '../store.mjs';
import { countryOf } from '../sponsors.mjs';

// The record of every job ApplyPilot has seen and every one it applied to, so a search never brings the same job
// back and nothing is applied to twice. A job is the same job when the company and the role match AND it's the
// same country, whichever portal or link it came from (LinkedIn, the company's own board, an aggregator). Country
// is part of the key on purpose: the same title at the same company in a different country is a different opening
// (this is a multi-country search tool), so without it applying to one would silently hide the others forever.

const COMPANY_NOISE = /\b(private|pvt|limited|ltd|llp|llc|inc|incorporated|corp|corporation|co|company|gmbh|ag|se|kg|nv|bv|b v|plc|sa|srl|technologies|technology|solutions|labs|india|group|holdings)\b/g;
// Requisition codes ("SMSTR76", "R-12345", "JR1234"), gender tags ("(m/f/d)", "m/w/d") and punctuation are not the role.
const TITLE_NOISE = [/\((?:[mfwdx]\s*\/\s*){1,3}[mfwdx]\)/gi, /\b(?:[mfwdx]\/){1,3}[mfwdx]\b/gi, /\b[a-z]{0,6}-?\d{3,}[a-z\d-]*\b/gi, /\b[a-z]+\d+[a-z\d]*\b/gi];

export const companyKey = (c) => String(c || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(COMPANY_NOISE, ' ').replace(/\s+/g, ' ').trim();
export function titleKey(t) {
  let s = String(t || '').toLowerCase();
  for (const re of TITLE_NOISE) s = s.replace(re, ' ');
  return s.replace(/\bsr\b\.?/g, 'senior').replace(/\bjr\b\.?/g, 'junior').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}
/** One key per real job: company + role + country. Empty when company or role is unknown (then only the link
 * identifies it). Country comes from the posting's own location text; unresolved (e.g. a bare "Remote") falls
 * back to the raw, normalized location string rather than being dropped, so two different unresolved locations
 * still don't collide with each other. */
const locationKey = (j) => countryOf(j.location) || String(j.location || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const jobKey = (j) => { const c = companyKey(j.company); const t = titleKey(j.title); return c && t && c !== 'unknown' ? `${c}|${t}|${locationKey(j)}` : ''; };

// Older applications were saved without a location: the posting they point at has it.
const appKey = (a) => jobKey(a.location != null ? a : { ...a, location: db.jobs.get(a.jobId)?.location || '' });

/** Keys and ids of every job seen before (judged, queued, skipped or applied). */
export function seenBefore() {
  const ids = new Set(); const keys = new Set();
  for (const j of db.jobs.list()) { ids.add(j.id); const k = jobKey(j); if (k) keys.add(k); }
  for (const a of db.applications.list()) { if (a.jobId) ids.add(a.jobId); const k = appKey(a); if (k) keys.add(k); }
  return { has: (job) => ids.has(job.id) || (jobKey(job) && keys.has(jobKey(job))), ids, keys };
}

/** An application already sent for this same job (another link to it, or this one), if any. */
export function appliedBefore(job, exceptAppId) {
  const k = jobKey(job);
  return db.applications.list((a) => a.appliedAt && a.id !== exceptAppId && ((k && appKey(a) === k) || a.jobId === job.id))
    .sort((a, b) => String(a.appliedAt).localeCompare(String(b.appliedAt)))[0] || null;
}
