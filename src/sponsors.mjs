import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { homePath, sharedPath } from './config.mjs';
import { audit } from './store.mjs';

// Visa sponsorship for jobs abroad, after the person's own per-country scanner (webmcp country-scans):
// official registers say which employers can (or recently did) sponsor, posting text says what this job offers.
// Rule: abroad, a posting that says it cannot sponsor is dropped; where sponsoring needs a licence (UK, NL) the
// employer must be on the register or the posting must offer sponsorship; elsewhere the evidence is shown.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const WEEK = 7 * 24 * 3600e3;

// ---------- file readers ----------
function unzip(buf) {
  const files = new Map();
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) return files;
  const n = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nl);
    const lnl = buf.readUInt16LE(off + 26), lxl = buf.readUInt16LE(off + 28);
    const data = buf.subarray(off + 30 + lnl + lxl, off + 30 + lnl + lxl + csize);
    files.set(name, method === 8 ? inflateRawSync(data) : data);
    p += 46 + nl + xl + cl;
  }
  return files;
}
const xmlText = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
export function xlsxRows(buf) {
  const z = unzip(buf);
  const ss = [...String(z.get('xl/sharedStrings.xml') || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => xmlText([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  const sheet = String(z.get('xl/worksheets/sheet1.xml') || '');
  return [...sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((r) => [...r[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].reduce((row, c) => {
    const col = c[1].split('').reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    const v = (c[3] || '').match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? (c[3] || '').match(/<t[^>]*>([\s\S]*?)<\/t>/)?.[1];
    row[col] = /t="s"/.test(c[2]) ? ss[+v] : v != null ? xmlText(v) : '';
    return row;
  }, []));
}
export function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

// ---------- company-name matching ----------
const LEGAL = new Set('limited ltd plc llp llc lp inc incorporated corp corporation co company gmbh ag se bv nv ab publ as aps a/s oy oyj asa dac uc unlimited branch sa sarl sas kg mbh ug ltda lda pte pty ky kb hb ehf the unipessoal'.split(' '));
const PLACE = new Set('uk gb u k europe european emea international intl ireland irish netherlands nederland dutch deutschland germany german sweden sverige swedish denmark danmark danish norway norge norwegian finland suomi finnish nordic nordics benelux usa us america canada canadian portugal'.split(' '));
const GENERIC = new Set('holdings holding group technologies technology tech labs lab software systems solutions services digital global ai io hq london dublin amsterdam berlin stockholm copenhagen oslo helsinki lisbon toronto and of operations'.split(' '));
const deacc = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
const tokens = (s) => deacc(s).toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/&/g, ' and ').replace(/\b(t\/a|trading as|dba)\b.*$/, ' ').replace(/[^a-z0-9/ ]+/g, ' ').replace(/\//g, ' ').split(/\s+/).filter(Boolean)
  .filter((x) => !LEGAL.has(x) && !PLACE.has(x));
const coKeys = (name) => { const t = tokens(name); return { k1: t.join(''), k2: t.filter((x) => !GENERIC.has(x)).join(''), t }; };

/** exact: same name minus legal and place words. loose: also minus generic words, or the register name starts with the company's whole name (Monzo -> Monzo Bank). */
export function makeRegister(entries) {
  const exact = new Map(); const loose = new Map();
  const addL = (k, e) => { if (k.length < 4) return; if (!loose.has(k)) loose.set(k, []); loose.get(k).push(e); };
  for (const e of entries) {
    const { k1, k2, t } = coKeys(e.name);
    if (k1.length >= 3 && !exact.has(k1)) exact.set(k1, e);
    if (k2 !== k1) addL(k2, e);
    for (let i = 1; i < t.length; i++) addL(t.slice(0, i).join(''), e);
  }
  return {
    size: entries.length,
    match(name) {
      const { k1, k2 } = coKeys(name);
      if (k1.length >= 3 && exact.has(k1)) return { ...exact.get(k1), how: 'exact' };
      for (const k of [k1, k2]) {
        const c = loose.get(k);
        if (c?.length) return { ...c.slice().sort((a, b) => a.name.length - b.name.length)[0], how: c.length > 1 ? 'close (several similar names)' : 'close' };
      }
      return null;
    },
  };
}

// ---------- posting text ----------
export const NEG = /(not|unable to|cannot|can't|won't|will not|do not|don't|does not|are not able to|is not able to)\s+(be\s+)?(able to\s+)?(offer|provide|support|sponsor|consider)\w*[^.]{0,50}(visa|sponsor|work (permit|authori)|immigration)|without (the )?(need for )?(current or future )?(visa |employer )?sponsorship|no (visa |work permit )?sponsorship|sponsorship (is |will )?(not|unavailable|isn't)|not (in a position|able) to sponsor|must (already )?(have|hold|possess|be eligible|be authori[sz]ed)[^.]{0,30}(right|authori[sz]ation|eligib\w+|permit|entitle\w*) to (live and )?work|(full|existing|valid|current|unrestricted) (right|permission|authori[sz]ation|eligibility) to work|right to work in the (uk|united kingdom|eu|netherlands|ireland|germany|sweden|denmark|norway|finland|us|united states|canada|portugal)[^.]{0,30}(required|essential|must|is needed)|must (be|have) (an? )?(eu|eea|uk|british|irish|german|dutch|swedish|danish|norwegian|finnish|us|american|canadian) (citizen|national|passport|work permit)|(eu|eea) (citizenship|work permit|work authori[sz]ation) (is )?(required|necessary|mandatory)|not eligible for (visa )?sponsorship|security clearance|sc clearance|dv clearance|us citizens? only|green card holders? only|(gültige|vorhandene) arbeitserlaubnis|arbeitserlaubnis (ist )?(erforderlich|vorausgesetzt)/i;
const POS = /(visa sponsorship|sponsor(ing|ship)? (of )?(your |a |the )?(work |skilled worker |employment |h-?1b )?(visa|permit)|we (can|will|do|are able to|are happy to) sponsor|(offer|provide|including|with) (visa|sponsorship)|visa (support|assistance|and relocation|& relocation|application support)|relocation (support|package|assistance|bonus|budget|allowance|help|services)|relocat\w+ (and|&) visa|help (you )?(with|to) relocat\w+|support (you |with |for )?(your )?(relocation|visa|work permit|immigration)|immigration (support|assistance|costs|lawyer)|skilled worker (visa|sponsor\w*)|blue card|blaue karte|critical skills|kennismigrant|highly skilled migrant|30% (ruling|tax ruling)|work permit (support|assistance|sponsorship|process)|(open to|welcome) (international|candidates from (all over|around) the world|applicants from abroad)|h-?1b (sponsorship|transfer|cap[- ]exempt)|global talent stream)/i;
const POS_SENT = new RegExp(`[^.]{0,120}${POS.source}[^.]{0,120}`, 'gi');
const NEGATED = /\b(not|no|unable|cannot|can't|won't|without|unfortunately|isn't|aren't|doesn't|don't)\b/i;
export function visaText(t) {
  const text = String(t || '');
  const neg = text.match(new RegExp(`[^.]{0,100}(${NEG.source})[^.]{0,60}`, 'i'))?.[0];
  if (neg) return { says: 'no', sentence: neg.replace(/\s+/g, ' ').trim().slice(0, 240) };
  for (const m of text.matchAll(POS_SENT)) {
    const x = m[0].replace(/\s+/g, ' ').trim().slice(0, 240);
    if (!NEGATED.test(x)) return { says: 'yes', sentence: x };
  }
  return { says: 'silent', sentence: '' };
}

// ---------- where a job is ----------
const LOC = {
  GB: /\b(united kingdom|uk|u\.k\.|great britain|england|scotland|wales|northern ireland|london|manchester|edinburgh|cambridge|oxford|bristol|leeds|glasgow|belfast|reading|birmingham|newcastle|sheffield|nottingham|brighton|cardiff|guildford|milton keynes|bath|york|liverpool)\b/i,
  IE: /\b(ireland|dublin|cork|galway|limerick|waterford|athlone|shannon|kildare)\b/i,
  NL: /\b(netherlands|nederland|amsterdam|rotterdam|utrecht|eindhoven|the hague|den haag|delft|leiden|haarlem|groningen|nijmegen|hilversum|amstelveen|almere|enschede|veldhoven|arnhem|zwolle|breda|tilburg|hoofddorp|schiphol)\b/i,
  DE: /\b(germany|deutschland|berlin|munich|münchen|hamburg|frankfurt|cologne|köln|stuttgart|düsseldorf|dusseldorf|leipzig|dresden|heidelberg|karlsruhe|nuremberg|nürnberg|bonn|hannover|aachen|darmstadt|mannheim|potsdam|walldorf|erlangen)\b/i,
  DK: /\b(denmark|danmark|copenhagen|københavn|aarhus|odense|aalborg|lyngby|ballerup|billund|hellerup|frederiksberg)\b/i,
  SE: /\b(sweden|sverige|stockholm|gothenburg|göteborg|malmö|malmo|uppsala|lund|linköping|umeå|solna|kista)\b/i,
  NO: /\b(norway|norge|oslo|bergen|trondheim|stavanger|lysaker|fornebu)\b/i,
  FI: /\b(finland|suomi|helsinki|espoo|tampere|oulu|turku|vantaa)\b/i,
  PT: /\b(portugal|lisbon|lisboa|porto|braga|coimbra|aveiro)\b/i,
  US: /\b(united states|usa|u\.s\.|new york|san francisco|seattle|austin|boston|chicago|los angeles|mountain view|palo alto|menlo park|sunnyvale|san jose|denver|atlanta|washington|, ?(ca|ny|wa|tx|ma|il|co|ga|nc|va|nj|pa|fl|or|ut|az|mn|oh|mi))\b/i,
  CA: /\b(canada|toronto|vancouver|montreal|montréal|ottawa|calgary|waterloo|edmonton|, ?(on|bc|qc|ab))\b/i,
  AU: /\b(australia|sydney|melbourne|brisbane|perth|adelaide|canberra)\b/i,
  NZ: /\b(new zealand|auckland|wellington|christchurch)\b/i,
  SG: /\bsingapore\b/i,
  AE: /\b(united arab emirates|uae|dubai|abu dhabi)\b/i,
  JP: /\b(japan|tokyo|osaka|kyoto|fukuoka)\b/i,
  PL: /\b(poland|polska|warsaw|warszawa|krak[oó]w|cracow|wroc[lł]aw|gda[nń]sk|pozna[nń]|[lł][oó]d[zź]|katowice|gdynia|szczecin|lublin)\b/i,
  ES: /\b(spain|españa|espana|madrid|barcelona|valencia|seville|sevilla|m[aá]laga|bilbao|zaragoza)\b/i,
  FR: /\b(france|paris|lyon|marseille|toulouse|nantes|bordeaux|lille|sophia antipolis|grenoble|rennes)\b/i,
  IT: /\b(italy|italia|milan|milano|rome|roma|turin|torino|bologna|florence|firenze|naples|napoli)\b/i,
  CH: /\b(switzerland|schweiz|suisse|zurich|zürich|geneva|genève|basel|lausanne|bern|zug|lugano)\b/i,
  AT: /\b(austria|österreich|vienna|wien|graz|linz|salzburg|innsbruck)\b/i,
  BE: /\b(belgium|belgique|belgië|brussels|bruxelles|antwerp|antwerpen|ghent|gent|leuven|liège)\b/i,
  CZ: /\b(czechia|czech republic|prague|praha|brno|ostrava)\b/i,
  EE: /\b(estonia|tallinn|tartu)\b/i,
  RO: /\b(romania|bucharest|bucurești|cluj|iasi|iași|timișoara|timisoara)\b/i,
  GR: /\b(greece|athens|thessaloniki)\b/i,
  IL: /\b(israel|tel aviv|haifa|herzliya)\b/i,
  SA: /\b(saudi arabia|riyadh|jeddah|dammam|khobar)\b/i,
  QA: /\b(qatar|doha)\b/i,
  MY: /\b(malaysia|kuala lumpur|penang|cyberjaya|johor)\b/i,
  PH: /\b(philippines|manila|makati|cebu|taguig)\b/i,
  ID: /\b(indonesia|jakarta|bandung|surabaya)\b/i,
  HK: /\bhong kong\b/i,
  KR: /\b(south korea|korea|seoul|busan)\b/i,
  BR: /\b(brazil|brasil|são paulo|sao paulo|rio de janeiro|belo horizonte|curitiba)\b/i,
  MX: /\b(mexico|méxico|guadalajara|monterrey)\b/i,
  ZA: /\b(south africa|cape town|johannesburg|durban|pretoria)\b/i,
  IN: /\b(india|bengaluru|bangalore|hyderabad|pune|mumbai|chennai|gurgaon|gurugram|noida|delhi|kolkata|ahmedabad|kochi|jaipur|chandigarh|indore|coimbatore)\b/i,
};
const NOT_THERE = /massachusetts|,\s*ma\b|cambridge,? (ma|us|usa)|new london|london,? (on|ontario|ky|oh)|berlin,? (nh|ct|md|wi)|dublin,? (ca|oh|ga|va|california|ohio)|birmingham,? al|manchester,? (nh|ct)|stockholm,? (nj|wi)|perth,? (scotland|uk)|portland,? me/i;
/** ISO-2 country of a job location, or null when it says nothing (remote, blank). Checks the home country first. */
export function countryOf(location, home) {
  const loc = String(location || '');
  if (!loc.trim()) return null;
  const order = [home, ...Object.keys(LOC)].filter((c, i, a) => c && LOC[c] && a.indexOf(c) === i);
  for (const cc of order) if (LOC[cc].test(loc) && !(cc !== 'US' && cc !== 'CA' && NOT_THERE.test(loc))) return cc;
  return null;
}

// ---------- registers ----------
const get = async (url, type = 'text', ms = 120000) => {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return type === 'buffer' ? Buffer.from(await r.arrayBuffer()) : type === 'json' ? r.json() : r.text();
};
const decodeHtml = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ').trim();

/** Each register: what it means, whether sponsoring needs it (licence), and how to read it into [{name, meta}]. */
export const REGISTERS = {
  GB: {
    label: 'UK register of licensed sponsors', licence: true,
    async load() {
      const meta = await get('https://www.gov.uk/api/content/government/publications/register-of-licensed-sponsors-workers', 'json');
      const url = JSON.stringify(meta).match(/https:[^"]+Worker[^"]+\.csv/)?.[0];
      if (!url) throw new Error('register CSV link not found');
      const byName = new Map();
      for (const r of parseCsv(await get(url)).slice(1)) {
        if (!/Skilled Worker|Global Business Mobility|Scale-up/i.test(r[4] || '')) continue;
        const n = (r[0] || '').trim(); if (!n) continue;
        const e = byName.get(n) || { town: (r[1] || '').trim(), routes: new Set() };
        e.routes.add((r[4] || '').trim()); byName.set(n, e);
      }
      return [...byName].map(([name, e]) => ({ name, meta: [e.town, [...e.routes].join('/')].filter(Boolean).join(', ') }));
    },
  },
  NL: {
    label: 'IND recognised sponsors', licence: true,
    async load() {
      const html = await get('https://ind.nl/en/public-register-recognised-sponsors/public-register-regular-labour-and-highly-skilled-migrants');
      return [...html.matchAll(/<th scope="row">([^<]+)<\/th>\s*<td>(\d+)<\/td>/g)].map((m) => ({ name: decodeHtml(m[1]), meta: `KvK ${m[2]}` }));
    },
  },
  IE: {
    label: 'Irish employment permits issued (DETE)', licence: false,
    async load() {
      const permits = new Map();
      const y = new Date().getFullYear();
      for (const [year, url] of [[y, `https://enterprise.gov.ie/en/publications/publication-files/employment-permits-issued-to-companies-${y}.xlsx`], [y - 1, `https://enterprise.gov.ie/en/publications/publication-files/permits-issued-to-companies-${y - 1}.xlsx`], [y - 1, `https://enterprise.gov.ie/en/publications/publication-files/employment-permits-issued-to-companies-${y - 1}.xlsx`]]) {
        let rows;
        try { rows = xlsxRows(await get(url, 'buffer')); } catch { continue; }
        const head = rows.findIndex((r) => r.some((c) => /total/i.test(String(c || ''))) && r.some((c) => /permits/i.test(String(c || ''))));
        for (const r of rows.slice(head + 1)) {
          const name = String(r[0] || '').trim(); if (!name || /^total$/i.test(name)) continue;
          const e = permits.get(name) || {}; e[year] = (e[year] || 0) + (Number(r[r.length - 1]) || 0); permits.set(name, e);
        }
      }
      return [...permits].map(([name, e]) => ({ name, meta: Object.entries(e).map(([yr, n]) => `${n} permits in ${yr}`).join(', ') }));
    },
  },
  DK: {
    label: 'SIRI certified companies (fast track)', licence: false,
    async load() {
      const html = await get('https://www.nyidanmark.dk/en-GB/Words-and-concepts/SIRI/Certified-companies');
      const cells = [...html.matchAll(/<p class="bodycopy-small">([\s\S]*?)<\/p>/g)].map((m) => decodeHtml(m[1].replace(/<[^>]+>/g, '')));
      const out = [];
      for (let i = 0; i < cells.length - 1; i++) if (!/^\d+$/.test(cells[i]) && /^\d{8}$/.test(cells[i + 1])) { out.push({ name: cells[i], meta: `CVR ${cells[i + 1]}` }); i++; }
      return out;
    },
  },
  CA: {
    label: 'Canada positive LMIA employers (tech roles)', licence: false,
    async load() {
      let urls = [];
      try {
        const pkg = await get('https://open.canada.ca/data/api/action/package_show?id=90fed587-1364-4f33-a9ee-208181dc0b97', 'json');
        urls = pkg.result.resources.map((r) => r.url).filter((u) => /tfwp_\d{4}q\d_pos_en\.xlsx$/i.test(u)).sort().slice(-3);
      } catch { /* fall back to known files */ }
      if (!urls.length) urls = ['https://open.canada.ca/data/dataset/90fed587-1364-4f33-a9ee-208181dc0b97/resource/4ee7a4e0-ffc3-47af-94e7-30929d1eeb67/download/tfwp_2026q1_pos_en.xlsx', 'https://open.canada.ca/data/dataset/90fed587-1364-4f33-a9ee-208181dc0b97/resource/2b94f80d-fa27-4d2e-9b90-6f67fe69bf50/download/tfwp_2026q2_pos_en.xlsx'];
      const byName = new Map();
      for (const url of urls) {
        let rows; try { rows = xlsxRows(await get(url, 'buffer')); } catch { continue; }
        for (const r of rows) {
          if (!r?.[2] || !/^(2121|2122|2123|2124)/.test(String(r[4] || ''))) continue;
          const e = byName.get(r[2]) || { pos: 0, nocs: new Set() };
          e.pos += Number(r[7]) || 0; e.nocs.add(String(r[4]).slice(0, 5)); byName.set(r[2], e);
        }
      }
      return [...byName].map(([name, e]) => ({ name, meta: `${e.pos} approved tech positions (NOC ${[...e.nocs].join(',')})` }));
    },
  },
  US: {
    label: 'USCIS H-1B employers', licence: false,
    async load() {
      const csv = await get('https://www.uscis.gov/sites/default/files/document/data/h1b_datahubexport-2023.csv');
      const by = new Map();
      for (const ln of csv.split(/\r?\n/).slice(1)) {
        const m = ln.match(/^(\d{4}),("(?:[^"]|"")*"|[^,]*),(\d+),(\d+),(\d+),(\d+)/); if (!m) continue;
        const name = m[2].replace(/^"|"$/g, '').replace(/""/g, '"').trim(); if (!name) continue;
        by.set(name, (by.get(name) || 0) + Number(m[3]) + Number(m[5]));
      }
      return [...by].filter(([, n]) => n > 0).map(([name, n]) => ({ name, meta: `${n} H-1B approvals (FY2023)` }));
    },
  },
  PT: {
    label: 'IAPMEI Tech Visa certified companies', licence: false,
    async load() {
      const f = fileURLToPath(new URL('../data/pt-techvisa-companies.json', import.meta.url));
      return JSON.parse(readFileSync(f, 'utf8')).companies.map((name) => ({ name, meta: 'Tech Visa certified' }));
    },
  },
};

const loaded = new Map(); // cc -> { register, fetchedAt, size } | Promise
const cacheFile = (cc) => sharedPath(`registers/${cc}.json`);

/** The register for a country: from the weekly cache, else downloaded. Null when there is none or it failed. */
export async function register(cc, { refresh = false } = {}) {
  const def = REGISTERS[cc];
  if (!def) return null;
  if (!refresh && loaded.has(cc)) return loaded.get(cc);
  const p = (async () => {
    const f = cacheFile(cc);
    let entries = null; let fetchedAt = null;
    if (!refresh && existsSync(f)) {
      const c = JSON.parse(readFileSync(f, 'utf8'));
      if (Date.now() - Date.parse(c.fetchedAt) < WEEK) ({ entries, fetchedAt } = c);
    }
    if (!entries) {
      try {
        entries = await def.load();
        if (!entries.length) throw new Error('empty');
        fetchedAt = new Date().toISOString();
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, JSON.stringify({ fetchedAt, entries }));
        audit('sponsor_register_refreshed', { country: cc, size: entries.length });
      } catch (e) {
        if (existsSync(f)) ({ entries, fetchedAt } = JSON.parse(readFileSync(f, 'utf8'))); // stale beats nothing
        else { loaded.delete(cc); return { error: e.message, label: def.label }; }
      }
    }
    return { register: makeRegister(entries), size: entries.length, fetchedAt, label: def.label, licence: def.licence };
  })();
  loaded.set(cc, p);
  return p;
}

export function registerStatus() {
  return Object.entries(REGISTERS).map(([cc, d]) => {
    const f = cacheFile(cc);
    const c = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
    return { country: cc, label: d.label, licence: d.licence, size: c?.entries?.length || 0, fetchedAt: c?.fetchedAt || null };
  });
}

/**
 * Sponsorship evidence for one job. Returns { country, abroad, says, sentence, register, matched, verdict }.
 * verdict: 'ok' (evidence found or not needed), 'unclear' (abroad, no evidence either way), 'no' (cannot sponsor).
 */
export async function sponsorship(job, { home } = {}) {
  const cc = countryOf(job.location, home);
  const abroad = Boolean(cc && home && cc !== home);
  if (!abroad) return { country: cc, abroad: false, verdict: 'ok' };
  const text = visaText(`${job.title}\n${job.description}`);
  const r = await register(cc);
  const m = r?.register?.match(job.company) || null;
  const out = { country: cc, abroad, says: text.says, sentence: text.sentence, register: r?.label || null, matched: m ? { name: m.name, meta: m.meta, how: m.how } : null };
  if (text.says === 'no') return { ...out, verdict: 'no' };
  if (m || text.says === 'yes') return { ...out, verdict: 'ok' };
  if (r?.licence && r.register) return { ...out, verdict: 'no', reason: `not on the ${r.label}, and the posting does not offer sponsorship` };
  return { ...out, verdict: 'unclear' };
}

/** A short line for the fit judge and the UI. */
export function sponsorNote(s) {
  if (!s?.abroad) return '';
  const parts = [];
  if (s.matched) parts.push(`${s.matched.how === 'exact' ? 'Listed' : 'Probably listed'} on the ${s.register} as "${s.matched.name}"${s.matched.meta ? ` (${s.matched.meta})` : ''}`);
  else if (s.register) parts.push(`Not found on the ${s.register}`);
  if (s.says === 'yes') parts.push(`posting: "${s.sentence}"`);
  if (s.says === 'no') parts.push(`posting says: "${s.sentence}"`);
  return parts.join('; ');
}
