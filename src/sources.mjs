import { hash } from './store.mjs';
import { openTab } from './browser.mjs';

// Job sources. Public ATS job-board APIs come first: they are official, structured, and lead to the company's
// own apply page (which converts ~3x better than aggregators). Any other page is read through AutoForms.

const strip = (html = '') => html
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/<\/(p|li|h\d|div|br)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/\n{3,}/g, '\n\n').trim();

const job = (j) => ({ id: `job_${hash(j.url)}`, native: false, salary: null, postedAt: null, remote: null, ...j });

async function getJson(url) {
  const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'ApplyPilot/0.1 (job search assistant)' } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

export const ATS = {
  async greenhouse(board, company = board) {
    const { jobs = [] } = await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs?content=true`);
    return jobs.map((j) => job({
      source: `greenhouse:${board}`, company, title: j.title, location: j.location?.name || '', url: j.absolute_url, applyUrl: j.absolute_url,
      description: strip(j.content), postedAt: j.updated_at || j.first_published, remote: /remote/i.test(j.location?.name || '') || null,
    }));
  },
  async lever(handle, company = handle) {
    const jobs = await getJson(`https://api.lever.co/v0/postings/${encodeURIComponent(handle)}?mode=json`);
    return jobs.map((j) => job({
      source: `lever:${handle}`, company, title: j.text, location: j.categories?.location || '', url: j.hostedUrl, applyUrl: j.applyUrl || j.hostedUrl,
      description: [j.descriptionPlain, ...(j.lists || []).map((l) => `${l.text}\n${strip(l.content)}`), j.additionalPlain].filter(Boolean).join('\n\n'),
      postedAt: j.createdAt ? new Date(j.createdAt).toISOString() : null, remote: j.workplaceType ? j.workplaceType === 'remote' : null,
      salary: j.salaryRange ? `${j.salaryRange.min}-${j.salaryRange.max} ${j.salaryRange.currency} ${j.salaryRange.interval || ''}`.trim() : null,
    }));
  },
  async ashby(org, company = org) {
    const { jobs = [] } = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(org)}?includeCompensation=true`);
    return jobs.filter((j) => j.isListed !== false).map((j) => job({
      source: `ashby:${org}`, company, title: j.title, location: j.location || '', url: j.jobUrl, applyUrl: j.applyUrl || j.jobUrl,
      description: j.descriptionPlain || strip(j.descriptionHtml), postedAt: j.publishedAt, remote: j.isRemote ?? null,
      salary: j.compensation?.compensationTierSummary || null,
    }));
  },
};

/** Any job list page (career site, board search URL): AutoForms returns the list as items, then each posting is read. */
export async function fromPage(listUrl, { company = null, max = 15 } = {}) {
  const page = await openTab(listUrl);
  try {
    const res = await page.items(max, true);
    const list = (res.lists || [res]).find((l) => l.items?.length) || { items: [] };
    const out = [];
    for (const it of list.items.slice(0, max)) {
      if (!it.url) continue;
      await page.goto(it.url);
      const { text = '' } = await page.read(12000);
      out.push(job({ source: `page:${new URL(listUrl).host}`, company: company || it.details?.[0] || new URL(it.url).host, title: it.title, location: it.details?.join(' · ') || '', url: it.url, applyUrl: it.url, description: text }));
    }
    return out;
  } finally { await page.close(); }
}

/** Collect from every configured source. Failures are reported, not fatal. */
export async function collect(sources) {
  const jobs = []; const errors = [];
  for (const src of sources) {
    try {
      if (src.type === 'page') jobs.push(...(await fromPage(src.url, src)));
      else if (ATS[src.type]) jobs.push(...(await ATS[src.type](src.board, src.company)));
      else errors.push(`${src.type}: unknown source type`);
    } catch (e) { errors.push(`${src.type}:${src.board || src.url}: ${e.message}`); }
  }
  return { jobs, errors };
}

const REGIONS = /\b(us|usa|united states|canada|uk|united kingdom|emea|europe|eu|apac|asia|india|latam|germany|france|australia|singapore|japan|mexico|brazil|ireland|netherlands|spain|poland|uae)\b/i;

// Cheap deterministic filter before any LLM call: title, location/remote, exclusions, staleness.
export function prefilter(jobs, prefs, { maxAgeDays = 45 } = {}) {
  const lc = (s) => (s || '').toLowerCase();
  const want = (prefs.titleKeywords || prefs.roles || []).map(lc);
  const avoid = (prefs.avoidTitleKeywords || []).map(lc);
  const excluded = (prefs.excludeCompanies || []).map(lc);
  const locs = (prefs.locations || []).map(lc);
  return jobs.filter((j) => {
    const t = lc(j.title);
    if (want.length && !want.some((w) => t.includes(w))) return false;
    if (avoid.some((w) => t.includes(w))) return false;
    if (excluded.includes(lc(j.company))) return false;
    const loc = lc(j.location);
    const isRemote = j.remote || /remote|anywhere|worldwide/.test(loc);
    // "Remote - US" is not remote for someone in Bengaluru: a region qualifier must match the candidate's regions.
    const regionOk = !REGIONS.test(loc) || /anywhere|worldwide|global/.test(loc) || [...locs, ...(prefs.remoteRegions || []).map(lc)].some((l) => loc.includes(l));
    const remoteOk = prefs.remote !== 'onsite_only' && isRemote && regionOk;
    if (locs.length && !remoteOk && !locs.some((l) => lc(j.location).includes(l))) return false;
    if (prefs.remote === 'remote_only' && !remoteOk) return false;
    return true;
  }).map((j) => {
    const f = flags(j, maxAgeDays);
    if (locs.length && !locs.some((l) => lc(j.location).includes(l))) f.push('remote role: confirm it hires in your country');
    return { ...j, flags: f };
  });
}

export function flags(j, maxAgeDays = 45) {
  const f = [];
  if (!j.salary && !/\$|€|£|₹|salary|compensation|ctc|lpa/i.test(j.description || '')) f.push('no salary posted');
  if (j.postedAt && (Date.now() - Date.parse(j.postedAt)) / 864e5 > maxAgeDays) f.push(`posted ${Math.round((Date.now() - Date.parse(j.postedAt)) / 864e5)} days ago: may be stale or a ghost job`);
  if ((j.description || '').length < 400) f.push('thin description');
  return f;
}
