import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { basename, dirname, extname, join } from 'node:path';

// Resume parser: reads the file on this computer (PDF, Word, Markdown or text), pulls out the contact details
// with plain rules straight away, and keeps one PDF copy named like a person would ("Jane_Doe_Resume.pdf") that
// every application form gets. A resume that is not a PDF is printed to PDF in the AutoForms CDP Chrome.

export const RESUME_TYPES = ['.pdf', '.docx', '.md', '.markdown', '.txt'];

/** Plain text of a resume file. Scanned PDFs (images only) come back nearly empty. */
export async function resumeText(file) {
  const ext = extname(file).toLowerCase();
  if (ext === '.pdf') return pdfText(readFileSync(file));
  if (ext === '.docx') return docxText(readFileSync(file));
  if (ext === '.doc') throw new Error('old .doc files can\'t be read; save it as PDF or .docx');
  return readFileSync(file, 'utf8');
}

async function pdfText(buf) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await getDocument({ data: new Uint8Array(buf), useSystemFonts: true, isEvalSupported: false, verbosity: 0 }).promise;
  const pages = []; const links = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const { items } = await page.getTextContent();
    // Resumes often show "LinkedIn | GitHub | Portfolio" with the address only inside the clickable link.
    // Each link is kept with the words it sits on, so "GitHub" and a project name both come with their URL.
    for (const a of await page.getAnnotations()) {
      const url = a.subtype === 'Link' && (a.url || a.unsafeUrl);
      if (!url || links.some((l) => l.url === url)) continue;
      const [x1, y1, x2, y2] = a.rect || [];
      const words = items.filter((it) => { const x = it.transform?.[4]; const y = it.transform?.[5]; return x >= x1 - 2 && x <= x2 + 2 && y >= y1 - 3 && y <= y2 + 3; }).map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim();
      links.push({ url, words });
    }
    // Rebuild lines from positions: a new line wherever the baseline moves.
    let line = ''; let y = null; const lines = [];
    for (const it of items) {
      const ny = Math.round(it.transform?.[5] ?? 0);
      if (y !== null && Math.abs(ny - y) > 2) { lines.push(line.trim()); line = ''; }
      line += it.str + (it.hasEOL ? '\n' : '');
      y = ny;
    }
    lines.push(line.trim());
    pages.push(lines.join('\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n'));
  }
  await doc.destroy();
  const list = links.filter((l) => !/^mailto:/i.test(l.url) || !pages.join(' ').includes(l.url.slice(7)));
  return `${pages.join('\n\n').trim()}${list.length ? `\n\nLinks in the document:\n${list.map((l) => `- ${l.words ? `${l.words}: ` : ''}${l.url.replace(/^mailto:/i, '')}`).join('\n')}` : ''}`;
}

// .docx is a zip; the text is in word/document.xml. A small reader for the zip's central directory is enough.
function docxText(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('not a .docx file');
  let p = buf.readUInt32LE(end + 16); const n = buf.readUInt16LE(end + 10);
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10); const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28); const extra = buf.readUInt16LE(p + 30); const comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42); const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name.replace(/\\/g, '/') === 'word/document.xml') {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + size);
      const xml = (method === 8 ? inflateRawSync(raw) : raw).toString('utf8');
      return xml.replace(/<w:tab\/>/g, '\t').replace(/<\/w:p>/g, '\n').replace(/<w:br\/>/g, '\n').replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/\n{3,}/g, '\n\n').trim();
    }
    p += 46 + nameLen + extra + comment;
  }
  throw new Error('no text found in the .docx');
}

/** Contact details by plain rules, so the form is filled before the model has read a word. */
export function contactFrom(text) {
  const t = String(text || '');
  const email = t.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/)?.[0] || null;
  const phone = (t.match(/(\+?\d[\d\s().-]{8,}\d)/g) || []).find((m) => m.replace(/\D/g, '').length >= 10 && m.replace(/\D/g, '').length <= 15 && !/^\d{4}\s*[-–]\s*\d{4}$/.test(m.trim()))?.trim() || null;
  // Full addresses anywhere, plus bare ones people type without https:// ("linkedin.com/in/jane", "jane.dev").
  const full = t.match(/https?:\/\/[^\s|,;)<>"']+/gi) || [];
  const bare = t.replace(/https?:\/\/[^\s|,;)<>"']+/gi, ' ').match(/\b(?:www\.)?(?:linkedin\.com\/in\/[\w%-]+|github\.com\/[\w-]+(?:\/[\w.-]+)?|[\w-]+\.(?:dev|io|me|app|ai|tech|site|page|com|in)\/[\w\/-]*)/gi) || [];
  const urls = [...new Set([...full, ...bare.map((u) => `https://${u}`)].map((u) => u.replace(/[.)]+$/, '')))];
  const linkedin = urls.find((u) => /linkedin\.com\/in\//i.test(u)) || null;
  const github = urls.find((u) => /github\.com\/[\w-]+\/?$/i.test(u)) || urls.find((u) => /github\.com\//i.test(u))?.replace(/(github\.com\/[\w-]+).*/i, '$1') || null;
  // The name: the first short line near the top made only of words that start with a capital letter.
  const name = t.split(/\n/).slice(0, 8).map((l) => l.replace(/[|•·,].*$/, '').trim())
    .find((l) => /^[A-Z][\p{L}'.-]+(?:\s+[A-Z][\p{L}'.-]*){1,3}$/u.test(l) && !/resume|curriculum|vitae|profile|summary|engineer|developer|manager/i.test(l))
    || (t.split(/\n/)[0].match(/^#\s*(.+)$/)?.[1].trim()) || null;
  return { name, email, phone, linkedin, github, links: urls };
}

const fileName = (name) => `${String(name || 'My').trim().split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}-]/gu, '')).filter(Boolean).join('_') || 'My'}_Resume.pdf`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A plain, ATS-friendly page from Markdown or text (headings, bullets, bold, links). */
export function resumeHtml(text) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1<i>$2</i>').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
  const out = []; let list = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const l = raw.trimEnd();
    const li = l.match(/^\s*[-*•]\s+(.*)$/);
    if (li) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(li[1])}</li>`); continue; }
    if (list) { out.push('</ul>'); list = false; }
    const hd = l.match(/^(#{1,4})\s+(.*)$/);
    if (hd) out.push(`<h${hd[1].length}>${inline(hd[2])}</h${hd[1].length}>`);
    else if (/^\s*(-{3,}|_{3,})\s*$/.test(l)) out.push('<hr>');
    else if (l.trim()) out.push(`<p>${inline(l)}</p>`);
  }
  if (list) out.push('</ul>');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body{font:10.5pt/1.4 Calibri,"Segoe UI",Arial,sans-serif;color:#111;margin:0}
    h1{font-size:20pt;margin:0 0 2pt} h2{font-size:12.5pt;margin:12pt 0 4pt;border-bottom:1px solid #999;padding-bottom:2pt;text-transform:uppercase;letter-spacing:.5pt}
    h3{font-size:11pt;margin:8pt 0 2pt} h4{font-size:10.5pt;margin:6pt 0 2pt} p{margin:2pt 0} ul{margin:2pt 0 4pt 16pt;padding:0} li{margin:1pt 0}
    a{color:#111;text-decoration:none} hr{border:0;border-top:1px solid #bbb;margin:8pt 0}
  </style></head><body>${out.join('\n')}</body></html>`;
}

/** Prints HTML to a PDF file in the AutoForms CDP Chrome (the same browser that fills the forms). */
export async function printPdf(html, out) {
  const { engine } = await import('../browser.mjs');
  const { config } = await import('../config.mjs');
  const e = await engine();
  await e.launch(config().autoforms.browser);
  const tabId = await e.newTab('about:blank');
  const s = await e.session(tabId);
  const tmp = join(dirname(out), '.resume-print.html');
  try {
    writeFileSync(tmp, html);
    await e.navigate(s, `file:///${tmp.replace(/\\/g, '/')}`);
    const { data } = await s.send('Page.printToPDF', { printBackground: true, paperWidth: 8.27, paperHeight: 11.69, marginTop: 0.6, marginBottom: 0.6, marginLeft: 0.7, marginRight: 0.7 });
    writeFileSync(out, Buffer.from(data, 'base64'));
    return out;
  } finally {
    rmSync(tmp, { force: true });
    s.close?.();
    await fetch(`http://127.0.0.1:${e.PORT}/json/close/${tabId}`).catch(() => {});
  }
}

/**
 * The PDF that application forms get. A PDF upload is copied under the person's name; anything else is printed
 * to PDF once. Returns the path; nothing is redone while the source file is unchanged.
 */
export async function keepPdf(file, { name, text, dir = dirname(file) } = {}) {
  mkdirSync(dir, { recursive: true });
  const out = join(dir, fileName(name));
  if (extname(file).toLowerCase() === '.pdf') { if (file !== out) copyFileSync(file, out); return out; }
  await printPdf(resumeHtml(text ?? await resumeText(file)), out);
  return out;
}

/** The resume file to attach for this profile: the kept PDF, made now if it is missing (older profiles). */
export async function resumeForForms(profile) {
  if (profile.resumePdf && existsSync(profile.resumePdf)) return profile.resumePdf;
  if (!profile.resumePath) throw new Error('no resume on file: upload one on the Profile page');
  if (extname(profile.resumePath).toLowerCase() === '.pdf') return profile.resumePath;
  const pdf = await keepPdf(profile.resumePath, { name: profile.facts?.name });
  const { db } = await import('../store.mjs');
  db.profiles.put({ id: profile.id, resumePdf: pdf });
  profile.resumePdf = pdf;
  return pdf;
}

export const pdfName = (p) => basename(p || '');
