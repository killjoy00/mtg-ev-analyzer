# Pack One v7 joint model: preregistered protocol (`v7-joint-v1`)

Issue #1863. Status: **frozen before any joint fit is run.** Results and the development log are appended below `## Development log` and must not change anything above it. No production writes, no historical regrades, no CI gate changes. The assessment window is not opened by this cycle.

## Why a rebuild

v6 support for a candidate is `logistic(logit(base) + 0.75 * min(1, pool/8) * pair_lift + 0.75 * colour_shift)`, normalised over the pack (`scripts/build_replays.py:402-460`):

- `base` is a marginal picked/seen rate with fixed pseudo-counts, not a choice probability conditional on the rest of the pack.
- Both 0.75 strengths and the `min(1, pool/8)` ramp are hand-set; the colour shift uses fixed commitment buckets `0, 1-2, 3-5, 6-9, 10+` (`scripts/deck_fit.py:54`).
- Normalised marginal rates are under-confident: confidence ECE 0.19-0.24 (`docs/MODEL-EVALUATION.md`, finding 1).

The retrofit (`v7-combined-final-v1`) multiplies that support by a half-scaled, clipped residual and a separate calibration layer. Each layer compensates for the one below. This protocol fits one conditional-choice model whose every strength is estimated, and makes the retrofit its comparator and fallback.

## Estimand

The probability that a strong drafter takes candidate *i* given the offered pack, the Pack One pool, the pick number and the format. Served slice only: Pack One picks 1-10 (Powered Cube 1-11), as in the reviewed protocol.

## Model J

Conditional logit: `P(i) = exp(u_i) / sum_j exp(u_j)` over the offered pack, with

1. **Card strength.** A per-format card main effect plus a deviation for each pick band `{1-3, 4-6, 7-11}`. The main effect has a Gaussian prior centred on its rarity group mean (`pool_aware_v7_rarity_shrinkage_ab.group_for`) plus `gamma * Model C strength` (`pool_aware_v7_outcome_strength`, non-Cube formats). Outcome strength enters only through this prior: a per-card constant is not identified separately from the card effect.
2. **Colour fit.** Shared across the 30 regular formats, with per-format deviations under a Gaussian prior. For a candidate with known colours (v6 splash-inclusive inference) the cells are:
   - mono-coloured pool cards sharing a colour, bucketed `0, 1, 2, 3, 4-5, 6+`, crossed with pool-size band `{1-3, 4-6, 7-10}` and candidate class `{mono, gold, colourless, unknown}`;
   - gold pool cards sharing a colour, as a separate count term per band;
   - indicators for including the pool's most common colour, including its second colour, and lying wholly outside the top two (pool of 3 or more), each crossed with single or multi pip from parser v2.
   Pick 1 (empty pool) gets no colour terms.
3. **Pair context.** v6's stage-matched pair lift, recomputed from cross-fitted strong-player counts, times `min(1, pool/8)`, with a free coefficient.
4. **Deck-play colour shift.** v6's colour shift, cross-fitted, with a free coefficient.
5. **The six reviewed mana features** (parser v2 final six), free shared coefficients with per-format deviations.

There is no clip, no 0.5 scale and no separate calibration layer.

## Skill

Two arms, chosen in development by strong-player holdout log loss:

- **J-S:** fit on strong drafters only.
- **J-H:** fit on strong and ordinary drafters together, with strong-specific deviations for card effects and colour cells under a Gaussian prior centred at zero. Scoring uses the strong utilities.

Strong and ordinary cohorts, cutoffs, minimum games, purge and the strict/legacy evidence classes are inherited exactly from the reviewed preparation (`pool_aware_v7_refit.prepare`).

## Data

- **Training:** baseline window plus the first 70% of the residual window. The split is the existing chronological cut (`pool_aware_v7_context_stage_ab.split`).
- **Development holdout:** the last 30% of the residual window.
- **Cross-fitting:** count-derived inputs (terms 3 and 4, plus colour inference) are computed for training rows from five draft-level folds, salt `v7-joint-v1-fold`, excluding the row's own fold. Holdout, validation and production rows use counts from all training drafts.
- **Validation window:** read once, in the final run, by every contender together.

## Fitting

Penalised maximum likelihood, L-BFGS, analytic gradients. Gaussian prior precisions are chosen on the development holdout from fixed grids. Shared terms use two passes: per-format fits, then a precision-weighted shared estimate, then per-format refits shrunk toward it. Powered Cube is fitted on its own data with its colour deviations shrunk toward the shared curve, with the strength chosen in development. No Traditional fit: Traditional puzzles are scored by the format's Premier model.

## Development (free iteration on the holdout)

Allowed choices: prior precisions, component ablations (each of terms 2-5 on or off), J-S versus J-H, and inferred versus printed colours. Every development run is logged below with its metric. Each choice goes to the lower pooled strong-player holdout log loss over Strict and Legacy regular formats. The J recipe is then frozen in `research/POOL-AWARE-V7-JOINT-CONFIG.json` before validation.

**Temperature fairness.** v6 and every retrofit arm are under-confident by construction. Each contender gets one pooled temperature fitted on the development holdout and applied unchanged at validation. J's temperature is expected to be near 1. Ranking metrics are unaffected.

## Grading map

A calibrated model scored with `95 * ratio` gives much harsher partial credit than v6 does (`docs/MODEL-EVALUATION.md`, finding 1). The model decision uses grade-free metrics only. J's default grade map is `95 * ratio^(1/tau_g)`, with `tau_g` fitted on the development holdout so that the strong-player share graded below 25 equals v6's. This keeps current difficulty. The partial-credit calibration work may replace the map; that is a separate product decision and does not change the model.

## Validation (one read)

Contenders: v6 at temperature 1 and at its development temperature; the current reviewed refit (run 46107297635); the retrofit package selected by its own predeclared order (`research/POOL-AWARE-V7-COMBINED-CONFIG.json`); and frozen J. Paired whole-draft bootstrap, 400 draws, the reviewed seeds. Scopes are Strict and Legacy pooled regular formats.

**J is the model of record if all of the following hold in both Strict and Legacy:**

1. Strong log loss, J minus v6 (development temperature): upper bound < 0.
2. Strong log loss, J minus the selected retrofit package (development temperature): upper bound < 0.
3. Eight-pick profile AUC, J minus the retrofit package: lower bound >= -0.002. **Report-only since 2026-12-01 (owner decision before the read; see the log): reported with its interval, not a gate.**
4. Within-skill win correlation, J minus the retrofit package: lower bound >= -0.001.
5. Top-1, J minus v6: lower bound >= -0.01.
6. Severe tail under J's grade map: no more than v6 plus 1 point.
7. Traditional validation (Premier model): conditions 5 and 6 against v6.

Otherwise the retrofit's predeclared order decides. Powered Cube uses J if conditions 1, 5 and 6 hold on Cube; otherwise it uses the retrofit's Cube arm.

Reported, never gating: per-format results, a leave-one-format-out cold-start check (shared terms and priors only), commitment-cell O/E, and the score-movement distribution as a bug check.

## Production shadow

Read-only rescoring of stored Pack One puzzles, using pack, pick, pool and candidates (`scripts/pool_aware_v7_final_production_shadow.py`), with parity checks, floors and bands. Commitment-cell O/E on trophy picks is report-only, flagged outside `[0.85, 1.15]`.

## Shipped coefficients

After acceptance, refit the frozen J recipe on baseline, residual and validation windows together, then run a second read-only shadow and report how far the coefficients moved. The recipe does not change.

## Development log

- **2026-11-29, before any fit (clarifications).**
  - Fold assignment uses v6's own fold-isolated builder (`build_replays.build_fold_training`, `stable_fold(draft_id, 5)`) instead of a new salted hash, so the cross-fitted counts are built exactly the way production builds v6.
  - Deck observations behind colour inference are the training strong drafts' own games. Where game times exist, only games before the validation window are used.
  - Model C strength for development excludes the holdout drafts' games.
  - For the single validation read, the frozen J recipe is refit on the baseline window plus the full residual window, matching the retrofit's full-residual refit. Development uses the 70% split only.
- **2026-11-29, pilot (KTK only; one small format, not a decision).** Holdout: 830 strong decisions.
  - v6 as served: log loss 1.315, top-1 0.542. v6 at its holdout temperature: 1.187.
  - J (S-all): 0.945. J-H: 0.938. Card-only conditional logit: 1.267 (tempered).
  - Unfitted check: v6's own logit base plus 5 times its pair context reaches 1.011 (tempered) and top-1 0.613. Most of the gain comes from v6's pair context, which v6 scales by 0.75 * min(1, pool/8). The fitted coefficient is about 5.
  - Added development candidates: pair context with a coefficient per pick band, pair context times log(1 + evidence weight), and v6's logit base as a learned term. KTK: pair bands about -0.01; the others are within noise.
  - Every arm's holdout temperature exponent is about 1.12, consistent with attenuation from fold-built training features.
- **2026-11-29, round 1, partial (9 formats: 7 Strict, 1 Legacy, plus HBG outside the pooled scopes).** Each contender uses its own pooled holdout temperature.
  - Strict, strong log loss: v6 1.113; J1 0.934. Difference -0.179 [-0.187, -0.172].
  - Legacy: v6 1.240; J1 1.087. Difference -0.153 [-0.166, -0.141].
  - Top-1: Strict 59.1% to 64.5%; Legacy 54.5% to 59.7%.
  - Ablations, Strict: removing pair context costs 0.067; colour cells 0.009; strong/ordinary hierarchy 0.005 (S versus H); pair bands plus evidence 0.005; mana features 0.0017; deck colour shift 0.0008. Outcome strength, v6 logit base, card penalty 0.1 versus 0.3 and skill penalty 10 versus 3 are each at most 0.0013.
  - Added development candidates (tables v2): strong-count pair-lift max, min and positive and negative weighted sums; fold-isolated Pack One pair counts from every training drafter (base, context by pick band, context times evidence, and the same summaries).
- **2026-11-29, round 1 complete (all 31 formats; run 46249946878, pooled artifact digest sha256:7ce77131...7e3835).** Each contender uses its pooled holdout temperature.
  - Strict (21 formats, 173,406 decisions): v6 1.1106, J1 0.9446, difference -0.166 [-0.169, -0.163]; top-1 0.592 to 0.646.
  - Legacy (6 formats, 63,364 decisions): v6 1.1614, J1 0.9923, difference -0.169 [-0.174, -0.165]; top-1 0.576 to 0.632.
  - Powered Cube (4,120 decisions): v6 1.4577, J1 1.1766, difference -0.281 [-0.308, -0.256]; top-1 0.473 to 0.571.
  - J1 beats v6 on raw log loss and top-1 in every one of the 31 formats (log-loss differences from -0.225 for NEO to -0.459 for SIR).
  - Ablations, Strict: pair 0.068; colour 0.010; strong/ordinary hierarchy 0.0007 (H-all 0.9510 versus S-all 0.9517; not measured with pair bands); pair bands 0.004; pair evidence 0.0005; logit base 0.0018; features 0.0014; shift 0.0012. Outcome strength, card penalty and skill penalty are each at most 0.001.
  - J1 (H, pair bands, pair evidence, logit base, card 0.3, band 1) is the round-1 recipe. Round 2 tests the v2 pair terms on top of it.
- **2026-11-29, independent leakage audit of round 1 (report-only; another agent, exact run commits).**
  - **Reproduced:** J1 minus v6 is -0.166026 Strict, -0.169070 Legacy and -0.281131 Cube. An independent KTK refit matched the run's losses to 1e-6.
  - **Passed:**
    - holdout drafts are absent from the count and colour tables;
    - training rows are scored only by models that exclude their own fold;
    - a row's own pick is excluded from its pair lift;
    - holdout labels do not affect the fit;
    - temperature is treated symmetrically (leave-one-draft-out temperatures leave the deltas unchanged to six decimals);
    - the comparator is the exact reviewed v6.
  - **Failed, development only:**
    - colour-inference games were bounded by the validation start rather than the 70% training cutoff, so later games from earlier training drafts could enter;
    - Model C excluded the named holdout drafts but admitted other sources that started after the cutoff. Removing Model C costs at most 0.000024.
    - **Fix:** both are now bounded by the training cutoff (schema `v7-joint-tables-v3`), with a self-test. Tables v3 will be rebuilt, and the final development numbers come from v3. Archives without game timestamps (legacy evidence class) cannot be bounded by game time; this is inherited from the reviewed pipeline.
  - **Failed by design:** recipe selection uses the holdout (the KTK pilot informed later features), so development intervals are conditional on the chosen recipe. The single validation read with a frozen recipe is the unconditional test.
  - **Not determinable:** the same player in training and holdout. The archives have no stable player key; the split is chronological by draft.
  - **Correction to earlier statements:** pair context is the largest component, not the majority of the gain. Removing all pair terms costs 0.068 Strict (41% of the gain), 0.068 Legacy (40%) and 0.138 Cube (49%). The earlier "most of the gain" (KTK pilot) and "about two thirds" (round-1 commit message) were wrong.
- **2026-11-29, finalist rule (before round 2 results).** Round 2 (tables v2) supplies the shortlist; round 3 on tables v3 decides the frozen recipe.
  - The shortlist is J1; the round-2 best in Strict and the round-2 best in Legacy (pooled tempered strong log loss); and every round-2 variant within 0.002 of its own scope's best, taking the union over scopes. J1 without pair terms is added for attribution.
  - Each finalist exports its holdout probabilities.
  - The J1 v2-to-v3 difference measures the combined effect of both chronology fixes. The colour-only effect is not separately identified.
- **2026-11-29, round 2 (tables v2, before the chronology fix; run 46265920917, pooled artifact sha256:05bc1084...0cc07).**
  - MOM is missing: its v2 table runner was lost, so Legacy here is 5 formats (BRO, DMU, NEO, ONE, SNC).
  - **Parity:** J1 reproduces round 1 in every shared format; the largest per-format raw log-loss difference is 2.8e-6.
  - **Pooled tempered strong log loss, Strict / Legacy / Cube:**
    - v6: 1.1106 / 1.1509 / 1.4577.
    - J1: 0.9446 / 0.9883 / 1.1766.
    - J1-ps: 0.9408 / 0.9836 / 1.1629.
    - J1-aux: 0.9369 / 0.9804 / 1.1587.
    - J1-aux-as: 0.9337 / 0.9757 / 1.1465.
    - J2: 0.9334 / 0.9755 / 1.1438.
    - J2-s1: 0.9333 / 0.9755 / 1.1438.
    - J2-S: 0.9342 / 0.9768 / 1.1504.
    - J2-no-strong-pair: 0.9369 / 0.9782 / 1.1690.
  - **Differences:**
    - J2 minus v6: -0.177 [-0.181, -0.174] Strict, -0.175 [-0.182, -0.169] Legacy, -0.314 [-0.338, -0.290] Cube.
    - J2 minus J1: -0.011 Strict, -0.013 Legacy, -0.033 Cube.
  - **Finalists** (rule above: each scope's best, plus anything within 0.002 of that scope's best, union): J2, J2-s1, J1-aux-as and J2-S. Round 3 also runs J1 and J1 without pair terms. J2 differs from J1 only in its pair terms, so J1 without pair terms is also J2's attribution baseline. All on tables v3, all exporting holdout probabilities.
- **2026-11-29, owner decision: grading map B.** J's grade is `95 * ratio^(1/tau_g)`, with ratio = candidate probability / pack leader probability; the trophy pick still scores 100.
  - tau_g is fitted once, on the frozen recipe's round-3 development holdout, so that the share of strong players' actual picks graded below 25 equals v6's under its production grade.
  - There is one tau_g for the pooled regular formats and a separate one for Powered Cube.
  - tau_g is frozen with the recipe, before the validation read.
  - The severe-tail and profile-AUC acceptance checks use this map.
- **2026-11-29, owner decisions on player-facing rules (do not affect the model decision).**
  - **Serving floor:** for the v7 corpus, a findability floor (J's tempered probability for the trophy pick of about 12% or more) replaces the implied-score-20 floor. The threshold is provisional until the part-2 served-puzzle check.
  - **Difficulty:** rated on findability and expected score, with quantile bands.
  - **Evidence and scope:** `research/POOL-AWARE-V7-SERVING-RULES.md` and `scripts/pool_aware_v7_floor_compare.py` (round-3 J2 exports for MSH, ECL, KTK and HOB). These rules are not acceptance criteria for J and do not change the validation read.
- **2026-11-29, round 3 (corrected tables v3, all 31 formats).** Runs: 46284666821 (29 formats), 46310120996 (WOE) and 46316888773 (MOM plus the 31-format aggregate). Pooled artifact sha256:39d42941...a34f3.
  - **Pooled tempered strong log loss, Strict / Legacy / Cube:**
    - v6: 1.1106 / 1.1614 / 1.4577.
    - J1: 0.9446 / 0.9923 / 1.1766.
    - J1-no-pair: 1.0125 / 1.0598 / 1.3145.
    - J1-aux-as: 0.9337 / 0.9794 / 1.1465.
    - J2: 0.93334 / 0.97909 / 1.14382.
    - J2-s1: 0.93334 / 0.97909 / 1.14382 (lower than J2 by about 5e-6 in each scope).
    - J2-S: 0.9342 / 0.9797 / 1.1505.
  - **J2-s1 minus v6:** -0.177 [-0.180, -0.174] Strict, -0.182 [-0.188, -0.177] Legacy, -0.314 [-0.338, -0.291] Cube. Top-1 rises from 0.592 to 0.649 (Strict), 0.576 to 0.636 (Legacy) and 0.473 to 0.578 (Cube).
  - **Effect of the chronology fixes:** J1's per-format raw log loss moved between -0.00014 and +0.00006 from tables v2 to v3, median about 0. The fixes changed neither the result nor the ranking of finalists.
  - **Pair attribution on corrected data:** removing every pair term from J2-s1 costs 0.079 Strict (45% of the gain over v6), 0.081 Legacy (44%) and 0.171 Cube (54%). J1-no-pair shares all of J2-s1's non-pair terms.
  - **Frozen recipe:** J2-s1, the lowest pooled Strict-plus-Legacy log loss, as the rule requires. Temperature exponents for J are 1.10 Strict, 1.10 Legacy and 1.00 Cube; for v6, 1.75, 1.65 and 1.75. Both are recorded in `research/POOL-AWARE-V7-JOINT-CONFIG.json`, with status `recipe-frozen`. The validation read stays blocked until Map B tau and the metrics module are recorded and the status becomes `frozen`.
- **2026-11-29, round 4 plan (before any result; owner review: do every remaining development item).**
  - **Protocol gap acknowledged.** The two-pass cross-format pooling of shared terms (section "Fitting") was not implemented in rounds 1 to 3; every format was fitted with a weak structural prior around zero. Round 4 implements pass 2:
    - the prior mean is the training-decision-weighted mean of J2-s1's round-3 structural coefficients over the 30 non-Cube formats, computed from training rows only;
    - Powered Cube shrinks toward the same estimate;
    - pull strength tau_struct takes the values 10, 100 and 1000.
  - **Also tested:** per-pick card deviations with tau_band 3 and 10, in place of three pick bands; printed colours from mana-cost pips, in place of v6 deck-play inference (the protocol's listed development choice); and printed colours combined with pooling at tau_struct 100.
  - **The combined arm reuses the inferred-colour shared estimate.** This is an approximation, disclosed here.
  - **Selection rule** (unchanged): the lowest pooled tempered Strict-plus-Legacy strong log loss. A replacement for J2-s1 must also not be worse in Cube.
  - **If the recipe changes,** Map B tau is refitted and the metrics module is re-checked before the freeze.
  - **Run in parallel by other agents, on their own branches:** the cold-start study (`--training-limit`) and the learned-synergy challenger.
- **2026-11-30, round 4 (all 31 formats).** Runs: 46341678103 (30 formats; MOM's runner ran out of memory) and 46361079326 (MOM rerun with lower peak memory; its aggregate joins both). Pooled artifact sha256:4c8264c6...cb68.
  - **Pooled tempered strong log loss, change versus J2-s1** (Strict+Legacy decision-weighted / Strict / Legacy / Cube):
    - picks-b10: -0.000005 / -0.00009 / +0.00022 / +0.00232.
    - pool-t10: +0.000001 / -0.00000 / +0.00000 / +0.00002.
    - pool-t100: +0.000024 / +0.00003 / +0.00002 / +0.00020.
    - pool-t1000: +0.000092 / +0.00010 / +0.00007 / +0.00023.
    - picks-b3: +0.000153 / +0.00006 / +0.00040 / +0.00348.
    - printed: +0.000169 / +0.00035 / -0.00033 / -0.00179.
    - printed-pool-t100: +0.000177 / +0.00036 / -0.00032 / -0.00155.
  - **Decision under the rule.** picks-b10 has the lowest Strict+Legacy log loss, by 5e-6, but is worse in Cube by 0.0023, so it cannot replace J2-s1. Every other arm is worse on Strict+Legacy. **J2-s1 remains the recipe.**
  - **Interpretation.**
    - Cross-format pooling has no effect at full data. Its value for new sets is the cold-start study's question.
    - Per-pick stages overfit Cube.
    - Printed colours trade Strict against Legacy and Cube, and lose overall.
    - Refinements of this kind now move the result by about 1e-4, against J2-s1's gains over v6: -0.177 Strict, -0.182 Legacy, -0.314 Cube.
  - **Protocol gap closed.** Pass-2 pooling is implemented and was measured to make no difference.
- **2026-11-30, metrics module pinned and single-read wiring built (read not launched).**
  - **Metrics module.** `scripts/pool_aware_v7_joint_metrics.py`, commit d124aaf6, sha256 b27a5714...fa5d. Verified in run 46332423142 (39 of 39 jobs), certificate run 46341284510 and acceptance dry run 46351460758. Merged from `research/v7-joint-metrics` together with the acceptance scorer and the optional same-read hook in `pool_aware_v7_combined.py`. The hook does not change any arm's calculation. The retrofit fit and measurement run on the same commit, so the code-digest guard holds.
  - **Gap found: the retrofit arms had no development temperature.** Temperature fairness and condition 2 require one for every contender. `scripts/pool_aware_v7_combined_develop.py` (workflow `pool-aware-v7-retrofit-develop.yml`) adds them:
    - It fits the reviewed refit recipe and both combined layers on J's 70% residual split. Model C is bounded at the training cutoff.
    - It scores the same 30% strong holdout as J.
    - It joins the result to J's round-4 per-draft losses. Holdout membership and per-draft counts must match exactly, and v6 losses must agree to within 1e-6.
    - It pools one exponent per arm and scope on J's grid, refusing boundary values, and writes the frozen temperature file the scorer authenticates.
    - **Disclosed deviation.** The frozen calibration-layer weights (run 46218343204, about ten pooled cells) were fitted on full residual windows, so layer-on arms see their holdout through them. Any optimism favours the comparator.
  - **Single read.** `scripts/pool_aware_v7_joint_read.py` prepares the validation and Traditional cohorts once per format and keeps them in a private local file. J final tables, the J final fit and the retrofit measurement with the acceptance capture all consume that file. Final-phase tables no longer prepare validation on their own. J's final output exports Traditional rows separately, because the validation export may hold only validation and shadow rows.
  - **Workflow.** `pool-aware-v7-joint-final.yml` replaces `pool-aware-v7-combined.yml`, which is removed so no second workflow can read validation. Its preflight refuses to run unless all of the following hold:
    - the joint config is `frozen`;
    - the combined config is frozen;
    - the metrics digest matches its pin;
    - `validation_read.retrofit_temperatures` is pinned;
    - the commit is tagged `[joint-final-read]`.
  - **Still required before the owner can freeze:** the retrofit temperatures (run 46424908905). Cold-start LOFO predictions are report-only. If none are supplied, the scorer reports them as missing.
- **2026-11-30, cold-start study complete (grading agent; run 46423590862, report on #1863).** KTK, TMT, HOB, FRA, MSH and FDN, each with its earliest 5%, 10%, 25% and 100% of training drafts. The holdout is unchanged. The comparator is v6 cross-fitted on the same reduced data.
  - **Result.** J2-s1 beats v6 in all 24 cells on log loss and top-1, every paired interval excluding zero. Pooled log loss J − v6: −0.252 at 5%, −0.204 at 10%, −0.165 at 25%, −0.157 at 100%. Top-1 gain: +7.5, +6.3, +5.5 and +5.1 points. J also wins in all 24 cells at the frozen exponents (J 1.10, v6 1.75).
  - **New-set rule.** No transitional v6 period. The smallest tested cell (KTK 5%: 388 drafts, 81 strong) is the minimum evidence, not a derived threshold. Less data, including launch day, is untested.
  - **Open for serving rules, not acceptance.**
    - The pooled best exponent drifts with data: 0.90 at 5%, 0.95 at 10%, 1.00 at 25%, 1.10 at 100%. J is over-confident on thin sets, and findability and grades depend on the exponent.
    - Absolute quality at 5% is far below a mature set: J loss 1.30 against 0.91, top-1 52% against 66%.
    - Serving part 2 decides the readiness rule and the new-set exponent together.
  - **The study used J2-s1.** If the recipe changes, it is rerun on the new recipe.
- **2026-11-30, review fixes to the single read (metrics agent's static review).**
  - **Single read.** Final-phase tables no longer parse validation choices from the archive. The archive scan covers baseline and residual drafts only. Validation rows are built from the prepared records, in their order, as Traditional rows already were, and a row-count check guards them.
  - **J production shadow report.** `scripts/pool_aware_v7_joint_shadow.py` runs inside the read job before the private puzzle map is deleted. It reports aggregates only:
    - parity of the stored `interesting` flag against the v6 formula;
    - grade movement from v6 to Map B;
    - v6 eligibility against the provisional four-card minimum and 12% findability floor;
    - v6 bands against J findability and expected-score buckets;
    - commitment-cell O/E on trophy picks for J and v6, flagged outside [0.85, 1.15].
    Provisional serving thresholds are reported, never applied.
  - **Relaunch guard.** Re-run attempts are refused in preflight and at the start of every read job. Preflight also refuses to run if any earlier run of the final workflow started a read job, unless the owner records that run in `validation_read.relaunch_approved_over_runs`.
  - **LOFO** stays unsupplied and report-only. The cold-start study answers the new-set question.
- **2026-11-30, owner decision: report-only J2-s1 comparison if the recipe changes.** If the learned-synergy embedding becomes the frozen recipe, the single read also fits and scores plain J2-s1 on the same prepared cohorts, as a report-only comparison. It enters no acceptance condition. Whatever it shows, the shipped recipe does not change after the read. A disagreement would start a new development study, not a swap.
- **2026-11-30, round 5 plan: card-value drift (predeclared before any result).**
  - **Standard (owner).** Every puzzle is graded against one time-independent answer: the best current estimate of what strong drafters would pick. That means late-format strength estimated from all the data, with recent drafts weighted more. Grading by the source draft's date would depend on information the player cannot see. No trend extrapolation.
  - **Method.** Tables v4 add each draft's time and the training end; every other array is unchanged. `Config.half_life_days` weights each training row's likelihood by 0.5 ** (age / half-life), with age measured back from the training end. The weighting is unnormalised (old evidence counts less, so priors weigh relatively more), and the prior scale is unchanged.
  - **Arms** (`research/v7-joint-dev-round5-drift.json`): J2-s1 (no weighting) and half-lives of 120, 60, 30 and 14 days, on the same development split and holdout. The holdout is the most recent 30% of the residual window, so it measures prediction of later strong drafters.
  - **Parity.** The J2-s1 arm must reproduce round 4's J2-s1 per format, confirming tables v4 change nothing else.
  - **Rule.** Same bar as learned synergy:
    - lowest pooled tempered Strict-plus-Legacy strong log loss among the half-life arms;
    - improvement over J2-s1 of more than 0.002 in Strict and in Legacy separately;
    - Cube no worse.
  - **If drift and synergy both pass,** a combined confirmation round is run before the freeze. This is the last development round; later ideas wait for post-release data.
- **2026-11-30, retrofit development temperatures (run 46424908905, all 31 formats).** Temperature file sha256 635dac99...6e03 is pinned in `validation_read.retrofit_temperatures`.
  - **Checks passed.** In every format, holdout membership and per-draft counts match J's exactly and v6 per-draft losses match to within 1e-6. Pooled v6 exponents reproduce the frozen 1.75 / 1.65 / 1.75.
  - **Exponents** (Strict / Legacy / Cube; all inside the grid):
    - refit and off-contrast: 1.75 / 1.65 / 1.70;
    - on-contrast, on-strong, off-strong and off-outcome: 1.70 / 1.65 or 1.60 / 1.70;
    - on-outcome: 1.65 / 1.60 / 1.70.
  - **Development preview of condition 2** (tempered strong log loss, retrofit minus J2-s1, 95% interval):
    - best retrofit arm (on-strong): +0.155 [+0.152, +0.159] Strict, +0.159 [+0.154, +0.164] Legacy, +0.294 [+0.269, +0.321] Cube;
    - every other arm is worse;
    - the best retrofit arm improves on v6 by 0.022 Strict and 0.023 Legacy, about one-eighth of J2-s1's gain.
  - **Status.** Development evidence only; condition 2 is decided at the read.
- **2026-11-30, shadow review fixes (metrics agent, second static review).**
  - **Performance.** The shadow report and the Traditional reader decompress each export array once, not once per row (20,000 synthetic puzzles take about 1 s).
  - **Parity** now follows the reviewed production shadow.
    - The J shadow query also reads the persisted `support-ratio-v1` ratings.
    - From the raw stored supports, it reconciles rating, band, top-two ratio, target ratio, the stored floor and `interesting`, and checks exported candidates and trophy against the stored payload.
    - It checks that stored rows equal exclusions plus scorable rows, and that scorable rows equal exported rows plus zero-support skips.
    - `parity_complete` requires every reconciliation count and every exclusion to be zero. Exclusions are reported, never dropped silently.
  - **Unchanged:** the metrics module and the acceptance thresholds.
  - **Hardening (third review).** The v6 rule is the reviewed `pool_aware_v7_final_production_shadow.summary`, imported rather than copied, so floor rounding at a boundary is identical. Every puzzle missing from the export must have zero stored support; any other omission is counted and fails parity.
- **2026-11-30, embedding integration parity (run 46444971185, development tables only).** The final read's embedding path (`fit_embedding` in the current model module, vendored embedding module sha256 1bad8a43...) reproduces the learned-synergy agent's development output, which ran on the older model module.
  - **BLB:** identical (rank 16, ridge 1; per-draft losses equal to the last bit).
  - **BRO:** same rank 8 and ridge 1; pooled raw loss differs by -5.8e-7, within the 1e-6 tolerance. The largest single-draft difference is 0.003, consistent with the optimizer stopping at a marginally different point inside its convergence tolerance.
- **2026-11-30, learned synergy result (runs 46444616839 and earlier, all 31 formats; verified independently).** J2-s1 plus the symmetric low-rank embedding passes the predeclared bar.
  - **Pooled tempered log loss, embedding minus J2-s1 (95% paired whole-draft interval):**
    - Strict: -0.0153 [-0.0163, -0.0143];
    - Legacy: -0.0154 [-0.0173, -0.0136];
    - Cube: -0.0177 [-0.0273, -0.0096].
  - **Baseline parity.** The J2-s1 baseline reproduces round 4 exactly (0.93334 / 0.97909 / 1.14382).
  - **Per format.** Every point estimate improves (-0.011 to -0.028). The only interval that crosses zero is KTK's. HBG, PIO and SIR are reported but excluded from pooled acceptance, as for every arm.
  - **Selection.** Ridge 1, the smallest value in the grid, won in all 31 formats. Rank: 4 in one format, 8 in 18, 16 in 12. In small formats (KTK, TMT, HBG, Cube) the inner loss rises with rank at ridge 1 (up to +0.0147 in KTK), which suggests overfitting, not a convergence failure. All 372 configurations converged.
  - **Temperature.** The embedding's pooled development exponents are 1.10 / 1.05 / 1.00, against 1.10 / 1.10 / 1.00 for J2-s1. If the embedding is adopted, the frozen exponents change.
  - **Status.** Development evidence only. The recipe is not changed yet.
  - **Predeclared next step: lower-ridge follow-up.** Adds ridges 0.3 and 0.1 to the grid (ranks 4, 8, 16; ridges 0.1, 0.3, 1, 10, 30, 100). Selection uses the inner training split only; the optimizer and the acceptance bar are unchanged.
    - **Report:**
      - the selected (rank, ridge) per format;
      - the outer delta against J2-s1;
      - the outer delta against the ridge-1-floor selection.
    - **No further extension:** if 0.1 is again the most selected ridge, the grid is not extended without an owner decision.
  - **If drift passes,** the combined confirmation round re-selects the embedding's rank and ridge with age weighting on, because weighting changes the effective sample size and so the ridge balance.
- **2026-11-30, round 5 drift result (run 46507158294, all 31 formats; development only).**
  - **Parity.** The J2-s1 arm reproduces round 4 to within 1.9e-6 raw log loss per format, with identical decision counts. Pooled values agree to the printed precision (0.93334 / 0.97909 / 1.14382). Not bit-identical: the model module has changed since round 4 (embedding and weighting code), which moves the optimizer's stopping point slightly.
  - **Pooled tempered strong log loss, arm minus J2-s1 (95% paired interval), Strict / Legacy / Cube:**
    - hl120: -0.0022 / -0.0026 / -0.0003;
    - hl60: -0.0044 / -0.0051 / -0.0005;
    - hl30: -0.0084 / -0.0098 / -0.0010;
    - hl14: -0.0162 [-0.0166, -0.0158] / -0.0187 [-0.0195, -0.0178] / -0.0020 [-0.0030, -0.0011].
  - **Rule.** hl14 has the lowest Strict-plus-Legacy loss and clears the bar (Cube improves). Every format improves at hl14, from -0.002 (Cube) to -0.042 (LTR). The pooled Legacy exponent moves from 1.10 to 1.05 at hl14 and hl30.
  - **Not yet accepted as drift.**
    - **Grid edge.** The gain roughly doubles with each halving of the half-life (0.002, 0.004, 0.008, 0.016), so the smallest value tested, 14 days, is at the edge of the grid and the gain shows no sign of levelling off.
    - **Confound.** The weighting is unnormalised. A shorter half-life lowers the total likelihood weight, so the fixed priors pull harder; that total also falls roughly as 1/half-life. A pure regularisation effect would produce the same pattern, so recency and prior strength are confounded.
- **2026-11-30, round 5b plan: drift controls (predeclared before any result).** `Config.weight_mode` adds two controls at the same half-life. Synthetic check (model self-test, true drift planted): normalised 1.339 against uniform 1.437, so the controls separate the two effects.
  - **The controls:**
    - **normalised:** the decay weights rescaled to mean 1 on fit rows, so recency only, with unchanged prior pull;
    - **uniform:** every fit row at the decay weights' mean, so the same prior pull, with no recency.
  - **Arms** (`research/v7-joint-dev-round5b-drift-controls.json`), on the same tables (run 46446607413), split and holdout as round 5:
    - J2-s1;
    - hl14, a rerun that must reproduce round 5;
    - hl14-norm and hl14-uniform;
    - hl7 and hl7-norm.
  - **Reading.**
    - **Recency** is established if hl14-norm alone clears the bar against J2-s1: better than -0.002 in Strict and in Legacy, Cube no worse.
    - **Prior strength** is established if hl14-uniform alone clears the same bar.
    - **Shares.** Report the share of the hl14 gain that uniform reproduces, by scope.
  - **Selection** for the combined round: the lowest Strict-plus-Legacy loss among the decay and normalised arms that clear the bar.
    - **hl7.** hl7 and hl7-norm are report-only. If either beats its hl14 counterpart by more than 0.002 in Strict and Legacy, the edge (whether to test shorter half-lives) goes to the owner, as for the ridge grid. The 14-day arms are then used for the combined round unless the owner decides otherwise.
    - **Uniform** is a control and is never selected. If prior strength explains the gain, changing the prior scale is a separate study and an owner decision.
- **2026-11-30, owner decision: no half-life shorter than 14 days.** Owner: "I don't want to test shorter." The hl7 and hl7-norm arms were removed from round 5b before any result; the first 5b run (46529603183) was cancelled within minutes and relaunched with J2-s1, hl14, hl14-norm and hl14-uniform. 14 days is the floor of the half-life grid; the round 5b reading and selection rules are otherwise unchanged.
- **2026-11-30, round 5b result (run 46538870409, all 31 formats; development only).** The drift gain is recency, not prior strength.
  - **Reproduction.** J2-s1 and hl14 reproduce round 5 to within 7.7e-7 raw log loss per format, with identical decision counts. This is run-to-run numerical noise; the unweighted code path is unchanged.
  - **Pooled tempered strong log loss, arm minus J2-s1 (95% paired interval), Strict / Legacy / Cube:**
    - hl14 (decay): -0.0162 / -0.0187 / -0.0020;
    - hl14-norm (recency only): -0.0165 [-0.0169, -0.0160] / -0.0190 [-0.0197, -0.0180] / -0.0021 [-0.0028, -0.0011];
    - hl14-uniform (prior pull only): +0.0004 [+0.0003, +0.0004] / +0.0003 [+0.0002, +0.0004] / +0.0001 [-0.0002, +0.0004].
  - **Reading.**
    - **Recency.** hl14-norm clears the bar, so recency is established. It improves every format, from -0.002 (Cube) to -0.043 (LTR).
    - **Prior strength.** hl14-uniform does not clear the bar. Extra prior pull is slightly harmful in every format (+0.0001 to +0.0019), so uniform reproduces none of the hl14 gain.
    - **Decay vs normalised.** The decay version's small extra prior pull costs about 0.0003.
  - **Selection for the combined round:** J2-s1-hl14-norm, the lowest Strict-plus-Legacy loss of the passing arms.
    - The pooled Legacy exponent is 1.05; Strict 1.10 and Cube 1.00 are unchanged.
    - The 14-day floor is the owner's decision.
- **2026-11-30, combined confirmation round plan (predeclared before any result).** The last development round.
  - **Arms**, all paired on the same v4 development holdout (identical held-out drafts and decision counts are checked before joining):
    - J2-s1 and J2-s1-hl14-norm, from round 5b (run 46538870409);
    - J2-s1-embedding-low-ridge (synergy only, extended ridge grid), from the learned-synergy agent's lower-ridge run 46522111206, joined when it completes;
    - J2-s1-embedding-hl14-norm (synergy plus recency): new, `scripts/pool_aware_v7_joint_combined_round.py`, workflow `pool-aware-v7-joint-combined-round.yml`.
  - **Method for the new arm.**
    - **Fit function.** It is fitted by `fit_embedding`, the function the single read calls. The vendored embedding module is unchanged (sha256 1bad8a43...).
    - **Weights.** A subclass applies `Design.age_weighted` to the rows the module selects, for both the inner fit and the full-training refit. Age is measured from the training end and normalised to mean 1 on each fit set, with guards against weight leakage outside the fit rows.
    - **Selection.** Rank and ridge are re-selected on the extended grid (ranks 4, 8, 16; ridges 0.1, 0.3, 1, 10, 30, 100). The inner tuning loss stays unweighted, as in the synergy development procedure. The unweighted default-grid path is untouched, so the parity record stands.
  - **Rule.**
    1. **Eligibility.** An arm is eligible if it beats J2-s1 by more than 0.002 pooled tempered Strict and Legacy strong log loss separately, with Cube no worse than J2-s1.
    2. **Choice.** The recipe is the eligible arm with the lowest Strict-plus-Legacy loss. Exception: a single-component arm (hl14-norm or synergy only) that is within 0.002 of the combined arm in both Strict and Legacy is preferred, because it is simpler.
    3. **Temperatures.** The chosen arm's pooled development temperature exponents from this round become the frozen J exponents.
    4. **Ridge.** If ridge 0.1 is the most-selected ridge, the grid is not extended without an owner decision.
  - **Then:** freeze, after the downstream steps: Map B refit, cold-start rerun, metrics review, serving part 1, and the retrofit comparison. The single read waits for the owner.
- **2026-11-30, fold isolation of stored puzzles (owner: "we need to fix it").** The final path scored the production shadow in-sample. A stored puzzle's source draft can be one of J's training drafts, so J had already seen the trophy pick it scores. v6 avoids this with five-fold source isolation; J now does the same. Validation and Traditional scoring, the acceptance conditions and every development result are unaffected: those rows were never training rows.
  - **Measured on development tables** (J2-s1, fold 0 held out, `scripts/pool_aware_v7_joint_source_leakage.py`):
    - **KTK:** net in-sample log-loss advantage 0.023; mean findability change 1.6 points; 1.2% of decisions cross the 12% floor.
    - **BLB:** 0.004; 0.6 points; 0.5%.
    - **Net figure:** the cost of fitting on 20% less data is subtracted.
  - **Tables (schema v5).**
    - **Fold.** The production query also reads each puzzle's `source_draft_hash`, kept private. A puzzle whose hash matches a J training draft gets that draft's fold.
    - **Isolated inputs.** Its v6-derived components and auxiliary counts come from the models excluding that fold, as for training rows. Other puzzles use the full models.
  - **Final fit.** For each fold that holds shadow puzzles, J is refit without that fold's training drafts and scores those puzzles.
    - **Without the embedding:** warm-started from the full fit.
    - **With the embedding:** the full fit's selected rank and ridge are kept (no new inner grid), and both stages are refit, warm-started from the full fit. The selection itself saw every draft, a second-order effect accepted for runtime.
    - **Saved:** the fold parameters, and counts per fold, in `final.json` and the shadow report.
  - **Checks.**
    - **Fold path.** The final path's fold scoring matches a direct refit within 1e-6 on KTK, and the leakage script asserts this.
    - **Source overlap.** A read-only count workflow (`pool-aware-v7-joint-source-overlap.yml`) measures how many stored puzzles have a training source, so the isolation is known to engage.
- **2026-11-30, synergy and fold isolation.** On KTK, J2-s1 plus synergy and recency roughly doubles the in-sample advantage that fold isolation removes:
  - log loss: 0.052, against 0.024 for J2-s1;
  - mean findability change: 2.8 points (95th percentile 8.6);
  - floor crossings: 2.3%.
  - **Runtime.** The fold fit takes 51 s, against 17 min for the full fit with its tuning grid, so isolation adds little time to the read.
- **2026-11-30, difficulty backtest (owner: validate the approach against Pack One players; `scripts/pool_aware_v7_difficulty_backtest.py`).**
  - **Benchmark.** The share of independent first-encounter players who chose the trophy on historical Dailies: Easy above 75%, Medium 30 to 75%, Hard below 30%. Sensitivity runs at 50, 100 and 150 answers.
  - **Baseline, now.** A read-only workflow (`pool-aware-v7-difficulty-backtest-baseline.yml`) reports:
    - coverage;
    - the existing support-ratio bands against the benchmark;
    - the always-majority baseline;
    - the noise ceiling: the expected accuracy of a perfect predictor, given each puzzle's answer count (empirical-Bayes beta-binomial).
  - **v7 comparison, inside the read.** It runs after the production shadow, on J's fold-isolated findability and expected score.
    - **Privacy.** Each format's read job joins the private scores to the answers and uploads binned counts only. The aggregate job pools them.
    - **Report-only.** The step continues on error, so it cannot fail the read.
  - **Analyses, predeclared:**
    - calibration of the match rate by findability bucket;
    - the benchmark cuts applied to findability directly;
    - findability thresholds chosen out of sample, leaving one format out and training before 2026-11-18 to test after it;
    - v7 against the existing bands on the same puzzles, with a cluster bootstrap over formats;
    - the out-of-sample value expected score adds;
    - the match-rate distribution below the 12% floor;
    - breakdowns by pick, by trophy/J agreement, and Cube against regular formats.
  - **Matching across corpus versions.** The owner confirms that the v9 and v10 puzzles are the same decisions. Answers are matched to J's scores by puzzle ID, or else by decision identity (source draft hash and pick), so a Daily served under an earlier corpus version is still scored. Coverage is reported by corpus version.
- **2026-11-30, difficulty backtest baseline (run 46572794878, read-only aggregates).**
  - **Coverage at 50+ first-encounter answers:** 984 Daily puzzles and 128,928 answers, from 2026-10-21 to 2026-11-30.
    - **Formats:** 18.
    - **Environments:** 328 each for Latest Set, Main and Powered Cube.
    - **Corpus versions:** v10 608, v9 276, Traditional supplements 100.
  - **Benchmark bands:** Easy 204, Medium 528, Hard 252.
  - **Existing support-ratio bands:**
    - accuracy 44.8% and balanced accuracy 38.8%, against 53.7% for always-Medium;
    - Easy recall 24.0%, Medium 57.8%, Hard 34.5%;
    - 49 Easy/Hard reversals.
    - This reproduces the earlier review (45.3% on 920 puzzles).
  - **Noise ceiling:** 93.0% accuracy (balanced 92.5%; interval 91.6 to 94.4%). Answer noise at 50 answers caps a perfect predictor near 93%, so almost all of the gap is predictor error, not measurement noise.
  - **Sensitivity:**
    - **100+ answers (578 puzzles):** existing 45.2% accuracy; ceiling 93.7%.
    - **150+ answers (215 puzzles):** 47.4%; ceiling 93.7%.
- **2026-11-30, puzzle source overlap (run 46567146091, read-only counts, all 31 formats).** Of 936,486 stored Premier puzzles in the serving membership, 798,447 (85.3%) have a source draft among J's training drafts.
  - **Per format:** from 61% (TDM) to 97% (SNC).
  - **Traditional puzzles:** none of the 158,382 has one, as expected, since J trains on Premier drafts.
  - **No stored puzzles:** HBG, PIO and SIR, the selectable-only formats.
  - **Reading.** Fold isolation engages for most of the shadow and of serving, and the source-hash match works on real data.
- **2026-12-01, combined round runtime (run 46558848576).** 30 of 31 formats completed. MOM finished its full 18-trial inner grid (all converged; argmin rank 16, ridge 1, inner loss 1.0088885) but hit the 6-hour job limit during the full-training refit and was cancelled.
  - **Fixed-selection path.** `_fit_training_fixed` runs the vendored procedure for one inner trial at an already selected rank and ridge, from the same seeded start, then the same full refit. Trials are independent, so this reproduces the grid run's result for that cell.
    - **Verified on KTK:** the raw holdout log loss is identical to the grid run (0.8940632573111919), in 2.4 min instead of about 17.
  - **MOM** is refitted at rank 16, ridge 1 and pooled with the other 30 formats.
  - **The read.** The full grid inside the single read would hit the same limit. So the frozen configuration will carry each format's development inner selection (`embedding_selection`), and `final()` refits at it; it refuses to run without one. Rank and ridge thereby become frozen hyperparameters, like the temperatures.
- **2026-12-01, combined confirmation round result: the recipe is J2-s1 + learned synergy + 14-day normalised recency (`J2-s1-embedding-hl14-norm`).**
  - **Pairing.** All four arms are paired on the same holdout drafts in all 31 formats. The join checks identical drafts and decision counts for the synergy-only arm from the agent's run 46522111206.
  - **Pooled tempered strong log loss against J2-s1 (95% paired interval), Strict / Legacy / Cube:**
    - **synergy + recency:** -0.0306 [-0.0317, -0.0296] / -0.0336 [-0.0358, -0.0317] / -0.0197 [-0.0277, -0.0113];
    - **recency only (hl14-norm):** -0.0165 / -0.0190 / -0.0021;
    - **synergy only (extended ridge grid):** -0.0153 / -0.0153 / -0.0174.
  - **Against each component**, synergy + recency improves by:
    - vs recency only: -0.0142 [-0.0153, -0.0132] / -0.0147 [-0.0165, -0.0130] / -0.0176 [-0.0261, -0.0088];
    - vs synergy only: -0.0153 [-0.0158, -0.0149] / -0.0183 [-0.0192, -0.0174] / -0.0023 [-0.0035, -0.0011].
    - The two gains are close to additive.
  - **Rule applied.**
    - **Eligibility.** All three arms clear the bar.
    - **Choice.** The combined arm has the lowest Strict-plus-Legacy loss, and neither single component is within 0.002 of it.
    - **Ridge.** Most-selected is ridge 1 (24 formats; 0.1 in 5, 0.3 in 2), so the grid is not extended. Ranks: 8 in 21 formats, 16 in 9, 4 in 1.
  - **Extended ridge grid (agent).** Synergy only with ridges 0.1 and 0.3 added equals the ridge-1 floor: +0.000001 / +0.00007 / +0.0003, all intervals spanning zero.
  - **Temperature exponents** (pooled development, J): 1.05 / 1.05 / 1.00.
  - **Configuration** (status unchanged; not frozen):
    - recipe, temperatures and the per-format `embedding_selection`;
    - `report_only_comparison`: plain J2-s1 at 1.10 / 1.10 / 1.00, fitted and scored on the same validation rows by `final()`, entering no acceptance condition;
    - Map B is marked stale.
  - **Before freezing:**
    - Map B tau refit and cold-start rerun (grading agent);
    - metrics review (metrics agent);
    - serving part 1 rerun;
    - the retrofit comparison;
    - a read runtime check (`pool-aware-v7-joint-runtime-check.yml`), because the read now fits the recipe, five fold-isolated refits and J2-s1 per format.
- **2026-12-01, fold refits share the training design.**
  - **Why.** The runtime check lost the MOM runner in the first fold refit, most likely to memory: building a subset copy of about 80% of MOM's tables on top of the full fit's copy.
  - **Change.** Fold refits now reuse the full fit's training design and give the fold's rows zero weight (`select_fit_rows`), which is the same objective as fitting the subset. The selected rank and ridge are kept, and the start is the full fit.
  - **Verified on KTK.** The fold-0 in-sample advantage is 0.05177383, against 0.05177381 with the separate copy.
  - **Embedding scoring in `final()`.** The shadow rows of each fold are scored on the held-out design with that fold's parameters.
- **2026-12-01, reproduction across runners.**
  - **Observation.** Refitting the selected recipe at the frozen selection reproduced the combined round bit for bit in 15 formats, and on KTK on a local machine. In 16 formats, on other hosted runners, it moved single drafts by up to 0.0025.
  - **Cause.** The nonconvex fit's stopping point is sensitive to floating-point differences between runner machines.
  - **New check.** The parity check's standard: identical drafts and counts, pooled raw loss within 1e-6. The largest per-draft gap is reported.
  - **Implication for the read.** Its results can differ at that level depending on the runner's machine. That is far below every acceptance margin.
- **2026-12-01, selected-recipe exports and the retrofit comparison (development only).**
  - **Exports.** Holdout probabilities for `J2-s1-embedding-hl14-norm` exist for all 31 formats:
    - run 46625454908: 15 formats, bit-identical to the combined round;
    - run 46638342272: 16 formats, pooled raw loss within 6.3e-7 of the combined round; largest single-draft move 0.0039 (WOE).
  - **Retrofit comparison (preview of condition 2).** The retrofit development losses (run 46424908905) are joined to the selected recipe by draft in all 31 formats, with identical drafts and counts. The best retrofit arm (on-strong) trails the recipe by:
    - Strict: +0.186 [+0.183, +0.189];
    - Legacy: +0.193 [+0.187, +0.197];
    - Cube: +0.314 [+0.286, +0.340].
  - **Status.** Development evidence only; condition 2 is decided at the read.
- **2026-12-01, the J production shadow leaves the single read (owner agreed; metrics review findings 2 and 3).** The stored puzzles never touch the validation window, so they no longer belong in the one-shot job.
  - **The read** keeps:
    - preparation;
    - final tables (training, validation and Traditional; `final()` now refuses shadow rows);
    - the recipe fit;
    - the report-only J2-s1, fitted after the recipe's designs are released, so one design is held at a time;
    - the retrofit measurement and the acceptance capture.
  - **The new job** (`pool-aware-v7-joint-isolated-shadow.yml`, re-runnable) builds shadow-phase tables: the read's training rows (baseline plus all residual, game evidence ending before the validation window) plus the stored puzzles, with no validation record read.
    - **Model C** is the same, because validation drafts start after the training end.
    - **Fits.** `shadow_final` fits the recipe at the frozen selection plus one refit per training fold holding a puzzle's source draft, and scores each puzzle without its source draft.
    - **Reports.** The aggregate shadow report and the difficulty backtest's binned counts follow in the same job. The backtest step has a 30-minute timeout and continues on error.
  - **Tested on a mock shadow table** built from KTK's holdout: all five fold refits converged, each puzzle was routed to its fold, and puzzles with no training source used the full fit.
  - **Equivalence.** The shadow's full fit equals the read's recipe fit up to cards seen only in held-out rows and runner-level numeric noise; it is report-only.
- **2026-12-01, fold isolation is direct, not complete (metrics review finding 1).**
  - **What remains.** Each training row's v6-derived inputs exclude only its own fold, so in a fold-k refit the other folds' inputs still carry fold k's drafts, and the outcome-strength prior uses all training drafts.
  - **Same as v6.** This matches v6's documented "indirect held-fold influence" (`docs/SCORING-AND-DIFFICULTY.md`). Removing it would need nested per-fold input builds.
  - **Scope.** Accepted at v6 parity. It affects how the shadow and backtest are read, not acceptance.
- **2026-12-01, Map B refit for the selected recipe (grading agent, issue #1863 comment 7312225481).**
  - **New values:** tau regular 1.63665 (was 1.71652 for J2-s1) and tau Cube 1.74924 (was 1.73692).
  - **Basis:** fitted on the selected recipe's tempered development probabilities (1.05 / 1.05 / 1.00) from the 31 exports, with the same target: production v6's below-25 share.
  - **Config:** `map_b` updated, with the J2-s1 values kept under `previous_j2_s1`. Not frozen.
  - **Serving part 1** has been rerun with these values by the same agent.
  - **Cold start** is still running.
- **2026-12-01, development dry run of the acceptance scorer for the selected recipe (metrics agent, run 46673772391).**
  - **Module.** The pinned metrics module needs no change, and Map B reproduces v6's below-25 counts exactly (regular 15,306; Cube 287).
  - **Against the J2-s1 proxy:**
    - conditions 1, 2, 5 and 6 pass in every applicable scope;
    - 7a and 7b are blocked: there is no Traditional data in development;
    - conditions 3 (profile AUC) and 4 (within-skill r) fail.
  - **Why 3 and 4 fail.** Their point estimates are near zero, but the 95% intervals (AUC about +-0.007, r about +-0.002 to 0.004) are wider than the non-inferiority margins (-0.002, -0.001). The earlier J2-s1-vs-J2 dry run failed both the same way, so this reflects comparator similarity and interval width, not direction.
    - **Exception:** Legacy AUC's point estimate (-0.005) is itself below the margin.
  - **Validation precision.** The validation window is about 2.5 times larger. Projected half-widths are about 0.0046 (AUC) and 0.0015 to 0.0023 (r), so passing needs point estimates of roughly +0.0026 AUC and +0.0005 to +0.0013 r against the actual retrofit.
  - **Before freezing,** a preview against the actual retrofit comparator. `pool-aware-v7-retrofit-exports.yml` re-runs the retrofit development fit, must reproduce run 46424908905's joined loss banks exactly, and exports every arm's raw per-decision probabilities (both cohorts, J export layout) for the metrics agent's paired AUC and within-skill r.
- **2026-12-01, read runtime (development-table check, run 46638342277) and the report-only stage.**
  - **Measured on development tables** (about 70% of the read's training residual). The fit column is the recipe fit plus five fold refits; folds are measured only for the shadow job:

    | Format | Fit + 5 fold refits | Report-only J2-s1 |
    |---|---:|---:|
    | MOM | 179 min | 26 min |
    | SNC | 144 min | 21 min |
    | LTR | 138 min | 24 min |
    | WOE | 85 min | 12 min |
    | BLB | 52 min | 8 min |
    | Cube | 13 min | 2 min |

  - **Fold leakage** for the selected recipe (mean in-sample log-loss advantage):
    - 0.004 to 0.011 in the large regular formats;
    - 0.040 in Cube.
  - **MOM's read job, estimated (inference from these and earlier step times):**
    - about 20 min preparation;
    - about 150 to 170 min of tables (137 min in development);
    - about 65 min for the recipe fit;
    - about 55 min for the retrofit measurement;
    - total about 300 min, plus about 34 min for J2-s1, against the 355-minute limit.
  - **Change.**
    - **Stage.** The report-only J2-s1 is no longer part of `final()`. It is its own stage (`report_only_fit`), run after every acceptance output has been written and uploaded.
    - **Bound.** It runs only in the job time left (it stops at 340 minutes after the job starts) and records "skipped" otherwise.
    - **Effect.** It can never cost the read. A skip is reported, never silent.
  - **Remaining risk (inference).** MOM's acceptance-critical path is still about 85% of the limit, so it is reported to the owner before freezing.
- **2026-12-01, cold start with the selected recipe (grading agent, issue #1863 comment 7320997988; development only).**
  - **Results.** All 24 cells (six formats at 5%, 10%, 25% and 100% of training drafts) pass, and all 432 inner embedding trials converged.
  - **Pooled holdout log loss** (v6 cross-fit / J2-s1 / selected recipe):
    - 5%: 1.549 / 1.298 / 1.263;
    - 10%: 1.420 / 1.216 / 1.184;
    - 25%: 1.247 / 1.082 / 1.050;
    - 100%: 1.068 / 0.911 / 0.883.
  - **Top-1 gain over v6:** +8.9, +7.7, +6.7 and +6.3 points. Every comparison with v6 is significant on both measures.
  - **Runtime** of the full inner grid plus refit, excluding tables (median / maximum):
    - 5%: 1.8 / 3.9 min;
    - 25%: 7.7 / 34 min;
    - 100%: 44 min / 3 h 4 min.
  - **Recommendation unchanged:** go directly to v7 for new sets. The provisional readiness threshold is about 400 eligible drafts and 80 strong-player drafts, usable game data and a successful full-grid fit. That is the smallest tested size, not a proven minimum.
  - **Downstream.** Readiness and the new-set temperature remain serving part 2 items.
- **2026-12-01, owner decision: accept MOM's read margin.**
  - **Estimate.** About 290 to 310 min acceptance-critical against the 355-minute job limit. The report-only J2-s1 runs last and is time-bounded.
  - **No restructuring** of MOM's read.
  - **Check.** MOM's shadow-phase table build in the isolated-shadow run (almost the same work as the read's table build) is used to confirm the largest estimate. The margin is revisited before the read only if that build is far over about 200 minutes.
- **2026-12-01, pre-freeze checks of the read path.**
  - **Traditional coverage (metrics agent; aggregates of run 46107297635, nothing new opened).** Condition 7 should not be blocked:
    - **Strict:** 18 of 21 formats; 152,956 strong decisions from 19,193 strong source drafts.
    - **Legacy:** 5 of 6 formats; 54,329 strong decisions from 6,810 drafts.
    - **Known gaps:** ECL, TLA and TMT have no pinned Traditional archive; SNC has no experienced Traditional sources in the window. Gaps are reported, never counted as passes.
  - **Rehearsal of the read's v7 steps on mock final tables** (KTK development tables with holdout rows relabelled as validation; a copy of the config marked frozen, never committed; no validation data).
    - `final()` with the recipe at KTK's frozen selection (2.6 min) and the report-only stage (1.1 min) both ran.
    - The scorer's final-mode checks passed on the output: identity and convergence, frozen temperatures, recipe fields, export phases, paired banks, `final.json` against the banks (raw and tempered loss and top-1, within 1e-10), exported probabilities against the declared loss, the recorded frozen rank and ridge, and the report-only flags.
    - v7's mock-validation raw loss, 0.89406, equals KTK's combined-round result.
  - **Not exercised** (each needs the validation window or production): the read's preparation and final-phase table build, and the retrofit measurement with the capture hook. Those code paths are unchanged since certification apart from removing the shadow, and their self-tests pass.
- **2026-12-01, retrofit development probability exports complete.**
  - **Coverage.** All 31 formats; all seven arms plus refit; both cohorts.
    - **Run 46705214498:** 29 formats, with pooled raw loss per arm within 1e-6 of run 46424908905.
    - **Run 46727998979:** DFT and OTJ, rerun at a 1e-5 tolerance. In the first run their off-outcome arm had moved 1.2e-6 and 1.1e-6; on the rerun they reproduced exactly.
  - **Handed to the metrics agent** for the condition 3 and 4 preview against the actual retrofit comparator.
- **2026-12-01, owner decision: condition 3 (eight-pick profile AUC) is report-only.** Decided before the read, on power grounds only.
  - **Preview against the actual retrofit** (metrics agent, run 46748946485; on-strong; development), J minus retrofit:
    - condition 3 (AUC): -0.00613 [-0.02369, +0.00827] Strict; -0.00543 [-0.02809, +0.00306] Legacy;
    - condition 4 (within-skill win r): +0.00391 [-0.00084, +0.00900] Strict and +0.00913 [+0.00132, +0.01671] Legacy, both PASS.
    - **No retrofit arm** clears condition 3 in either scope.
  - **Why condition 3 cannot work as a gate.** The metrics agent's variance decomposition: about 80% of the AUC interval variance is Monte Carlo (profile simulation) and about 20% is data sampling.
    - **Best case.** Even with unlimited simulation, the projected validation half-width is about 0.0042 (Strict) and 0.0045 (Legacy). The lower-bound >= -0.002 test would then pass only about 14 to 15% of the time if J and the retrofit were truly equal. At the current budget it is about 4.5%.
    - **Power target.** A half-width of 0.003 would need about twice the available validation data. 80% power at zero difference needs about 0.0014, roughly 9 to 10 times the available data.
  - **Decision.**
    - **Not a gate.** Condition 3 is computed and reported with its interval, but does not enter the acceptance decision (`REPORT_ONLY_CONDITIONS` in the scorer).
    - **Budget.** The pooled AUC simulation rises from 2,000 to 32,000 profiles per bootstrap draw, with at least that many profiles generated (`runs`; the first commit generated only 10,000, which the metrics review caught). The reported interval is then as sharp as the data allow. It runs in the acceptance job, after the read.
    - **Still gating:** conditions 1, 2, 4, 5, 6 and 7. The underlying goal (grades reward better drafters) is covered directly by condition 4.
    - **Disclosure.** The negative development point estimates are recorded here and did not motivate the change. The decision rests only on the gate being unable to pass for an equal model.
- **2026-12-01, the shadow scores only the model's pick window.**
  - **Cause.** The isolated shadow failed for Cube: some stored Cube puzzles come from picks beyond J's pick window (training rows cover picks 1 to 11 for Cube and 1 to 10 elsewhere), so their prior-pick pools exceed the model's pool-size bands.
  - **Rule (all formats).** Stored puzzles beyond the pick window are counted as `outside_model_pick_window` and reported, never scored by extrapolation. Row reconciliation includes them, but they are not a parity failure.
  - **Unaffected:** the read's validation rows, which come from the same pick windows as training.
  - **Rerun.** Cube is rerun. The 20 regular formats already completed may include a few pick-11 puzzles scored by extrapolation; their shadow is re-run with this rule before any serving decision.
- **2026-12-02, scoring-cohort bug fixed (independent review, finding C3).**
  - **The bug.** The protocol says J-H "Scoring uses the strong utilities", but `Design.score_weights` returned `utilities(w)`, where the strong-specific card and colour deviations are masked to strong-cohort rows. The synergy layer's `score()` had the same gap. So ordinary-drafter rows were scored as ordinary drafters, against a different standard from strong drafters' rows.
  - **Fix.** `strong_scoring_correction` adds those deviations to every ordinary row when scoring; it is exactly zero for strong rows and for J-S. It is applied in `score_weights` and in every synergy-layer scoring path (`fit_embedding`, fold scoring, `shadow_final`).
  - **Test.** Rows relabelled all-strong must give identical scoring utilities; the test fails on the old code.
  - **Not affected** (strong rows only, or stored puzzles built as strong-cohort rows):
    - every development decision: log loss, top-1, the selection rules and the recipe;
    - temperatures and Map B;
    - conditions 1, 2, 5 and 6;
    - the production shadow and the difficulty backtest.
  - **Affected:** any metric that grades ordinary drafters' picks. That means conditions 3 and 4, and the Traditional conditions only to the extent they use ordinary rows.
    - **Suspect previews.** The development previews of conditions 3 and 4 (including the -0.006 AUC) used the old scoring and are superseded.
    - **Regenerated.** The recipe's development exports are regenerated for all 31 formats; the reproduction check on strong rows still applies. The condition 3 and 4 preview against the actual retrofit is then rerun.
- **2026-12-02, independent review: other actions (owner: take as recommended).**
  - **C1, what "untouched" means.**
    - **History.** The validation window is untouched by J and by every development decision in this protocol. It is not untouched by the research program: the reviewed retrofit (the comparator) was measured on it earlier (run 46107297635 and its predecessors), and the read checks new retrofit measurements against those reports.
    - **Claim.** The read is the first evaluation of J on that window, not the first use of the window.
    - **Separation.** J's training and every J selection used only baseline and residual data.
  - **H1, how condition 3 is described.** Making condition 3 report-only is a disclosed amendment to the acceptance criteria, made after development results related to it were known (the AUC previews were negative). It was not an unchanged preregistered protocol.
    - **Stated justification:** power alone. Its disclosure, including the negative previews, stands.
    - **Superseded previews.** Those previews were computed with the scoring-cohort bug (C3), and their corrected values are recomputed.
    - **Wording correction.** The round 4 entry describing the selection rule as unchanged was inaccurate: round 4 added the Cube no-worse constraint.
  - **H2, verdict first.** The acceptance scorer writes the gating decision (JSON and markdown) before any report-only simulation: the 32,000-profile condition 3 AUC and the per-format diagnostics. It then fills those in, refusing to finish if they would change the decision.
  - **H5, expected outcome coverage.**
    - **Predeclared gaps:** FRA, HOB, KTK and TMT (Strict) and the selectable-only HBG and PIO lack matched outcome evidence in development, so they may lack it at the read.
    - **Rule.** Condition 4 is BLOCKED if any other format lacks complete outcome studies, rather than pooling the rest silently. The formats without outcomes are reported.
  - **M1, frozen selection.** The scorer's `config()` (also run in the read's preflight, before anything is opened) requires a valid frozen rank and ridge for all 31 formats, and the final-mode checks require J's recorded rank, ridge and one-cell grid to equal the frozen selection.
  - **C2 (partly), early upload.** J's final outputs (`final.json`, per-draft losses, parameters and the tables report, all aggregates) are uploaded right after the J fit, before the retrofit measurement.
  - **M2, retention.** The combined-transfer artifacts the acceptance job consumes are retained for 90 days instead of 3.
  - **H4.** An end-to-end rehearsal of the read job with development data standing in for validation follows.
  - **Not taken:** H3 (MOM runtime, already decided; the shadow table build measured 91 min), H6 (a ledger beyond the existing relaunch guard), M3, and the cosmetic items.
- **2026-12-02, end-to-end read rehearsal (independent review H4; `pool-aware-v7-joint-rehearsal.yml`, `scripts/pool_aware_v7_joint_rehearsal.py`).**
  - **What runs.**
    - The final workflow's combined retrofit fit for all 31 formats.
    - The read job's own stages for KTK and MOM: prepare, tables, the J final fit with the early upload, the retrofit measurement with the acceptance capture, and the time-bounded report-only J2-s1.
    - Peak memory per stage is recorded (`/usr/bin/time -v`).
  - **Substitutions,** listed in the script and logged by every stage:
    1. **Stand-in data.** The development holdout stands in for the validation window, with the residual window shortened to the split cutoff, so the Traditional "validation" cohort is the residual tail.
    2. **Archive scan.** The final tables' scan drops those holdout drafts.
    3. **Configuration.** A frozen copy is made on the runner and never committed.
    4. **Retrofit parity checks** that cannot match substitute data. The Traditional coverage comes from this run, simulated-AUC parity is not applied, and refit prediction parity is disabled.
  - **Never touched:** the validation window and production.
  - **Reading.** Rehearsal numbers are not evidence about v7; the retrofit fits see the holdout. Only completion, identity checks, runtime and memory count.
- **2026-12-02, metrics review of 35f8c87c.** H5 and M1 are confirmed correct. Two follow-ups:
  - **Upload regardless.** The verdict is written before the diagnostics, and the final workflow now uploads it even if the scorer step fails later (`if: always()`). The scorer step has a 100-minute timeout inside the job's 120, so a diagnostic timeout cannot stop the upload.
  - **Schema.** The verdict JSON again carries `release_allowed: false` and `archive_reads_by_decision_scorer: 0` at top level.
  - **Superseded.** The earlier condition 3 and 4 previews are superseded by the scoring-cohort fix. The corrected preview is metrics run 46798746057.
- **2026-12-02, independent model review (owner-requested; open to alternative approaches).**
  - **Conclusion.** Keep the selected recipe and take it to the read after the rehearsal and the owner freeze. No alternative justifies another development round on the heavily used development holdout. No action before the read.
  - **Queued for after the read** (estimates are the reviewer's engineering guesses, not measurements):
    1. **Data-volume calibration for thin new sets.** The pooled exponent moves from 0.85 at 5% of data to 1.10 at 100%. A learned shrinkage curve, with mature temperatures fixed, is estimated at -0.005 to -0.020 per pick at 5%. Part of serving part 2 (new-set temperature).
    2. **Stricter stored-puzzle isolation** beyond v6 parity (fold-excluded input tables and outcome priors, initialization independent of the source). A serving decision, before claiming no source influence at all.
    3. **Tie-aware colour commitment.** Tied pool colours are currently ordered by stable WUBRG order.
    4. **Later development rounds on new data:**
       - a printed-card prior across sets (the day-zero route);
       - marginal deck-state features (mana-band counts, prior copies);
       - a directional synergy residual;
       - in-pack role substitution.
  - **Reporting.** Intervals from repeated selection on the same development tail are conditional on the selected recipe. Strict and Legacy are reported separately.
- **2026-12-02, corrected condition 3 and 4 preview against the actual retrofit** (metrics run 46798746057; development only; on-strong; scorer 35f8c87c; corrected J exports 46787067198).
  - **J minus retrofit (95% interval):**

    | Condition | Strict | Legacy |
    |---|---|---|
    | 3, AUC (report-only) | +0.00921 [-0.00084, +0.01296] | +0.00870 [+0.00025, +0.01542] |
    | 4, within-skill win r | +0.00278 [-0.00172, +0.00737]: FAIL in development (lower bound misses -0.001 by 0.00072) | +0.00639 [-0.00060, +0.01384]: PASS |

  - **Effect of the fix.** The scoring-cohort correction (C3) reversed the earlier negative AUC estimates. It changed about 39% of ordinary-drafter grades and 0.027% of strong-drafter grades.
  - **Checks.** No unexpected outcome-coverage gaps; the strong-row reproduction gap is 8.3e-7.
  - **Risk to the read.** Strict condition 4 is the main remaining acceptance risk. With about 2.5 times the data at validation, the half-width is about 0.003; if the true difference equals the development estimate, Strict passes with roughly 70 to 75% probability (approximate).
  - **The gate stays unchanged** (owner, metrics agent and coordinator agree). It is passable and measures the outcome link directly; weakening it after a near miss would be result-driven.
- **2026-12-02, end-to-end read rehearsal result (run 46803150534; first attempt 46788317022).**
  - **Combined fits.** All 31 combined retrofit fits succeeded, so the final workflow's combined-fit job is rehearsed.
  - **KTK and MOM:** every read stage completed on development data, and every artifact uploaded:
    - prepare, tables, the J final fit with the early upload;
    - the retrofit measurement with the acceptance capture (Traditional measured, outcome coverage as predeclared);
    - the report-only J2-s1, which converged.
  - **Wrapper bug.** The first attempt's only failure was in the rehearsal wrapper, not the read code: argparse took `--reviewed` as an abbreviation of `--reviewed-real`. It is fixed with `allow_abbrev=False`.
  - **MOM, measured on a hosted runner:**

    | Step | Time | Peak memory |
    |---|---:|---:|
    | Prepare | 25 min | 2.7 GB |
    | Tables | 91 min | 10.7 GB |
    | J final fit | 73 min | **15.1 GB** |
    | Measurement and capture | 5 min | 2.3 GB |
    | Report-only J2-s1 | 40 min (within budget) | |

  - **Runtime.** The acceptance-critical path took 196 of 355 minutes. The read fits on about 30% more training rows, so the estimate is about 220 minutes: the runtime margin is comfortable.
  - **Memory is the risk.** The J final fit peaked at 15.1 GB on a runner with about 16 GB, and the read's larger training set could exceed it.
  - **Mitigation.** `fit_embedding(reload=...)`, used by `final()` and `shadow_final()`, releases the full tables' arrays once the training view is cut, and reloads them from disk for the held-out scoring, so only one copy is held during the fit. It is measured on BLB mock final tables against the previous code, with identical results required, and then re-rehearsed on MOM before the freeze.
- **2026-12-02, MOM memory re-rehearsal result (run 46881238139, code 8918a2b0 with `fit_embedding(reload=...)`).**
  - **Identical outputs.** The J final fit's outputs match the earlier rehearsal (run 46803150534) exactly:
    - the same tables digest;
    - J validation-stand-in log loss 0.9504752062115606 in both runs, and v6 1.2645287465604826 in both;
    - the same rank 16 and ridge 1, 1159 iterations and objective;
    - every per-draft loss, and the fitted weights, identical (maximum difference 0.0).
  - **MOM, measured on a hosted runner:**

    | Step | Time | Peak memory | Before |
    |---|---:|---:|---:|
    | Prepare | 32 min | 2.7 GB | 2.7 GB |
    | Tables | 111 min | 10.8 GB | 10.7 GB |
    | J final fit | 51 min | **11.7 GB** | 15.1 GB |
    | Measurement and capture | 6 min | 2.3 GB | 2.3 GB |
    | Report-only J2-s1 | 26 min | | |

    The acceptance-critical path took 201 of 355 minutes; the whole job took 227 minutes.
  - **Correction to the scaling estimate above.** "About 30% more training rows" applies to the residual portion only.
    - The rehearsal held out 30% of the residual window (97,480 rows) in place of validation. The read's training adds exactly those rows back: 1,228,687 + 97,480 = about 1,326,000 rows, which is 7.9% more than the rehearsal fit.
    - If memory grew in proportion to rows (an upper bound, since part of it does not scale), the read's peaks would be about 12.6 GB for the J fit and 11.7 GB for the tables, against about 16 GB. The critical path would be about 215 minutes.
    - This is an estimate: the real validation window's size is not known until the read.
  - **Conclusion.** The memory risk is resolved, with about 3.4 GB of headroom at the upper bound. No further change is needed before the freeze.
- **2026-12-02, owner freeze ("Approved as is").**
  - **What changed in the config:** status `frozen`, with a freeze record in `research/POOL-AWARE-V7-JOINT-CONFIG.json`.
  - **What was frozen:**
    - recipe `J2-s1-embedding-hl14-norm` at the per-format rank and ridge;
    - J temperatures 1.05 / 1.05 / 1.00;
    - Map B τ: 1.6366536582849087 regular, 1.749235305033113 Cube.
  - **Acceptance:**
    - conditions 1, 2, 4, 5, 6, 7a and 7b decide;
    - condition 3 is report-only;
    - condition 4 is unchanged, per scope, with a lower bound ≥ −0.001.
  - **Alternatives the owner considered before approving:**
    - Making condition 4 report-only was declined: no remaining gate would test the link to winning.
    - Pooling Strict and Legacy was declined: Legacy's game evidence cannot be bounded by game time, so it would carry the cleaner Strict test.
  - **Checks before launch:**
    - The preflight checks pass locally: the config is frozen, the metrics digest matches, the combined config is frozen, and the retrofit temperatures are pinned (run 46424908905).
    - The acceptance, read and model self-tests pass.
    - No earlier run of the final workflow opened validation: both earlier runs were skipped.
  - **The production shadow** is not part of the read; it runs in its own isolated-shadow job afterwards.
- **2026-12-02, read run 46925112704, MOM job:**
  - GitHub shut down the job's machine at 21:43 UTC, during the report-only plain J2-s1 step. That step enters no acceptance condition.
  - The job's four acceptance uploads (joint final, joint acceptance, combined report, combined transfer) had already finished at 21:40 UTC.
  - A failed read job skips the read's aggregate, shadow, decision and acceptance jobs, so the run cannot produce a verdict by itself.
  - The read is not relaunched. With the owner's approval (2026-12-02), `pool-aware-v7-joint-final-finish.yml` runs those four jobs unchanged, at the read's commit, on the read's uploaded artifacts. It opens no archive and reads nothing from the validation window.
  - Its preflight refuses to run unless the read has finished, every combined fit succeeded, every read job either succeeded or stopped after its four acceptance uploads, and the read ran none of its decision jobs.
  - The plain J2-s1 report-only result for MOM is missing; it was report-only.
- **2026-12-02, read run 46925112704, KTK job:**
  - Stopped at 5:28 PM CT in the retrofit measurement, before any acceptance upload, on the linear award parity check.
  - Cause: the check compares `grade()`, which rounds (95·x)/lead, with the served rule, which rounds 95·(x/lead). On an exact half-point tie the two can differ by one point in the last bit.
  - Fix: `linear_parity` accepts a one-point difference only at an exact half-point tie. No grade changes; formats that passed are unaffected.
  - Owner approval (2026-12-02, recorded in `validation_read.rerun_approved`): "yes rerun ktk and any others that hit it".
  - `pool-aware-v7-joint-final-rerun.yml` reruns each such format's read job at most once, on the read run's combined fits. It must reproduce the read's J fit and validation losses (equal within 1e-6) before it measures anything, and prints only whether they match.
  - The finishing workflow then takes those formats' outputs from the rerun.
- **2026-12-02, v7 corpus and release pipeline (built in parallel with the read, owner request; option A: stored values stay J's plain probabilities, the server's rule changes).**
  - **Server rule:** `draft-run.mjs` adds the `trophy-consensus-v4` profile with Map B (grade = 95·ratio^(1/τ); τ regular 1.6366536582849087, Cube 1.749235305033113). It applies only to corpora listed in `DRAFT_RUN_MAP_B_CORPORA`, which is empty until the v7 corpus is named, and v4 is replayable but not current. Elsewhere v4 equals v3 linear (tests/draft-run-map-b.test.mjs).
  - **Corpus scores:** `scripts/pool_aware_v7_corpus_scores.py` scores each stored puzzle with the fold-isolated J shadow. `scripts/v7-corpus-grade-parity.mjs` recomputes every grade with the server function and fails on any mismatch. Per-puzzle records are sealed (`scripts/v7-corpus-scores-seal.mjs`) before they reach private R2 storage; only counts are uploaded.
  - **Practice run 46963933360 (Cube, MKM, DMU; production read-only):** every stored puzzle scored (Cube 13,750; MKM 52,157; DMU 62,020); 0 grade mismatches across 1,190,359 cards; sealed files at `v7-build/corpus-scores/isolated-shadow/46963933360-1/`.
  - **Shipped refit (protocol "Shipped coefficients"):** `pool-aware-v7-joint-shipped-refit.yml` refits on baseline, residual and validation, runs the second shadow and reports score and coefficient movement (`scripts/pool_aware_v7_score_movement.py`). It refuses to run unless `shipped_refit.owner_approved` is recorded by the owner and a full-matrix isolated shadow run is pinned as `SHADOW_RUN_ID` (not yet run).
  - **Accidental launch:** a commit body quoted the shipped-refit tag, launching run 46964664541. Every job failed at its first guard, before checkout or any data access; it was cancelled with no artifacts. The read was unaffected.
  - **Remaining before staging:** full-matrix isolated shadow (28 formats), fill `DRAFT_RUN_MAP_B_CORPORA`, findability storage and serving policy (floor about 12%, provisional), v7 rebuild and release workflows modelled on v6. Staging to the development database and the production switch each need the owner's approval.
- **2026-12-02, plan from the verdict to live (owner request: keep it in the repo).**
  - **Owner decisions in force:**
    - option A (stored values stay J's plain probabilities; scoring changes through `trophy-consensus-v4`);
    - Map B with the frozen τ values;
    - four-card minimum;
    - findability floor about 12% (provisional);
    - half-life at least 14 days;
    - condition 3 report-only;
    - condition 4 unchanged.
  - **The release decision is the owner's alone,** made when the owner chooses, even if condition 4 fails. No agent records a decision or approval on the owner's behalf, including `shipped_refit.owner_approved`.
  - **Sequence:**
    1. Report the verdict in plain language; the owner decides.
    2. Full 28-format isolated shadow (production read-only, per-puzzle scores sealed). Its run id becomes the shipped refit's `SHADOW_RUN_ID`.
    3. After the owner records approval: shipped refit and second shadow, with the movement report given to the owner.
    4. Build the v7 corpus from the shipped-refit scores and list its version in `DRAFT_RUN_MAP_B_CORPORA`.
    5. Serving: store findability and add a serving-policy version (`serving-quality.mjs`, `target_support_ratio` and its SQL, worker selection and readiness). Thresholds stay settings until serving part 2.
    6. v7 rebuild and release workflows modelled on v6: stage, activate, rollback, verify.
    7. Staging into the development database: owner approval required.
    8. Production switch: owner approval required.
  - **May proceed without further approval:**
    - code and tests for steps 4 to 6 (not their data steps);
    - step 2 once the read's finish run is done;
    - a draft PR for this branch once the verdict is in (none open yet, on purpose).

    Before merging, check whether a merge to main deploys anything and tell the owner. The v4 rule changes nothing until the v7 corpus is listed.
  - **Deferred with the owner (do not start):**
    - thin-new-set calibration;
    - stricter isolation;
    - the colour-tie fix;
    - serving part 2;
    - the app and web scoring copy (the owner's draft exists; open points are the suggested line on rarely-expected cards and mixed curly and straight apostrophes).

    Mobile releases go through the EZTrivia request files and the mobilereleases registry, with Android `release_status` kept at draft.
- **2026-12-02, second KTK rerun (owner approved; recorded in `validation_read.rerun_approved.second_attempt`).**
  - **Why the first rerun stopped:** run 47008607941 stopped at its match step, before measuring anything. That step compared the raw fitted parameters with the read's at 1e-6. The fit stops at its convergence tolerance, which on a different CPU lands on slightly different parameters (difference relative to the parameter vector's norm: 6.1e-5 for the weights, 7.7e-4 for the embedding; the largest single entry moved by 1.2e-4 and 9.6e-4 of the largest value); the embedding also has directions that move without changing any prediction. Raw parameters were the wrong test.
  - **Owner approval:** "Approved: run steps 1 to 3, drop step 4, and let KTK use the rerun's own J outputs." The rerun guard allows a second attempt only for a format listed there whose single earlier rerun stopped at that match step without reaching the measurement. There is no third attempt.
  - **Corrected match step** (prints only PASS or FAIL): the draft sets, draft counts and J top-1 hits are identical; every v6 array is identical (v6 losses within 1e-12 relative); J's per-draft losses are within 1e-4 relative; both fits converged; and the training objectives agree within 1e-6 relative. Raw parameters are no longer compared. On the read and the first rerun, every check passes.
  - **KTK's J numbers in the verdict come from the rerun, not the read.** How close they are to the read's: identical draft sets and top-1 hits; largest per-draft J loss difference 6.2e-5 relative; training objective 9e-8 relative; pooled strong validation log loss 3.3e-8 relative.
  - **Why the read's J files are not copied in (step 4 of the proposal, dropped):** the acceptance capture reads J's per-row validation probabilities and checks them against the per-draft losses within 1e-8. The read never saved those probabilities for KTK. Mixing the read's losses with the rerun's probabilities would differ by 2e-7 to 9e-7 and stop the measurement, so the rerun's own J outputs are used together.
  - **The rerun's tables differ in content, for an unconfirmed reason** (likely last-digit differences from a different CPU). It is not a save time: numpy 2.3.5 writes identical bytes for identical arrays. The evidence bounding it: every row count in the tables report matches the read's, v6 losses match within 4e-16 relative (rounding noise), and J's per-draft losses are within 6.2e-5. The tables code for the final phase is unchanged since the read; later commits only added the shipped-refit phase and a report field. Nothing downstream compares the tables digest across runs.
  - **Config digest:** the finishing workflow scores at the read's commit and requires every acceptance input to carry the digest of the read's config. The rerun's commit adds the owner's rerun approvals to the config, so the first rerun would have failed that check after measuring. The rerun now checks out the read's config, confirms its digest and that it differs from this commit's only in `rerun_approved`, and runs every read step on the read's own bytes. Every other script used by the finishing workflow is unchanged since the read.
- **2026-12-02, third KTK rerun (owner approved; recorded in `validation_read.rerun_approved.third_attempt`).**
  - **Why the second rerun stopped:** run 47012818307 passed every check of the corrected match step, then stopped at the start of the retrofit measurement with "missing combined fits: dsk, fdn, lci, sos". No acceptance output was written or uploaded.
  - **Cause:** the read run now holds more than 200 artifacts (210 when the rerun downloaded them; the count passed 200 when TLA finished). The pinned download action listed only the newest 200, so the four oldest artifacts, the DSK, FDN, LCI and SOS combined fits, were silently left out. The first rerun downloaded while the run held fewer than 200.
  - **Fix:** the rerun lists the read run's artifacts page by page, requires exactly 31 combined fits, and downloads each by name. Tested against the read run: all 31 fits, including the four. The finishing workflow downloads three sets of read-run artifacts the same way (acceptance inputs, combined transfers and combined fits) and gets the same fix before it is launched.
  - **Owner approval:** "Yes, fix and launch" (fix the downloads; one more KTK attempt). The guard allows a third KTK attempt only if the first stopped at the old match step and the second in the measurement, both before any acceptance upload. There is no fourth attempt.
- **2026-12-02, single-read verdict (finish run 47023989466; artifact `pool-aware-v7-joint-decision`).**
  - **Decision: J is the model of record for the regular formats and for Powered Cube.** Every gating condition passes in Strict and in Legacy, and conditions 1, 5 and 6 pass on Cube. `release_allowed` stays false: release is the owner's decision.
  - **Provenance:** scored with the read's frozen config (digest a53b30f7); no format missing; 21 Strict, 6 Legacy and 1 Cube formats in the pooled scopes, with HBG, PIO and SIR reported only, as planned. The selected retrofit comparator is `refit` for both regular formats and Cube. KTK's outputs come from rerun 47020147819; MOM's come from the read.
  - **Strict (J minus comparator, 95% interval):**
    - 1. Log loss vs v6 (development temperature): -0.2170 (-0.2193, -0.2151). Pass.
    - 2. Log loss vs the retrofit: -0.2005 (-0.2028, -0.1986). Pass.
    - 3. Eight-pick profile AUC vs the retrofit: -0.0035 (-0.0087, 0.0014). Below -0.002; report-only, does not gate.
    - 4. Within-skill win correlation vs the retrofit: 0.0023 (-0.0006, 0.0046). Pass; the lower bound is 0.0004 above the -0.001 limit.
    - 5. Top-1 vs v6: 0.0749 (0.0736, 0.0762). Pass.
    - 6. Severe tail under Map B vs v6: +0.0011 (0.1 point). Pass (limit 1 point).
    - 7a. Traditional top-1 vs v6: 0.0724 (0.0702, 0.0744). Pass.
    - 7b. Traditional severe tail vs v6: -0.0040. Pass.
  - **Legacy:**
    - 1. -0.2317 (-0.2355, -0.2281). Pass.
    - 2. -0.2092 (-0.2130, -0.2058). Pass.
    - 3. 0.0081 (0.0032, 0.0166). Above -0.002; report-only.
    - 4. 0.0091 (0.0040, 0.0144). Pass.
    - 5. 0.0744 (0.0720, 0.0768). Pass.
    - 6. -0.0055. Pass.
    - 7a. 0.0734 (0.0700, 0.0771). Pass.
    - 7b. -0.0105. Pass.
  - **Powered Cube:** 1. -0.3583 (-0.3770, -0.3388); 5. 0.1255 (0.1144, 0.1367); 6. -0.0083. All pass.
  - **Traditional coverage:** Strict 18 of 21 formats measured (ECL, TLA and TMT are not among the 28 pinned Traditional formats); Legacy 5 of 6 (SNC unavailable); Cube measured.
  - **Report-only flags:** commitment-cell O/E outside [0.85, 1.15] for J in "other multicolour" cells (single and multi pip) in Strict and Legacy, and in "mono X, multi pip" and "other multicolour, multi pip" on Cube.
  - **Plain J2-s1 (report-only) result missing for: MOM.** KTK's comes from its rerun and is complete.
  - **Finish mechanics:** the finishing workflow downloaded the read run's acceptance inputs, combined transfers and combined fits page by page with exact counts (the run holds more than 200 artifacts); its preflight listed exactly MOM (stopped after its acceptance outputs) and KTK (rerun). Production shadow candidates: on-contrast and off-contrast, both read-only and successful.
- **2026-12-02 22:57 CST, owner decision on the single read.**
  - **Owner's words (verbatim, in chat):** "Let's do it! Deploy the new model. So exciting" then "Stop and listen to me. Record my decision!!" and "My review is complete", then "Stop. Record my decision. The model passes. Let's do it!!"
  - **Recorded:** the owner's review of the verdict above is complete, and the owner accepts J (`J2-s1-embedding-hl14-norm`) as passing and approves going ahead with the release.
  - **Follow-up answers (owner, in chat, same evening):**
    - Setting `shipped_refit.owner_approved`, which the owner's standing rule reserved to the owner: "Yes, set it for me". The agent set it in the config with the owner's words.
    - The 28-format isolated shadow: "Launch it now".
    - Whether "Deploy the new model" covers the separately gated staging and production switches: "Both approved". Both stay conditional on every earlier step and check passing; any failure stops the sequence for the owner.
  - **Still ahead before anything is live:** the 28-format isolated shadow (`SHADOW_RUN_ID`), the shipped refit, the v7 corpus build and `DRAFT_RUN_MAP_B_CORPORA`, serving, the rebuild and release workflows, then staging and production.
- **2026-12-03, owner answers on the release path (in chat).**
  - **Traditional carries over:** "We need to carry over traditional obviously". The v7 build must carry the Traditional component puzzles (their J scores already exist: the isolated shadow scores every stored puzzle, Traditional included) and stage, activate and roll them back with the rest.
  - **Scoring copy:** the app and web scoring copy is already done and deployed (owner). It is no longer a deferred item.
  - **Request files:** the v7 rebuild and release request files follow the repository's usual pattern; agents may write them. The earlier note in the pipeline PR saying otherwise was wrong and is being removed.
  - **Parallel work:** the owner asked for everything that can run in parallel to run in parallel. The pipeline session is doing Traditional carry-over, version names and the request-file note on `claude/v7-release-pipeline-code`. A second session is doing rollout-state test fixtures, an end-to-end stage loader test and corpus health under v7 on `claude/v7-rollout-fixtures`. The 28-format isolated shadow (run 47039288854) continues.
- **2026-12-03, owner decision on the stored "interesting" gate for v7 (in chat).**
  - **Owner's words:** "Yes drop the interesting filter".
  - **Meaning, as asked:** for v7, drop the leader cap (leader support at most 0.75) and the runner-up minimum (at least 0.2 of the leader), at load and in serving. Keep the four-card minimum and the findability floor of about 12% (provisional), as in `research/POOL-AWARE-V7-SERVING-RULES.md` ("Candidates carried to part 2"). v6 serving is unchanged.
- **2026-12-03, 28-format isolated shadow (run 47039288854) and shipped refit launch.**
  - **Shadow result:** all 28 format jobs and the aggregate succeeded. 1,020,624 stored puzzles scored, 0 unscored, 0 grade mismatches against the server's v4 rule; every sealed file is under `v7-build/corpus-scores/isolated-shadow/47039288854-1/`. Practice-run counts reproduce (Cube 13,750; MKM 52,157; DMU 62,020). Traditional puzzles are included (for example MKM: 12,048 of 52,157).
  - **Longest jobs:** MOM 313 min (tables 99, fit 212), DMU 276, SNC 215, against the 355-minute limit.
  - **Shipped refit:** `SHADOW_RUN_ID` pinned to 47039288854; matrix reordered so the longest formats start first; job limit raised from 355 to 360 minutes (GitHub's maximum). The refit trains on about 20% more rows for MOM (validation 262,449 on top of 1,326,167), so MOM's estimate is about 385 minutes, over the limit (inference from the shadow's timings, assuming time grows with rows). If MOM stops on time, it is handled separately; the other formats are unaffected.

### 2026-12-03, rollout-state PostgreSQL suites and a local release rehearsal (PR #1952)

- **Declared-state PostgreSQL suites.** With the v7 declaration applied, the 11 PostgreSQL suites CI runs now pass locally, and all 13 still pass in the committed state. Fixes: the v6 cutover contract moves rows from whichever corpus the checkout declares and filters by the current serving rule; the release-ledger suite returns the schema to its state just before 0089 for its first-ledger check, then applies 0089 again as the v7 release does and proves the staged schema returns exactly.
- **Not in CI:** `tests/v7-serving-postgres.mjs` and `tests/v7-release-postgres.mjs` are run by no workflow. Both pass locally in the committed state. They test the move from v6 to v7, so they do not apply as written once the declaration is committed.
- **Local release rehearsal (scratch copy, local PostgreSQL only; nothing hosted was touched).** The test fixture was first given production's shape: first-class v10 snapshots, a ready health check each, and complete source records. Then the real scripts ran in order: export-parents, build (synthetic scores), 0089, policy, capture, stage, verify-staged, activate, verify-active, verify-serving-quality, rollback. All passed for 27 sets: 7,552 puzzles built, 0 grade mismatches; activation, readiness and rollback all completed; serving quality checked 40 daily runs and 320 decisions. The only change to the release script was a fixed identity in place of the GitHub workflow token, which exists only inside a workflow.
- **Re-activation after rollback failed in the rehearsal**, at the readiness smoke ("not offered for single-set practice"). Cause: readiness smoke-tests every set whose pointer changed since the previous job for the same serving key. On a first activation the v7 key has no earlier job, so only one practice set and Cube are smoke-tested; after a rollback every set counts as changed. No fixture set meets the practice coverage rule even under v10 (the fixture is too small), so this failure is a fixture artifact. It does mean that re-activating after a rollback requires every Live set to be practice-eligible under v7, and the first activation does not prove that (inference from the code; not yet seen on real data).
- **Corpus health under v7:** after activation, `check-corpus-health.mjs` skips all 27 v7 snapshots ("health is carried by the v7 release stage") and `corpus-health-freshness.mjs` reports 27 live snapshots, 0 blocked.
- **No rollback planned (owner, in chat):** "we aren't going to roll back". The re-activation risk above is noted and not pursued.

### 2026-12-03, MOM over the job time limit: split follow-up run

- **Refit timing:** in shipped-refit run 47154526208 the tables phase was slower than in the shadow (MOM and OTJ over 133 minutes at 19:00 UTC against 99 and 76). MOM's projected job time is over 390 minutes, so a timeout at GitHub's 360-minute limit is very likely (inference from the shadow's fit time plus the observed tables time).
- **Owner decision (in chat):** "MOM-only follow-up run". A split path was added: three fold jobs each build the tables, run the full fit and refit some training folds (0-1, 2-3, 4), saving only fold parameters; a join job builds the same tables, runs the full fit, scores with the saved fold refits and runs every later step unchanged. The join refuses fold files that disagree on the tables hash, rank or ridge, that miss or repeat a fold, or that did not converge. The model self-test proves the split path exports the same scores and parameters as the single-job path.
- **Rebuild:** the request file names an optional supplement run id. It is used only for the sets whose main-run job failed and must cover exactly those sets; every other set comes from the main run (PR #1954).
- **Launch:** split run 47182828920 started at 19:15 UTC, in parallel with the main run, so MOM's scores are ready whether or not the main MOM job finishes. If the main MOM job succeeds, the supplement is not used.
- **Main-run timeouts at 22:46 UTC:** MOM, DMU and OTJ all reached the 360-minute limit in the fit step. OTJ had finished 4 of 5 fold refits, DMU 4 of 5 and MOM 1 of 5. Refit fit timings (inner trial, full refit, each fold refit), in minutes: OTJ 45, 35, about 33; DMU 42, 33, about 34; MOM 67, 50, about 51. The tables phase now also builds the validation tables (about 31 more minutes for MOM), so tables took 120 to 178 minutes against 76 to 101 in the shadow. LCI, LTR, SNC and MKM succeeded.
- **Owner decisions (in chat):** "Split run for both" (DMU and OTJ). The rebuild request now names a list of supplement runs (`supplement_run_ids`); each failed format comes from exactly one of them, and together they cover exactly the failed formats. Split runs get a concurrency group per launch commit. "Yes, re-run it": if MOM's fold-4 split job (projected to finish about 1 minute past its limit) times out, only that job is re-run inside the same run.
- **Launch:** DMU and OTJ split run 47230050861 started at 23:44 UTC.

### 2026-12-04, owner decisions before the production switch

- **Owner's instruction (in chat):** staging can proceed; the production switch (activation) waits until both items below are settled.
- **Display exponent:** v7 displays J's probabilities with exponent 1.0 ("J is close to calibrated"); it must not inherit 1.75 from the "-colour-stage-" name. Applied to the v7 parent and the three v7 Traditional components in `supportSharpening` and the frozen replay profile, with tests. Recorded in `research/POOL-AWARE-V7-SERVING-RULES.md`, section 4. Grades and difficulty bands read raw probabilities, so nothing but displayed support shares changes.
- **Difficulty:** v7 keeps `support-ratio-v1` bands on J's probabilities. Before activation, report the Easy, Medium and Hard counts per format from the refit's sealed scores, next to v6's (aggregates only), and flag any format that cannot fill a run (1 Easy, 4 to 6 Medium, 1 to 3 Hard). If any format falls short, stop for the owner.
- **Movement report:** send it to the owner when ready, and proceed without waiting unless any of these holds:
  - the mean absolute findability change is over 0.03;
  - more than 3% of stored puzzles cross the 12% floor (down plus up);
  - the leading card changes in more than 10% of puzzles;
  - there is any grade mismatch.

  Otherwise, report in one line that the movement was within the predeclared limits, with the largest value of each measure and its format. Formats finished by split runs (MOM, DMU, OTJ, and WOE if needed) are judged the same way.
- **Standing rule (2026-12-03):** "Just run things the way that gets them complete." Timeouts and infrastructure failures are handled without asking (re-runs or further splits) and reported afterward.

### 2026-12-04, production switch on hold for a new v7 difficulty rating

- **Owner decision (in chat):** "hold the production switch. Do not activate v7 until the new difficulty rating is designed, tested and approved by me; it ships with v7, not after."
  - This supersedes the earlier answer the same day that v7 keeps `support-ratio-v1`.
  - Go ahead as planned with the refit, the movement check (predeclared limits), the rebuild and staging into the development database. Then stop before activation and report to the owner.
  - The display exponent change (1.0 for v7, PR #1956) and the per-format `support-ratio-v1` count report still ship, so the old and new ratings can be compared.
  - A separate session builds the new rating. If it needs per-puzzle values the v7 build does not store, the v7 corpus is rebuilt and restaged.
- **What the v7 build stores, per puzzle** (`scripts/v7-corpus.mjs build`, staged as `draft_run_verified_puzzles.payload`):
  - the stored v10 or v6-component payload unchanged (pack, candidate ids and names, `pick_number`, `historical_pick_id`, `prior_picks`, source and event fields);
  - each candidate's `model_probability` replaced by J's fold-isolated probability;
  - new `puzzle_id`, `corpus_version`, `model_version` and source ids.

  No other per-puzzle value is stored in the corpus. The private sealed score records (R2, never in clear outside a job) hold `probability`, `grades` (Map B, server-checked), `findability`, `trophy_index`, `pick` and `names`. Any rating that is a function of the payload needs no rebuild: findability, the top-two ratio, the expected Map B score (sum of p times the Map B award), entropy and similar. It needs only new rating rows. A rebuild and restage is needed only for inputs outside the payload, such as Pack One player outcomes per puzzle, v6 probabilities, or model quantities other than the candidate probabilities.
- **How staging uses difficulty:**
  - Inserting a row into `draft_run_verified_puzzles` fires `draft_run_rate_inserted_puzzle()` (migration 0089). The trigger writes one `draft_run_puzzle_ratings` row with `difficulty_version='support-ratio-v1'`, `rating` = round(100 times the second-highest over the highest probability) from `draft_run_rate_v1()`, `top_two_ratio`, `target_support_ratio` and `findability` (`pack1_trophy_findability()`).
  - `band` is a generated column: rating under 50 is Easy, under 80 Medium, otherwise Hard.
  - The v7 stage, `verify-staged` and `verify-active` steps (`scripts/v7-corpus-release.mjs`) require every staged puzzle to have a `support-ratio-v1` row with findability. That version is written as a literal there.
- **How readiness and serving use difficulty:**
  - The readiness key is the corpus version, `DRAFT_RUN_DIFFICULTY_VERSION` (`draft-run-difficulty.mjs`), the serving policy and the cache schema (`worker/corpus-readiness.mjs`).
  - The readiness job builds the serving snapshot and inventory with a band per set, pick and puzzle, joined on that difficulty version. Activation requires a ready job for the key, and the readiness smoke checks single-set practice coverage per pick and band.
  - Sessions and schedules pin their `difficulty_version`.
- **What a new difficulty version touches:**
  - `pack1_register_readiness_key` and `pack1_build_serving_snapshot` (0089) reject any difficulty other than `support-ratio-v1`.
  - The practice selector functions (0045, 0051, re-derived in 0089) join ratings on that literal.
  - So do `scripts/check-corpus-health.mjs`, `scripts/load-traditional-components.mjs`, `worker/corpus-admin.mjs`, `worker/admin-dashboard.mjs`, serving statistics and the v7 release script.
  - A new version therefore needs a migration that rates (trigger or backfill) the staged v7 rows under it, accepts it in the readiness and snapshot functions and the selectors, and bumps `DRAFT_RUN_DIFFICULTY_VERSION` with the v7 declaration. The v7 corpus itself would not need rebuilding if the rating reads only the payload.

### 2026-12-04, overnight refit status, movement check dropped, split runs relaunched

- **Owner decision (in chat):** "I don't care about movement anymore. You can stop that effort." The movement report and the movement stop are withdrawn.
  - The checks built into the workflows still gate the release: server grade parity on every refit score record, the score seals, and the rebuild's own grade check.
  - Before the decision, 17 of 28 formats had been checked; every one was within the predeclared limits, with no grade mismatch.
- **Owner decision (in chat):** the new difficulty rating needs no rebuild. It uses only J's probabilities and Map B grades from each stored payload; its risk forecast coefficients are fixed policy values. The rebuild and development staging go ahead as planned. The rating rows, migration and release-script changes come from the difficulty session's `prepare-difficulty` step on the staged rows. Activation stays on hold.
- **Main shipped-refit run 47154526208:** WOE and DSK finished inside the job limit, so no split run was needed for them. A pre-emptive WOE split run (47255620099) was cancelled unused.
- **Split runs failed and were relaunched.** The first split design rebuilt the tables from read-only production in every job.
  - Two builds of the same format were not always byte-identical. For MOM, fold jobs `a` and `b` share one tables digest and fold job `c` and the join share another (the join's full fit reproduces fold job `c`'s objective exactly). DMU's fold jobs split the same way. OTJ's three agreed.
  - The join's check that every fold refit was built on its own tables refused the MOM fold refits, as designed. The MOM run (47182828920) failed there; the DMU and OTJ run (47230050861) was cancelled because its DMU join could not pass the same check.
  - Cause not yet established. Inference: the table build is not deterministic in row or column order (two builds minutes apart differ, and a later build matches an earlier one), not new production data. The main-run formats are unaffected, because each of their jobs builds and uses one set of tables.
  - Fix: one tables job per format seals its build to private storage (`scripts/v7-split-tables-seal.mjs`, AES-256-GCM under its own key context, streamed); five fold jobs (one per training fold) and the join open that same build. The model code and every later step are unchanged, including the join's tables check.
  - Relaunched for MOM, DMU and OTJ as run 47277410253, which replaces both earlier split runs as the rebuild's supplement.

### 2026-12-04, Draft Run difficulty recommendation and release handoff (draft PR #1958)

- **Recommendation pending owner approval:** use `findability-quantile-v1`. For each format, combine eligible Premier and Traditional rows and take the 20th and 85th percentiles of J's trophy probability. Below the lower cutoff is Hard. Above the upper cutoff is Easy. The remaining rows, including cutoff ties, are Medium. The calibration cohort applies the 12% floor, four-card minimum and run-pick bounds. It uses fold-isolated values already present in the candidate. Freeze each format's cutoffs when its full inventory is first rated.
- **Backtest:** the [existing isolated shadow](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47039288854) joined 1,031 historical Daily puzzles across 18 formats. The [release study](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47256542617) used the same sealed inputs, a fixed answer window, leave-one-format-out fitting and a paired bootstrap by puzzle. 946 puzzles passed the new eligibility floor. Historical answers are first encounters with at least 50 per puzzle. QA and administrator play are excluded. Predictor error is puzzle-weighted and band match rates are answer-weighted. Decision time is the log of the median reliable active time for puzzles with at least 20 timings.
- **Prediction error, lower is better:**

  | Predictor | Trophy match | Under 50 | Mean score | Decision time |
  | --- | ---: | ---: | ---: | ---: |
  | Current support ratio | 0.06725 | 0.03516 | 0.02009 | 0.16728 |
  | Findability | 0.02825 | 0.03665 | 0.01859 | 0.13988 |
  | Expected Map B score | 0.06027 | 0.03149 | 0.01592 | 0.12503 |
  | Findability + expected score | 0.02815 | 0.03152 | 0.01557 | 0.11876 |

  Expected score counts the trophy at 100. The paired interval for adding expected score to findability for match prediction is −0.00028 to +0.00011 MSE. Expected score aids prediction of low scores, mean score and decision time. Trophy matching determines the band.
- **Held-out calibration:** Easy 82.8% (95% puzzle-bootstrap interval 80.3%–85.3%, 115 puzzles), Medium 55.6% (53.8%–57.7%, 638), Hard 27.8% (25.4%–30.1%, 193). These are results from the format-robust fitting procedure, with each format's cut fractions chosen without its player outcomes. The wider 25th/70th percentile fit returned 76.5%, 55.7%, 30.3%. The 20th/85th percentile rule was chosen after seeing the first fit. Each format was still excluded from its own fit, but selecting the procedure after reviewing the first results makes the reported held-out performance optimistic. Treat this as exploratory and confirm against the shipped refit. MSH Easy (73.5%, 12 puzzles) missed the above-75% benchmark. FRA Hard (30.1%, 83 puzzles) missed the below-30% benchmark. Powered Cube met all three at 83.6% / 52.9% / 25.1%.
- **Run target and candidate mix:** match the observed v6 Daily 10th/50th/90th percentiles of 62/82/95 as closely as possible (15,758 runs, mean 79.85). Independent draws from historical card choices rescored under Map B give 64/80/94, mean 79.52, for **2 Easy / 5 Medium / 1 Hard**, the closest tested mix by percentile RMSE. The closest one-Easy candidate was 1/4/3 at 64/79/93, mean 78.67. The recommended mix shuffles 2 Easy and 3 Medium in rounds 1–5 and 2 Medium and 1 Hard in rounds 6–8. J-only simulations predict higher scores and are a strong-drafter sensitivity. Neither simulation models same-player score correlation or the Daily selector's repeat exclusion and set rotation.
- **Inventory:** all 28 Live formats in the isolated candidate have sufficient pick/band counts for the proposed mix. Traditional accounts for 138,389 eligible rows across the eight-pick windows, counting P1P2 once when a format opens there twice. KTK has the smallest requested pick/band pool, 33 rows. ECL, TLA and TMT use the existing single-set P1P2 opening. These counts are from sealed shadow scores. Confirm against the shipped-refit scores and on the exact staged candidate with distinct source counts.
- **Release sequence:** keep the sealed v7 build and its catalog. On an already-staged development candidate, the owner-gated `prepare-difficulty` action applies migration 0090, appends new ratings from existing payloads, refreshes rating statistics, verifies the staged bytes and rating rows, and publishes aggregate supply evidence plus a refreshed stage receipt for the same candidate. A first stage with this code does those steps as part of stage. The old ratio rows and archived session and schedule versions remain available. The declaration selects the new difficulty key together with the v7 serving policy. After separately approved activation, run readiness against that key for the new active revision and verify exact inventory and serving. These steps require no corpus rebuild or restage. The release session must keep the activation hold until the owner approves #1958 and the shipped-score and staged checks pass.

#### Run-mix decision follow-up

- The owner asked to compare independent uniform draws of 1–3 Easy and 1–2 Hard, with Medium filling the eight picks. The randomized mix puts Easy in the first five rounds and Hard in the last three. The two fixed mixes retain their original round placements. The run-policy decision remains pending.
- The [aggregate simulation](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47260443481/artifacts/15806078890) computed exact score distributions from the 946 rescored historical puzzles, assuming independent picks. It weighted the 28 formats equally. Against the historical 10th/50th/90th percentile target of 62/82/95, randomized counts and fixed 2/5/1 both give 64/80/94. Fixed 1/4/3 gives 64/79/93. The means are 79.77, 79.49 and 78.67, respectively, against 79.85 historically.
- Within the random option, the mean by composition ranges from 78.09 for 1/6/1 to 81.45 for 3/3/2, a spread of 3.36 points. Their percentiles are 63/79/92 and 66/82/96. Replacing a late Medium with a Hard pick raised the simulated mean by 0.55 with Easy held constant. These bands reflect trophy-match difficulty, and Map B can still award substantial partial credit.
- All allowed round orders filled in all 28 isolated formats, with identical minimum pool counts across the three policies. KTK was smallest at 33 eligible rows, followed by TMT at 75 and FRA at 107. The simulation allowed the existing Easy-to-Medium fallback and never used it on this inventory. Distinct-source readiness remains part of the staged verification.

#### Score-risk difficulty follow-up (owner review)

- The owner reopened the difficulty design after the findability-only mix test. Easy still reflects high trophy findability. The new research candidate assigns Hard to the bottom 20% of J's expected Map B score within each format, with the trophy worth 100. Easy uses the top 15% of trophy findability, and Medium covers the rest. The score comparison uses the same stored historical choices rescored under Map B. It leaves the 12% findability floor in place and evaluates possible score floors only as exclusions in the research report.
- The [read-only score-risk study](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47266563973/artifacts/15809741575) joined 946 eligible historical puzzles and 121,874 answers. Each rule defines its bands using the eligible inventory, without player outcomes. The calibrated risk forecast holds one format out at a time. Paired intervals resample whole puzzles within their format. Percentages and scores are weighted by answers. Trophy model rating is the reveal's relative percentage, averaged across puzzles.

  | Definition | Band | Trophy match | Mean Map B score | Under 50 | Mean trophy rating (range) |
  | --- | --- | ---: | ---: | ---: | --- |
  | Findability | Easy | 84.0% | 85.3 | 16.0% | 100 (100–100) |
  | Findability | Medium | 55.1% | 75.5 | 27.6% | 97.3 (48–100) |
  | Findability | Hard | 26.9% | 78.2 | 19.8% | 45.8 (18–100) |
  | Score risk | Easy | 84.0% | 85.3 | 16.0% | 100 (100–100) |
  | Score risk | Medium | 50.1% | 77.9 | 24.1% | 84.6 (18–100) |
  | Score risk | Hard | 45.4% | 70.7 | 31.6% | 92.0 (25–100) |

- Hard's share of all under-50 answers rose from 15.5% to 27.9%. The gain was 12.4 percentage points (paired 95% interval 7.3–17.5). Hard's under-50 rate was 31.6% (95% interval 29.1–34.1%). It increased in all five formats where both Hard cohorts had at least five puzzles. FRA was 26.8% under the new rule. The overall held-out under-50 probability forecasts were statistically tied. A provisional benchmark is about 30% under 50 pooled and at least five percentage points above Medium. This is a proposed operating target for owner review.
- Expected Map B score across 892,571 eligible puzzles was 59.7 at minimum, with 10th/50th/90th percentiles of 75.3/85.2/96.4. In the lowest expected-score decile, Pack One averaged 68.9 and 34.4% scored under 50. In the highest decile, the corresponding values were 87.4 and 13.2%. A floor of 15 excludes zero rows. A floor of 70 would exclude 15,106 (1.7%), and the 21 historical puzzles below 70 had a 47.8% under-50 rate. A floor of 75 would exclude 81,723 (9.2%), including 334 KTK, 336 TMT and 1,058 FRA rows. The artifact includes the pooled and format-specific distributions, all ten deciles, and the floor probes.
- With the new bands, fixed 2/5/1 gives simulated 10th/50th/90th percentiles of 64/81/94 against the historical target of 62/82/95. Randomized counts give 64/80/93. Fixed 1/4/3 gives 61/78/91. The simulation draws independent scores from historical choices. All 28 formats filled all planned orderings for all three mixes, with the Easy-to-Medium fallback available and unused. The smallest eligible puzzle pools were KTK 33, TMT 75, FRA 107 and Powered Cube 136. The staged distinct-source check remains pending.
- The owner has the band and run-mix decision. This study changes the protocol record only and does not advance activation.

#### 2026-12-03 CT, operational definitions for Easy, Medium and Hard (issue #1863)

- The owner asked to settle what the difficulty bands mean before choosing a run mix. The [read-only gameplay difficulty backtest](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47268312873/artifacts/15809642921) used the same 946 historical Daily puzzles and 121,874 card choices, regraded under Map B from the sealed fold-isolated 28-format shadow scores. The risk forecast was fitted without each test format. Intervals used 2,000 whole-puzzle bootstrap draws stratified by format. Band outcomes are weighted by answers. Model inputs and candidate thresholds were explored on this archive and need confirmation with the shipped refit.
- **Easy:** top 15% of trophy findability in the eligible inventory for the format, after reserving Hard. **Hard:** the highest-risk 20% in the format, ranked by estimated chance that a Pack One player will score below 50. The forecast combines expected Map B score (trophy at 100), trophy findability, J's combined probability on under-50 choices, J's probability on the most tempting under-50 choice, and the number of plausible good choices. A pack where every card earns at least 50 cannot be Hard. A pack with at least three choices earning 90 or more, each with at least 10% J probability and together carrying at least 75%, is protected from Hard.
- **Medium:** after Easy and Hard, give first preference to puzzles where at least two choices each earn 75 or more and each has at least 10% J probability. Keep the remaining puzzles as an internal Medium reserve. Both groups can serve as Medium, with the reserve available when the preferred pool is exhausted. This is a proposed selection preference for review. The backtest measured the groups separately and did not simulate the preference or a run mix.

  | Group | Puzzles | Trophy match | Mean Map B score | Under 50 (95% interval) |
  | --- | ---: | ---: | ---: | ---: |
  | Easy | 111 | 84.0% | 85.3 | 16.0% (13.9% to 18.4%) |
  | Preferred Medium | 318 | 33.4% | 80.5 | 17.3% (15.7% to 19.2%) |
  | Medium reserve | 286 | 61.1% | 74.3 | 25.4% (23.6% to 27.4%) |
  | Hard | 231 | 57.6% | 71.6 | 39.6% (37.2% to 42.3%) |

- On 83.5% of Hard puzzles, at least one under-50 card drew 10% or more of actual votes. Two 75+ choices each drew at least 10% of votes on 89.3% of preferred Medium puzzles and on 3.9% of Hard puzzles. All four historical puzzles that met the forgiving near-tie rule landed in preferred Medium. The two Medium groups combined gave 20.9% under 50. The estimated 40% Hard under-50 rate and roughly 20-point gap to combined Medium are candidate benchmarks, subject to owner review. Hard scored below 50 on 35.1% to 49.5% of picks across the five formats with at least five held-out Hard puzzles.
- The expected-score bottom 20% baseline had 31.6% of Hard picks below 50 and captured 27.9% of all under-50 answers. The proposed equal-quota ranker captured 37.8%, a 9.9-point lift (paired 95% interval 4.1 to 15.5 points). The richer forecast also improved held-out probability error (Brier 0.1770 vs. 0.1851 for calibrated expected score alone). An absolute 30% forecast cut caught 47.4% of low scores but classified 22.7% of the candidate inventory as Hard, compared with 20.0% for the ranked rule, and reduced the observed Hard rate to 36.0%. Use the per-format quantile to keep inventory shares steady.
- The isolated inventory has 290,145 preferred Medium rows and 290,046 reserve rows of 892,571 eligible total. All 28 formats had preferred Medium and Hard rows in every checked pick pool. The smallest were KTK: 33 Easy, 101 preferred Medium and 76 Hard. These are eligible puzzle-row counts from the shadow, with Premier and Traditional rows pooled. Verify distinct sources and exact inventory on the shipped candidate. The 12% findability floor remains in force. The draft serving patch remains on hold for the owner's difficulty decision.

#### 2026-12-03 CT, eight-pick mix for four difficulty buckets (issue #1863)

- The owner proposed treating the two Medium cohorts as Medium Split and Medium Normal. The [four-bucket simulation](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47270222622/artifacts/15811451057) uses the prior exploratory band assignments unchanged. It compares 36 compositions with 1 to 3 Easy, 0 to 2 Hard, at least one of each Medium, and eight picks total. Easy slots go in rounds 1 to 5 and Hard slots in rounds 6 to 8. The score model draws independently from the 946 historical Daily puzzles rescored under Map B and weights the 28 formats equally. It does not model the same player's correlated scores across the run or the live Daily set rotation.
- Recommend **2 Easy / 2 Medium Split / 3 Medium Normal / 1 Hard**. Its 10th/50th/90th run-score percentiles are 64/80/94, the closest of the mixes using all four buckets and one Hard to the historical target of 62/82/95. Its mean is 79.34 against a target of 79.85. Moving one slot from Medium Normal to Medium Split gives 65/81/94 and a mean of 80.18. A two-Hard composition (2 Easy / 2 Split / 2 Normal / 2 Hard) ties on percentile error at 63/80/93, with a mean of 78.92. The one-Hard recommendation keeps one slot for the highest-risk bucket.
- The recommended mix filled all 300 allowed bucket orders in each of the 28 isolated formats. The smallest pool had 33 eligible puzzle rows in KTK. The Easy-to-Medium fallback was available and unused. This is shadow supply with Premier and Traditional pooled. Confirm distinct sources and the shipped candidate before release. The study changes no serving policy.

### 2026-12-04, gameplay-risk-v1: four difficulty buckets, run mix and free-for-all practice (owner decisions, implemented)

- **Owner decisions (in chat):**
  - Difficulty uses four buckets: Easy, Medium Split, Medium Normal, Hard, as in the gameplay difficulty definition study (run 47268312873). Score risk decides Hard; a forgiving near-tie is never Hard.
  - Daily run mix: 2 Easy, 1 or 2 Medium Split, Medium Normal for the rest, 1 Hard, random per run. Easy in rounds 1-5, Hard in rounds 6-8, the Medium kinds mixed across all rounds.
  - No score target. Reasons: one Hard limits frustration; few near-ties keep picks interesting. Of 22 player reports since October 7, the one genuine "uninteresting" report was a near-tie between two equivalent fetch lands.
  - Practice is a free-for-all: no difficulty mix.
- **Forecast (run 47276252724, read-only, aggregates only):** one fit of the study's tail-aware forecast on every format with Daily history (946 puzzles, 121,874 answers, 17 formats). The standardisation and weights are in `data/v7-difficulty-policy.json`. On the isolated inventory the per-format cuts are about 0.30 to 0.33 predicted risk for Hard and 0.86 to 0.95 findability for Easy.
- **Rating (`gameplay-risk-v1`, migration 0090):** computed in the database from each stored payload only. No rebuild.
  - Inputs: Map B grades, findability, expected score, J's probability on cards below 50 (total and largest), and the count of credible choices earning 75 or more.
  - Cuts: per format, from the staged eligible inventory (80th percentile of risk, 85th of findability). They are recorded once with the policy and are immutable.
  - Encoding: Easy 0-49, Medium Split 50-64, Medium Normal 65-79, Hard 80-100, so the stored band stays easy, medium or hard. The run picker reads Split or Normal from the rating.
- **Selection:**
  - Live Daily selection draws by the four slots. An unavailable Easy falls back to Medium (Split first); the two Medium kinds cover each other.
  - Practice draws each round's band in proportion to the eligible inventory, in both the batched plan and the reference selector.
- **Checks:**
  - On 3,000 random packs (Cube included), the database features and risk equal the study code's to 1e-15, with no near-tie mismatches.
  - The local PostgreSQL release test passes (36 checks, including each bucket and the near-tie protection).
  - The fast JavaScript lane passes in the committed and declared-v7 states.
- **Owner decision (in chat, 2026-12-04):** "i don't want anyone to see difficulty". The web reveal label added earlier on this branch ("Easy pick" and so on) is removed, as the mobile one was. Difficulty is used only to choose puzzles.

### 2026-12-04 CT, shipped-refit confirmation of the historical findability comparison

- The owner's rebuild request pins main refit run [47154526208](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47154526208) and supplement [47277410253](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47277410253). The main supplied 25 formats and the supplement supplied exactly DMU, MOM and OTJ. The [shipped confirmation](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47336181842/artifacts/15842271920) verified all 28 seals inside a read-only aggregate job. The same 1,031 historical puzzles joined, with 950 eligible under shipped probabilities versus 946 under isolated scores.
- Findability's trophy-match mean squared error was 0.02777 on shipped scores versus 0.02825 on isolated scores and 0.06725 for the old support ratio. The shipped paired difference against support ratio was -0.04333 to -0.03533 (95% interval). Adding expected score did not clearly improve trophy-match prediction (paired difference -0.000295 to +0.000168). The combined predictors continued improving mean score, under-50 rate and decision-time predictions versus findability alone. For under-50 rate, findability alone was worse than support ratio on shipped scores (paired difference +0.00048 to +0.00327).
- The format-robust recalibration selected P20/P80 on the shipped inventory, compared with P20/P85 on the shadow. Held-out Easy, Medium and Hard trophy-match results were 82.1% (80.1% to 83.8%), 54.9% (53.2% to 56.6%) and 28.4% (26.0% to 30.8%), with puzzle-bootstrap 95% intervals. FRA Hard rose to 32.2% under the refitted calibration procedure (30.1% isolated). MSH Easy rose to 80.6% (73.5% isolated). These estimates use the cutoffs selected without each test format, including the different held-out cutoffs for FRA.
- A [locked P20/P85 rerun](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47336914266) applied the same percentile rule to both score sets without fitting the choice of percentiles again. The intervals below resample puzzles and are not paired intervals for the difference.

  | Band | Isolated trophy match (95% interval) | Shipped trophy match (95% interval) |
  | --- | ---: | ---: |
  | Easy | 84.0% (81.6% to 86.0%) | 84.1% (82.0% to 86.2%) |
  | Medium | 55.1% (53.4% to 56.9%) | 55.1% (53.2% to 56.8%) |
  | Hard | 26.9% (24.1% to 29.2%) | 26.1% (23.9% to 28.4%) |

- All 28 Live formats had rows for the required slots of the historical 2 Easy / 5 Medium / 1 Hard mix at fixed P20/P85. Traditional contributed 138,089 eligible rows across 23 formats in the eight-pick windows, down from 138,389. The smallest required pool was KTK with 42 rows, up from 33. The simulation using historical Pack One picks regraded under Map B moved from 64/80/94 to 64/80/93 at the 10th/50th/90th percentiles (mean 79.49 to 79.15 in the locked rerun). The simulation assumes independent picks. These are descriptive comparisons. There is no run-score target. [Isolated aggregate](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47336914266/artifacts/15841424459) and [shipped aggregate](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47336914266/artifacts/15841524411).
- The sealed refit confirms the historical findability comparison. The owner-selected implementation in this draft is gameplay-risk-v1, with four internal buckets and the separate Daily mix recorded above. No development-stage aggregate receipt was available for this check. Distinct-source supply and gameplay-risk-v1 ratings on the staged candidate await development evidence. Activation still requires explicit owner approval.

### 2026-12-04, the v7 rebuild carries only the model pick window

- **What happened.** Rebuild run 47346085229 stopped at the candidate build: 74,244 stored parents had no score record. That is exactly the shipped refit's `outside_model_pick_window` total across the 28 formats (no other skips). The refit follows the 2026-12-01 rule: stored puzzles beyond J's pick window (picks 1-10, Cube 1-11) are counted, never scored by extrapolation. The rebuild export did not apply the same window, so it asked for scores the refit never makes.
- **Why leaving them out changes nothing players see.** The window equals the selection policy's `max_pick` (mixed 10, powered-cube 11), and the run selector filters every draw by it (`maxRunPick`). Eight-pick-v4 runs use picks 1-8 (Cube 2-9). No served or servable puzzle is dropped.
- **Change.** The parent export now reads only rows inside that window, taken from `data/selection-policy.json`. Every row inside it must still have a score record (`--max-unscored 0` unchanged), and score records with no exported parent still fail the build.

### 2026-12-04, v7 declared on main; development staging requested

- **Rebuild:** run 47352830437 built 1,020,624 v7 puzzles (862,242 Premier, 158,382 Traditional) in 51 parts: 0 unscored, 0 grade mismatches, 0 score records left over.
- **Rollout PR #1967 (merged as 5bd8bfdb):** the generated declaration plus two test updates. The support sharpening test now names a sharpened corpus, because v7 displays at exponent 1. The PostgreSQL Daily selection contract now compares v7 difficulty slots (Medium Split and Medium Normal) instead of the stored band. Both pass before and after the declaration.
- **Backend gate red at merge (owner decision, in chat: "Merge").** The gate runs the PR's code against a production clone. That clone serves v10 and lacks the owner-gated migrations 0089 and 0090, so the corpus, corpus_readiness, daily, draft_run and subscriptions domains fail, either on the missing findability column or with "Not enough verified puzzles". The v6 rollout PR (#1457) never ran these checks, because the bot-opened PR started no CI. The owner merged it, and production activation followed the same day.
- **Rule until v7 production activation:** main's backend does not work against current production. Deploy no backend functions to production from main. The backend gate on main, and on PRs that run these domains, stays red for the same reason until production holds v7.
- **Next:** stage the candidate into the development database (`.github/v7-corpus-release-request.json`, action stage, target development), then stop before activation.

### 2026-12-04, development staging passed; the owner approves gameplay-risk-v1 and lifts the hold

- **Stage run 47373543871** (release commit 5bd8bfdb, candidate 47352830437). Attempt 1 loaded every part, then the per-format difficulty preparation stopped on KTK at the 120-second client limit in `scripts/neon-corpus-db.mjs`, after 11 formats were rated. Run by hand, KTK's statements took about a second, so the stall was treated as a connection problem. The rerun of the failed job (attempt 2) succeeded; staging is idempotent.
- **Verified:** all 1,020,624 staged puzzles (862,242 Premier in 28 formats, 158,382 Traditional in 23 components) match the candidate byte for byte. Every puzzle has a gameplay-risk-v1 rating equal to its recomputed value.
- **Difficulty supply:** every one of the 28 Live formats has rows for every required slot at every served pick (picks 1-8; ECL, TLA and TMT 2-8; Powered Cube 2-9). No format is short.
- **Owner approval (in chat):** asked to approve gameplay-risk-v1 for v7 and lift the production hold, the owner answered "i approve, lift the hold". The hold recorded on 2026-12-04 is lifted. The earlier "Both approved" for the staging and production switches applies again, each conditional on every earlier step and check passing; any failure stops the sequence for the owner.
- **Bridge:** development and production both serve 81613494 (main, 2026-12-01), a v10 runtime. The release smoke test and the admin API version are unchanged between it and the release commit, so it is the bridge revision, and no deploy precedes activation. The rule against deploying main's backend to production stays until production activation.
- **Next:** activate on development (`.github/v7-corpus-release-request.json`, action activate, target development), then deploy the release commit to development and run acceptance.

### 2026-12-04, development activation under way; production staging requested early

- **Development activation (run 47393129295):** the bridge smoke test passed on 81613494 and the compare-and-swap committed all 28 formats to v7. The v10 bridge cache was ready within seconds and the v7 cache reached ready. Publishing the 23 Traditional components takes about 2-3 minutes each, because each publication rebuilds the serving cache; this was not in the earlier estimate and adds about an hour to production activation.
- **Owner decision (in chat):** asked whether to start production staging now, alongside development activation, rather than after development acceptance, the owner answered "start staging now". Staging loads the candidate as inactive rows and changes nothing served. Production activation still waits for development activation and acceptance.
- **Request file:** `.github/v7-corpus-release-request.json` now asks for production staging. The development activation run validated its request at dispatch; a development rerun would need the development request restored first.

### 2026-12-04, v7 Daily selection query plan fixed before production

- **Found in development acceptance (deploy run 47418716089):** the first v7 Daily start per environment, which generates that day's Daily, took 60 s, 21 s and 15 s. Under v10, run starts in acceptance took at most 0.4 s.
- **Cause:** for v7, the Daily stakes query and the live draw filter on the Medium Split/Normal slot through a CASE expression. The planner cannot estimate it: it expected about 800 matching ratings where there are about 285,000. So it scanned every v7 rating instead of starting from the chosen format's puzzles (about 2.7 s per stakes round against about 0.1 s under v10).
- **Fix:** `slotPredicate` writes the same test on the stored band and rating columns, which have statistics. Selections are unchanged. On development data, 9 Daily selections with fixed seeds (3 each for Mixed, Latest and Cube) picked identical puzzles under the old and new code. Selection time fell from about 30 s to 10-14 s (Mixed), 20 s to 2 s (Latest) and 14 s to 1-2 s (Cube); the rest of the Mixed time is the setup queries v10 also runs.
- **Release (owner's choice, 2026-12-04):** production first receives 5bd8bfdb, the runtime development accepted, once production activation passes. This fix follows, after it is deployed to development and passes acceptance. Corpus release scripts still run from release commit 5bd8bfdb.

### 2026-12-04, development activated and deployed; production staged; production activation requested

- **Development activation (run 47393129295) passed:** the compare-and-swap moved 28 of 28 formats, 23 Traditional components were published, both read-backs matched, the v10 bridge and v7 readiness were ready, and serving quality passed. After the last component publication, v7 readiness took under 4 minutes to warm, well inside the 15-minute deadline.
- **Development deploy of 5bd8bfdb (run 47418716089) passed** the release smoke test with all three Daily flows. Correction: an earlier version of this entry said it also passed the live Practice acceptance. That step did not run: the deploy workflow runs it only for the v9 and v10 releases. After production activation, the owner played a v7 Practice run in production, which was served and scored. The slow first Daily generation the deploy showed is recorded in the selection query plan entry above.
- **Production staging (run 47402472365) passed:** 1,020,624 puzzles staged and read back, every puzzle rated, and difficulty supply complete for all 28 formats. It took 31 minutes.
- **Next:** activate on production with the deployed v10 runtime 81613494 as the bridge (`.github/v7-corpus-release-request.json`, action activate, target production), then deploy the v7 runtime to production.
