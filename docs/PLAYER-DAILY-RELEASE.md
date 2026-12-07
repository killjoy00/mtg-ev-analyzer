# Player-calibrated Daily release control (#1986)

The persistent reviewed state is `.github/player-daily-selection.json`. It
starts at `{"mode":"off"}`. Prediction precomputation
(`PACK1_PLAYER_DAILY_PRECOMPUTE`) is separate and cannot activate selection.

The secure-account release workflow resolves the persistent mode, validates
any explicit request, and verifies the currently deployed Draft Run API's
quick health before changing anything. Both development and production
deployments explicitly set `PACK1_PLAYER_DAILY_SELECTION` on draftrunapi only.
Quick health exposes just the effective boolean
`player_daily_selection_enabled`; it uses the exact same predicate as the
generation code. The release checks verify this and the exact revision
directly and through the public gateway. Neither health check generates a
Daily or exposes prediction receipts.

## Owner-approved sequence

1. Review and merge the research/integration stack only after authorization.
   Adding the dormant mode file is not a release trigger.
2. Use the existing protected secure-auth release request to install the
   additive migration and runtime with mode off. Verify the health marker.
   An older runtime without the marker may only be bootstrapped off through
   this protected path.
3. After separate approval, enable precompute and run/verify the production
   refresh for unpublished serving dates. Reconcile model, calendar, corpus,
   snapshot, revision, counts and completed batch identities.
4. Only after owner approval, change the persistent mode to
   `{"mode":"on","owner_approval":"<public approval reference>"}`
   and update the existing protected release request with
   `"player_daily_selection":"on"`. Both files must agree. Run the established
   main-only, protected environment release, verify both runtimes and gateway,
   and verify the first newly generated Dailies. Do not regenerate schedules.
5. To roll back, return the persistent file to `{"mode":"off"}` and explicitly
   request `"player_daily_selection":"off"` in the protected release request.
   No cache or migration rollback is needed. Published schedules, receipts,
   model coefficients and historical grades remain unchanged.

Do not include private owner messages or credentials in approval references.
Unrelated secure releases read the persistent file; omission of the optional
request field does not reset mode. The manual function-promotion workflow
reads current main's mode before checking out its pinned revision, requires
agreement, and refuses a production mode change (including a missing runtime
marker). Use the protected release for mode changes, including rollback.
The two release workflows share the release concurrency group.

The code/CI tests exercise both effective modes and rollback on fixtures.
They do not authorize or perform any real production deployment.
