# Pack One Daily selection research

Issue [#1975](https://github.com/killjoy00/mtg-ev-analyzer/issues/1975) evaluates puzzle selection under the frozen V7 grading and eligibility rules. The study uses 17Lands archives and a read-only snapshot of the 27 active regular formats. It uses no Pack One player data. Powered Cube is outside the study.

## Reproduction

1. Run `scripts/pool_aware_v7_offer_study.py --set SET --event EVENT --archive ARCHIVE --include-reference --output RESULT` for each studied set and event. Use the corresponding [17Lands draft archive](https://www.17lands.com/public_datasets) and checked-in card strength table. Keep the output reference counts with the study inputs.
2. Run the branch study workflow to export the active V7 inventory and reconstruct the original features for the frozen shipped fits. The [pilot run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47485616941) generated the reference inventory and the three pilot fit replays. The [expansion run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47530478473) replays the other 24. The encrypted files contain puzzle identities and stay private. Keep a single inventory snapshot for the four arms.
3. Run `scripts/prepare_v7_selection_simulation.py` with the decrypted inventory, archive reports, and cohort scores. It joins by set, event, source and pick and verifies the same candidate names, trophy answer, and strong probabilities in the active V7 payload. It also computes all weights in advance.
4. Run `node scripts/simulate-v7-selection-study.mjs PREPARED SIMULATION 2026-12-05 720`. The simulator calls the actual Daily selector. Its inventory adapter serves the same pools and keeps the existing set plans, exact pick positions, clear-Easy eligibility, source exclusions, and recent-repeat fallback order. Main runs before Latest each day. The four arms use the same dates, seeds, and release snapshot.
5. Run `scripts/summarize_v7_selection_holdout.py` on the existing V7 acceptance artifacts, then `scripts/report_v7_selection_study.py` to produce the aggregate analysis. The report uses shared set-and-pick groups for the observed comparison and resamples paired simulation days in 28-day blocks.

## Measures

Opportunity is the strongest rated choice or the mean of the three strongest distinct rated choices. The existing smoothed game-in-hand win-rate table supplies strength points. The 17Lands strong-player cohort uses at least 100 prior games and the uncapped top 15% win-rate cutoff, with Pack One's 60% floor. Premier trophies have seven wins and at most two losses. Traditional trophies are 3–0. Pack opportunity percentiles use the qualified strong-player population for the same set, event, and pick. Fractional handling of threshold ties gives exact 10%, 5%, and 1% reference tails. Individual card availability is descriptive and requires at least 30 trophy packs with and without the card.

For discrimination, the scorer reads the frozen fit with the existing source-fold isolation. It explicitly evaluates the ordinary cohort, then applies the strong-only card and color terms to obtain strong probabilities. Both distributions share the learned synergy, other context, calibration and one stored Map B grading vector with the historical trophy pick worth 100. The secondary measure applies Map B to every card. The observed check uses actual choices from the existing V7 validation bank and grades every card with Map B.

The simulations measure expected grades and risks under these cohort choice distributions. The estimate of a run with two or more scores below 50 treats choices as independent conditional on its scheduled puzzles. The observed comparison is at the set-and-pick level. Neither the simulation nor the observed check measures drafting improvement after playing the game.

The existing V7 acceptance artifacts provided 2,409,008 actual choices across 27 formats. In 208 of 213 comparable set-and-pick cells, the strong cohort's observed average Map B grade was higher. The equal-cell mean gap was 2.11 points. The predicted and observed gaps averaged 2.15 and 2.20 points in the 24 cells with frozen pilot comparisons, with an across-cell correlation of 0.47.

## Experimental weights

- Neutral uses the current uniform choice within the resolved eligible pool.
- Offer-only uses the larger of the two top-decile corrections as one discount. A reference stratum needs 500 measured offers and a gated candidate stratum needs 100 measured offers. For a gated tail share of at least 12%, the full top-decile weight is the larger of 0.50 and 0.10 divided by the gated tail share. Fractional tail ties receive a proportional discount. The remaining offers receive weight 1.
- Skill-only gives Medium Normal and Hard weight 1 at or below the greater of zero and the set/slot median gap, rising linearly to 1.50 at the 95th percentile. A set/slot needs at least 100 matched eligible decisions. Easy and Medium Split have weight 1.
- Combined multiplies the offer and skill weights. Existing fallback draws run neutrally. All weights are positive and do not change the eligible pools.

The single offer sensitivity estimates excess within each difficulty slot and halves the original discount. It uses a 0.75–1.00 range and keeps the same minimum evidence counts. This checks the risk of reducing exceptional offers in slots that the neutral policy already exposes less often.

## Ingestion

If adopted, compute the features during the existing per-format ingestion and `score-puzzle-selection.mjs` refresh. Read the Pack 1 offer reference while the draft archive is open and keep one reference distribution per event and pick. Join the result to the active source snapshot and version the weights by both strength-table digest and scoring-model or fit digest. A separate feature-version record can use an absent or stale weight as 1 without changing existing feature readiness.

The checked-in V7 new-set preparation emits a versioned cross-format starting configuration and optionally a later local fit. The starting configuration lacks an authenticated pair of frozen J-H cohort predictions. Under the documented V7 ingestion path, selection would use neutral weights while the inputs accumulate. The existing configuration self-test and the study's missing-input contract both passed. Attaching a research weight to a new set does not require a different grading or publication gate.

The December 4 source revision still documents the new-set configuration hook as offline. Its general-purpose `current_model_version()` also resolves the (v11) parent to the legacy V4 constructor. The study verified the configuration and neutral-weight contracts in that revision. A live new-set J-H ingestion check is outside what the checked-in path currently supports.

## Opportunity results and pilot selection results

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

The four-arm pilot has field-matched cohort evidence for all active FRA, HOB and SNC decisions, or 57,451 of the 724,339 eligible decisions. Latest Set draws all eight picks from FRA in this snapshot, so the pilot's Latest skill simulation has full coverage. Main skill weights were neutral in other formats during the pilot. The standalone offer estimates already use the entire serving corpus and have no dependency on the remaining cohort work.

| Selector | Main top-decile strongest / top-three | Latest top-decile strongest / top-three | Main strong expected grade | Latest strong expected grade |
| --- | ---: | ---: | ---: | ---: |
| Neutral | 15.51% / 13.82% | 15.58% / 14.94% | 87.80 | 86.65 |
| Offer only, initial | 13.61% / 11.92% | 12.54% / 11.64% | 87.68 | 86.64 |
| Skill only, pilot coverage | 15.40% / 13.69% | 15.58% / 14.94% | 87.80 | 86.69 |
| Combined, pilot coverage | 13.50% / 11.97% | 13.77% / 12.56% | 87.71 | 86.63 |
| Offer only, milder slot-specific setting | 14.23% / 12.86% | 14.09% / 13.33% | 87.83 | 86.63 |

The milder offer correction moved expected trophy findability from 72.13% to 72.10% in Main and from 70.31% to 70.25% in Latest. It moved the modeled share of Main runs with two or more grades below 50 from 24.43% to 24.17% and Latest from 27.80% to 28.01%. All five trial arms completed all 720 schedules in each environment with the strict decision/source repeat tier and the requested difficulty slots. The milder offer correction increased answer-card diversity from 1,230 to 1,239 distinct set/card pairs in Main and from 214 to 219 in Latest.

In the full-coverage Latest pilot, skill weighting moved strong/ordinary expected grades from 86.65/84.76 to 86.69/84.50. The expected gap rose from 1.89 to 2.19. The changes were concentrated in Medium Normal and Hard. The estimated ordinary-drafter rate of two or more grades below 50 rose from 35.07% to 36.52%. The strongest and top-three top-decile shares were effectively flat.

The milder offer setting moved Latest ordinary expected grade from 84.76 to 84.75. Its modeled rate of at least two grades below 50 moved from 35.07% to 35.23%. The paired 28-day block intervals for strongest-card top-decile exposure were a decrease of 0.26–2.43 percentage points in Main and 0.39–2.51 points in Latest.

Across the 47,081 gated pilot decisions in set/event/pick/difficulty cells with at least 30 decisions, the within-cell correlations of score separation with strongest-card and top-three opportunity percentile were +0.16 and +0.06. The two opportunity percentiles correlated +0.85. Separation and the initial offer penalty correlated +0.06. The pilot therefore supports a single offer penalty and gives little reason to expect weighting by discrimination to solve the exposure problem.

## Measured processing costs

The archive pass read 5.59 GB compressed. Median measured scan time was 43 seconds per set/event, with 4,007 seconds summed across the 52 parallel tasks. The read-only inventory export took 15 minutes. The three cohort scoring passes took 13, 21 and 66 seconds after reconstructing their original feature tables. Reconstructing those tables took approximately 15, 16 and 48 minutes. It was a one-time research cost. The existing ingestion and refresh steps can compute any approved weights alongside the features they already build. The four-arm schedule replay took 92 seconds on the fixed inventory. All research runs used standard hosted runners for the public repository. [GitHub Actions billing](https://docs.github.com/en/actions/concepts/billing-and-usage)

An offer-only implementation needs one stored weight per eligible puzzle, about 2.9 MB of raw four-byte numeric values for this inventory. Daily generation would read that value inside the existing candidate draw. The pack scan, percentile calculation, and cohort inference all belong to ingestion or refresh.

The [scoring-only FRA check](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47531766349) reproduced all 11,145 full-table cohort score records exactly. Its reconstruction step took 16.1 minutes versus 15.1 minutes originally. The archive and feature recovery remains the dominant one-time research cost.
