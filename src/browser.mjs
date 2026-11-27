import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { config } from './config.mjs';

// Thin adapter over the AutoForms CDP engine (autoforms-cdp/cdp.mjs). AutoForms turns each page's forms
// and result lists into typed tools; this file adds what a job-application harness needs on top:
// a dedicated tab per task and resume upload into <input type=file>, which AutoForms skips on purpose.
let enginePromise;
export function engine() {
  return (enginePromise ||= (async () => {
    const file = join(config().autoforms.path, 'cdp.mjs');
    if (!existsSync(file)) throw new Error(`AutoForms CDP engine not found at ${file}. Set autoforms.path in applypilot.config.json or AUTOFORMS_CDP_PATH.`);
    return import(pathToFileURL(file).href);
  })());
}

export async function openTab(url = 'about:blank') {
  const e = await engine();
  await e.launch(config().autoforms.browser);
  const tabId = await e.newTab('about:blank');
  const s = await e.session(tabId);
  if (url !== 'about:blank') await e.navigate(s, url);
  return new Page(e, s);
}

export class Page {
  constructor(e, s) { this.e = e; this.s = s; }
  get id() { return this.s.tab.id; }
  goto(url) { return this.e.navigate(this.s, url); }
  tools() { return this.e.formTools(this.s, 'FormTools.scan()'); }
  fill(tool, args, submit = false) {
    return this.e.formTools(this.s, `FormTools.execute(${JSON.stringify(tool)}, ${JSON.stringify(args)}, ${JSON.stringify({ submit })})`);
  }
  read(maxChars = 6000) { return this.e.formTools(this.s, `FormTools.readPage(${Number(maxChars)})`); }
  items(maxItems = 30, loadAll = false) {
    return this.e.formTools(this.s, `FormTools.items(${Number(maxItems)}, ${!!loadAll})`);
  }
  click(text) { return this.e.formTools(this.s, `FormTools.click(${JSON.stringify(text)})`); }
  realClick(target) { return this.e.realClick(this.s, target); }
  typeText(target, text) { return this.e.typeText(this.s, target, text); }
  url() { return this.e.evaluate(this.s, 'location.href', { isolated: false }); }

  /** List file inputs (label + accept) so the agent can pick the resume/cover-letter slot. */
  async fileInputs() {
    return this.e.evaluate(this.s, `[...document.querySelectorAll('input[type=file]')].map((el, i) => ({
      index: i, name: el.name || el.id || '', accept: el.accept || '',
      label: (el.labels?.[0]?.innerText || el.getAttribute('aria-label') || el.closest('[class*=field],[class*=upload],div')?.innerText || '').trim().slice(0, 120),
      hasFile: el.files?.length > 0 }))`);
  }

  /** Set a local file on the Nth file input via DOM.setFileInputFiles (fires input/change like a real pick). */
  async upload(filePath, index = 0) {
    const abs = resolve(filePath);
    if (!existsSync(abs)) throw new Error(`file not found: ${abs}`);
    const { root } = await this.s.send('DOM.getDocument', { depth: -1, pierce: true });
    const { nodeIds } = await this.s.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'input[type=file]' });
    if (!nodeIds.length) throw new Error('no file input on this page');
    const nodeId = nodeIds[Math.min(index, nodeIds.length - 1)];
    await this.s.send('DOM.setFileInputFiles', { files: [abs], nodeId });
    return { status: 'uploaded', file: abs, input: index };
  }

  async close() {
    const e = await engine();
    this.s.close();
    await fetch(`http://127.0.0.1:${e.PORT}/json/close/${this.id}`).catch(() => {});
  }
}
