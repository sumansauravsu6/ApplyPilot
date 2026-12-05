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
 out.push({i,tag:e.tagName,type:e.type||e.getAttribute('role'),name:e.name||'',label:lab(e),group:(group||'').slice(0,160),own:(own||'').slice(0,80),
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
  const lab = shown.filter((e) => { const t = low(txt(e)); return t.includes(want) && t.length < want.length + 120; }).sort((a, b) => txt(a).length - txt(b).length)[0];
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
    if (type === 'tel' || type === 'number') { for (const ch of String(text)) { await this.s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await this.s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); await sleep(40); } }
    else await this.s.send('Input.insertText', { text: String(text) });
    await sleep(250);
  }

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
          const now = await this.read(f.i);
          report.push(`${String(now).length ? 'OK  ' : 'MISS'} "${q}" = ${String(now).slice(0, 60)}`);
        }
      } catch (e) { report.push(`ERR  "${q}" ${String(e.message || e).slice(0, 80)}`); }
    }
    return { fields: fields.length, report, todo };
  }

  /** The options of the dropdown that is open now (custom dropdowns render them only while open). */
  visibleOptions() {
    return this.eval(`(()=>{${DEEP}return [...new Set(all.filter(e=>(e.getAttribute&&/option/.test(e.getAttribute('role')||''))||/^(LI|SPL-SELECT-OPTION)$/.test(e.tagName)).filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0}).map(e=>e.textContent.replace(/\\s+/g,' ').trim()).filter(t=>t&&t.length<90))].slice(0,40)})()`);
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
    if (!options.length) { await this.s.send('Input.insertText', { text: String(option) }); await sleep(900); options = await this.eval(page(hpOptions)); }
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

  /** Human-style dropdown pick by the question's label: open, read its own list, click the option, verify. */
  async pickByLabel(label, option) {
    const fields = await this.fields();
    const f = fields.find((x) => x.label.toLowerCase().includes(label.toLowerCase())) || fields.find((x) => x.group.toLowerCase().includes(label.toLowerCase()));
    // No real field with that label: the question is drawn some other way, so work from the screen.
    if (!f) { const h = await this.humanPick(label, option); return { ...h, stillEmpty: await this.left() }; }
    if (f.tag === 'SELECT') {
      const want = bestOption(option, f.opts || []);
      const ok = want ? await this.setSelect(f.i, want) : false;
      return { status: ok ? 'picked' : 'no_match', value: await this.read(f.i), ...(!ok && { options: f.opts }), stillEmpty: await this.left() };
    }
    await this.click(await this.center(f.i)); await sleep(500);
    const shown = await this.visibleOptions().catch(() => []);
    const near = bestOption(option, shown) || option;
    let r = await this.pickOption(near);
    if (r === 'no_match') { await this.typeInto(f.i, option, f.type); await sleep(600); const typed = await this.visibleOptions().catch(() => []); r = await this.pickOption(bestOption(option, typed) || option); }
    if (r === 'no_match') {
      await this.escape();
      // The field the scan found may be a hidden stand-in; try the control on screen before giving up.
      const h = await this.humanPick(label, option);
      if (h.status === 'picked') return { ...h, stillEmpty: await this.left() };
      return { status: 'no_match', value: await this.read(f.i), options: shown.length ? shown : h.options || [], stillEmpty: await this.left() };
    }
    return { status: r, value: await this.read(f.i), stillEmpty: await this.left() };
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
    const f = fields.find((x) => x.label.toLowerCase().includes(label.toLowerCase()));
    if (!f) return { status: 'no_field', labels: fields.map((x) => x.label).filter(Boolean).slice(0, 30) };
    await this.typeInto(f.i, text, f.type);
    return { status: 'typed', value: String(await this.read(f.i)).slice(0, 200), stillEmpty: await this.left() };
  }
}
