# Gold-set labelling guidelines

These labels become ApplyPilot's ground truth. Every accuracy number, threshold and model choice is decided against them, so consistency matters more than speed.

## The question
For each (job, resume) pair, answer:

> **Would a reasonable hiring manager for this exact job want to interview this person, based only on what the resume shows?**

| Label | Meaning | Typical signs |
|---|---|---|
| **2 = Good fit** | Yes, clearly worth interviewing | Does the core of the job today. Gaps are minor or learnable on the job. Level matches or is one step off. |
| **1 = Potential** | Maybe; a reasonable manager might interview | Strong transferable background with one or two real gaps, or a level stretch of about one step, or an adjacent function. |
| **0 = No fit** | No | Different profession or function, missing several core requirements, or a level gap of two or more steps (e.g. student for a lead role). |

## Rules
1. **Judge the core, not the wish-list.** Job descriptions over-specify. Decide which 3–5 requirements the job really can't do without, and judge against those. Missing "nice to have" items never makes a 0.
2. **Seniority counts.** A level gap of two or more steps (entry → lead/manager, technician → engineering manager) is a 0, even if the skills overlap. Over-qualified by a lot is at most a 1.
3. **Transferable experience counts.** Same capability, different tool (PostgreSQL vs MySQL, Pulsar vs Kafka) is a match. Same domain, different title is fine.
4. **Missing information is not evidence of absence**, but don't invent experience the resume doesn't show. If the core skill is simply not there, it's not there.
5. **Ignore everything irrelevant to doing the job:** name, gender, age, nationality, school prestige, gaps in employment, writing style and polish, formatting.
6. **Location, salary and work authorization:** ignore them unless the job states them as hard requirements and the resume clearly conflicts.
7. **Don't look at the dataset's own label** or anyone else's label before deciding.
8. **Unsure between two labels?** Pick the lower one and write a short note. Notes on hard cases are the most valuable part of the gold set.

## Process
1. Two people label every pair independently: `node eval/gold/label.mjs --annotator <your-name>`
2. `node eval/gold/agreement.mjs` computes agreement (Krippendorff's alpha; target above 0.6) and writes `eval/gold/adjudicate.md` with the pairs where you disagree.
3. Discuss each disagreement and record the final label in `eval/gold/adjudicated.jsonl` (the script tells you the format). If you can't agree, mark it `"exclude": true`; those pairs are dropped rather than guessed.
4. `node eval/gold/agreement.mjs` again writes `eval/gold/gold.jsonl`, which the evals then use.

Budget: about 1–2 minutes per pair, so 400 pairs ≈ 8–12 hours per annotator. The first 150 pairs overlap the audit paper's human labels; that lets us measure how our standard compares with theirs.
