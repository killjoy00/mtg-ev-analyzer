# Pack One Daily selection independent review

December 9, 2026

The [third-round review](ROUND-3.md) follows up on the Easy ceiling, Medium forgiveness, and the order of scarcity fallbacks.

**Decision for review.** Continue evaluating the original D24 control and the content rules as distinct changes. The revised buckets show a plausible improvement in realized trophy-match separation. Improvement in both difficulty outcomes remains unconfirmed, and the 97.5% hard screen causes failures in depleted inventory. Treat the combined variant as a development candidate.

## Isolate the content rules

Each arm generated 705 complete Dailies across the Star Trek and preceding Reality Fracture inventory snapshots. The original D24 control uses the original difficulty-balance objective and slot-fallback priority, retains the existing draw and clear-Easy rules, and applies no content or seven-day answer-card bonus. This comparison uses the shared seeded planner and equally weighted complete inventory groups instead of the original research's sampled reference groups.

| Selector | Strength-versus-fit picks | Easy picks with two plausible options | Answer-card repeats within seven days |
| --- | ---: | ---: | ---: |
| Current | 89 | 18 of 1,410 | 1,355 |
| Current + original D24 | 89 | 20 of 1,410 | 1,320 |
| New content rules | 195 | 79 of 1,410 | 1,232 |
| New content rules + original D24 | 161 | 51 of 1,410 | 1,261 |
| New content rules + guarded D24, original evidence preference | 380 | 138 of 1,410 | 753 |
| New content rules + guarded D24, unknown reasons eligible for swaps | 331 | 144 of 1,410 | 788 |

The increase from 89 to 161 isolates the effect of the content changes with the original optimizer held fixed. The original D24 also reduced the count of tagged picks within the content-ranked slates, from 195 to 161. Keep the original D24 control in further reviews because a composition objective can work against the individual-puzzle preference.

The native read-only audit matched all 572 distinct candidate-and-environment rows from the first seven replay dates across the content-only and neutral-unknown arms, including exact eligibility, predicted values, and the revised boundary.

## Easy and alternatives the selector cannot recognize

The 5.2% result in the earlier replay measures a conservative raw-support rule. It is too sparse to use as a definition of a good Easy. A clear favorite can leave a useful question about staying open, fixing, curve, or synergy. Keep good single-favorite picks eligible without requiring any particular tag or alternative grade.

Use a strict **below 65%** expected trophy-match boundary for Medium Regular. Easy starts at 65% when the expected grade is at least 80. The Medium Regular grade window is 75–89. This removes the artificial gap at 64.9%.

| Easy findability range | Easy picks with two plausible options, content only | Same measure with guarded D24 and neutral unknowns |
| --- | ---: | ---: |
| 65–90% | 79 of 1,410 (5.6%) | 144 of 1,410 (10.2%) |
| 65–85% | 91 of 1,410 (6.5%) | 149 of 1,410 (10.6%) |

The narrower range produces a small gain in the proxy and does not have a convincing realized-difficulty advantage. Keep the 90% upper bound as the reference candidate.

Test a bounded editorial preference. Allow the draw to give extra weight to one recognized contested choice per slate. In D24, cap the bonus for recognized contested choices at one and allow an untagged contested pick to replace a tagged one on a better slate. Leave the independent answer-repeat, difficulty, and source protections in place. Compared with the prior guarded variant, this reduced slates with multiple recognized contested picks from 68 to 15 while retaining a clear increase over the original D24 control. An unrecognized reason receives the ordinary draw weight.

Spot-check coverage with signals held out of the selector. A read-only comparison of 432 matched picks per arm across the two inventories found the following.

| Selector | Early mana commitment contrast | Cheap creature vs. expensive option | Fixing option vs. spell |
| --- | ---: | ---: | ---: |
| Current + original D24 | 20 | 19 | 9 |
| Guarded D24 with neutral unknowns | 29 | 20 | 16 |

These are conservative structural indicators. No sampled payload contained Oracle text. The fixing counter saw a limited set of lands with multiple basic land types, and there is no reliable synergy counter here. Use Pack One's existing guide examples as additional checks and state which kinds of decisions are unmeasured. The sample does not rule out displacement of unrecognized decisions.

## Realized difficulty

Match actual first encounters to the same canonical offered-card set, trophy answer, draft, and pick. Exclude QA and admins. Regrade observed choices with frozen V7 awards. Use these outcomes only to assess difficulty labels. Historical slates are relabeled side by side under the current and proposed classifiers. Cells are equally weighted for gap comparisons. December 9 may still be accumulating answers.

| Cohort | Current actual Easy–Medium match gap | 65–90% Easy, Medium below 65% | 65–85% Easy, Medium below 65% |
| --- | ---: | ---: | ---: |
| Earlier fit, unseen sources Nov 18–Dec 5 (320 cells, 25,866 answers) | 16.3 pp | 20.5 pp | 19.7 pp |
| Released fit, after training Dec 6–8 (72 cells, 4,980 answers) | 19.8 pp | 22.2 pp | 21.6 pp |
| Released fit, after training through Dec 9 (96 cells, 5,842 answers) | 25.2 pp | 23.1 pp | 19.6 pp |

For the earlier model, refit the existing recipe using only data before Nov 18, and exclude every source draft seen in its training period from evaluation. The 65–90% Easy arm reduced same-day trophy-match inversions from 16 of 49 comparisons to 5 of 29 on those later sources. Its grade gap shrank from 3.83 to 1.07 points. The clustered interval for the trophy-gap improvement was −1.3 to +10.2 percentage points, and the corresponding grade-gap interval was −6.53 to +0.91 points. The 65–85% arm's grade gap was 0.82 points in that cohort. Latest was particularly weak on grades. The post-training replay of the released model also gives mixed results. The evidence supports retaining the clean structural boundary as a candidate and requiring independent confirmation before activation.

Have the reviewer report both measured trophy-match and grade separation by environment, including inversions and sample sizes, and reconcile the grade result before promotion. Keep Split separate. Use a pinned source-disjoint archive and a subsequent chronological slice. A few days of pooled played puzzles do not describe all candidate inventory.

## Availability and the hard screen

Force Main's two optional set slots into Khans of Tarkir and Teenage Mutant Ninja Turtles, the two smallest eligible older-set batches on these snapshots. Hold that plan fixed between controls and retain whole source drafts deterministically at 100%, 50%, and 20%. Preserve all production repeat rules and record every fallback and repeat relaxation. Each stress row covers 414 Daily attempts across both snapshots.

| Stress case | 97.5% cap, content only | Same policy with cap disabled | 99% cap, content only |
| --- | ---: | ---: | ---: |
| 50% of sources retained, failed Dailies | 0 | 0 | 0 |
| 50% retained, slot-fallback Dailies | 21 | 20 | 19 |
| 50% retained, draws with fewer than five candidates | 468 | 303 | 361 |
| 20% retained, failed Dailies | 1 | 0 | 0 |
| 20% retained, slot-fallback Dailies | 129 | 102 | 105 |

At full forced supply, all schedules filled. With 20% retained, guarded D24 and neutral unknowns failed two attempts at 97.5% and zero at 99%, with slot-fallback slates falling from 133 to 107. At ordinary supply the 99% version filled all 705 Dailies and served 276 picks with raw findability between 97.5% and 99%. It gives up meaningful screening to protect supply. The harsher tests still show many fallbacks even at 99%. Use the 99% screen as an explicit availability challenger and validate a documented scarcity policy before release.

## Independent acceptance

1. Reproduce the current, original D24, content-only, and combined arms from the frozen snapshots. Report incremental effects separately and verify the production planner and slot priorities.
2. Re-run the side-by-side historical labels and the chronological refit. Decide on difficulty with measured match and grade separation together. Report contrary evidence and limits of the played puzzle sample.
3. Audit low-frequency set allocations, new Latest sets and actual narrow set/round pools. Include the no-cap control, 97.5%, and 99%. Exercise the intended fallback behavior through the timed development scheduling worker.
4. Check other content shapes independently of ranking, including guide examples for staying open, fixing, curve, and synergy. Record uncertainty when a label is unavailable. The test should use existing data and require no ongoing manual curation.

The prior two-track results and reproducibility commands are in [TWO-TRACKS.md](TWO-TRACKS.md). The phase-two replay adds diagnostic arms, the read-only [historical aggregate export](realized-panel.mjs), [realized difficulty review](realized-difficulty.mjs), and [structural coverage audit](context-coverage.mjs). The replay accepts a retained source fraction and `thin-main` after the arm list to reproduce depletion scenarios. The realized review takes the exported cell array and a private set-to-release-date map.
