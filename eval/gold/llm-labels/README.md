# Dual-model annotations

These are independent, blinded model annotations of the 400 pairs in `eval/gold/pairs.json`. The models received only pair IDs, job descriptions, and resumes; pre-existing dataset and audit labels were not included.

- `model-gpt-6-2-astra.jsonl` and `model-gpt-6-1-terra.jsonl` contain each model's independent labels and notes.
- `llm-comparison.jsonl` contains both annotations for every pair. `label` is set only when both models agree; disagreements have `label: null` and `needsHumanReview: true`.
- `llm-agreed-pseudogold.jsonl` contains the 278 unanimous labels.
- `llm-disagreements.jsonl` contains the 122 disagreements for review.
- `summary.json` records counts and inter-model agreement.

These outputs are model-generated pseudo-labels, not human-adjudicated ground truth. Exact agreement is 69.5% (Cohen's κ = 0.44); review disagreements, and independently audit the agreed subset, before using any labels as a gold evaluation set. The human-labeling workflow and `eval/gold/gold.jsonl` were not changed.
