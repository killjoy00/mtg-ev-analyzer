# Daily optimizer comparative research — December 8, 2026

## Decision

Recommend D24: the existing calibrated selector and existing four internal slots, followed by 23 bounded randomized single-puzzle replacement proposals. No production changes are authorized. No V7 grading, eligibility, composition, new-set, or repeat-policy changes are proposed. Do not add a mandatory grade gate or additional difficulty bins. No further player data is required for this research recommendation.

## Comparative results

Fixed monthly prediction inventory, 82,841 sampled candidate entries in 831 environment/set/round/slot groups, 28 regular sets plus Cube. Each arm uses 120 replay days and two seeds, 240 Dailies per environment. The primary experiment (15 arms, 10,800 runs), ablations (17 arms, 12,240 runs), and final consensus sensitivity (six arms, 4,320 runs, including repeated baselines) total 27,360 successful replay executions. These are simulated executions, not unique or independently played Dailies. No selection failure, slot fallback, or repeat relaxation occurred. Source and decision checks span environments, including Main before Latest. Preserve existing clear-Easy preference and requested composition/set allocation; production must also preserve the existing exact fallback order and final live verification.

Equal-environment averages; lower balance objective is better. Conditional miss grade is the expected grade given a non-trophy choice. In the historical resampling, balance is judged against earlier measured outcome targets; the replay balance is judged against predicted inventory targets.

| Arm | Predicted balance loss | Historical measured balance loss | Predicted trophy % | Predicted grade | Candidate draws/run |
|---|---:|---:|---:|---:|---:|
| A neutral | 1.068 | 2.756 | 61.445 | 79.998 | 8 |
| B two Medium bins | .714 | 2.435 | 61.870 | 79.987 | 8 |
| C continuous Medium targets | .522 | 1.924 | 61.855 | 79.938 | 32.549 |
| D whole 4 | .366 | 2.051 | 61.334 | 79.877 | 32 |
| D whole 16 | .180 | 1.865 | 61.353 | 79.809 | 128 |
| D whole 50 | .115 | 1.790 | 61.314 | 79.783 | 400 |
| D incremental 8 | .406 | 2.149 | 61.337 | 79.898 | 15 |
| D incremental 16 | .246 | 1.909 | 61.273 | 79.790 | 23 |
| D incremental 24 | .164 | 1.856 | 61.230 | 79.731 | 31 |
| D incremental 50 | .102 | 1.819 | 61.217 | 79.720 | 57 |
| E all fair 24 | .184 | not identical arm evaluated | 61.258 | 79.773 | 31 |
| E skill 24 | .169 | 1.851 | 61.244 | 79.650 | 31 |
| E fair skill 24 | .178 | 1.829 | 61.356 | 79.836 | 31 |

B is a two-bin architecture using the within-environment median calibrated composite, not an exact reproduction of the prior proposed .7613 threshold. C targets both dimensions separately. D24 achieves an 84.6% reduction in its predicted objective and 32.7% reduction in measured historical objective, with only 0.27 predicted grade point decrease. Historical outcomes come from a separate paired resampling of previously played later cells (76 Main, 77 Latest, 49 Cube eligible classified cells), 300 resamples per arm/environment. Composition and within-run distinct sources are preserved, not exact set/round/rolling-history constraints. No outcomes exist for most of the unplayed sampled inventory; do not describe these as prospective observed optimizer outcomes, independent player trials, or causal effects. The historical mean trophy/grade changes A to D24 are 59.908 to 60.724 and 80.784 to 80.119. Main historical measured balance 2.482 to 1.884; Latest 3.521 to 1.760; Cube 2.264 to 1.925. Main 50-incremental over-optimization lowers measured grade to 74.778 versus 77.018 baseline, with loss 2.079 versus 1.884 for 24. D24 is a pragmatic bounded-budget compromise, not a statistically proven unique optimum.

D24 vs A: predicted across-day trophy SD 3.575 to 1.943 percentage points; conditional miss SD 6.094 to 3.814 grade points; Medium trophy range 18.774 to 23.255 pp; conditional miss range 34.473 to 41.794 points; mean conditional miss grade 47.658 to 47.524. Mean per-environment distinct-decision fraction .810 to .803; worst sampled available pool 10 vs 8; all 720 D24 runs exact. In-memory P95 at most 2 ms versus 1 ms baseline and 7 ms for 50 full draws. These are not production SQL/worker latency measurements; do not issue 23 additional network round trips or assume the same runtime. Sampled stock is not the full live inventory, and frozen recency metadata is used through the replay horizon.

## Concrete algorithm

For every eligible cached candidate retain calibrated trophy probability p and expected grade g, and compute conditional miss grade m=(g-p)/(1-p), with a separately defined handling for p=1 (undefined; such a puzzle contributes zero expected misses; do not treat an undefined value as a real grade). Verify probability bounds; compute in fractional units. Daily trophy expectation is mean(p). Daily conditional miss expectation is sum(g-p)/sum(1-p); it is weighted by expected misses, not an unweighted mean across picks.

For each environment and existing slot estimate reference mean p and conditional miss grade from frozen eligible pools; preserve existing set/round plan. Use equally weighted set/round groups for the research reference, not archive size. Derive Medium reference quantiles for each dimension independently. For three Medium Regular slots target 15th/50th/85th percentiles; for four target 15th/37.5th/62.5th/85th percentiles. Sort the selected Medium p values and independently sort m values. Compare each ordered marginal distribution to its own targets; do not force a particular p/m pair or a round order. Daily target T is the mean reference p for its actual slots, and daily target M is the reference miss-weighted m for those slots.

Research loss = mean(((sorted p-target p)/.15)^2) + mean(((sorted m-target m)/.20)^2) + .65 * (((mean p-target T)/.06)^2 + ((daily miss-target M)/.10)^2). These scales, quantiles, and weights are research choices rather than user-approved production thresholds. Do not introduce hard pass/fail cutoffs for the loss. Compare against the original seeded eligible plan, preserve the slot-fallback priority, and never trade exact slot eligibility for a better loss.

Generate the baseline with the existing selector. For each of 23 proposals, sample a round uniformly and a replacement uniformly from the same currently eligible set, round and requested slot (with existing fallback and clear-Easy preference), excluding all retained sources and forbidden recent decisions. Evaluate the full proposed Daily. Accept only if fallback count improves, or is unchanged and loss is lower. Retain original candidate if no improvement. Preserve deterministic seeded randomness, source/decision window order, and final exact-batch/identity/eligibility validation. Bounded prefetch of indexed candidate alternatives is the implementation approach to evaluate, not 23 new sequential DB calls. Version selection receipts separately; record sampled budget, objective before/after, fallback, and exact input versions. Keep V7 model and award identity unchanged.

## Representative replay draws

Same composition and set plan in each pair. Examples are seed 1986, day index 17, from the stored replay aggregate results, not actual future schedules.

| Environment | A trophy / grade / miss | D24 trophy / grade / miss | A balance to D24 |
|---|---|---|---|
| Main | 59.3 / 79.7 / 50.0 | 63.5 / 77.7 / 39.0 | 1.577 to .172 |
| Latest | 53.2 / 82.0 / 61.5 | 59.6 / 82.6 / 56.9 | 3.149 to .267 |
| Cube | 62.0 / 79.2 / 45.3 | 62.5 / 79.8 / 46.1 | .445 to .212 |

The stored examples give each round's format, slot, predicted match, grade and conditional miss grade. An individual optimized Daily is not required to have an unchanged average difficulty; the targets preserve the population center, and the optimizer trades between the four balance terms. Card-level blinded review was not performed; these are anonymized metric-level examples.

## #1975 and quality attributes

Retain the owner-approved neutral offer and skill policy. The #1975 direct comparison found modest premium-opening enrichment and did not support a blanket correction. Its original skill weights mostly hurt ordinary drafters. The protected original per-decision strong/ordinary replay and broad set/event/pick offer percentiles were not available as directly usable candidate-level inputs. This study uses those established conclusions and a new prior-skill model (20 earlier answers, prior grades before Nov 1, top vs bottom thirds), not a reproduction of the original J-H cohort gap. Fit 408 earlier cells, evaluate 341 later source-disjoint cells with both cohorts represented. Predicted gap vs actual correlation .245; RMSE 15.127 vs 15.592 constant baseline. Highest gap quintile strong/low actual grades 81.755/63.168 vs lowest 85.213/74.959. Do not maximize gap.

Ablations evaluated existing credible alternatives, off-color/strength-margin tradeoffs, card novelty, and a within-environment/set/round percentile of eligible stakes as a weak opportunity proxy, not the actual broad-population offer normalization. No evidence these proxies improve educational value. Ambiguity/stakes/offer weights offered little demonstrated incremental benefit. Bounded novelty+context preference increased predicted 28-day answer-card novelty from about 44.8% to 51.1% and mean context/ambiguity types from 5.60 to 5.79; objective .164 to .179. This is a useful optional research challenger, not a requirement for first implementation. Do not claim true skill or learning improvements without direct evidence. True per-decision #1975 normalized offer and cohort-fit replay remains a limitation.

## High-consensus calibration: separate diagnostic

Dec 8 intraday, 1,509 first-encounter answers on 24 served puzzles. Across 12 Medium Regular puzzles, 741 answers: predicted trophy 64.56%, actual 77.73%. For the five high-consensus Medium puzzles (raw V7 findability >=.75), 322 answers, predicted 70.04%, actual 89.44%, raw V7 85.46%; conditional miss grade using observed miss weights 24.61 vs actual 24.38. This is primarily a findability error, not an equivalent grade-miss error.

Historical earlier-only calibration challenge, fit before Nov 1, comparison on 346 later source-disjoint cells and 28,042 answers: 25% raw V7 blend for raw findability >=.75, preserving miss grade, reduced overall trophy RMSE from 15.964 to 15.611 pp and grade RMSE from 10.822 to 10.374. High-consensus Normal (19 cells/1,437 answers) trophy RMSE 13.835 to 13.043 and bias -3.417 to -.165 pp. Promising but not a demonstrated solution to the Dec 8 magnitude of error; keep separate from optimizer rollout. The extra replay guard against more than two high-consensus Normal picks barely reduced Main high-consensus share (64.4% to 62.0%), worsening objective; no hard or soft consensus quota recommended. The 25% blend replay did not materially reduce raw consensus exposure. Do not tune on Dec 8 or silently change prediction slot labels. Independently validate the correction against existing historical data and slot/receipt/selection parity if implementing it separately.

## Implementation acceptance and research limitations

Research conclusion is sufficient to proceed to isolated implementation and acceptance, not production deployment. Before approval, run exact repository selector parity (including RNG and repeat fallback tiers), full inventory replay with refreshed metadata, true indexed query/worker latency and cold-cache checks, and verify no eligibility drift or changed scoring. Preserve missing-input neutral behavior for all new sets. Implement p=1 handling, record per-run objective diagnostics, test sparse inventories and ensure no new production data requirement. The research simulations are simplified in-memory reproductions, not the actual production selector or native acceptance. Frozen recency/set snapshot held constant. Exact #1975 broad-reference attributes, per-decision cohort fit, card-level examples and blinded review were not reproduced. Sample timing is not live runtime. The high-consensus correction and optional context/novelty preference are separate candidates, not blockers to developing D24. Prospective outcomes can validate routinely but are not a prerequisite for this recommendation.

## Files

- scripts/packone-daily-optimizer-replay.mjs and sensitivity / consensus-sensitivity variants
- research/daily-optimizer-replay-2026-12-08.sql and aggregate JSON
- research/daily-optimizer-sensitivity-2026-12-08.json
- research/daily-optimizer-historical-diagnostics-2026-12-08.sql and JSON; scripts/packone-daily-optimizer-historical.mjs
- research/daily-optimizer-historical-sensitivity-2026-12-08.json; scripts/packone-daily-optimizer-historical-sensitivity.mjs
- research/daily-optimizer-dec08-calibration-diagnostic.json
- research/daily-optimizer-consensus-sensitivity-2026-12-08.json

Run database extraction in private read-only transactions; do not publish candidate or player-level inputs. No production mutation, merge, or deployment performed.
