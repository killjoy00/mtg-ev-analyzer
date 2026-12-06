# Pack One trophy-selection bias study

Pack One uses picks from real trophy drafts. Issue [#1975](https://github.com/killjoy00/mtg-ev-analyzer/issues/1975) asks whether conditioning on those successes skews the drafting situations Pack One represents, and whether a meaningful skew can be reduced while keeping the trophy requirement and V7 grading. The study uses 17Lands archives and a read-only snapshot of the 27 active regular formats. It uses no Pack One player data. Powered Cube is outside the study.

The [direct trophy and non-trophy source comparison](PACK-ONE-TROPHY-SOURCE-COMPARISON.md) is the primary result for that question. This report preserves the earlier offer and Daily experiments. The earlier archive scan inferred pick numbering from the first observed row. Some archives omit P1P1 and start with a nonempty pool at P1P2. The direct comparison keeps those rows at their actual pick positions. Treat the earlier archive-based opportunity figures below as results of the original experiment.

## Conclusion on trophy-selection bias

**Keep the trophy requirement and neutral selector. Adopt neither experimental weight on this evidence.**

The direct source comparison is between all qualified strong-drafter packs and the subset from trophies, with pack strength measured against offers at the same set, event and pick. Trophy packs in the strongest-card top tenth account for 11.22% in Premier and 10.87% in Traditional, against 10% in the reference population. The three-best-card measure yields 11.22% and 10.85%. These are pooled associations between trophy status and the strength of the offers that appeared. They show modest aggregate enrichment on these measures. The broad reference includes the trophies. The comparison does not estimate the effect of pack strength on winning. P1P2 and later offers also reflect draft and table context.

Neutral Dailies reach roughly 15.5% on the strongest-card measure after the other rules and the scheduled mix of difficulty slots apply. Easy accounts for most of that excess. The source and Daily rows summarize different populations and slot mixes, so their difference is not an estimate of a particular gate's contribution. The offer-weight experiment shows that a bounded weight can reduce premium-card exposure. It does not establish a correction for the broader bias inherent in conditioning on a trophy. The cohort replay measures differences in choices and grades within eligible trophy puzzles. It cannot establish whether signals, pivots or other decisions are missing from the source population, or whether matching a trophy pick teaches a transferable skill.

The follow-up compares similarly experienced strong drafters across outcomes, with P1P1 and later picks reported separately. If a material coverage gap is found in a specific situation, a small within-trophy sampling adjustment could preserve the existing rules and the Daily experience where enough eligible examples exist. The trophy pick records what the winning drafter chose. The counterfactual outcome of choosing another card is unobserved.

## Reproduction

1. Run `scripts/pool_aware_v7_offer_study.py --set SET --event EVENT --archive ARCHIVE --include-reference --output RESULT` for each studied set and event. Use the corresponding [17Lands draft archive](https://www.17lands.com/public_datasets) and checked-in card strength table. Keep the output reference counts with the study inputs.
2. Run the branch study workflow to export the active V7 inventory and reconstruct the original features for the frozen shipped fits. The [pilot run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47485616941) generated the reference inventory and the three pilot fit replays. The [expansion run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47530478473) replays the other 24. The encrypted files contain puzzle identities and stay private. Keep a single inventory snapshot for the four arms.
3. Run `scripts/prepare_v7_selection_simulation.py` with the decrypted inventory, archive reports, and cohort scores. It joins by set, event, source and pick and verifies the same candidate names, trophy answer, and strong probabilities in the active V7 payload. It also computes all weights in advance.
4. Run `node scripts/simulate-v7-selection-study.mjs PREPARED SIMULATION 2026-12-05 720`. The simulator calls the actual Daily selector. Its inventory adapter serves the same pools and keeps the existing set plans, exact pick positions, clear-Easy eligibility, source exclusions, and recent-repeat fallback order. Main runs before Latest each day. The four arms use the same dates, seeds, and release snapshot.
5. Run `scripts/summarize_v7_selection_holdout.py` on the existing V7 acceptance artifacts, then `scripts/report_v7_selection_study.py` to produce the aggregate analysis. The report uses shared set-and-pick groups for the observed comparison and resamples paired simulation days in 28-day blocks.

## Measures

Opportunity is the strongest rated choice or the mean of the three strongest distinct rated choices. The existing smoothed game-in-hand win-rate table supplies strength points. The 17Lands strong-player cohort uses at least 100 prior games and the uncapped top 15% win-rate cutoff, with Pack One's 60% floor. Premier trophies have seven wins and at most two losses. Traditional trophies are 3–0. Pack opportunity percentiles use the qualified strong-player population for the same set, event, and pick. Fractional handling of threshold ties gives exact 10%, 5%, and 1% reference tails. Individual card availability is descriptive and requires at least 30 trophy packs with and without the card.

For discrimination, the scorer reads the frozen fit with the existing source-fold isolation. It explicitly evaluates the ordinary cohort, then applies the strong-only card and color terms to obtain strong probabilities. Both distributions share the learned synergy, other context, calibration and one stored Map B grading vector with the historical trophy pick worth 100. The secondary measure applies Map B to every card. The observed check uses actual choices from the existing V7 validation bank and grades every card with Map B.

The simulations measure expected grades and risks under these cohort choice distributions. The estimate of a run with two or more scores below 50 treats choices as independent conditional on its scheduled puzzles. The observed comparison checks how well cohort separation tracks the grades earned by actual picks at the set-and-pick level.

The existing V7 acceptance artifacts provided 2,409,008 actual choices across 27 formats. In 208 of 213 comparable set-and-pick cells, the strong cohort's observed average Map B grade was higher. The observed and predicted gaps averaged 2.11 and 2.17 points, with an across-cell correlation of 0.54.

## Experimental weights

- Neutral uses the current uniform choice within the resolved eligible pool.
- Offer-only uses the larger of the two top-decile corrections as one discount. A reference stratum needs 500 measured offers and a gated candidate stratum needs 100 measured offers. For a gated tail share of at least 12%, the full top-decile weight is the larger of 0.50 and 0.10 divided by the gated tail share. Fractional tail ties receive a proportional discount. The remaining offers receive weight 1.
- Skill-only gives Medium Normal and Hard weight 1 at or below the greater of zero and the set/slot median gap, rising linearly to 1.50 at the 95th percentile. A set/slot needs at least 100 matched eligible decisions. Easy and Medium Split have weight 1.
- Combined multiplies the offer and skill weights. Existing fallback draws run neutrally. Positive weights preserve every eligible candidate in each pool.

The single offer sensitivity estimates excess within each difficulty slot and halves the original discount. It uses a 0.75–1.00 range and keeps the same minimum evidence counts. This checks the risk of reducing exceptional offers in slots that the neutral policy already exposes less often.

## Ingestion

If adopted, compute the features during the existing per-format ingestion and `score-puzzle-selection.mjs` refresh. Read the Pack 1 offer reference while the draft archive is open and keep one reference distribution per event and pick. Join the result to the active source snapshot and version the weights by both strength-table digest and scoring-model or fit digest. A separate feature-version record can use an absent or stale weight as 1 without changing existing feature readiness.

The checked-in V7 new-set preparation emits a versioned cross-format starting configuration and optionally a later local fit. The starting configuration lacks an authenticated pair of frozen J-H cohort predictions. Under the documented V7 ingestion path, selection would use neutral weights while the inputs accumulate. The existing configuration self-test and the study's missing-input contract both passed. Weight metadata attaches to the candidate draw independently of staging and publication.

The December 4 source revision still documents the new-set configuration hook as offline. Its general-purpose `current_model_version()` also resolves the (v11) parent to the legacy V4 constructor. The study verified the configuration and neutral-weight contracts in that revision. A live new-set J-H ingestion check is outside what the checked-in path currently supports.

## Opportunity results

The archive pass measured 3,849,386 qualified P1P1–P1P8 strong-drafter packs in 52 set/event archives. That count includes 860,249 trophy packs. The active Daily snapshot contains 724,339 eligible decisions. Of those, 603,267 pass the Daily deck and land filters when active.

| Population | Strongest 10% / 5% / 1% | Top-three average 10% / 5% / 1% |
| --- | ---: | ---: |
| All qualified strong packs | 10.00% / 5.00% / 1.00% | 10.00% / 5.00% / 1.00% |
| Premier trophy packs | 11.22% / 5.78% / 1.24% | 11.22% / 5.74% / 1.22% |
| Traditional trophy packs | 10.87% / 5.51% / 1.13% | 10.85% / 5.50% / 1.13% |
| Eligible V7 decisions | 11.85% / 6.17% / 1.34% | 11.91% / 6.17% / 1.33% |
| Eligible with deck and land filters | 12.71% / 6.64% / 1.46% | 12.92% / 6.77% / 1.48% |
| Neutral Main Daily | 15.51% / 8.26% / 2.20% | 13.82% / 7.42% / 2.05% |
| Neutral Latest Set Daily | 15.58% / 8.73% / 2.51% | 14.94% / 8.55% / 2.44% |

Easy contributed most of the neutral excess. The neutral strongest-card top-decile share was 29.41% in Main Easy and 26.23% in Latest Easy. It was 7.75% and 8.67% in Medium Split. The initial offer correction moved Main Hard from 12.43% to 7.93%. The single milder, slot-specific sensitivity moves it to 10.03%.

## Full-corpus discrimination

The frozen coefficients reproduced the sealed strong-drafter probabilities and shared V7 grades on 1,006,874 stored decisions across all 27 regular formats. All 724,339 active eligible P1P1–P1P8 decisions matched their frozen scores.

| Eligible category | Puzzles | Mean gap | P50 | P75 | P90 | P95 | P99 | Mean gap with Map B for every card |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Easy | 110,410 | 1.31 | 0.89 | 1.98 | 3.36 | 4.41 | 6.93 | 1.24 |
| Medium Split | 228,992 | 1.52 | 1.26 | 3.02 | 4.95 | 6.26 | 9.07 | 1.80 |
| Medium Normal | 236,259 | 2.78 | 2.53 | 5.04 | 7.71 | 9.58 | 13.67 | 2.61 |
| Hard | 148,678 | 3.04 | 2.89 | 6.04 | 9.19 | 11.19 | 15.25 | 2.85 |
| All | 724,339 | 2.21 | 1.69 | 4.06 | 6.81 | 8.76 | 12.94 | 2.20 |

At least a six-point gap appeared in 18.3% of Medium Normal and 25.3% of Hard puzzles. Within comparable set/event/pick/difficulty cells, moving from the other nine deciles to the highest-separation decile moved strong and ordinary expectations from 85.95/83.97 to 85.51/75.52 in Medium Normal and from 78.37/76.29 to 78.50/66.99 in Hard. The gap came mainly from lower expected grades for ordinary drafters. [Breakdown by format, event, pick, and difficulty](selection-study-1975-skill.csv)

Across 602,866 gated decisions in comparable cells, the within-cell correlations of score separation with strongest-card and top-three opportunity percentiles were +0.16 and +0.07. The two opportunity percentiles correlated +0.85. Separation and the initial offer penalty correlated +0.05.

## Daily simulations

The frozen inventory was replayed over 720 consecutive dates per arm and environment. Each completed run kept two Easy picks, one or two Medium Split picks, three or four Medium Normal picks, and one Hard pick. The selector completed every schedule using its strict decision and source repeat rules. All arms used the same dated seeds and release snapshot.

| Daily | Selector | Strongest top 10% / 5% / 1% | Top three top 10% / 5% / 1% | Mean strength, strongest / top three |
| --- | --- | --- | --- | --- |
| Main | Neutral | 15.51% / 8.26% / 2.20% | 13.82% / 7.42% / 2.05% | 3.34 / 2.03 |
| Main | Offer only | 13.62% / 7.18% / 2.15% | 11.95% / 6.61% / 1.89% | 3.26 / 1.98 |
| Main | Skill only | 15.41% / 8.61% / 2.27% | 13.98% / 7.84% / 2.15% | 3.33 / 2.03 |
| Main | Combined | 13.76% / 7.50% / 2.10% | 12.24% / 6.16% / 1.74% | 3.26 / 1.98 |
| Main | Milder offer only | 14.23% / 7.39% / 2.13% | 12.86% / 7.07% / 1.75% | 3.28 / 2.00 |
| Latest Set | Neutral | 15.58% / 8.73% / 2.51% | 14.94% / 8.55% / 2.44% | 3.42 / 2.15 |
| Latest Set | Offer only | 12.54% / 7.14% / 1.83% | 11.64% / 6.64% / 1.99% | 3.33 / 2.09 |
| Latest Set | Skill only | 15.58% / 8.78% / 2.48% | 14.94% / 8.68% / 2.34% | 3.45 / 2.16 |
| Latest Set | Combined | 13.77% / 7.76% / 2.27% | 12.56% / 7.22% / 2.22% | 3.39 / 2.12 |
| Latest Set | Milder offer only | 14.09% / 7.99% / 2.12% | 13.33% / 7.21% / 1.90% | 3.40 / 2.13 |

| Daily | Selector | Expected grade, strong / ordinary | Expected run, strong / ordinary | Mean gap, actual / Map B only | Gap by slot, Easy / Split / Normal / Hard |
| --- | --- | --- | --- | --- | --- |
| Main | Neutral | 87.80 / 85.73 | 702.42 / 685.87 | 2.07 / 2.03 | 1.30 / 1.54 / 2.70 / 2.14 |
| Main | Offer only | 87.67 / 85.64 | 701.34 / 685.13 | 2.03 / 2.00 | 1.41 / 1.51 / 2.56 / 2.14 |
| Main | Skill only | 87.76 / 85.44 | 702.07 / 683.55 | 2.32 / 2.27 | 1.32 / 1.54 / 3.18 / 2.37 |
| Main | Combined | 87.69 / 85.38 | 701.52 / 683.02 | 2.31 / 2.26 | 1.37 / 1.45 / 3.12 / 2.61 |
| Main | Milder offer only | 87.83 / 85.88 | 702.68 / 687.06 | 1.95 / 1.94 | 1.35 / 1.35 / 2.52 / 2.05 |
| Latest Set | Neutral | 86.65 / 84.76 | 693.21 / 678.09 | 1.89 / 1.84 | 1.15 / 1.36 / 2.56 / 1.78 |
| Latest Set | Offer only | 86.64 / 84.80 | 693.16 / 678.37 | 1.85 / 1.82 | 1.05 / 1.41 / 2.51 / 1.80 |
| Latest Set | Skill only | 86.69 / 84.50 | 693.54 / 675.99 | 2.19 / 2.14 | 1.06 / 1.40 / 3.16 / 2.23 |
| Latest Set | Combined | 86.63 / 84.55 | 693.05 / 676.39 | 2.08 / 2.02 | 1.05 / 1.25 / 3.00 / 2.18 |
| Latest Set | Milder offer only | 86.63 / 84.75 | 693.02 / 678.00 | 1.88 / 1.85 | 1.11 / 1.31 / 2.58 / 1.79 |

| Daily | Selector | Below 50, strong / ordinary | Below 25, strong / ordinary | Runs with two below 50, strong / ordinary | Trophy findability |
| --- | --- | --- | --- | --- | --- |
| Main | Neutral | 11.97% / 14.42% | 6.15% / 8.00% | 24.43% / 32.39% | 72.13% |
| Main | Offer only | 12.02% / 14.41% | 6.14% / 8.01% | 24.62% / 32.38% | 71.82% |
| Main | Skill only | 11.98% / 14.74% | 6.11% / 8.17% | 24.47% / 33.46% | 72.12% |
| Main | Combined | 12.08% / 14.83% | 6.15% / 8.20% | 24.77% / 33.72% | 71.98% |
| Main | Milder offer only | 11.88% / 14.21% | 6.04% / 7.83% | 24.17% / 31.72% | 72.10% |
| Latest Set | Neutral | 13.01% / 15.24% | 6.42% / 8.08% | 27.80% / 35.07% | 70.31% |
| Latest Set | Offer only | 13.04% / 15.23% | 6.47% / 8.09% | 27.90% / 35.05% | 70.17% |
| Latest Set | Skill only | 13.11% / 15.68% | 6.51% / 8.38% | 28.11% / 36.52% | 70.41% |
| Latest Set | Combined | 13.17% / 15.60% | 6.52% / 8.28% | 28.33% / 36.25% | 70.43% |
| Latest Set | Milder offer only | 13.08% / 15.29% | 6.34% / 7.99% | 28.01% / 35.23% | 70.25% |

| Daily | Selector | Distinct answer / offered cards | Top ten share, answer / offered | Mean available candidates | Empty gated attempts |
| --- | --- | --- | --- | --- | --- |
| Main | Neutral | 1,230 / 3,796 | 7.26% / 3.10% | 398.52 | 4 |
| Main | Offer only | 1,258 / 3,784 | 7.05% / 3.11% | 398.74 | 9 |
| Main | Skill only | 1,233 / 3,806 | 7.52% / 3.17% | 398.92 | 4 |
| Main | Combined | 1,255 / 3,802 | 7.24% / 3.14% | 398.78 | 12 |
| Main | Milder offer only | 1,238 / 3,797 | 7.15% / 3.10% | 398.94 | 8 |
| Latest Set | Neutral | 214 / 295 | 18.89% / 9.27% | 165.20 | 33 |
| Latest Set | Offer only | 214 / 293 | 18.77% / 9.41% | 165.15 | 24 |
| Latest Set | Skill only | 214 / 295 | 19.95% / 9.34% | 165.10 | 23 |
| Latest Set | Combined | 215 / 295 | 19.34% / 9.41% | 165.37 | 36 |
| Latest Set | Milder offer only | 219 / 295 | 18.75% / 9.47% | 165.32 | 39 |

An empty gated attempt can trigger an existing clear-Easy retry inside the same round. Across all arms, the simulations recorded zero ungated band draws, zero difficulty-slot substitutions, zero source or decision repeat relaxations, and zero unavailable runs. Diversity counts use the distinct set and card pair. The run score is the sum of eight grades, out of 800.

## Interpretation of the Daily experiments

The milder experimental offer arm used weights of 0.75–1.00. It estimated excess within each set, event, pick and difficulty slot. An offer measure was used where the reference had at least 500 measured packs, the gated cell had at least 100 measured puzzles, and its upper-decile share was at least 12%. With upper-decile share `s` and fractional top-decile membership `t`, the per-measure discount was `t × (1 − max(0.50, 0.10 / s))`. The weight subtracted half the larger discount from 1. Incomplete strength coverage and fallback draws received weight 1.

This arm reduced strongest-card top-decile exposure by 1.29 percentage points in Main and 1.49 points in Latest. The paired block intervals for the reductions were 0.19–2.44 and 0.46–2.47 points. Main Hard exposure moved from 12.43% to 10.03%. The initial wider correction reduced it to 7.93%. Strong and ordinary expected pick grades moved by +0.03 and +0.15 in Main and by −0.02 and −0.01 in Latest. These measurements describe the effect on premium-card exposure and expected scores under the simulated schedules.

Skill weighting increased the gap by roughly a quarter point in Main and three tenths in Latest. Ordinary expectations fell about 0.29 and 0.26 points, respectively. The share of ordinary runs with at least two grades below 50 rose from 32.39% to 33.46% in Main and from 35.07% to 36.52% in Latest. The strongest and top-three offer exposure barely moved. Combining weights retained the ordinary-score cost and gave no consistent offer advantage over offer weighting alone.

No experimental selection policy was activated.

## Measured processing costs

The archive pass read 5.59 GB compressed. Median measured scan time was 43 seconds per set/event, with 4,007 seconds summed across the 52 parallel tasks. The read-only Daily inventory export took 15 minutes. Frozen-cohort scoring took 6–169 seconds per format once its features were ready, with a median of 87 seconds. Recovering the 24 remaining legacy feature tables was a one-time step of about 29.5 runner-hours, or 2 hours 54 minutes elapsed with parallel jobs. The four-arm schedule replay took 98 seconds. All research runs used standard hosted runners for the public repository. [GitHub Actions billing](https://docs.github.com/en/actions/concepts/billing-and-usage)

The [scoring-only FRA check](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47531766349) reproduced all 11,145 full-table cohort score records exactly. Its reconstruction step took 16.1 minutes, compared with 15.1 minutes originally. Archive and feature recovery dominated time.

An offer-only implementation needs one stored weight per eligible puzzle, about 2.9 MB of raw four-byte numeric values for this inventory, plus normal row or index overhead. Daily generation would read that value inside the existing candidate draw. Pack scans and percentile calculations belong to ingestion or refresh. The experimental offer weights require no ongoing cohort replay.

The [card availability diagnostic](selection-study-1975-availability.csv) retains the largest measured availability shifts by set, event and pick above the sample threshold. The offer weight uses pack-level measures.
