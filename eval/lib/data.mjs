import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Loads cnamuangtoun/resume-job-description-fit and joins it to the human re-labels and splits from
// the benchmark audit (github.com/nusratrita/resume-job-benchmark-audit). IDs follow the audit exactly:
// prefix + md5(whitespace-normalised text)[:10].
const DATA = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
export const REL = { 'No Fit': 0, 'Potential Fit': 1, 'Good Fit': 2 };

export function parseCsv(text) {
  const rows = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f.replace(/\r$/, '')); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

const clean = (t) => String(t).replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
const mkId = (t, p) => p + createHash('md5').update(t, 'utf8').digest('hex').slice(0, 10);

let cache;
export function load() {
  if (cache) return cache;
  const need = ['hf/train.csv', 'hf/test.csv', 'audit/pairs.csv', 'audit/author_labels.csv'];
  for (const f of need) if (!existsSync(join(DATA, f))) throw new Error(`missing eval/data/${f}: run node eval/fetch-data.mjs`);
  const jobs = new Map(); const resumes = new Map(); const pairs = new Map();
  for (const split of ['train', 'test']) {
    for (const r of parseCsv(readFileSync(join(DATA, 'hf', `${split}.csv`), 'utf8'))) {
      const jt = clean(r.job_description_text); const rt = clean(r.resume_text);
      const jobId = mkId(jt, 'J'); const resumeId = mkId(rt, 'R');
      jobs.set(jobId, r.job_description_text); resumes.set(resumeId, r.resume_text);
      const key = `${jobId}|${resumeId}`;
      const prev = pairs.get(key);
      if (prev && prev.label !== r.label) prev.conflict = true; // the audit drops these
      else if (!prev) pairs.set(key, { jobId, resumeId, label: r.label, rel: REL[r.label] });
    }
  }
  // Audit split + usability, and the human labels (the more trustworthy gold).
  const audit = new Map(parseCsv(readFileSync(join(DATA, 'audit/pairs.csv'), 'utf8')).map((p) => [`${p.job_id}|${p.resume_id}`, p]));
  const human = new Map(parseCsv(readFileSync(join(DATA, 'audit/author_labels.csv'), 'utf8')).map((p) => [`${p.job_id}|${p.resume_id}`, p.author_label]));
  const out = [];
  for (const [key, p] of pairs) {
    if (p.conflict) continue;
    const a = audit.get(key);
    out.push({ ...p, split: a?.split || null, evalUsable: a?.eval_usable === 'True' || a?.eval_usable === '1', humanLabel: human.get(key) || null, humanRel: human.has(key) ? REL[human.get(key)] : null });
  }
  return (cache = { jobs, resumes, pairs: out, matchedAudit: out.filter((p) => p.split).length, matchedHuman: out.filter((p) => p.humanLabel).length, humanTotal: human.size });
}
