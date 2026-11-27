# Market research: what employers and candidates need (Nov 2026)

Directional numbers. Many sources are vendor blogs reporting on their own customers; where sources disagree, treat the figure as a range. Every design decision in ApplyPilot that comes from this brief is marked **→ ApplyPilot**.

## Employer side

### How screening works today
- **Application flood.** Greenhouse: median 244 applications per role in 2025 (116 in 2022). Applications per recruiter rose from 146 to 746 while TA teams shrank ~56%. Time-to-fill went from 43.6 to 59.7 days. LinkedIn: ~11,000 applications per minute, up 45% YoY.
- **AI on both sides.** 74% of seekers use AI and 22% use auto-apply bots. In a Robert Half survey, 67% of hiring managers say AI-generated applications slow hiring, and 65% say polished resumes hide real skill. Gartner projects 1 in 4 applicants could be fraudulent by 2028.
- **ATS ranks more than it rejects.** 92% of recruiters say their ATS does not auto-reject on content, but 99.7% use keyword filters to sort, so a low rank means the resume is never read. Hard auto-rejects come from knockout questions (work authorization, license, location).
- **Recruiter attention.** 7–11 seconds for the first skim; about 1.5 minutes for resumes that pass it.
- **What predicts performance** (Sackett et al. 2022): structured interviews ρ=.42, job knowledge .40, work samples .33. Unstructured interviews score .19 and years of experience .07.
  **→ ApplyPilot:** the screening rubric also produces a structured interview kit with written rating anchors; years of experience is never a criterion on its own.

### What employers want
- Skills-based hiring is claimed by 85% of employers but changes few hires in practice. Matching on skills instead of titles grows the talent pool 6–16x (LinkedIn).
- 78% have hired someone technically strong who failed on soft skills or culture.
- Typical rubric dimensions: must-have skills and qualifications, nice-to-haves, depth and recency of experience, **evidence of impact**, role competencies with anchors, values and behaviours, salary-band fit, communication.
  **→ ApplyPilot:** requisition → weighted rubric with these dimension types; the employer edits weights before screening.

### Pain points
- **False negatives.** Only 21% of recruiters are confident their systems don't reject qualified people. HBS "Hidden Workers": ~27M US workers are filtered out by rigid criteria.
  **→ ApplyPilot:** a "hidden gem" flag when the agent's evidence score is far above a keyword-ATS score.
- **No feedback.** 56% of rejected candidates get none (CandE 2025). Specific feedback raises willingness to refer by 69%; 79% would reapply after feedback.
  **→ ApplyPilot:** every rejection gets specific, job-related feedback plus alternate-role suggestions.
- **Cost and time.** $5.5k average cost per non-executive hire (SHRM); median time-to-fill ~39 days.
- **Bias.** LLM embedding models preferred white-associated names 85% of the time (UW, AIES 2024).
  **→ ApplyPilot:** blind profile; the scorer never sees name, contact details, photo, age signals, graduation years or address.

### Law and compliance
| Rule | Status | What it requires |
|---|---|---|
| NYC Local Law 144 | In force | Annual independent bias audit, published summary, candidate notice 10 business days before use |
| EU AI Act (hiring = high-risk) | Obligations from 2 Dec 2027; GDPR Art. 22 applies now | Risk management, logging, human oversight, documentation |
| Colorado SB 26-189 | From 1 Jan 2027 | Notice, explanation of adverse decisions, human review, 3-year record retention |
| Illinois HB 3773 | In force since 1 Jan 2026 | No discriminatory effect, no zip-code proxies, notice |
| Title VII / ADEA / ADA; *Mobley v. Workday* | Ongoing | A vendor can be liable as the employer's agent (ADEA collective certified May 2025) |

**→ ApplyPilot:** a human signs off every reject or advance; each adverse decision is explained; protected attributes and their proxies are excluded in code; an append-only audit log keeps the rubric version, evidence and overrides; an adverse-impact report computes selection rates and four-fifths impact ratios from voluntary, separately stored demographics.

## Candidate side

### What seekers value
- Pay comes first (42% name it their top goal), then flexibility, then growth. 83% prefer remote or hybrid. Only 29% of postings show salary.
- Filters beyond job title: comp floor, remote/location, seniority, stack, company stage and funding, visa sponsorship, stability. 72% say the role they were offered differed from the posting.
  **→ ApplyPilot:** a structured preference model with dealbreakers; postings without a salary or that look stale are flagged.

### What converts
- A cold application converts to an interview 2–3% of the time. Applying on the company career page converts at 6.9%, versus 1.95% on LinkedIn.
- Referrals are ~2% of applications but 11–19% of hires; referred candidates are hired up to 11x more often.
- Follow-up norm: wait 5–7 business days, send at most two follow-ups (around day 7–10 and day 21–28), and send a thank-you within 24 hours of an interview.
  **→ ApplyPilot:** a referral-first route where contacts exist, direct ATS/career-page sources, and a follow-up schedule of day 7 and day 21 with a cap of two.

### What's wrong with existing tools
- **Auto-apply bots** (LazyApply, Sonara, AIApply): spray-and-pray, silent submission failures (25–40% reported), ATS spam flags, Trustpilot ratings of about 2.1–2.4, and LinkedIn bans (User Agreement §8.2).
- **Copilots** (Simplify, Jobright, Teal, Huntr) autofill or track but leave the decision to the user. LinkedIn's own Apply Assistant (Jun 2026) requires approval before submitting.
  **→ ApplyPilot:** applies only above a fit threshold, with daily and per-company caps, duplicate blocking, and human approval before any submit or message.

### Company research signals
86% check ratings before applying; signals include funding, layoffs, leadership churn, review recency, hiring momentum and news.
**→ ApplyPilot:** a company brief with a source and date for every fact, and decision signals for joining.

## Requirements this produced
1. Evidence-based rubric scoring; missing evidence counts as *unknown*, not zero.
2. Must-haves are separate from nice-to-haves; only employer-confirmed knockouts can filter, and even those go to a human.
3. Protected attributes and proxies are redacted before scoring.
4. Human approval gates on both sides (submit, send, reject, advance).
5. Every adverse decision comes with an explanation and alternate-role suggestions.
6. Candidate notice of AI use and a right to human review.
7. Append-only audit log (inputs hash, model, rubric version, scores, evidence, overrides).
8. Adverse-impact monitoring (four-fifths rule) from voluntary, separately stored demographics.
9. Quality over volume: fit threshold, rate limits, duplicate blocking, no bots on platforms that ban them.
10. Truthfulness guardrail: tailoring may never invent skills, titles or metrics.
11. Structured candidate preferences; flags for stale postings and missing salary.
12. Company intelligence with a source for every fact.
13. Referral-first channel guidance and follow-up norms.
14. Structured interview kit generated from the same rubric.

## Sources
Greenhouse 2025 Workforce & Hiring Report · Semafor (Jun 2025) · herohunt.ai · TestGorilla State of Skills-Based Hiring 2025 · CandE 2025 benchmark (survale.com) · SHRM cost-per-hire (interviewcost.com) · Sackett et al. 2022 (SIOP TIP) · University of Washington (Oct 2024) · eightfold.ai, noon.ai, warden-ai.com (AI hiring law) · Justia (820 ILCS 42) · National Law Review, Cooley (EEOC guidance) · Holland & Knight, Warden (*Mobley v. Workday*) · Huntr Q2 2025 job search trends · careerml.com, staffinghub.com (referrals) · careerbldr.com, noxjobs.com (follow-up) · backdoorai.app, remotejobassistant.com, shortlisted.site (auto-apply criticism) · simplify.jobs, tryhired.co · LinkedIn Hiring Assistant 2 (news.linkedin.com) · Glassdoor blog.
