# Bounded Draft Run serving

Implementation review: 2026-09-15. Production deployment is a separate release step; a merged backend PR does not deploy Neon Functions.

## Release status, 2026-09-15

Migrations **0012–0015 are applied on both Neon branches** (development
`br-twilight-hill-ayffyd2b` and production `br-orange-feather-ayps8kep`) and
verified: completion markers, player request limits, the three serving indexes,
eight/ten-pick constraints, measurement logic and serving-column statistics are
present in each. Schema maintenance and function deployment remain separate
release steps; a Git merge does not update either live database by itself.

Production runs `draftrunapi` 17, `pack1growth` 8 and `pack1api` 11, all with embedded commit `ae0122f05a09de4972051cfa7350137f56eb3906`. Development runs the same content in deployments 21, 5 and 4 respectively. The eight/ten-pick compatible frontend remains live. See [current acceptance and timing evidence](SERVING-REVIEW-2026-09-15.md) and the [eight-pick release history](EIGHT-PICK-REVIEW-2026-09-14.md).

## Selection and data integrity

`worker/draft-run-selection.mjs` queries eligible counts by set, pick and band once, then reads the deterministically selected puzzle and its source trajectory per round. Used-source trajectories are subtracted from the compact counts before the next draw. It keeps the existing seeded random draws, set weighting, pick windows, band mix, source exclusions and preference for distinct sets. It does not sample a fixed prefix of a large archive. Nine bounded SQL responses replace the full-pool download for a new eight-pick schedule or practice run (the preserved ten-pick selector uses eleven). Database work still depends on corpus size; no sub-second production latency is promised.

Existing Daily schedules are read before selection. Friend challenges load their exact stored eight or ten IDs, including eligible historical pick depths, without constructing a new run. Resumes keep their reserved session. Stored schedules are never rewritten by this release.

Rerolls filter by environment, pick window, seen sources, band and rating anchors in SQL, then return at most the closest twenty candidates under the existing distance formula. The shared reference selector revalidates those candidates and applies the existing seeded choice. SQL converts stored `real` metadata through its text representation to match the HTTP loader's JavaScript values.

The API no longer caches or downloads the million-row pool. `loadVerifiedPool` remains an offline audit/reference utility. Missing ratings are excluded by the serving join; `/health` separately reports `unrated_puzzles` and `missing_sets` and returns 503 for incomplete coverage. `missing_sets` lists Live environments with nothing to serve; Candidate, Paused and Retired catalog sets are intentionally non-serving and are reported in `non_serving_sets` without failing health. This makes data failures observable without taking every healthy run offline. Missing metadata for a specific stored challenge still fails explicitly.

## Serving cache membership parity

Two SQL functions decide which puzzles the practice serving cache holds. `pack1_build_serving_snapshot` builds the cache. `pack1_serving_snapshot_matches_current` decides whether a verified cache can be carried to a new serving revision without a rebuild. Both must apply exactly the same membership filters. A filter added to one must be added to the other in the same migration.

Migration 0064 added the report-removed-pick filter only to the builder. After production's first removal (October 23, 01:36 UTC) the comparison never matched. Every serving change then forced a full rebuild, and the corpus-readiness backend smoke failed on every PR because CI branches copy production. Migration 0066 (#1319, released in run 39902051595) added the same filter to the comparison. `tests/report-pick-removal.test.mjs` requires the newest definition of both functions to exclude removed picks.

## Planner statistics

Migration 0015 explicitly analyzes the scalar serving metadata on both puzzle and rating tables. Existing auto-analyze timestamps are not proof that a newly defaulted column has statistics: `pack_number` was missing them in both development and production during the September 15 follow-up. The mixed eligibility query underestimated its input and performed hundreds of thousands of rating-index probes. Development-only refresh of that column changed the query to a parallel hash join and reduced two warm-query observations from 4.53 seconds before to 1.92/1.67 seconds after. These are SQL timings, not full HTTP response times or a load-test SLO.

The complete metadata refresh subsequently measured 1.76/1.70 seconds on development and 1.69/1.72 seconds on production. The production pre-maintenance repeat was 3.79 seconds. The same query still returned 858 groups; no query, eligible population or selection policy was changed.

`worker/serving-statistics.mjs` provides fixed, metadata-only `ANALYZE` statements shared by full trophy imports and rating backfills. They run only after successful import/backfill accounting, not on player requests. The readiness check requires every listed column's statistics and fails closed if any are absent. Deployments and the isolated backend gate run that check; the gate also verifies exact mixed/Cube Daily draws before and after a repeat refresh. Empty tables do not have statistics and cannot pass serving readiness; populate the verified baseline, apply the current schema, backfill ratings, then check readiness before release. The historical baseline loader's `--schema` flag installs only migration 0004 and is not a current production bootstrap.

The isolated backend gate now recognizes both the exact legacy catalog checksum and newer verified full-import manifests, but only when the full import declares the current corpus version, its schema was verified, and its source snapshot exactly matches the active policy. An unchanged catalog diff is not sufficient by itself: an older active corpus still fails the check, and any checked-in corpus/loader change still forces the protected import path. This avoids attempting to overwrite valid, newer v9 puzzle payloads with historical baseline fixtures.

For an existing branch, apply migration 0015 with the configured owner connection and run `scripts/verify-neon-schema.mjs` using that branch's `DATABASE_URL`. Repeating the migration is safe. Do not rewrite old migrations, run a bulk import merely to refresh statistics, or use `VACUUM FULL`. PostgreSQL's [ANALYZE reference](https://www.postgresql.org/docs/current/sql-analyze.html) documents column-specific statistics and why bulk data changes warrant a refresh. Presence checks detect missing statistics, not arbitrary future distribution drift; keep measuring real query plans and refresh after bulk changes.

## Practice prediction preparation timeout

The first cold Practice batch in [#2035](https://github.com/killjoy00/mtg-ev-analyzer/pull/2035) and [#2048](https://github.com/killjoy00/mtg-ev-analyzer/pull/2048) failed near the client query deadline; unchanged reruns passed. Those logs alone did not identify the statement. The isolated [#2058 diagnostic run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/48146255254/job/147762237501) reproduced the materialization stall and sampled PostgreSQL: batch finalization remained active for 615 seconds, with no lock wait or blocking backend in the samples. This is evidence of expensive finalization, not evidence of a deadlock or an insufficient client deadline.

[#2060](https://github.com/killjoy00/mtg-ev-analyzer/pull/2060) adds owner-gated migration `0104_player_practice_finalize_coverage.sql`: replace the correlated mismatch probe and separate counts with a bounded full join of the inventory and predictions on the exact puzzle/round pair. Preserve the revision lock, immutable completed batches and pick windows. The [full post-fix backend gate](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/48170794696) completed the first mixed batch in approximately 31 seconds, then passed complete preparation, SQL/JS parity, chained replacements and the endpoint suite. The original deadlines and required checks remain unchanged. This establishes a reproduced cause and verified fix for the observed stall, not a claim that all future timeouts have that cause.

The full isolated Practice acceptance now samples the actual writer connection through a separate bounded observer. It emits only statement-phase timings and PostgreSQL activity/lock categories and counts, never SQL text, parameters, connection details or backend identifiers. The existing real publication race also verifies the diagnostic can identify a known lock wait. An observer failure does not alter or retry the underlying operation. Inspect the phase and wait evidence before proposing another performance change.

A merged migration is not a deployed migration. Install 0104 through the reviewed owner-gated Practice release path, then verify its immutable ledger fingerprint, actual function definition and complete precompute and serving acceptance. Do not apply it manually to production or change the enabled Practice mode just to install the fix.

## Completion recovery

`draft_run_sessions.result_persisted_at` is set in the same SQL statement as the career, environment, ranked-score and completion-event writes. Once acknowledged, completed-run reads do not repeat those writes. If final answer storage succeeds but result persistence fails, an exact pick retry or later GET can still repair completion. Existing completed sessions populate the marker on their first recovery read. Unique keys continue to prevent duplicate results/events.

## Release and rollback

1. Run the PR's backend schema gate. It applies the known repeatable release backlog (migrations 0012/0013/0014/0015) plus new PR migrations on an expiring isolated Neon branch, verifies statistics readiness and repeat-refresh selection parity, compares SQL selection/rerolls with the exhaustive reference, and runs mixed, Cube, measurement and request-integrity integration suites. The parent can lag Git main; [CI synchronization details](REQUEST-INTEGRITY.md) explain why a PR-only migration diff is insufficient.
2. Inspect actual timings against the full copied production corpus. Compare cold and warm starts, existing Daily joins, friend starts, rerolls and concurrent starts. Statement-count reduction alone is not a latency result.
3. Apply migrations 0012–0015 to development before production; migration 0014 is additive and preserves existing schedules, while 0015 refreshes planner statistics without modifying game data. Publish the eight/ten-pick compatible frontend before activating the new backend. The old frontend assumes ten rounds.
4. Run **deploy neon functions** against `development`, specifying the full reviewed main commit SHA. Run it against `production` with the same SHA. The workflow pins Neon CLI 4.17.4 and esbuild 0.28.2, checks schema prerequisites, and requires that exact revision to pass complete mixed/Cube practice acceptance in development before production upload. It verifies that the compatible frontend is published. It bundles all three entry points once, checks the default handler and embedded Git revision, then deploys the checked content with `--no-bundle`. Production acceptance verifies all three revision markers, full corpus health, authenticated analytics, eight-pick completion/retry/scoring and stored friend challenges. QA sessions are private practice only, excluded from first-attempt measurements, and never write a ranked result. The [Neon deployment reference](https://neon.com/docs/compute/functions/deploy) documents prebuilt deployment. An ordinary Git merge still does not deploy Neon Functions.
5. After eight-pick sessions exist, a pre-eight-pick frontend/backend is not a safe rollback target. Keep eight/ten-pick completion, scoring and share support; fix forward or deploy a reviewed compatible revision. Additive schema may remain.

Trusted ingress rate limiting and a first-party cookie architecture are separate work. Never treat a client-supplied forwarded-IP header as an authenticated network identity, or claim that an in-memory function-instance counter protects the whole service.

The [private gateway preview](EDGE-OPERATIONS.md) adds an opt-in origin guard and tests durable network quotas without changing the current public deployment. Existing direct-URL deployment, import and health workflows must be migrated before enabling that guard on production. The preview controller cannot select either existing Neon branch as its deployment target.

`/health?quick=1` reports the embedded `release_commit` without a corpus scan. Full Draft Run `/health` remains the explicit coverage audit. The marker is compiled into each bundle, so a stale environment variable cannot make old code pass the release check. `scripts/build-neon-functions.mjs` is also usable for MCP/API uploads: its ZIPs contain `index.mjs` at the root. Build and promote the same reviewed commit; never label a modified workspace with a clean commit SHA.

Release acceptance checks all three markers both before and after gameplay to catch intervening deployments. The Cube image-refresh workflow must never deploy functions: its old unbundled development deployment bypassed revision verification and could overwrite a release under test. Image maintenance now checks that all six development/production functions expose the same valid revision before publishing refreshed shards, and checks again before production metadata updates. Finish a reviewed backend promotion first if this guard fails. Marker equality is a consistency check, not a substitute for the release's CI and gameplay acceptance.

The shared trophy-import/image-refresh HTTP gate also follows the current eight-pick policy, verifies round windows and final score, and creates only QA practice/friend sessions. Its former hardcoded ten-iteration loop failed by reading a ninth puzzle after the eight-pick run had already completed. A mocked full HTTP regression now exercises that operational gate in ordinary unit CI; the historical ten-pick game/browser gates remain separate and unchanged.

## Interrupted picks and latency

Admin → Overview → Pick recovery loads the last 30 Pacific dates on demand. Each supported client uses a fresh random context for one mounted decision. The numerator for first-attempt failures includes interrupted submissions and recoveries, even if only the recovery event arrived. The denominator is distinct reported decisions. Recovery counts those failures confirmed saved by a later read or successful retry. Duplicate outcomes collapse. The report excludes known QA and linked Admin players. This is client-reported, best-effort telemetry. Offline events, remounts, window boundaries and older clients can affect both rates. No card, result or run identifier is needed by this calculation.

The launch watcher reports separate gameplay and Admin p95 and p99 status bands for each window. They use the existing slow-request threshold and do not trigger new alerts. In a private operator session with the existing Cloudflare telemetry credential, run `node scripts/private-gateway-latency.mjs 1` for aggregate milliseconds over the last hour. The range is 1–24 hours. Keep the output private. The command reads the same verified windows as the watcher without changing its coverage state.

Estimates use nearest ranks with inverse sampling weights. Each routine 10% sample represents ten requests, each fully retained request represents one. Preflights are excluded. A percentile is unavailable below 20 actual samples for p95 or 100 for p99. Admin traffic can take longer to reach those counts. Comparisons across the route classification rollout can undercount Admin requests. The quota timeout, retry rules, coverage watermark and incident thresholds are unchanged.

## Daily result sharing

Admin → Growth → Sharing and referrals counts visits separately from distinct linked accounts or guest identities. A first-ever player must have a server-attributed result-share start on their earliest eligible Daily session across all dates, formats and releases. Even an unfinished earlier Daily disqualifies a repeat starter. Practice, test and Admin sessions are excluded. The visitor conversion rate uses only identities observed in both groups during the selected period. Events may arrive out of order or be lost.

Completion uses saved answers on that exact first run. The return denominators include only first-run finishers with a fully elapsed Pacific next day or seven subsequent dates. Any other completed Daily within the relevant window counts once, across formats. The separate run funnel preserves event-based completions.

Only explicitly tagged attempts contribute to the destination breakdown. All-three links open Regular from any result screen and appear only in All Dailies. System acknowledgements, dismissals, chooser openings, failed operations, unknown responses and successful clipboard writes describe local actions. They cannot establish message delivery. No new link identifiers, message text, recipient data or clipboard content are collected.
