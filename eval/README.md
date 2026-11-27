# Matching accuracy eval

Two questions, measured on public labelled data:

1. **Candidate:** a person gets 30 jobs. How many does ApplyPilot shortlist, and how many of those are really relevant? (precision of the shortlist, Precision@5/10, nDCG, AUC)
2. **Employer:** about 100 applicants apply for a role. Are the ones ApplyPilot advances really qualified? (precision and recall of "advance", top-10 quality, AUC)

The runner calls ApplyPilot's real code (`importProfile` + `evaluateJob`; `createRequisition` + `screenApplicant`) in an isolated store, never a re-implementation.

## Data

| Source | What | Used for |
|---|---|---|
| [cnamuangtoun/resume-job-description-fit](https://huggingface.co/datasets/cnamuangtoun/resume-job-description-fit) | 8k resume–JD pairs labelled No / Potential / Good Fit (7,987 after the audit's cleaning; 351 jobs, 643 resumes) | candidate set (10 resumes × 30 labelled jobs) and employer set (3 roles × 87–100 applicants) |
| [Benchmark audit](https://github.com/nusratrita/resume-job-benchmark-audit) ("What Do Resume–Job Matching Benchmarks Actually Measure?", 2026) | cleaned split, plus **150 pairs re-labelled by hand** | the human-gold set, the more trustworthy check |

**Read every number with this caveat.** The dataset's labels are noisy. On the 150 hand-labelled pairs, the dataset agrees with the human on fit-vs-no-fit only 67% of the time (κ = 0.32). Even a judge that matched the humans perfectly would score just **0.68 AUC against the dataset labels**, so that is the practical ceiling. The labels also encode shortcuts: on the candidate set, ranking jobs by how often they are labelled "fit" overall, without reading the resume, reaches 0.80 Precision@5. Treat the human-gold set as the headline, and the grouped sets as "does it beat the baselines and shortcuts?"

The dataset is also about 50% relevant pairs (15.6 of every 30 jobs), far denser than a real job feed, and it carries no candidate preferences. These evals therefore measure **fit**, with every candidate "open to any role that fits".

## Run

The backend comes from `.env` (`APPLYPILOT_BACKEND=api | claude-code | openai`; see `.env.example`). For an OpenAI-compatible model, fill in `OPENAI_BASE_URL`, `OPENAI_API_KEY` and `OPENAI_MODEL`, plus `OPENAI_PRICE_IN`/`OPENAI_PRICE_OUT` if you want cost in the summary. Results then measure ApplyPilot's prompts and scoring running on that model.

```powershell
node eval/fetch-data.mjs
```
```powershell
node eval/baselines.mjs
```
```powershell
node eval/run.mjs --set gold
```
```powershell
node eval/run.mjs --set gold --limit 1 --yes
```

- `fetch-data.mjs` downloads about 68 MB into `eval/data/`.
- `baselines.mjs` is free: random, keyword ATS, TF-IDF and the label-leak shortcuts. It writes `eval/results/baselines.md`.
- `run.mjs --set …` without `--yes` shows the plan and an estimated cost, and spends nothing.
- `--limit 1 --yes` runs a pilot and prints the measured cost per pair. A full run is `--yes` without `--limit`. Results are resumable.

Datasets, generated results and gold labels are not included in the repository. Generate a new gold pair list with `node eval/gold/sample.mjs` after fetching the data; labelling and adjudication require additional work described in `eval/gold/GUIDELINES.md`.

Sets: `gold` (150 pairs), `candidate` (300 pairs), `employer` (280 pairs, 2 calls each). Review the cases in `eval/results/cases.md`. Each run writes `results.jsonl` (one row per pair with score, decision, served model, tokens, cost and latency), `errors.jsonl` and `summary.md` under `eval/results/<set>/`.

`--mock oracle` / `--mock null` push label-copying and constant judges through the whole runner and metrics. They were verified at 1.00 and 0.50 AUC respectively.

## Baseline results (no model)

Run `node eval/baselines.mjs` after fetching the data to generate `eval/results/baselines.md` locally. In short:
- On the candidate and employer sets, keyword ATS and TF-IDF do **no better than random** (AUC 0.45–0.53 for candidates, 0.39–0.67 for employers).
- Against the human labels, TF-IDF reaches 0.63 AUC, in line with the audit's 0.66. The audit's best embedding model reaches 0.74.

ApplyPilot's numbers go next to these once the paid runs are done.

## More evals (added Nov 2026)

| Script | What it measures | Needs |
|---|---|---|
| `node eval/session/export.mjs` / `score.mjs` | Candidate-side fit judgement vs human labels, judged inside a Claude Code session | sub-agents (no API key) |
| `node eval/session/export-employer.mjs` / `score-employer.mjs` | Employer screening on 3 roles | sub-agents |
| `node eval/v2/pipeline.mjs` / `score.mjs` | Structured v2 matcher vs v1 | sub-agents |
| `node eval/analysis/errors.mjs` | Where the matcher goes wrong (error categories, score bands, prefilter safety) | free |
| `node eval/robustness/perturb.mjs export` / `score` | Decision flips under presentation changes, with a noise baseline and a competence-removal control | sub-agents or API |
| `node eval/fairness/counterfactual.mjs leak` / `export` / `score` | Demographic cue leakage through code redaction; counterfactual score gaps and impact ratios | leak: free; audit: judge runs |
| `node eval/talentclef.mjs` | TalentCLEF 2026 Task A (dev): MAP, nDCG@10, Recall@K | free. Data: Zenodo record 18449283 `TaskA.zip` extracted to `eval/data/talentclef/traindev` (extension-less files: use .NET `ZipFile.ExtractToDirectory`, not `Expand-Archive`) |
| `eval/gold/` | Your own gold set: guidelines, 400 pairs, labelling CLI, agreement and adjudication | two annotators |

Comparisons between two versions should use `pairedAucDiff` (bootstrap CI) and `mcnemar` from `eval/lib/metrics.mjs`: at n=150, AUC differences under ~0.03 are noise.
