// v2 matcher eval, judged inside a Claude Code session (no API key). Steps:
//   node eval/v2/pipeline.mjs extract   [--set gold|employer]   -> extraction batches (JDs, resumes) for sub-agents
//   node eval/v2/pipeline.mjs adjudicate [--set ...]             -> runs code matching, writes adjudication batches
//   node eval/v2/pipeline.mjs status     [--set ...]             -> what's done / missing
// Then: node eval/v2/score.mjs --set gold
// Sub-agents see only document text (blind ids J../R..), ApplyPilot's v2 prompts and the output JSON Schema.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { load } from '../lib/data.mjs';
import { humanGoldCases, employerCases } from '../lib/cases.mjs';
import { EVIDENCE_SYSTEM, REQUIREMENTS_SYSTEM } from '../../src/match/extract.mjs';
import { ADJUDICATE_SYSTEM, adjudicationInput } from '../../src/match/adjudicate.mjs';
import { Adjudication, EvidenceSet, RequirementSet } from '../../src/match/schemas.mjs';
import { decide } from '../../src/match/index.mjs';

const step = process.argv[2];
const SET = process.argv.includes('--set') ? process.argv[process.argv.indexOf('--set') + 1] : 'gold';
const DIR = join('eval/results', `v2-${SET}`);
for (const d of ['extract/batches', 'extract/out', 'adjudicate/batches', 'adjudicate/out']) mkdirSync(join(DIR, d), { recursive: true });
const { jobs, resumes } = load();
const pairs = SET === 'gold' ? humanGoldCases() : employerCases().slice(0, 2).flatMap((c) => c.pairs);
const clean = (t) => t.replace(/\s+/g, ' ').trim();

// blind document ids
const jobIds = [...new Set(pairs.map((p) => p.jobId))].sort(); const resIds = [...new Set(pairs.map((p) => p.resumeId))].sort();
const docKey = { ...Object.fromEntries(jobIds.map((id, i) => [`J${String(i + 1).padStart(2, '0')}`, id])), ...Object.fromEntries(resIds.map((id, i) => [`R${String(i + 1).padStart(3, '0')}`, id])) };
const blindOf = Object.fromEntries(Object.entries(docKey).map(([b, id]) => [id, b]));
const readOut = (sub) => Object.assign({}, ...readdirSync(join(DIR, sub, 'out')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(DIR, sub, 'out', f), 'utf8'))));

if (step === 'extract') {
  writeFileSync(join(DIR, 'doc-key.json'), JSON.stringify(docKey, null, 1));
  const write = (prefix, ids, system, schema, size, textOf) => {
    let n = 0;
    for (let i = 0; i < ids.length; i += size) {
      const docs = ids.slice(i, i + size).map((id) => ({ id: blindOf[id], text: clean(textOf(id)) }));
      writeFileSync(join(DIR, 'extract/batches', `${prefix}_${String(++n).padStart(2, '0')}.json`), JSON.stringify({ system_prompt: system, output_schema: z.toJSONSchema(schema), documents: docs }, null, 1));
    }
    return n;
  };
  const nj = write('jd', jobIds, REQUIREMENTS_SYSTEM, RequirementSet, 14, (id) => jobs.get(id));
  const nr = write('resume', resIds, EVIDENCE_SYSTEM, EvidenceSet, 10, (id) => resumes.get(id));
  console.log(`${jobIds.length} JDs -> ${nj} batches, ${resIds.length} resumes -> ${nr} batches in ${DIR}/extract/batches`);
} else if (step === 'adjudicate') {
  const ext = readOut('extract');
  const pairKey = {}; const items = []; let n = 0; let settledByCode = 0; let total = 0; let dropped = 0;
  for (const p of pairs) {
    const req = RequirementSet.parse(ext[blindOf[p.jobId]]); const evi = EvidenceSet.parse(ext[blindOf[p.resumeId]]);
    const d = decide(req, evi, resumes.get(p.resumeId));
    const pid = `P${String(++n).padStart(3, '0')}`; pairKey[pid] = `${p.jobId}|${p.resumeId}`;
    total += d.results.length; settledByCode += d.results.length - d.toAdjudicate.length; dropped += d.droppedEvidence;
    items.push({ id: pid, data: adjudicationInput(req, d.evidence, d.results, d.toAdjudicate) });
  }
  writeFileSync(join(DIR, 'pair-key.json'), JSON.stringify(pairKey, null, 1));
  const size = 10; let b = 0;
  for (let i = 0; i < items.length; i += size) writeFileSync(join(DIR, 'adjudicate/batches', `adj_${String(++b).padStart(2, '0')}.json`), JSON.stringify({ system_prompt: ADJUDICATE_SYSTEM, output_schema: z.toJSONSchema(Adjudication), pairs: items.slice(i, i + size) }, null, 1));
  console.log(`${items.length} pairs -> ${b} adjudication batches. Requirements settled by code: ${settledByCode}/${total} (${Math.round((100 * settledByCode) / total)}%). Evidence items dropped as unverifiable: ${dropped}.`);
} else if (step === 'status') {
  const ext = readOut('extract'); const missing = Object.keys(docKey).filter((k) => !ext[k]);
  const bad = Object.entries(ext).filter(([k, v]) => !(k.startsWith('J') ? RequirementSet : EvidenceSet).safeParse(v).success).map(([k]) => k);
  console.log(`extractions: ${Object.keys(ext).length}/${Object.keys(docKey).length}; missing ${missing.join(' ') || 'none'}; invalid ${bad.join(' ') || 'none'}`);
  if (existsSync(join(DIR, 'pair-key.json'))) { const adj = readOut('adjudicate'); console.log(`adjudications: ${Object.keys(adj).length}/${Object.keys(JSON.parse(readFileSync(join(DIR, 'pair-key.json'), 'utf8'))).length}`); }
} else console.log('usage: node eval/v2/pipeline.mjs extract|adjudicate|status [--set gold|employer]');
