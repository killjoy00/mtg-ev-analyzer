# Elite filtered Practice (Custom Practice) (#1992)

Status: released (#1992 closed December 8, 2026). The backend, website and Android app are live, iOS 1.7 is in App Review, and production filter data covers every live set. See "Release and maintenance" for the release record. The approved direction below supersedes early design notes, and the "Current player experience" section supersedes earlier catalog notes where they differ.

- Sets-only requests continue to use the existing custom-set engine. Additional filters will use a separate sampler, bound to the existing eligible trophy inventory. No changes to current Daily, standard Practice, scoring, or replay paths in this slice.
- Each fresh filtered run draws eight distinct puzzles from eight different source drafts. There is no forced pick progression, set mix or difficulty mix. Sequential draws are uniform over remaining matching puzzles, not uniform over source drafts. Recent filtered-run puzzles are excluded until no fresh source remains; the sampler then permits repeats without relaxing any filter. The returned order is shuffled, so fresh/repeat preference is not a pick-position constraint.
- Superseded by the one-query seeded hash ordering described below. Counts and sampling share a coherent serving snapshot, revision, eligibility, protected-Daily exclusion and normalized filters. No payload scan, random prefix, or candidate cap. Only internal IDs and counts are returned. The API must revalidate revision and Daily protection when writing and reading sessions.
- Rerolls use the same scope with size one and hard exclusions covering all sources already seen in the run. Recent-run exclusions are preferences only; hard exclusions cannot be relaxed. Insufficient inventory fails closed before drawing, and a missing or inconsistent adapter row fails rather than selecting outside the scope.

## Remaining Phase 1 gates

1. Owner-authorized audit of serving inventory, metadata completeness, rarity and combined filters, Premier records, deck coverage, strength tables, and Star Trek availability. Publish aggregate counts only.
2. Exact filter definitions and normalized request validation, including unknown metadata, OR within criteria and AND across criteria, versioned classifications and Powered Cube pick windows.
3. Versioned publication attributes, indexed adapter, readiness/invalidation, matching count endpoint, Elite enforcement (including no sets), persisted filter config and versions, filtered rerolls, stats exclusion and unchanged historical replay.
4. Integration tests including seeded parity for existing selectors and isolated production-sized performance/storage measurements. Do not migrate or release production without approval.


## Phase 1 implementation and isolated verification (2026-12-06)

The authoritative serving snapshot's eligibility rules remain unchanged. The versioned attribute migration `0092_filtered_practice_attributes.sql` was exercised on an isolated production clone, never on production. The bounded scorer operates on actual puzzle IDs after source trajectories exist, is idempotent (1,000 rows inserted, then zero rewritten), and keeps answer-bearing attributes private. Matching reads the serving inventory and versioned attributes rather than expanding puzzle payloads at request time. The new compiler strictly rejects unsupported keys/options and uses parameter bindings for card names, OR within one criterion, AND across separate criteria, and SQL NULL semantics. Missing attribute rows cause a retryable failure rather than silently shrinking the inventory.

First implemented predicate definitions:

- Pack rarity counts displayed entries (including multiple copies if represented), and distinguishes rare from mythic. No rares may contain mythics; no rares or mythics excludes both. Commons-only and commons/uncommons-only require every displayed entry to have the stated rarity. Recognized special/bonus rarities are distinct from common, uncommon, rare, and mythic. Unknown rarity makes aggregate rarity counts NULL.
- Pack card names match exact stored names. Planeswalker and nonbasic land require at least one such card. A creature-heavy pack has at least two-thirds creature cards; noncreature-heavy means at least two-thirds noncreature cards. Main types are parsed before the subtype dash on every represented face, and a card counts once for each type it has. Unrecognized/missing type lines are unknown, not evidence of absence.
- Earlier picks are strictly the preceding picks in the verified payload. Earlier-pick rarity and exact-name matching use those cards only; started-with rarity uses the first earlier pick. Creature-heavy/no-creatures require at least one earlier pick, with a two-thirds threshold for creature-heavy. A missing/incomplete earlier-pick array is unknown.
- Trophy pick name, rarity and types require an unambiguous historical pick ID in the offered cards. The existing selection feature supplies the land-only filter. No answer fields are returned by the inventory adapter.
- Early is P1P1–P1P3; middle P1P4–P1P6; late P1P7–P1P10 for regular sets and P1P7–P1P11 for Powered Cube. Inventory eligibility still controls actual availability. Difficulty offers Easy, Medium and Hard only; the Medium Split/Normal sub-options were removed. Contested two-way and three-way filters use the stored credible count (up to three choices with at least 35% of leader support); agree means trophy support equals top support; disagree means target support ratio below 0.2, not the complement of agreement.
- Premier 7–0/7–1/7–2 records are taken from authoritative included, qualified source-snapshot trajectories, or the exact legacy set/version trajectory when there is no snapshot ID. Traditional drafts are not eligible for these record filters. Do not infer missing losses from a puzzle's trophy status.

### Reality Fracture materialization smoke test (snapshot 144)

| Measurement | Result |
| --- | ---: |
| Eligible picks | 9,728 |
| Distinct drafts | 1,171 |
| Attribute rows missing | 0 |
| Contains mythic | 541 |
| Multiple mythics | 46 |
| Exactly three rares | 106 |
| Three or more rares and/or mythics | 174 |
| No rares or mythics | 5,672 |
| No rares/mythics + Hard | 1,119 picks / 736 drafts |
| Contains mythic + early + Premier 7–0 | 56 picks / 50 drafts |
| Unknown pack rarity/type | 0 / 0 |
| Unknown source event / Premier record | 0 / 0 |

Initial storage on this one-set materialization: 14,286,848 bytes total (5,693,440 heap; 8,552,448 indexes). This is not a full-corpus storage measurement or production performance approval. Full-corpus scoring, index tuning, readiness/invalidation, SQL-backed sampler integration, endpoint/session/reroll/stat isolation, seed parity, UI and strength filters remain pending. Explicit colors, mana value, deck color and strategic classifications must not be enabled before their metadata is validated.

Star Trek (trk) had zero records in the clone's verified puzzles, environment policy, components, and source snapshots. It is not currently selectable from that captured inventory; no synthetic data was introduced.

## Approved implementation contract (post-review)

- Continue on this draft PR, with no production migration, merge or release without owner approval. Current migration registrations are isolated CI only. Full-corpus processing remains reserved for final release preparation.
- Shared catalog: `practice-filter-catalog.mjs`. Its keys and preset configs are the web/native fixture contract. A catalog entry is NOT availability; server readiness must confirm the criterion and requested set scope. Unknown or unimplemented criteria fail closed. Pack rarity is single-choice; pick position and Premier records are multi-choice. OR within each criterion, AND across criteria.
- API (implemented on the feature branch, not released): POST `/v1/practice-filters/count` with `{environment:"mixed"|"powered-cube",setIds:[],filters:{...}}`; empty setIds selects all eligible Live sets of the format. Existing start POST `/v1/runs` gains optional filters. Sets-only/omitted/empty filters retain existing behavior. Latest is Daily only. Both routes require server-derived Elite custom_corpus for non-default filters, including Cube/no sets. Count returns matchingPicks, matchingDrafts and availability; exact counts and 409 errors must use the protected scope. Rate-limit counts. Never accept client-supplied snapshot, revision, attribute versions, exclusions or seed. Do not expose answer facts in payloads.
- Store canonical effective config, selection version `filtered-eight-pick-v1`, and attribute/cutoff revisions. Filtered starts, rerolls, current picks and replay require protection rechecks; a scheduled active/future Daily's entire source draft is outside scope across all formats. Previously revealed or not-yet-scheduled future Daily content cannot be retroactively protected without changing Daily selection; existing Daily selection is out of scope. Ensure concurrency and stale-session behavior are tested before API enablement.
- The new sampler takes one seeded random ordering of eligible individual puzzle IDs, chooses the earliest fresh (or fallback repeat) per source, then chooses eight distinct sources fresh first. Final independent hash order shuffles the selected run. Counts, rows and revision come from one SQL statement. The temporary per-query completeness guard must remain until consolidated publication readiness replaces it.
- Base and detail facts will be consolidated before release; deck facts remain source-level. Strength rank rows will be replaced with compact tie-aware per-set/event/pick cutoffs, rebuilt for affected groups with publication. Use complete rated nonbasic offers; do not reuse incomplete strength margins. Use the existing strength table and trophy-corpus reference, no changes to grading.
- Verified exact printing rarity and displayed-name matching (including Star Trek fixtures), printed creature types without Changeling expansion, front-face types, canonical printed card colors/CMC; off-color uses existing mana-cost rule. Exclude lands from pack colorless and variable-X spells from cheap/expensive counts. Separate deck main and splash colors. Measure thresholds on representative sets. Strength availability is explicit.
- Exclude filtered runs from all competitive, aggregate and community-pick stats; preserve personal history. Audit every consumer and test, including Insights/DNA, observations, peer stats, leaderboards, admin, activity/streaks, seasons and publishers, result emails.
- Web/backend may release before mobile with backward compatibility, subject to separate owner release approvals.

### Revised sampler smoke

On the isolated clone, a SQL-equivalent query for mythic + early + Premier 7–0 in Reality Fracture returned eight distinct source drafts, reproduced the same seed, avoided the prior sample when sufficient fresh picks remained, and rejected a stale revision. This is representative-set validation, not full-scale integration or performance certification. The API and Daily schedule/session race protections are not yet wired.

### Consolidated draft schema

The exploratory 0092/0093 migrations have been revised on the draft branch only. The production release plan remains unchanged. The current schema uses `draft_run_filtered_practice_facts` (one versioned row per puzzle), `draft_run_filtered_practice_decks` (one row per source/event), `draft_run_filtered_practice_cutoffs` (one row per snapshot/set/event/pick), and `draft_run_filtered_practice_ready` (one marker per set/snapshot/revision). There is no per-puzzle rank table. Bounded batch writes invalidate readiness for the affected set only when values change. The refresh function locks that set, verifies current serving revision, exact input digests, fact/rating/feature/deck coverage, and recomputes tie-aware cutoff groups before setting readiness. Unrated offers and cohorts smaller than 20 have no strength quintile.

The new DDL was applied successfully on the existing isolated clone, leaving earlier exploratory data untouched. SQL scalar tests passed for ties, small cohorts, missing strengths and cutoff boundaries. The adapter now requires the new readiness marker. The consolidated table is not yet populated; the pinned card metadata generator, full consolidated writer orchestration, remaining filter predicates, and real-data readiness tests are next. The earlier one-set smoke refers to the exploratory table, not a completed consolidated backfill.

### Unified filters and offline materialization
All 35 catalog criteria now compile to allowlisted bound predicates. The offline pipeline scans an explicit serving set/snapshot/revision, fetches exact public Scryfall printing IDs in batches of 75, records missing IDs, writes a compact pinned file, and then materializes consolidated puzzle/source facts in bounded batches. Missing facts remain unknown. The readiness step validates digests and coverage. Commands (authorized isolated database only):
```sh
node scripts/build-filtered-practice-metadata.mjs CONNECTION_FILE SNAPSHOT_ID REVISION SET_ID OUTPUT_JSON
node scripts/score-filtered-practice.mjs CONNECTION_FILE SNAPSHOT_ID REVISION SET_ID OUTPUT_JSON
```
The strength digest pins actual table bytes. The generator writes no draft/puzzle/account identifiers. The source-deck row records main and splash colors separately. Exact printing rarity takes precedence, printed-name search uses the existing display mapping, and Changeling does not expand printed creature subtypes. Split cards use combined characteristics; front/back/adventure cards use front types. Earlier-color filters ignore lands; off-color uses the existing mana-cost rule. Colorless pack cards exclude lands; cheap/expensive counts exclude X/Y/Z spells. Thresholds, calibrated on six representative sets (`FILTER_THRESHOLDS` in `worker/filtered-practice-details.mjs`): creature-heavy and noncreature-heavy at least two thirds of the pack; a concentrated color at least half of the nonland spells; many inexpensive spells means at least three with mana value 2 or less making up at least half of the nonland spells; many expensive spells means at least three with mana value 5 or more making up at least a third; deep means at least three strong cards.

Representative read-only screening of 500 ID-ordered packs per FRA, HOB, KTK, Powered Cube, OTJ and MKM (3,000 total) found complete nonbasic-card strength coverage for top-three averages and valid-format printing URLs in every sampled pack. This is not exact metadata verification or full-set coverage. The generator and writer have mocked contract tests; direct Scryfall access from the current execution environment is unavailable, so real pins and representative-set materialization remain pending. The local PostgreSQL integration test is wired into the existing isolated CI contract; it exercises the actual query adapter on synthetic rollback-only facts. API, session protection, statistics isolation, publication integration and UI remain pending. No production migration or full-corpus processing.

## Current player experience (web)

- Elite players open **Custom Practice** from Practice. The screen has three parts: Sets, Presets and Filters. Sets starts with the latest set chosen and labeled "Latest set", because almost every Custom Practice run uses it. "Choose other sets" opens a picker (a dialog on the web, a bottom sheet in the apps) listing every set newest first, with a search box, "All sets" and "Clear" shortcuts and a "Latest" tag. The full list never appears on the page itself. With other sets chosen, the row summarizes the choice ("Reality Fracture +2 more", "All sets (27)"), names the extra sets when there are four or fewer in total, and offers "Latest set only" to go back. A saved choice reopens as saved. Filters are grouped by Pack Composition, Pack Strength, Trophy Pick, Earlier Picks, Pick Type and Trophy Deck.
- Control types follow the [NN/g listbox vs dropdown](https://www.nngroup.com/articles/listbox-dropdown/) and [GOV.UK checkboxes](https://design-system.service.gov.uk/components/checkboxes/) guidance: single-choice filters (Rarity) use a dropdown with an "Any" option; multiple-choice filters use checkboxes; card names and creature types use a search box with removable chips.
- All presets stay visible in every format. A footer shows the live matching count (debounced, from `POST /v1/practice-filters/count`). When too few picks match, it says "Not enough picks match these filters. Try removing a filter or choosing more sets." and Start is disabled. The server returns the same message.
- The rarity options "No rares or mythics" and "Commons and uncommons only" were consolidated into "Commons and uncommons only". Concentrated colors use the 50% threshold above, and Trophy Deck colors include all ten three-color combinations.
- Picks from source drafts used in today's Daily are excluded from counts, selection and rerolls.
- Custom Practice results can't be shared with friends: the result screen shows no Challenge a friend or copy-result buttons, and its repeat action is "Change Filters for Another Run".
- Owner decisions for statistics: Custom Practice is tracked separately for Admin, excluded from performance and community statistics, and counts toward activity, recency, new-player measures and first encounters. In practice:
  - Performance and community (excluded): scores, averages and bests, leaderboards, Insights, pick outcomes, trophy matches, Daily peer stats, featured picks, Quality, measurements, campaign and platform Daily reports, creator challenge stats, public profile history and charts. Results can't be shared or turned into creator challenges.
  - Activity (included): Admin Play activity players and completed runs, Admin user run counts (with a separate Custom Practice count), last run and last active, Premium use in the membership funnel, and new-player status in campaign reports.
  - New-player measures (included): the career funnel's first start, first result and second result, and the retention cohorts built on it.
  - First encounters (included): a Custom Practice view or saved answer makes a later standard pick a repeat.
  - Never a Daily: Custom Practice never starts a Daily cohort, streak or Daily history.
  - Admin Overview keeps Custom Practice in its own section (runs started, runs completed, players) rather than in the standard trend rows.
  - The player's own history keeps these runs, labeled Custom Practice.
- Native (iOS and Android source, #2001): a Custom Practice screen opened from the Practice card, with the same sets, presets, groups, search, live count, not-enough state and result behavior as the web. Platform differences are in [the mobile parity inventory](mobile-parity-inventory.md). The owner checked it on real phones before the Android Production release; larger text and screen-reader checks haven't been recorded.
- The API gateway forwards `POST /v1/practice-filters/count` and `GET /v1/practice-filters/values` for web and native sessions. Before #2001 these routes weren't allowlisted, so the count and search would have failed on packone.pro. The gateway change shipped with the December 7 release.

## Release and maintenance

Owner-approved release (2026-12-07), without an isolated full-corpus run or load rehearsal; the first production processing run provides the timings.

Release record (owner-approved; store states after submission are as reported by the owner):

| Surface | State | Evidence |
| --- | --- | --- |
| Backend (migrations, Functions, gateway) | Released to development, then production, on December 7, 2026. Filter data was then processed for every live set. | [#1993](https://github.com/killjoy00/mtg-ev-analyzer/pull/1993), [#2004](https://github.com/killjoy00/mtg-ev-analyzer/pull/2004), [release 47787374863](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47787374863) |
| Website | Live, including the latest-set-first set picker from December 7. | [#1998](https://github.com/killjoy00/mtg-ev-analyzer/pull/1998), [#2014](https://github.com/killjoy00/mtg-ev-analyzer/pull/2014) |
| Android | 1.0/101383 released to Production on December 7 after the owner tested it on real phones. 1.0/101389 (adds the set picker) submitted the same day and released, as reported by the owner. | [#2012](https://github.com/killjoy00/mtg-ev-analyzer/pull/2012), [run 47856160158](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47856160158); [#2020](https://github.com/killjoy00/mtg-ev-analyzer/pull/2020), [run 47888758326](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47888758326) |
| iOS | 1.7/101448 and 1.7/101458 (adds the set picker) in TestFlight. The owner reports the 1.7 App Store submission is in App Review, with release expected December 9. | [#2006](https://github.com/killjoy00/mtg-ev-analyzer/pull/2006), [run 47797746454](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47797746454); [#2017](https://github.com/killjoy00/mtg-ev-analyzer/pull/2017), [run 47888789696](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47888789696) |

- Migrations 0092 to 0097 are in the `secure-auth-release` plan (and the two launch-load plans). The secure-auth release workflow applies them to development first, then production, then deploys Functions and the API gateway.
- The website can publish before the backend. Until the routes and sets are ready, and whenever the corpus changes until maintenance catches up, the filters panel shows "Filters are updating. Clear filters to practice these sets now." Choosing sets never depends on filter data: sets-only runs use the regular practice selector and keep working throughout, as they did before Custom Practice.
- Processing and upkeep: `scripts/filtered-practice-maintain.mjs`, run by `.github/workflows/filtered-practice-maintenance.yml` from `main` (manual runs against development or production; production recovery dispatched by the existing Neon serving-readiness watchdog on generation changes or its hourly fallback; and against both databases as soon as a corpus release, Corpus Operations or corpus retirement run finishes). Each run:
  - does nothing until the schema is installed;
  - finds the current serving snapshot and every set that isn't ready for its revision;
  - rebuilds a set from stored facts when its input digests haven't changed, and otherwise reads card metadata and rescores the set;
  - stops early if the serving revision changes mid-run, or if card metadata can't be fetched, and picks up on the next run;
  - deletes filter rows for superseded snapshots in batches.
- A fix that changes a set's facts (a card name repair, say) needs that set rescored even though it is ready: run the workflow with the set names and "Rescore" ticked. Only those sets answer "updating", for the seconds their facts are rewritten.
- A serving revision change (a corpus publication, a component change, or an Admin pick removal or restore) makes the sets unready until the next run rebuilds them. During that gap, filtered requests get the "updating" message; sets-only runs are unaffected.
