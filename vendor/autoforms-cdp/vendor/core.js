// Turns the forms on the current page into agent-callable tools (JSON Schema in, DOM actions out).
(() => {
  if (globalThis.FormTools) return;

  const FIELD_SELECTOR = 'input, select, textarea, [contenteditable=""], [contenteditable="true"]';
  const BUTTON_SELECTOR = 'button, input[type="submit"], input[type="button"], input[type="image"], [role="button"]';
  const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
  const MESSAGE_SELECTOR = '[role="alert"], [role="status"], [aria-live="assertive"], [aria-live="polite"], .error, .errors, .error-message, .invalid-feedback, .alert, .notification, .toast, .success, .flash, #flash, [role="dialog"], dialog[open]';
  const CLICKABLE_SELECTOR = 'a[href], button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], input[type="submit"], input[type="button"], summary';
  const SKIP_INPUT_TYPES = new Set(['hidden', 'submit', 'button', 'image', 'reset', 'file']);
  const SUBMIT_WORDS = /\b(submit|send|sign ?(in|up)|log ?in|register|search|save|continue|next|apply|go|create|book|pay|order|subscribe|confirm|join|get started|find|update|post|reserve|checkout|request)\b/i;
  const GENERIC_BUTTON = /^(submit|go|ok|send|continue|next|save|apply|confirm)$/i;
  const CANCEL_WORDS = /\b(close|cancel|clear|reset|dismiss|back|esc)\b/i;
  // Composer side-buttons (attach, voice, emoji, menus): actions next to a field, never its submit.
  const SIDE_ACTION_WORDS = /\b(attach\w*|add (files?|photos?|images?|media)|upload|files? and more|dictat\w*|voice|microphone|mic|record|emoji|gif|sticker|camera|photo|image|more options|menu|settings|copy|clipboard|expand( code)?|collapse|show code|edit (code|in \w+)|theme|dark mode|light mode)\b/i;
  const isSideAction = (b) => SIDE_ACTION_WORDS.test(buttonLabel(b)) || b.hasAttribute('aria-haspopup') || b.hasAttribute('aria-expanded');
  const SENSITIVE_AUTOCOMPLETE = /\b(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp(-month|-year)?)\b/i;
  const SENSITIVE_TEXT = /(passw(or)?d|passcode|\bpwd\b|\botp\b|one.?time code|verification code|\bcvv\b|\bcvc\b|\bcsc\b|security code|card.?(number|num|no)\b|\bcc.?num|\bssn\b|social security|\bpin\b(?!\s*-?\s*code))/i;

  // Time of the last DOM change anywhere in the document, so waits can tell a quiet page at once.
  let lastChange = performance.now();
  new MutationObserver(() => { lastChange = performance.now(); })
    .observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });

  // ---------- text helpers ----------

  const clean = (s, max = 120) => {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim().replace(/[\s:*]+$/, '').trim();
    return t.length > max ? t.slice(0, max - 1) + '…' : t;
  };

  const humanize = (s) => clean(String(s ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.[\]]+/g, ' '));

  const slug = (s, max = 40) =>
    String(s ?? '').normalize('NFKD').replace(/[^\w\s-]/g, '').trim().toLowerCase()
      .replace(/[\s-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, max).replace(/_$/, '');

  const unique = (base, used) => {
    let name = base, i = 2;
    while (used.has(name)) name = `${base}_${i++}`;
    used.add(name);
    return name;
  };

  function textOf(node, max) {
    if (!node) return '';
    const clone = node.cloneNode(true);
    clone.querySelectorAll?.('input, select, textarea, script, style, [aria-hidden="true"]').forEach((n) => n.remove());
    return clean(clone.textContent, max);
  }

  // ---------- DOM traversal that crosses open shadow roots (web components) ----------

  const parentOf = (n) => n.parentElement || (n.parentNode instanceof ShadowRoot ? n.parentNode.host : null);

  function deepAll(root, selector) {
    const out = [];
    const visit = (r) => {
      out.push(...r.querySelectorAll(selector));
      for (const el of r.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
    };
    if (root.shadowRoot) visit(root.shadowRoot);
    visit(root);
    return out;
  }

  function deepContains(ancestor, node) {
    for (let n = node; n; n = parentOf(n)) if (n === ancestor) return true;
    return false;
  }

  const byId = (id, ctx) => ctx?.getRootNode?.().getElementById?.(id) || document.getElementById(id);

  const idsText = (ids, ctx) =>
    ids ? clean(ids.split(/\s+/).map((id) => textOf(byId(id, ctx))).filter(Boolean).join(' ')) : '';

  // ---------- visibility ----------

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('[aria-hidden="true"], [inert]')) return false;
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  }

  // Enhanced selects (select2, Chosen, Selectize, Tom Select, Choices.js) hide the real <select>
  // (aria-hidden, 1×1 px) and draw their own widget beside it. The <select> is still the field: it
  // holds the options and the value the page reads; the widget's own inputs are not fields.
  const ENHANCED_WIDGET = '.select2-container, .select2, .chosen-container, .selectize-control, .ts-wrapper, .choices';
  function enhancedWidget(el) {
    if (el.tagName !== 'SELECT') return null;
    const sib = el.nextElementSibling;
    if (sib?.matches(ENHANCED_WIDGET)) return sib;
    const wrap = el.parentElement?.closest('.choices, .ts-wrapper');
    return wrap || null;
  }
  const insideEnhancedWidget = (el) => el.tagName !== 'SELECT' && Boolean(el.closest(ENHANCED_WIDGET));

  // Custom-styled checkboxes/radios are often hidden behind a visible label.
  const isChoiceVisible = (el) =>
    isVisible(el) || Array.from(el.labels || []).some(isVisible) || isVisible(el.closest('label'));

  // ---------- field discovery ----------

  const inputType = (el) => {
    if (el.tagName === 'INPUT') return (el.getAttribute('type') || 'text').toLowerCase();
    if (el.tagName === 'SELECT') return el.multiple ? 'select-multiple' : 'select';
    if (el.tagName === 'TEXTAREA') return 'textarea';
    return 'editable';
  };

  function isField(el) {
    const type = inputType(el);
    if (insideEnhancedWidget(el)) return false;
    const widget = enhancedWidget(el);
    if (widget) return !el.disabled && isVisible(widget);
    if (type === 'editable') {
      if (el.parentElement?.closest('[contenteditable=""], [contenteditable="true"]')) return false;
      if (el.getAttribute('aria-disabled') === 'true' || el.getAttribute('aria-readonly') === 'true') return false;
      return isVisible(el);
    }
    if (SKIP_INPUT_TYPES.has(type) || el.disabled || el.readOnly) return false;
    // Checkbox-hack menu toggles announce themselves as buttons/popups; they are UI, not data.
    if (type === 'checkbox' && (el.getAttribute('role') === 'button' || el.hasAttribute('aria-haspopup') || el.hasAttribute('aria-expanded'))) return false;
    // Checkboxes in navigation menus expand sections and pick themes; they are site UI, not data.
    if ((type === 'checkbox' || type === 'radio') && el.closest('nav, [role="navigation"], [role="menu"], [role="menubar"]')) return false;
    return type === 'checkbox' || type === 'radio' ? isChoiceVisible(el) : isVisible(el);
  }

  // Text right after a checkbox/radio, e.g. `<input type="checkbox"> Male`.
  function followingText(el) {
    for (let n = el.nextSibling; n; n = n.nextSibling) {
      if (n.nodeType === Node.TEXT_NODE) {
        const t = clean(n.textContent);
        if (t) return t.length <= 60 ? t : '';
        continue;
      }
      if (n.nodeType !== Node.ELEMENT_NODE || n.matches(FIELD_SELECTOR) || n.querySelector(FIELD_SELECTOR) || n.tagName === 'BR') return '';
      const t = textOf(n);
      return t.length <= 60 ? t : '';
    }
    return '';
  }

  // aria-labels like "checkbox" or "Radio button" name the control type, not the field.
  const GENERIC_ARIA = /^(check ?box|radio( ?button)?|input|text( ?(field|input|box))?|field|textbox|select|dropdown|button)$/i;
  const ariaLabel = (el) => {
    const t = clean(el.getAttribute('aria-label'));
    return GENERIC_ARIA.test(t) ? '' : t;
  };

  // Label text sitting just before a field (e.g. in a separate grid column), never a section heading.
  function precedingText(el) {
    let node = el;
    for (let depth = 0; depth < 7 && node; depth++) {
      for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
        if (sib.matches(FIELD_SELECTOR) || sib.querySelector(FIELD_SELECTOR)) return '';
        if (sib.matches(HEADING_SELECTOR) || sib.querySelector(HEADING_SELECTOR)) return '';
        const t = textOf(sib);
        if (t && t.length <= 60) return t;
      }
      const parent = parentOf(node);
      if (!parent || parent === document.body || deepAll(parent, FIELD_SELECTOR).length > 1) break;
      node = parent;
    }
    return '';
  }

  // Placeholders like "name@example.com" or "mm/dd/yyyy" are examples/formats, not labels.
  const isExamplePlaceholder = (ph) =>
    /@|^(e\.?g\.?|ex\.?|example)\b|^[\d\s()+\-./:]+$/i.test(ph) || /^(dd|mm|yy|yyyy|hh)([\s/.\-:]+(dd|mm|yy|yyyy|hh))+$/i.test(ph);

  // Labels are frozen per element: widgets show their selected value where the placeholder was,
  // and parameter keys must not change between get_page_tools and call_page_tool.
  const labelCache = new WeakMap();
  const cached = (el, compute) => {
    if (!labelCache.has(el)) labelCache.set(el, compute());
    return labelCache.get(el);
  };

  function labelOf(el) {
    return cached(el, () => computeLabel(el));
  }

  function computeLabel(el) {
    const ph = clean(el.getAttribute('placeholder'));
    const choice = el.type === 'checkbox' || el.type === 'radio';
    const candidates = [
      () => clean(el.getAttribute('toolparamdescription')),
      () => idsText(el.getAttribute('aria-labelledby'), el),
      () => ariaLabel(el),
      () => clean(Array.from(el.labels || []).map((l) => textOf(l)).filter(Boolean).join(' ')),
      () => textOf(el.closest('label')),
      () => (choice ? followingText(el) : ''),
      () => (ph && !isExamplePlaceholder(ph) ? ph : ''),
      () => precedingText(el),
      () => clean(el.getAttribute('title')),
      () => idsText(el.getAttribute('aria-describedby'), el),
      () => ph,
      () => clean(el.getAttribute('aria-label')),
      () => humanize(el.getAttribute('name') || el.id),
    ];
    for (const get of candidates) {
      const t = get();
      if (t) return t;
    }
    return '';
  }

  const choiceLabel = (el) =>
    clean(Array.from(el.labels || []).map((l) => textOf(l)).filter(Boolean).join(' ')) ||
    textOf(el.closest('label')) || ariaLabel(el) || followingText(el) || humanize(el.value);

  const groupLabel = (els) => cached(els[0], () => computeGroupLabel(els));

  function computeGroupLabel(els) {
    const first = els[0];
    const fieldset = first.closest('fieldset');
    if (fieldset && els.every((e) => fieldset.contains(e))) {
      const legend = fieldset.querySelector(':scope > legend');
      if (legend) return textOf(legend);
    }
    const group = first.closest('[role="radiogroup"], [role="group"]');
    if (group) {
      const t = idsText(group.getAttribute('aria-labelledby'), group) || clean(group.getAttribute('aria-label'));
      if (t) return t;
    }
    let common = parentOf(first);
    while (common && !els.every((e) => deepContains(common, e))) common = parentOf(common);
    return (common && precedingText(common)) || humanize(first.name) || choiceLabel(first);
  }

  // ARIA comboboxes (react-select, MUI, Headless UI…) plus jQuery UI autocomplete, which has no ARIA role.
  const isCombobox = (el) =>
    el.tagName === 'INPUT' &&
    (el.getAttribute('role') === 'combobox' || /^(list|both)$/.test(el.getAttribute('aria-autocomplete') || '') || el.classList.contains('ui-autocomplete-input'));

  // Textareas styled as one-line boxes (Reddit's search, chat inputs) submit on Enter like inputs do.
  const isSingleLineTextarea = (el) =>
    el.tagName === 'TEXTAREA' &&
    (el.rows === 1 || /^(search|go|send|done|enter)$/i.test(el.getAttribute('enterkeyhint') || '') ||
      /^(searchbox|combobox)$/.test(el.getAttribute('role') || ''));

  // Search boxes with suggestions take free text: type and submit, don't force a suggestion.
  // Judged by what the user sees, not internal names: a location picker named "location-search" or
  // inside a search bar still needs its suggestion picked.
  const isSearchField = (el) =>
    el.type === 'search' ||
    /\bsearch\b/i.test(`${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''} ${labelOf(el)}`);

  // "Select a country…", "----------", "Open this select menu": placeholder options, not choices.
  const isPlaceholderOption = (o, index) =>
    o.value === '' || /^[-–—_.\s]*$/.test(o.textContent) ||
    (index === 0 && /^(select|choose|pick|please|open this)\b/i.test(clean(o.textContent)));

  function isSensitive(el, label) {
    if (inputType(el) === 'password') return true;
    if (SENSITIVE_AUTOCOMPLETE.test(el.getAttribute('autocomplete') || '')) return true;
    return SENSITIVE_TEXT.test([label, el.getAttribute('name'), el.id].join(' '));
  }

  const isRequired = (el) => el.required || el.getAttribute('aria-required') === 'true';

  function withOptionNames(options) {
    const counts = new Map();
    options.forEach((o) => counts.set(o.label, (counts.get(o.label) || 0) + 1));
    return options.map((o) => ({ ...o, name: !o.label ? o.value : counts.get(o.label) > 1 ? `${o.label} (${o.value})` : o.label }));
  }

  function buildParams(fields) {
    const params = [];
    const usedKeys = new Set();
    const grouped = new Set();

    for (const [i, el] of fields.entries()) {
      if (grouped.has(el)) continue;
      const type = inputType(el);
      let param;

      const sameName = (t) => fields.filter((f) => inputType(f) === t && el.name && f.name === el.name);
      // Radios without a name are still meant as one choice when they sit next to each other.
      const namelessRun = () => {
        const run = [];
        for (let j = i; j < fields.length && inputType(fields[j]) === 'radio' && !fields[j].name; j++) run.push(fields[j]);
        return run;
      };
      if (type === 'radio' || (type === 'checkbox' && sameName('checkbox').length > 1)) {
        const els = el.name ? sameName(type) : namelessRun();
        els.forEach((e) => grouped.add(e));
        const options = withOptionNames(els.map((r) => ({ label: choiceLabel(r), value: r.value, el: r })));
        param = { kind: type === 'radio' ? 'radio' : 'checkbox-group', els, options, label: groupLabel(els), required: els.some(isRequired) };
      } else if (type === 'select' || type === 'select-multiple') {
        const options = withOptionNames(
          Array.from(el.options).filter((o, idx) => !o.disabled && !isPlaceholderOption(o, idx)).map((o) => ({ label: clean(o.label || o.textContent), value: o.value, el: o })),
        );
        param = { kind: type, els: [el], options, label: labelOf(el) || (enhancedWidget(el) ? nearestHeading(el) : ''), required: isRequired(el) };
      } else if (isCombobox(el) && !isSearchField(el)) {
        param = { kind: 'combobox', els: [el], label: comboLabel(el), required: isRequired(el) };
      } else {
        param = { kind: type === 'checkbox' ? 'checkbox' : type, els: [el], label: labelOf(el), required: isRequired(el) };
      }
      const ph = clean(el.getAttribute('placeholder'));
      if (ph && isExamplePlaceholder(ph) && ph !== param.label) param.example = ph;

      param.sensitive = param.els.some((e) => isSensitive(e, param.label));
      param.key = unique(slug(param.label) || slug(el.getAttribute('name') || el.id) || `field_${params.length + 1}`, usedKeys);
      param.schema = schemaFor(param);
      params.push(param);
    }
    return params;
  }

  // Text boxes driven by a date picker accept one format, usually unstated. Say which, when the page
  // reveals it: an explicit attribute or placeholder, else the default of a known picker library.
  function textDateFormat(el) {
    const explicit = el.getAttribute('data-date-format') || el.getAttribute('data-format') ||
      (/\b(dd|mm|yyyy|yy)\b/i.test(el.placeholder || '') ? el.placeholder : '');
    if (explicit) return explicit.toUpperCase();
    const words = `${el.name} ${el.id} ${el.className} ${el.getAttribute('aria-label') || ''} ${labelOf(el)}`;
    if (!/date|dob|birth|datepicker/i.test(words)) return '';
    const libs = [...document.scripts].map((s) => s.src).join(' ');
    if (/bootstrap-datepicker/i.test(libs) || el.classList.contains('hasDatepicker')) return 'MM/DD/YYYY';
    return '';
  }

  function schemaFor(p) {
    const el = p.els[0];
    const s = { description: p.label };
    const hint = (h) => { s.description = p.label ? `${p.label} (${h})` : h; };
    switch (p.kind) {
      case 'radio':
      case 'select':
        s.type = 'string';
        s.enum = p.options.map((o) => o.name);
        break;
      case 'select-multiple':
      case 'checkbox-group':
        s.type = 'array';
        s.items = { type: 'string', enum: p.options.map((o) => o.name) };
        s.uniqueItems = true;
        break;
      case 'checkbox':
        s.type = 'boolean';
        break;
      case 'combobox':
        s.anyOf = [{ type: 'string' }, { type: 'array', items: { type: 'string' } }];
        hint('type-ahead: picks the matching suggestion; pass a list for multi-select');
        break;
      case 'number':
      case 'range': {
        // A number input with no step only accepts whole numbers (default step is 1).
        const step = el.getAttribute('step');
        const integer = step === null || step === '' || (step !== 'any' && Number.isInteger(Number(step)));
        s.type = integer ? 'integer' : 'number';
        if (integer) hint('whole number');
        if (el.min !== '' && !isNaN(el.min)) s.minimum = Number(el.min);
        if (el.max !== '' && !isNaN(el.max)) s.maximum = Number(el.max);
        break;
      }
      default:
        s.type = 'string';
        if (p.kind === 'email') s.format = 'email';
        if (p.kind === 'url') s.format = 'uri';
        if (p.kind === 'date') { s.format = 'date'; hint('YYYY-MM-DD'); }
        if (p.kind === 'datetime-local') hint('YYYY-MM-DDTHH:MM');
        if (p.kind === 'time') hint('HH:MM');
        if (p.kind === 'month') hint('YYYY-MM');
        if (p.kind === 'color') hint('#rrggbb');
        if (p.kind === 'text') { const f = textDateFormat(el); if (f) hint(`date typed as text, format ${f}`); }
        if (el.maxLength > 0) s.maxLength = el.maxLength;
        if (el.minLength > 0) s.minLength = el.minLength;
        if (el.pattern) s.pattern = `^(?:${el.pattern})$`;
    }
    if (p.example) s.description += ` (e.g. ${p.example})`;
    return s;
  }

  // ---------- grouping fields into tools ----------

  // Outside <form>s, a fieldset or an ARIA form/search/dialog region is a form boundary; otherwise
  // the nearest ancestor holding a button.
  function containerFor(el, cache) {
    for (let n = parentOf(el); n && n !== document.body && n !== document.documentElement; n = parentOf(n)) {
      if (n.matches('fieldset, [role="form"], [role="search"], [role="dialog"], dialog')) return n;
      if (!cache.has(n)) cache.set(n, deepAll(n, BUTTON_SELECTOR).some((b) => !b.closest('form') && isVisible(b)));
      if (cache.get(n)) return n;
    }
    return document.body;
  }

  const buttonLabel = (b) =>
    clean(b.getAttribute('aria-label')) || idsText(b.getAttribute('aria-labelledby'), b) || textOf(b) ||
    clean(b.value) || clean(b.getAttribute('title')) || clean(b.getAttribute('alt'));

  function findSubmit(container, fields) {
    const isForm = container.tagName === 'FORM';
    let candidates = deepAll(container, BUTTON_SELECTOR);
    if (isForm && container.id) candidates.push(...document.querySelectorAll(`[form="${CSS.escape(container.id)}"]`));
    candidates = candidates.filter(
      (b) => b.matches(BUTTON_SELECTOR) && !b.disabled && !b.matches('[type="reset"]') && (isForm || !b.closest('form')) &&
        !CANCEL_WORDS.test(buttonLabel(b)) && isVisible(b),
    );
    const submitty = (b) => SUBMIT_WORDS.test(buttonLabel(b));
    if (isForm) {
      const explicit = candidates.filter((b) => b.matches('button[type="submit"], button:not([type]), input[type="submit"], input[type="image"]'));
      const pick = explicit.find((b) => buttonLabel(b) && !b.matches('[type="image"]')) || explicit.find((b) => buttonLabel(b)) || explicit[0];
      if (pick) return pick;
    }
    // JS-driven forms use type="button": prefer one that reads like a submit, else the one after the last field.
    const last = fields[fields.length - 1];
    const after = candidates.filter((b) => last.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const plain = (b) => !isSideAction(b);
    // Without a <form>, the submit sits next to the fields, not in a header or footer far away
    // ("Book a Demo" in the site's top bar is not this form's button).
    const top = (enhancedWidget(fields[0]) || fields[0]).getBoundingClientRect().top;
    const bottom = (enhancedWidget(last) || last).getBoundingClientRect().bottom;
    // Site chrome (header, navigation, footer) only submits fields that live in it, like a header search.
    const CHROME = 'header, nav, footer, [role="banner"], [role="navigation"], [role="contentinfo"]';
    const chromeOk = (b) => !b.closest(CHROME) || Boolean(fields[0].closest(CHROME));
    const near = (b) => { const r = b.getBoundingClientRect(); return chromeOk(b) && r.top >= top - 80 && r.top <= bottom + 400; };
    return after.find((b) => submitty(b) && near(b)) || candidates.find((b) => submitty(b) && near(b)) || after.find((b) => plain(b) && near(b)) || null;
  }

  function headingFor(container) {
    const own = idsText(container.getAttribute('aria-labelledby'), container) || clean(container.getAttribute('aria-label'));
    if (own) return own;
    const legend = container.tagName === 'FIELDSET' && container.querySelector(':scope > legend');
    if (legend) return textOf(legend);
    const inner = deepAll(container, HEADING_SELECTOR).find(isVisible);
    if (inner) return textOf(inner);
    // Look at headings just before the form, but never outside a dialog or web component it lives in.
    for (let n = container, depth = 0; n && n !== document.body && depth < 4; n = n.parentElement, depth++) {
      if (n !== container && n.matches('dialog, [role="dialog"]')) break;
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) {
        const h = s.matches(HEADING_SELECTOR) ? s : Array.from(s.querySelectorAll(HEADING_SELECTOR)).pop();
        if (h && isVisible(h)) return textOf(h);
        if (s.querySelector(FIELD_SELECTOR)) break;
      }
    }
    return '';
  }

  function scanTools() {
    const cache = new Map();
    const groups = new Map();
    for (const el of deepAll(document, FIELD_SELECTOR)) {
      if (!isField(el)) continue;
      const container = el.form || containerFor(el, cache);
      if (!groups.has(container)) groups.set(container, []);
      groups.get(container).push(el);
    }

    const usedNames = new Set();
    const tools = [];
    for (const [container, fields] of groups) {
      const isForm = container.tagName === 'FORM';
      const params = buildParams(fields);
      const submitEl = findSubmit(container, fields);
      const buttonText = submitEl ? buttonLabel(submitEl) : '';
      const heading = headingFor(container);
      const nativeName = isForm ? clean(container.getAttribute('toolname')) : '';
      const nativeDescription = isForm ? clean(container.getAttribute('tooldescription'), 500) : '';
      const base =
        nativeName ||
        slug(buttonText && !GENERIC_BUTTON.test(buttonText) ? buttonText : '') ||
        slug(heading) ||
        slug(container.getAttribute('aria-label')) ||
        slug(buttonText) ||
        slug(container.getAttribute('name') || container.id) ||
        slug(params[0]?.label) ||
        `form_${tools.length + 1}`;
      // Without a button, text fields submit on Enter (search boxes, command palettes); radio-only
      // settings groups (theme pickers etc.) apply on change and are never submitted.
      const CHOICE_KINDS = new Set(['radio', 'checkbox', 'checkbox-group', 'select', 'select-multiple']);
      const multiLine = (p) => p.kind === 'editable' || (p.kind === 'textarea' && !isSingleLineTextarea(p.els[0]));
      const enterField = [...params].reverse().find((p) => !CHOICE_KINDS.has(p.kind) && !multiLine(p) && !p.sensitive)?.els[0];
      const submitMode = submitEl ? 'click' : enterField ? (isForm ? 'form' : 'enter') : null;
      const canSubmit = Boolean(submitMode);
      // Lone checkboxes outside any form with nothing to submit are UI toggles, not data entry.
      if (!isForm && !canSubmit && params.every((p) => p.kind === 'checkbox')) continue;
      const name = unique(base, usedNames);
      const sensitive = params.filter((p) => p.sensitive).map((p) => p.label || p.key);

      let description = nativeDescription ||
        `${canSubmit ? 'Fill in and submit' : 'Fill in'} the "${heading || buttonText || name}" form on this page.` +
        (buttonText ? ` Submits by clicking "${buttonText}".` : submitMode ? ' Submits by pressing Enter.' : ' Changes apply immediately; there is no submit step.');
      if (sensitive.length) description += ` Sensitive fields (${sensitive.join(', ')}) are not exposed to agents; the user must type them in the browser.`;

      const visibleParams = params.filter((p) => !p.sensitive);
      const inputSchema = {
        type: 'object',
        properties: Object.fromEntries(visibleParams.map((p) => [p.key, p.schema])),
        required: visibleParams.filter((p) => p.required && isEmpty(p)).map((p) => p.key),
        additionalProperties: false,
      };

      tools.push({ name, description, inputSchema, container, submitEl, submitMode, enterField, buttonText, canSubmit, params, sensitive, native: Boolean(nativeName) });
    }
    return tools;
  }

  // ---------- reading and writing values ----------

  function isEmpty(p) {
    const el = p.els[0];
    switch (p.kind) {
      case 'checkbox': return !el.checked;
      case 'radio': case 'checkbox-group': return !p.els.some((e) => e.checked);
      case 'select-multiple': return el.selectedOptions.length === 0;
      case 'editable': return !el.textContent.trim();
      default: return !String(el.value ?? '').trim();
    }
  }

  function currentValue(p) {
    const el = p.els[0];
    switch (p.kind) {
      case 'checkbox': return el.checked;
      case 'radio': return p.options.find((o) => o.el.checked)?.name;
      case 'checkbox-group': return p.options.filter((o) => o.el.checked).map((o) => o.name);
      case 'select': return p.options.find((o) => o.value === el.value)?.name;
      case 'select-multiple': return p.options.filter((o) => o.el.selected).map((o) => o.name);
      case 'editable': return el.textContent.trim();
      default: return el.value;
    }
  }

  function matchOption(p, v) {
    const want = String(v).trim().toLowerCase();
    return p.options.find((o) => o.name.toLowerCase() === want) ||
      p.options.find((o) => o.value.toLowerCase() === want) ||
      p.options.find((o) => o.label.toLowerCase() === want);
  }

  function coerce(p, v) {
    const allowed = () => p.options.map((o) => o.name).join(', ');
    switch (p.kind) {
      case 'checkbox':
        if (typeof v === 'boolean') return { value: v };
        if (/^(true|false)$/i.test(String(v))) return { value: /^true$/i.test(String(v)) };
        return { error: 'expected true or false' };
      case 'radio':
      case 'select': {
        const o = matchOption(p, v);
        return o ? { value: o } : { error: `"${v}" is not an option. Allowed: ${allowed()}` };
      }
      case 'checkbox-group':
      case 'select-multiple': {
        const list = Array.isArray(v) ? v : [v];
        const found = list.map((x) => matchOption(p, x));
        const bad = list.filter((_, i) => !found[i]);
        return bad.length ? { error: `not options: ${bad.join(', ')}. Allowed: ${allowed()}` } : { value: found };
      }
      case 'number':
      case 'range': {
        const n = Number(v);
        if (v === '' || !Number.isFinite(n)) return { error: 'expected a number' };
        if (p.schema.type === 'integer' && !Number.isInteger(n)) return { error: 'expected a whole number (this field does not accept decimals)' };
        if (p.schema.minimum !== undefined && n < p.schema.minimum) return { error: `must be >= ${p.schema.minimum}` };
        if (p.schema.maximum !== undefined && n > p.schema.maximum) return { error: `must be <= ${p.schema.maximum}` };
        return { value: String(n) };
      }
      case 'combobox': {
        const list = Array.isArray(v) ? v : [v];
        if (!list.length || list.some((x) => x === null || typeof x === 'object')) return { error: 'expected text or a list of text' };
        return { value: list.map(String) };
      }
      default:
        if (v !== null && typeof v === 'object') return { error: 'expected text' };
        return { value: String(v) };
    }
  }

  function valueSetter(el) {
    for (let proto = Object.getPrototypeOf(el); proto; proto = Object.getPrototypeOf(proto)) {
      const d = Object.getOwnPropertyDescriptor(proto, 'value');
      if (d?.set) return d.set;
    }
    return null;
  }

  // Sets the value via the prototype setter so framework value trackers (React etc.) see a real change.
  function setValue(el, value, { blur = true } = {}) {
    el.focus?.();
    valueSetter(el).call(el, value);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
    if (!blur) return;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    // Escape closes popups typing opened (date pickers, autocompletes), but would also close a modal form.
    if (el.tagName === 'INPUT' && (el.getAttribute('aria-expanded') === 'true' || !el.closest('[role="dialog"], dialog'))) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, composed: true }));
    }
    el.blur?.();
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function pressEnter(el) {
    el.focus();
    // composed: like real key events, reach listeners outside the web component the field lives in.
    const init = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
    for (const type of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(type, init));
  }

  const OPTION_SELECTOR = '[role="option"], [id*="-option-"], .ui-menu-item-wrapper';
  const listIdsOf = (el) => [el.getAttribute('aria-controls'), el.getAttribute('aria-owns')].filter(Boolean).join(' ').split(/\s+/).filter(Boolean);

  // Options of this field only. A field that names its list waits for that list: falling back to the
  // whole page would read another dropdown's options (a location list left open) and pick from them.
  function suggestionsFor(el) {
    const listIds = listIdsOf(el);
    if (listIds.length) {
      return listIds.map((id) => byId(id, el)).filter(Boolean).flatMap((r) => deepAll(r, OPTION_SELECTOR)).filter(isVisible);
    }
    // No declared list: any visible options, except those inside lists that other fields own.
    const owned = new Set(deepAll(document, '[aria-controls], [aria-owns]').filter((o) => o !== el).flatMap(listIdsOf));
    return deepAll(document, OPTION_SELECTOR).filter((o) => isVisible(o) && ![...owned].some((id) => byId(id, o)?.contains(o)));
  }

  const optionLabel = (o) => clean(o.getAttribute('title') || textOf(o), 200);
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Exact first, then prefix, then whole words: "No" must never pick "I prefer not to answer".
  function bestOption(options, value) {
    const w = value.trim().toLowerCase();
    const word = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(w)}($|[^\\p{L}\\p{N}])`, 'u');
    const label = (o) => optionLabel(o).toLowerCase();
    return options.find((o) => label(o) === w) || options.find((o) => label(o).startsWith(w)) || options.find((o) => word.test(label(o)));
  }
  const isSelectedOption = (o) => o.getAttribute('aria-selected') === 'true' || o.getAttribute('aria-checked') === 'true';

  // Some widgets only react to a click on the option's text, and to the whole pointer sequence.
  function clickLikeUser(target) {
    const wanted = clean(target.textContent).toLowerCase();
    let inner = target;
    for (let child = inner.firstElementChild; child; child = inner.firstElementChild) {
      const only = [...inner.children].filter((c) => clean(c.textContent).toLowerCase() === wanted);
      if (only.length !== 1) break;
      inner = only[0];
    }
    inner.scrollIntoView({ block: 'nearest' });
    const r = inner.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    inner.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerType: 'mouse', isPrimary: true }));
    inner.dispatchEvent(new MouseEvent('mousedown', at));
    inner.dispatchEvent(new PointerEvent('pointerup', { ...at, pointerType: 'mouse', isPrimary: true }));
    inner.dispatchEvent(new MouseEvent('mouseup', at));
    inner.dispatchEvent(new MouseEvent('click', at));
  }

  function openList(el) {
    el.focus();
    clickLikeUser(el);
  }
  async function waitForOptions(el, ms = 2000) {
    for (let waited = 0; waited < ms; waited += 100) {
      const options = suggestionsFor(el);
      if (options.length) return options;
      await sleep(100);
    }
    return [];
  }
  function closeList(el) {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, composed: true }));
  }

  // After picking, look again like a person would: reopen the list and see whether the option stayed
  // selected. Widgets that never mark selection (no aria-selected anywhere) can't be checked: null.
  async function stillSelected(el, value) {
    if (!el.isConnected) return null;
    openList(el);
    const options = await waitForOptions(el, 1500);
    const marks = options.some((o) => o.hasAttribute('aria-selected') || o.hasAttribute('aria-checked'));
    const o = bestOption(options, value);
    closeList(el);
    if (!marks || !o) return null;
    return isSelectedOption(o);
  }

  // The chips a multi-value combobox shows for its current values (react-select, select2, MUI), each
  // with its remove control: the nearest group of elements, around the input, that carry one.
  const CHIP_SELECTOR = '[class*="multiValue"], [class*="multi-value"], [class*="MultiValue"], .select2-selection__choice, [class*="MuiChip-root"], [class*="chip"]';
  const CHIP_REMOVE = '[aria-label^="Remove" i], [class*="remove" i], [class*="delete" i], [class*="clear" i]';
  function selectedChips(el) {
    for (let n = el.parentElement, depth = 0; n && depth < 6; n = n.parentElement, depth++) {
      // Never look past this control: an ancestor holding another dropdown holds other fields' chips.
      if ([...n.querySelectorAll('input[role="combobox"], [role="combobox"] input, select')].some((x) => x !== el && !x.contains(el))) break;
      const chips = [...n.querySelectorAll(CHIP_SELECTOR)].filter((c) => isVisible(c) && c.querySelector(CHIP_REMOVE));
      const outer = chips.filter((c) => !chips.some((o) => o !== c && o.contains(c)));
      if (outer.length) {
        return outer.map((c) => {
          const remove = c.querySelector(CHIP_REMOVE);
          const clone = c.cloneNode(true);
          clone.querySelectorAll(CHIP_REMOVE).forEach((r) => r.remove());
          return { el: c, remove, label: clean(clone.textContent) };
        });
      }
      if (n.matches('form, [role="dialog"], fieldset')) break;
    }
    return [];
  }

  // A combobox is never named after one of its own values (react-select's "Red" chip as the label).
  // Text a single-value combobox shows for its current value (react-select's singleValue, select2's rendered value).
  function shownValue(el) {
    for (let n = el.parentElement, depth = 0; n && depth < 6; n = n.parentElement, depth++) {
      if ([...n.querySelectorAll('input[role="combobox"], [role="combobox"] input, select')].some((x) => x !== el && !x.contains(el))) break;
      const v = n.querySelector('[class*="singleValue"], [class*="single-value"], .select2-selection__rendered');
      if (v && isVisible(v)) return clean(v.textContent).toLowerCase();
    }
    return '';
  }

  function comboLabel(el) {
    const label = labelOf(el);
    const chips = [...selectedChips(el).map((c) => c.label.toLowerCase()), shownValue(el)].filter(Boolean);
    if (!label || !chips.some((c) => c && label.toLowerCase().startsWith(c))) return label;
    return clean(el.getAttribute('aria-label')) || clean(el.placeholder) || nearestHeading(el) || label;
  }

  // The closest heading before a field, for fields with no label of their own.
  function nearestHeading(el) {
    for (let n = el, depth = 0; n && n !== document.body && depth < 6; n = n.parentElement, depth++) {
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) {
        const h = s.matches(HEADING_SELECTOR) ? s : [...s.querySelectorAll(HEADING_SELECTOR)].pop();
        if (h && isVisible(h)) return textOf(h, 80);
      }
    }
    return '';
  }

  // Type-ahead widgets (react-select, MUI Autocomplete, ARIA comboboxes): open, find the option in this
  // field's own list (typing to filter if needed), click it like a user, then check that it stuck.
  // exact: a list was given, so the selection should end up being exactly that list.
  async function fillCombobox(el, values, exact = false) {
    const picked = [], missed = [], offered = new Set(), unconfirmed = [];
    const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();
    if (exact) {
      for (const chip of selectedChips(el)) {
        if (values.some((v) => same(v, chip.label))) continue;
        clickLikeUser(chip.remove);
        await sleep(300);
      }
    }
    const already = exact ? selectedChips(el).map((c) => c.label) : [];
    for (const value of values) {
      const kept = already.find((c) => same(c, value));
      if (kept) { picked.push(kept); continue; }
      let match = null;
      let options = [];
      // Look first without typing: the option may already be selected (clicking it again would unselect it).
      openList(el);
      options = await waitForOptions(el, 600);
      match = bestOption(options, value);
      // Lists that open with every option and mark the selected one can be checked again afterwards;
      // type-to-search widgets can't, and don't toggle.
      const checkable = Boolean(match) && options.some((o) => o.hasAttribute('aria-selected') || o.hasAttribute('aria-checked'));
      // Second attempt covers widgets that lost focus to a previous field's popup and closed.
      for (let attempt = 0; attempt < 2 && !match; attempt++) {
        el.focus();
        await sleep(50);
        setValue(el, value, { blur: false });
        for (let waited = 0; waited < 2000 && !match; waited += 100) {
          await sleep(100);
          options = suggestionsFor(el);
          match = bestOption(options, value);
        }
      }
      if (match) {
        const label = optionLabel(match);
        picked.push(label);
        if (!isSelectedOption(match)) {
          clickLikeUser(match);
          await sleep(300);
          if (checkable && (await stillSelected(el, label)) === false) unconfirmed.push(label);
        } else {
          closeList(el);
        }
      } else {
        // Tell the agent what the widget did offer, so it can retry with one of those.
        options.slice(0, 10).forEach((o) => offered.add(optionLabel(o)));
        missed.push(value);
        valueSetter(el).call(el, '');
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'deleteContentBackward' }));
        closeList(el);
      }
      await sleep(150);
    }
    if (el.isConnected) el.blur();
    return { picked, missed, offered: [...offered].filter(Boolean), unconfirmed };
  }

  async function fill(p, value) {
    const el = p.els[0];
    switch (p.kind) {
      case 'checkbox':
        if (el.checked !== value) el.click();
        break;
      case 'radio':
        if (!value.el.checked) value.el.click();
        break;
      case 'checkbox-group':
        for (const o of p.options) if (o.el.checked !== value.includes(o)) o.el.click();
        break;
      case 'select':
        setValue(el, value.value);
        // Report a value that didn't stick instead of letting the agent assume it did.
        if (el.value !== value.value) return { unconfirmed: [value.name] };
        break;
      case 'combobox':
        return fillCombobox(el, value, p.exactSet === true);
      case 'select-multiple': {
        for (const o of p.options) o.el.selected = value.includes(o);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        const wrong = p.options.filter((o) => o.el.selected !== value.includes(o)).map((o) => o.name);
        if (wrong.length) return { unconfirmed: wrong };
        break;
      }
      case 'editable':
        el.focus();
        document.getSelection().selectAllChildren(el);
        if (!document.execCommand('insertText', false, value)) {
          el.textContent = value;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
        }
        el.blur();
        break;
      default:
        setValue(el, value);
    }
  }

  // ---------- observing the result ----------

  const contentFingerprint = () => mainText().slice(0, 3000);

  // Single-page apps change the URL first and fetch the new content afterwards, often after a quiet
  // pause that ends `settle` early. Wait until the main content differs from what it was before.
  async function waitForInPlaceNavigation(beforeUrl, beforeContent, maxMs = 5000) {
    if (location.href === beforeUrl) return;
    for (let waited = 0; waited < maxMs && contentFingerprint() === beforeContent; waited += 250) await sleep(250);
    await settle(3000, 500);
  }

  // Wait until the page has gone `quietMs` without a DOM change (at most `maxMs`). The last change is
  // tracked from load, so a page that is already quiet costs nothing. Actions pass `floorMs`: a click
  // whose results come from the server may change nothing for a moment before they arrive.
  async function settle(maxMs = 5000, quietMs = 700, floorMs = 0) {
    const start = performance.now();
    while (performance.now() - start < maxMs) {
      const now = performance.now();
      if (now - start >= floorMs && now - lastChange >= quietMs) return;
      await sleep(50);
    }
  }
  const AFTER_ACTION_MS = 1000;
  // A page that has stopped changing won't grow a form or a list later; stop polling for one.
  const pageIdle = () => document.readyState === 'complete' && performance.now() > 5000 && performance.now() - lastChange > 1500;

  function visibleMessages(scope = document) {
    const seen = new Set();
    for (const el of scope.querySelectorAll(MESSAGE_SELECTOR)) {
      if (!isVisible(el)) continue;
      const t = clean(el.innerText, 400);
      if (t.length > 1) seen.add(t);
      if (seen.size >= 8) break;
    }
    return [...seen];
  }

  function invalidFields(tool, hadValue = new Set()) {
    const out = [];
    for (const p of tool.params) {
      for (const el of p.els) {
        if (!el.isConnected) continue;
        let message = '';
        const resetAfterSuccess = el.validity?.valueMissing && hadValue.has(el);
        if (el.willValidate && el.validity && !el.validity.valid && !resetAfterSuccess) message = el.validationMessage;
        else if (el.getAttribute('aria-invalid') === 'true')
          message = idsText(el.getAttribute('aria-errormessage')) || idsText(el.getAttribute('aria-describedby')) || 'Marked invalid by the page';
        if (message) {
          out.push({ param: p.sensitive ? null : p.key, field: p.label, message });
          break;
        }
      }
    }
    return out;
  }

  const pageInfo = () => ({ url: location.href, title: document.title });

  // ---------- public API ----------

  function publicTool(t) {
    const current = {};
    for (const p of t.params) {
      if (p.sensitive || isEmpty(p)) continue;
      current[p.key] = currentValue(p);
    }
    return {
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      submitButton: t.buttonText || null,
      sensitiveFields: t.sensitive,
      currentValues: current,
      source: t.native ? 'webmcp-declarative' : 'inferred',
    };
  }

  // Freshly loaded pages are often still hydrating: handlers attach and forms render after the
  // load event, so input or clicks that early can be silently lost.
  // Reads only need the DOM to be still; actions also give a young page a moment, since attaching
  // handlers (hydration) changes nothing in the DOM.
  // That moment is counted from when the HTML was ready, so a page that has been up a while waits nothing.
  const sinceReady = () => performance.now() - (performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd || 0);
  const hydrated = (forAction = false) =>
    (performance.now() < 5000 ? settle(3000, 400, forAction ? Math.max(0, AFTER_ACTION_MS - sinceReady()) : 0) : Promise.resolve());

  // quick: a hint for results of actions that navigated; don't wait for forms that may never come.
  async function scan(quick = false) {
    await (quick ? settle(1500, 300) : hydrated());
    let tools = scanTools();
    // Nothing yet: lazy-loaded widgets (and changes inside web components, which mutation
    // observers on the document can't see) may still be on their way, unless the page has gone idle.
    for (let waited = 0; !quick && !tools.length && waited < 5000 && !(waited && pageIdle()); waited += 500) {
      await sleep(500);
      tools = scanTools();
    }
    return { ...pageInfo(), tools: tools.map(publicTool) };
  }

  async function execute(name, args, options = {}) {
    const submit = options.submit !== false;
    await hydrated(true);
    const tools = scanTools();
    // Names come from button text/headings, which can change as the page reacts (a Send button that
    // only appears once there is text). If the name is gone, the one tool with all these fields is it.
    const argKeys = args && typeof args === 'object' ? Object.keys(args) : [];
    const byFields = argKeys.length ? tools.filter((t) => argKeys.every((k) => k in t.inputSchema.properties)) : [];
    const tool = tools.find((t) => t.name === name) || (byFields.length === 1 ? byFields[0] : null);
    if (!tool) return { status: 'error', error: `No tool named "${name}" on this page.`, available: tools.map((t) => t.name), ...pageInfo() };
    if (args == null) args = {};
    if (typeof args !== 'object' || Array.isArray(args)) return { status: 'invalid_arguments', errors: ['arguments must be an object'] };

    const byKey = new Map(tool.params.filter((p) => !p.sensitive).map((p) => [p.key, p]));
    const errors = Object.keys(args).filter((k) => !byKey.has(k)).map((k) => `Unknown parameter "${k}".`);
    const plan = [];
    for (const [key, p] of byKey) {
      const v = args[key];
      if (v === undefined || v === null) {
        if (submit && p.required && isEmpty(p)) errors.push(`Missing required parameter "${key}" (${p.label}).`);
        continue;
      }
      const r = coerce(p, v);
      if (r.error) errors.push(`${key}: ${r.error}`);
      else { if (p.kind === 'combobox') p.exactSet = Array.isArray(v); plan.push([p, r.value]); }
    }
    if (errors.length) return { status: 'invalid_arguments', errors, inputSchema: tool.inputSchema };

    const warnings = [];
    const picked = {};
    for (let [p, v] of plan) {
      // A choice earlier in the form can redraw it (new elements, new ids): find this field again.
      if (!p.els[0]?.isConnected) {
        const fresh = scanTools().find((t) => t.container === tool.container || t.name === tool.name)?.params.find((q) => q.key === p.key);
        if (!fresh) { warnings.push(`${p.key}: the form changed and this field is gone; call get_page_tools again`); continue; }
        if (p.kind !== fresh.kind) { warnings.push(`${p.key}: the form changed; call get_page_tools again`); continue; }
        if (p.kind === 'radio' || p.kind === 'select') v = coerce(fresh, args[p.key]).value ?? v;
        fresh.exactSet = p.exactSet;
        p = fresh;
      }
      const r = await fill(p, v);
      if (r?.picked?.length) picked[p.key] = p.kind === 'combobox' && r.picked.length === 1 && !Array.isArray(args[p.key]) ? r.picked[0] : r.picked;
      if (r?.missed?.length) {
        warnings.push(`${p.key}: no suggestion matched ${r.missed.map((m) => `"${m}"`).join(', ')}` +
          (r.offered.length ? `; the field offered: ${r.offered.join(' | ')}` : '; the field offered no suggestions'));
      }
      if (r?.unconfirmed?.length) {
        warnings.push(`${p.key}: clicked ${r.unconfirmed.map((m) => `"${m}"`).join(', ')} but the page did not keep it selected; pick it by hand (open the list, click the option text)`);
      }
      await sleep(50);
    }
    const filled = plan.map(([p]) => p.key);
    // Login forms rarely mark the password `required`, but submitting one empty is never what the user wants.
    const isPassword = (p) => p.els.some((e) => inputType(e) === 'password' || /password/i.test(e.getAttribute('autocomplete') || ''));
    const authLike = tool.params.filter((p) => !p.sensitive).length <= 3 || /\b(log ?in|sign ?(in|up)|register|create account)\b/i.test(tool.buttonText);
    const needsUser = tool.params
      .filter((p) => p.sensitive && isEmpty(p) && (p.required || (authLike && isPassword(p))))
      .map((p) => p.label || p.key);
    // Look again now that values are in: dependent fields (City after State) and submit buttons that
    // only appear or enable once there is text (chat composers) show up only after filling.
    const now = scanTools().find((t) => t.container === tool.container) || tool;
    const revealed = Object.keys(now.inputSchema.properties).filter((k) => !byKey.has(k));
    const extra = {
      // The suggestion actually chosen ("Hyd" → "Hyderabad, TS, India"), so the agent knows what was applied.
      ...(Object.keys(picked).length && { picked }),
      ...(warnings.length && { warnings }),
      ...(revealed.length && { newFieldsAppeared: revealed, hint: `Filling revealed new fields (${revealed.join(', ')}). Call get_page_tools and fill them before submitting.` }),
    };
    if (revealed.length && submit) {
      return { status: 'filled', filled, ...extra, ...pageInfo() };
    }
    // A type-ahead left without a pick would submit an empty or unapplied value.
    if (warnings.length && submit) {
      return { status: 'filled', filled, ...extra, hint: 'Not submitted: fix the fields in warnings (use one of the offered values), then call this tool again.', ...pageInfo() };
    }

    if (!submit || !now.canSubmit) {
      return { status: 'filled', filled, ...extra, ...(needsUser.length && { needsUserInput: needsUser }), ...pageInfo() };
    }
    if (needsUser.length) {
      return {
        status: 'needs_user_input',
        filled,
        ...extra,
        needsUserInput: needsUser,
        message: `Filled ${filled.length} field(s) but did not submit. Ask the user to type ${needsUser.join(', ')} in the browser, then call "${name}" again (no arguments needed) to submit.`,
        ...pageInfo(),
      };
    }

    const beforeUrl = location.href;
    const beforeMessages = new Set(visibleMessages());
    const beforeContent = contentFingerprint();
    // Fields that already had a value: if they are empty after submitting, the form reset itself on
    // success (chat composers, "message sent" forms), which is not a validation error.
    const hadValue = new Set(tool.params.filter((p) => !isEmpty(p)).flatMap((p) => p.els));
    if (now.submitMode === 'click') now.submitEl.click();
    else if (now.submitMode === 'form') now.container.requestSubmit();
    else pressEnter(now.enterField);
    await settle(options.timeoutMs, 700, AFTER_ACTION_MS);
    await waitForInPlaceNavigation(beforeUrl, beforeContent);

    const invalid = invalidFields(tool, hadValue);
    const fresh = visibleMessages().filter((m) => !beforeMessages.has(m));
    const local = tool.container.isConnected && tool.container !== document.body ? visibleMessages(tool.container) : [];
    return {
      status: invalid.length ? 'validation_failed' : location.href !== beforeUrl ? 'navigated' : 'submitted',
      filled,
      ...extra,
      invalidFields: invalid,
      messages: fresh.length ? fresh : local,
      formStillPresent: tool.container.isConnected,
      ...pageInfo(),
    };
  }

  // innerText stops at shadow roots, so web components read as empty. Where a page has shadow hosts,
  // walk down to them (into shadow roots and slots) and use innerText for everything else.
  function renderedText(root) {
    const hosts = [];
    const findHosts = (r) => { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { hosts.push(el); findHosts(el.shadowRoot); } };
    findHosts(root);
    if (!hosts.length) return root.innerText || '';
    const onPath = new Set([root]);
    for (const h of hosts) for (let n = h; n && !onPath.has(n); n = parentOf(n)) onPath.add(n);
    const block = (el, t) => (getComputedStyle(el).display.startsWith('inline') ? t : `\n${t}\n`);
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) return node.data;
      if (node instanceof ShadowRoot) return [...node.childNodes].map(walk).join('');
      if (node.nodeType !== Node.ELEMENT_NODE || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(node.tagName)) return '';
      if (node.tagName === 'SLOT') return node.assignedNodes({ flatten: true }).map(walk).join('');
      if (node.checkVisibility && !node.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })) return '';
      if (node.shadowRoot) return block(node, walk(node.shadowRoot));
      if (!onPath.has(node)) return block(node, node.innerText ?? '');
      return block(node, [...node.childNodes].map(walk).join(''));
    };
    return walk(root);
  }

  // Main content first: skip site chrome (nav, sidebars, menus) so answers aren't buried under it.
  function mainText() {
    const root = document.querySelector('main, [role="main"]') || document.querySelector('article') || document.body;
    if (!root) return '';
    let text = renderedText(root);
    const chrome = root.querySelectorAll('nav, aside, [role="navigation"], [role="complementary"], [role="menu"], [role="menubar"]');
    for (const el of chrome) {
      const t = el.innerText;
      if (t && t.trim()) text = text.replace(t, '\n');
    }
    return text;
  }

  // Results often stream in after navigation ("Loading…"), so read once the page stops changing.
  async function readPage(maxChars = 6000) {
    await settle(4000, 600);
    const raw = mainText().replace(/[ \t\u00a0\u202f]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
    const actions = [...new Set(
      deepAll(document, CLICKABLE_SELECTOR).filter(isVisible).map(buttonLabel).filter(Boolean),
    )].slice(0, 60);
    return {
      ...pageInfo(),
      headings: Array.from(document.querySelectorAll('h1, h2, h3')).filter(isVisible).map((h) => textOf(h)).filter(Boolean).slice(0, 20),
      messages: visibleMessages(),
      text: raw.slice(0, maxChars),
      truncated: raw.length > maxChars,
      clickable: actions,
      formTools: scanTools().map((t) => t.name),
    };
  }

  // Last resort for "buttons" that are plain elements with a script handler (<p>Close</p>): an element
  // whose own text is exactly the label and that the page styles or wires as clickable.
  function scriptedClickable(want) {
    const roots = [document, ...deepAll(document, '*').filter((e) => e.shadowRoot).map((e) => e.shadowRoot)];
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        if (t.data.length > 80 || clean(t.data).toLowerCase() !== want) continue;
        const el = t.parentElement;
        if (!el || !isVisible(el) || clean(el.innerText).toLowerCase() !== want) continue;
        for (let n = el, depth = 0; n && depth < 3; n = parentOf(n), depth++) {
          if (n.hasAttribute('onclick') || n.hasAttribute('tabindex') || getComputedStyle(n).cursor === 'pointer') return el;
        }
      }
    }
    return null;
  }

  async function click(text) {
    await hydrated(true);
    const want = clean(text).toLowerCase();
    const els = deepAll(document, CLICKABLE_SELECTOR).filter(isVisible);
    const label = (e) => buttonLabel(e).toLowerCase();
    const skipLink = (e) => /^skip (to|navigation)/.test(label(e));
    const target = els.find((e) => label(e) === want) ||
      els.find((e) => label(e).includes(want) && !skipLink(e)) || els.find((e) => label(e).includes(want)) ||
      scriptedClickable(want);
    if (!target) {
      return { status: 'not_found', error: `Nothing clickable matches "${text}".`, clickable: [...new Set(els.map(buttonLabel).filter(Boolean))].slice(0, 40) };
    }
    const beforeUrl = location.href;
    const beforeContent = contentFingerprint();
    const clicked = buttonLabel(target);
    target.scrollIntoView({ block: 'center' });
    target.click();
    await settle(4000, 700, AFTER_ACTION_MS);
    await waitForInPlaceNavigation(beforeUrl, beforeContent);
    return { status: location.href !== beforeUrl ? 'navigated' : 'clicked', clicked, ...pageInfo() };
  }

  // ---------- repeating results (products, jobs, search hits) as structured items ----------

  const CHROME_REGION = 'nav, header, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"], [role="complementary"], [role="menu"], [role="listbox"], select, dialog:not([open]), [id*="footer" i], [class*="footer" i], [id*="refinement" i]';
  const PRICE_ONLY_RE = /^(?:₹|Rs\.?\s?|INR\s?|US\$|\$|€|£)\s?\d[\d,]*(?:\.\d{1,2})?$/;
  const SIDE_LIST_RE = /\b(similar|related|recommended|recently viewed|you may also|also (bought|viewed)|people also|more like this|sponsored|trending)\b/i;
  const PRICE_RE = /(?:₹|Rs\.?\s?|INR\s?|US\$|\$|€|£)\s?\d[\d,]*(?:\.\d{1,2})?/;
  const BADGE_RE = /^(sponsored|ad|bestseller|best seller|new|add to compare|add to cart|add to wishlist|save|only few left|limited time deal|amazon'?s choice|featured|promoted|hot deal|trending|currently unavailable|out of stock|sold out|coming soon|notify me)$/i;
  const NEXT_RE = /^(next|next page|next ›|›|»|>|more results|load more|show more)$/i;

  // Table cells come through as tab-separated text on one line; treat each cell as its own line.
  const itemLines = (el) =>
    (el.innerText || '').split(/\n|\t+/).map((l) => clean(l, 160)).filter((l) => l.length > 1 && !/^[\d.,]{1,3}$/.test(l) && !/^[^\p{L}\p{N}₹$€£]+$/u.test(l));

  // Elements of the same kind (tag + stable classes / data-type) are the units of a repeating list.
  function signature(el) {
    const cls = [...el.classList].filter((c) => !/\d{3,}|active|selected|hover|focus|first|last|odd|even/i.test(c)).sort().slice(0, 4).join('.');
    const type = el.getAttribute('data-component-type') || el.getAttribute('data-testid')?.replace(/[-_]?\d+$/, '') || '';
    return `${el.tagName}|${cls}|${type}`;
  }

  const hasLink = (el) => el.matches('a[href], [role="link"], [role="button"]') || Boolean(el.querySelector('a[href], [role="link"], h1, h2, h3, h4, h5, h6, [role="heading"]'));

  function itemOk(el, cache) {
    if (cache.has(el)) return cache.get(el);
    let ok = isVisible(el) && !el.closest(CHROME_REGION) && !el.querySelector('input[type="text"], input[type="search"], input:not([type]), textarea, select');
    let lines = [];
    if (ok) {
      lines = itemLines(el);
      const len = lines.join(' ').length;
      // One-line rows count when they lead with a real link (news lists, plain search results).
      const longLink = () => [...el.querySelectorAll('a[href]'), ...(el.matches('a[href]') ? [el] : [])].some((a) => clean(a.innerText).length >= 20);
      ok = (lines.length >= 2 || (lines.length === 1 && longLink())) && lines.length <= 45 && len >= 20 && len <= 1500 && hasLink(el);
      // Cards are short lines (name, price, place); article sections are mostly long sentences.
      if (ok) ok = lines.filter((l) => l.length > 120).length / lines.length < 0.4;
      // A block whose top lines aren't a link but which holds a paragraph is article text, not a card.
      if (ok && Math.max(...(el.innerText || '').split('\n').map((l) => l.trim().length)) > 250) {
        const top = lines.slice(0, 2).join(' ');
        ok = el.matches('a[href]') || [...el.querySelectorAll('a[href]')].some((a) => { const t = clean(a.innerText); return t.length >= 8 && top.includes(t); });
      }
    }
    const r = ok ? { lines } : null;
    cache.set(el, r);
    return r;
  }

  function findLists() {
    const cache = new Map();
    const candidates = [];
    const consider = (items) => {
      const ok = items.filter((el) => itemOk(el, cache));
      const outer = ok.filter((el) => !ok.some((o) => o !== el && o.contains(el)));
      if (outer.length < 3) return;
      const lens = outer.map((el) => cache.get(el).lines.join(' ').length);
      const avgLen = lens.reduce((s, n) => s + n, 0) / lens.length;
      // Result cards are alike in size; article sections and mixed blocks vary wildly.
      const spread = Math.sqrt(lens.reduce((s, n) => s + (n - avgLen) ** 2, 0) / lens.length) / avgLen;
      if (spread > 0.75) return;
      const priced = outer.filter((el) => PRICE_RE.test(el.innerText)).length / outer.length;
      const name = listName(outer);
      const nameBoost = SIDE_LIST_RE.test(name) ? 0.4 : /result|search|jobs|products|listing/i.test(name) ? 2.5 : 1;
      const score = Math.min(outer.length, 50) * Math.min(Math.max(avgLen, 40), 400) * (priced > 0.5 ? 2 : 1) * nameBoost;
      candidates.push({ items: outer, score, priced });
    };

    const all = document.body.querySelectorAll('*');
    const global = new Map();
    for (const parent of all) {
      if (parent.children.length >= 3) {
        const buckets = new Map();
        for (const child of parent.children) {
          const sig = signature(child);
          if (!buckets.has(sig)) buckets.set(sig, []);
          buckets.get(sig).push(child);
        }
        for (const items of buckets.values()) if (items.length >= 3) consider(items);
      }
      const sig = signature(parent);
      if (!/\|\|$/.test(sig)) {
        if (!global.has(sig)) global.set(sig, []);
        global.get(sig).push(parent);
      }
    }
    // Same-kind cards spread over several rows (grids) only group up page-wide.
    for (const items of global.values()) if (items.length >= 3 && items.length <= 300 && new Set(items.map((e) => e.parentElement)).size > 1) consider(items);

    // A grid's rows each wrap several cards: when a finer list sits inside a coarser one, keep the finer.
    const wrapsFiner = (c) => candidates.some((f) => f !== c && f.items.length >= 1.5 * c.items.length &&
      f.items.filter((i) => c.items.some((o) => o !== i && o.contains(i))).length >= 0.8 * f.items.length);
    // Each row of a grid is also found on its own; drop it when the whole grid is a candidate too.
    const subsetOfBigger = (c) => candidates.some((b) => b !== c && b.items.length > c.items.length && c.items.every((i) => b.items.includes(i)));
    for (const c of candidates) if (wrapsFiner(c) || subsetOfBigger(c)) c.score = 0;
    candidates.sort((a, b) => b.score - a.score);
    const chosen = [];
    for (const c of candidates) {
      const overlaps = chosen.some((o) => c.items.some((i) => o.items.some((j) => i === j || i.contains(j) || j.contains(i))));
      if (!overlaps && c.score > 0) chosen.push(c);
      if (chosen.length === 3) break;
    }
    // In a product list, drop the odd widget without a price (buying guides, banners).
    return chosen.map((c) => (c.priced >= 0.7 ? c.items.filter((el) => PRICE_RE.test(el.innerText)) : c.items));
  }

  // Tracking parameters make product URLs huge; drop them, keep what identifies the page.
  const TRACKING_PARAM = /^(utm_\w+|ref|ref_|pf_rd_\w+|pd_rd_\w+|qid|sr|sprefix|crid|keywords|dib|dib_tag|sp_csd|psc|spla|otracker\d*|fm|iid|ppt|ppn|ssid|lid|srno|store|marketplace|srsltid|_encoding|content-id|th|smid|spia|cv_ct_cx|gclid|fbclid|trk|trackingid|refid)$/i;
  function shortUrl(href) {
    try {
      const u = new URL(href);
      for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAM.test(k)) u.searchParams.delete(k);
      u.hash = '';
      u.pathname = u.pathname.replace(/\/ref=[^/]*$/, '');
      return u.href;
    } catch { return href; }
  }

  function describeItem(el, index) {
    const lines = itemLines(el);
    const links = [...(el.matches('a[href]') ? [el] : []), ...el.querySelectorAll('a[href]')].filter(isVisible);
    // The longest heading is the product/job name (cards often also carry a short brand heading).
    const heading = [...el.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')].filter(isVisible)
      .map((h) => ({ h, t: itemLines(h)[0] || '' })).filter(({ t }) => t.length >= 2).sort((x, y) => y.t.length - x.t.length)[0];
    const firstLine = (node) => itemLines(node).find((l) => !BADGE_RE.test(l)) || '';
    const textLink = links.map((a) => ({ a, t: firstLine(a) })).filter(({ t }) => t.length >= 8 && t.length <= 150 && !PRICE_RE.test(t)).sort((x, y) => y.t.length - x.t.length)[0];
    const titledLink = links.find((a) => clean(a.getAttribute('title')).length >= 8);
    const alt = [...el.querySelectorAll('img[alt]')].map((i) => clean(i.alt)).find((t) => t.length >= 10);
    let title = clean(
      // A short heading still wins when it is the item's link ("serde" over "v1.0.229").
      (heading && (heading.t.length >= 8 || heading.h.closest('a[href]') || heading.h.querySelector('a[href]')) && heading.t) || titledLink?.getAttribute('title') ||
      lines.find((l) => l.length >= 8 && !BADGE_RE.test(l) && !PRICE_RE.test(l)) || textLink?.t || heading?.t || alt || lines[0] || '', 200);
    // Cut-off names ("A Light in the ..."): the full one is usually in a link title, aria-label or image alt.
    if (/(\.\.\.|…)$/.test(title)) {
      const stem = title.replace(/\s*(\.\.\.|…)$/, '').toLowerCase();
      const full = [...links.flatMap((a) => [a.getAttribute('title'), a.getAttribute('aria-label')]), ...[...el.querySelectorAll('img[alt]')].map((i) => i.alt)]
        .map((t) => clean(t, 200)).find((t) => t.length > stem.length && t.toLowerCase().startsWith(stem));
      if (full) title = full;
    }
    const h = heading?.h;
    const link = (h && (h.closest('a[href]') || h.querySelector('a[href]'))) || titledLink || textLink?.a || links[0];
    // Read the price from an element holding only a price, so "₹69,999" + "6% off" don't merge.
    const priceEl = [...el.querySelectorAll('*')].find((n) => n.children.length === 0 && PRICE_ONLY_RE.test(n.textContent.trim()));
    const price = (priceEl ? priceEl.textContent.trim() : el.innerText.match(PRICE_RE)?.[0] || '').replace(/\s+/g, '').replace(/\.00$/, '') || undefined;
    const seen = new Set([title.toLowerCase()]);
    const details = [];
    for (const l of lines) {
      const key = l.toLowerCase();
      if (seen.has(key) || (title.toLowerCase().includes(key) && key.length > 20) || BADGE_RE.test(l) || (price && l.replace(/\s+/g, '').replace(/\.00$/, '') === price)) continue;
      seen.add(key);
      details.push(l.length > 100 ? l.slice(0, 99) + '…' : l);
      if (details.length >= 5) break;
    }
    // Table rows: every cell is data (a "632" height is not a star count), kept in column order.
    if (el.tagName === 'TR') {
      return {
        index,
        title,
        ...(link?.href && !/^javascript:/i.test(link.href) && { url: shortUrl(link.href) }),
        cells: [...el.cells].map((c) => clean(c.innerText, 100)),
      };
    }
    return {
      index,
      title,
      ...(price && { price }),
      ...(link?.href && !/^javascript:/i.test(link.href) && { url: shortUrl(link.href) }),
      ...(lines.some((l) => /^(sponsored|ad|promoted)$/i.test(l)) && { sponsored: true }),
      ...(lines.some((l) => /^(currently unavailable|out of stock|sold out|coming soon|notify me)$/i.test(l)) && { unavailable: true }),
      details,
    };
  }

  function listName(items) {
    let common = items[0].parentElement;
    while (common && !items.every((i) => common.contains(i))) common = common.parentElement;
    if (!common || common === document.body) return 'results';
    const own = clean(common.getAttribute('aria-label')) || idsText(common.getAttribute('aria-labelledby'), common);
    if (own) return own;
    // Nearest heading before the first item, inside the list's own container first.
    for (let n = items[0]; n && n !== common; n = n.parentElement) {
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) {
        const h = s.matches(HEADING_SELECTOR) ? s : [...s.querySelectorAll(HEADING_SELECTOR)].pop();
        if (h && isVisible(h)) return textOf(h, 80);
      }
    }
    for (let n = common, depth = 0; n && n !== document.body && depth < 4; n = n.parentElement, depth++) {
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) {
        const h = s.matches(HEADING_SELECTOR) ? s : [...s.querySelectorAll(HEADING_SELECTOR)].pop();
        if (h && isVisible(h)) return textOf(h, 80);
      }
    }
    return 'results';
  }

  // Column names for a table's rows, merging stacked header rows ("Height" over "m" and "ft" → "Height m").
  function tableColumns(table) {
    if (!table) return null;
    const head = [...table.rows].filter((r) => r.cells.length && [...r.cells].every((c) => c.tagName === 'TH')).slice(0, 3);
    if (!head.length) return null;
    const grid = [];
    head.forEach((row, r) => {
      let c = 0;
      for (const cell of row.cells) {
        while (grid[r]?.[c] !== undefined) c++;
        for (let dr = 0; dr < (cell.rowSpan || 1) && r + dr < head.length; dr++)
          for (let dc = 0; dc < (cell.colSpan || 1); dc++) (grid[r + dr] ||= [])[c + dc] = clean(cell.innerText, 40);
        c += cell.colSpan || 1;
      }
    });
    const width = Math.max(...grid.map((r) => r.length));
    return Array.from({ length: width }, (_, i) => [...new Set(grid.map((r) => r[i]).filter(Boolean))].join(' '));
  }

  function nextPageControl() {
    const els = deepAll(document, 'a[href], button, [role="button"], [role="link"]').filter((e) => isVisible(e) && !e.disabled && e.getAttribute('aria-disabled') !== 'true');
    return els.find((e) => e.getAttribute('rel') === 'next') ||
      els.find((e) => NEXT_RE.test(buttonLabel(e))) ||
      els.find((e) => /^next\b/i.test(clean(e.getAttribute('aria-label'))));
  }

  // "Load more" style controls that grow the list in place (never links to another page).
  const MORE_RE = /^(load more|show more|see more|view more|more|more results|load more results|show more results)$/i;
  function loadMoreControl() {
    const here = location.href.split('#')[0];
    return deepAll(document, 'button, a, [role="button"]').find((e) => {
      if (!isVisible(e) || e.disabled || e.getAttribute('aria-disabled') === 'true' || !MORE_RE.test(buttonLabel(e))) return false;
      const href = e.tagName === 'A' ? e.getAttribute('href') : null;
      if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return true;
      try { return new URL(href, location.href).href.split('#')[0] === here; } catch { return false; }
    });
  }

  // Grow the main list until it stops growing: press "Load more" when there is one, else scroll to the
  // bottom for infinite scroll. Returns how many rounds it took.
  async function loadWholeList(maxRounds = 60) {
    let count = (findLists()[0] || []).length, unchanged = 0, rounds = 0;
    // Infinite scroll fetches slowly, so it gets more patience than a button that answers at once.
    for (let patience = 2; rounds < maxRounds && unchanged < patience; rounds++) {
      const more = loadMoreControl();
      if (more) {
        more.scrollIntoView({ block: 'center' });
        more.click();
        patience = 2;
      } else {
        (findLists()[0] || []).at(-1)?.scrollIntoView({ block: 'end' });
        window.scrollTo(0, document.documentElement.scrollHeight);
        patience = 4;
      }
      await sleep(700);
      await settle(3000, 500);
      const now = (findLists()[0] || []).length;
      unchanged = now > count ? 0 : unchanged + 1;
      count = now;
    }
    return rounds;
  }

  async function items(maxItems = 20, loadAll = false) {
    await hydrated();
    // In-place navigations (URL changes, results fetched after) would otherwise return the old list.
    await settle(4000, 600);
    let lists = findLists();
    for (let waited = 0; !lists.length && waited < 4000 && !(waited && pageIdle()); waited += 500) {
      await sleep(500);
      lists = findLists();
    }
    const rounds = loadAll && lists.length ? await loadWholeList() : 0;
    if (rounds) lists = findLists();
    const next = nextPageControl();
    const more = !loadAll && loadMoreControl();
    return {
      ...pageInfo(),
      ...(loadAll && { loadedAll: true, loadRounds: rounds }),
      ...(more && { loadMore: buttonLabel(more), loadHint: 'The list grows in place: call get_page_items with loadAll: true to load all of it in one call.' }),
      lists: lists.map((list, l) => {
        const limit = l === 0 ? maxItems : Math.min(5, maxItems);
        const columns = list[0].tagName === 'TR' ? tableColumns(list[0].closest('table')) : null;
        return { list: l, name: listName(list), count: list.length, ...(columns && { columns }), items: list.slice(0, limit).map((el, i) => describeItem(el, i)), ...(list.length > limit && { truncated: true }) };
      }),
      ...(next && { nextPage: buttonLabel(next) || 'next', hint: `More results: call click with text "${buttonLabel(next) || 'Next'}".` }),
      ...(!lists.length && { note: 'No repeating result list found on this page. Use read_page for its text.' }),
    };
  }

  async function openItem(index, listIndex = 0) {
    await hydrated(true);
    const list = findLists()[listIndex];
    const el = list?.[index];
    if (!el) return { status: 'not_found', error: `No item ${index} in list ${listIndex}. Call get_page_items again; the page may have changed.` };
    const info = describeItem(el, index);
    const target = (info.url && [...(el.matches('a[href]') ? [el] : []), ...el.querySelectorAll('a[href]')].find((a) => a.href === info.url)) ||
      el.querySelector('[role="link"], [role="button"], button') || el;
    const beforeUrl = location.href;
    const beforeContent = contentFingerprint();
    // Some sites open items in a new tab; stay in this tab so the agent keeps control.
    if (target.tagName === 'A' && target.target && target.target !== '_self') target.target = '_self';
    target.scrollIntoView({ block: 'center' });
    target.click();
    await settle(4000, 700, AFTER_ACTION_MS);
    await waitForInPlaceNavigation(beforeUrl, beforeContent);
    return { status: location.href !== beforeUrl ? 'navigated' : 'clicked', opened: info.title, ...pageInfo() };
  }

  function highlight(name) {
    const tool = scanTools().find((t) => t.name === name);
    if (!tool) return { status: 'error', error: `No tool named "${name}"` };
    const el = tool.container === document.body ? tool.params[0].els[0] : tool.container;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const prev = el.style.outline;
    el.style.outline = '3px solid #7c3aed';
    setTimeout(() => { el.style.outline = prev; }, 2000);
    return { status: 'ok' };
  }

  globalThis.FormTools = { scan, execute, readPage, click, highlight, items, openItem };
})();
