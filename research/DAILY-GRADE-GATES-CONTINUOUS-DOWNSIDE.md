# Grade gates and continuous downside pilot (#1981)

2026-12-05. Owner-approved grade gates are a selection-only change; the existing gameplay-risk-v1 rating is not changed by this study.

## Grade gates
- Medium Normal: >=1 distinct non-trophy alternative with actual Map B grade in [30,80].
- Hard: >=2 distinct non-trophy alternatives with actual Map B grade in [20,70].
- Easy and Medium Split unchanged. Main, Latest and Cube Dailies only; Practice and previously published schedules unaffected.
- 2026-12-05: four of twelve Normal puzzles and two of three Hard puzzles fail. Mana Tithe passes. With the new gates, the current live inventory after deck/land eligibility retains 83,299/204,291 Normal rows and 25,253/37,877 late Hard rows, all 221 Normal and 84 Hard set/pick windows with >=16 distinct sources (minimum 33 and 27 respectively). This is a static inventory check, not a repeat-window replay.

## Read-only continuous downside pilot
Use the existing production V7 payloads and actual Map B grades. For each alternative i let p_i be its normalized J probability and g_i its awarded grade. Replace the two binary tail features by
- total shortfall S = sum_i p_i * max(0,50-g_i)/50;
- largest single contribution M = max_i p_i * max(0,50-g_i)/50.

Keep the target actual below-50 player selection rate. Compare the existing five-input feature family (binary), replacement (continuous) and additive (combined, all seven inputs). All three are refitted, not comparisons to the frozen deployment coefficient values. Use the same standardized ridge logistic loss (ridge .02), and the existing no-under-50-choice override. No change to Map B or corpus.

Historical first encounters from Oct 4 through Dec 4, excluding QA and admin, match exact source draft / pick / pack / event to one shipped V7 puzzle and verify candidate IDs and trophy identity. Eligible floor .12 and at least 50 observed picks per training or historical test puzzle. Private SQL joins and aggregation only; no individual answers or puzzle identifiers are published. Chronological train sets also exclude source drafts in the assessment. The 950 pre-Dec-3 puzzles contain 122,707 answers; leave-format-out fits hold each entire format out. Dec 5 is diagnostic, not a tuning cohort.

### Results (lower Brier/puzzle MAE is better)
| Assessment | Feature family | Brier | Puzzle MAE | Observed below-50 among top forecast quintile | Top-quintile puzzles below 15% observed |
|---|---|---:|---:|---:|---:|
| Nov 20–Dec 2 (294 puzzles, 23,479 answers) | Binary | .16881 | .1185 | 36.7% | 7/59 |
| | Continuous | .17054 | .1233 | 35.7% | 10/59 |
| | Combined | .16826 | .1161 | 38.9% | 4/59 |
| Dec 3–4 (44 puzzles, 3,190 answers) | Binary | .17339 | .1196 | 51.3% | 1/9 |
| | Continuous | .17745 | .1287 | 43.7% | 1/9 |
| | Combined | .17216 | .1152 | 51.3% | 1/9 |
| Leave-format-out (950 puzzles) | Binary | .17877 | .1230 | 37.1% | 19/190 |
| | Continuous | .18085 | .1291 | 34.1% | 37/190 |
| | Combined | .17850 | .1222 | 36.5% | 26/190 |

Top quintile is a ranking within each assessment cohort, not the released per-format inventory cut; do not read it as exact new Daily Hard performance.

Dec 5 Hard diagnostic (models fitted before Dec 3, sample changes as first encounters arrive):
| Environment | Binary refit | Continuous | Combined | Observed |
|---|---:|---:|---:|---:|
| Latest | 36.4% | 26.6% | 34.8% | 7.9% |
| Main | 37.5% | 20.7% | 31.9% | 23.5% |
| Cube | 38.4% | 28.6% | 33.0% | 4.0% |

Replacement lowers today's false positives but worsens all three historical prediction comparisons and increases low-risk misses. Additive is modestly promising on chronological Brier and MAE, but not clearly preferable on held-out-format top-quintile outcomes. Do not adopt either variant from this pilot alone. Continue with predeclared whole-puzzle bootstrap intervals, per-format inventory quantiles, all four slots, and actual new gate-policy forward outcomes. Do not tune on Dec 5. No new difficulty version or production writes from this study. All estimates observational; archived actual picks were made under preceding selection policies.
