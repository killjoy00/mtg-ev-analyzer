# Daily selection development review

December 9, 2026

The independent review proposed a lead difficulty candidate, flexible placement before cap relaxation, continued heterogeneous puzzle preferences, and publication acceptance. This review tests those recommendations. Production activation remains on hold.

## Main's realized difficulty

Use the existing historical archive and the same source-disjoint cohort as [round three](ROUND-3.md). The candidate uses 65–95% predicted trophy match and an expected grade of at least 80 for Easy. Medium Regular uses 40% to below 65%, an expected grade of 75–89 and an expected miss grade at most 65. The ordinary raw V7 support screen remains below 97.5% for all categories. These settings are a single candidate for comparison.

| Main, November 18–December 5 | Puzzle observations | Actual trophy match | Actual mean grade |
| --- | ---: | ---: | ---: |
| Easy retained | 7 | 75.0% | 78.8 |
| Easy added | 11 | 74.7% | 80.3 |
| Easy removed | 4 | 90.6% | 91.1 |
| Medium Regular retained | 5 | 55.0% | 76.8 |
| Medium Regular removed | 10 | 68.0% | 76.5 |

All four removed Easy puzzles hit the raw V7 cap. Zero exceeded the candidate's calibrated 95% ceiling. The five retained Medium Regular puzzles were less often matched and had essentially the same grade as the ten excluded cases. The proposed labels produced zero trophy-match inversions and one grade inversion over three same-day Easy–Medium pairings. The current labels had four and five respectively over eight pairings. The compared pairs change with the labels, and the sample is small. The later released-fit slice contains only two same-day pairings through December 8 for the candidate. Keep the same lead candidate across environments. Seek a reasonable realized progression through the Daily without making the grade gap an optimization target.

## Scarcity and repeat ordering

The earlier slot-float replay isolated scarcity under the previous difficulty rules. This pass combines the lead difficulty candidate, capped content preferences, guarded D24, and flexible placement. The first successful original placement still wins. At a given cap stage the selector can move an Easy among the early rounds or a Hard among the late rounds before accepting an allowed difficulty substitution. Each D24 swap stays in the selected cap tier or below it.

| Inventory and repeat rules | Filled | Floated | Allowed slot substitutions used | Cap relaxations |
| --- | ---: | ---: | ---: | ---: |
| Ordinary, strict repeats | 705 / 705 | 0 | 0 | 0 |
| Half supply, forced sparse sets, strict repeats | 414 / 414 | 15 | 14 | 0 |
| One-fifth supply, forced sparse sets, strict repeats | 392 / 414 | 43 | 98 | 0 |
| One-fifth supply, forced sparse sets, existing repeat fallback | 414 / 414 | 45 | 101 | 0 |

The full stress case used the existing repeat fallback on 25 Dailies, all in Latest Set. A total of 37 of the 414 Dailies served fewer than two Easy puzzles. Every completed Daily retained a Hard puzzle. The retained source drafts and history roll forward independently in each arm. Compare totals as replay outcomes rather than single-day counterfactuals.

The current candidate tries all permitted slot placements and cap tiers while applying the strict source and decision exclusions. If no slate fills, it repeats the same sequence with the source window relaxed, then with the decision window relaxed. A fixture confirms that a 99%-tier candidate can win while retaining strict repeat exclusions even if a candidate below 97.5% could be obtained by relaxing the source window. The stress run never needed to make that trade-off. The result supports flexible placement before cap relaxation. The choice between the cap and repeat protections at the point of shortage remains a separate product decision.

## Puzzle quality

Keep the recognized-choice preference bounded and unknown contexts eligible. The optimizer's seven-day guard rejects a replacement that would introduce a recent repeat in place of a fresh answer. This safeguard permits repeats already present in the starting slate. Across 705 ordinary Dailies, the combined candidate produced 338 recognized strength-versus-fit choices and 802 answer repeats. The earlier original D24 control produced 89 and 1,320. The earlier guarded content and D24 combination produced 331 and 788. These counters measure recognizable trade-offs and answer variety. They cannot fully measure fixing, curve, synergy, or staying open.

The native card comparison showed mixed changes in the strongest alternative's raw support. In a Main Medium Regular swap it rose from 55.1% to 63.0% of the trophy card's support. In a Latest Easy swap it dropped from 6.5% to 2.9%. In a Cube Medium Split swap the leading alternative remained credible, at 75.7% of trophy-card support. These are real pack comparisons within the candidate's starting and optimized slates. Some Easy picks still have very clear favorites after optimization. Treat alternative support as a diagnostic alongside the pack context. A universal minimum would disadvantage viable decision types the available features cannot identify.

## Scheduled-worker acceptance

The [development harness](scheduled-review.mjs) injects the experimental selector into the existing scheduled builder and runs the same ordering and guarded publication SQL as the worker. It constructs D24's full reference from the frozen development inventory. The full reference replaces the smaller sample used for the previous worker dry run. The harness uses the live repeat history and revalidates every selected source, forecast, raw rating, answer card and band before allowing publication. It leaves the deployed worker configuration alone.

The native development copy published three eight-puzzle Dailies on December 11. All 24 source drafts were distinct across environments, all selections used the strict repeat tier and all were below the normal cap. PostgreSQL rejected stale-revision attempts and suppressed duplicate inserts for each environment. A second worker run with the candidate path disabled reread the three stored schedules without generating replacements. The current selector then generated and published a fresh Main Daily for December 12.

| Environment | D24 proposals scored, including seed | Starting → ending balance error | Final replacements |
| --- | ---: | ---: | ---: |
| Main | 24 | 0.264 → 0.071 | 4 |
| Latest Set | 22 | 0.137 → 0.065 | 3 |
| Powered Cube | 24 | 0.367 → 0.048 | 5 |

The full reference and the content preference change the optimization target relative to the previous worker dry run. Compare error before and after within the same slate. The initial index and full reference took 1.7 seconds to load in the development process.

After suspending the isolated database, a fresh process loaded the full reference in 1.9 seconds and published another Main Daily with the same guard. The database server start time confirmed a restart. The precomputed prediction batches remained available. Two repeated validation queries took 142–146 milliseconds of database execution time after the scheduler had read its inputs. Total scheduler time in this run was 82 seconds through a remote query bridge. This includes connector round trips and cannot estimate deployed worker latency. The guarded insert executed on the real database. In the separate contention probe, the second connection arrived after the first released its lock. Deployed cache-loading latency and a concurrent revision-change test remain open.

## Reproduction

- Run the frozen historical comparison in [realized-difficulty.mjs](realized-difficulty.mjs) with the existing archived panel and calendar. The `mainReview` output lists the retained, added and removed groups for each cohort.
- Replay the `reviewed-candidate` arm on the same two exports and dates in the [round-three review](ROUND-3.md). Compare ordinary inventory and whole-source depletion with the strict-repeat and existing-repeat modes.
- Run `scheduledReview(query, directory, day)` from [scheduled-review.mjs](scheduled-review.mjs) with a query adapter pointed at an isolated writable development copy. The date must be unpublished in that copy and must match the frozen export's prediction batches. The baseline option runs the current player selector. The CLI accepts line-delimited SQL requests and replies through an external development-only adapter. Keep the frozen inventory, returned card pairs and database connection details private.
