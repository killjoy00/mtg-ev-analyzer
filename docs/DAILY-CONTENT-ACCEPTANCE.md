# Daily content candidate development acceptance

The development candidate keeps the reviewed difficulty settings and the existing prediction model. The [independent review and frozen tests](https://github.com/killjoy00/mtg-ev-analyzer/blob/725cb32affb402ca721c119e75f3b6e218cd68b6/research/daily-content-replay/FINAL-DEVELOPMENT-REVIEW.md) explain the reasons for the candidate.

## Scheduling

1. Keep the original randomized difficulty placement when it fills a valid Daily.
2. At the ordinary 97.5% raw V7 cap, try moving Easy within the early rounds and Hard within the late rounds. Use the allowed difficulty substitutions when the exact mix still cannot fill.
3. With source and decision exclusions still active, repeat the placement search under 99% and then with the raw cap removed only when the preceding tiers cannot fill. Enforce the calibrated band, serving eligibility, set allocation, and distinct-source rules at every stage.
4. If all cap tiers fail, use the current source-window fallback, then the current decision-window fallback. Within each tier retry the ordinary cap first. The last shortage trade-off was not observed in the historical stress replay. It is covered by a fixture.
5. Run D24 with the bounded content preference and seven-day answer safeguard. D24 swaps cannot move a selected round to a looser cap tier. The answer safeguard protects a fresh answer from being replaced with a recent answer.

The offline producer uses complete prediction batches and the full environment reference. It writes compressed per-set candidate groups and the exact D24 target quantiles on an immutable prediction identity. The runtime reads only the sets on the slate, rechecks each selected puzzle against live serving eligibility and the prediction and feature values, and uses the existing guarded publication statement. Active content caches also make a live V7 raw findability edit invalidate the revision. Missing or invalid content data falls back to the current player selector. A selected candidate only persists with its full receipt and a matching serving revision.

## Development and release

The candidate requires the existing player selector. Isolated development accepts `PACK1_DAILY_CONTENT_CANDIDATE=development`. The protected release installs the reviewed `on` or `off` mode from `.github/player-daily-content.json`. Sampled D24 reference data from the earlier development harness cannot activate this path.

The development workflow provisions an expiring copy of development and applies the same ledgered migration plan used for release. It checks migration retries, catalog reuse, read-only preflight, and feature invalidation. It then suspends compute and runs the scheduler in release mode with the worker's Neon HTTP query adapter. The checks cover cold and warm new Dailies, duplicate delivery, provenance, rollback, and a genuinely overlapping revision change observed by PostgreSQL. Timings include the CI runner's network route and database wake-up, where measured.

For a development preparation outside that workflow, apply migration `0106_daily_content_cache.sql` on an isolated copy and prepare the standard prediction batches for the intended serving day. Run `node scripts/packone-materialize-daily-content.mjs YYYY-MM-DD` with the development candidate variable and that copy's private `DATABASE_URL`. Rebuild the candidate catalog after changing the content version or its inputs. Cache rows are deleted with their parent prediction batch. Existing published schedules and scoring do not require this cache.

After explicit owner approval, set the persistent mode to `on` with its approval reference and include `"player_daily_content": "on"` in the reviewed protected release request. The workflow applies `player-daily-content-release` and refreshes and verifies the unpublished Daily dates before deploying each target. The ordinary prediction refresh also prepares content catalogs while the reviewed mode is on. Quick health reports the effective mode and exact release revision.

For rollback, use the protected release with the persistent and requested content modes set to `off`. The base player selector continues to generate new Dailies and existing schedules and receipts remain available. Manual promotions preserve the effective production mode.
