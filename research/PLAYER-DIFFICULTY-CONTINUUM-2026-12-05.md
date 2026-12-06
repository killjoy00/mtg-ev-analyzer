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


## Full Daily history — revised primary population (owner direction)
Supersedes the >=50-answer cohort as the primary evidence. Every recorded Daily pick Sept 16–Dec 5 (Main, Latest, Cube), matched against the scheduled puzzle, QA/admin excluded: 1,789 historical puzzle IDs / 139,119 answers. Mapping audit: 1,626 eligible exact historical IDs / 128,922 answers; 150 exact but below current 12% findability / 9,593; 13 without corresponding V7 source / 604 (FRA, HOB, STX). No ambiguous eligible mappings. 1,776 mapped historical IDs collapse to 1,744 unique V7 decisions. Of 138,515 exact-mapped answers, 214 repeat canonical-person encounters are removed, leaving 138,301 independent answers; all reconcile exactly to V7 grades and trophy flags. 1,596 eligible decisions / 128,711 answers; 148 below-floor / 9,590; 650 sparse (<50) / 1,841, retained. 1,578 source groups and 22 formats actually played. The remaining 604 answers cannot be defensibly assigned V7 grades until their exact source payloads are recovered. Do not substitute guessed grades. Under-floor puzzles are included in history, excluded only from serving classification, and tested both in and out of fit.

Reproducible `scripts/packone-player-difficulty-full-daily-panel.mjs` and `scripts/packone-player-difficulty-full-daily-study.mjs`. Distinct per-environment and period outcome counts. Source-isolated five-fold crossfit on all 1,744 matched puzzles, fixed earlier exploratory thresholds, fit without any outcomes from held source drafts. Temporal assessment: pre-Nov18 1,327 puzzles / 103,912 independent answers; later new sources 346 / 27,781; later previously seen sources 86 / 6,608 separately accounted, not temporal holdout. All outcomes are historical V7 rescoring of choices under previous serving policies. Full crossfit is exploratory because the fixed cutoffs were previously investigated on a subset of this same history; not a pristine confirmatory test. No practice answers; no player data required from a new set at inference.

### Full-history actual player outcomes (answer-weighted; no slot position restriction)
| Category | Current puzzle count | Current trophy / grade | Candidate puzzle count | Candidate trophy / grade |
|---|---:|---|---:|---|
| Easy | 176 | 84.1% / 85.4 | 176 | 84.1% / 85.4 |
| Medium Regular | 259 | 50.5% / 72.4 | 135 | 61.2% / 75.5 |
| Hard | 254 | 54.9% / 70.0 | 234 | 48.1% / 71.4 |
| Split | 560 | 32.4% / 79.8 | 560 | 32.4% / 79.8 |
| Pooled Medium | 819 | 38.3% / 77.4 | 695 | 37.8% / 79.0 |
| Other eligible, unassigned | 347 | 69.3% / 75.5 | 491 | 64.7% / 73.1 |
| Below findability | 148 | 16.6% / 75.2 | 148 | 16.6% / 75.2 |

Leading fixed seven-input conditional miss model, answer weights, train on eligible; keep current Easy and Split membership, apply exact grade gates plus original candidate Hard protections. Hard t<=.55 and score<=.74; Normal t .40–.76 and score .75–.89. Source-cluster bootstrap answer-weighted 95% intervals for E–N and N–H respectively: trophy [18.3,28.0] and [7.5,18.3] pp; grades [6.3,13.6] and [0.7,7.2] pts. Equal-puzzle actual E/N/H 83.0/65.3/47.0% and 84.4/78.1/69.9, all four bootstrap gaps positive. Sparse high-variance cells are reported separately; they are not discarded. >=50-answer subset E/N/H 84.2/60.9/48.2% and 85.4/75.3/71.5, preserving ordering.

### Environment-level actual full-history outcomes
| Environment | Easy trophy / grade | Regular trophy / grade | Hard trophy / grade |
|---|---|---|---|
| Main | 81.6% / 82.6 | 57.7% / 70.9 | 39.3% / 66.0 |
| Latest | 87.4% / 88.7 | 65.2% / 80.7 | 55.6% / 75.6 |
| Cube | 84.2% / 85.8 | 61.2% / 75.5 | 51.0% / 73.5 |

Use actual environment-specific choices, not pooled outcome repeated across environment membership. All three show a positive continuum. Latest and Cube absolute difficulty levels differ; no per-format player-history model required.

### Actual slot-restricted assessment
Full-history crossfit with Easy rounds 1–5, Hard rounds 6–8: E 84.3%/85.6 (131 puzzles), N 61.2%/75.5 (135), H 51.6%/73.0 (87); N–H score difference +2.5, answer-weighted source bootstrap [-1.9,6.7], equal-puzzle +6.9 [1.9,11.8]. Later new-source test of earlier-trained model: E 84.2%/85.6, N 62.2%/76.1, H 50.5%/71.0, Split 33.1%/81.6, pooled Medium 39.5%/80.4. N–H trophy +11.7 pp [1.9,21.2], grade +5.1 [-1.7,11.4]. Later actual per-environment E/N/H:
- Main 81.3/57.2/35.9% and 82.7/71.6/60.0 points.
- Latest 89.9/71.3/61.4% and 90.8/82.9/78.1 points.
- Cube 83.6/67.3/59.9% and 85.3/81.8/78.8 points.
Small per-environment late cells (5–14 Regular/Hard puzzles), so not proof of stable gaps. Combined Medium actual pooled historical results are NOT a planned 3–4 Normal + 1–2 Split Daily; report both. Historical pooled combined Medium can have lower trophy match than Hard because of disproportionate Split mix; this is expected. Do not collapse the two subtypes.

### Sensitivity and decision
Seven feature/weight/training-floor arms tested using earlier-only source-held threshold search. Including below-floor history, square-root weights or capped n/(n+20) effective puzzle weights changes fits slightly; no demonstrated improvement on the primary joint continuum. Threshold optimization using early data frequently chose overstrict trophy cuts (.45) and reversed later score ordering. Reject those cutoffs; retain prior frozen eligibility as the research challenger. The unrestricted full-history continuum is now supported on both axes; real slot-constrained average score separation remains uncertain. Do not activate. Primary next work: slot-specific diagnostic on complete player history, predeclared future holdout and exact worker integration tests. Inventory is a secondary operational check, not a model target. 28-format sampled replay previously filled 1,080/1,080 schedules, but no exact production replay or new-set validation has occurred. No production writes.
