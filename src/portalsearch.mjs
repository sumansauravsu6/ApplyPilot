import { hash } from './store.mjs';
import { engine, workTab } from './browser.mjs';
import { countryOf } from './sponsors.mjs';

// Reads a job portal's search results the way the person's own daily scripts do (naukri25.mjs, foundit-scan.mjs,
// hirist-scan.mjs): open the search in the signed-in AutoForms Chrome, keep the JSON the site's own page loads
// (clean titles, companies, links), scroll to load more, and only fall back to reading the page.
// When the site shows a bot check, it retries like a person would: wait, open the home page, type the role and
// place with real keystrokes and click Search. A CAPTCHA that is still there afterwards is left for the person.

export { cleanDetails, searchLikeAPerson, jobArrays, fromJson };
const NO_RESULTS = /no (results?|jobs?|matching jobs?) (were )?(found|match)|sorry,? no results?|0 jobs found|we couldn.t find any (jobs|results)|no jobs matched|did not match any jobs|there are no jobs/i;
export const BLOCKED = /verify you are (a )?human|unusual traffic|are you a robot|not a robot|captcha|access denied|just a moment|press (&|and) hold|request (was )?blocked|you have been blocked|attention required|checking your browser|too many requests|additional verification required|security check|verify you('| a)re not a bot/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (a, b) => sleep(a + Math.random() * (b - a));
const strip = (h) => String(h ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

// ---------- JSON the page loads ----------
const pick = (o, keys) => { for (const k of keys) { const v = k.split('.').reduce((x, p) => (x == null ? x : x[p]), o); if (v != null && v !== '' && typeof v !== 'object') return String(v); } return ''; };
const TITLE = ['title', 'jobTitle', 'designation', 'name', 'positionTitle', 'job_title'];
const COMPANY = ['companyName', 'companyData.companyName', 'company.name', 'company.companyName', 'organisation.name', 'recruiter.companyName', 'company', 'organization', 'employerName', 'recruiterCompanyName', 'company_name', 'hiringOrganization.name'];
const URL_KEYS = ['jdURL', 'jobUrl', 'url', 'applyUrl', 'seoJdUrl', 'seoUrl', 'redirectUrl', 'link', 'jobDetailUrl', 'detailUrl', 'job_url', 'slug'];
const LOC = ['location', 'locations', 'city', 'jobLocation', 'locationName', 'job_location', 'place'];
const DESC = ['jobDescription', 'description', 'snippet', 'summary', 'jd', 'shortDescription', 'job_description'];

/** Finds arrays of job-like objects anywhere in a JSON response. */
function jobArrays(j, out = [], depth = 0) {
  if (!j || depth > 5) return out;
  if (Array.isArray(j)) {
    const objs = j.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
    if (objs.length >= 2 && objs.filter((x) => pick(x, TITLE) && (pick(x, COMPANY) || pick(x, URL_KEYS) || x.jobId || x.id)).length >= objs.length / 2) out.push(objs);
    else for (const x of j.slice(0, 50)) jobArrays(x, out, depth + 1);
  } else if (typeof j === 'object') for (const v of Object.values(j)) jobArrays(v, out, depth + 1);
  return out;
}

function fromJson(x, origin) {
  // Naukri-style "placeholders": [{ type: 'location', label: 'Bengaluru' }, { type: 'experience', ... }]
  const ph = Object.fromEntries((Array.isArray(x.placeholders) ? x.placeholders : []).map((p) => [p.type, p.label]));
  let loc = ph.location || pick(x, LOC);
  if (!loc && Array.isArray(x.locations)) loc = x.locations.map((l) => (typeof l === 'string' ? l : l?.city || l?.name || l?.label || '')).filter(Boolean).join(', ');
  let url = pick(x, URL_KEYS);
  if (url && !/^https?:/i.test(url)) { try { url = new URL(url.startsWith('/') ? url : `/${url}`, origin).href; } catch { url = ''; } }
  return {
    title: strip(pick(x, TITLE)), company: strip(pick(x, COMPANY)), location: strip(loc), url,
    description: strip(pick(x, DESC)), salary: ph.salary || pick(x, ['salary', 'salaryText', 'ctc']) || null,
    postedAt: (() => { const d = pick(x, ['createdDate', 'postedDate', 'postedAt', 'publishedAt', 'createdAt', 'created_on', 'datePosted', 'footerPlaceholderLabel']); const t = Date.parse(/^\d{10,13}$/.test(d) ? Number(d.length === 10 ? d * 1000 : d) : d); return Number.isFinite(t) ? new Date(t).toISOString() : null; })(),
    experience: ph.experience || pick(x, ['experience', 'experienceText', 'minimumExperience']) || '',
  };
}

// Result cards mix badges and dates into their detail lines ("Easily apply", "4 days ago by Acme"): keep company and place.
const BADGE = /^(promoted|featured|sponsored|new|easy apply|easily apply|urgently hiring|actively hiring|hiring multiple candidates|responsive employer|often replies.*|typically responds.*|be an early applicant|full-time|part-time|contract|permanent|temporary|view similar jobs.*|save|\d+\+? applicants?)$/i;
// Card text that is neither the company nor the place: experience ("2 - 4 yrs"), pay ("10-30 LPA"), reviews and
// ratings ("800+ Reviews", "3.8"), posting age, applicant counts.
const NOT_PLACE = /^\d+(\.\d+)?$|\d+\s*(\+\s*)?(-|to)?\s*\d*\s*(yrs?|years?)\b|\blpa\b|\blakhs?\b|\bctc\b|reviews?\b|ratings?\b|applicants?\b|openings?\b|\bago\b|today|yesterday|[£$€₹]|per annum|salary|not disclosed/i;
const EXPERIENCE = /(\d+)\s*(?:-|to)\s*(\d+)\s*(?:yrs?|years?)|(\d+)\s*\+?\s*(?:yrs?|years?)/i;
const ROLE_WORD = /\b(engineer|developer|scientist|manager|lead|architect|analyst|intern|consultant|specialist|designer|director|head|officer|associate|administrator|programmer|researcher|sde|swe|ml|ai|data|software|senior|junior|staff|principal)\b/i;
// Skill tags on a card ("Generative AI", "Python") are neither the company nor the place.
const SKILL_TAG = /^(generative ai|gen ?ai|artificial intelligence|machine learning|deep learning|nlp|llms?|python|java|javascript|typescript|data science|computer vision|ai|ml|ai\/ml|rag|langchain|pytorch|tensorflow|aws|azure|gcp|sql|react|node\.?js|mlops|devops|cloud|backend|frontend|full stack)$/i;
const looksPlace = (y) => /[/,]|\b(remote|hybrid|on-?site|work from home|wfh)\b/i.test(y) || Boolean(countryOf(y));
function cleanDetails(details, title = '') {
  const parts = details.flatMap((x) => String(x).split(/\s*[·•|\n]\s*/)).map((x) => x.replace(/^(promoted|featured|sponsored)\s*/i, '').replace(/^(easy apply|easily apply)\s*/i, '').trim()).filter((x) => x && !BADGE.test(x));
  const exp = parts.map((x) => x.match(EXPERIENCE)).find(Boolean);
  // "4 days ago by Wissen Technology": the company, whatever else the line says.
  const byLine = parts.map((x) => x.match(/\bby\s+(.+)$/i)).find(Boolean);
  // Keep only the place-like pieces of "10-30 LPA, Bangalore" or "Bangalore, 801+ Reviews".
  const kept = parts.map((x) => x.split(',').map((q) => q.trim()).filter((q) => q && !NOT_PLACE.test(q) && !SKILL_TAG.test(q)).join(', ')).filter(Boolean);
  // A card without a company line often starts its title with it: "Infinity Learn - Forward Deployed Engineer".
  const m = String(title).match(/^([^-–|:]{2,40}?)\s+[-–|:]\s+(.{4,})$/);
  const lead = m && !ROLE_WORD.test(m[1]) ? m : null;
  let company = byLine ? byLine[1].trim() : ''; const rest = [];
  for (const y of kept) {
    if (byLine && /\bby\s/i.test(y)) continue;
    if (!company && !lead && !looksPlace(y)) company = y;
    else rest.push(y);
  }
  const fromTitle = !company && lead;
  if (fromTitle) company = lead[1].trim();
  return { company, location: rest.slice(0, 2).join(', '), experience: exp ? (exp[3] ? `${exp[3]}+ yrs` : `${exp[1]}-${exp[2]} yrs`) : null, title: fromTitle ? lead[2].trim() : title };
}

// ---------- the person's way of searching ----------
const SEARCH_BOX = [
  'input[type=search]', 'input[name*=keyword i]', 'input[placeholder*=skill i]', 'input[placeholder*=designation i]', 'input[placeholder*="job title" i]',
  'input[placeholder*=keyword i]', 'input[placeholder*=search i]', 'input[aria-label*=search i]', 'input[name=q]', 'input[name*=query i]', 'input[id*=search i]',
];
const PLACE_BOX = ['input[placeholder*=location i]', 'input[placeholder*=city i]', 'input[placeholder*=where i]', 'input[name*=location i]', 'input[aria-label*=location i]', 'input[id*=location i]'];
const visibleFirst = (sels) => `(() => { for (const s of ${JSON.stringify(sels)}) for (const e of document.querySelectorAll(s)) { const r = e.getBoundingClientRect(); if (r.width > 40 && r.height > 10 && !e.disabled && e.offsetParent) return s; } return null; })()`;

async function blockedOn(page) {
  const text = await page.e.evaluate(page.s, `(document.title + ' ' + (document.body?.innerText || '').slice(0, 3000))`, { isolated: false }).catch(() => '');
  const m = String(text).match(BLOCKED);
  return m ? m[0] : null;
}

/** Types the search like a person: click the box, type, (place), Enter or click Search. Returns false when no search box is found. */
/** Waits out an interstitial that clears by itself (Cloudflare's "Just a moment"); returns what still blocks, if anything. */
async function waitUnblocked(page, ms = 20000) {
  let b = await blockedOn(page);
  for (let t = 0; b && t < ms; t += 2000) { await sleep(2000); b = await blockedOn(page); }
  return b;
}

async function searchLikeAPerson(page, { query, location }, onSubmit = () => {}) {
  const e = page.e; const s = page.s;
  const box = await e.evaluate(s, visibleFirst(SEARCH_BOX), { isolated: false });
  if (!box) return false;
  await jitter(600, 1400);
  await e.typeText(s, { selector: box }, query);
  if (location) {
    const where = await e.evaluate(s, visibleFirst(PLACE_BOX), { isolated: false });
    if (where) { await jitter(400, 900); await e.typeText(s, { selector: where }, location); await jitter(900, 1500); }
  }
  await jitter(400, 900);
  const before = await page.url().catch(() => '');
  onSubmit();
  // The Search control nearest the search box: a "Search"/"Find jobs" button, or a search/submit icon without text.
  const button = await e.evaluate(s, `(() => {
    const box = document.querySelector(${JSON.stringify(box)}); const br = box.getBoundingClientRect();
    // Rank: a control labelled Search / Find jobs, then the explicit submit of the search box's own form, then a
    // search icon. (A plain <button> is type=submit by default, so that alone means nothing.)
    const rank = (x) => {
      if (!x.offsetParent || x.contains(box) || (x.tagName === 'INPUT' && x.type !== 'submit')) return 9;
      const r = x.getBoundingClientRect(); if (r.width < 12 || r.height < 12 || r.width > 400 || r.height > 120) return 9;
      const label = (x.innerText || x.value || x.getAttribute('aria-label') || '').trim();
      const cls = String(x.className || '') + ' ' + (x.id || '') + ' ' + (x.getAttribute('data-testid') || '');
      if (/^(search|find jobs?|search jobs?|go)$/i.test(label)) return 0;
      if (box.form && x.form === box.form && x.getAttribute('type') === 'submit') return 1;
      if (!label.replace(/\\s/g, '') && /submit|search-?btn|searchbtn|icn-search|search-?icon|btn-search|qsb/i.test(cls)) return 2;
      return 9;
    };
    const dist = (x) => { const r = x.getBoundingClientRect(); return Math.hypot(r.left - br.right, (r.top + r.height / 2) - (br.top + br.height / 2)); };
    const b = [...document.querySelectorAll('button, input[type=submit], [role=button], a, div, span')].map((x) => [x, rank(x)]).filter(([x, k]) => k < 9 && dist(x) < 900)
      .sort((a, c) => a[1] - c[1] || dist(a[0]) - dist(c[0]))[0]?.[0];
    if (!b) return null; b.setAttribute('data-ap-search', '1'); return '[data-ap-search="1"]'; })()`, { isolated: false });
  const moved = async (tries) => { let now = before; for (let i = 0; i < tries && now === before; i++) { await sleep(500); now = await page.url().catch(() => before); } return now; };
  if (button) await e.realClick(s, { selector: button });
  // Results come either as a new page or by client-side routing: wait for the address to change, then settle.
  let now = button ? await moved(12) : before;
  if (now === before) { await e.realClick(s, { selector: box }); await e.pressKey(s, 'Enter'); now = await moved(20); }
  s.worldId = null;
  await jitter(3000, 4500);
  return now !== before;
}

async function scrollDown(page, times = 3) {
  for (let i = 0; i < times; i++) {
    await page.e.evaluate(page.s, 'window.scrollBy(0, Math.max(600, window.innerHeight * 0.9))', { isolated: false }).catch(() => {});
    await jitter(900, 1800);
  }
}

/**
 * One portal search, read in the browser. Returns jobs (with descriptions for up to `details` of them) and how it
 * went: 'ok', 'retried' (blocked, then typed like a person) or throws 'blocked: …' when a check still stands.
 */
export async function readPortal(portal, url, { query = '', location = '', max = 8, details = max, typed = false, fits = null } = {}) {
  const e = await engine();
  const page = await workTab('search');
  const s = page.s;
  const caught = [];
  const onEvent = (m) => {
    if (m.method !== 'Network.responseReceived') return;
    const r = m.params.response;
    if (/json/i.test(r.mimeType || '') && r.status < 400 && !/\.(js|css|png|svg)(\?|$)/.test(r.url)) caught.push({ id: m.params.requestId, url: r.url });
  };
  s.listeners.add(onEvent);
  let how = 'ok';
  try {
    await s.send('Network.enable', { maxResourceBufferSize: 8e6, maxTotalBufferSize: 3e7 });
    await e.navigate(s, url);
    await jitter(2500, 4500);
    // `typed` starts with the person-style search straight away (used for testing, and for sites known to need it).
    let blocked = typed ? 'typed search requested' : await waitUnblocked(page);
    if (blocked) {
      // Retry as a person would: pause, start from the home page, type the search and click Search.
      how = 'retried';
      await jitter(5000, 9000);
      // The country's own site (uk.indeed.com, not indeed.com, which redirects by the visitor's location).
      await e.navigate(s, new URL(url).origin);
      await jitter(2500, 4500);
      blocked = await waitUnblocked(page);
      // Only data loaded after Search is pressed counts (home pages load articles and promos too).
      const searched = blocked ? false : await searchLikeAPerson(page, { query, location }, () => { caught.length = 0; });
      if (!blocked) blocked = await waitUnblocked(page, 15000);
      if (!searched && !blocked) blocked = 'could not run a search from the home page';
      if (blocked) throw new Error(`blocked: ${blocked}. Open ${portal.name} in the ApplyPilot browser once (Job sources → Sign in) and it will be retried next round.`);
    }
    await scrollDown(page);

    // 1) The site's own job data.
    const origin = new URL(await page.url()).origin;
    const seen = new Set(); const found = [];
    // Like the person's scripts: only responses from job/search requests, and only links that look like jobs.
    const NOT_JOB = /\/(course|courses|blog|article|articles|learn|learning|webinar|event|events|reviews?|salar(y|ies)|career-advice|company-reviews)(\/|$|\?)/i;
    for (const c of caught.filter((x) => /job|search|srp|vacanc|posting|position|listing|result/i.test(x.url)).slice(0, 40)) {
      let body;
      try { body = (await s.send('Network.getResponseBody', { requestId: c.id })).body; } catch { continue; }
      let j; try { j = JSON.parse(body); } catch { continue; }
      for (const arr of jobArrays(j)) for (const x of arr) {
        const r = fromJson(x, origin);
        if (!r.title || !r.url || !r.company || NOT_JOB.test(r.url) || seen.has(r.url)) continue;
        seen.add(r.url); found.push(r);
      }
    }
    // A search with no results has nothing to read (the rest of the page is promos).
    const empty = !found.length && NO_RESULTS.test(await e.evaluate(s, `(document.body?.innerText || '').slice(0, 4000)`, { isolated: false }).catch(() => ''));
    // 2) Otherwise the result list AutoForms sees on the page.
    if (found.length < 3 && !empty) {
      const res = await page.items(Math.max(max * 2, 20), false).catch(() => ({}));
      // The list made mostly of job links (a page can also carry course or article carousels).
      const lists = (res.lists || [res]).filter((l) => l?.items?.length);
      const list = lists.sort((a, b) => b.items.filter((i) => i.url && !NOT_JOB.test(i.url)).length - a.items.filter((i) => i.url && !NOT_JOB.test(i.url)).length)[0] || { items: [] };
      for (const it of list.items) {
        if (!it.url || NOT_JOB.test(it.url) || seen.has(it.url)) continue;
        seen.add(it.url);
        const d = cleanDetails(it.details || [], it.title);
        found.push({ title: d.title || it.title, company: d.company, location: d.location, experience: d.experience, url: it.url, description: '', salary: it.price || null, postedAt: null });
      }
    }
    // 3) Last, links that look like job postings (how the person's Hirist scan reads /j/… links).
    if (found.length < 3 && !empty) {
      const links = await e.evaluate(s, `JSON.stringify([...document.querySelectorAll('a[href]')].filter((a) => /\\/(j|job|jobs|job-listings|job-detail|jobs\\/view|vacancy|vacancies|position|careers\\/job)\\/[^?#]*[\\w-]{4}/i.test(new URL(a.href, location.href).pathname) && a.offsetParent).map((a) => ({ url: a.href, text: a.innerText.trim() })).filter((x) => x.text.length > 3).slice(0, 60))`, { isolated: false }).catch(() => '[]');
      for (const l of JSON.parse(links || '[]')) {
        if (NOT_JOB.test(l.url) || seen.has(l.url)) continue;
        seen.add(l.url);
        const lines = l.text.split(/\n+/).map((x) => x.trim()).filter(Boolean);
        const d = cleanDetails(lines.slice(1, 6), lines[0]);
        found.push({ title: d.title || lines[0], company: d.company, location: d.location, experience: d.experience, url: l.url, description: '', salary: null, postedAt: null });
      }
    }

    // Category links in a portal's menus ("Startup Jobs in India", "Digital Marketing Jobs") are not postings.
    const LISTING = /(^|\s)jobs?(\s+(in|at|for|near)\s.*)?$|^(browse|all|view|see|search|explore)\b|\bjobs? by\b/i;
    // Only titles that fit the person's roles are opened and read (no sales or delivery descriptions read for nothing).
    const real = found.filter((r) => r.title && !LISTING.test(String(r.title).trim()) && (!fits || fits(r.title)));
    // Postings without a description are opened one by one, at a person's pace.
    const out = [];
    for (const r of real.slice(0, max)) {
      if (r.description.length < 300 && out.filter((x) => x.read).length < details) {
        await jitter(1500, 3500);
        try {
          await e.navigate(s, r.url);
          await jitter(1200, 2500);
          if (!(await blockedOn(page))) { const { text = '' } = await page.read(12000); if (text.length > r.description.length) r.description = text; r.read = true; }
        } catch { /* keep the list entry */ }
      }
      out.push(r);
    }
    return {
      how,
      jobs: out.map((r) => ({
        id: `job_${hash(r.url)}`, native: false, remote: /remote/i.test(r.location) || null, source: portal.id,
        company: r.company || 'Unknown', title: r.title, location: r.location, url: r.url, applyUrl: r.url,
        description: r.description, salary: r.salary, postedAt: r.postedAt,
        flags: r.experience ? [`asks ${r.experience} experience`] : [],
      })),
    };
  } finally {
    s.listeners.delete(onEvent);
    await s.send('Network.disable').catch(() => {});
    await page.close();
  }
}
