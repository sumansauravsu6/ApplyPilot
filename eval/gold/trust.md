# Annotator trust report

How well does each annotator match the audit paper's human labels (150 pairs) and the noisy dataset labels? For reference, the dataset's own labels agree with the human on fit vs no fit 67% of the time (kappa 0.32). Model annotators are a silver standard: treat them as trustworthy only as far as this table shows.

| Annotator | Labelled | Overlap with human labels | Fit/no-fit agreement with human | Kappa vs human | Ordinal alpha vs human | Kappa vs dataset |
|---|---|---|---|---|---|---|
| model-gpt-6-1-terra | 400 | 150 | 0.69 | 0.40 | 0.40 | 0.18 |
| model-gpt-6-2-astra | 400 | 150 | 0.74 | 0.48 | 0.50 | 0.27 |
| tiebreak-gemini-4-neon (tie-broken pairs only) | 47 | 17 | 0.53 | 0.21 | -0.06 | 0.06 |
| **gold so far** | 325 | 128 | 0.72 | 0.42 | 0.45 | 0.18 |
| dataset labels (reference) | 400 | 150 | 0.67 | 0.32 | 0.22 | 1.00 |

Agreement between annotators on 400 pairs: Krippendorff alpha ordinal 0.62, nominal 0.42.

model-gpt-6-1-terra (rows) vs model-gpt-6-2-astra (columns):

| | 0 | 1 | 2 |
|---|---|---|---|
| **0** | 198 | 86 | 1 |
| **1** | 4 | 64 | 25 |
| **2** | 0 | 6 | 16 |

Status: in progress: 400/400 pairs labelled by all 2 annotators; 75 disagreements to tie-break; runners use the 325 settled pairs provisionally.
