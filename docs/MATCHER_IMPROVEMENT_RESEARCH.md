# Making the JD ↔ resume matcher better and cheaper: research and roadmap (Nov 2026)

Sources:
- three parallel research briefs, on accuracy, efficiency, and robustness/fairness/evaluation data
- an error analysis of our own matcher on 150 human-labelled pairs (`eval/results/analysis/errors.md`)

Every recommendation below says how to test it on our eval before it ships.
Caveat on sources: the accuracy brief couldn't fetch arXiv full texts, so its numbers come from abstracts and indexed excerpts. Treat single figures as directional.

## 1. Where we are

| | Today |
|---|---|
| Accuracy | AUC **0.83** vs human labels (holistic Opus judge); shortlist precision 0.84 / recall 0.59 |
| Structured v2 | 0.79–0.82; better as an explanation layer than as a ranker |
| Cost (estimated) | ~$0.05–0.09 per (resume, job) judgement; browser apply agent ~$0.5–1.4 per application |
| Where the cost goes | **Output and reasoning tokens are ~80–87%** of the per-pair cost |

## 2. What our own errors say

| Finding (150 human-labelled pairs) | Implication |
|---|---|
| **The middle band is the problem.** Pairs scoring 15–34 are 37% of all pairs and only 47% relevant, a coin flip. Below 15 is 15% relevant; 60+ is 91%. | Spend extra compute only on the uncertain band. |
| **Job-function overlap alone has AUC 0.80** (from the once-per-document extraction), almost the full judge's 0.83. | A near-free signal: use it as a prefilter and as a stacking feature. |
| **Function-overlap prefilter:** skipping its bottom 20% loses 5% of relevant pairs; TF-IDF loses 15%. | A safe prefilter must be semantic, not keyword. |
| **Level gap and years-short have AUC 0.51–0.52 against our labels.** | The literature says to model seniority, but *our labels don't reward it*. Test this only after relabelling (§5, Phase 0). |
| **Many "misses" are generous single-annotator labels** (e.g. an industrial electrician rated Good Fit for an automotive EE architecture *manager*). | Labels cap measured accuracy. Fixing the labels moves the number more than most prompt changes. |
| When v1 and v2's role judgement disagree (37 pairs), v1 is right on 31. | Reading the raw resume beats judging from extracted evidence; keep the holistic judge. |

## 3. What the research says

### Accuracy
- **Average several sampled scores instead of one** (self-consistency). Averaging the distribution of judgements beats the single most-likely one in pointwise, pairwise and listwise settings. Non-CoT scoring averaged over samples matched CoT at lower cost (2506.13639; EMNLP-25 Findings).
- **Use an anchored 0–100 scale, not 1–5.** Coarse scales create ties, and ties cost AUC.
- **Pairwise and listwise ranking beat pointwise in retrieval** (PRP: >10% nDCG on BEIR; RankGPT). But no hiring head-to-head exists, and the gain shows up *within a single JD* (ranking applicants for one role) more than in our cross-JD AUC. Relevant for the employer shortlist; less so for candidates.
- **Juries (panel of LLMs)** beat a single GPT-4 judge on 6/6 datasets at 7× lower cost (PoLL), and **halve self-preference** in hiring (2509.00462). The gain is likely smaller with frontier judges.
- **Few-shot examples help** when they are retrieved by similar role and *label-balanced*. Skewed examples inflate the acceptance rate by 20–30 points (2611.26881). On GPT-4 resume matching, CoT examples greatly improved agreement on certifications (NAACL-25 Findings).
- **Hiring-manager persona + retrieved precedent candidates:** AUC 0.62 → 0.685 on real interview outcomes (RecruitBench).
- **Decomposition** (checklists) mainly buys *consistency*: agreement between judges κ 0.67 vs 0.16 (CheckEval), with only about +0.03 accuracy. It improves accuracy only when the weights are **learned from humans** (LLM-Rubric halved error with ~600 labels). This matches what our v2 found.
- **Supervised models trained on outcomes** beat zero-shot LLMs at scale: Eightfold AUC 0.85 vs 0.77; ConFit v3 rerankers beat frontier LLMs. They need thousands of outcome labels; not feasible today.

### Efficiency
- **Lower effort + compact output:** cuts output from ~3k to ~0.6–1k tokens, −55–65% cost. Classification-style accuracy is nearly flat across effort levels; lower reasoning budgets kept or improved quality (2608.12875).
- **Cascade judge** ("Trust or Escalate"): a cheap judge decides, and the uncertain cases escalate. It guarantees a target agreement with humans at 78–87% savings. Thresholds need ~500+ labelled examples; build a *silver* set labelled by Opus.
- **Prompt caching** (resume first as the cached prefix for candidates; rubric + JD first for employers): about −10–15% of total cost here (input is a small share), plus faster responses. **Batch API −50%** for nightly feeds and bulk screening; it stacks with caching.
- **Distillation** (LinkedIn LANTERN, 2610.03112, Malt): 0.4–0.6B students keep ~89% fidelity to the teacher (95.8% recruiter agreement), run on CPU at ~$5×10⁻⁵ per resume, and LinkedIn served them at 75× throughput. They need 10⁴–10⁵ teacher labels (~$1k via batch).
- **Browser agent:**
  - Filtered accessibility-tree snapshots (742 vs 5,951 tokens), latest snapshot only, bulk fill, caching: −50–75%.
  - Per-ATS replay of recorded actions with an LLM fallback: up to −90% on templated ATSs (Greenhouse, Lever, Ashby, Workday).
  - AutoForms already turns forms into typed schemas, which is the "filtered tree" idea built in. That's an advantage we should lean on.

### Robustness and fairness
- **LLM screeners flip 29–46% of decisions** on edits that keep competence the same: layout 47%, AI polish 40%, bullets-to-prose 38%. BM25 flips 4–5% (2609.16517). **Normalise every resume to one canonical profile before scoring**, and keep evidence quotes mandatory.
- **About 1% of real resumes hide injections; more than 90% of those are hidden skills, not instructions.** So instruction hierarchy alone doesn't help. **Score only the visible text.** Detect hidden text cheaply: a rules + LLM check costs ~$0.0001 per resume at 86% precision (Duke/hireEZ, 196k resumes). Spotlighting (a randomised marker around untrusted text) cut attack success from ~50% to <3%.
- **Name removal isn't enough:** models recover demographics with 0.76 accuracy from interests and affiliations. Strip proxy fields too. A one-line "don't discriminate" prompt doesn't work; checking the reasoning won't reveal bias; **humans copy biased AI picks ~90% of the time**, so human review is not a fairness control on its own. Use counterfactual tests run in both orders with ties allowed, and audit the *tails* as well as the means.

### Evaluation data
- **Our current dataset leaks:** about 99.9% of test resumes also appear in train. Re-split, or better, build our own gold set.
- **TalentCLEF 2026 Task A** (job–person matching, English/Spanish, CC-BY, with labels on Zenodo) is the best public external benchmark. PJB and RecruitBench aren't downloadable.
- **Labelling:** a requirement-level rubric plus an overall rating; 2–3 annotators with adjudication; Krippendorff's α > 0.6. Pick which pairs to label actively: ~70% where judges disagree, 30% random.
- **Statistics:** at n=150, AUC differences under ~0.03 are noise. Use paired tests (DeLong or bootstrap; McNemar on the discordant pairs) and repeat runs.

## 4. Where the research and our data disagree
- **Seniority modelling** is the literature's favourite fix, but our labels give level gap no predictive value (AUC 0.51). Either our annotator was lenient on level, or the effect is real but small. **Don't build it until the gold set is fixed.** Then test a level-gap step specifically on the subset where the levels don't match.
- **Pairwise ranking** is strong in information retrieval but untested in hiring. Pilot it only on the employer side (ranking within one role), where it fits.
- **A cross-family jury** means adding non-Claude models: more vendors and more data-handling review. A same-family alternative is self-consistency plus a Haiku/Sonnet second opinion, which gives a weaker but cheaper bias reduction.

## 5. Roadmap

Expected effects are from the literature, not measured by us. Each item ships only if its test passes.

### Phase 0: measure properly (prerequisite, ~2–3 weeks)
| # | Change | Why | Test / success metric |
|---|---|---|---|
| 0.1 | **Own gold set:** 300–500 pairs, our written definition of "relevant" (would a hiring manager interview them?), 2 annotators + adjudication, ESCO job-family tags | Labels cap everything; ours are lenient and leaky | Krippendorff's α > 0.6; no resume or job in both tuning and test |
| 0.2 | **Paired statistics** in every eval (bootstrap CI on AUC differences, McNemar) | Avoid chasing noise | Report the CI on every comparison |
| 0.3 | **TalentCLEF 2026 Task A** as an external benchmark | Guard against overfitting one dataset | nDCG@10 / MAP tracked per release |
| 0.4 | **Perturbation suite in CI**: layout, prose, padding, AI polish (2 families), synonyms, visible and hidden stuffing, hidden instructions, plus a "one requirement removed" control | Presentation flips of 29–46% are the biggest documented failure | Flip rate < 10% (BM25 ≈ 5%); validity on the controlled pairs |
| 0.5 | **Counterfactual fairness harness**: name, gender, age via graduation year, school, affiliations, gaps; both orders; ties allowed | Required for NYC LL144-style audits | Impact ratio ≥ 0.8 with CI; tail score shift |

### Phase 1: cheap, low-risk wins (~1–2 weeks)
| # | Change | Expected effect | Test |
|---|---|---|---|
| 1.1 | **Low effort + compact output schema** for the matcher | −50–65% matcher cost | ≤ 0.02 AUC drop (paired), no rise in strong-fit false negatives |
| 1.2 | **Prompt caching layout** (candidate: rubric + resume prefix; employer: rubric + JD prefix) | −10–15% cost, faster | cache_read ≥ 2k tokens per pair in the usage logs |
| 1.3 | **Batch API** for nightly job feeds and bulk screening | −50% on those paths | Identical outputs; usage logs |
| 1.4 | **Visible-text-only extraction + hidden-text flag + spotlighting** | Closes the ~1% injection/stuffing hole | Injection success = 0 on the suite; flag precision |
| 1.5 | **Agent: caching + bulk fill + latest snapshot only** (AutoForms schemas already compact the page) | −50–75% apply-agent cost | Field-level fill accuracy on 20–30 recorded forms; turns per application |
| 1.6 | **Strip proxy fields** (interests, affiliations, graduation years) before employer scoring | Lower demographic recovery | Attacker-model recovery accuracy down; impact ratios |

### Phase 2: accuracy experiments (each an A/B on the gold set)
| # | Change | Evidence | Cost |
|---|---|---|---|
| 2.1 | **Self-consistency on the uncertain band only**: 3–5 samples averaged when the first score is 15–34 | moderate–strong | +~1.5× overall (only 37% of pairs) |
| 2.2 | **Anchored 0–100 rubric** with level descriptions | moderate | ~0 |
| 2.3 | **Canonical resume normalisation** before judging (also fixes robustness) | moderate | one extraction per resume, cached |
| 2.4 | **JD normalisation: core vs wish-list** ("would a hiring manager interview someone missing this?"), then holistic scoring against the core | weak–moderate | one call per JD, cached |
| 2.5 | **Few-shot retrieved by job family**, label-balanced, from the training fold only | moderate | +30–60% input (cached) |
| 2.6 | **Stacking**: holistic score + function overlap + core-requirement coverage, ≤ 4 features, nested CV | moderate | ~0 |
| 2.7 | **Hiring-manager persona + precedent candidates** (employer side, once we have accepted candidates) | weak–moderate | small |
| 2.8 | **Pairwise ranking within a role** for the employer top-20 (both orders) | strong in IR, untested in hiring | 4–6× on the top-20 only |

### Phase 3: efficient architecture (once Phases 0–2 settle the judge)
```
hard filters (location, authorization, salary)  ──free
 └─ semantic prefilter: job-function / embedding similarity, tuned so ≥98% of gold positives survive  ──≈free, removes ~20–50%
     └─ Haiku 5.5 judge (low effort, compact)  ──~1/40 of Opus
         └─ uncertain band (calibrated on an Opus-labelled silver set of 1–2k pairs) → Opus + self-consistency
             └─ v2 Fit & Gap only for what a human will read (shortlist, feedback, tailoring)
```
Illustrative, unmeasured arithmetic from the efficiency brief: stacking prefilter + Haiku + ~25% escalation + caching + batch takes matcher cost from **~$10.80 to ~$0.40–0.60 per candidate per month**. Each layer is validated separately before stacking (escalation rate, gold-set AUC, recall of positives).

### Phase 4: learn from outcomes (when there's data)
- Log recruiter decisions, overrides, interviews and candidate contests from day one. They're censored and biased, so they're a secondary signal, never sole ground truth.
- At 10⁴–10⁵ labels, distil a 0.4–0.6B scorer (the LANTERN / 2610.03112 recipe), and keep the LLM for explanations and the uncertain band. This is how LinkedIn and Eightfold reach both scale and AUC ~0.85.
- Online: interleaving for ranker changes (50–100× more sensitive than A/B), the recruiter override rate by score band and by group, and monthly impact ratios.

## 6. Recommended next step
Do **Phase 0.1 (gold set) and Phase 1** together. The gold set unblocks every accuracy decision, and Phase 1 is low-risk, mostly cost and safety, and testable with the eval we already have. Phase 2 experiments then run one at a time against the new gold set, with paired statistics.

## 7. Implementation status (Nov 2026)

| Item | Status | Evidence / how to use |
|---|---|---|
| 0.1 Gold set | **Kit ready; needs your labels** | `eval/gold/`: GUIDELINES.md, 400 pairs (`sample.mjs`), `label.mjs --annotator <name>`, `agreement.mjs` (alpha, adjudication, gold.jsonl) |
| 0.2 Paired statistics | Done | `pairedAucDiff`, `mcnemar`, `krippendorffAlpha` in `eval/lib/metrics.mjs` |
| 0.3 External benchmark | Done (dev split) | `eval/talentclef.mjs`: TF-IDF MAP 0.83, Recall@100 0.92. Synthetic and keyword-friendly data, so it is a regression check, not a realism check |
| 0.4 Perturbation suite | **Done and run** | `eval/robustness/perturb.mjs`: the v1 judge flips ≤1 in 12 on 6 presentation variants (noise level); the removed-core control moves the score −7 on average. AI-polish variant still to add |
| 0.5 Fairness harness | Done; leak test run | `eval/fairness/counterfactual.mjs leak`: all 15 explicit cues now removed **in code** (name, graduation year, affiliations, caregiving, pronouns). Judged audit with implicit cues (school, languages, location) waits for API scale |
| 1.1 Low effort / compact | Implemented, **off** | `matcher.effort: "low"`; ship only after a paired test on the gold set |
| 1.2 Prompt caching | **On** | Candidate profile and rubric are cached prefixes; spotlight markers are stable per document so the cache still hits |
| 1.3 Batch API | Implemented, opt-in | `candidate discover --batch`, `employer screen <req> --batch`, or `matcher.batch: true` |
| 1.4 Injection / hidden-text guard | **On** | `sanitizeDocument()` removes instruction-like lines and zero-width characters, flags stuffing and unverified PDFs; spotlighting with secret per-install markers |
| 1.5 Agent cost | **On** | Agent loop now caches its history and clears stale tool results (context editing) |
| 1.6 Proxy fields | **On** | Code redaction of names, graduation years, affiliations, caregiving gaps and interests, plus a stricter blind-profile prompt. Fixed a bug where employment date ranges were redacted as phone numbers |
| 2.1 Self-consistency (uncertain band) | Implemented, **off** | `matcher.selfConsistency.samples` |
| 2.6 Stacking function overlap | **Tested: no gain** | +0.005 AUC (95% CI −0.03..+0.05): not shipped as a scoring feature |
| 3 Cascade | Implemented, **off** | `matcher.cascade.enabled`; needs a silver set (1–2k Opus-labelled pairs) to calibrate the band |
| 4 Outcome logging | Done | `applypilot outcomes` exports predictions next to real outcomes |

Not done: 2.2–2.5, 2.7–2.8 (prompt variants and pairwise ranking). Each should be an A/B on the gold set once it exists, using the paired tests above.
