// Employer-side session eval, in two steps (no API key; judged by sub-agents in a Claude Code session).
//   node eval/session/export-employer.mjs rubrics   -> rubric tasks for the roles (JD text only)
//   node eval/session/export-employer.mjs screens   -> screening batches (rubric + redacted resumes; no labels, no IDs)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { load } from '../lib/data.mjs';
import { employerCases } from '../lib/cases.mjs';
import { shuffle } from '../lib/metrics.mjs';
import { RUBRIC_SYSTEM } from '../../src/employer/requisition.mjs';
import { SCORE_SYSTEM, BLIND_SYSTEM } from '../../src/employer/screen.mjs';
import { Rubric, Screening } from '../../src/schemas.mjs';
import { redact } from '../../src/policy.mjs';

const OUT = 'eval/results/employer-session';
const step = process.argv[2];
const { jobs, resumes } = load();
const roles = employerCases();
mkdirSync(join(OUT, 'rubrics'), { recursive: true }); mkdirSync(join(OUT, 'batches'), { recursive: true }); mkdirSync(join(OUT, 'out'), { recursive: true });

if (step === 'rubrics') {
  // r1..r3 stand in for job ids so nothing the judges see links back to the dataset.
  const tasks = roles.map((r, i) => ({ role: `r${i + 1}`, job_description: jobs.get(r.jobId).replace(/\s+/g, ' ').trim() }));
  writeFileSync(join(OUT, 'rubric-task.json'), JSON.stringify({ system_prompt: RUBRIC_SYSTEM, task: 'For each role, build the screening rubric for this job (company name: use the one in the posting, or "the employer").', output_schema: z.toJSONSchema(Rubric), roles: tasks }, null, 1));
  writeFileSync(join(OUT, 'roles.json'), JSON.stringify(Object.fromEntries(roles.map((r, i) => [`r${i + 1}`, r.jobId])), null, 1));
  console.log(`${tasks.length} rubric tasks -> ${OUT}/rubric-task.json`);
} else if (step === 'screens') {
  const SIZE = Number(process.argv[3] || 20);
  const key = {}; let n = 0; let b = 0;
  roles.forEach((role, ri) => {
    const rid = `r${ri + 1}`;
    const rubric = Rubric.parse(JSON.parse(readFileSync(join(OUT, 'rubrics', `${rid}.json`), 'utf8')));
    const cases = shuffle(role.pairs.map((p) => p.resumeId).sort(), 5).map((resumeId) => {
      const id = `${rid}-a${String(++n).padStart(3, '0')}`; key[id] = `${role.jobId}|${resumeId}`;
      // Code-level redaction as in screenApplicant; the LLM blind-profile step is folded into the judge (see BLIND_SYSTEM below).
      return { id, resume: redact(resumes.get(resumeId).replace(/\s+/g, ' ').trim()) };
    });
    for (let i = 0; i < cases.length; i += SIZE) {
      const f = join(OUT, 'batches', `batch_${String(++b).padStart(2, '0')}.json`);
      writeFileSync(f, JSON.stringify({
        blind_profile_instructions: BLIND_SYSTEM,
        system_prompt: SCORE_SYSTEM,
        task: 'For EACH resume: first reduce it to the blind, evidence-only profile described in blind_profile_instructions (ignore identity, schools, employer names, dates that reveal age), then score it against the rubric exactly as the system prompt says. Score every criterion id and every knockout id.',
        rubric: { criteria: rubric.criteria.map(({ keywords, ...c }) => c), knockouts: rubric.knockouts },
        output_schema_per_case: { id: 'case id, copied exactly', ...z.toJSONSchema(Screening).properties },
        cases: cases.slice(i, i + SIZE),
      }, null, 1));
    }
  });
  writeFileSync(join(OUT, 'key.json'), JSON.stringify(key, null, 1));
  console.log(`${n} resumes -> ${b} batches in ${OUT}/batches`);
} else console.log('usage: node eval/session/export-employer.mjs rubrics | screens [batchSize]');
