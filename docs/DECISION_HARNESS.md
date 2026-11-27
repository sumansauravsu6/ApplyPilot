# Decision harness v2: extract, normalize, compare, adjudicate

Proposal to replace "give the LLM the resume and the JD and ask for a score" with a structured harness:
requirements are extracted from the JD, evidence is extracted from the resume, the two are compared item by item, and
each decision is explained per requirement. This document covers what the market does, what our own data says,
the design, and how we will know whether it is better.

## 1. What others do (research, Nov 2026)

| Product | How it decides | Explanation |
|---|---|---|
| Workday HiredScore | A–D grade. All *basic* qualifications met → A/B, otherwise C/D. Preferred ones split A/B and C/D. Since Aug 2026 an LLM judges each qualification against the parsed resume (opt-in). | "Fit & Gap" view: met/not met per qualification, a reason, a link to the resume section |
| LinkedIn Hiring Assistant | An LLM turns the JD into required and preferred qualifications that **the recruiter edits**. Retrieval (boolean + semantic), then re-ranking, then an LLM judges each candidate per qualification. Skills Graph: ~39k skills, 374k aliases, parent/child lineage. | Per qualification, with evidence |
| Eightfold | Hybrid: embeddings + structured features ("knows the skill", "used it recently") + a career-path model. Distinguishes inferred from stated skills. Reports AUC 0.85 vs 0.77 for general LLMs. | Score 0–5, missing skills |
| Ashby / Gem | Recruiter-written criteria. LLM verdict per criterion: Meets / Does not meet / Undecided, with citations. Ranked by share met (Ashby) or weighted, with starred criteria worth 5–10x (Gem). Personal details stripped first. | Per criterion with citations |
| Textkernel | Parse, then normalize to its taxonomy (mapped to O*NET/ISCO) with confidence. Match on normalized concepts only. | "Explainable to each detail" |
| Teal / Simplify / Jobright (candidate side) | Keyword coverage % or opaque sub-scores. A listed skill counts the same as a proven one; little attention to seniority. | Weak, and users complain about it |

**Takeaways**
- Employer-side tools have converged on per-requirement verdicts with evidence: Workday, LinkedIn, Ashby and Gem all do it. So structure alone is no longer a differentiator; it's the expected standard.
- Candidate-side tools are still keyword black boxes. **Nobody shows the candidate the same per-requirement evidence the employer sees.** That's the opening.
- Research shows LLM screeners **reverse 30–41% of decisions after edits that keep the same competence** (layout, AI polish). LLMs prefer resumes they rewrote themselves 68–88% of the time. About 1% of real resumes contain hidden keyword stuffing or injections. Seniority is the hardest dimension to judge: 72% recruiter agreement in a deployed structured system.
- **Skill taxonomies:** ESCO (~13.9k skills, free, keyless API, essential vs optional skills per occupation) and O*NET (free) are usable. Lightcast Open Skills is **no longer free for commercial use** (since Apr 2026).

Sources: see the research brief in this session. Key ones: Workday HiredScore docs (grades, Fit & Gap, Aug 2026 release notes); LinkedIn engineering blog (Skills Graph) and AI transparency page; Eightfold engineering blog and arXiv 2507.02087; Ashby and Gem help docs; arXiv 2610.03112 (8-dimension structured matcher); 2609.16517 (presentation sensitivity); 2509.00462 (LLM self-preference); 2407.20371 (embedding name bias); Duke Pratt (resume injection); ESCO API; O*NET; Lightcast Open Skills FAQ.

## 2. What our own data says

We already had per-requirement ratings as a by-product of the 150 human-labelled candidate-side judgements. Building a score from those ratings alone:

| Score built from | AUC vs human labels |
|---|---|
| Holistic skill-fit (current) | **0.82** |
| Averaging requirement ratings (must 80% / nice 20%) | 0.75 |
| Share of must-haves met | 0.68 |
| 50/50 blend | 0.79 |

**Naive decomposition loses to the holistic judgement.** A checklist flattens what the holistic view weighs: which must-have really matters, seniority and scope, whether experience is central and recent or a passing mention. The research shows the same thing: seniority sits outside the skill list, and it's the hardest part. Those ratings had no weights, no evidence grading and no seniority check, so this isn't a verdict on the design below. But it sets the bar: **v2 must keep a role-level judgement next to the checklist, and learn how to combine them**, rather than replacing one with the other.

## 3. Design

```
JD ──extract once──▶ requirements[]  ─┐                       ┌─▶ per-requirement Fit & Gap (both sides see it)
                     role profile     │   normalize (ESCO +   │
Resume ─extract once─▶ evidence[]     ├─▶ alias glossary) ──▶ match ──▶ adjudicate unclear ──▶ aggregate ──▶ decision
                     timeline (code)  │   tiered credit        │   (LLM, batched,          (code, fitted
                     seniority/scope ─┘                        │    quotes verified)        on eval data)
                                                               └─▶ role-level judgement: seniority, scope, trajectory
```

**1. Extract once per document.** Cache by content hash + prompt version + model.
- **JD → atomic requirements**: one skill, credential or condition each. Fields:
  - `category`: skill / experience / domain / credential / seniority-scope / logistics
  - `importance`: must / nice / knockout
  - `weight`
  - `jdText` (the JD's own wording) and `section`
  - optional `minYears` and `recency`

  Plus a **role profile**: function, level, scope (team size, budget, ownership). On the employer side this replaces today's rubric, and the recruiter confirms and edits it (as LinkedIn and Ashby do). The candidate side uses the same extraction.
- **Resume → evidence items**: `{ claim, canonicalSkills[], grade: listed | used-in-role | quantified-outcome, roleIndex, quote }`. Plus a **timeline**: roles with dates, with months per skill and recency **computed in code** by merging overlapping date ranges, so overlapping jobs are never counted twice. Plus seniority and scope signals.

**2. Normalize.**
- Map skills to ESCO ids plus our own alias glossary (the "new terms" glossary from earlier).
- Unknown terms: embedding similarity against the glossary, then a one-off definition lookup that is saved for reuse.
- Credit is tiered: exact 1.0 › synonym 1.0 › parent/child or adjacent 0.6 › none. Inferred credit is always shown as inferred.

**3. Match per requirement, deterministic first.**
- **Settled in code:** canonical-id matches, years and recency (from the timeline), and credentials. The verdict is **Met / Partial / Not met / Unclear**.
- **Evidence grading:** a skill that is only *listed* gets less credit than one *used in a role*, which gets less than a *quantified outcome*. This is also the defence against keyword stuffing.

**4. Adjudicate only the unclear cases.** One batched LLM call per pair, covering only the requirements the code couldn't settle. It is given the requirement and the top resume passages for it (retrieved by embedding), not the whole resume. It returns a verdict and a verbatim quote. **Code checks that each quote really appears in the resume**; a verdict whose quote isn't found becomes Unclear.

**5. Role-level judgement, kept separate.** One short LLM judgement of seniority, scope and trajectory against the role profile. This preserves what the holistic score captures (section 2). The judge is told to ignore writing style and provenance (the self-preference finding).

**6. Aggregate in code.**
- Must-haves act as a gate, A/B vs C/D style: any knockout or must-have Not met → never auto-advanced; it goes to a human.
- Then a score combining the weighted requirement score, the role-level judgement, and the share of Unclear verdicts. **The weights are fitted on our labelled eval data** with a simple logistic regression: a few readable weights, not a black box. They are re-fitted whenever the eval grows.

**7. One representation, both sides.** The same Fit & Gap table drives:
- the employer shortlist and feedback ("you didn't show X; here is how to show it")
- candidate evaluation, tailoring ("lead with the evidence for requirement 3") and interview prep (probe the Unclear items)

Keeping candidate and employer on the same evidence is the part no competitor does.

**8. Robustness.**
- Strip instruction-like text and hidden or tiny text before any LLM call.
- Flag stuffing (many listed-only skills with no supporting evidence).
- Run a **perturbation suite**: the same resume re-laid-out, AI-polished and stuffed. Track the **flip rate** alongside accuracy.

**Cost.** Extraction happens once per document, not once per pair. Per pair: deterministic matching plus one short adjudication call (only if something is unclear) plus one short role-level call. Expect it to be cheaper than today's one-large-call-per-pair, especially for candidates scanning many jobs or employers screening many resumes.

## 4. How we decide if v2 is better

Run v1 and v2 on the same data, with the in-session judging we already use (no API key needed):

| Check | Data | v1 today | v2 must |
|---|---|---|---|
| Candidate fit | 150 human-labelled pairs | AUC 0.83, shortlist P 0.84 / R 0.59 | AUC ≥ 0.83, same or better P/R |
| Employer ranking | roles r1, r2 (~193 applicants) | AUC 0.74, 8/10 qualified in top 10 | ≥ v1 |
| Stability | 20 resumes × 3 perturbations (layout, AI polish, stuffing) | not measured | flip rate measured; lower than v1 |
| Explanation | sample of 20 pairs | free text | every verdict has a verified quote |
| Cost | per pair, measured | measured from the pilot | lower than v1 |

Ablations, to learn what actually helps: requirements only / + evidence grading / + role-level judgement / + fitted weights.

**If v2 doesn't beat v1 on accuracy, we still keep its Fit & Gap output for explanation, but let v1's holistic score lead the ranking.** That's a hybrid, and it's still a step up for both sides.

## 5. Open risks
- **Extraction errors compound:** a missed requirement can't be matched. Mitigations: recruiter confirmation on the employer side; requirement-count sanity checks; spot audits.
- **Seniority is inherently noisy** (72% recruiter agreement in published work). Keep it a separate, visible signal; don't bury it in the score.
- **Our labels are small and noisy** (150 human pairs, 3 roles). The fitted weights should stay few and be re-checked as data grows.
- **Legal:** per-requirement scores are the kind of output now being litigated (*Mobley v. Workday*; *Kistler v. Eightfold* on FCRA). Explanations help compliance but don't replace a legal review.

## 6. Result of the head-to-head (Nov 2026)
Built in `src/match/` and run on the 150 human-labelled pairs (full results: `eval/results/v2-gold/summary.md`):

| | AUC vs human labels |
|---|---|
| v1 holistic judge (shipped) | **0.83** |
| v2 structured, fitted weights (cross-validated) | 0.79–0.81 |
| v1 + v2 features (hybrid) | 0.82 |

**Decision:** v1's holistic score keeps ranking and deciding. v2 becomes the **explanation layer**: per-requirement Fit & Gap with verified evidence, for recruiter review, candidate feedback, tailoring and interview probes. Gates apply only to knockouts and to recruiter-confirmed must-haves; JDs mark too many things "must" for auto-extracted musts to gate (78% of pairs would fail one). Still to test: stability under perturbation (re-layout, AI polish, stuffing), where evidence-checked verdicts may beat the holistic score.
