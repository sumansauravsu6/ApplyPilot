import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, hash } from './store.mjs';
import { homePath, sharedPath } from './config.mjs';
import { fromPage, titleFits } from './sources.mjs';

// Title filter for a source: the person's whole rule set (a function), or a plain keyword list.
const fitsOf = (wanted) => (typeof wanted === 'function' ? wanted : (t) => !wanted?.length || wanted.some((w) => String(t).toLowerCase().includes(String(w).toLowerCase())));
import { readPortal } from './portalsearch.mjs';
import { REGISTERS } from './sponsors.mjs';

/** A step that may hang (a site that never answers, a stuck model call) gives up after `ms` instead of stalling the search. */
export function within(ms, what, p) {
  let t;
  return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(`${what}: no answer after ${Math.round(ms / 1000)}s, skipped`)), ms); })]).finally(() => clearTimeout(t));
}
const REGISTER_LABELS = Object.fromEntries(Object.entries(REGISTERS).map(([cc, d]) => [cc, d.label]));

// Automatic job discovery: the person never pastes portal links. Searches come from their roles and locations,
// run against a registry of verified portals (data/portals.json), a catalog of company career boards
// (data/companies.json) and any portals they add themselves (store: portals).

const DATA = (f) => fileURLToPath(new URL(`../data/${f}`, import.meta.url));
const readData = (f, empty) => (existsSync(DATA(f)) ? JSON.parse(readFileSync(DATA(f), 'utf8')) : empty);
export const registry = () => readData('portals.json', { portals: [] });
export const catalog = () => readData('companies.json', { ats: {}, companies: [] });

const UA = { 'user-agent': 'ApplyPilot/0.1 (job search assistant)', accept: 'application/json, application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.5' };
const get = (obj, path) => (!path ? obj : String(path).split('.').reduce((o, k) => (o == null ? o : o[k]), obj));
const strip = (html = '') => String(html)
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/<\/(p|li|h\d|div|br)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n').trim();
const slug = (s) => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const job = (j) => ({ id: `job_${hash(j.url)}`, native: false, salary: null, postedAt: null, remote: null, applyUrl: j.url, ...j });

async function fetchText(url, ms = 20000, { method = 'GET', headers = {}, body } = {}) {
  // A dropped connection ("fetch failed", a network blip) is tried three times, 5 s then 15 s apart; HTTP errors are not.
  const go = () => fetch(url, { method, headers: { ...UA, ...headers }, body, signal: AbortSignal.timeout(ms) });
  const retry = (wait) => async (e) => { if (e.name === 'TimeoutError' || e.name === 'AbortError') throw e; await sleep(wait + Math.random() * 2000); return go(); };
  const r = await go().catch(retry(5000)).catch(retry(15000)).catch((e) => { const c = e.cause?.code || e.cause?.message; throw new Error(c ? `${e.message} (${c})` : e.message); });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Placeholders a search can fill. Registry entries that need others ({company}, {tenant}…) are ATS templates for
// the company catalog, not searchable sources.
const SEARCH_VARS = new Set(['query', 'location', 'country', 'page', 'offset', 'years', 'app_id', 'app_key']);
const placeholders = (p) => [...JSON.stringify([p.api?.url, p.api?.body, p.api?.headers]).matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
const searchable = (p) => placeholders(p).every((k) => SEARCH_VARS.has(k) || (p.api?.keys || []).includes(k));

/** Fills {placeholders} inside a JSON body; a value that is only a number becomes a number. */
function fillBody(v, vars) {
  if (typeof v === 'string') {
    const only = v.match(/^\{(\w+)\}$/);
    if (only) { const x = vars[only[1]] ?? ''; return /^\d+$/.test(String(x)) ? Number(x) : x; }
    return v.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
  }
  if (Array.isArray(v)) return v.map((x) => fillBody(x, vars));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillBody(x, vars)]));
  return v;
}

// Polite use: a source whose terms allow N requests a day is called at most that often.
function dueNow(p) {
  const n = Number((p.policyNote || '').match(/max\s*~?\s*(\d+)\s*requests?\s*(?:\/|per\s*)\s*day/i)?.[1]);
  if (!n) return true;
  const last = db.settings.get('source-calls')?.[p.id];
  return !last || Date.now() - Date.parse(last) > (24 / n) * 3600e3;
}
const markCalled = (id) => db.settings.put({ id: 'source-calls', ...(db.settings.get('source-calls') || {}), [id]: new Date().toISOString() });

function fill(template, vars, mode = {}) {
  return template.replace(/\{(\w+)\}/g, (_, k) => {
    const v = vars[k] ?? '';
    return mode[k] === 'slug' ? slug(v) : encodeURIComponent(v);
  });
}

// ---------- settings: which sources are on, plus keys for APIs that need one ----------
// companiesPerRun / portalsPerRun: how many company career sites and browser portals one search checks. Each search
// goes on where the last one stopped, so every one is covered over a few searches while one search stays a few minutes
// (checking all ~800 career sites for a country plus remote ones took over an hour). 0 = the default.
const DEFAULTS = { disabled: [], companiesPerRun: 60, perPortal: 50, browserPerPortal: 20, portalsPerRun: 4 };
// Keys for job APIs that need one (Adzuna, …), kept like other secrets: git-ignored, owner-only, loaded into env.
const keysFile = () => sharedPath('source-keys.json');
export function loadSourceKeys() { try { Object.assign(process.env, JSON.parse(readFileSync(keysFile(), 'utf8'))); } catch { /* none saved */ } }
export function saveSourceKeys(keys) {
  let saved = {}; try { saved = JSON.parse(readFileSync(keysFile(), 'utf8')); } catch { /* first save */ }
  for (const [k, v] of Object.entries(keys || {})) {
    if (!/^[A-Z][A-Z0-9_]{2,40}$/.test(k)) continue;
    const val = String(v ?? '').trim();
    if (val) { saved[k] = val; process.env[k] = val; }
  }
  mkdirSync(dirname(keysFile()), { recursive: true });
  writeFileSync(keysFile(), JSON.stringify(saved, null, 2), { mode: 0o600 });
  return Object.keys(saved);
}
loadSourceKeys();

export function sourceSettings() {
  const s = { ...DEFAULTS, ...(db.settings.get('sources') || {}) };
  // A 0 saved earlier meant "all of them": now it means the default, so older settings get fast searches too.
  for (const k of ['companiesPerRun', 'portalsPerRun']) if (!(Number(s[k]) > 0)) s[k] = DEFAULTS[k];
  return s;
}
export const saveSourceSettings = (s) => db.settings.put({ id: 'sources', ...sourceSettings(), ...s });

/** Every source with whether it is on and whether it can run (keys, browser). */
export function listSources() {
  const s = sourceSettings();
  const portals = [...registry().portals, ...db.portals.list().map((p) => ({ ...p, custom: true }))];
  return portals.map((p) => {
    const missingKeys = (p.api?.keys || []).filter((k) => !process.env[k]);
    const template = (p.kind === 'api' || p.kind === 'rss') && !p.custom && !searchable(p);
    return { ...p, ...(template && { kind: 'ats-template' }), enabled: !s.disabled.includes(p.id), ready: !missingKeys.length, missingKeys };
  });
}

// ---------- adapters ----------
const named = (v) => {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map(named).filter(Boolean).join(', ');
  if (typeof v === 'object') return named(v.name ?? v.label ?? v.title ?? v.city ?? v.en ?? v.address ?? Object.values(v).find((x) => typeof x === 'string'));
  return String(v).trim();
};
const isoDate = (v) => {
  if (v == null || v === '') return null;
  const d = new Date(typeof v === 'number' && v < 1e12 ? v * 1000 : v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function mapItems(items, def, source, company) {
  const f = def.fields || {};
  return items.map((it) => {
    const val = (k) => (f[k] ? get(it, f[k]) : undefined);
    let url = val('url');
    if (def.urlTemplate) {
      let missing = false;
      const built = def.urlTemplate.replace(/\{([\w.]+)\}/g, (_, k) => { const v = get(it, k); if (v == null) missing = true; return v == null ? '' : String(v); });
      if (!missing) url = built;
    }
    if (!url || !val('title')) return null;
    if (/^\//.test(String(url)) && def.url) url = new URL(String(url), def.url).href;
    const desc = val('description');
    const loc = named(val('location')) || (def.countries?.length === 1 ? { SG: 'Singapore' }[def.countries[0]] || '' : '');
    const fromUrl = String(url).match(/\/(?:at|companies)\/([^/?#]+)\//)?.[1]?.replace(/-/g, ' ');
    const rem = val('remote');
    return job({
      source, url: String(url), title: named(val('title')),
      company: company || named(val('company')) || (fromUrl ? fromUrl.replace(/\b\w/g, (c) => c.toUpperCase()) : '') || 'Unknown',
      location: loc,
      description: def.descriptionIsHtml ? strip(desc) : named(desc),
      postedAt: isoDate(val('postedAt')),
      salary: val('salary') ? named(val('salary')) : null,
      remote: f.remote ? (typeof rem === 'string' ? /remote/i.test(rem) : Boolean(rem)) : /remote|anywhere|worldwide/i.test(loc) || null,
    });
  }).filter(Boolean);
}

function parseRss(xml, source, { splitCompany = true } = {}) {
  return [...xml.matchAll(/<item\b[\s\S]*?<\/item>/gi)].map(([item]) => {
    const tag = (t) => (item.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)<\\/${t}>`, 'i'))?.[1] || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
    const title = strip(tag('title'));
    const at = title.match(/^(.*\S)\s+at\s+([^,]+)$/);
    const [company, role] = !splitCompany ? ["", title] : title.includes(": ") ? title.split(/:\s*/, 2) : at ? [at[2], at[1]] : [tag('company') || '', title];
    return job({ source, url: strip(tag('link')), title: role || title, company: strip(company) || 'Unknown', location: strip(tag('region') || tag('location') || tag('tt:city')), description: strip(tag('description')), postedAt: tag('pubDate') ? new Date(tag('pubDate')).toISOString() : null });
  }).filter((j) => j.url);
}

async function fromApi(p, vars, max) {
  const all = { page: 1, offset: 0, ...vars, ...Object.fromEntries((p.api.keys || []).map((k) => [k.toLowerCase().replace(/^[a-z]+_/, ''), process.env[k]])), ...Object.fromEntries((p.api.keys || []).map((k) => [k, process.env[k]])) };
  // Empty search parameters are dropped: some APIs reject "wo=" rather than treating it as "anywhere".
  const url = fill(p.api.url, all).replace(/([?&])[\w.[\]-]+=(?=&|$)/g, '$1').replace(/&&+/g, '&').replace(/[?&]$/, '');
  const headers = fillBody(p.api.headers || {}, all);
  const body = await fetchText(url, 20000, { method: p.api.method || 'GET', headers, body: p.api.body ? JSON.stringify(fillBody(p.api.body, all)) : undefined });
  markCalled(p.id);
  if (p.kind === 'rss') return parseRss(body, p.id).slice(0, max);
  let data = JSON.parse(body);
  let list = get(data, p.api.list) || [];
  if (!Array.isArray(list)) list = Object.values(list);
  return mapItems(list.filter((x) => x && typeof x === 'object' && get(x, p.api.fields?.title)), p.api, p.id).slice(0, max);
}

// Company career boards (data/companies.json): one adapter per ATS, described as data. Company-level values
// ({slug}, {wd}, {site}, {host}) are filled raw; item fields come from the posting. Workday and Oracle boards are
// searched with the person's first role, since big tenants list thousands of jobs.
const relDate = (v) => {
  const t = String(v || '');
  if (/today/i.test(t)) return new Date().toISOString();
  if (/yesterday/i.test(t)) return new Date(Date.now() - 864e5).toISOString();
  const n = t.match(/(\d+)\+?\s*days?\s*ago/i)?.[1];
  return n ? new Date(Date.now() - Number(n) * 864e5).toISOString() : isoDate(v);
};
const companyVars = (c) => ({ slug: c.slug, wd: c.wd ?? '', site: c.site ?? '', host: c.host ?? '' });
const fillRaw = (t, vars) => String(t).replace(/\{([\w.]+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));

function xmlItems(xml, path) {
  const tag = path.split('.').pop();
  return [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))].map(([, inner]) => new Proxy({}, {
    get: (_, key) => {
      if (typeof key !== 'string') return undefined;
      const last = key.split('.').pop();
      const all = [...inner.matchAll(new RegExp(`<${last}\\b[^>]*>([\\s\\S]*?)</${last}>`, 'g'))].map((m) => m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim());
      return all.length ? all.join('\n') : undefined;
    },
  }));
}

export async function fromBoard(c, def, { query = '', wanted = [], details = 5 } = {}) {
  const cv = companyVars(c);
  let url = fillRaw(def.url, cv);
  let body = def.body ? JSON.parse(JSON.stringify(def.body)) : undefined;
  if (c.ats === 'workday' && body) body.searchText = query;
  if (c.ats === 'oraclehcm' && query) url = url.replace(/(siteNumber=[^,]+,)/, `$1keyword=${encodeURIComponent(query)},`);
  const headers = { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(def.headers || {}) };
  if (def.format === 'xml' || def.format === 'rss') { headers.accept = 'application/xml, text/xml, */*'; }
  const text = await fetchText(url, 20000, { method: def.method || 'GET', headers, body: body ? JSON.stringify(body) : undefined });
  const source = `${c.ats}:${c.slug}`;
  if (def.format === 'rss') return parseRss(text, source, { splitCompany: false }).map((j) => ({ ...j, company: c.name }));

  let items;
  let data = null;
  if (def.format === 'xml') items = xmlItems(text, def.list);
  else {
    if (/^\s*</.test(text)) throw new Error('board not found (got a web page)');
    data = JSON.parse(text);
    items = def.list ? get(data, def.list) : data;
  }
  if (!Array.isArray(items)) items = items ? Object.values(items) : [];
  const f = def.fields || {};
  const lc = (x) => String(x || '').toLowerCase();
  const lookup = def.locationLookup && data ? new Map((get(data, def.locationLookup.list) || []).map((b) => [String(b[def.locationLookup.key]), b])) : null;

  const out = [];
  for (const it of items) {
    const val = (k) => (f[k] ? (def.format === 'xml' ? it[f[k]] : get(it, f[k])) : undefined);
    const title = named(val('title'));
    if (!title) continue;
    let link = val('url');
    if (def.urlTemplate) {
      let missing = false;
      const built = fillRaw(def.urlTemplate, cv).replace(/\{([\w.]+)\}/g, (_, k) => { const v = def.format === 'xml' ? it[k] : get(it, k); if (v == null) missing = true; return v == null ? '' : String(v); });
      if (!missing) link = built;
    }
    if (!link) continue;
    let location = named(val('location'));
    if (lookup) { const b = lookup.get(String(val('location'))); location = b ? [b.city, b.country_code].filter(Boolean).join(', ') || b.location || '' : ''; }
    out.push({ it, job: job({ source, company: c.name, url: String(link), title, location, description: def.descriptionIsHtml ? strip(val('description')) : named(val('description')), postedAt: c.ats === 'workday' ? relDate(val('postedAt')) : isoDate(val('postedAt')) }) });
  }

  // Descriptions that the list leaves out come from a detail call, only for titles that look relevant.
  if (def.detail) {
    let n = 0;
    for (const o of out) {
      if (n >= details || o.job.description) continue;
      if (!fitsOf(wanted)(o.job.title)) continue;
      n++;
      try {
        const durl = fillRaw(def.detail.url, cv).replace(/\{([\w.]+)\}/g, (_, k) => String(get(o.it, (def.detail.vars || {})[k] || k) ?? ''));
        const d = JSON.parse(await fetchText(durl, 15000, { headers: { accept: 'application/json', ...(def.headers || {}) } }));
        o.job.description = strip(get(d, def.detail.description) || '');
        if (def.detail.postedAt && !o.job.postedAt) o.job.postedAt = isoDate(get(d, def.detail.postedAt));
      } catch { /* keep the posting without a description */ }
    }
  }
  return out.map((o) => o.job);
}

// LinkedIn's logged-out listing (the same endpoint as a hand-run li-guest script): discovery only. Apply happens on
// the company's own site, never through LinkedIn. Requests are spaced 3-6 s apart and back off on 429/999.
async function fromGuest(p, vars, max, wanted = [], jobTypes = (u) => u) {
  const g = { ...p.guest, url: jobTypes(p.guest.url) };
  const pull = async (url) => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', accept: 'text/html' }, signal: AbortSignal.timeout(20000) });
      if (r.ok) return r.text();
      if (r.status !== 429 && r.status !== 999) throw new Error(`HTTP ${r.status}`);
      await sleep(30000 * attempt);
    }
    throw new Error('rate limited');
  };
  const html = await pull(fill(g.url, { ...vars, offset: 0 }));
  const cls = (chunk, c) => strip((chunk.match(new RegExp(`class="[^"]*${c}[^"]*"[^>]*>([\\s\\S]*?)</`, 'i')) || [])[1] || '');
  const cards = html.split(/<li[\s>]/).slice(1).map((c) => ({
    id: c.match(/urn:li:jobPosting:(\d+)/)?.[1], title: cls(c, 'base-search-card__title'), company: cls(c, 'base-search-card__subtitle'),
    location: cls(c, 'job-search-card__location'), postedAt: c.match(/<time[^>]*datetime="([^"]+)"/)?.[1] || null,
  })).filter((c) => c.id && c.title);
  const lc = (x) => String(x).toLowerCase();
  const picked = cards.filter((c) => fitsOf(wanted)(c.title)).slice(0, max);
  const out = [];
  for (const c of picked) {
    await sleep(3000 + Math.random() * 3000);
    let description = ''; let easyApply = false;
    try {
      const d = await pull(fill(g.detail, { jobId: c.id }));
      description = strip((d.match(/class="[^"]*description__text[^"]*"[^>]*>([\s\S]*?)<\/section>/i) || [])[1] || '');
      easyApply = /apply-link-onsite/.test(d) && !/apply-link-offsite/.test(d);
    } catch { /* the card alone is enough to judge the title */ }
    const url = fill(g.viewUrl, { jobId: c.id });
    out.push(job({ source: p.id, url, applyUrl: url, discoveryOnly: true, title: c.title, company: c.company || 'Unknown', location: c.location, description, postedAt: c.postedAt ? new Date(c.postedAt).toISOString() : null, flags: easyApply ? ['LinkedIn Easy Apply only: apply on the company site'] : [] }));
  }
  return out;
}

export { portalUrl };
/** A portal search in the browser, read like the person's own scripts (site JSON first, typed retry when blocked). */
async function fromSearch(p, url, max, { query, location, onProgress = () => {}, fits } = {}) {
  const r = await readPortal(p, url, { query, location, max, fits });
  if (r.how === 'retried') onProgress(`${p.name} showed a bot check; searched it again by typing, like a person`);
  return r.jobs;
}

// ---------- the search plan ----------
const COUNTRY = { india: 'IN', 'united states': 'US', usa: 'US', 'united kingdom': 'GB', uk: 'GB', germany: 'DE', france: 'FR', netherlands: 'NL', ireland: 'IE', spain: 'ES', canada: 'CA', australia: 'AU', singapore: 'SG', 'united arab emirates': 'AE', uae: 'AE', japan: 'JP', poland: 'PL', norway: 'NO', denmark: 'DK', finland: 'FI', portugal: 'PT', italy: 'IT', austria: 'AT', belgium: 'BE', sweden: 'SE', switzerland: 'CH', brazil: 'BR', mexico: 'MX', 'new zealand': 'NZ', 'saudi arabia': 'SA', malaysia: 'MY', indonesia: 'ID', philippines: 'PH' };
const ISO3 = { IN: 'IND', US: 'USA', GB: 'GBR', DE: 'DEU', FR: 'FRA', NL: 'NLD', IE: 'IRL', ES: 'ESP', CA: 'CAN', AU: 'AUS', SG: 'SGP', AE: 'ARE', JP: 'JPN', PL: 'POL', SE: 'SWE', CH: 'CHE', BR: 'BRA', MX: 'MEX', NZ: 'NZL', SA: 'SAU', MY: 'MYS', ID: 'IDN', PH: 'PHL', PT: 'PRT', IT: 'ITA', DK: 'DNK', FI: 'FIN', NO: 'NOR', AT: 'AUT', BE: 'BEL' };
const EU = ['DE', 'FR', 'NL', 'IE', 'ES', 'PL', 'SE', 'IT', 'PT', 'BE', 'AT', 'DK', 'FI'];
export const countryCodes = (prefs) => [...new Set((prefs.countries || []).map((c) => (String(c).length === 2 ? String(c).toUpperCase() : COUNTRY[String(c).toLowerCase()])).filter(Boolean))];

const NAME = Object.fromEntries(Object.entries(COUNTRY).filter(([n]) => n.length > 3 && n !== 'united arab emirates').map(([n, c]) => [c, n.replace(/\b\w/g, (x) => x.toUpperCase())]));
NAME.AE = 'United Arab Emirates'; NAME.US = 'United States'; NAME.GB = 'United Kingdom';
export const countryName = (cc) => NAME[cc] || cc;
/** Every country the search plan knows how to search, for the country picker. */
export const COUNTRY_CHOICES = Object.entries(NAME).map(([code, name]) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name));
const APAC = ['IN', 'SG', 'AU', 'NZ', 'JP', 'MY', 'ID', 'PH'];
const MENA = ['AE', 'SA', 'QA', 'EG', 'KW', 'BH', 'OM', 'JO'];
// Sites whose host or path changes with the country.
const SITE = {
  indeed: { US: 'www', GB: 'uk' },
  foundit: { AE: 'https://www.foundit.ae', SG: 'https://www.foundit.sg' },
  ziprecruiter: { GB: 'https://www.ziprecruiter.co.uk/jobs/search?q={query}&l={location}' },
};
const GULF = { AE: 'uae', SA: 'saudi-arabia', QA: 'qatar', KW: 'kuwait', BH: 'bahrain', OM: 'oman', EG: 'egypt', JO: 'jordan' };

/** Which of the person's countries a source covers: its own country list, or every country for a worldwide one. */
function coversOf(regions = [], codes) {
  // A region tag covers its countries, except APAC when the source names its own countries (Jobstreet is SG/MY/PH/ID, not India).
  const named = regions.some((r) => /^[A-Z]{2}$/.test(r));
  const hit = codes.filter((c) => regions.includes(c) || (regions.includes('EU') && EU.includes(c)) || (regions.includes('APAC') && !named && APAC.includes(c)) || (regions.includes('MENA') && MENA.includes(c)));
  return hit.length || !regions.includes('global') ? hit : codes;
}

/** Where to search in a country: the preferred city at home, the country name elsewhere. */
function placeIn(cc, prefs, home) {
  if (cc === home && prefs.cities?.length) return prefs.cities[0];
  if (cc === home && prefs.locations?.length && !countryCodes({ countries: [prefs.locations[0]] }).length) return prefs.locations[0];
  return countryName(cc);
}

/** A browser portal's search URL for one country. Single-country portals search the whole country (no location). */
function portalUrl(p, cc, vars, prefs, home) {
  let url = p.search.url;
  const site = SITE[p.id]?.[cc];
  if (site && site.includes('{query}')) url = site;
  else if (site?.startsWith('http')) url = url.replace(/^https?:\/\/[^/]+/, site);
  // A URL that already names the country ({cc}, {country}) searches all of it; others need the place spelled out.
  const multi = !/\{(cc|country)\}/.test(url) && (coversOf(p.regions, Object.keys(NAME)).length > 1 || (p.regions || []).includes('global'));
  const location = cc === home || multi ? placeIn(cc, prefs, home) : '';
  if (!location) url = url.replace(/[-/]in-\{location\}/, '');
  const all = { ...vars, location, cc: SITE[p.id]?.[cc] && !SITE[p.id][cc].startsWith('http') ? SITE[p.id][cc] : cc.toLowerCase(), country: GULF[cc] || cc.toLowerCase() };
  return withJobTypes(fill(url, all, { query: p.search.query, location: p.search.location }), cc, prefs, home);
}

// The person's job types per side of the border (home: full-time; abroad: full-time or contract), as LinkedIn's f_JT.
const JT = { 'full-time': 'F', contract: 'C', 'part-time': 'P', temporary: 'T', internship: 'I' };
function withJobTypes(url, cc, prefs, home) {
  if (!/linkedin\.com/.test(url)) return url;
  const r = prefs.fitRules || {};
  const types = (cc && cc !== home ? r.jobTypesAbroad : r.jobTypesHome) || [];
  const jt = [...new Set(types.map((t) => JT[t]).filter(Boolean))].join(',');
  if (!jt) return url;
  return /[?&]f_JT=[^&]*/.test(url) ? url.replace(/([?&]f_JT=)[^&]*/, `$1${encodeURIComponent(jt)}`) : `${url}${url.includes('?') ? '&' : '?'}f_JT=${encodeURIComponent(jt)}`;
}

function relevant(regions = [], codes, remoteOk) {
  if (!regions.length) return true;
  return regions.some((r) => codes.includes(r) || (r === 'global') || (r === 'remote' && remoteOk) || (r === 'EU' && codes.some((c) => EU.includes(c)))
    || (r === 'APAC' && codes.some((c) => ['IN', 'SG', 'AU', 'NZ', 'JP', 'MY', 'ID', 'PH'].includes(c))) || (r === 'MENA' && codes.some((c) => ['AE', 'SA', 'QA', 'EG'].includes(c))));
}

// Feeds that list jobs from everywhere (mostly remote) rather than from particular countries.
// A worldwide feed that takes a place (Workable, Amazon Jobs) is searched country by country, so it is not one of them.
const worldwide = (p) => !(p.regions || []).some((r) => /^[A-Z]{2}$/.test(r) || r === 'EU' || r === 'MENA') && !/\{(country|location)\}/.test(JSON.stringify([p.api?.url, p.api?.body]));

/**
 * The search plan, country by country: which job APIs, browser portals, company career sites and visa register are
 * used. The person only names countries; every source that covers a country is searched there, in that place.
 */
export function searchPlan(prefs) {
  const s = sourceSettings();
  const codes = countryCodes(prefs);
  const home = countryCodes({ countries: [prefs.fitRules?.homeCountry || (prefs.countries || [])[0]].filter(Boolean) })[0] || codes[0];
  const remoteOk = prefs.remote !== 'onsite_only';
  const sources = listSources().filter((p) => p.enabled && p.ready && relevant(p.regions, codes, remoteOk));
  const cat = catalog();
  const regs = new Set(Object.keys(REGISTER_LABELS));
  const countries = codes.map((cc) => ({
    code: cc, name: countryName(cc), home: cc === home, place: placeIn(cc, prefs, home),
    apis: sources.filter((p) => (p.kind === 'api' || p.kind === 'rss') && coversOf(p.regions, [cc]).length && !worldwide(p)).map((p) => p.name),
    portals: sources.filter((p) => p.kind === 'browser' && coversOf(p.regions, codes).includes(cc)).map((p) => ({ name: p.name, id: p.id, signIn: !!p.loginRequired, discoveryOnly: !!p.guest || p.role === 'discovery-only' })),
    companies: s.disabled.includes('company-boards') ? 0 : cat.companies.filter((c) => cat.ats[c.ats] && (c.countries || []).includes(cc)).length,
    register: cc !== home && regs.has(cc) ? REGISTER_LABELS[cc] : null,
    needsSponsor: cc !== home && prefs.fitRules?.abroadRequiresSponsorship !== false,
  }));
  const everywhere = sources.filter((p) => (p.kind === 'api' || p.kind === 'rss') && worldwide(p)).map((p) => p.name);
  const unknown = (prefs.countries || []).filter((c) => !countryCodes({ countries: [c] }).length);
  return { home, countries, everywhere, unknown };
}

/** Runs every enabled source for the person's roles, once per country they chose. Failures are reported per source, never fatal. */
export async function collectAuto(prefs, { onProgress = () => {}, browser = true, onBatch = null } = {}) {
  const s = sourceSettings();
  const codes = countryCodes(prefs);
  const home = countryCodes({ countries: [prefs.fitRules?.homeCountry || (prefs.countries || [])[0]].filter(Boolean) })[0] || codes[0];
  const remoteOk = prefs.remote !== 'onsite_only';
  const roles = (prefs.roles || []).slice(0, 3);
  const jobs = []; const errors = []; const stats = {};
  // Each source's postings go to onBatch as soon as they arrive (judged while the search goes on), in order.
  let chain = Promise.resolve();
  const add = (id, list) => { stats[id] = (stats[id] || 0) + list.length; jobs.push(...list); if (onBatch && list.length) chain = chain.then(() => onBatch(list)); };

  const sources = listSources().filter((p) => p.enabled && p.ready && relevant(p.regions, codes, remoteOk));
  const years = String(prefs.fitRules?.maxRequiredYears ?? '');
  for (const p of sources.filter((x) => x.kind === 'api' || x.kind === 'rss')) {
    if (!dueNow(p)) continue;
    const limited = /requests?\s*(\/|per\s*)\s*day/i.test(p.policyNote || '');
    const usesQuery = JSON.stringify([p.api?.url, p.api?.body]).includes('{query}');
    const perCountry = /\{(country|location)\}/.test(JSON.stringify([p.api?.url, p.api?.body]));
    const own = p.api?.countries;
    // One call per covered country when the API takes a country or place; a single call otherwise.
    let places = perCountry ? codes.filter((c) => (own?.length ? own.includes(c) : coversOf(p.regions, codes).includes(c))) : [codes[0] || 'US'];
    if (!places.length) places = own?.length ? [own[0]] : [codes[0] || 'US'];
    if (limited) places = places.slice(0, 1);
    const queries = !usesQuery ? [''] : /not free text|tech slug/i.test(p.api?.notes || '') ? [String(prefs.stack?.love?.[0] || '').toLowerCase()] : limited ? roles.slice(0, 1) : roles;
    for (const cc of places) {
      onProgress(`Searching ${p.name}${perCountry ? ` in ${countryName(cc)}` : ''}`);
      const vars = {
        location: !own?.length || own.includes(cc) ? placeIn(cc, prefs, home) : '',
        country: /ISO-3/i.test(p.api?.notes || '') ? ISO3[cc] || cc : /country[^=]*=\{country\}/i.test(p.api?.url || '') && /[A-Z]{2}/.test(String(own?.[0] || '')) ? cc : cc.toLowerCase(),
        years,
      };
      let failed = false;
      for (const query of queries) {
        try { add(p.id, await within(90e3, p.name, fromApi(p, { ...vars, query }, s.perPortal))); }
        catch (e) { errors.push(`${p.name}: ${e.message}`); failed = true; break; }
      }
      if (failed) break;
    }
  }
  // LinkedIn guest listing: plain HTTP, no browser, discovery only. One search per country.
  for (const p of sources.filter((x) => x.guest)) {
    for (const cc of coversOf(p.regions, codes)) {
      onProgress(`Searching ${p.name} in ${countryName(cc)} (logged out, discovery only)`);
      try { add(p.id, await within(120e3, p.name, fromGuest(p, { query: roles[0] || '', location: placeIn(cc, prefs, home) }, s.browserPerPortal, (t) => titleFits(t, prefs), (u) => withJobTypes(u, cc, prefs, home)))); }
      catch (e) { errors.push(`${p.name} (${countryName(cc)}): ${e.message}`); break; }
    }
  }

  // Company career boards in the person's countries (or remote-friendly), rotating through the catalog run by run.
  const cat = catalog();
  if (!s.disabled.includes('company-boards')) {
    const inCountry = (c) => (c.countries || []).some((k) => codes.includes(k));
    const pool = cat.companies.filter((c) => cat.ats[c.ats] && (!codes.length || inCountry(c) || (remoteOk && (c.countries || []).includes('REMOTE'))))
      .sort((a, b) => Number(inCountry(b)) - Number(inCountry(a)));
    const custom = db.portals.list().filter((p) => p.kind === 'board');
    const cursor = (db.settings.get('discovery')?.cursor || 0) % Math.max(pool.length, 1);
    const per = s.companiesPerRun > 0 ? Math.min(s.companiesPerRun, pool.length) : pool.length;
    const batch = [...custom, ...pool.slice(cursor, cursor + per), ...pool.slice(0, Math.max(0, cursor + per - pool.length))];
    db.settings.put({ ...(db.settings.get('discovery') || {}), id: 'discovery', cursor: cursor + per });
    for (let i = 0; i < batch.length; i += 10) { // ten boards at a time: each is a different site
      onProgress(`Checking company career sites (${Math.min(i + 10, batch.length)}/${batch.length})`);
      await Promise.all(batch.slice(i, i + 10).map(async (c) => {
        try { add(`${c.ats}:${c.slug}`, await within(30e3, c.name, fromBoard(c, cat.ats[c.ats], { query: roles[0] || '', wanted: (t) => titleFits(t, prefs) }))); } catch (e) { errors.push(`${c.name} (${c.ats}): ${e.message}`); }
      }));
    }
  }

  // Big portals, opened in the AutoForms browser country by country: each covered country gets its own search
  // (in.indeed.com for India, uk.indeed.com for the UK, ...). Low volume on purpose: a few portals per run, rotating.
  if (browser) {
    const runs = [];
    for (const p of sources.filter((x) => (x.kind === 'browser' || x.kind === 'page') && !x.guest && !x.loginRequired)) {
      if (p.kind === 'page') { runs.push({ p, cc: null }); continue; }
      const ccs = coversOf(p.regions, codes);
      for (const cc of /\{(location|cc|country)\}/.test(p.search?.url || '') ? ccs : ccs.slice(0, 1)) runs.push({ p, cc });
    }
    const st = db.settings.get('discovery') || {};
    const at = (st.portalCursor || 0) % Math.max(runs.length, 1);
    const take = s.portalsPerRun > 0 ? Math.min(runs.length, s.portalsPerRun) : runs.length;
    db.settings.put({ ...st, id: 'discovery', portalCursor: at + take });
    for (const { p, cc } of [...runs, ...runs].slice(at, at + take)) {
      onProgress(`Searching ${p.name}${cc ? ` in ${countryName(cc)}` : ''} in the browser`);
      try {
        // A browser search that stops answering is given up after a few minutes, so one site never stalls the search.
        if (p.kind === 'page') add(p.id, (await within(240e3, p.name, fromPage(p.url, { max: s.browserPerPortal }))).map((j) => ({ ...j, source: p.id })));
        else {
          // One role title can find nothing on a portal (Hirist searches by skill: "llm", "generative ai", not
          // "Generative AI Engineer"), so role titles and the person's keywords take turns, up to four searches, until the
          // portal has given enough postings.
          const kws = prefs.titleKeywords || [];
          const queries = [...new Set([0, 1, 2].flatMap((i) => [roles[i], kws[i]]).filter(Boolean))].slice(0, 4);
          let got = 0;
          for (const [k, query] of (queries.length ? queries : ['']).entries()) {
            if (got >= s.browserPerPortal) break;
            if (k) onProgress(`Searching ${p.name}${cc ? ` in ${countryName(cc)}` : ''} for "${query}"`);
            const list = await within(240e3, p.name, fromSearch(p, portalUrl(p, cc, { query, years }, prefs, home), s.browserPerPortal - got, { query, location: cc ? placeIn(cc, prefs, home) : '', onProgress, fits: (t) => titleFits(t, prefs) }));
            add(p.id, list); got += list.length;
          }
        }
      } catch (e) { errors.push(`${p.name}${cc ? ` (${countryName(cc)})` : ''}: ${e.message}`); }
    }
  }

  // The same role is often posted on several portals: keep the first (company boards come before aggregators).
  const seen = new Set();
  const unique = jobs.filter((j) => { const k = `${slug(j.company)}|${slug(j.title)}|${slug(j.location)}`; if (seen.has(k) || seen.has(j.id)) return false; seen.add(k); seen.add(j.id); return true; });
  await chain;
  return { jobs: unique, errors, stats };
}

export function removePortal(portalId) {
  if (!db.portals.get(portalId)) throw new Error('only portals you added can be removed; switch built-in ones off instead');
  db.portals.remove(portalId);
  return { ok: true };
}

/** A portal the person adds: a careers page, a search URL with {query}/{location}, or a company board (ATS + slug). */
export function addPortal({ name, kind, url, ats, slug: boardSlug, regions = [] }) {
  if (!name) throw new Error('give the portal a name');
  if (kind === 'board') {
    if (!catalog().ats[ats]) throw new Error(`unknown ATS "${ats}"; known: ${Object.keys(catalog().ats).join(', ')}`);
    if (!boardSlug) throw new Error('give the board slug, e.g. "razorpay" from boards.greenhouse.io/razorpay');
    return db.portals.put({ id: `custom-${slug(name)}`, name, kind, ats, slug: boardSlug, countries: regions, regions });
  }
  if (!/^https?:\/\//.test(url || '')) throw new Error('give an http(s) URL');
  if (kind === 'browser' && !/\{query\}/.test(url)) throw new Error('a search URL needs {query} where the job title goes (and optionally {location})');
  return db.portals.put({
    id: `custom-${slug(name)}`, name, kind, homepage: new URL(url).origin, regions, loginRequired: false, automationPolicy: 'unknown', status: 'custom',
    ...(kind === 'browser' ? { search: { url, query: 'query', location: 'query' } } : { url }),
  });
}
