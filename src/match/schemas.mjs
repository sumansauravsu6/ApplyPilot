import { z } from 'zod';

// v2 decision harness shapes: documents are extracted once into these, then compared in code.

export const LEVELS = ['entry', 'mid', 'senior', 'lead', 'manager', 'director_plus', 'unknown'];

export const RequirementSet = z.object({
  role: z.object({
    title: z.string(),
    function: z.string().describe('e.g. backend engineering, accounting, business analysis'),
    level: z.enum(LEVELS),
    scope: z.string().describe('ownership, team size, budget, stakeholders, as stated or clearly implied'),
    domain: z.string().nullable(),
  }),
  requirements: z.array(z.object({
    id: z.string().describe('r1, r2, ...'),
    text: z.string().describe("the JD's own wording, one atomic requirement"),
    category: z.enum(['skill', 'experience', 'domain', 'credential', 'seniority', 'logistics']),
    importance: z.enum(['knockout', 'must', 'nice']),
    weight: z.number().describe('1-10, how much this requirement matters for doing the job'),
    skills: z.array(z.string()).describe('the concrete skills/tools/methods it names, short canonical names; empty if none'),
    minYears: z.number().nullable(),
  })),
});

export const EvidenceSet = z.object({
  profile: z.object({
    currentLevel: z.enum(LEVELS),
    functions: z.array(z.string()),
    statedYears: z.number().nullable(),
  }),
  roles: z.array(z.object({
    index: z.number(),
    title: z.string(),
    level: z.enum(LEVELS),
    start: z.string().nullable().describe('as written, e.g. "Jan 2019", "2019", "05/2017"'),
    end: z.string().nullable().describe('as written; "Present" if current'),
    domain: z.string().nullable(),
    scope: z.string().nullable(),
  })),
  evidence: z.array(z.object({
    id: z.string().describe('e1, e2, ...'),
    claim: z.string().describe('short paraphrase of what the person did or knows'),
    skills: z.array(z.string()).describe('skills/tools/methods this shows, short canonical names'),
    grade: z.enum(['listed', 'used', 'quantified']).describe('listed = only in a skills list; used = applied in a role/project; quantified = with a measurable outcome'),
    roleIndex: z.number().nullable(),
    quote: z.string().describe('verbatim excerpt from the resume, max 25 words'),
  })),
  credentials: z.array(z.object({ name: z.string(), quote: z.string() })),
});

export const Adjudication = z.object({
  verdicts: z.array(z.object({
    id: z.string().describe('requirement id'),
    verdict: z.enum(['met', 'partial', 'not_met', 'unclear']),
    evidenceIds: z.array(z.string()).describe('evidence item ids that support the verdict'),
    reason: z.string(),
  })),
  roleFit: z.object({
    seniority: z.number().describe('0-100: does the level and scope of experience match the role level and scope'),
    trajectory: z.number().describe('0-100: is this a sensible next role given the career so far'),
    overall: z.number().describe('0-100: overall, would a careful recruiter consider this person qualified for this role'),
    note: z.string(),
  }),
});
