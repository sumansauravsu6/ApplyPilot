import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { z } from 'zod';
import { config } from '../config.mjs';
import { documentBlock, json } from '../llm.mjs';
import { InterviewKit, Rubric } from '../schemas.mjs';
import { db, hash, id, transition, writeArtifact } from '../store.mjs';

export const RUBRIC_SYSTEM = `You are a senior talent-acquisition partner turning a job description into a structured, skills-based screening rubric.
- 5 to 9 criteria. Separate true must-haves (few) from nice-to-haves. Add at least one "impact" criterion (evidence of outcomes and scope) and the role's core competencies.
- Never use degree, years of experience, school prestige, age, gender, nationality or any protected characteristic as a criterion. Express experience as demonstrated capability instead.
- For each criterion list equivalents: adjacent tools, domains and experiences that should earn credit, so strong candidates who use different words are not missed.
- Anchors describe observable evidence for a 0, 2 and 4 score.
- Knockouts: only legally safe, job-related hard requirements (work authorization, a required license, on-site location). Leave empty if none apply.
- keywords: the literal terms a classic keyword ATS would filter on (used only to show what keyword filtering would have missed).`;

export async function createRequisition({ company, jd, location = null, remote = null }) {
  const description = readFileSync(jd, 'utf8');
  const rubric = await json({ task: 'employer.rubric', effort: config().effort.judge, schema: Rubric, system: RUBRIC_SYSTEM, documents: [documentBlock(jd)], prompt: `Company: ${company}\nBuild the screening rubric for this role.` });
  const reqId = id('req');
  const file = writeArtifact(`requisitions/${reqId}/rubric.json`, JSON.stringify(rubric, null, 2));
  db.requisitions.put({ id: reqId, company, location, remote, description, jdFile: basename(jd), rubric, rubricVersion: hash(JSON.stringify(rubric)), status: 'draft', history: [] });
  return { reqId, rubricFile: file, rubric };
}

/** The employer edits rubric.json (weights, criteria, knockouts) and approves it; only then does screening start. */
export function approveRubric(reqId, rubricFile) {
  const req = db.requisitions.get(reqId);
  const rubric = rubricFile ? Rubric.parse(JSON.parse(readFileSync(rubricFile, 'utf8'))) : req.rubric;
  return transition('requisitions', { ...req, rubric, rubricVersion: hash(JSON.stringify(rubric)) }, 'open', 'rubric approved by employer');
}

export function closeRequisition(reqId) {
  return transition('requisitions', db.requisitions.get(reqId), 'closed', 'closed by employer');
}

/** Bulk intake: resume files uploaded by the employer or exported from their ATS. */
export async function addApplicants(reqId, files) {
  const out = [];
  for (const f of files) {
    // Contact details are extracted separately from screening and never shown to the scorer.
    const contact = await json({
      task: 'employer.contact', effort: 'low', documents: [documentBlock(f)],
      schema: z.object({ name: z.string().nullable(), email: z.string().nullable(), phone: z.string().nullable() }),
      system: 'Extract only the contact details from this resume. Use null if missing.', prompt: 'Contact details:',
    });
    out.push(db.applicants.put({ id: id('cand'), requisitionId: reqId, source: 'upload', resumePath: f, contact, status: 'received' }));
  }
  return out;
}

/** Structured interview kit from the same rubric: same questions for everyone, anchored scoring. */
export async function interviewKit(reqId) {
  const req = db.requisitions.get(reqId);
  const kit = await json({
    task: 'employer.interview_kit', effort: config().effort.write, schema: InterviewKit,
    system: 'You design structured interviews. One or two behavioural or work-sample questions per rubric criterion, with follow-up probes and what a strong vs weak answer sounds like. Job-related only; nothing touching protected characteristics.',
    prompt: `Rubric:\n${JSON.stringify(req.rubric, null, 1)}`,
  });
  const md = `# Interview kit: ${req.rubric.title} (${req.company})\nRubric version ${req.rubricVersion}. Ask every candidate the same questions; each interviewer scores independently before discussing.\n\n${kit.questions.map((q) => `### [${q.criterionId}] ${q.question}\n- Follow-ups: ${q.followUps.join(' / ')}\n- Strong: ${q.strong}\n- Weak: ${q.weak}\n- Score 0-4: ____`).join('\n\n')}\n`;
  return { file: writeArtifact(`requisitions/${reqId}/interview-kit.md`, md), kit };
}
