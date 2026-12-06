import { hash } from './store.mjs';
import { workTab } from './browser.mjs';
import { countryOf } from './sponsors.mjs';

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
  const page = await workTab('search', listUrl);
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

// Functions far from what the person looks for. Skipped by title (before any description is read) unless the
// person's own roles or keywords name them.
const OFF_TRACK = ['sales', 'presales', 'pre sales', 'business development', 'account executive', 'account manager', 'key account', 'delivery manager', 'delivery lead', 'delivery head', 'service delivery', 'engagement manager', 'relationship manager', 'marketing', 'recruiter', 'talent acquisition', 'customer success', 'customer support', 'telecaller', 'tele sales', 'inside sales', 'bpo', 'collections', 'insurance advisor', 'counsellor', 'counselor'];
const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9+#]+/g, ' ').trim().split(' ').filter(Boolean);
// A keyword matches when all its words are in the title, as whole words ("ai engineer" fits "AI/ML Engineer";
// "rag" does not fit "Storage"); a word of 3+ letters also takes a plural ("llm" fits "LLMs").
const hasWords = (titleWords, kw) => words(kw).every((k) => titleWords.some((t) => t === k || (k.length >= 3 && (t === `${k}s` || t === `${k}es`))));
/** Does this title fit what the person is looking for? Checked before anything is opened or judged. */
export function titleFits(title, prefs = {}) {
  const t = words(title);
  if (!t.length) return false;
  const want = prefs.titleKeywords?.length ? prefs.titleKeywords : prefs.roles || [];
  if (want.length && !want.some((w) => hasWords(t, w))) return false;
  const own = words([...(prefs.roles || []), ...(prefs.titleKeywords || [])].join(' '));
  const avoid = [...(prefs.avoidTitleKeywords || []), ...(prefs.fitRules?.excludeRoleTypes || []), ...OFF_TRACK.filter((o) => !words(o).every((w) => own.includes(w)))];
  return !avoid.some((a) => hasWords(t, a));
}

// Cheap deterministic filter before any LLM call: title, location/remote, exclusions, staleness.
// Old and new city names are the same place ("Bangalore" on one site, "Bengaluru" in the person's preferences).
const CITY = [[/\bbangalore\b/g, 'bengaluru'], [/\bgurgaon\b/g, 'gurugram'], [/\bbombay\b/g, 'mumbai'], [/\bmadras\b/g, 'chennai'], [/\bcalcutta\b/g, 'kolkata'], [/\bpoona\b/g, 'pune'], [/\bnew delhi\b/g, 'delhi'], [/\btrivandrum\b/g, 'thiruvananthapuram'], [/\bcochin\b/g, 'kochi'], [/\bmysore\b/g, 'mysuru'], [/\bmunich\b/g, 'münchen'], [/\bcologne\b/g, 'köln'], [/\bthe hague\b/g, 'den haag']];
export const place = (s) => CITY.reduce((t, [re, to]) => t.replace(re, to), String(s || '').toLowerCase());

export function prefilter(jobs, prefs, { maxAgeDays = 45 } = {}) {
  const lc = place;
  // "Acme" excludes "Acme Technologies Pvt Ltd" too: compared without legal suffixes and punctuation.
  const co = (c) => ` ${String(c || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\b(private|pvt|limited|ltd|llp|llc|inc|corp|corporation|gmbh|ag|bv|plc|technologies|technology|solutions|group)\b/g, ' ').replace(/\s+/g, ' ').trim()} `;
  const excluded = (prefs.excludeCompanies || []).map(co).filter((c) => c.trim());
  const maxAge = Number(prefs.maxPostingAgeDays) || 0;
  const locs = (prefs.locations || []).map(lc);
  const targets = (prefs.countries || []).map((c) => countryOf(c)).filter(Boolean);
  const home = countryOf(prefs.fitRules?.homeCountry || '') || targets[0] || null;
  const cities = (prefs.cities || []).map(lc);
  return jobs.filter((j) => {
    if (!titleFits(j.title, prefs)) return false;
    if (excluded.some((c) => co(j.company).includes(c))) return false;
    // Old postings are often filled already or never real (ghost jobs): the person can drop them outright.
    if (maxAge && j.postedAt && (Date.now() - Date.parse(j.postedAt)) / 864e5 > maxAge) return false;
    if (prefs.requireSalary && !j.salary && !/\$|€|£|₹|salary|compensation|ctc|lpa|per annum/i.test(j.description || '')) return false;
    const loc = lc(j.location);
    const isRemote = j.remote || /remote|anywhere|worldwide/.test(loc);
    // "Remote - US" is not remote for someone in Bengaluru: a region qualifier must match the candidate's regions.
    const regionOk = !REGIONS.test(loc) || /anywhere|worldwide|global/.test(loc) || [...locs, ...(prefs.remoteRegions || []).map(lc)].some((l) => loc.includes(l));
    // A job in one of the chosen countries counts by country ("London" is in the UK); in the home country,
    // preferred cities still narrow it down. "Remote" based in a country the person didn't choose (Berlin,
    // Warszawa) usually means living there, so it doesn't count as remote for them.
    const cc = countryOf(j.location, home);
    const elsewhere = cc && targets.length && !targets.includes(cc) && !/anywhere|worldwide|global/.test(loc);
    const remoteOk = prefs.remote !== 'onsite_only' && isRemote && regionOk && !elsewhere;
    // "Multiple locations" / "Pan India" in the home country may well include the person's city.
    const anyCity = /multiple locations|pan india|across india|various locations/.test(loc);
    const byCountry = cc && targets.includes(cc) && (cc !== home || !cities.length || anyCity || cities.some((c) => loc.includes(c)));
    if (locs.length && !remoteOk && !byCountry && !locs.some((l) => lc(j.location).includes(l))) return false;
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
