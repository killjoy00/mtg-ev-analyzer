# Pack One v7: player-facing serving rules

Issue #1863. Owner decisions for the joint model ("J", `research/POOL-AWARE-V7-JOINT-PROTOCOL.md`) on the rules that turn model probabilities into what players see.

**Status: decided in principle, not implemented.** These rules take effect only with the v7 corpus release. Until then, production keeps the v6 rules exactly as documented in `docs/CORPUS-OPERATIONS.md` and `docs/CURRENT-STATE.md`.

Every threshold below is provisional until the read-only player-response check ("part 2", below) confirms it on served puzzles.

## Why the rules change with the model

v6 probabilities are under-confident. Every current rule was tuned to them: the grade `95 × ratio`, the floor at an implied score of 20, the band cut-offs at 50 and 80, and the 1.75 display sharpening (`docs/MODEL-EVALUATION.md`, finding 1). J is close to calibrated, with a pooled holdout temperature exponent of about 1.10. Applying the v6 rules unchanged to J would make partial credit much harsher, push puzzles toward Easy, and remove about 2.5 times as many puzzles at the floor.

## 1. Grading: Map B (decided)

- **Formula.** `score = 95 × ratio^(1/τ)`, where ratio is the card's probability divided by the pack leader's probability. The trophy pick scores 100.
- **How τ is set.** τ is fitted once, on the frozen recipe's round-3 development holdout, so that the share of strong players' actual picks scoring under 25 equals v6's. There is one pooled τ for regular formats and a separate τ for Powered Cube. τ is frozen with the recipe, before the validation read.
- **Round-3 estimates (17 of 28 formats, raw probabilities, not frozen):**

  | Recipe | Strict τ | Legacy τ | Cube τ |
  |---|---|---|---|
  | J2 | 1.575 | 1.581 | 1.737 |
  | J2-S | 1.600 | 1.606 | 1.796 |

  Mean strong-player grade is about 1.2–1.4 points above v6 in regular formats, and about 3.2–3.4 points above in Cube.
- **Consequence (accepted).** Map B keeps today's partial-credit generosity. Grade-implied O/E is well below 1 in the 0–59 bands, about the same over-credit v6 has. Map A (`95 × ratio`) would be calibrated, but it would roughly double the share of strong picks scoring under 25.

## 2. Serving floor: findability (decided in principle; threshold provisional)

### Current rule (v6, unchanged until release)

`trophy-implied-score-20-v1` (`serving-quality.mjs:1-14`): a puzzle is served only if `round(95 × trophy support / leader support) ≥ 20`.

### Owner evidence on served puzzles (v6 implied scores; aggregates only)

| Implied trophy score | Answered puzzles | Player picks | Avg. score | Trophy match | Under 50 | Under 25 |
|---|---|---|---|---|---|---|
| 20–29 | 503 | 4,356 | 73.04 | 22.47% | 26.47% | 10.56% |
| 30 | 68 | 435 | 77.42 | 38.16% | 20.46% | 17.93% |
| 31–39 | 468 | 4,619 | 73.77 | 28.36% | 26.22% | 11.17% |
| 40–59 | 1,645 | 16,598 | 77.76 | 33.59% | 21.07% | 12.25% |
| 60–95 | 10,013 | 115,612 | 78.96 | 53.55% | 20.50% | 9.61% |

Players do worse on puzzles scored 20–39 than on puzzles scored 40 and above. A floor at 40 on the v6 scale would remove about 8% of answered puzzles. The "30" row (68 puzzles) is too small to read on its own.

### Decision

For the v7 corpus, replace the implied-score floor with a **findability floor**. A puzzle is served only if J's temperature-adjusted probability for the trophy pick is at least **about 12%**: the share of strong drafters J expects to take the answer.

### Development-proxy evidence (`scripts/pool_aware_v7_floor_compare.py`)

- **Data.** Round-3 run 46284666821, J2 exports for MSH, ECL, KTK and HOB. 11,148 strong 17Lands decisions stand in for trophy picks.
- **Equivalence.** A findability floor at 11.7% removes the same 8.7% as a v6 floor at 40.
- **The two rules agree on only 428 of 965 removals:**

  | Removed by | Decisions | v6 implied | J findability | J Map B implied | Answer is J's top pick |
  |---|---|---|---|---|---|
  | Both | 428 | 29.1 | 6.0% | 21.8 | 0% |
  | Only the v6 floor | 537 | 30.7 | 28.1% | 66.5 | 24% |
  | Only findability | 537 | 63.6 | 7.5% | 25.6 | 0% |
  | Kept by both | 9,646 | 86.9 | 63.2% | 88.2 | 78% |

  The findability floor keeps puzzles v6 under-rated and removes puzzles v6 over-trusted.
- **Form of the floor.** A J implied-score floor on the Map B scale (equivalent cut-off about 35) removes 85% of the same puzzles. The difference comes from the model, not the form of the floor.
- **Pick stage.** Removal is 8–10% for every pack size.
- **Removal share by findability threshold:**

  | Threshold | 5% | 10% | 12% | 15% | 20% |
  |---|---|---|---|---|---|
  | Share removed | 2.6% | 7.0% | 9.1% | 11.5% | 16.0% |

  Inventory is not binding: the smallest Live set, KTK, has 57 to 124 clear-Easy decisions per pick (`docs/DIFFICULTY-REVIEW-2026-11.md:283-284`).
- **Caveat.** J is calibrated to strong 17Lands drafters, not to Pack One players. Thresholds are set from the ordering of puzzles, which part 2 must confirm.

## 3. Difficulty (direction decided; design pending)

**For the v7 release (owner, 2026-12-04, superseding an earlier answer the same day):** v7 ships with a new difficulty rating (a new difficulty version), designed, tested and approved by the owner. It does not keep `support-ratio-v1`, and it is not deferred until after the release. The production switch is held until then; the refit, movement check, rebuild and staging to the development database go ahead. The per-format `support-ratio-v1` band counts (v7 next to v6, aggregates only, with a flag for formats that cannot fill a run of 1 Easy, 4 to 6 Medium and 1 to 3 Hard) are still produced, so the old and new ratings can be compared.

Replace the top-two support ratio (`draft-run-difficulty.mjs:5-29`), which barely tracks player experience (`docs/DIFFICULTY-REVIEW-2026-11.md`, section 1), with two J measures:

- **Findability:** J's probability for the trophy pick. It answers how hard the 100-point answer is to find, and it qualifies Easy.
- **Expected score:** Σ over the pack of J probability × Map B score, the points a strong drafter expects. It answers how likely a player is to be hurt.

Bands become quantiles of the eligible inventory on expected score, so supply survives model changes. The run mix (currently 1 easy, 4–6 medium, 1–3 hard; `draft-run-policy.mjs:58-62`) will be chosen to hit a stated target run-score distribution by simulation, not set by hand.

**Calibration target (owner, 2026-11-30).** Difficulty is about Pack One players, not trophy drafters: a puzzle only 5% of Pack One players solve is Hard whatever trophy drafters do. J's findability and expected score are the proxies, because new sets have no Pack One history. Before the bands ship, a backtest checks them against what Pack One players did on historical Dailies. The benchmark is the share of players matching the trophy: Easy above 75%, Medium 30 to 75%, Hard below 30%. The backtest also checks the 12% floor, whose purpose is that those puzzles are too hard to be worth serving. The floor stays on the strong-drafter scale.

**Fold isolation (required, 2026-11-30).** Stored puzzles come from 17Lands drafts that J also trains on. v6 scores each puzzle with a model excluding its source draft (five-fold isolation by draft ID); v7 must do the same. Every stored puzzle whose source draft is a training draft is scored by the fit excluding that draft's fold (`build_replays.stable_fold`, five folds): the J parameters, the v6-derived components and the auxiliary counts. Puzzles with no training source use the full fit.
- **Why it matters.** Without isolation, findability on a puzzle's own trophy is flattered. Measured on development tables (J2-s1, one fold held out): the net in-sample log-loss advantage is 0.023 on KTK (1,469 training drafts) and 0.004 on BLB (12,779). Findability moves by 1.6 and 0.6 points on average (95th percentile 4.7 and 2.0), and 1.2% and 0.5% of decisions cross the 12% floor.
- **Where it is built.** The single read's shadow and the shipped serving fit both use it.

## 4. Display sharpening (decided)

The 1.75 exponent applied to displayed support shares (`supportSharpening` and `calibratedSupports` in `draft-run.mjs`) corrects v6's under-confidence.

**Decision (owner, 2026-12-04):** v7 displays J's probabilities with exponent 1.0, because J is close to calibrated (pooled holdout temperature exponent about 1.10). v7 must not inherit 1.75 from the "-colour-stage-" in its corpus name.
- **Scope:** the v7 parent corpus and the three v7 Traditional components, in both `supportSharpening` and the frozen replay profile (`replaySupportSharpening`). v6 and earlier corpora keep their exponents.
- **Effect:** displayed support shares only. Grades read the raw probabilities (Map B), and difficulty reads the raw stored values, so no grade or band moves.
- **Timing:** required before the production switch.

## 5. The stored "interesting" gate (pending)

Serving also requires the stored `interesting` flag. The reviewed shadow recomputes it as: at least 4 candidates, leader support at most 0.75, and runner-up at least 0.2 of the leader (`scripts/pool_aware_v7_final_production_shadow.py:30-40`). These are v6-scale cut-offs, like the floor. J's sharper leaders would fail the 0.75 cap more often. Decide whether the gate stays, moves to findability and expected-score terms, or is replaced by the new difficulty bands, using the same part-2 evidence.

### Part-1 results with official tau (serving-rules agent; `research/V7-JOINT-SERVING-OFFICIAL-PART1-RESULTS.md`)

These are development-proxy results on all 31 formats with J2-s1, using tempered probabilities and the official Map B tau. Removal rates are for active run windows in the standard regular formats, applied after the four-card minimum.

| Gate | Total removed | Removed beyond the 12% floor and four-card minimum | Easy / Medium / Hard |
|---|---|---|---|
| Existing shape gate | 49.8% | 42.2% | 6 / 54 / 39 |
| No shape restrictions | 13.1% | 0% | 25 / 50 / 25 |
| Upper findability cap 85% | 35.1% | 25.4% | 6 / 61 / 34 |
| Upper findability cap 90% | 29.4% | 18.7% | 8 / 62 / 31 |
| Upper findability cap 95% | 22.5% | 10.9% | 16 / 56 / 28 |

The Easy, Medium and Hard columns are percentages of surviving decisions.

- **Caps remove most of the Easy band.** An upper cap removes the Easy band rather than a few no-brainers: 82%, 75% and 43% of Easy supply at 85%, 90% and 95%.
- **Run feasibility.** Requiring at least 50% findability for Easy, the 85% cap makes run arrangements infeasible in 17 of 31 formats. The 90% cap causes shortages in HBG and KTK.
- **Powered Cube** is much less sensitive to the caps.
- **Absolute counts come from the 30% development holdout,** not the served inventory. For example, KTK has 830 holdout decisions. Supply must be re-checked on the served corpus.

**Candidates carried to part 2:**

- keep the four-card minimum (owner confirmed, 2026-11-29). It is model-independent: `ranked.length >= 4` in `interestingDraftRunPuzzle`, `draft-run.mjs:398-405`. Part 2 reports how much it removes on its own;
- remove the leader cap and the runner-up minimum;
- keep the 12% findability floor;
- no upper cap as the primary candidate, with a 95% cap as the alternative.

## Before release: part 2 (read-only, served puzzles)

These run after the recipe is frozen, once the read-only production shadow has scored stored Pack One puzzles with J. They use aggregates only and follow `AGENTS.md` and `docs/PUBLIC-INFORMATION-POLICY.md`.

1. **Floor.**
   - Re-run the table above with J findability bands.
   - Confirm that players do worse on puzzles the findability floor removes and normally on those it keeps.
   - Set the final threshold where the step falls.
   - Bootstrap by puzzle, not by pick.
   - Repeat within band and pick-number groups to rule out confounding.
2. **Difficulty.** Test, out of format, which rating best predicts players' match rate, share under 50, mean score and decision time: the current ratio, findability, or expected score. Use the method of `docs/DIFFICULTY-REVIEW-2026-11.md`.
3. **Run mix.** Fix it from the results. (The display exponent is decided: section 4.)

## Implementation scope at release

The floor is not a single constant. It reaches:

- `serving-quality.mjs`;
- the stored `target_support_ratio` column and its index (`SERVING_QUALITY_SQL`);
- worker selection and corpus readiness (`worker/draft-run-selection.mjs`, `worker/corpus-readiness.mjs`);
- verification scripts and tests (`scripts/verify-serving-quality.mjs`, `tests/serving-quality.test.mjs`).

The v7 corpus needs a stored, versioned findability value per puzzle and a new pinned serving-policy version. Those values come from the fold-isolated fits (section 3): the shipped coefficients are six fits per format, the full fit plus one per training fold. Earlier sessions and schedules keep the policy they were created with, as `trophy-implied-score-20-v1` did.
