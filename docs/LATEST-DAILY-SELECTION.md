# Daily selection

## Grade-based Daily eligibility (#1981, December 5)

For new V7 Main, Latest Set and Powered Cube Dailies, Medium Normal must offer at least one non-trophy card whose actual Map B award is 30–80 inclusive; Hard must offer at least two distinct non-trophy cards whose awards are 20–70 inclusive. Easy and Medium Split are unchanged. The original risk classifier, randomized slot plan, deck/land rules, uniform draw within each eligible pool, source/repeat exclusions and existing slot fallbacks remain. A fallback drawing Normal or Hard still must meet that slot's gate; a shortage never silently relaxes the gate. Practice stays a free-for-all, and saved schedules are read unchanged.

The worker uses the same predicate in the group counts, exact draw (both stakes and ordinary paths), and selected-source trajectory accounting. No new rating, model, schema or corpus rebuild is required. A newly created V7 schedule appends `+grade-gates-v1` to its regular selection rule, or records `grade-gates-v1` when the prior rule was the plain band draw (including Cube). Treat these schedules as a separate forward-check cohort. The internal `dailyGradeGatesEnabled: false` argument exists only for explicitly ungated reference tests/replay; the actual schedule builder does not turn it off.


## Current owner decision (2026-12-04; #1975)

Main and Latest Set Dailies retain the deck and land gates below, but no
longer filter contested rounds by relative support or rank by the strongest
credible card. Every qualifying puzzle in the chosen difficulty pool has
equal probability, subject to existing serving, set, pick, repeat and source
restrictions. V7 uses its exact requested difficulty slot (with the existing
slot fallbacks); the legacy selector still pools Medium and Hard as before.
The top-quarter restriction is removed along with its ranking.

New schedules record `latest-stakes-v3` / `mixed-stakes-v3` when only the
deck/land gates are active and `latest-stakes-v4` / `mixed-stakes-v4`
when the separate clear-Easy rule is also active. Already-published schedules
and their original rule tags stay frozen. The old `stakes-v1` feature rows,
including credible count and stakes points, remain available for historical
research but are not read as contested-round selection criteria. No schema
migration or corpus rescore is required for the change.

The separate clear-Easy rule and its answer-card rotation are unchanged,
including its own strength-margin check. Its historical, predeclared
forward-check cohort remains locked to v2; analyze v4/V7 separately rather
than quietly pooling distinct selection and scoring policies (see #1975).

The rollout history and the original v1/v2 selector are documented below.

The latest-set Daily always draws from the newest Live regular set; its initial
stakes rollout on 2026-10-27 used Reality Fracture (`fra`). The Main (`mixed`)
Daily adopted the same original stakes puzzle ranking within each chosen set,
without changing its eight-slot set plan: two newest, four from the next three,
and two weighted across all Live regular sets. Its rollout is independent of
Latest Set and opt-out controlled.

The rule was chosen in the blinded puzzle review (`docs/PUZZLE-REVIEW.md`).
Grading, scoring, the run shape (P1P1–P1P8, one puzzle per pick) and the
difficulty plan are unchanged. Powered Cube and Practice keep the band draw.

## Historical shared stakes rule (`latest-stakes-v1` / `mixed-stakes-v1`)

The original difficulty plan was one easy, five medium, two hard. The two
retained gates apply to each round when their feature data and pool are available:

- never serves a land trophy pick from P1P5 on;
- from P1P4 on, serves only trophy picks that made the trophy deck's main deck.

Historically, a contested round (planned medium or hard) drew from medium and hard puzzles
together, kept those with at least two credible options (model support at
least 35% of the leader's, top three counted), ranked them by **stakes** (the
strongest credible option's strength) and drew uniformly from the top quarter
(at least three). An easy round draws uniformly from the clear-Easy puzzles
described next.

The existing serving filters, the `interesting` flag, source exclusion within
a run and the 28-day decision / 7-day source repeat windows all still apply
first. Under v3/v4 the whole remaining gated pool is used.

If no puzzle qualifies in a round, that round makes today's band draw.
Under the historical v1/v2 implementation, the schedule recorded `selection_rule='latest-stakes-v2'`
for Latest Set or `selection_rule='mixed-stakes-v2'` for Main Daily. It records
the `-v1` names when the stakes rule ran without the clear-Easy rule, and null
if the whole Daily falls back to the original selector.

## The separate clear-Easy rule (historical v2; current v4)

An easy decision leaves little room for partial credit: every card but the
leader earns under 50. So an Easy round serves an easy-band puzzle only when
three independent signals agree on one card (`EASY_RULE`):

- the trophy pick is the model's leading card (trophy support ratio 1);
- no other rated card in the pack is stronger than the trophy pick (strength
  margin of zero or more, from the same card strength tables);
- from P1P3 on, a coloured trophy pick shares at least one colour with the
  coloured prior picks. One prior pick is not a colour commitment.

Qualifying puzzles are drawn uniformly, not ranked: ranking by strength would
serve the same few cards. For the same reason answer cards **rotate**: an Easy
round first avoids any answer card that was the trophy pick of an easy-band
puzzle in a Latest Set or Main Daily in the last 28 days, today included. If
every qualifying puzzle has a recent answer, the round ignores rotation and
draws from all qualifying puzzles. The late-land and trophy-deck gates above
still apply. If no easy puzzle qualifies in a round, the round draws uniformly
from all easy puzzles, as `-v1` did.

A puzzle with no strength table, an unrated trophy pick or no other rated card
in its pack has no strength margin and never qualifies. A card with no printed
mana cost counts as colourless.

The rule and its evidence are in the
[November 2026 difficulty review](DIFFICULTY-REVIEW-2026-11.md), including
what was and was not tested on untouched data and the forward check the rule
still owes. It uses no player data as an input and keeps roughly 40 to 75% of
each Easy pool.

## Inputs

- **Card strength:** `corpus/card-strength/<set>.json` (see its README),
  built from the 17Lands Premier Draft game archives that the trophy decklists
  came from. All 31 sets with trophy decklists have a table.
- **Selection features:** `draft_run_puzzle_selection_features` (migration
  0068), one row per puzzle: stakes points, credible-option count, whether the
  trophy pick made the main deck (null without a decklist) and whether it is a
  land. Migration 0077 adds the clear-Easy features: the trophy pick's strength
  margin over the strongest other rated card (null without a table or a
  rating), whether it is off-colour, and its card id (for answer rotation).
  Every loader scores each batch as it inserts it
  (`scripts/score-puzzle-selection.mjs`); `tests/puzzle-selection.test.mjs`
  checks these values equal the review generator's on the reviewed sets.

## Activation guard

The deck/land gates run only when **every** serving P1P1–P1P8 puzzle of
**each set in the Daily's selected set plan** has a feature row. A strength
table is no longer required for these gates. Main Daily checks its selected sets, not all 27 Live sets on every run.
If any planned set is incompletely scored, the **whole Daily** uses the old
band draw, never a partially converted run. A round with no eligible stakes
puzzle also independently falls back to its planned band.

The `mixed` enable check is separate from `latest`: setting the Draft Run
worker's environment variable `PACK1_MIXED_DAILY_STAKES=off` disables
Main Daily stakes only, at the next deployment/configuration update. Unset
or any other value leaves it enabled. Main Daily's `selection_rule` is
recorded independently, and **existing schedules are never rewritten**.

The clear-Easy rule has its own guard on top of the stakes guard: every
serving P1P1–P1P8 puzzle of the planned sets must carry the 0077 features
and have a strength table. A
row scored before 0077, or a database without those columns, keeps the stakes
rule for contested rounds and returns **every Easy round of that Daily** to
the uniform easy draw; the schedule then records the current `-v3` rule (historically `-v1`).
`PACK1_DAILY_CLEAR_EASY=off` does the same on purpose, for both Dailies.

## Release steps (clear-Easy rule)

1. Merge. Until the release applies 0077, workflows that run
   `scripts/verify-neon-schema.mjs` against a database without it stop at that
   check, as they did for 0068.
2. Release through `secure-auth-release`, which applies 0077 (three nullable
   columns) and deploys. Dailies keep the `-v1` behaviour: existing feature
   rows predate the new columns.
3. Run **Score puzzle selection** in stages, smallest first, and record each
   run's duration and rows written before starting the next:
   1. `target=development`, `sets=fra` (about 12,000 puzzles). This is the
      benchmark: it shows the per-row cost of a rewrite on Neon.
   2. `target=production`, `sets=fra`, with that run's ID as
      `validated_run_id`. Latest Set can now use the rule.
   3. `target=development`, `sets` empty (every puzzle, about 5.7 million
      feature rows rewritten once).
   4. `target=production`, `sets` empty, with run 3's ID. Stop here if run 3
      was slow or failed. Main Daily follows as each day's planned sets finish.

   The backfill treats rows without the new features as stale and rewrites
   them. For scale, the two successful runs that followed the heap-order
   backfill on 2026-10-27 each took about 12 minutes; they are taken to be
   the first full passes over about 4.4 million puzzles, which the run
   records do not state. This pass updates rows in place, so expect it to be
   somewhat slower and to leave dead rows for autovacuum. If a run reaches its 180-minute limit, running it again resumes
   with the rows that remain. Dailies are unaffected while it runs: a partly
   scored set keeps the `-v1` Easy draw.
4. The next Daily generated after its sets are complete uses the rule.
   Schedules already generated are never changed.
5. Nothing to run afterwards: the weekly **Clear-Easy forward check**
   workflow reads the outcomes and applies the locked thresholds in the
   difficulty review. It fails, and so notifies the owner, only if the rule
   should be turned off. Turning it off is not automatic: set
   `PACK1_DAILY_CLEAR_EASY=off` as below.

## Release steps (Reality Fracture)

1. Merge this change. Until the release applies 0068, workflows that run
   `scripts/verify-neon-schema.mjs` against a database without it stop at that
   check (it now requires the features table and the `selection_rule` column).
2. Release through the reviewed release workflow (`secure-auth-release`),
   which applies 0068 to development, deploys there, then does the same for
   production. FRA's
   Daily still makes the band draw: production FRA puzzles predate import
   scoring.
3. Run **Score puzzle selection** with `target=development`, `sets=fra`, then
   with `target=production`, `sets=fra` and that run's ID as
   `validated_run_id`. The next FRA Daily generated afterwards uses the rule;
   a schedule already generated for a day is never changed.

Done on 2026-10-27: release run 105, FRA scored on development and production
(12,175 puzzles each), and the 2026-10-27 latest-set Daily was the first
generated with `latest-stakes-v1`.

Every puzzle is scored, so the rule can cover Main Daily in addition to
Latest Set. A set imported from now on is scored as it loads. **Score puzzle
selection** with `sets` empty backfills everything: it reads the table once
in physical order, about 1,000 puzzles per sequential block-range read, in
four parallel stripes. It fails if any puzzle is still unscored at the end
(for example a row that moved while it was read); running it again finishes
the rest. The first version paged through each set with a sort per page; a
development run over all sets reached about 1.6 of 4.4 million puzzles before
its 3-hour limit.

To check it took effect: `SELECT day,environment,selection_rule FROM draft_run_schedules
WHERE environment IN ('latest','mixed') ORDER BY day DESC,environment LIMIT 6`.

To roll back Main Daily without changing Latest Set, set
`PACK1_MIXED_DAILY_STAKES=off` in the Draft Run deployment configuration
and roll out that configuration through the guarded release process. New
Main Daily schedules use the old band selector; already-published schedules
stay frozen. The latest-set guard continues to fall back automatically if
its features become incomplete.

To roll back only the clear-Easy rule, set `PACK1_DAILY_CLEAR_EASY=off` the
same way. Both Dailies keep the stakes rule and draw Easy rounds uniformly
from the easy band again.

## Reality Fracture at a glance

Read-only production checks on 2026-10-27 (approximate serving filter: it
omits snapshot membership and removed picks):

- All 277 card names that appear as credible options in FRA serving
  P1P1–P1P8 puzzles are in `fra.json`.
- Each pick has about 960–1,110 serving puzzles, 560–850 of them contested.
  The late-land gate removes 41–88 contested puzzles per pick at P1P5–P1P8.
  Before the deck gate, each top quarter holds roughly 140–200 puzzles.

## Limits

- The rule comes from blinded ratings by the owner and other raters over
  three rounds (32 pairs, `docs/PUZZLE-REVIEW.md`): a directional result, not
  a measurement of player enjoyment.
- Historical stakes were a static ranking, so a top-quarter puzzle could return
  once the 28-day decision window passed. The current contested draw no longer
  uses that ranking.
- Strength is observational: winning decks that played a card.
- The clear-Easy rule was checked on player outcomes (fewer low scores, more
  trophy matches), which are proxies, not a measurement of enjoyment, and the
  rule as shipped has not yet passed an untouched holdout. It narrows the Easy
  slot's answer cards: in a simulated year of Latest Set Dailies, about 84
  distinct answer cards against 119. Rotation keeps any one of them from
  returning inside 28 days.
