# Daily selection review, round three

December 9, 2026

The [development review](FINAL-DEVELOPMENT-REVIEW.md) tests the subsequent independent review comments against the same archive and the combined candidate.

Keep the combined selector in development. Carry forward the 95% Easy ceiling with a Medium Regular miss-grade ceiling of 65 as the lead difficulty challenger. Keep the 97.5% raw V7 cap and allow difficulty slots to move before relaxing the cap. D24 passed a separate development run using the current selector.

## Difficulty

The table measures actual answers from archived puzzles. The first cohort uses the existing model recipe refit on data before November 18 and evaluates previously unseen sources through December 5. It covers 320 puzzle-by-environment observations and 25,866 answers. The second cohort uses the released fit after its training cutoff. December 6–8 covers 72 observations and 4,980 answers. The partial December 9 sensitivity expands this to 96 observations and 5,842 answers. These comparisons relabel played puzzles. They cannot establish the realized difficulty of every unplayed candidate a new selector would schedule.

Each pair gives the Easy minus Medium Regular gap in actual trophy-match percentage points and actual average grade points. The ceiling is a **predicted** trophy-match limit for Easy. All challengers keep Medium Regular strictly below 65% predicted trophy match and use the same **raw V7** screen of 97.5%. The grade settings are Easy at least 80 and Medium Regular 75–89 unless indicated.

| Difficulty rule | Nov 18–Dec 5 | Dec 6–8 | Dec 6–9, partial | Ordinary slot-fallback Dailies |
| --- | ---: | ---: | ---: | ---: |
| Current | 16.3 pp / 3.83 | 19.8 pp / 7.59 | 25.2 pp / 10.51 | 0 |
| Easy 65–85% | 19.7 pp / 0.82 | 21.6 pp / 7.63 | 19.6 pp / 5.45 | 0 |
| Easy 65–90% | 20.5 pp / 1.07 | 22.2 pp / 7.76 | 23.1 pp / 6.80 | 0 |
| Easy 65–95% | 22.0 pp / 2.08 | 23.5 pp / 8.33 | 24.3 pp / 7.39 | 0 |
| 95% ceiling, Medium grade at most 85 | 20.9 pp / 3.60 | 23.5 pp / 8.33 | 24.5 pp / 8.11 | 0 |
| 95% ceiling, Medium miss grade at most 65 | 20.3 pp / 4.47 | 23.5 pp / 8.33 | 22.4 pp / 7.68 | 0 |
| 95% ceiling, Easy grade at least 84, Medium grade at most 85 | 27.8 pp / 8.24 | 24.9 pp / 10.00 | 29.3 pp / 11.22 | 32 |

The boundary removed 28 of the 59 old Medium Regular observations in the first cohort and admitted zero new ones. The remaining 31 were harder to match (57.9% versus 71.7%) and averaged **57.5 on misses** versus **26.1** for the removed group. Their overall mean grade rose from 79.1 for the removed group to 82.2 for the retained group. The miss-grade difference also appeared on December 6–8 (50.4 versus 34.4). This helps explain why moving the match boundary alone made Medium more forgiving. The miss-grade challenger limits the model's expected grade conditional on a miss.

### Outcomes by environment and category

The source-disjoint cohort gives the following actual outcomes for the lead challenger. Each outcome shows trophy-match rate, average grade, and number of observations. The [full category comparison](ROUND-3-ACTUAL.csv) covers every environment, each historical cohort, and all tested grade boundaries. Medium Split and Hard stay separate. Match and grade averages weight each observation equally. The CSV miss-grade column weights actual misses, and blank cells indicate an unavailable measurement.

| Environment | Current Easy | Current Medium Regular | Challenger Easy | Challenger Medium Regular |
| --- | ---: | ---: | ---: | ---: |
| Main | 80.7% / 83.26 / 11 | 63.6% / 76.63 / 15 | 74.8% / 79.73 / 18 | 55.0% / 76.83 / 5 |
| Latest Set | 80.4% / 84.96 / 26 | 64.3% / 81.93 / 26 | 82.1% / 86.32 / 37 | 55.0% / 78.40 / 7 |
| Powered Cube | 81.8% / 85.11 / 7 | 65.4% / 82.41 / 18 | 81.2% / 84.81 / 10 | 64.3% / 81.83 / 12 |

The lead challenger improves both pooled gaps through December 5, with clustered 95% intervals of −2.9 to +11.0 percentage points for the match-gap change and −3.21 to +4.72 points for the grade-gap change. Main's grade gap drops from 6.63 to 2.90 points. The challenger also trails the current pooled gaps through partial December 9. The highest pooled grade floors can make Easy score below Medium in the earlier Cube cohort. An exploratory Easy grade floor of 82 with the Medium miss-grade ceiling improved pooled gaps to 23.8 pp and 6.69 points in the earlier cohort, with two ordinary slot-fallback Dailies. It also reversed Cube's grade gap by 0.21 points and increased Easy picks at or above 95% raw V7 support from 394 to 553. Keep the Easy grade floor at 80 in the lead challenger.

The three ceilings all filled 705 ordinary Dailies with two Easy picks each. At ceilings of 85%, 90% and 95%, the replay found 91, 79 and 81 Easy picks with two plausible alternatives and 340, 390 and 404 Easy picks at or above 95% raw V7 support. These are useful trade-offs for eligibility. A single measurable choice pattern would miss fixing, curve, synergy and staying-open decisions. Keep the bounded preference and allow untagged choices to compete as in the guarded D24 proposal.

## Scarcity

The replay compares the same content rules while changing cap behavior. Soft penalties retain the original draw weights, including the discount for high raw support, with the hard cap removed. The shortage arms first cap raw V7 below 97.5%, then admit candidates below 99%, then remove that screen if still needed. At a broader tier the draw prefers candidates from the lowest available cap tier in a given pool. Set allocation, candidate eligibility and repeat rules still apply.

The severe case retains 20% of the available source drafts, forces both optional Main set slots into the two smallest older-set inventories, and keeps full source and decision exclusions. It spans 414 attempts across the two inventory snapshots and all three environments. Ordinary supply spans 705 attempts. The other stress cases retained all source drafts or 50%, with the same forced allocation.

| Raw V7 rule | Ordinary picks ≥97.5% | Severe unfilled Dailies | Severe slot-fallback Dailies | Severe picks ≥97.5% |
| --- | ---: | ---: | ---: | ---: |
| Fixed 97.5% | 0 | 27 | 123 | 0 |
| Fixed 99% | 309 | 23 | 101 | 201 |
| Soft penalties | 383 | 21 | 100 | 250 |
| Progressive, existing slot fallbacks first | 0 | 27 | 123 | 0 |
| Progressive, exact slots at 99% before slot fallbacks, emergency last | 0 | 21 | 102 | 52 |
| Progressive, move the difficulty slots first | 0 | 18 | 97 | 0 |

All policies filled ordinary supply. The progressive variants used no relaxation with either ordinary inventory, full forced inventory, or 50% forced inventory. At 50% all arms had two unfilled Dailies under strict source and decision exclusions.

In the severe case, the emergency-last variant used the 99% tier on 32 Dailies. All 32 could have filled at 97.5% through a permitted slot fallback on that same day's history. The variant ended with six fewer unfilled Dailies because the rolling histories diverged. No same-history result establishes that relaxation was necessary to fill a valid Daily. Trying the emergency tier before slot fallback produced identical results on these snapshots. A separate fixture confirms the emergency tier works when the ordinary and 99% pools are exhausted and an allowed slot fallback is unavailable. The fixture also confirms that the emergency candidate remains ineligible when it repeats an excluded decision.

**Move the difficulty slots first.** Treat the usual placements as preferences. At the same cap, try moving an Easy pick within the early rounds or the Hard pick within the late rounds before substituting a different difficulty. This preserves the intended mix when a different placement fits. The replay used a bounded search of nearby positions and kept the existing substitutions available.

The flexible policy filled the two shortfalls at 50% inventory. With 20% inventory and strict repeats, it moved slots on 48 Dailies. It left 18 shortfalls, all in Latest Set, compared with 27 at the fixed cap. Of the Dailies it filled, 32 had fewer than two Easy picks compared with 45 at the fixed cap. Every completed Daily kept a Hard puzzle. At ordinary supply all 705 Dailies filled with the originally drawn placements and no cap relaxation.

With the worker's existing outer repeat fallback enabled, flexible placement filled **414 of 414** severe-stress Dailies at the 97.5% cap. It used an existing repeat fallback on 22 Dailies. Fixed 97.5% filled 413 and used a repeat fallback on 27. The earlier exact-slot-first version filled 413 and used one on 24. Keep the order **97.5% with flexible placement and allowed substitutions → 99% only if the slate still cannot fill → emergency cap removal**. Repeat checks remain in force at each cap tier. The existing outer repeat fallback is a separate policy.

## Scheduled-worker D24

The development test uses the current worker's selector, then uses the original D24 objective on a bounded set of alternatives for the same set, pick number and served slot. It uses zero experimental content thresholds. The seed slate and at most 32 prefetched alternatives per round define this prototype's balance reference. It therefore tests the scheduled integration with a smaller reference than the full offline replay. Every final selection still passes the live eligibility and serving revision checks. If prefetch fails or an optimized puzzle fails live validation, the worker uses the seed slate after rechecking its eligibility.

Native development reads accepted the December 10 baseline and D24 slates independently in Main, Latest Set and Powered Cube. All six slates had eight distinct source drafts and used the strict repeat tier. Each optimized slate used one extra native query for up to 256 alternatives and scored 24 slates including its starting point. The dry run verified the revision check and saved and reread each schedule through the virtual store. It did not exercise the live publication lock or measure deployed cron latency.

| Environment | Accepted D24 replacements | Starting → ending balance error | Extra query, database execution |
| --- | ---: | ---: | ---: |
| Main | 10 | 0.652 → 0.228 | 13.4 ms |
| Latest Set | 4 | 0.130 → 0.082 | 8.6 ms |
| Powered Cube | 11 | 3.012 → 0.220 | 12.9 ms |

Balance error is the objective the optimizer improved. The worker run establishes the execution path and its query bounds. The content replay provides the separate evidence about puzzle selection.

## Reproduction

- Historical comparison. Run `node research/daily-content-replay/realized-difficulty.mjs "$PANEL" "$CALENDAR"` using the same frozen private panel and calendar as the independent review. The named challengers are in [difficulty-challengers.mjs](difficulty-challengers.mjs).
- Inventory comparison. Use the two frozen inventories and their original replay starts and seed counts (23 days × five seeds and 24 days × five seeds). Choose the cap arms `content-first,content-cap-99,content-uncapped,progressive-cap-first,progressive-emergency-last,progressive-slots-first,progressive-float-first`. The replay accepts retained source fraction, `thin-main`, and `strict-repeats` after the arm list. The stress runs use three seeds per snapshot.
- Worker acceptance. Run `node scripts/packone-d24-worker-check.mjs YYYY-MM-DD` against a read-only development connection with complete same-day prediction batches. The script drives the actual scheduled builder, checks its revision guard and substitutes a virtual schedule store for publication.
