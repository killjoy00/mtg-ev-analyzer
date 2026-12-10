# One Pack One Patreon Publisher

There is exactly one supported Windows application, one Pack One pairing and
one PostyBirb session for the non-recap Patreon articles. Native recaps use a local creator-editor session in the same application. The separate reviewed
Windows releases from #1793/#1797/#1800 are superseded. No database login,
Patreon API token, secondary installer, additional startup task, or separate
publisher process is required. The user should not install the older packages.

## Operator experience

1. Close any previous Pack One helper. The unified application locks both
   previous process-lock paths; no legacy instance can run alongside it.
2. In Admin > Patreon, download the reviewed **Pack One Patreon Publisher for
   Windows** ZIP, extract it, and open PackOnePatreonPublisher.exe.
3. Reuse the existing DPAPI-encrypted pairing from the same Windows account,
   or generate a single pairing code in Admin and paste it locally. Confirm
   the original player publication notice commitment in Admin. Check
   connection, then enable automatic posting once.
4. The application retires legacy auto-start and disables the old automatic
   setting without erasing its Wednesday journal. The existing PackOneWeekly
   Windows sign-in registration now points to the unified executable.
   Keep only this application and PostyBirb running.

The supported editorial schedule covers recap, Pick of the Week and season posts.
Older publisher builds may still display a Lab status; Pack One Lab was retired
by the owner on November 30, 2026, and is not an active or planned publishing lane.
Do not interpret a legacy status or an existing code path as authorization to publish.
"Not connected yet" for a supported format means its integration is not shipped.

## Shared integration contract for supported formats (#1795 and #1796)

The single packaged entry is scripts/pack-one-patreon-publisher.mjs.
It authenticates the current owner pairing through the existing
/v1/weekly-publisher status operation before any automatic submission.
It calls the lanes sequentially, with the same call(action, params) function and, for non-recap lanes,
bridge(action, post) function from scripts/pack-one-weekly-private-runner.mjs.
Never start another process or run a competing cloud publisher. Failed
individual lanes do not suppress independent due work after authentication.
Revocation stops all new ticks; it cannot undo an external handoff.

- Monday: runPairedNativeTick({call}); native headings, inline panels, separate receipt and two-stage server-side name admission, at noon Central. Requires one local creator-editor sign-in and verified native activation.
- Wednesday/Thursday: pick-tick on the same pinned bridge; only a current v2
  immutable aggregate manifest is eligible, with the original Wednesday
  journal and provider confirmation. No legacy daily v1 submission.
- Season Results & Awards and Midseason Set Guide: the #1803 export
  runPairedSeasonTick({call, bridge}) is discovered automatically once merged.
  Preserve server-authenticated stable season receipts, exact approval,
  name admission and public reconciliation. The lane serves both types.
- Retired Lab (#1791/#1792): retain historical articles, approval records and
  publication receipts. Existing code may remain for safe reconciliation of
  previously admitted handoffs; do not generate, approve, admit, or schedule
  new Lab posts. Keep the server-side publication gate
  `PACK1_LAB_PUBLICATION_ENABLED` unset or false. Confirm deployed configuration
  privately; the gate defaults off in source, but this documentation change is
  not verification of production settings or any previously queued external
  publication. Do not disable the unified publisher or the other content lanes.

A lane returns {status: ...} with a fixed code; no raw exception text or
article content in launcher stdout. Extend the dispatcher's fixed status set
and GUI mapping together when adding statuses. Article-specific server
checks and supported media/caption validation remain mandatory; this shared
dispatcher does not weaken them. New article shapes require reviewed source
updates to the single package, not another executable or credential.
The only child bridge is the existing stdin-only WeeklyPrivateBridge.exe
inside the bundle; it is not a separate application for the user to manage.

## Release

The existing weekly-private-windows.yml workflow is the single reviewed
publisher build. It packages the unified entry and its tracked import graph,
tests both weekly lanes and the actual Chromium rendering, checks Windows
DPAPI and runtime completeness, then publishes the main-only
patreon-publisher-windows-<revision> release containing
PackOnePatreonPublisher.zip and PublisherSHA256.txt. The old
patreon-desktop.yml workflow is regression-test-only; it publishes no helper.
The Admin page only links to this unified tag and asset pattern.

The existing paired backend deployed in #1802 is reused; this consolidation
does not need a new database migration or service credential. First
new-format public posts remain subject to local setup, scheduled eligibility,
provider confirmation, and public presentation verification. Do not call a
passing build a live publication. Keep #1790 open through live acceptance.

Native recap cutover and deleted-edition reconciliation are documented in PACK-ONE-WEEKLY.md. One-time local creator-editor connection is distinct from the existing PostyBirb session; no second application, pairing, remote profile or credential export is supported.

## Editor-only maintenance and resumable diagnostic

The current Windows runtime stores the Patreon editor integration as a separate reviewed JavaScript module. The `weekly-editor-update.yml` workflow tests the native protocol, Chromium UI regression and actual Windows update behavior, then publishes a versioned `patreon-editor-update-<revision>` release with `PackOnePatreonEditorUpdate.zip` (hard maximum 256 KiB) and its SHA256. Editor-only changes no longer trigger the full Windows packaging workflow; shell, protocol, dependency or asset changes still require the full reviewed bundle. The first architectural change may trigger both builds. No automatic or remote code execution is introduced.

Close the running publisher and extract the small ZIP into the existing folder containing `PackOnePatreonPublisher.exe` and `runtime`. Double-click `UpdatePublisher.cmd`. It uses the already installed Node executable, verifies the fixed editor payload SHA256 and all other packaged source/asset hashes, holds the existing Windows publisher lock, and atomically replaces the one editor module in both the selected folder and its matching installed base-revision copy (if present). It refuses incompatible or linked files and rolls back on failure. The base runtime revision, pairing, browser session, receipt ledger, startup registration and other publishing lanes are unchanged. Reopen the same executable. Only dependency-incompatible changes need a new full release. There is no need for a new pairing or Chromium download.

With native recaps paused, `Test Patreon editor (draft only)` now records the exact numeric ID and synthetic manifest fingerprint of its own new draft in `%LOCALAPPDATA%/PackOneWeekly/native-diagnostic-checkpoint.json`. Subsequent tests reopen that same draft, reverify creator/title, infer the completed image prefix from the persisted exact synthetic article and remaining markers, and resume from the next marker or uniquely located cleared insertion line. It never reuses a draft selected by title or search, never assumes an uncertain upload failed, and refuses changed/ambiguous or unrelated content. A draft created before this checkpoint capability cannot be adopted automatically. On completion, delete the synthetic draft in Patreon Library; if a new diagnostic is needed after deletion, run `ResetDiagnosticCheckpoint.cmd` and confirm. This deletes only the local checkpoint, not any Patreon draft. Real receipts and production publication are never resumed this way.

Each diagnostic records a bounded structural report in `%LOCALAPPDATA%/PackOneWeekly/native-diagnostic-report.json`: fixed failure stage/code, image index, known label matches, bounded counts and enumerated tags/roles. It excludes actual text, arbitrary HTML/attributes, screenshots, account information, draft IDs, URLs and credentials. `CopyDiagnosticReport.cmd` reconstructs the approved schema and copies it for sharing if a test fails; no report is transmitted automatically. Live provider acceptance is still necessary; CI uses a synthetic browser fixture, never an authenticated creator session. Native recaps remain paused until the draft-only diagnostic passes, abandoned synthetic drafts are removed and the owner explicitly rearms the existing protected receipt.

## Pick of the Week editorial title and edition identity (#2040)

New weekly Pick manifests retain the Wednesday `publication_day`/Thursday recovery, original source date in the article body, and immutable media. The visible title is exactly `Pack One Pick of the Week`. New v2 manifests add `publication_key` (`pick-of-week:<Wednesday>`) and `edition_sha256`, a SHA256 of the fixed ordered campaign/window/source date/body/image tuple independent of title. Python validates the exact key and fingerprint and accepts bounded server-defined headline text, rather than a compiled title or a required date. Future headline-only edits apply to newly frozen weeks in `scripts/patreon-weekly-pick-feed.mjs` and need no desktop release. Frozen legacy dated manifests and journals are unchanged; pending or ambiguous handoffs remain non-retryable. The existing journal path is still Wednesday, with identity fields retained in new states. Local PostyBirb history matches full edition caption and distinguishes proven older editions; unknown matching captions fail closed. The read-only Patreon API asks for its supported `content` field and matches the exact normalized caption, publication window and retained public post ID across complete pagination. It refuses current, renamed, unpublished, duplicate or uncertain matches; unrelated lanes retain their existing exact-title semantics. Do not edit older public posts, regenerate frozen editions, manually publish a test, or trigger an additional live publication. Verification is due at the next authorized Wednesday/Thursday run, independent of #2021.

**One-time combined upgrade for the current installed release:** #2040 changes the already-compiled `WeeklyPrivateBridge.exe` and shared read-only `patreon-post-read.mjs`, so a normal editor-only overlay cannot migrate the old runtime. The full reviewed build also publishes `PackOnePatreonPublisherUpgrade.zip` (maximum 40 MiB) for the exact existing base `b618b2fa7e1807b11d999e10c5ca941b6fc90795`. It contains the reviewed new editor, reader, bridge and local updater only; no replacement shell, Node, Chromium or dependencies. It verifies exact base revision, compatible unchanged files and all payload hashes before writing, replaces the bridge last, rolls back ordinary failures and updates the matching installed copy. Use this single compact upgrade instead of the 400 MB installer; other incompatible bases must use the complete release. Subsequent editor-only ZIPs retain the 256 KiB limit. Future Pick headline-only changes require neither kind of desktop update.


## Cumulative native publisher overlay (#2021)

The v6 compact editor overlay supersedes the v4/v5 editor updates for their
exact supported runtime bases. It includes the single-tab editor fix, removal
of the Weekly standings explanation (not a scoring change), and native Pick
of the Week and Midseason Set Guide capability. The Windows workflow verifies
direct upgrades from both compatible bases, exact payload hashes, the existing
pairing and login, and the actual Chromium editor flow. The compact update
does not replace the application or install another browser. Do not install
it until the matching guarded backend release (including migration 0106 and
the shared Weekly editorial change) has passed live verification. In
particular, a new client must not be paired with an old backend that lacks the
new transport status protocol. Keep the existing publisher running until the
coordinated update window.

The new native transports are dormant by default. Shipping the capability
does not activate either new format, publish a test, change schedules, or
authorize removal of PostyBirb. After the owner installs the cumulative
overlay, verify the installed version, existing pairing and creator-editor
connection, and the already authorized Weekly and Season Results live lanes.

- Pick: retain the Wednesday/Thursday window and the date-free title. Review
  the existing edition feed and local journal for an unused future Wednesday
  before setting `NATIVE_PICK_FROM` in `patreon-native-pick-policy.mjs` via
  the coordinated, reviewed server and feed release. Never move a frozen
  legacy edition between transports or reuse an uncertain handoff. The
  native-only feed marker fences legacy writers; a local legacy journal for
  the same edition blocks the native send. The v6 client uses the server
  transport decision, so the cutover itself needs no second Windows ZIP.
- Guide: retain the existing owner approval, frozen evidence, season key,
  schedule and public reconciliation. Separately review the future eligible
  milestone and absence of an existing frozen or handed-off legacy run before
  setting `native_guides_enabled_from` in the existing protected season
  configuration. Leave it unset until cleared. Never change the transport of
  an existing receipt, bypass approval or create an early guide.
- Acceptance: verify each real scheduled publication against its exact
  receipt and signed-out desktop and mobile presentation. Keep the legacy
  bridge and PostyBirb installed until all four active native formats have
  passed live acceptance. Retain immutable historical receipts, outstanding
  removal/reconciliation evidence and the disabled Lab gate. Only then remove
  the obsolete runtime, installation, startup and Admin dependencies in a
  reviewed cleanup under #2021.

This is a release and cutover checklist, not evidence of deployment or
publication. If an edition has an uncertain handoff, stop its new submission
and reconcile the exact original; never compensate by publishing a duplicate.

## Owner-reviewed editorial drafts (Friday cumulative update)

The paired Windows entry now runs the four native article lanes only. The
server's explicit one-way draft-review activation is required; an older or
unmigrated backend fails closed. Close old publishers before enabling in
Admin > Patreon > Draft review. The compact overlay retains the existing
Windows shell, which may still display older posting/PostyBirb wording and
"receipt exists" for a saved draft. PostyBirb is not called by the new entry.
Use the owner review list and notification for actual saved-draft status.

The original edition receipt and name admission precede all named creator
content. The exact Patreon draft ID is registered before text insertion.
The editor stops after Saved, re-verifies the creator, reopens the same draft
in the same tab and verifies text, links, media and audience. It never calls
Next or Publish in draft mode. Partial/ambiguous drafts remain reserved;
do not re-run a different draft. Inspect the exact registered draft and use
the existing sanitized diagnostic report. Owner edits are not represented
as exact original-manifest publication receipts. The owner checks current
name permissions before manually publishing; existing pending-name/deletion
bookkeeping stays intact. A manually changed post needs owner reconciliation.

Only a complete verified draft is eligible for one private owner email using
the existing transactional sender and currently verified paired owner email.
The ledger stores no email address or named article copy. Retries use the same
provider idempotency key within a bounded 23-hour window, and never create
another draft. Ambiguous older sends, changed destination or name permissions
require review. No CI email or actual publication is authorized.

Schedule (Central): Monday noon recap; Wednesday 9 a.m. Pick with Thursday
fallback; midseason 25 days after actual season start, noon (existing exact
guide evidence approval remains required); finale noon on successor game day.
The December 9 Pick is canceled with no Thursday backfill. December 16 is the
first future native-only Pick edition. No past-season catch-up. Lab is retired.
