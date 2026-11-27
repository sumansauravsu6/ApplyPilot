#!/usr/bin/env node
// Interactive labelling in the terminal. Resumable: already-labelled pairs are skipped.
//   node eval/gold/label.mjs --annotator alice
// Keys: 0 / 1 / 2 = label (see GUIDELINES.md), m = show more text, s = skip for now, q = quit. After a label you can add a note.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { load } from '../lib/data.mjs';

const who = process.argv.includes('--annotator') ? process.argv[process.argv.indexOf('--annotator') + 1] : null;
if (!who || !/^[a-z0-9_-]+$/i.test(who)) { console.log('usage: node eval/gold/label.mjs --annotator <name>   (letters, digits, - or _)'); process.exit(1); }
if (!existsSync('eval/gold/pairs.json')) { console.log('run node eval/gold/sample.mjs first'); process.exit(1); }
mkdirSync('eval/gold/labels', { recursive: true });
const file = `eval/gold/labels/${who}.jsonl`;
const done = new Set(existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).pairId) : []);
const list = JSON.parse(readFileSync('eval/gold/pairs.json', 'utf8'));
const { jobs, resumes } = load();
const rl = createInterface({ input: process.stdin, output: process.stdout });
const clean = (t) => String(t).replace(/\s+/g, ' ').trim();
const wrap = (t, w = 110) => clean(t).replace(new RegExp(`(.{1,${w}})(\\s|$)`, 'g'), '$1\n').trim();
const todo = list.filter((p) => !done.has(p.pairId));
console.log(`\n${who}: ${done.size} labelled, ${todo.length} to go. Read eval/gold/GUIDELINES.md first.\n`);

for (const p of todo) {
  let limit = 2500;
  for (;;) {
    console.clear?.();
    console.log(`── ${p.pairId}  (${list.indexOf(p) + 1}/${list.length}) ──────────────────────────────\n`);
    const jd = clean(jobs.get(p.jobId)); const rs = clean(resumes.get(p.resumeId));
    console.log(`JOB (${jd.length} chars)\n${wrap(jd.slice(0, limit))}${jd.length > limit ? ' …' : ''}\n`);
    console.log(`RESUME (${rs.length} chars)\n${wrap(rs.slice(0, limit + 1000))}${rs.length > limit + 1000 ? ' …' : ''}\n`);
    const a = (await rl.question('Interview? 2 = good, 1 = potential, 0 = no   [m]ore, [s]kip, [q]uit > ')).trim().toLowerCase();
    if (a === 'q') { rl.close(); console.log(`saved to ${file}`); process.exit(0); }
    if (a === 's') break;
    if (a === 'm') { limit += 4000; continue; }
    if (['0', '1', '2'].includes(a)) {
      const note = (await rl.question('Note (optional, Enter to skip) > ')).trim();
      appendFileSync(file, JSON.stringify({ pairId: p.pairId, jobId: p.jobId, resumeId: p.resumeId, label: Number(a), note: note || undefined, annotator: who, at: new Date().toISOString() }) + '\n');
      break;
    }
  }
}
rl.close();
console.log(`All done. Labels in ${file}. Next: node eval/gold/agreement.mjs`);
