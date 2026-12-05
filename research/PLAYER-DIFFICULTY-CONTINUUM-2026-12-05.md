# Two-target Daily difficulty continuation (#1986)

Owner objective: Easy > Medium Regular > Hard on both actual trophy-match rate and average frozen V7 award. Split is a distinct puzzle type; report separately and pooled. Below-50 risk is secondary. Research only; no changes to serving, V7 grading, composition or #1981 rollout.

## Fixed retrospective evidence
984 puzzles, 125,157 first-encounter choices, 16 formats. Earlier training 615 puzzles; chronological assessment 245 + latest diagnostic 75; 49 cross-period source exclusions. No unseen fresh prospective cohort in this continuation. All results use equal-puzzle weighting unless otherwise labeled. Historical play was selected under prior policies. None of the following results demonstrates causality or guarantees actual Daily replay.

## Why the targets conflict
Among 142 later-period puzzles passing the Hard grade-count gate and excluding forgiving near ties, 47.6% match / 74.4 grade. Maximum alternative grade <=80 gives 101 puzzles, 55.0% / 72.8; <=70 gives 89, 56.6% / 72.4; <=65 gives 81, 57.0% / 71.9. A punishing mistake is not the same as a likely mistake. The lowest trophy probabilities frequently indicate attractive high-grade alternatives. Do not adopt a maximum alternative grade gate alone.

## Challengers
The added card-choice study calibrates normalized card probabilities using a multinomial distribution (temperature, grade shape, and card context). Counts of all 10,323 candidate options reconcile to the exact panel. Four disjoint groups of whole formats are held out; no per-set player parameters. The initial context optimization was unstable; rerun at .045 step / 400 iterations (other arms unchanged). Later chronological errors (trophy pp MAE / grade points MAE): temperature 14.50/10.37; shape 13.79/9.59; stabilized context 13.99/9.63. Grouped unseen-format: 14.47/10.42, 15.78/11.34, 14.85/10.13 respectively. Context is not a demonstrated improvement over the earlier simpler two-target fits. Temperature has a positive continuum on both assessments, but only 1.3 points Normal–Hard grade difference on later puzzles; 6.5 on grouped unseen formats. Context yields 3.1 points later but -0.6 unseen. Do not adopt a more complex model on these results.

The robust-study script tests direct mean regression and conditional miss-grade calibration with minimal, nonlinear and miss-shape features. It uses earlier data only to choose threshold grids, with a separate stronger arm demanding training Hard <=45% trophy and <=70 grade, Normal >=50% and >=76 grade, and >=20 puzzles in each main bucket. This is a research choice, not an approved product threshold. Only the conditional miss-shape model found a feasible strong arm. Its inputs are logit raw trophy probability, expected score, conditional alternative expected score, interaction of conditional alternative expectation with logit trophy probability, below-50 mass, 20–70 alternative mass and maximum alternative award. It fits trophy probability and conditional non-trophy score, and recombines the predictions without changing awards.

| Bucket | Later puzzles | Actual trophy match | Actual mean grade |
|---|---:|---:|---:|
| Easy | 36 | 85.1% | 86.3 |
| Medium Regular | 25 | 62.9% | 76.8 |
| Medium Split | 88 | 31.9% | 81.9 |
| Hard | 58 | 49.0% | 71.8 |
| Pooled Medium | 113 | 38.8% | 80.7 |
| Unassigned | 113 | 68.2% | 75.7 |

Source-group bootstrap 95% intervals: Easy–Normal trophy +22.2 pp [15.6,28.7]; Normal–Hard +13.9 pp [5.9,21.5]; Easy–Normal grade +9.5 [4.2,15.2]; Normal–Hard +5.0 [-1.0,10.2]. The grade gap still includes zero. Answer-weighted E/N/H 84.1/62.1/48.1% and 85.5/76.0/71.2 points. Latest diagnostic Normal only 4 puzzles. The new strong arm is a promising challenger, not a confirmed winner. A balanced 5-medium run with 1 Split projects 56.7% trophy / 77.8 grade; 2 Split 50.5% / 78.8, equal-puzzle projections only.

## Static inventory screen
Read-only snapshot 139, production snapshot dated December 4. Four newest regular sets in this snapshot (FRA, HOB, MSH, SOS) and Powered Cube; 68,118 rows after deck/main-deck gates (conservatively imposed on Cube as well). Screen the above strong arm (Easy forecast >=.65 trophy and >=.80 score; Hard <=.55 trophy and <=.74 score plus exact gate, nonzero downside, no forgiving near tie; Split >=2 credible >=75 choices; Normal >=.40 and <=.76 trophy, >=.75 and <=.89 score, exact gate; otherwise unassigned). Existing Easy clear preferences checked separately. Compare previous minimal arm. Aggregate distinct source counts by set/pick, no IDs.

- 25 late-pick set windows (regular P1P6–10; Cube P1P7–11). Strong arm: all 25 >=16 Hard sources, min 23 (FRA P1P10), versus minimal arm 23/25, min 12; existing gated Hard min 27. Strong forecast Hard means across windows: trophy 43.0–49.5%, grade 68.8–71.7. Forecasts are not measured player outcomes.
- Every available pick window among these sets: both arms >=16 Normal sources. Both >=16 clear-Easy sources in available early pick windows. This is a static screen on selected sets, not a verification of all 28 live formats or exact runtime slot windows. No Star Trek snapshot in the inspected production inventory.
- No inventory row changes, no scheduling, no exclusions modified. No long repeat/source replay or runtime benchmark performed.

## Next decision
Retain minimal, temperature and conditional miss-shape as research candidates. Freeze the latter's recipe before fresh prospective observations; run whole-format-fold strong-arm evaluation and a full all-format source inventory/repeat simulation using the real set allocation, slot windows and gate predicates. Preserve existing Split semantics; check grade shape for Hard vs genuinely forgiving alternatives. Require reliable positive adjacent trophy and grade separation, practical supply and no cold-start regression; the user has not approved a deployment. Full CLI integration/CI and fresh prospective assessment remain outstanding. No model change on the basis of the current exploratory backtests.
