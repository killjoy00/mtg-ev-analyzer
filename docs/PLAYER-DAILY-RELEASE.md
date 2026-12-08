# Player-calibrated Daily release control (#1986)

The persistent reviewed state is `.github/player-daily-selection.json`. It
starts at `{"mode":"off"}`. Ongoing production prediction refresh follows
the reviewed mode. The optional `PACK1_PLAYER_DAILY_PRECOMPUTE=1` repository
variable only permits an explicit manual production precompute dispatch while
mode is off; it cannot activate selection. Manual development precompute
remains available.

The secure-account release workflow resolves the persistent mode, validates
any explicit request, and verifies the currently deployed Draft Run API's
quick health before changing anything. Both development and production
deployments explicitly set `PACK1_PLAYER_DAILY_SELECTION` on draftrunapi only.
Quick health exposes the effective boolean using the same predicate as
generation. Direct runtime and gateway checks verify it and the exact
release revision. Neither health check generates a Daily.

## Single owner-approved rollout

1. Review and merge the research/integration stack only after authorization.
   Adding the dormant mode file is not a release trigger.
2. After owner approval, set the persistent file to
   `{"mode":"on","owner_approval":"<public approval reference>"}` and update the
   existing protected release request with `"player_daily_selection":"on"`.
   Both files must agree. Keep unrelated release settings unchanged. The
   existing main-only protected release is the only activation path.
   A healthy legacy runtime with a valid release revision and no mode marker
   can transition directly on only with the explicit matching protected
   request. Missing or malformed health is not authorization.
3. On development first, apply and verify ledger-managed additive migrations,
   refresh prediction batches, then run read-only verification for current
   and next unpublished Pacific serving dates. Check exact model/calendar/
   corpus/snapshot/revision identities, completed row counts against eligible
   inventory, and an eight-round prepared live draw without publication.
   Failure prevents the enabled Draft Run API deployment. Deploy on and
   verify direct health and SHA.
4. Repeat migration, refresh and verification on production before the
   enabled Draft Run API deployment. Verify direct and gateway health and
   exact revision. No separate disabled production deployment is required.
   Scheduled and successful upstream-workflow refresh follows reviewed mode.
5. Verify the first newly generated Dailies. Never regenerate published dates.
   Check selection version, eight-round receipts, fallback and latency. Live
   repeat history and the publication revision lock remain authoritative.
   If inventory changes after preflight, existing safe legacy fallback applies.

## Rollback

Return the persistent file to `{"mode":"off"}` and explicitly request
`"player_daily_selection":"off"` in the protected release request. Rollback
requires one full protected release run; verify both runtimes and gateway.
No cache or migration rollback is needed. Existing schedules, receipts, frozen
model coefficients and historical grades remain unchanged. Missing or stale
batches trigger existing legacy fallback without a deployment. That does not
disable reviewed mode and is not a substitute for verified rollback.

Do not include private owner messages or credentials in approval references.
Unrelated secure releases inherit persistent mode; omission of the optional
request field does not reset it. The manual function-promotion workflow
reads current main's mode before checking out its pinned revision, requires
agreement, and refuses a production mode change (including a missing runtime
marker). The two release workflows share the release concurrency group.

Tests exercise both modes, rollback authorization, scheduled-mode resolution
and release cache preflight on fixtures or a disposable database. They do
not authorize or perform any real production deployment.

## Monthly prediction cache (owner decision 2026-12-08, #2018)

Serving uses set age in whole calendar months. Daily prediction batches are keyed by the first of their month (plus model, calendar, snapshot and serving revision) and are prepared for every set a Daily can draw: all Live regular sets for Mixed, the newest set for Latest, and Powered Cube. One preparation therefore serves every Daily in the month. A new set release (release calendar change), a corpus/serving revision change or a new month needs a new preparation; refresh covers today and tomorrow, so it is done a day ahead whenever it runs. Retention keeps the current and future months, and the previous month for two days after it ends.

Rebuilds no longer depend on GitHub's schedule. The Neon maintenance trigger checks the cache every 10 minutes and starts both precompute workflows when a batch is missing, including after a set is activated or paused. See [player difficulty cache recovery](NEON-SCHEDULERS.md#player-difficulty-cache-recovery-2018).
