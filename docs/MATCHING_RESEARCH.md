# Making better matching decisions with LLMs: research and the plan for ApplyPilot

## 1. Where ApplyPilot stands today (from our own evals)

Sources: `eval/results/gold-session/summary.md` and `eval/results/employer-session/summary.md`. Claude Opus 5.5 judged inside a Claude Code session using ApplyPilot's prompts; decisions were computed by ApplyPilot's code.

### Candidate side: fit judgement, 150 pairs with human labels
| | AUC fit vs no fit | Shortlist precision | Shortlist recall | κ vs human |
|---|---|---|---|---|
| ApplyPilot | **0.83** | **0.84** | 0.59 | **0.46** |
| E5-base embeddings (audit) | 0.74 | – | – | – |
| TF-IDF | 0.63 | – | – | – |
| Keyword ATS | 0.52 | – | – | – |
| Dataset labels vs human | – | – | – | 0.32 |

**What goes wrong.** Ranking is good, but recall is low: 32 of the 78 human-relevant pairs were skipped. In **28 of those 32** misses, the model's reason cites seniority, years or a leadership gap. Human labelers count those as "Potential Fit"; the model treats a level gap as disqualifying.

**Score resolution.** 100 of 150 skill-fit scores are multiples of 5. The holistic 0–100 number is coarse and clusters: the median is 15 for No Fit, 30 for Potential and 56 for Good.

### Employer side: 3 roles, 280 applicants, dataset labels
| Role | Top-10 qualified | AUC fit | Keyword ATS AUC | TF-IDF AUC |
|---|---|---|---|---|
| r1 Software Eng. Manager | **0.80** | **0.74** | 0.49 | 0.47 |
| r2 Senior Accountant | **0.80** | **0.74** | 0.47 | 0.67 |
| r3 Lead Business Analyst | 0.50 | 0.36 | 0.49 | 0.39 |

**r3 is mostly a label problem, not a screening problem.**
- The highest-scored "No Fit" applicants "led requirements elicitation with BRDs and traceability, UAT sign-off". That is core BA work.
- The lowest-scored "Good Fit" applicants have "no business analysis experience; career goal is teaching assistant".

Treat r3 as evidence for adjudicating labels, not as a model failure.

**Good vs Potential.** In all three roles, Potential Fit applicants score higher on average than Good Fit ones. This matches the audit's finding that humans can't agree on that split either (κ = −0.18), so we should not optimise for it.

**Threshold sweep.** The qualified share stays flat at about 0.59–0.69 for cut-offs from 40 to 80. The absolute score is poorly calibrated across roles, which is why the decision is now a per-role top-10 shortlist rather than a fixed cut-off.

## 2. What the research says (2024–2026)

Source tags: [PR] peer-reviewed · [Pre] preprint · [Ind] industry authors · [Mkt] vendor marketing.

### Ranking style: pointwise, pairwise, listwise
- **General ranking.** Pairwise and setwise comparison beat pointwise scoring at ranking ([PRP, NAACL'24](https://arxiv.org/abs/2306.17563) [PR]; [Setwise, SIGIR'24](https://arxiv.org/abs/2310.09497) [PR]). Setwise ("pick the best of 4", inside a heap sort) keeps most of pairwise's quality at a fraction of the calls.
- **Hiring.** LLM reranking of the top 20 adds about +9 nDCG@10 over a strong embedding retriever. Two passes help; more add little ([ConFit v3](https://arxiv.org/html/2605.09760v1) [Pre]).
- **The catch is position bias.** Across 22 LLMs and 30,800 decisions, the first-listed CV won 63.5% of the time. Pairwise prompts also showed gender effects that disappeared when the same CVs were scored one at a time ([Rozado, PeerJ CS 2026](https://arxiv.org/abs/2505.17049) [PR]).
- **What follows for us:** **pointwise is the fairer default.** Use comparison only where it pays (the top band and near the cut-off), and always run both orders.

### Reliability and calibration
- **Yes/no checklists beat holistic scales.** Breaking a holistic score into binary questions raised judge-to-judge agreement from κ 0.16 to 0.67 ([CheckEval, EMNLP'25](https://arxiv.org/abs/2403.18771) [PR]).
- **0–100 is false precision.** In practice only about 7–12 levels get used ([2610.17158](https://arxiv.org/html/2610.17158) [Pre]). This matches our finding that two-thirds of our scores are multiples of 5.
- **Same input, different score.** Repeated runs on identical input give different scores, and temperature 0 does not fix that ([2603.04417](https://arxiv.org/pdf/2603.04417) [Pre]).
- **Presentation-only edits flip decisions.** Layout, AI polish or verbosity changes alone flip 25–47% of pairwise decisions ([2609.16517](https://arxiv.org/html/2609.16517) [Pre], 7B models).
- **LLMs are lenient.** They rate more generously than recruiters and rarely abstain when candidates are equal ([2507.08019](https://arxiv.org/pdf/2507.08019), [2602.18550](https://arxiv.org/html/2602.18550v1) [Pre]).

### Decomposition and hard requirements
- **Task reasoning plus examples gets much closer to humans.** Exact matches on certifications rose from 34 to 122 ([NAACL'25 Findings](https://aclanthology.org/2025.findings-naacl.270/) [PR]).
- **Typical failure modes:** inventing requirements from the job title, missing certifications listed under a non-standard heading, and leniency on skills.
- **Hard requirements get lost.** When an LLM rewrites a query, years and degree requirements drop out, so keep them as explicit, code-checked fields ([PJB](https://arxiv.org/abs/2603.17386) [Ind/Pre]).
- **Staged calls are more consistent.** Running extraction, then evaluation, then reasoning as separate calls improves consistency ([LinkedIn LANTERN](https://arxiv.org/html/2510.05490) [Ind/Pre]).
- **Skill taxonomies.** Use embeddings to link skills to ESCO/O*NET; the LLM adds little beyond verification ([Tabiya](https://arxiv.org/html/2512.03195v1) [Pre]).

### Learning from outcomes
- **Fine-tuned models beat zero-shot frontier models.** Supervised and fine-tuned models outperform zero-shot frontier LLMs (Eightfold: AUC 0.85 vs 0.77 [Ind], vendor-authored; ConFit v3).
- **Intake context and past decisions help.** With labels from real interview advancement ([RecruitBench](https://cs191.stanford.edu/projects/Winter2026/_Aditya___Sood_.pdf), a student report): prompt-only AUC 0.62, adding retrieved past accepted candidates 0.63, adding a hiring-manager intake persona 0.66, both together 0.685. BM25 and TF-IDF were at chance.

### Bias and robustness
- **Blind screening is the right call.** Removing names removes almost all of the name-driven gender effect, while telling the model "be neutral" does nothing ([2606.18649](https://arxiv.org/html/2606.18649) [Pre]). School-prestige bias persists in 20–40% of occupations ([NAACL'25 Industry](https://arxiv.org/abs/2503.19182) [PR]).
- **Some demographic signal still leaks.** Hobbies, languages and volunteering act as proxies, and asking for explanations can amplify the bias ([2603.05189](https://arxiv.org/html/2603.05189) [Pre]).
- **LLMs prefer resumes written by the same model: 67–88% of the time** ([Xu et al., EAAMO'25](https://arxiv.org/abs/2509.00462) [PR]). That matters for a two-sided platform where the same model tailors candidates' applications and screens them. An "ignore writing origin" instruction or a mixed-model vote cut this bias by more than half.
- **Hidden prompt injection is rising.** About 1% of 196k real resumes carry hidden injections, up 7× in 18 months ([USENIX Sec'26](https://arxiv.org/html/2605.28999v1) [PR]).
  - An undefended pipeline was compromised 72 of 72 times; filtering alone still let 16.7% through.
  - Fencing resume text as data, plus trusted instructions, brought attacks to 0 ([ResumeShield](https://arxiv.org/html/2609.20188) [Pre]).
- **Formatting sways embeddings.** Markdown-only formatting raised embedding scores by 0.91 SD regardless of fit ([audit](https://github.com/nusratrita/resume-job-benchmark-audit)).

## 3. What to change in ApplyPilot, ranked

Each change names the problem it fixes, where in the code it goes, and how we measure it (G = the 150-pair human gold set, E = the employer set, C = a new counterfactual suite). Keep the thresholds fixed while measuring: the current ones were tuned on G itself.

| # | Change | Fixes | Where | Measure | Effort |
|---|---|---|---|---|---|
| 1 | **Separate "can do the work" from "level match".** The model scores capability first, then seniority as its own field (`at_level` / `one_level_below` / `far_below` / `above`). Years are computed in code from dated roles. One level below caps the result at *stretch*, never *skip*. | 28 of 32 misses were level-gap skips | `JobFit` schema, `FIT_SYSTEM`, `decideVerdict()`, profile years | G recall (now 0.59) at precision ≥ 0.80 | S |
| 2 | **Checklist scoring.** Each requirement or criterion becomes 2–3 anchored yes/no questions (evidence present? at the required depth? recent?). The 0–4 score and the fit score are computed in code from the answers; holistic 0–100 sub-scores are dropped. | Coarse, clustered 0–100 scores; unstable verdicts | `Screening`, `JobFit` schemas, `aggregate()`, `fitScore()` | G AUC (0.83), E AUC per role, run-to-run agreement on a 30-pair repeat | M |
| 3 | **Injection and presentation hardening.** Strip hidden text, zero-width characters, HTML comments and markdown styling before any model sees the text, and flag (not silently drop) what was removed. Extend canonical extraction to the candidate side. Add a rule: judge content, ignore writing style and whether AI wrote it. | Hidden injections; formatting and AI-polish sway; same-model preference across our two sides | `policy.mjs` sanitizer, `screen.mjs`, `jobs.mjs` | C: injection success rate (target 0), style-flip rate | S |
| 4 | **Counterfactual regression suite.** Swap name and pronouns, swap school prestige, rewrite with AI polish, edit markdown only, stuff keywords, inject hidden instructions. Measure how often the decision flips and the four-fifths impact ratio. Runs in CI on a fixed sample. | Unmeasured bias and robustness (legal exposure) | `eval/counterfactual.mjs` | Flip rate below 5%; no injection success | M |
| 5 | **Several samples near the cut-off.** Score 3 times only when the first score lands within ±10 of a cut-off or a top-10 boundary. Take the median per criterion; when the spread is wide, send to a human ("uncertain"). | Run-to-run variance at the decision boundary | `screenApplicant`, `evaluateJob` | Decision stability on a repeat run; extra calls ≈ 20–30% | S |
| 6 | **Comparative rerank of the top band (employer).** After pointwise screening, run a setwise pass over the top ~20 (best of 4, both orders, Bradley-Terry). Blind profiles only. | Ordering within the shortlist; absolute scores not comparable across roles | new `employer/rerank.mjs`, `rankCohort()` | E top-10 qualified; nDCG@10 | M |
| 7 | **Learn from recruiter decisions.** `decide()` already logs advance/reject and whether the human agreed. Fit per-employer weights (logistic regression over criterion answers) and a calibrated probability; pick the advance cut for a target recall. | Fixed weights and a fixed shortlist size | `employer/decide.mjs`, new `calibrate.mjs` | Held-out AUC on logged decisions | M, ongoing |
| 8 | **Hiring-manager intake and past decisions in the prompt.** A short intake form (what great looks like, deal-breakers, the team's gap) becomes a "priorities" note for the scorer. Once a role has decisions, include 2–3 past advanced and rejected blind profiles as anchors. | Rubric written from the JD alone (RecruitBench: +0.065 AUC) | `requisition.mjs`, `SCORE_SYSTEM` | E AUC with and without | M |
| 9 | **Taxonomy-backed equivalents.** Map extracted skills to ESCO/O*NET by embedding; the LLM only verifies. Equivalents then come from the taxonomy as well as the rubric author. | Missing transferable-skill credit | `sources/`, rubric `equivalents` | G recall; hidden-gem precision | M |
| 10 | **Cheap retrieval before the LLM (candidate side).** Hybrid BM25 + embedding shortlist before per-pair evaluation, with markdown stripped first. Only worth it if it beats our prefilter on our own data. | LLM cost at hundreds of jobs per day | `sources.mjs prefilter()` | Recall@50 of relevant jobs vs cost | M |

**Not recommended now:**
- **Full pairwise tournaments over all applicants:** about 700–2,000 calls per 100 applicants, and they bring in position and gender bias.
- **Listwise prompts over many CVs at once:** position bias.
- **Fine-tuning:** needs outcome data we don't have yet. Do #7 first, and that collects it.

## 4. Fixing the measurement itself
- **The dataset labels are a weak judge.** Their κ with a human is 0.32, which is below ApplyPilot's 0.46. Build a small **adjudicated set**: for E, have a person label the 60 pairs where ApplyPilot and the dataset disagree most (r3 first). Then report E against those labels.
- **Add the controls the audit recommends:** a job-blind baseline (the resume-prior shortcut) and a counterfactual flip rate.
- **Report AUC, precision/recall at the actual cut-off, and the impact ratio.** F1 alone is misleading at these base rates.

## 5. v2 (structured decision harness) vs this plan, and why it didn't move the number

v2 (`docs/DECISION_HARNESS.md`, `src/match/`): extract requirements and evidence once, compare per requirement, adjudicate the unclear ones, add a role-level judgement, fit the weights. On the 150 gold pairs it scored AUC 0.79–0.81 against v1's 0.83, and the hybrid scored 0.82.

### Overlap with section 3
| Plan item | v2 |
|---|---|
| #2 checklist scoring | **Built** (per-requirement verdicts). Fitted alone it reaches 0.75, so decomposing the JD's own requirements doesn't beat a holistic judgement |
| #1 seniority as its own signal | **Built**, as the role-level judgement (seniority, trajectory), but used only as weighted features |
| #9 taxonomy | **Built** (ESCO + alias glossary) |
| #7 learn the weights | Fitted on the 150 eval pairs (8 features); recruiter decisions not used yet |
| #3 injection / hidden-text stripping | Designed, **not implemented** in `src/match/` |
| #4 counterfactual / perturbation suite | Designed, **not run** |
| #5 repeat scoring near the cut-off, #6 top-band rerank, #8 intake note | Not in v2 |

### Why it didn't improve: the eval is saturated (computed on the audit's label files)
| Agreement on fit vs no fit | Pairs | Raw agreement | κ |
|---|---|---|---|
| Labeler vs a second human annotator | 40 | 0.55 | **0.09** |
| Labeler vs their own re-label | 30 | 0.70 | **0.43** |
| **v1 vs labeler** | 150 | 0.73 | **0.46** |

v1 already agrees with the labeler as well as the labeler agrees with themself, and a second person barely agrees at all. The AUC confidence interval is ±0.06. So on this set, a matcher better than v1 would score about the same as v1. "Didn't improve" means "this eval can't tell", not "v2 is no better".

### What the v1/v2 comparison does show
- **They agree on 49 of their 55 shortlisted pairs, and 88% of those are relevant.** In the 12 pairs where only one of them shortlists, v2's picks were relevant 5 of 6 times and v1's 3 of 6. Too few to prove anything, but a hint that v2 is a good second opinion.
- **Both reject 89 pairs, and 30% of those are labelled relevant.** Read by hand, these are mostly label noise: a .NET developer marked "Good Fit" for a Salesforce architect role.
- **A seniority "rescue" helps a little.** Promoting v1 skips where v2 finds at least 40% of must-have credit recovers 8 pairs, 6 of them relevant (+6 of 78 relevant found, precision 0.75).

### What to do next
1. **Stop tuning against the 150 gold pairs.** They can't measure the next improvement.
2. **Build labels that can discriminate.**
   - About 100 pairs, each labelled by three people, majority vote. Ask a decision-shaped question ("would you invite this person to a screening call?") and report the raters' κ.
   - For employers, use ranking labels ("pick the best 5 of these 20"). People agree on relative choices more than on absolute grades.
   - The best labels are outcomes: recruiter advance/reject on the platform, which `decide()` already logs.
3. **Measure v2 where it can win; none of these need labels.**
   - Flip rate under re-layout, AI polish and keyword stuffing.
   - Injection success.
   - Whether every verdict's quote really appears in the resume.
   - Recruiter time per decision with and without Fit & Gap.
4. **Ship the hybrid as a triage policy, not a blend.**
   - v1 ranks.
   - Where v1 and v2 agree, the decision is high-confidence (88% precise on gold).
   - Where they disagree (about 8% of pairs), a person reviews, with v2's Fit & Gap as the briefing.
   - Add the must-credit rescue for v1 skips as a "stretch" suggestion.
5. **Spend v2's extra cost only where it's used:** the shortlist, the disagreement band, and the feedback to candidates who aren't advanced. Not every pair.

## Suggested order
1. **#1 + #3 + #4** first. They're small, they target the biggest measured miss (seniority) and the biggest risk (injection and bias), and #4 gives the test bed for everything after.
2. **#2 + #5.** These matter most at volume: steadier scores and steadier decisions near the cut-off.
3. **#7 + #8** once real recruiter decisions are flowing on the platform.
4. **#6, #9, #10** when the volume of jobs and applicants justifies them.
