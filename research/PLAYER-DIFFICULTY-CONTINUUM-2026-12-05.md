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


## Independent-review follow-up: environment, colorless, history weighting, and clustered validation
Owner authorized another exploratory research cycle, strictly prediction of Pack One player behavior using frozen V7. Predeclared work in issue comment 7450984643. No grading, live selection, or production changes. All SQL reads executed in read-only transactions with 55-second statement timeout. Data remained live during the Dec 5 reruns (138,712–138,724 answers); minor count drift disclosed.

### Panel
`scripts/packone-player-difficulty-day-choice-panel.mjs` (ca456ed): 1,754 canonical V7 decisions, 1,782 puzzle/environment/day cells; candidate counts, trophy counts and frozen award totals reconcile exactly. All regular set release dates present. Actual first encounters retained. Early before Oct 19: 626 puzzles / 1,626 answers; not dropped. Only five puzzles have both Main and Latest responses (231 Main / 261 Latest), insufficient to identify a causal environment effect. Latest raw records: HOB Sep19–Oct20, 192 historical IDs / 441 answers; FRA Oct21–Dec5, 368 IDs / 46,328 answers at audit. Matched Latest early training is 35,268 FRA / 419 HOB answers. Later unseen-source Latest 109 FRA puzzles / 8,016 answers. No other Latest set in the observed matched history; do not claim robust cross-set Latest transfer. Earlier unmapped historical IDs remain outside frozen-score training.

`scripts/packone-player-difficulty-environment-study.mjs` (b2fb034, 65da975): reuse prior conditional card-choice model, same frozen award formula and fixed reference classification, separate environment/day cells. L2 .01. Baseline 23 features. All-history baseline versus old eligibility-only fit; environment-by-log-support/trophy and depth interactions (including Cube-by-depth); release-age alternative log(1+days/30) and interactions; colorless corrected with neutral fit .5 plus indicator and depth/Cube/Latest interactions. Full history arms train even on prior below-floor puzzles. No player ID or regular-set ID features, no changes to V7. Grouped ablation of squared log probability and trophy interactions. Separate sensitivity early .25 weight, traffic weight 1/(1+(n-1)/50), fixed concentration 30 Dirichlet-multinomial likelihood (not a fitted predictive uncertainty distribution). DM normalized by effective sample size; not evidence of a fully calibrated hierarchical model. Fit on source-held five folds and pre-Nov18 training only; later unseen-source cells and source-seen later cells separately counted. Cold Latest fit excludes all held set rows from earlier training.

| Fit | Full log loss / trophy Brier | Later log loss / trophy Brier | Full noise-corrected trophy / score RMSE (well-sampled cells) | Full Hard trophy / score | Later Hard trophy / score |
|---|---|---|---|---|---|
| Previous eligible fit | 1.2560 / .2084 | 1.1964 / .2069 | 14.99 / 10.47 | 45.6 / 70.1 | 46.3 / 68.9 |
| Same, all history | 1.2557 / .2083 | 1.1968 / .2069 | 14.96 / 10.45 | 44.5 / 70.3 | 47.0 / 69.7 |
| Environment | 1.2474 / .2063 | 1.1871 / .2051 | 14.27 / 9.60 | 43.3 / 67.2 | 46.0 / 67.2 |
| Age | 1.2495 / .2068 | 1.1921 / .2065 | 14.44 / 9.72 | 44.4 / 67.8 | 45.8 / 67.6 |
| Env+age | 1.2464 / .2060 | 1.1872 / .2054 | 14.18 / 9.44 | 43.7 / 67.4 | 46.0 / 67.2 |
| Env+colorless (33 features) | 1.2464 / .2060 | 1.1850 / .2046 | 14.17 / 9.54 | 43.2 / 67.1 | 44.2 / 66.4 |
| Env+age+colorless (37) | 1.2455 / .2058 | 1.1852 / .2049 | 14.09 / 9.39 | 43.1 / 66.4 | 44.3 / 66.1 |
| Above without shape features | 1.2474 / .2060 | 1.1874 / .2050 | 14.16 / 9.45 | 42.2 / 67.9 | 46.3 / 67.8 |
| Above full 37, early .25 | 1.2455 / .2058 | 1.1851 / .2049 | 14.08 / 9.39 | 43.9 / 67.4 | 44.3 / 66.1 |
| Above full 37, traffic cap | 1.2449 / .2057 | 1.1842 / .2049 | 14.07 / 9.37 | 42.6 / 66.8 | 47.9 / 68.2 |
| Above full 37, DM alpha30 | 1.2488 / .2060 | 1.1872 / .2046 | 14.16 / 9.45 | 42.2 / 66.4 | 47.9 / 68.2 |

Environment improvement dominates; age alone not enough. Colorless correction helps, particularly Cube. Retain full historical data; traffic/DM/sparse-weight variants do not establish decisive superiority. Grouped shape ablation worsens log loss. Noise-adjusted RMSE estimates subtract binomial/score sampling variance among cells n>=50, assuming iid within a cell for this adjustment; not a player-cluster uncertainty estimate.

Baseline full biases predicted minus observed Main +4.25pp/+4.01pts, Latest -4.53/-5.03, Cube +.23/+.85. Env-only full -0.03/-.39, +.04/-.07, -.02/+.40. Env+colorless full Main -.03/-.36, Latest -.01/-.09, Cube +.01/+.40; later -2.38/-1.03, -2.64/-2.18, -3.71/-3.80. Full trophy calibration slope .933, score slope .864; later .952/.824 overall; individual later score slopes Main .760, Latest .784, Cube .732 still below .8. Env+age+colorless gives slightly stronger full fit, worse later absolute bias (-3.78pp/-2.87pts vs -2.86/-2.20). Keep env+colorless as simpler reference and env+age+colorless challenger, not a final selection. Deep runner 150 optimizer steps yields gradients <1e-6 all five source folds for both.

Cold Latest: only FRA in later cohort, holding it out leaves 419 HOB Latest observations in training. Reference env+colorless bias -12.19pp/-11.22pts, Brier .2045, logloss 1.0180, score slope .533; age challenger -12.28/-11.22, slope .527. Prior eligible baseline -14.23/-14.01; DM improves cold to -10.62/-9.21, still unacceptable. Cannot infer a transferable Latest correction from one heavily represented set. Real cold-start validation on new set is essential; no post-hoc FRA intercept. No claim Star Trek appeared in the matched Latest history.

### Stronger uncertainty and cohort check
`scripts/packone-player-difficulty-day-segment-panel.mjs` (5ca1d86) and `scripts/packone-player-difficulty-environment-validation.mjs` (9377595). First segment query hit 55s timeout; rewritten with aggregated counts, succeeded; no invalid segment counts. 95,669 core (>=40 observed first encounters) / 43,051 occasional choices at 138,720 snapshot. Cohort membership computed over entire historical window and used only descriptively, not for predictions or train/test assignment. Core 51.3% / 77.7, occasional 48.5% / 74.2 across all observed decisions.

Source × environment-day independent cluster resampling (pigeonhole bootstrap, 1,200 replicates; product multiplicities). Conditional on fitted predictions and labels, no person-cluster uncertainty, no multiplicity correction; exploratory only. Per-environment intervals often wide. Fixed env+colorless, full 138,720 / later 28,002 first encounters, 346 later unseen-source puzzles:

| Category | Full puzzles/answers | Full actual trophy / score | Later puzzles/answers | Later actual trophy / score |
|---|---|---|---|---|
| Easy | 175/15,257 | 80.8 / 84.7 | 36/2,771 | 82.4 / 85.8 |
| Normal | 240/17,375 | 64.2 / 76.9 | 47/3,624 | 65.3 / 79.0 |
| Hard | 99/7,630 | 43.2 / 67.1 | 22/1,769 | 44.2 / 66.4 |
| Split | 323/27,035 | 35.2 / 84.2 | 56/4,470 | 35.2 / 86.1 |

Full 95% clustered gaps E-N trophy [9.6,23.5], N-H [8.8,32.4], E-N score [3.7,13.3], N-H [1.4,17.3]. Later [5.7,28.6], [4.0,37.1], [-1.2,14.4], [2.2,23.6]. All-history gaps positive; later Easy-Normal score still uncertain. Env+age+colorless full gaps [7.4,21.4], [12.6,34.1], [2.0,9.4], [6.2,19.2]; later [4.1,27.2], [5.4,38.7], [-3.1,12.3], [4.4,24.1].

Env+colorless full Main E/N/H 83.2/59.5/39.6% and 87.1/70.4/63.3; Latest 80.7/66.1/52.0% and 84.4/79.0/74.5; Cube 78.7/64.1/43.3% and 83.3/77.5/69.7. Later Main 82.0/62.2/43.0% and 83.6/77.9/63.7; Latest 83.5/66.4/52.4% and 87.6/77.7/74.0 (only 2 Hard puzzles); Cube 80.1/66.4/46.0% and 83.5/81.3/75.5 (4 Hard puzzles). Correct point ordering, not significant per-environment proof. Latest Hard score still high. Full core E/N/H 82.7/65.7/43.7% and 86.5/78.5/68.0; occasional 77.0/60.1/42.1% and 81.3/72.6/65.2. Later core 84.3/66.9/44.7% and 87.6/79.9/67.1; occasional 73.6/57.3/41.9% and 77.5/74.2/62.9. Cohort gaps descriptive; player-level cluster variance still outstanding.

### Fixed policy variations (reference env+colorless)
Same predicted outcomes; no old grade count gates, fixed 12% raw floor unless noted, no scalarized difficulty rating. No new fitting or threshold search.

| Policy | Full Hard count; actual trophy / score | Later Hard count; actual trophy / score |
|---|---|---|
| Rounds 6–8 | 99; 43.2 / 67.1 | 22; 44.2 / 66.4 |
| Rounds 4–8 | 205; 41.7 / 67.0 | 41; 44.4 / 69.5 |
| Rounds 2–8 | 336; 41.4 / 67.5 | 62; 44.8 / 68.4 |
| Replace raw floor with Hard predicted trophy >=20% | 94; 46.2 / 67.6 | 22; 44.2 / 66.4 |
| Keep raw and add Hard human floor 20% | 92; 46.8 / 67.7 | 22; 44.2 / 66.4 |
| Rounds 2–8, both floors | 318; 43.9 / 67.7 | 58; 46.1 / 68.1 |
| Above plus predicted conditional miss <=55 | 251; 46.7 / 67.1 | 50; 48.9 / 67.7 |

Rounds2–8 + both floors expands pool 3.2x; full 6/189 well-sampled Hard cells observed <10% trophy, later 1/58, vs fixed 3/62 and 0/22. Full two-way gaps [9.9,24.4], [13.0,27.7], [3.3,14.1], [3.4,13.9]; later [6.1,28.3], [6.2,31.0], [-1.5,13.7], [3.2,18.4]. Latest later Hard 53.2%/79.0 (6 puzzles) vs Normal 66.4/77.7: score inversion. Cube later Hard 46.6/72.2 (16) vs Normal 66.4/81.3. More placement flexibility helps coverage/Cube but does not fix Latest. Conditional miss cap reduces pool with little score benefit and makes later Latest worse. Keep raw floor pending validation; no claim that adding human floor solves fairness, no production change.

Stronger Split test requires predicted trophy <=.55 (>=.15), predicted non-trophy >=75 award option share >=.20, predicted total >=75 grade mass >=.75; retain prior minimum predicted score, two good options and top share restriction. Reference fixed Split 323 puzzles/27,035 choices, actual 35.2%/84.2; 81.7% choices earn >=75, 85.9% answer-weighted occurrence of two actual >=15%-share high-grade options. Stronger 254/21,001, 36.6%/85.2, 85.1%/89.9% on those diagnostics; later 40/3,229, 35.6%/85.8, 86.9%/84.4%. Age challenger stronger Split full 247/20,823, 37.3%/85.9 and 86.1%/90.2%; later 35/2,840, 35.8%/86.8 and 88.1%/82.2%. Good candidate, evaluate composition and inventory only after validation.

### Decision
Reference improved human-prediction architecture and stronger Split are promising, not accepted/frozen. Keep both outcomes explicit; do not optimize a single difficulty score. No classification or composition changes yet. Main/Latest adjustment may reflect training-set identity rather than durable environment effects; no new-set evidence beyond FRA holdout with extremely sparse HOB. Remaining: prospectively pre-register fixed reference/challenger and policy comparisons, robust transfer using actual new Latest sets, calibration slopes and within-environment separation, player-cluster inference and tenure/drop-off, mana parsing parity (no V7 changes), and prospective/fairness checks. Consider regular-format partially pooled nuisance calibration or regularization sensitivity only as a small predeclared follow-up; cannot solve missing independent set data via more tuning. Do not repeatedly optimize on later historical data. No merge/deploy.


## Focused follow-up: model choice, repeated-player validation and operational replay
Owner direction: defer new-set/cold-start work, do not make exact trophy or score targets prescriptive. Aim for meaningful ordered separation on both outcomes; preserve V7. No production write, merge, deployment, or historical reclassification.

### Model choice and feature audit
1,754 canonical puzzles, 1,782 cells, 138,767 answers at the current snapshot. All 18,380 candidate metadata entries had rarity/type/mana fields; zero missing prior-cost entries and zero prior-pool length mismatches; one empty nonland printed cost, 11 composite-face options, 848 options with colored hybrid-like symbols, 47 Phyrexian, 145 variable, 2 literal colorless symbols, no unexpected token syntax. Existing V7 parser (`scripts/pool_aware_mana_parser_v2.py`) distinguishes mandatory and possible colors, rejects unsupported composite faces without layout, and does not add face costs. The current human-behavior feature intentionally remains a simple printed-cost/context proxy, not a rules-castability calculation; V7 already models mana and remains frozen.

Compared the prior 33-feature environment+color reference, 37-feature age challenger, conservative printed-cost alternatives, and removal of mana-context proxies, keeping fixed labels and no cold-start fitting. Reference full logloss 1.2463, Brier .2060, noise-adjusted trophy/score RMSE 14.17/9.54; later 1.1845/.2046, 14.91/9.71, biases -2.87pp/-2.22pt. Age challenger full 1.2454/.2058, 14.09/9.39; later 1.1847/.2049, 15.01/9.70, biases -3.80/-2.89. Prefer simpler reference for forward bias and robustness; not optimizing for exact Hard target. Conservative alternative and no-mana ablation reported identical metrics despite different feature dimensions; this suspicious equivalence requires a separate fixture/runner verification before claiming their individual effects. Neither reported a clear gain over reference. Age-conservative also did not improve prediction. Do not claim exact rules-mana parity for the 33-feature proxy.

### Combined policy, no new threshold search
Combine previously studied rounds 2–8 Hard with 20% predicted human findability, retain raw 12% floor, stronger Split, no temporary grade gates. Preserve existing composition and all integrity constraints. Same fixed reference bounds for research comparison, not owner-mandated outcome targets.

| Category | Full decisions/answers | Full trophy / score | Later decisions/answers | Later trophy / score |
|---|---|---|---|---|
| Easy | 175/15,271 | 80.9%/84.7 | 36/2,783 | 82.4%/85.8 |
| Normal | 248/18,055 | 63.0%/77.2 | 52/4,019 | 63.2%/80.0 |
| Hard | 318/24,500 | 43.9%/67.7 | 58/4,919 | 46.2%/68.2 |
| Split | 254/21,004 | 36.6%/85.2 | 40/3,232 | 35.6%/85.8 |

Source × environment-day 95% gaps (E-N trophy, N-H trophy, E-N score, N-H score) full [10.9,25.1], [11.2,26.3], [3.1,12.9], [4.0,14.3]; later [8.2,31.0], [4.5,28.7], [-2.3,13.3], [4.3,19.3]. Full environment E/N/H point ordering correct on both axes: Main 83.2/59.5/42.1% and 87.1/70.4/65.1; Latest 80.7/64.6/51.0% and 84.4/79.3/74.1; Cube 78.7/62.8/43.9% and 83.3/77.8/69.6. Later Latest N/H grade 79.2/79.0 on only six Hard decisions; Cube E/N grade 83.4/82.4. These thin cells are limitations, not reasons to chase exact outcomes. Stronger Split actual >=75 award choice share 85.2%, competing high-grade options 89.9%; later 86.9% and 84.4%. Hard actual <10% trophy among >=50-answer cells: 6/189 full and 1/58 later. Round4–8 alternative Hard 193/14,305 at 45.1%/67.5, later 38/3,148 at 46.3%/69.4; expanded round2–8 offers more variety. Candidate labels remain provisional.

### Repeat-player dependence
`scripts/packone-player-difficulty-person-cluster.mjs` (838306c); generate OOF/chronological labels in memory by hashed canonical puzzle key, environment and day; query matched first encounters inside read-only transaction. Aggregate counts reconcile exactly (2,208 labels across fixed and combined policies and periods). No person IDs or puzzle-level assignments returned or committed. Report player-cluster sandwich intervals conditional on puzzle composition, separately from source×day bootstrap; neither alone models all three dependencies. Paired means give each player who answered both buckets equal weight, not a causal within-session comparison.

Combined policy, full pooled E-N answer-weighted trophy 17.81pp [16.92,18.69], score 7.57 [6.89,8.25]; N-H 19.12pp [18.19,20.04], 9.51 [8.84,10.18]. Equal-person paired E-N (2,378) 18.48pp/8.52; N-H (2,760) 13.93pp/3.90. Later paired E-N (515) 17.83pp/3.82, N-H (564) 12.94pp/9.44. Full paired N-H in Main 14.04pp/-1.53, Latest 8.33pp/3.07, Cube 16.92pp/8.99. Later paired Latest N-H 4.01pp/-1.49, Cube E-N 14.52pp/-2.53. These equal-person results caution that broader placement changes cohort/selection mixture; fixed policy full paired N-H Main 25.87pp/11.78, later overall 18.28pp/10.59. Do not present pooled answer-weighted intervals as proof for every individual environment/player. The first person SQL draft had a syntax error, corrected before successful read. For reproduction `scripts/packone-player-difficulty-final-validation.mjs person` uses one repeatable-read read-only transaction; production connector reads separated and reconciled exactly. No individual output.

### Secondary operational check
All-history 33-feature fit for replay only committed as `research/player-calibration-env-color-replay-fit.json` (8d857d4), 138,767 answers, 150 iteration cap, converged gradient 7.44e-7. No production artifact approved. `scripts/packone-player-difficulty-env-inventory.mjs` and `scripts/packone-player-difficulty-env-replay.mjs` score serving snapshot 144, deterministic sample at most 480 raw decisions per set/round, established recent four regular formats (FRA, HOB, MSH, SOS) plus Powered Cube. Main optional set draws restricted to the four sampled regular sets for this bounded test; not full 28-format production RNG parity. Both arms use the same sampled source inventory, deck/land gates, raw floor, recent source/decision exclusion, clear-Easy preference, one Hard, two Easy, one/two Split and remaining Normal. Old arm uses legacy labels and grade gates. New arm uses combined policy and random Hard position 2–8. SQL scorer initially failed from an ambiguous env alias and then a mana-token regex escaping bug; fixed in a502d73/da2345c. Independently compared resulting card probabilities with JS reference on 82 packs/884 options, max absolute difference 4.44e-16, zero mismatches. Do not use the invalid preliminary inventory counts.

Three seeds × 120 days × three environments, each arm 1,080/1,080 exact schedules, 8,640 picks, zero fallback or repeat-window violation. Minimum available candidate pool among draws baseline Main/Latest/Cube 15/13/35; combined 3/3/12; sampled only, not exact full inventory minima. Combined unique decisions per 120-day seed: Main 855–865, Latest 755–766, Cube 789–800 of 960 picks; bounded repeat-window rules enforced. Combined predicted (not observed) Hard Main 39.7–41.9%/63.7–64.9, Latest 42.6–44.5%/69.5–69.6, Cube 41.3–41.7%/67.8–69.0; all E/N/H predicted gaps in each sampled environment ordered. Existing mix remains feasible in bounded replay; no change to composition recommended. Full live-set availability/production integration, actual player outcomes on prospectively selected puzzles, final quality sampling and automated parity tests remain open. `scripts/packone-player-difficulty-final-validation.mjs replay` reproduces the bounded test. No new-set study in this cycle.

**Research decision:** carry the 33-feature environment+color reference into implementation preparation and the combined policy as an operational candidate; do not tune toward exact numeric scores. Preserve V7 and existing source/deck/land constraints, composition, historical labels and Practice. Wider Hard placement and stronger Split materially improve coverage and measured quality, but compare against fixed placement for within-player fairness. Do not adopt based solely on pooled averages or simulated predictions. Remaining implementation work is shared feature/prediction parity tests, full operational inventory check and non-serving shadow integration with versioned configuration, preserving the existing selection until a separately approved activation.


## Final model audit — Dec 6, 2026 (owner-requested)

No grading, serving, inventory scan, model deployment, or new-set generalization work. Same exact frozen-V7 day-choice panel for all comparisons: 1,754 canonical decisions, 1,782 puzzle/environment/day cells, 138,791 first canonical-person answers, 346 later unseen-source cells/28,062 answers. Five source-disjoint folds and earlier-only fit (before Nov 18); historical validation repeatedly examined and exploratory. Production queries read-only. All multinomial fits converged with max gradient <1e-6. Reported noise-adjusted RMSE uses answer-weighted n>=50 cells, not individual answer errors or independent confidence intervals.

### Recency is a material predictor in its own right

Within Main alone, age on the day served (not today's set age):

| Set age | Cells / answers | Actual trophy / V7 score | 33-feature prediction score bias |
|---|---|---|---|
| 0–60 days | 139 / 14,862 | 51.4% / 78.0 | -5.80 |
| 61–120 | 170 / 14,932 | 49.2% / 72.5 | +0.95 |
| 121–365 | 229 / 20,098 | 46.3% / 71.5 | +1.23 |
| 366–730 | 48 / 2,492 | 40.5% / 64.5 | +5.19 |
| 731+ | 19 / 1,391 | 37.3% / 61.5 | +10.80 |

Main FRA 15,343 answers 51.47%/77.98; HOB 11,853 52.10%/73.50; OTJ 505 40.59%/61.41 (only five OTJ cells). Later Main recent sets also outperform older sets; individual bins need not be monotone. Selection, population, set identity and familiarity confounding preclude causal inference.

Hold Cube depth and neutral colorless representation constant. Exclude all Latest interaction features including latest-colorless in age-only and rank-only arms. Release rank counts known regular release dates strictly newer than puzzle set and no later than day served, using 29 distinct dates from environment policy, not future dates or player outcomes. Rank features interact log(1+rank), current-release and previous-release indicators with log normalized V7 probability and trophy indicator. Calendar age = log(1+days/30), interactions with log probability/trophy and stage. No card ID, person ID or set intercept. Rank is a proxy for draft recency, not measured drafts played.

| Model | Features | Full trophy/score RMSE | Later trophy/score RMSE | Later Brier / log loss | Later bias trophy/score |
|---|---:|---|---|---|---|
| No regular recency/environment | 28 | 14.91/10.43 | 15.56/10.65 | .20658/1.19489 | -2.25/-1.76 |
| Env reference | 33 | 14.17/9.54 | 14.90/9.71 | .20457/1.18421 | -2.88/-2.22 |
| Calendar age only | 32 | 14.38/9.69 | 15.41/10.24 | .20612/1.18976 | -4.18/-3.40 |
| Age + env | 37 | 14.09/9.39 | 15.00/9.70 | .20487/1.18438 | -3.80/-2.89 |
| Release rank only | 34 | 14.05/9.27 | 15.04/9.77 | .20500/1.18558 | -3.03/-2.44 |
| Rank + age, no Latest label | 38 | 14.06/9.26 | 14.98/9.61 | .20481/1.18493 | -1.76/-1.49 |
| Rank + age + env | 43 | 14.01/9.21 | 14.89/9.53 | .20454/1.18357 | -1.82/-1.48 |

The 38-feature model removes nearly all historical aggregate Main/Latest bias (+.73–.77pp / +.56–.61 Main, -.69–.74pp / -.97–1 Latest for rank arms). Current-release Main score bias +2.67 and Latest -.97 remain for rank+age; 43-feature biases approximately zero in both. Same set and calendar week: 13 overlapping groups (18,997 Main and 46,080 Latest answers; balanced min-count weighting 15,593), observed Latest minus Main +5.10pp/+3.72 points. 33 predicts +10.64/+9.45, 38 predicts +1.88/+.03, 43 predicts +4.93/+3.62. Only five identical puzzles have both environments (231/263 answers, balanced weight 103); observed gap +4.62pp/+1.33 score, 38 predicts -.49/+.07, 43 predicts +1.48/+3.34. This is too small to identify a causal environment effect. The 13-week comparison compares different puzzles and users, conditional on the model's V7 covariates, not a randomized or same-player comparison. Rank+age mostly explains the old coarse environment adjustment; a smaller residual environment interaction still predicts better in this sample.

### Corrected mana ablation and direct two-target comparison

Corrected conservative parser actually changes outputs; no-mana is independently refit (23 features, removes ten mana-context features). Conservative 34-feature full RMSE 14.18/9.53, later 14.93/9.67, log loss 1.18471; no mana 14.42/9.88, later 14.93/9.96, log loss 1.18637. Reference 14.17/9.54, later 14.90/9.71. Retain original proxy, not a rules-mana parser.

Same day-level rows, folds and chronology for direct models, bounded conditional miss score fit using 7 prior puzzle-level inputs, logistic ridge .02, Newton fit, with eligible-only and all-history variants. Expanded all-history challenger adds stage, Cube, environment and calendar-age interactions. Full/later RMSE: prior 15.16/10.91 and 15.93/11.14; all-history 15.17/10.86 and 15.87/10.95; expanded 14.41/9.84 and 15.32/10.13. Even expanded direct underperforms 33 on both targets in both populations; also cannot predict competing card shares. No fabricated choice distribution or log loss for direct models.

Drop whole feature groups independently, refit. Reference later RMSE 14.90/9.71, log loss 1.18421. No shape 14.96/9.64 / 1.18614; no rarity 14.92/9.71 / 1.18792; no type 15.13/9.92 / 1.18811; no depth interactions 14.94/9.74 / 1.18486; no grade-related terms 15.18/9.91 / 1.18724. No convincing group removal; retained all. This is group ablation, not proof every individual feature is indispensable.

### Large residuals (>=50 answers per cell)

Reference: 1,099 well-sampled historical cells/136,803 answers. Later 346/28,062. Absolute score residuals historically Main 8.75, Latest 6.45, Cube 7.64; later 8.96, 7.54, 7.56. Later off-color trophy proxy mean trophy bias -5.01pp versus -2.37 otherwise, score MAE 8.97 vs 7.92. Later no alternative award >=80 score MAE 9.12 vs 6.08 otherwise. Largest later 10% score underpredictions (35 cells/2,862 answers) mean signed score error -18.63; only 2.9% have an >=80 alternative vs 32.1% overall; off-color trophy 28.6% vs 18.5%, rare/mythic trophy 40% vs 34.4%. Largest overpredictions 35 cells/2,775 answers mean +16.69, 28.6% >=80 alternative, 48.6% Main vs 38.2% overall. These are descriptive, not proof of causal missing features. Some high-stakes packs have substantially better human choices than the model predicts; do not adjust V7 awards or add post-hoc heuristics. Recency is the clearest systematic correction; no additional large residual feature justified without independent evidence.

### Fixed combined policy, no new thresholds

| Model | Full E/N/H/S actual trophy / score | Later E/N/H/S actual trophy / score |
|---|---|---|
| 33 | 80.9/84.8, 63.1/77.2, 43.9/67.7, 36.6/85.2 | 82.4/85.9, 63.2/80.0, 46.2/68.2, 35.6/85.8 |
| 38 | 81.3/85.2, 64.2/78.7, 43.0/67.3, 37.7/85.5 | 81.5/85.4, 62.9/79.1, 44.1/67.7, 33.9/85.4 |
| 43 | 80.5/84.7, 63.5/78.5, 43.5/67.4, 37.7/85.8 | 80.6/84.8, 63.1/79.2, 45.3/67.5, 33.9/85.2 |

43 full source×day clustered gap intervals [9.6,24.6], [13.0,27.2], [2.1,10.2], [7.0,14.9] (trophy E-N/N-H, score E-N/N-H); later [5.8,27.7], [6.0,30.2], [-2.2,13.3], [4.0,19.2]. Full Main 43 E/N/H 83.0/60.2/42.1% and 86.3/76.5/64.7; previously 83.4/59.5/42.1% and 87.3/70.5/65.1. Later Latest Hard only three decisions (254 answers), 49.2%/79.5, versus Normal 61.3%/79.3; not a reliable score continuum there. Below 10% observed trophy among well-sampled Hard: full 33/38/43 respectively 6/9/8 of 189; later 1/4/2 of 58/59/57. Split quality 43 full 86.5% of choices >=75, 89.5% competing-choice diagnostic; later 85.7%/84.7%. No exact target optimization. Earlier paired-person tests apply only to 33; rerun for whichever new specification is adopted, not claimed done for new arms.

**Recommendation:** retain card-choice architecture, all current mana/shape/type/rarity/depth/grade groups and Cube treatment. Replace coarse Main/Latest-only recency proxy with explicit release rank and calendar age. Prefer 43-feature rank+age+env as the best measured prediction specification; 38 without Latest label is a credible simpler challenger, nearly as good, and residual environment correction is not causally established. Differences between 38 and 43 are small; compare prospectively with frozen specifications, not further historical threshold optimization. No production adoption yet: current worker/SQL shadow artifact remains 33-feature. To adopt the 43 recipe must export full-history fit, implement versioned feature parity with a release-date/rank lookup as of serving day, update shadow selector, rerun paired-person and targeted end-to-end tests, obtain activation approval. No comprehensive inventory scan or new-set study required by owner. No claim of independent confirmation.

Reproduction: `scripts/packone-player-difficulty-final-model-audit.mjs recency|ablation|rank`, read-only DATABASE_URL. Output files `research/player-calibration-final-audit-recency.json`, `...-ablation.json`, `...-release-rank.json`, `...-rank-policy.json`. Policy comparison uses environmentCalibration with auditSpec reference {env:true,color:true}, rank-age {rank:true,age:true,color:true,noLatestColor:true}, rank-age-env {rank:true,age:true,env:true,color:true}; releaseDates from RELEASE_ORDER_SQL, maxIter 150, cold false, policyNames ["combined-2-8"], deep true. Executed connector read-only panel plus actual fetched JS functions in isolated runtime, not native CLI or full CI. No user, card or puzzle identifiers in saved aggregate reports.
