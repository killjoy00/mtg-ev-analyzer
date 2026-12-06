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


## Full persisted Daily answer reconciliation and slot calibration
Supersedes the observation-only panel for primary research. The persisted session answer arrays recover 281 scheduled answers absent from observed-choice telemetry at the first audit. Restrict to actual published Daily schedule membership (one non-scheduled session answer excluded), Sept 16–Dec 5 inclusive; no minimum answer count; QA/admin excluded. Latest separate mapping audit found 1,799 historical puzzle IDs / 139,404 recorded answers; 1,786 exact historical IDs / 138,799 answers, 13 unmapped / 605 (FRA 1/583, HOB 11/21, STX 1/1). Exact historical IDs collapse to 1,754 V7 decisions and 138,585 first canonical-person encounters after 214 repeats. Four additional live answers arrived between executions; primary backtest snapshot contained 138,581 answers. All represented 22 historically played formats, not inventory. 660 sparse decisions / 1,887 answers and 149 below-current-eligibility decisions / 9,604 answers retained. The 13 unmapped IDs' historical trophy/score outcomes can be audited, but frozen V7 grades cannot be guessed. Their old grades must not be mixed with V7 targets. Session answers and observation flags agree for 139,119 original scheduled telemetry records at initial reconciliation.

New scripts: `scripts/packone-player-difficulty-session-answer-panel.mjs` and `scripts/packone-player-difficulty-session-slot-study.mjs`. Existing observation-only scripts retained for reproducibility. No production data or schedule mutations. The new SQL uses exact unique source/event/pack/trophy/candidate mapping; authoritative session answers; canonical first encounters; separate period/environment cells; all matches retained even when current eligibility fails.

### Primary all-history crossfit, first execution, 138,581 answers
Five source-disjoint folds, previously specified fixed thresholds, answer-weighted outcomes; earlier-only threshold search is separate. Seven-feature conditional-miss fit on eligible training rows; all mapped rows scored (ineligible reported separately). The broader-training arm using all matched answers was also tested, but did not improve the target continuum.

| Category | Current actual trophy / grade | Candidate actual trophy / grade | Candidate puzzles |
|---|---:|---:|---:|
| Easy | 84.1% / 85.3 | 84.1% / 85.3 | 177 |
| Medium Regular | 50.5% / 72.4 | 62.3% / 76.3 | 133 |
| Hard | 54.9% / 70.0 | 48.3% / 71.3 | 234 |
| Medium Split | 32.4% / 79.8 | 32.4% / 79.8 | 566 |

All four unrestricted gaps positive in source bootstrap: E–N trophy [17.2,26.3] pp, N–H [8.8,19.3]; E–N score [5.4,12.8], N–H [1.3,8.3] points. Equal-puzzle E/N/H 83.0/65.6/46.8% trophy and 84.3/78.3/69.7 grade. Candidate unassigned 495 eligible decisions; 149 ineligible accounted separately. These retrospective comparisons are exploratory, not independent final confirmation (thresholds had already been explored on subsets of this history).

### Actual current slot restriction (Easy rounds 1–5, Hard 6–8)
Full-history OOF: E 84.3%/85.6, N 62.3%/76.3, H 52.4%/73.6. N–H trophy [2.5,17.5] pp; score [-1.5,6.9]; equal-puzzle grade gap 6.7 [1.8,11.6]. Latest four-answer refresh does not change these point estimates. Per-environment answer-weighted:
- Main E/N/H 83.7/57.0/39.2% and 84.6/70.6/65.6.
- Latest 85.6/67.8/59.9% and 87.1/82.3/77.9.
- Cube 83.7/61.5/54.2% and 85.3/75.3/75.0. Cube's 0.3-point difference is especially weak, despite correct point ordering.

Temporal test: fit pre-Nov18 (1,337 decisions/104,061 answers), predict later previously unseen sources (346/27,885); 86/6,635 later encounters of previously seen sources separately accounted and excluded from independent temporal validation. Later actual slot E 84.2%/85.6; N 62.1%/76.1; H 50.5%/71.1; Split 33.0%/81.6. All positive point gaps; N–H trophy 11.6pp [1.9,21.3], grade 5.0 [-1.7,11.3]. Main N/H 57.2/36.1% and 71.6/60.0; Latest 71.3/61.4% and 82.9/78.1; Cube 67.3/60.0% and 81.8/78.9. Planned 5-medium mixes (equal-puzzle projections) 1 Split 57.1%/78.0; 2 Split 51.0%/78.9. No individual difficulty labels or historic scores changed.

### Model comparison and decision
Tested fixed cutoffs with six specifications: prior miss-shape, all-history fit including ineligible rows, threefold late-depth weighting, explicit depth/Cube interactions, additional distribution shape, direct mean-score regression. All were assessed against every matched Daily decision with source-held folds and forward new-source test, with separate slot restriction. None established reliable answer-weighted slot-specific N–H score separation. Additional shape improved later point estimates (N 64.7%/77.7, H 51.1%/71.2) but grade CI [-0.8,13.0], full-history slot grade CI [-1.6,6.6]; not sufficient to select post hoc. Earlier-only joint threshold searches (including a conditional miss cap) repeatedly selected too-strict Hard cuts and weakened/reversed later score ordering. Retain simpler prior seven-input specification, fixed eligibility cuts, preserved current Easy and Split. Primary result now meets all-history continuum; slot-restricted confidence and fresh prospective validation remain open, and new-set transfer and schedule integration are secondary checks. No deployment authorization. Data is live within Dec 5; record counts can drift slightly on rerun. Do not present inventory forecasts as observed outcomes.


## Card-choice architecture, revised unconstrained research (owner-approved)
The Medium Regular and Hard grade-count gates are temporary heuristics; old Easy/Split membership, findability floor, placement and composition are open to testing. No V7 scoring changes, production writes or deployment. Prioritize actual Daily outcomes; inventory is secondary.

### Data and model
`scripts/packone-player-difficulty-full-choice-panel.mjs` (43e231a): 1,754 exact V7 decisions, 138,687 first canonical-person choices, 18,380 alternatives including zero-choice cards. All per-puzzle and period/environment cell counts, trophy matches and grade totals reconcile exactly. Pre-Nov18 1,337/104,061; later unseen sources 346/27,973; later repeat-source cells 86/6,653 separately accounted. No minimum volume. Thirteen historical IDs remain unmatched. Current slot windows P1P1–8 regular/P1P2–9 Cube; historical out-of-window decisions still in fit and errors. Slot restrictions represent current eligibility, not necessarily actual historical round positions.

`scripts/packone-player-difficulty-full-choice-study.mjs` (ddd28fe): conditional multinomial logit, L2 penalty .01, within-pack centered and training-standardized features, analytic-gradient backtracking L-BFGS. Predict one human probability distribution over the candidate cards, then trophy probability = predicted probability of trophy card; expected score = sum of choice probability times frozen V7 award. Feature families: log normalized V7 probability, squared log probability, trophy flag/grade, trophy interactions with raw findability and expected model score, rarity, card type, approximate mana value, prior-pool color fit/off-color/multicolor, depth interactions, Cube interactions with support/trophy/rarity/land/color fit. No card ID or set ID memorization. Approximate mana parser and type/color proxies are research features requiring review. Known target and award attributes are available at selection time, not observed human responses. Largest observed convergence gradient in format holdouts ~2.5e-4; context fits hit 65-iteration cap, so optimizer tolerance sensitivity remains open.

| Fit | Full OOF trophy/score MAE | Later new-source trophy/score MAE | Later choice logloss |
|---|---|---|---|
| Temperature | 20.45 / 14.90 | 14.27 / 10.03 | 1.2204 |
| Grade shape | 20.49 / 14.42 | 13.61 / 9.39 | 1.2078 |
| Context | 20.17 / 14.23 | 13.62 / 9.41 | 1.2035 |
| Context + Cube | 19.76 / 13.91 | 13.28 / 9.01 | 1.1964 |
| Context + Cube, all-history fit | 19.71 / 13.93 | 13.27 / 9.03 | 1.1969 |

Leading fixed reference uses context + Cube (trained on currently findability/candidate-eligible rows), no legacy grade gates/labels/protections. Easy rounds 1–5: predicted trophy >=.65, score >=.80. Hard 6–8: trophy <=.55, score <=.74. Split: trophy .15–.60, score >=.78, >=2 choices with awards >=75 and predicted share >=.15, one of them a non-trophy choice, no choice >.70. Normal: trophy .40–.76, score .75–.89. Order Easy, Hard, Split, Normal, otherwise unassigned. Keep .12 raw findability for reference. Cuts fixed for this comparison but informed by prior history; all findings exploratory.

| Category | Full OOF puzzles/answers | Full OOF actual trophy/score | Later new-source puzzles/answers | Later actual trophy/score |
|---|---|---|---|---|
| Easy | 150/12,515 | 81.2%/84.5 | 30/2,422 | 81.8%/84.6 |
| Normal | 259/20,890 | 64.1%/75.5 | 56/4,445 | 68.8%/79.1 |
| Hard | 93/7,378 | 45.6%/70.1 | 24/1,834 | 46.3%/68.9 |
| Split | 343/28,071 | 34.3%/83.6 | 60/4,847 | 33.3%/84.0 |

Source-bootstrap 95% full intervals E-N trophy [12.7,21.6], N-H [11.1,26.1]; E-N grade [5.9,12.3], N-H [1.2,9.4]. Later [6.5,19.7], [12.8,32.1], [0.6,10.3], [3.9,16.3]. Conditional on fixed policy/predictions; no player-level clustering, not adjusted for multiple experiments. Full equal-puzzle E/N/H 81.1/66.1/37.3% and 83.6/77.7/65.4. Later 82.2/69.5/46.8% and 85.1/79.5/69.6. All-history fit similar full Hard 44.5%/70.3; later 47.0%/69.7, with uncertain E-N later grade gap.

Full per-environment E/N/H: Main 80.7/58.0/39.4% and 83.7/69.3/64.2; Latest 84.5/73.3/49.5% and 86.8/83.5/73.4; Cube 77.8/62.7/48.5% and 83.1/75.4/73.5. Later Cube E/N/H 76.9/70.1/55.5% and 82.2/82.5/76.4: slight E-N grade reversal, small cells (9/13/8 puzzles). Tightening Hard to .50/.72 gives full 47.4%/71.0 (51) vs later 40.0%/66.0 (14); not reliable across both samples. Earlier-only threshold search overfits, narrow Hard selection on later data. Expanding Hard slots to rounds 4–8 yields full 43.2%/69.4 (177) and later 46.9%/71.3 (39), positive source intervals for all four gaps, but do not change composition/placement without evaluation.

### Transfer and Split integrity
`scripts/packone-player-difficulty-choice-transfer-study.mjs` (66f0930): 21 regular-format leave-one-out, retaining Cube as a known separate environment. Held-format total 1,142/99,783; later new-source + unseen-format 241/19,465. Fixed reference full held-format E/N/H 79.2/64.4/47.3% and 82.8/73.8/72.6; N-H grade CI [-4.2,6.5]. Later held-format E/N/H 78.8/65.5/45.6% and 83.2/76.3/68.1; N-H grade CI [0.7,15.7], E-N grade [-0.1,13.8]. Unseen-format calibration bias -3.78pp/-4.19pts, later -5.20pp/-4.37pts. Not robust proof of transfer; inspect set composition and calibration.

Original Split 566 puzzles/44,404 answers: 74.4% actual selections earn >=75; 77.6% of answers occur on puzzles with two >=75 options each actually selected by >=15% of observed players. New Split 343/28,071: 81.1% and 84.5%; later 80.8% and 76.4%. Finite sample and observed share thresholds are descriptive; do not infer individual intentions.

Findability ablation: removing floor fixed policy full Hard 42.7%/70.2, later 41.8%/69.5; newly included below-.12 Hard subset 11 puzzles/684 answers actual 10.7%/71.3; later 3/255 actual 9.0%/74.1. Thus raw floor removal lowers trophy matches without meaningfully reducing score and may permit unfair/obscure targets; test human-findability and puzzle quality before changing. No final policy frozen. Review independent architecture, candidate-level alternatives including nested choice, parser/feature leakage, exact actual slot metadata, player clustering, training/selection bias, calibration and unseen-format robustness. Prospective evidence remains necessary. No integration or release.
