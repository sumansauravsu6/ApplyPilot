import { resolve } from 'node:path';
// Quick fill: a model-free first pass over a job application form, after the user's own ats-fill.mjs.
// Each visible field's label is matched against rules built from the answer bank; matches are filled with real
// input events (click, select-all, type; real clicks for radios, checkboxes and listbox options) and read back.
// What is left (essays, unusual questions) goes to the agent, so slow model steps are spent only where needed.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Label regex → value, from the confirmed answers. First match wins, so specific rules come first. */
export function rulesFrom(profile) {
  const a = profile.answers || {};
  const name = (a.fullName || profile.facts?.name || '').trim();
  const [first, ...rest] = name.split(/\s+/);
  const r = [
    ['^(legal )?first ?name|^given name|^forename', first],
    ['^(legal )?last ?name|^surname|^family name', rest.join(' ')],
    ['^(full |legal |preferred )?name$|^your name', name],
    ['e-?mail', a.email],
    ['^phone|mobile|contact number|telephone', a.phone],
    ['^headline|current (job )?title|^title$|job title|current (role|position)', a.currentTitle],
    ['current (company|employer)|^company$|^employer|most recent (company|employer)', a.currentCompany],
    ['postal|zip|pin ?code', (a.address || '').match(/\b\d{5,6}\b/)?.[0]],
    ['^address|street', a.address],
    ['^city|current location|where are you (currently )?(based|located)|^location', [a.city, a.country].filter(Boolean).join(', ')],
    ['^country', a.country],
    ['linkedin', a.linkedin],
    ['github', a.github],
    ['portfolio|personal (web)?site|^website', a.portfolio],
    ['notice period', a.noticePeriod],
    ['earliest.*start|start date|when can you (start|join)', a.earliestStart || a.noticePeriod],
    ['years of (professional |relevant |total )?experience|how many years', a.yearsExperience],
    ['current.*(salary|ctc|compensation)', a.currentSalary],
    ['expect.*(salary|ctc|compensation)|(salary|compensation) expectation|desired (salary|pay)', a.expectedSalary],
    ['require.*sponsorship|need.*(visa|sponsor)', a.needsSponsorship],
    ['relocat', a.willingToRelocate],
    ['travel', a.willingToTravel],
    ['(highest )?(education|degree|qualification)', a.highestEducation],
    ['language', a.languages],
    ['how did you hear|^source|referr(al|ed) source', a.heardFrom],
    ['gender|^sex$', a.gender],
    ['race|ethnic', a.ethnicity],
    ['veteran', a.veteran],
    ['disabilit', a.disability],
    ['privacy|data processing|consent to.*(store|process)|i (have read and )?agree|terms', true],
  ];
  if (a.workAuthorization) {
    for (const c of String(a.workAuthorization).split(/[,;/]| and /i).map((x) => x.replace(/\(.*?\)/g, '').trim()).filter(Boolean)) {
      r.unshift([`authori[sz]ed to work in (the )?${esc(c)}|right to work in (the )?${esc(c)}|eligible to work in (the )?${esc(c)}`, 'Yes']);
    }
  }
  for (const x of profile.extraAnswers || []) r.unshift([`^${esc(x.question.trim().replace(/[?*:]+$/, '').slice(0, 60))}`, x.answer]);
  return r.filter(([, v]) => v !== undefined && v !== null && v !== '');
}

const DEEP = `const all=[];const walk=(r)=>{for(const x of r.querySelectorAll('*')){all.push(x);if(x.shadowRoot)walk(x.shadowRoot)}};walk(document);`;
const byIndex = (i) => `${DEEP}const e=all.find(e=>e.dataset&&e.dataset.af==='${i}');`;

// Visible fields (inputs, textareas, selects, comboboxes; open shadow roots too) with label, group and options.
const SCAN = `(()=>{${DEEP}
const vis=(e)=>{const r=e.getBoundingClientRect();return (r.width>0&&r.height>0)||e.type==='file'};
const txt=(e)=>(e&&(e.innerText||e.textContent)||'').replace(/\\s+/g,' ').trim();
const lab=(e)=>{let s='';if(e.id){const l=e.getRootNode().querySelector('label[for="'+CSS.escape(e.id)+'"]');if(l)s=txt(l)}
 if(!s&&e.getAttribute('aria-labelledby'))s=e.getAttribute('aria-labelledby').split(' ').map(i=>txt(e.getRootNode().getElementById(i))).join(' ');
 if(!s)s=e.getAttribute('aria-label')||'';if(!s){const l=e.closest('label');if(l)s=txt(l)}
 if(!s||/^(yes|no)$/i.test(s)){const f=e.closest('fieldset');if(f){const lg=f.querySelector('legend');if(lg)s=txt(lg)}}
 if(!s){let p=e.parentElement;for(let i=0;i<5&&p&&!s;i++,p=p.parentElement){const c=[...p.childNodes].map(n=>n.nodeType===3?n.textContent:(n.contains&&n.contains(e)?'':txt(n))).join(' ').trim();if(c&&c.length<300)s=c}}
 if(!s||s.length>110)s=(e.name&&!/^(QA_|input_)/.test(e.name)?e.name:'')||e.placeholder||s;return s.replace(/\\*|\\(required\\)/gi,'').trim().slice(0,160)};
const out=[];let i=0;
for(const e of all){if(!/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName)&&e.getAttribute('role')!=='combobox')continue;
 if(e.type==='hidden'||e.disabled||!vis(e)||e.type==='submit'||e.type==='button'||e.type==='password')continue;e.dataset.af=String(i);
 const req=e.required||e.getAttribute('aria-required')==='true'||/\\*/.test((e.closest('label,fieldset,div')||{}).innerText||'');
 let group='';if(e.type==='radio'||e.type==='checkbox'){const f=e.closest('fieldset,[role=radiogroup],[role=group]');group=f?(txt(f.querySelector('legend'))||(f.getAttribute('aria-labelledby')&&txt(e.getRootNode().getElementById(f.getAttribute('aria-labelledby'))))||''):'';
  if(!group||/^(yes|no)$/i.test(group)){let p=e.parentElement;for(let k=0;k<7&&p;k++,p=p.parentElement){const s=txt(p);const n=p.querySelectorAll('input[type=radio],input[type=checkbox]').length;if(n>=1&&s.length>25){group=s.split(/ (?=YES|Yes|NO|No)\\b/)[0];break}}}}
 const own=e.type==='radio'||e.type==='checkbox'?txt(e.closest('label'))||(e.id&&txt(e.getRootNode().querySelector('label[for="'+CSS.escape(e.id)+'"]')))||e.value:'';
 out.push({i,tag:e.tagName,type:e.type||e.getAttribute('role'),name:e.name||'',label:lab(e),dlg:!!e.closest('dialog[open],[role=dialog],[aria-modal=true],.oj-dialog,[class*=modal]'),group:(group||'').slice(0,160),own:(own||'').slice(0,80),
  value:e.type==='checkbox'||e.type==='radio'?e.checked:(e.type==='file'?[...e.files].map(f=>f.name).join():(e.value||'').slice(0,80)),req,
  inputKind:{step:e.step||null,pattern:e.pattern||null,min:e.min||null,max:e.max||null,maxLength:e.maxLength>0?e.maxLength:null},
  opts:e.tagName==='SELECT'?[...e.options].map(o=>o.text.trim()).slice(0,60):null});i++}
return out})()`;

// ---------- Human-style fallback ----------
// Some forms draw a question without a real field (a div that opens a list, buttons for Yes/No, a select hidden
// behind a styled box). The fallback works from what is on screen, as a person would: find the question's text,
// click the control next to it, read the options that appear, click the right one, check the answer is shown.
// These run inside the page (passed with toString), so they are plain functions with no closure.
function hpLocate({ label, option }) {
  const all = []; const walk = (r) => { for (const x of r.querySelectorAll('*')) { all.push(x); if (x.shadowRoot) walk(x.shadowRoot); } }; walk(document);
  const vis = (e) => { const r = e.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) return false; const cs = getComputedStyle(e); return cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const txt = (e) => (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim();
  const low = (s) => String(s).toLowerCase();
  const want = low(label).replace(/[*?:]+$/, '').trim();
  const shown = all.filter((e) => !/^(SCRIPT|STYLE|HTML|BODY|HEAD|OPTION|NOSCRIPT)$/.test(e.tagName) && vis(e));
  // Same text: the innermost element is the label (its container holds the control too, which must not hide it).
  const lab = shown.filter((e) => { const t = low(txt(e)); return t.includes(want) && t.length < want.length + 120; }).sort((a, b) => txt(a).length - txt(b).length || (a.contains(b) ? 1 : b.contains(a) ? -1 : 0))[0];
  if (!lab) return { status: 'no_field' };
  const CTRL = 'select,textarea,input:not([type=hidden]):not([type=radio]):not([type=checkbox]):not([type=file]),[role=combobox],[role=listbox],[aria-haspopup],button,[role=button],[tabindex="0"],[class*=select],[class*=Select],[class*=dropdown],[class*=Dropdown]';
  const o = low(option).trim();
  let box = lab; let ctrl = null; let choice = null;
  for (let k = 0; k < 6 && box && !ctrl && !choice; k++) {
    // Yes/No as buttons or styled radios: the option itself is on the page beside the question.
    choice = [...box.querySelectorAll('button,[role=radio],[role=option],[role=button],label,li,span,div,input[type=radio],input[type=checkbox]')]
      .filter((e) => vis(e) && !e.contains(lab)).find((e) => low(txt(e) || e.value || e.getAttribute('aria-label') || '').trim() === o) || null;
    if (!choice) ctrl = [...box.querySelectorAll(CTRL)].filter(vis).find((e) => !e.contains(lab) && !lab.contains(e)) || null;
    if (!choice && !ctrl) box = box.parentElement;
  }
  const el = choice || ctrl;
  if (!el) return { status: 'no_control', question: txt(lab).slice(0, 120) };
  if (el.tagName === 'SELECT') {
    const pick = [...el.options].find((x) => low(x.text.trim()) === o) || [...el.options].find((x) => low(x.text).includes(o));
    if (!pick) return { status: 'no_match', question: txt(lab).slice(0, 120), options: [...el.options].map((x) => x.text.trim()).filter(Boolean).slice(0, 60) };
    el.value = pick.value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    return { status: 'picked', question: txt(lab).slice(0, 120), value: pick.text.trim() };
  }
  el.scrollIntoView({ block: 'center' });
  // A plain text box: typing, not choosing (clicking it would open no list).
  // Buttons beside the question (Yes / No): those are the choices; reading them must not click one.
  const btnLike = (e) => /^(BUTTON|LABEL)$/.test(e.tagName) || /^(button|radio|option)$/.test(e.getAttribute('role') || '');
  const choices = !choice && ctrl && btnLike(ctrl) ? [...box.querySelectorAll('button,[role=radio],[role=option],[role=button]')].filter((e) => vis(e) && !e.contains(lab)).map((e) => txt(e) || e.getAttribute('aria-label') || '').filter(Boolean) : null;
  const free = !choice && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !el.getAttribute('role') && !el.getAttribute('aria-haspopup') && !el.getAttribute('list') && !el.getAttribute('aria-autocomplete') && !/select|dropdown|combo|autocomplete|typeahead/i.test(String(el.className) + ' ' + String(el.parentElement && el.parentElement.className))));
  window.__afSeen = new WeakSet(shown);
  window.__afBox = box;
  window.__afCtrl = el;
  const r = el.getBoundingClientRect();
  return { status: choice ? 'option_here' : 'control', free, choices, at: [r.x + Math.min(r.width / 2, 40), r.y + r.height / 2], question: txt(lab).slice(0, 120) };
}

function hpOptions() {
  const all = []; const walk = (r) => { for (const x of r.querySelectorAll('*')) { all.push(x); if (x.shadowRoot) walk(x.shadowRoot); } }; walk(document);
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (e) => (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim();
  const seen = window.__afSeen || new WeakSet();
  const isOpt = (e) => /option|menuitem/.test(e.getAttribute('role') || '') || /^(LI|SPL-SELECT-OPTION)$/.test(e.tagName);
  const shown = all.filter(vis);
  // What appeared after the click is the list; prefer real options, else the new leaf texts.
  let opts = shown.filter((e) => isOpt(e) && !seen.has(e));
  if (!opts.length) opts = shown.filter((e) => !seen.has(e) && !/^(SCRIPT|STYLE|INPUT|TEXTAREA|SVG|PATH)$/i.test(e.tagName) && txt(e) && txt(e).length < 90 && ![...e.children].some((c) => vis(c) && txt(c)));
  if (!opts.length) opts = shown.filter((e) => isOpt(e) && (e.closest('[role=listbox],[role=menu]')));
  // A list that was already open (nothing new appeared): the short texts in the question's own box, minus the
  // question and the control.
  const box = window.__afBox; const ctrl = window.__afCtrl;
  if (!opts.length && box) opts = [...box.querySelectorAll('*')].filter((e) => vis(e) && txt(e) && txt(e).length < 90 && ![...e.children].some((c) => vis(c) && txt(c)) && !(ctrl && (ctrl.contains(e) || e.contains(ctrl))) && !/[*?:]$/.test(txt(e)) && !/^(SCRIPT|STYLE|INPUT|TEXTAREA)$/.test(e.tagName));
  window.__afOpts = opts;
  return [...new Set(opts.map(txt))].filter(Boolean).slice(0, 300);
}

function hpOptionAt(text) {
  const txt = (e) => (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim();
  const e = (window.__afOpts || []).find((x) => txt(x) === text);
  if (!e) return null;
  e.scrollIntoView({ block: 'nearest' });
  const r = e.getBoundingClientRect();
  return [r.x + r.width / 2, r.y + r.height / 2];
}

function hpShows(text) {
  const low = (s) => String(s || '').toLowerCase();
  const c = window.__afCtrl; const box = window.__afBox;
  const vals = [c && c.value, c && c.innerText, box && box.innerText, c && c.checked === true ? text : ''].map(low);
  return vals.some((v) => v.includes(low(text)));
}

const page = (fn, arg) => `(${fn.toString()})(${arg === undefined ? '' : JSON.stringify(arg)})`;
const flat = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** The listed option that best matches what the person means ("He/Him" ~ "he / him", "India" ~ "India (+91)"). */
export function bestOption(want, list) {
  const w = flat(want);
  if (!w) return null;
  const by = (f) => list.find((o) => f(flat(o)));
  const hit = by((o) => o === w) || by((o) => o.startsWith(w)) || by((o) => o.includes(w)) || by((o) => o.length > 1 && w.includes(o));
  if (hit) return hit;
  const words = new Set(w.split(' ').filter((x) => x.length > 1));
  let best = null; let score = 0;
  for (const o of list) { const s = flat(o).split(' ').filter((x) => words.has(x)).length; if (s > score) { best = o; score = s; } }
  return best;
}

/**
 * The field a person means by `label`: an exact label beats one that starts with it, which beats one that merely
 * contains it, and short labels beat long ones (a label read from a whole page section contains every word on it:
 * "Degree" once matched First Name that way, and "Bachelor" was typed there). Fields in an open dialog come first.
 */
export function findField(fields, label) {
  const w = flat(label);
  if (!w) return null;
  const word = new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
  const rank = (f) => {
    const l = flat(f.label); const g = flat(f.group);
    const r = l === w ? 0 : l.startsWith(w) ? 1 : word.test(l) ? 2 : l.includes(w) ? 3 : g.includes(w) ? 4 : 9;
    return r < 9 && l.length > w.length + 60 ? r + 3 : r;
  };
  const hits = fields.map((f) => ({ f, r: rank(f) })).filter((x) => x.r < 9);
  if (!hits.length) return null;
  const inDialog = hits.some((x) => x.f.dlg);
  return hits.filter((x) => !inDialog || x.f.dlg).sort((a, b) => a.r - b.r || a.f.label.length - b.f.label.length)[0].f;
}

// The list a dropdown or type-ahead opened: the one the control points at (aria-controls / aria-owns /
// aria-activedescendant), else options that appeared since the click; never a step indicator, pagination or menu.
function popupOptions(i) {
  const all = []; const walk = (r) => { for (const x of r.querySelectorAll('*')) { all.push(x); if (x.shadowRoot) walk(x.shadowRoot); } }; walk(document);
  const e = all.find((x) => x.dataset && x.dataset.af === String(i));
  const vis = (x) => { const r = x.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) return false; const cs = getComputedStyle(x); return cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const txt = (x) => (x.innerText || x.textContent || '').replace(/\s+/g, ' ').trim();
  const junk = (x) => x.closest('nav,[role=navigation],[role=tablist],header,footer,[class*=pagination],[class*=Pagination],[class*=train],[class*=Train],[class*=stepper],[class*=Stepper],[class*=breadcrumb],[class*=progress]');
  const isOpt = (x) => /option|menuitem/.test(x.getAttribute('role') || '') || /^(LI|SPL-SELECT-OPTION)$/.test(x.tagName) || /listbox-result(?!s)|select-option|dropdown-item|autocomplete-item|suggestion/i.test(String(x.className));
  const leafy = (list) => list.filter((x) => !list.some((y) => y !== x && x.contains(y)));
  const lists = [];
  for (let n = e, k = 0; n && k < 4; n = n.parentElement, k++) {
    for (const a of ['aria-controls', 'aria-owns']) {
      for (const id of String((n.getAttribute && n.getAttribute(a)) || '').split(/\s+/).filter(Boolean)) {
        const l = (n.getRootNode().getElementById && n.getRootNode().getElementById(id)) || document.getElementById(id);
        if (l) lists.push(l);
      }
    }
  }
  const act = e && e.getAttribute('aria-activedescendant');
  if (act) { const a = document.getElementById(act); const l = a && a.closest('[role=listbox],ul,ol'); if (l) lists.push(l); }
  let opts = leafy(lists.flatMap((l) => [...l.querySelectorAll('*')].filter((x) => isOpt(x) && vis(x))));
  const seen = window.__afSeen || new WeakSet();
  if (!opts.length) opts = leafy(all.filter((x) => isOpt(x) && vis(x) && !seen.has(x) && !junk(x)));
  if (!opts.length) opts = leafy(all.filter((x) => isOpt(x) && vis(x) && x.closest('[role=listbox],[class*=listbox],[class*=dropdown],[class*=menu-list],[class*=autocomplete]') && !junk(x)));
  opts = opts.filter((x) => txt(x) && txt(x).length < 120 && !/^(no (results|matches)|loading|searching)/i.test(txt(x)));
  window.__afOpts = opts;
  return [...new Set(opts.map(txt))].slice(0, 60);
}
// Remembers what is on screen before a control is clicked, so the list that opens is told apart from the page.
function markSeen(i) {
  const all = []; const walk = (r) => { for (const x of r.querySelectorAll('*')) { all.push(x); if (x.shadowRoot) walk(x.shadowRoot); } }; walk(document);
  window.__afSeen = new WeakSet(all.filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0; }));
  const e = all.find((x) => x.dataset && x.dataset.af === String(i));
  window.__afCtrl = e || null;
  window.__afBox = e ? (e.closest('[class*=field],[class*=Field],[class*=form-group]') || e.parentElement) : null;
  return Boolean(e);
}

// Containers whose list items are never a dropdown's options (an Oracle step indicator once posed as one).
const NOT_A_LIST = 'nav,[role=navigation],[role=tablist],header,footer,[class*=pagination],[class*=Pagination],[class*=train],[class*=Train],[class*=stepper],[class*=Stepper],[class*=breadcrumb],[class*=progress]';
// A text box that really is a dropdown or type-ahead (it opens a list).
function isListLike(i) {
  const all = []; const walk = (r) => { for (const x of r.querySelectorAll('*')) { all.push(x); if (x.shadowRoot) walk(x.shadowRoot); } }; walk(document);
  const e = all.find((x) => x.dataset && x.dataset.af === String(i));
  if (!e) return false;
  return Boolean(e.getAttribute('aria-haspopup') || e.getAttribute('aria-autocomplete') || e.getAttribute('aria-controls') || e.getAttribute('list') || e.readOnly && /select|dropdown|combo|picker/i.test(String(e.className) + String(e.parentElement && e.parentElement.className)));
}
// Where to click a field's label (or the styled box standing in for it).
function labelAt(i) {
  const all = []; const walk = (r) => { for (const x of r.querySelectorAll('*')) { all.push(x); if (x.shadowRoot) walk(x.shadowRoot); } }; walk(document);
  const e = all.find((x) => x.dataset && x.dataset.af === String(i));
  const l = e && ((e.id && e.getRootNode().querySelector(`label[for="${CSS.escape(e.id)}"]`)) || e.closest('label'));
  if (!l) return null;
  l.scrollIntoView({ block: 'center' });
  const r = l.getBoundingClientRect();
  return r.width > 0 ? [r.x + Math.min(r.width / 2, 30), r.y + r.height / 2] : null;
}
/** A date as the forms in the person's countries usually want it, the given form first. */
export function dateForms(v) {
  const s = String(v).trim();
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/) || null;
  const d = m ? { y: m[1], mo: m[2].padStart(2, '0'), da: m[3].padStart(2, '0') } : (() => { const t = Date.parse(s); if (Number.isNaN(t)) return null; const x = new Date(t); return { y: String(x.getFullYear()), mo: String(x.getMonth() + 1).padStart(2, '0'), da: String(x.getDate()).padStart(2, '0') }; })();
  if (!d) return [s];
  return [...new Set([s, `${d.da}/${d.mo}/${d.y}`, `${d.mo}/${d.da}/${d.y}`, `${d.y}-${d.mo}-${d.da}`, `${d.da}-${d.mo}-${d.y}`])];
}

const jitter = (a, b) => a + Math.floor(Math.random() * (b - a));
const vkOf = (ch) => { const c = ch.toUpperCase(); return /^[A-Z0-9]$/.test(c) ? c.charCodeAt(0) : ch === ' ' ? 32 : 0; };
const KEYS = { Enter: [13, '\r'], Tab: [9], Escape: [27], ArrowDown: [40], ArrowUp: [38], Backspace: [8] };

export class QuickFill {
  constructor(page) { this.page = page; this.s = page.s; }
  eval(expr) { return this.page.e.evaluate(this.s, expr, { isolated: false }); }
  async click([x, y]) {
    await this.s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const type of ['mousePressed', 'mouseReleased']) await this.s.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
  center(i) { return this.eval(`(()=>{${byIndex(i)}e.scrollIntoView({block:'center'});const b=(e.type==='radio'||e.type==='checkbox')&&e.getBoundingClientRect().width<2&&e.closest('label')?e.closest('label'):e;const r=b.getBoundingClientRect();return [r.x+Math.min(r.width/2,20),r.y+r.height/2]})()`); }
  read(i) { return this.eval(`(()=>{${byIndex(i)}return e.type==='checkbox'||e.type==='radio'?e.checked:(e.type==='file'?[...e.files].map(f=>f.name).join():e.value)})()`); }
  fields() { return this.eval(SCAN); }

  /** Cookie banners overlay forms and swallow real clicks. */
  async dismissCookies() {
    const ck = await this.eval(`(()=>{const b=[...document.querySelectorAll('button,a')].filter(b=>b.offsetParent&&/^(accept all( cookies)?|accept|allow all|i agree|got it|ok)$/i.test((b.innerText||'').trim()));const c=b.find(x=>/cookie|consent|privacy/i.test((x.closest('[class*=cookie],[id*=cookie],[class*=consent],[id*=consent],[role=dialog],[class*=banner]')||{}).innerText||''));if(!c)return null;const r=c.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
    if (ck) { await this.click(ck); await sleep(1000); }
    return Boolean(ck);
  }

  async typeInto(i, text, type) {
    await this.click(await this.center(i)); await sleep(150);
    await this.s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65, commands: ['selectAll'] });
    await this.s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', modifiers: 2 });
    await this.s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    await this.s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace' });
    await this.keys(text);
    await sleep(250);
  }

  /**
   * Types like a person: one key at a time (keydown, keypress, input, keyup) with small pauses. Type-aheads that
   * search on key events (Oracle HCM, select2 and many ATS widgets) see nothing when text is pasted in one go, so
   * no suggestions ever appear. Long text (a cover note) is pasted, as a person would.
   */
  async keys(text) {
    const t = String(text);
    if (t.length > 80) { await this.s.send('Input.insertText', { text: t }); return; }
    for (const ch of t) {
      const vk = vkOf(ch);
      await this.s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch, ...(vk && { windowsVirtualKeyCode: vk }) });
      await this.s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, ...(vk && { windowsVirtualKeyCode: vk }) });
      await sleep(jitter(35, 110));
    }
  }
  async key(name) {
    const [vk, text] = KEYS[name] || [0];
    await this.s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: vk, ...(text && { text }) });
    await this.s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: vk });
  }
  /** The list the control at field i opened, waiting up to `ms` for one that loads from the server. */
  async listFor(i, ms = 2500) {
    const end = Date.now() + ms;
    for (;;) {
      const o = await this.eval(page(popupOptions, i)).catch(() => []);
      if (o.length || Date.now() > end) return o;
      await sleep(300);
    }
  }
  async clickListed(text) { const at = await this.eval(page(hpOptionAt, text)); if (!at) return false; await this.click(at); await sleep(500); return true; }

  /** Clicks the visible listbox option whose text matches (exact, then prefix, then contains). Skips if already selected. */
  async pickOption(want) {
    const p = await this.eval(`(()=>{${DEEP}const w=${JSON.stringify(String(want).toLowerCase())};const o=all.filter(e=>(e.getAttribute&&/option/.test(e.getAttribute('role')||''))||/^(LI|SPL-SELECT-OPTION)$/.test(e.tagName)).filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0});const t=(e)=>e.textContent.trim().toLowerCase();const f=o.find(e=>t(e)===w)||o.find(e=>t(e).startsWith(w))||o.find(e=>t(e).includes(w));if(!f)return null;if(f.getAttribute('aria-selected')==='true')return 'already';f.scrollIntoView({block:'nearest'});const r=f.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
    if (p === 'already') return 'already_selected';
    if (p) { await this.click(p); await sleep(400); return 'picked'; }
    return 'no_match';
  }

  async setSelect(i, val) {
    return this.eval(`(()=>{${byIndex(i)}const w=${JSON.stringify(String(val).toLowerCase())};const o=[...e.options].find(o=>o.text.trim().toLowerCase()===w)||[...e.options].find(o=>o.text.trim().toLowerCase().startsWith(w))||[...e.options].find(o=>o.text.trim().toLowerCase().includes(w));if(!o)return false;e.value=o.value;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  }

  async upload(i, file) {
    const { result } = await this.s.send('Runtime.evaluate', { expression: `(()=>{${byIndex(i)}return e})()` });
    await this.s.send('DOM.setFileInputFiles', { files: [resolve(file)], objectId: result.objectId });
    await this.eval(`(()=>{${byIndex(i)}e.dispatchEvent(new Event('change',{bubbles:true}));return 1})()`);
    await sleep(2500);
  }

  /** One pass: fills what the rules cover, returns a line per field and the required questions still open. */
  async run({ rules, resume }) {
    await this.dismissCookies();
    const fields = await this.fields();
    const rule = (label) => rules.find(([re]) => { try { return new RegExp(re, 'i').test(label); } catch { return false; } });
    const done = new Set(); const report = []; const todo = [];
    for (const f of fields) {
      const key = f.type === 'radio' ? `radio:${f.name || f.group}` : `f${f.i}`;
      if (done.has(key)) continue;
      const q = (f.type === 'radio' || f.type === 'checkbox') && f.group ? f.group : f.label;
      try {
        if (f.type === 'file') {
          const fl = `${f.label} ${f.name}`;
          if (resume && !done.has('resume') && !f.value && (/resume|cv\b|curriculum/i.test(fl) || !/cover|photo|avatar|image|picture|transcript/i.test(fl))) {
            await this.upload(f.i, resume); done.add('resume'); report.push(`OK   resume uploaded (${await this.read(f.i)})`);
          } else if (f.req && !f.value) todo.push({ question: fl, type: 'file' });
          continue;
        }
        const r = rule(q) || (f.type === 'checkbox' ? rule(f.own) : null);
        if (!r) { if (f.req && (f.value === '' || f.value === false)) todo.push({ question: q, type: f.type, options: f.opts?.slice(0, 15), inputKind: f.inputKind }); continue; }
        const val = r[1];
        if (f.tag === 'SELECT') {
          const ok = await this.setSelect(f.i, val);
          report.push(`${ok ? 'OK  ' : 'MISS'} "${q}" = ${await this.read(f.i)}`);
          if (!ok && f.req) todo.push({ question: q, type: 'select', options: f.opts?.slice(0, 15), wanted: String(val) });
        } else if (f.type === 'radio') {
          done.add(key);
          const sib = fields.filter((g) => g.type === 'radio' && (g.name || g.group) === (f.name || f.group));
          const w = String(val).toLowerCase();
          const target = sib.find((g) => g.own.toLowerCase() === w) || sib.find((g) => g.own.toLowerCase().startsWith(w));
          if (!target) { report.push(`MISS radio "${q}" want=${val} have=${sib.map((g) => g.own).join('/')}`); todo.push({ question: q, type: 'radio', options: sib.map((g) => g.own), wanted: String(val) }); continue; }
          if (!(await this.read(target.i))) await this.click(await this.center(target.i));
          await sleep(300);
          report.push(`${(await this.read(target.i)) ? 'OK  ' : 'MISS'} "${q}" = ${target.own}`);
        } else if (f.type === 'checkbox') {
          if (val === true && !(await this.read(f.i))) await this.click(await this.center(f.i));
          report.push(`${(await this.read(f.i)) === (val === true) ? 'OK  ' : 'MISS'} [x] "${(f.own || q).slice(0, 70)}"`);
        } else {
          if (f.value && String(f.value).trim()) { report.push(`KEPT "${q}" = ${String(f.value).slice(0, 60)}`); continue; }
          // Whole numbers only when the field says so (an integer field silently rejected "1.33" once).
          const v = f.type === 'number' && !f.inputKind?.step && /^\d+\.\d+$/.test(String(val)) ? String(Math.floor(Number(val))) : val;
          await this.typeInto(f.i, v, f.type);
          if (f.type === 'combobox' || (await this.eval(`!!document.querySelector('[role=listbox] [role=option]')`))) await this.pickOption(v);
          let now = await this.read(f.i);
          // Did not take: do it by hand once, like a person (click, clear, type key by key, Tab; or open the list).
          if (!String(now).length) {
            const h = await this.fillLikeHuman(f.label || q, v).catch(() => null);
            now = await this.read(f.i);
            if (String(now).length && h) report.push(`HAND "${q}" (${h.how || (h.tried || []).at(-1) || 'by hand'})`);
          }
          report.push(`${String(now).length ? 'OK  ' : 'MISS'} "${q}" = ${String(now).slice(0, 60)}`);
        }
      } catch (e) { report.push(`ERR  "${q}" ${String(e.message || e).slice(0, 80)}`); }
    }
    return { fields: fields.length, report, todo };
  }

  /** The options of the dropdown that is open now (custom dropdowns render them only while open). */
  visibleOptions() {
    return this.eval(`(()=>{${DEEP}return [...new Set(all.filter(e=>(e.getAttribute&&/option/.test(e.getAttribute('role')||''))||/^(LI|SPL-SELECT-OPTION)$/.test(e.tagName)).filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0}).filter(e=>!e.closest(${JSON.stringify(NOT_A_LIST)})).map(e=>e.textContent.replace(/\\s+/g,' ').trim()).filter(t=>t&&t.length<90))].slice(0,40)})()`);
  }

  /**
   * The person's way, for any field that did not take a value: scroll to it, click it with the mouse, clear it,
   * type the answer key by key, press Tab so the site checks it, and read it back. A checkbox or radio that will not
   * tick is clicked on its label; a dropdown goes through pickByLabel's open / type / ArrowDown routine; a date that
   * is refused is typed again in the other common formats. Returns what was done, so the log says why it stopped.
   */
  async fillLikeHuman(label, value) {
    const fields = await this.fields();
    const f = findField(fields, label);
    if (!f) { const h = await this.humanPick(label, String(value)); return { ...h, stillEmpty: await this.left() }; }
    const steps = [];
    const v = String(value);
    if (f.tag === 'SELECT' || f.type === 'combobox' || f.type === 'select-one' || (await this.eval(page(isListLike, f.i)).catch(() => false))) {
      const r = await this.pickByLabel(f.label, v); return { ...r, how: r.how || 'dropdown routine' };
    }
    if (f.type === 'checkbox' || f.type === 'radio') {
      const want = !/^(no|false|0|off)$/i.test(v);
      if (Boolean(await this.read(f.i)) !== want) { await this.click(await this.center(f.i)); await sleep(300); steps.push('clicked the box'); }
      if (Boolean(await this.read(f.i)) !== want) { const at = await this.eval(page(labelAt, f.i)); if (at) { await this.click(at); await sleep(300); steps.push('clicked its label'); } }
      return { status: Boolean(await this.read(f.i)) === want ? 'filled' : 'not_kept', field: f.label, tried: steps, stillEmpty: await this.left() };
    }
    const tries = f.type === 'date' || /date|dd\/|mm\/|yyyy/i.test(f.label) ? dateForms(v) : [v];
    for (const t of tries) {
      await this.eval(`(()=>{${byIndex(f.i)}e.scrollIntoView({block:'center'});return 1})()`); await sleep(jitter(150, 300));
      await this.typeInto(f.i, t, f.type); steps.push(`clicked and typed "${t}"`);
      await this.key('Tab'); await sleep(400);
      const now = String(await this.read(f.i) ?? '');
      if (now.trim()) return { status: 'filled', field: f.label, value: now.slice(0, 80), tried: steps, stillEmpty: await this.left() };
      // Some boxes take keys only after a click on their label (a styled overlay sits on top of the input).
      const at = await this.eval(page(labelAt, f.i)).catch(() => null);
      if (at) { await this.click(at); await sleep(200); await this.keys(t); await this.key('Tab'); await sleep(400); steps.push('clicked the label and typed again'); }
      if (String(await this.read(f.i) ?? '').trim()) return { status: 'filled', field: f.label, value: String(await this.read(f.i)).slice(0, 80), tried: steps, stillEmpty: await this.left() };
    }
    return { status: 'not_kept', field: f.label, tried: steps, stillEmpty: await this.left() };
  }

  /**
   * Required fields still empty, with their options where known. Returned after every action, so the agent sees
   * what is left without spending a step on read_fields after each pick (a long form ran out of steps that way).
   */
  async left() {
    const fields = await this.fields();
    const groups = new Map();
    for (const f of fields.filter((x) => x.req)) {
      if (f.type === 'radio' || f.type === 'checkbox') {
        const k = f.group || f.label; const g = groups.get(k) || { label: k, type: f.type, options: [], done: false };
        g.options.push(f.own); g.done ||= f.value === true; groups.set(k, g);
      } else if (!String(f.value ?? '').trim()) groups.set(`${f.i}`, { label: f.label || f.name, type: f.tag === 'SELECT' ? 'select' : f.type, ...(f.opts && { options: f.opts.slice(0, 25) }), done: false });
    }
    return [...groups.values()].filter((g) => !g.done).map(({ done, ...g }) => g).slice(0, 25);
  }

  async escape() { await this.s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }).catch(() => {}); }

  /**
   * Like a person, from what is on screen: find the question, click the control beside it, read the options that
   * appear, click the closest one to `option`, then check the answer shows. For questions with no real field.
   */
  async humanPick(label, option) {
    const loc = await this.eval(page(hpLocate, { label, option }));
    if (!loc || loc.status === 'no_field' || loc.status === 'no_control' || loc.status === 'picked' || loc.status === 'no_match') return { ...loc, how: 'on-screen' };
    await this.click(loc.at); await sleep(300);
    if (loc.status === 'option_here') return { status: (await this.eval(page(hpShows, option))) ? 'picked' : 'clicked', question: loc.question, how: 'on-screen' };
    await sleep(400);
    let options = await this.eval(page(hpOptions));
    // A type-ahead shows nothing until you type.
    if (!options.length) { await this.keys(String(option).split(/[\s,(/-]+/)[0] || option); await sleep(1200); options = await this.eval(page(hpOptions)); }
    const pick = bestOption(option, options);
    if (!pick) { await this.escape(); return { status: 'no_match', question: loc.question, options, how: 'on-screen' }; }
    const at = await this.eval(page(hpOptionAt, pick));
    if (at) await this.click(at);
    else { await this.s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); }
    await sleep(500);
    const ok = await this.eval(page(hpShows, pick));
    return { status: ok ? 'picked' : 'not_shown', chose: pick, question: loc.question, how: 'on-screen', ...(!ok && { options }) };
  }

  /**
   * The choices the form offers for a question, as the site shows them (a select's options, a radio group, or the
   * list a custom dropdown opens, which is read and closed again). Empty for a free-text question.
   */
  async optionsFor(label) {
    const clean = (list) => [...new Set((list || []).map((o) => String(o).trim()).filter((o) => o && !/^(select|choose|please (select|choose)|--|—|-)\b|^\.\.\.$/i.test(o)))].slice(0, 300);
    const low = String(label).toLowerCase().replace(/[*?:]+$/, '').trim();
    const like = (s) => { const x = String(s || '').toLowerCase().trim(); return x.length > 3 && (x.includes(low) || low.includes(x)); };
    const fields = await this.fields();
    const radios = fields.filter((g) => (g.type === 'radio' || g.type === 'checkbox') && like(g.group));
    if (radios.length > 1) return clean(radios.map((g) => g.own));
    const f = fields.find((x) => like(x.label));
    if (f?.opts?.length) return clean(f.opts);
    const loc = await this.eval(page(hpLocate, { label, option: '\u0000' })).catch(() => null);
    if (loc?.options) return clean(loc.options);
    if (loc?.choices?.length > 1) return clean(loc.choices);
    if (loc?.status !== 'control' || loc.free || loc.choices) return [];
    await this.click(loc.at); await sleep(700);
    const opts = await this.eval(page(hpOptions)).catch(() => []);
    await this.escape();
    await this.eval('document.activeElement && document.activeElement.blur && document.activeElement.blur()').catch(() => {});
    return clean(opts);
  }

  /**
   * Human-style dropdown pick by the question's label, the way a person handles a stubborn list: click the field
   * and look at the list that opens; if the option isn't there, type its first letters key by key and wait for the
   * suggestions; if still nothing, press ArrowDown to open it. Then click the option (or walk to it with ArrowDown
   * and press Enter when clicks don't take) and check the field shows it. `tried` says what was done, for the log.
   */
  async pickByLabel(label, option) {
    const fields = await this.fields();
    const f = findField(fields, label);
    // No real field with that label: the question is drawn some other way, so work from the screen.
    if (!f) { const h = await this.humanPick(label, option); return { ...h, stillEmpty: await this.left() }; }
    if (f.tag === 'SELECT') {
      const want = bestOption(option, f.opts || []);
      const ok = want ? await this.setSelect(f.i, want) : false;
      return { status: ok ? 'picked' : 'no_match', value: await this.read(f.i), ...(!ok && { options: f.opts }), stillEmpty: await this.left() };
    }
    const tried = [];
    const done = async (how) => ({ status: 'picked', how, field: f.label, value: String(await this.read(f.i)).slice(0, 80), stillEmpty: await this.left() });
    const shows = async (want) => {
      const v = flat(await this.read(f.i));
      return (Boolean(v) && v.includes(flat(want).split(' ')[0])) || Boolean(await this.eval(page(hpShows, want)).catch(() => false));
    };
    const choose = async (opts, how) => {
      const pick = bestOption(option, opts);
      if (!pick) return null;
      if ((await this.clickListed(pick)) && (await shows(pick))) return done(how);
      // Listed, but a click does not take: walk to it with the keyboard and press Enter.
      const idx = opts.indexOf(pick);
      await this.click(await this.center(f.i)); await sleep(300);
      if (!(await this.listFor(f.i, 800)).length) await this.key('ArrowDown');
      for (let k = 0; k <= idx; k++) { await this.key('ArrowDown'); await sleep(jitter(60, 140)); }
      await this.key('Enter'); await sleep(500);
      return (await shows(pick)) ? done(`${how}, chosen with the keyboard`) : null;
    };
    // 1. Open it with a real click and read its own list.
    await this.eval(page(markSeen, f.i));
    await this.click(await this.center(f.i)); await sleep(jitter(400, 700));
    let opts = await this.listFor(f.i, 1200); tried.push(`clicked the field: ${opts.length} options`);
    let r = await choose(opts, 'clicked the field and picked from its list'); if (r) return r;
    // 2. Type the first letters key by key, then the whole answer, waiting for suggestions (often fetched).
    for (const typed of [...new Set([String(option).split(/[\s,(/-]+/)[0], String(option)])].filter((x) => x && x.length >= 2)) {
      await this.typeInto(f.i, typed, f.type);
      opts = await this.listFor(f.i, 3000); tried.push(`typed "${typed}": ${opts.length} suggestions`);
      r = await choose(opts, `typed "${typed}" and picked a suggestion`); if (r) return r;
    }
    // 3. Some lists open only from the keyboard.
    await this.key('ArrowDown'); await sleep(700);
    opts = await this.listFor(f.i, 1500); tried.push(`ArrowDown: ${opts.length} options`);
    r = await choose(opts, 'opened it with ArrowDown'); if (r) return r;
    await this.escape();
    // 4. The field the scan found may be a hidden stand-in; try the control on screen before giving up.
    const h = await this.humanPick(label, option);
    if (h.status === 'picked') return { ...h, stillEmpty: await this.left() };
    return { status: 'no_match', field: f.label, value: await this.read(f.i), options: opts.length ? opts : h.options || [], tried, stillEmpty: await this.left() };
  }

  /** Radio by question text: clicks the input itself (it overlays the styled circle), never toggles off. */
  async chooseRadio(question, option) {
    const fields = await this.fields();
    const sib = fields.filter((g) => g.type === 'radio' && g.group.toLowerCase().includes(question.toLowerCase()));
    // Yes/No drawn as buttons or styled boxes: click the option beside the question on screen.
    if (!sib.length) { const h = await this.humanPick(question, option); return { ...h, stillEmpty: await this.left() }; }
    const w = option.toLowerCase();
    const best = bestOption(option, sib.map((g) => g.own));
    const t = sib.find((g) => g.own.toLowerCase() === w) || sib.find((g) => g.own.toLowerCase().startsWith(w)) || sib.find((g) => g.own === best);
    if (!t) return { status: 'no_match', options: sib.map((g) => g.own), stillEmpty: await this.left() };
    if (await this.read(t.i)) return { status: 'already_selected', stillEmpty: await this.left() };
    await this.click(await this.center(t.i)); await sleep(300);
    return { status: (await this.read(t.i)) ? 'picked' : 'not_kept', stillEmpty: await this.left() };
  }

  /** Types into the field whose label contains `label`, with real keystrokes. */
  async typeByLabel(label, text) {
    const fields = await this.fields();
    const f = findField(fields, label);
    if (!f) return { status: 'no_field', labels: fields.map((x) => x.label).filter(Boolean).slice(0, 30) };
    await this.typeInto(f.i, text, f.type);
    return { status: 'typed', field: f.label, value: String(await this.read(f.i)).slice(0, 200), stillEmpty: await this.left() };
  }
}
