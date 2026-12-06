import { hash, db, transition } from '../store.mjs';
import { flags } from '../sources.mjs';
import { appliedBefore, jobKey } from './ledger.mjs';

// "Apply to this link": the person pastes a job posting URL they found themselves (LinkedIn, a company site, a
// referral). ApplyPilot reads the posting, records it in the never-apply-twice ledger, and hands it to the apply
// queue (dashboard) or to the person's AI (MCP). Company, title and location come from the posting's own job data
// (schema.org JobPosting, which most career sites publish for Google Jobs), then from the ATS link, then the page.

// Applicant-tracking hosts whose URL names the company: boards.greenhouse.io/<co>, jobs.lever.co/<co>, …
const ATS = [
  [/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_app\?for=)?([^/?#&]+)/i],
  [/jobs(?:\.eu)?\.lever\.co\/([^/?#]+)/i], [/jobs\.ashbyhq\.com\/([^/?#]+)/i], [/apply\.workable\.com\/([^/?#]+)/i],
  [/([^./]+)\.wd\d+\.myworkdayjobs\.com/i], [/([^./]+)\.bamboohr\.com/i], [/jobs\.smartrecruiters\.com\/([^/?#]+)/i],
  [/([^./]+)\.recruitee\.com/i], [/([^./]+)\.teamtailor\.com/i], [/([^./]+)\.breezy\.hr/i], [/careers\.([^./]+)\.com/i],
];
const pretty = (slug) => decodeURIComponent(slug).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim();
export function companyFromUrl(url) {
  for (const [re] of ATS) { const m = String(url).match(re); if (m) return pretty(m[1]); }
  try { const host = new URL(url).hostname.replace(/^(www|jobs|careers|apply)\./, ''); return pretty(host.split('.')[0]); } catch { return ''; }
}

export function validUrl(url) {
  let u; try { u = new URL(String(url || '').trim()); } catch { throw new Error('paste a full job link, starting with https://'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('paste a full job link, starting with https://');
  if (/^(localhost|127\.|10\.|192\.168\.|0\.)/.test(u.hostname)) throw new Error('that is not a public job link');
  return u.href;
}

const TEXT = (html) => String(html || '').replace(/<(br|\/p|\/li|\/h\d)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();

/** Turns a schema.org JobPosting (as found in the page) into job fields. Exported for tests. */
export function fromJobPosting(jp = {}) {
  const org = [jp.hiringOrganization].flat()[0];
  const places = [jp.jobLocation].flat().filter(Boolean).map((l) => { const a = l.address || l; return [a.addressLocality, a.addressRegion, a.addressCountry?.name || a.addressCountry].filter((x) => typeof x === 'string' && x).join(', '); }).filter(Boolean);
  const remote = /TELECOMMUTE/i.test(jp.jobLocationType || '');
  const pay = jp.baseSalary?.value; const cur = jp.baseSalary?.currency || '';
  const salary = pay ? (pay.minValue || pay.maxValue ? `${pay.minValue ?? ''}-${pay.maxValue ?? ''} ${cur} ${pay.unitText || ''}`.trim() : pay.value ? `${pay.value} ${cur}`.trim() : null) : null;
  return {
    title: TEXT(jp.title || ''), company: TEXT(typeof org === 'string' ? org : org?.name || ''), location: places.join(' / ') || (remote ? 'Remote' : ''),
    remote: remote || null, description: TEXT(jp.description || ''), postedAt: jp.datePosted || null, salary,
  };
}

/** Reads a posting from its link in the ApplyPilot Chrome. */
export async function readPosting(url, { page: given } = {}) {
  url = validUrl(url);
  const { workTab } = await import('../browser.mjs');
  const page = given || await workTab('search', url);
  try {
    await new Promise((r) => setTimeout(r, 1500)); // career sites often render the posting after load
    const found = await page.e.evaluate(page.s, `(() => {
      const out = [];
      const walk = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(walk); const t = [].concat(x['@type'] || []); if (t.includes('JobPosting')) out.push(x); if (x['@graph']) walk(x['@graph']); };
      for (const s of document.querySelectorAll('script[type="application/ld+json"]')) { try { walk(JSON.parse(s.textContent)); } catch {} }
      return { postings: out.slice(0, 3), h1: document.querySelector('h1')?.innerText || '', title: document.title, url: location.href };
    })()`, { isolated: false }).catch(() => ({ postings: [] }));
    const jp = fromJobPosting(found.postings?.[0]);
    const r = jp.description.length > 200 ? null : await page.read(20000).catch(() => ({}));
    const finalUrl = found.url || url;
    const title = jp.title || String(found.h1 || '').trim() || String(found.title || r?.title || '').split(/\s[|–-]\s/)[0].trim() || 'Unknown role';
    const company = jp.company || companyFromUrl(finalUrl) || 'Unknown company';
    const job = {
      id: `job_${hash(url)}`, source: 'pasted link', company, title, location: jp.location || '', remote: jp.remote, url, applyUrl: finalUrl,
      description: jp.description.length > 200 ? jp.description : String(r?.text || jp.description || JSON.stringify(r || {})).slice(0, 30000), postedAt: jp.postedAt, salary: jp.salary,
    };
    return { ...job, flags: flags(job) };
  } finally { if (!given) await page.close().catch(() => {}); }
}

/**
 * Records a pasted posting as an application. Returns { app, job, existing } or { blocked } when it was applied to
 * before (same link, or the same company + role in the same country from any site).
 */
export function recordPosting(job, { profileId = 'me', fit = null, score = null, verdict = null } = {}) {
  const twin = appliedBefore(job);
  if (twin) return { blocked: `already applied to ${twin.company} · ${twin.title} on ${String(twin.appliedAt).slice(0, 10)}`, appId: twin.id };
  const k = jobKey(job);
  const same = db.applications.list((a) => a.jobId === job.id || (k && jobKey({ ...a, location: a.location ?? db.jobs.get(a.jobId)?.location }) === k))[0];
  db.jobs.put(job);
  const id = same?.id || `app_${job.id.slice(4)}`;
  const base = same || { id, jobId: job.id, profileId, company: job.company, title: job.title, location: job.location, source: job.source, flags: job.flags || [], foundAt: new Date().toISOString(), history: [] };
  const app = transition('applications', {
    ...base, pasted: true,
    ...(fit && { fit, score, verdict }),
    ...(!fit && !base.fit && { fit: { verdict: 'apply', why: 'You added this job from a link.', gapsToAddress: [], angle: '', requirements: [], dealbreakersHit: [] }, score: null, verdict: 'apply' }),
  }, 'shortlisted', 'added from a pasted link');
  return { app, job, existing: Boolean(same) };
}
