import { z } from 'zod';

// Shared shapes for structured outputs. Every judgement carries its evidence, so a human can check it.

// ---------- Candidate ----------
export const CandidateProfile = z.object({
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  location: z.string().nullable(),
  links: z.array(z.string()).describe('URLs on the resume: GitHub, portfolio, LinkedIn'),
  headline: z.string().describe('one-line professional summary'),
  yearsExperience: z.number().nullable(),
  skills: z.array(z.object({ name: z.string(), level: z.enum(['familiar', 'working', 'strong', 'expert']), evidence: z.string() })),
  experience: z.array(z.object({
    title: z.string(), company: z.string(), start: z.string().nullable(), end: z.string().nullable(),
    highlights: z.array(z.string()).describe('achievements as written on the resume, metrics kept verbatim'),
  })),
  projects: z.array(z.object({ name: z.string(), summary: z.string(), tech: z.array(z.string()), impact: z.string().nullable() })),
  education: z.array(z.object({ degree: z.string(), institution: z.string(), year: z.string().nullable() })),
  certifications: z.array(z.string()),
});

export const JobFit = z.object({
  requirements: z.array(z.object({
    requirement: z.string(),
    importance: z.enum(['must', 'nice']),
    match: z.enum(['strong', 'partial', 'transferable', 'none', 'unknown']),
    evidence: z.string().describe('the candidate fact that supports the match, or why it is missing'),
  })),
  skillFit: z.number().describe('0-100'),
  preferenceFit: z.number().describe('0-100'),
  careerValue: z.number().describe('0-100: growth, scope, learning, brand, trajectory toward the candidate goals'),
  dealbreakersHit: z.array(z.string()),
  salary: z.object({ posted: z.string().nullable(), meetsFloor: z.enum(['yes', 'no', 'unknown']) }),
  workMode: z.enum(['remote', 'hybrid', 'onsite', 'unknown']),
  visaSponsorship: z.enum(['yes', 'no', 'unknown']),
  verdict: z.enum(['apply', 'stretch', 'skip']),
  why: z.string().describe('two or three sentences a candidate can act on'),
  gapsToAddress: z.array(z.string()),
  angle: z.string().describe('the strongest story to lead with for this role'),
});

export const Tailoring = z.object({
  summary: z.string().describe('3-line resume summary for this role'),
  bulletsToLead: z.array(z.string()).describe('existing resume bullets, reworded only for emphasis, most relevant first'),
  coverNote: z.string().describe('under 180 words, specific to the company and role'),
  screeningAnswers: z.array(z.object({ question: z.string(), answer: z.string() })),
  claimsCheck: z.array(z.object({ claim: z.string(), sourceInProfile: z.string() })).describe('every factual claim used, traced to the profile'),
});

export const OutreachDraft = z.object({ subject: z.string(), body: z.string() });

// ---------- Employer ----------
export const Rubric = z.object({
  title: z.string(),
  level: z.string(),
  summary: z.string(),
  knockouts: z.array(z.object({ id: z.string(), rule: z.string(), question: z.string().describe('question to ask the candidate') }))
    .describe('only legally safe, job-related hard requirements: work authorization, required license, on-site location'),
  criteria: z.array(z.object({
    id: z.string(),
    name: z.string(),
    type: z.enum(['must_have', 'nice_to_have', 'competency', 'impact', 'values']),
    weight: z.number().describe('importance 1-10'),
    description: z.string(),
    equivalents: z.array(z.string()).describe('skills, tools or experiences that should count as equivalent evidence'),
    anchors: z.object({ '0': z.string(), '2': z.string(), '4': z.string() }).describe('what a 0, 2 and 4 look like'),
    keywords: z.array(z.string()).describe('literal keywords a classic ATS would match on (used only for the comparison)'),
  })),
  salaryBand: z.object({ min: z.number().nullable(), max: z.number().nullable(), currency: z.string().nullable() }),
});

export const BlindProfile = z.object({
  summary: z.string(),
  skills: z.array(z.string()),
  experience: z.array(z.object({ role: z.string(), domain: z.string(), durationMonths: z.number().nullable(), scope: z.string(), achievements: z.array(z.string()) })),
  projects: z.array(z.object({ summary: z.string(), tech: z.array(z.string()), impact: z.string().nullable() })),
  education: z.array(z.object({ field: z.string(), level: z.string() })),
  certifications: z.array(z.string()),
  links: z.array(z.string()),
  stated: z.object({ workAuthorization: z.string().nullable(), location: z.string().nullable(), expectedSalary: z.string().nullable(), noticePeriod: z.string().nullable() }),
});

export const Screening = z.object({
  criteria: z.array(z.object({
    id: z.string(),
    score: z.number().nullable().describe('0-4 against the anchors; null = no evidence either way (unknown), not zero'),
    evidence: z.array(z.string()).describe('verbatim quotes from the profile'),
    reasoning: z.string(),
    transferable: z.boolean().describe('credited through an equivalent rather than an exact match'),
  })),
  knockouts: z.array(z.object({ id: z.string(), status: z.enum(['pass', 'fail', 'unknown']), evidence: z.string() })),
  strengths: z.array(z.string()),
  concerns: z.array(z.string()),
  verifyInInterview: z.array(z.string()).describe('claims to probe; signals of inflated or AI-generated content'),
});

export const Feedback = z.object({
  outcome: z.enum(['advance', 'hold', 'not_selected']),
  message: z.string().describe('the email to the candidate: warm, specific, job-related, no protected characteristics'),
  strengths: z.array(z.string()),
  gaps: z.array(z.object({ gap: z.string(), howToClose: z.string() })),
  alternateRoles: z.array(z.object({ requisitionId: z.string().nullable(), title: z.string(), why: z.string() })),
});

export const InterviewKit = z.object({
  questions: z.array(z.object({ criterionId: z.string(), question: z.string(), followUps: z.array(z.string()), strong: z.string(), weak: z.string() })),
});
