# Daily puzzle content replay

December 9, 2026. Selection research for [#1986](https://github.com/killjoy00/mtg-ev-analyzer/issues/1986) and [#1975](https://github.com/killjoy00/mtg-ev-analyzer/issues/1975).

The [combined content and D24 acceptance](TWO-TRACKS.md) compares the content selector with and without the Daily composition optimizer on two inventories.

The [third-round review](ROUND-3.md) tests the 95% Easy ceiling, grade boundaries, and progressive scarcity rules, and reports on scheduled-worker D24 acceptance.

## Decision

Carry the `content-first` arm into a versioned Daily selector acceptance run. It combines a conservative screen for near-unanimous picks, an Easy–Medium boundary used at every draft position, and bounded preferences for credible draft decisions. The `content-first-95` arm is a stricter alternative, especially for Latest Set and Cube. The present inventory supports both in replay. Main has narrower pools with either option, especially with the 95% cap.

- **Trivial picks.** Screen raw V7 trophy findability of 97.5% or higher across every slot. Apply the 95% raw threshold as a downweight below the hard ceiling. Also downweight a near-unanimous trophy pick when it has a material ratings lead, fits the pool's printed colors, and lacks a plausible V7 alternative. The corroborated rule alone misses examples like a highly predictable trophy card with a poor standalone strength margin. A raw cap alone also misses some lower-confidence packs with a single dominant option.
- **Easy and Medium Regular.** Easy has predicted trophy match from 65% through 90% and expected grade of at least 80. Medium Regular has predicted match from 40% to below 65% and expected grade from 75 through 89. Keep Split and Hard shapes independent. Apply the current two early Easy slots at scheduling time. Cutoffs are candidate research settings.
- **Easy quality.** Replace the all-or-nothing clear-Easy pool with weights. Favor two plausible choices when the trophy card has at least half the raw support, remains within one point of the standalone strength leader, and fits the draft after the first two picks. Keep a smaller preference for the existing clear-Easy signal. Use recent answer-card rotation across that eligible pool.
- **Contested quality.** Give a candidate 1.5 times its ordinary draw weight when two credible monocolored cards present an evidenced choice between standalone card strength and fit in an established color. Use the same card-strength tables and offered/prior card fields across sets. Missing and complex mana costs yield no extra weight.

## Results

All 30 current December prediction batches, covering 28 regular sets and Powered Cube, contained **630,844** predictions. The offline export retained **376,498** rows after the shared content-independent eligibility predicates and scope for the tested difficulty bands. No candidate sampling and no Pack One player activity were needed. The baseline reproduced **24 of 24** published December 9 source-and-pick selections.

Each arm replayed December 9–31 from the same snapshot with five deterministic seeds, producing **345 Dailies** and **2,760 picks**. Each seed used an independent rolling history initialized from the published November 12–December 8 schedules. Main is drawn before Latest. The replay uses the repository's set allocator, exact pick windows, slot priority, shared repeat rules, and seeded draw order. There were zero failed slates, slot fallbacks, or repeat relaxations in the runs below.

| Arm | Picks with at least 97.5% raw support | Easy picks with at least 95% raw support | Medium Regular picks at or above an Easy pick's predicted match in the same slate | Draw pools under five | Evidenced strength-versus-fit picks |
| --- | ---: | ---: | ---: | ---: | ---: |
| Current selector | 309 | 404 | 21 of 1,200 | 16 | 50 |
| 95% cap only | 0 | 0 | 108 of 1,200 | 190 | 67 |
| Revised bands only | 188 | 358 | 0 of 1,200 | 26 | 89 |
| Revised bands and targeted hard screen, narrow gap | 0 | 212 | 0 of 1,200 | 171 | 84 |
| Content first, 97.5% cap | 0 | 141 | 0 of 1,200 | 99 | 113 |
| Content first, 95% cap | 0 | 0 | 0 of 1,200 | 140 | 126 |

A draw pool is counted after applicable slot, source, clear-Easy and answer-card rules. Main accounted for all 99 small pools under the recommended arm. With the 95% content-first arm, the narrowest draws were one candidate in Main, ten in Latest, and seventeen in Cube. Thus the stronger screen currently looks much more practical for Latest and Cube than for Main. The threshold-only 95% arm retained only 1,816 of Main's 33,995 baseline Easy rows.

In the proposed 97.5% content-first arm, average predicted match was 78.8% to 80.8% for Easy and 52.6% to 54.4% for Medium Regular across environments. Average grades were 82.1–84.2 and 77.6–78.5 respectively. Easy picks with at least two plausible choices increased from 7 to 36 out of 690. The same arm with uniform draws among contested picks produced 83 evidenced strength-versus-fit picks, compared with 113 with the preference enabled. Selectors with stricter screening retained fewer candidates in Main.

### Card checks

- The cap removes the high-confidence Garruk, Curse Breaker and Time Walk cases. It also removes the Studious First-Year pack with nearly unanimous raw support and a modest calibrated Medium prediction. An independent power-margin rule alone would miss that last case.
- A real Powered Cube strength-versus-fit example offers **Dragon's Rage Channeler** and **Giver of Runes** after five red picks. The white card leads the standalone table, and both have substantial support. The selected trade-off can be explained from the cards visible to the player.
- Existing [owner-labeled Easy examples](../../tests/fixtures/easy-owner-examples.json) were judged under an earlier scoring regime. Two of the three favorable examples are currently outside the Daily bands, and the third is Hard. The site guide's [Plunder the Trollshaws example](../../learn/staying-open/index.html) is also outside the current bands. A better schedule ranking alone cannot bring decisions like that back into rotation. Its draw synergy is also outside the narrow monocolor strength-versus-fit detector.

## Acceptance and limits

Carry this as a selection-only candidate. Validate native indexed inventory, exact same-day order, and fallbacks on another snapshot, including sparse older Main sets and a newly active Latest Set. Report stock by exact set and pick, exposure to the screened tail, and whether quality preferences suppress rotational variety when a slot repeatedly has few choices. The research used the December model cache throughout December, which is the normal within-month granularity. It does not establish new release or cross-month coverage. The in-memory solver does not measure production query latency.

The content measure evaluates a specific drafting situation. It provides evidence about what the puzzle asks a drafter to weigh. Broader card evaluation, fixing, archetype and synergy choices require their own supported definitions. The existing guides and available authored fixtures give automatic regression anchors without asking anyone to label fresh puzzles.

## Reproduction

Run the exports using a read-only role or transaction. Store all exports outside the repository. Source and answer hashes support repeat simulation only and should not be published. The snapshot's source and per-set card hash prefixes were checked for collisions.

1. Run `batches.sql` with `prediction_month`, `snapshot_id`, and `corpus_version` and save the single JSON result as `batches.json`. The replay input here was the December 2026 production serving snapshot after Star Trek joined the Daily catalog.
2. Run `inventory.sql` with `batch_id` and `snapshot_id` for each batch. Use unaligned, tuples-only output and save it as `<batch_id>.txt`.
3. Run `history.sql` with `history_start` and `history_end` and save its single JSON result as `history.json`. Include the complete 28-day repeat horizon preceding the replay's first day, and the first published day for source parity.
4. For each batch, run `context.sql` with `batch_id` and the JSON `cards` object from `corpus/card-strength/<set>.json`. Save its single JSON value as `<batch_id>-content.json`.
5. Run `node --test research/daily-content-replay/replay.test.mjs` and then `node research/daily-content-replay/replay.mjs /path/to/private-export 23 5 2026-12-09`. The optional arguments are days, seed count, and start date.

Run the exports from the same snapshot and cache versions. A release that changes the serving snapshot requires its own scope and parity check.
