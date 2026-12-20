# Pack One mobile release runbook

Updated 2026-12-11 (CST); older release checkpoints remain historical.

This is the owner runbook for Pack One mobile releases. It covers normal releases, emergency fixes, rollback/containment, and the external release-security boundary. For the latest recorded Settings/Stats TestFlight checkpoint, see [current state](CURRENT-STATE.md#december-1-2026-my-pack-one-mobile-settings-and-stats-testflight). The [iOS 1.1 exact-build inventory](mobile-ios-1.1-testflight-inventory-2026-10-10.md) is a historical record.

## Plain-English meaning of the release-security requirement

The goal is simple: **a random branch, pull request, or compromised workflow should not be able to publish Pack One using Apple/Google release credentials.**

Repository code already enforces:
- publishing only from `main`
- checked-out commit must still equal current `origin/main`
- publishing jobs use the `pack-one-mobile-release` GitHub Environment
- PR jobs are validation-only and cannot publish
- release-request files create reviewed, auditable triggers

Current external-boundary status for the 1.0 launch:
- `pack-one-mobile-release` is restricted to `main`; required reviewers are intentionally disabled.
- Google Workload Identity Federation is narrowed to the Pack One repository + `refs/heads/main` + `pack-one-mobile-release`. Non-publishing Google Play access probe run `37017937127` passed after the change.
- Re-scoping the existing Apple release secrets into the Environment is explicitly owner-declined and non-blocking. The owner does not want those values regenerated solely for re-scoping. Do not reopen that as #575 owner work unless the owner explicitly changes the decision.

Repository workflows remain fail-closed around current `main` and the release Environment.

## Plain-English meaning of the release-operations requirement

This is not more product engineering. It is the written checklist for:
- how to ship the next version
- how to issue a hotfix
- how to stop a bad release
- how to force old clients to update if the backend must retire them

This file satisfies that operational-documentation requirement.

## Permanent device QA policy (owner decision, December 11, 2026 CST)

Physical-device installation and acceptance are optional supplemental QA for both Android and iOS, including normal releases and hotfixes. Lack of physical-device testing is not a release blocker and does not require a per-release waiver. Record actual physical results when available, otherwise `not performed (optional)`; never infer them from CI, an emulator/simulator, TestFlight, or Play availability. Earlier physical-acceptance gates in historical checkpoints, #575 and feature inventories are superseded by this policy, not retroactively marked passed.

Retain all reviewed exact-main build/CI checks, applicable automated and emulator/simulator product/account/upgrade regression coverage, signed-artifact and store/provider verification, independent reviews, privacy/Data Safety and platform-required testing/review obligations, and explicit owner authorization for public distribution. Do not bypass protected environments or provider approval. Investigate known regressions on their merits; physical testing being optional is not permission to ignore failing checks or unresolved release-critical defects. Separate production auth, billing, and policy requirements still apply.

### Optional performance comparison

Use the same phone, OS, connection, account state and content for each pair
of builds. Record the build and device family without identifiers. Measure
five cold launches and five warm returns per build, in alternating order.
Time the first usable Daily screen, then open Practice, complete one round
and return home. Use the same route for the next run. Keep first-install
and first-download costs separate.

On Android use Android Studio startup tracing, Memory Profiler and frame
timing. On iOS use Instruments App Launch, Allocations and Animation Hitches.
Count requests by route family with the platform network inspector where
supported. Record the median and range for startup, peak memory and request
count plus frame-time percentiles and missed frames for the interaction.
Keep raw traces private. Mark unavailable measures as unmeasured. Keep
simulator, test-renderer and installed-device results in separate groups.

## Versioning

- iOS and Android have **independent user-facing marketing versions**. `mobile/store-release.json` targets **iOS 1.7** and **Android 1.0** for the reviewed release candidate. The Expo base version in `mobile/app.json` matches the Android target; production iOS generation uses its explicit override. The target versions do not establish store availability.
- A replacement build within the same App Store/Play marketing version advances only the platform build number/code. Never interpret TestFlight 1.1 as an Android 1.1 rollout.
- Change a store marketing version only for a separately intended new version (for example `1.0.1` or `1.1`).
- iOS `CFBundleVersion` and Android `versionCode` advance for every store upload.
- Store-aware allocators choose monotonic build numbers/codes and must remain the source of truth.

## Exact-main source freeze before signed candidates

Before either platform's final signed candidate is uploaded:

1. Freeze the intended release source on reviewed `main`, including mobile code, release-workflow changes, release documentation, and any product data/source changes that must ship with v1.
2. Run the store-free `Mobile exact-main RC smoke` workflow for that exact `main` SHA. If main moves before the manifest is written, use manual dispatch or update the reason in `.github/mobile-exact-main-rc-request.json` through a reviewed PR. The file only triggers the unsigned two-platform workflow on merge.
3. Require all four stages to pass: exact-main deterministic validation, unsigned iOS production archive, Android production bundle, and the final evidence job that re-fetches `main` after both native builds.
4. Record the SHA/version/artifact evidence in #575.
5. Treat later `main` movement as invalidating final-source status **only when it changes shipped application/runtime code, native configuration, dependencies, build inputs, or release behavior that affects the binary**. Documentation-only and store-control-only changes do not require a new binary when a reviewed compare proves the shipped app bits are unchanged; record that equivalence in #575.

The store-free smoke proves source/build reproducibility only. It never substitutes for signed store processing, or establishes optional physical-device acceptance.

## October 10 iOS 1.1 TestFlight checkpoint (not a public 1.1 release)

Signed iOS 1.1 build **100733**, source `67c6d25917f3e8b632922b80c7a5479ca897af9f`, successfully uploaded to Apple and was processed `VALID` / `APP_STORE_ELIGIBLE` in [run 38075036098](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/38075036098). Owner observes it in TestFlight. The **overall workflow failed** on the separate version-attachment step because **App Store version 1.1 was not found**; its internal beta-group association was not independently proven by this finalizer. **No 1.1 App Review submission or public release** is established. Preserve the separate 1.0 review; its current state requires a fresh Apple read.

Compared to main `ae0bbaf84773d25e9ccb543752c53745f14f2e33` (October 11), build 100733 (and Android 100740, same source) still has the latest merged native app code; the only later `mobile/` edit is Android release tooling. It includes Beat the Creator, native About/legal/account-navigation repairs and peer-comparison UI. The peer API route is **live** since #1136's backend/Cloudflare release, and #1139's trophy-record text is served by the backend; neither needed a new native build. Physical signed-device verification and store launch gates remain in #575. For the exact included/excluded feature matrix, see [iOS 1.1 exact-build feature and release inventory](mobile-ios-1.1-testflight-inventory-2026-10-10.md).

Separately, Android **1.0/100740** (same source `67c6d259` as iOS 100733) was uploaded to the Google Play bundle library and, on October 11, authorized for promotion to the existing `production-access` closed-test track, replacing 100698 (see #575 for the run). The promotion replaces only the track's release; keep testers continuously opted in for the 14-day Production-access requirement.

## November 7 Android candidate (100963 on production-access)

Built from main `0b32b1e5`, whose native source is the #1499 web-parity merge `e0e4b543`, after exact-main RC smoke [run 42424772116](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/42424772116) passed. The signed bundle was built by [run 42426407405](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/42426407405) (#1502). Next, the pinned existing-AAB workflow imported it without a track ([run 42428456928](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/42428456928), #1503). Last, it was promoted to the existing `production-access` track ([run 42428588837](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/42428588837), #1504) with `completed` and no Console rollout, replacing 100772. Internal Testing stays on 100925. The one-time `android-upload-existing-aab.yml` import workflow was retired after the successful import. For another candidate, use the reviewed release process and create a newly scoped, explicitly guarded import rather than re-triggering the completed one-off.

## October 12 candidates (iOS 1.1/100765, Android 100772)

Both were built from `f449b8b0b36c77b7d7d219f5de53842871f848ec`. Android 100772 went through the pinned existing-AAB upload ([run 38197217062](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/38197217062)) and the closed-track promotion ([run 38197383817](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/38197383817), `completed`). iOS 100765 is `VALID` / `APP_STORE_ELIGIBLE` ([run 38195844543](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/38195844543)); the finalizer still finds no App Store version `1.1`, so select the build on 1.1 by hand.

## October 11 Insights candidates (iOS 1.1/100758, Android 100765)

Both were built from `23e9f1616ac833e8b02118b6e53ebf3e5ed252a4` (native source matches the #1156 Insights merge). Android 100765 went through the pinned existing-AAB upload ([run 38184796542](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/38184796542)) and the closed-track promotion ([run 38184975694](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/38184975694)), which ended `completed` with no Console rollout. iOS 100758 reached `VALID` / `APP_STORE_ELIGIBLE` ([run 38183073771](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/38183073771)), but the finalizer again found no App Store version `1.1`. Until the version record is fixed, expect that last step to fail on every TestFlight upload, and confirm TestFlight availability by hand.

## Pack One 1.0 release checkpoint (historical October 4 signed repair candidates)

Earlier October 4 repair checkpoint: #910 merged as `ae70e2af79b804c137b8c289c2a1b0535e5c76dd` after native run `37232560582` passed Android/iPhone/iPad verification and image review. Exact-main RC smoke `37235554314` passed including the final manifest. Secondary return-path correction #955 passed native run `37236842723` (25 Android checks; 14 scenes plus text growth on each iPhone/iPad) and merged as `f0f30c939d1016c70f5d3548d46b0b8b3f839e79`. Fresh exact-main smoke `37239878233` passed all four stages, including the final exact-main manifest. #951 passed fresh checks and merged as `f721389d392867cc43c342c07ecddfc20c9f28f8`, with unchanged mobile and binary workflow inputs. Signed upload runs `37240960344` (iOS) and `37240960371` (Android) use that release source; upload, tester availability and physical acceptance must each be recorded separately. The October 2 builds below predate both #890 and #910 and cannot establish acceptance for those changes. Current native evidence and remaining gates are tracked in [the repair ledger](mobile-native-ux-repair-575.md) and #575.

Final signed binary source: `747478440400e242aae32469d6ed18f1785b591d` (protected #963 merge). The mobile app, native configuration, dependencies and binary build workflows match certified runtime `3a8244eb0568769c133365ea2821d512c62a3515`; exact-main certification run `37244011180` is attributed to that earlier SHA, not relabelled as the delivery source. Concurrent #961 operations and #962 admin/backend work are preserved. Later #964/#965/#966 change release controls/probes and the gateway release request, with no mobile binary-input or supplied web-reference changes. #962 changes the production smoke contract, not the mobile binary inputs. Later #969 changes hosted social-preview metadata and assets, including index.html Open Graph/Twitter image references; it does not change visible homepage UI or mobile binary inputs. The final control-source refresh through #971 preserves that work.

- **iOS 1.0 / 100505:** signed run `37247429564`, Apple build `ba5e31a1-8e53-4123-b014-dcd883d83171`; `VALID`, `APP_STORE_ELIGIBLE`, attached to editable App Store 1.0, and verified internal `IN_BETA_TESTING` with the existing all-builds group. No tester/group mutation or App Review submission. External `READY_FOR_BETA_SUBMISSION` is not external distribution.
- **Android 1.0 / 100491:** signed Internal run `37247429578` accepted and committed the bundle as draft; exact-version promotion run `37249437434` reports existing `production-access`, `completed`, `committed=true`, `requiresConsoleRollout=false`, `createdTrack=false`. No rebuild, tester/country/track change or Production release.
- **Store images:** final main-source capture `37244011193` passed every job. All 17 original Android/iPhone/iPad/membership images were individually inspected and approved. Apple replacement run `37251116289`, after processing-only fix #971, verified five iPhone, five iPad and the subscription review image after provider processing/order checks. Play run `37249880752` committed and independently verified five phone screenshots and the identical approved icon; feature graphic untouched.

Original provider results and source-attributed delivery metadata are retained in [mobile-evidence/575-native-3a8244eb/README.md](mobile-evidence/575-native-3a8244eb/README.md). Prior core repair builds iOS 100500 / Android 100488 remain historical evidence and exclude #960. Physical upgrades for the **historical October 4 repair certification** targeted iOS 100505 / Android 100491. For the current iOS 1.1 candidate use 100733; for Android, confirm the tester device shows 100740 after the October 11 closed-track promotion.


Historical distributed candidates, as of 2026-10-02:
- iOS post-#837 candidate: build `100415`, source `fa588b40bc380946735385abfac0ff52586e1873`. Run `36957484955` completed successfully; App Store Connect reports `VALID` + `APP_STORE_ELIGIBLE`, and build `100415` is attached to App Store version 1.0.
- Android post-#837 candidate: versionCode `100444`, same source revision. Build run `36957485029` produced the signed production AAB; exact-artifact run `36965315032` uploaded it unchanged and promoted it to Closed Testing `production-access`, where Google reported `releaseStatus=completed`.
- Apple public availability is **United States + Canada only** and remains manual release.
- Google Play first-launch console setup is complete for the currently available forms/settings, including Ads, App access/Sign-in details, Target audience/content, IARC, Data Safety, listing/assets, and Production countries **United States + Canada**.
- The remaining Google owner gate is the closed-test qualification period, followed by the Production-access application when Google enables it.
- Owner-only non-device state is maintained in `docs/mobile-store-submission.md`. Physical-device acceptance remains separate.

## Apple Elite subscription prerequisites

Before an iOS candidate can be treated as release-ready:

- App Store Connect must contain an auto-renewable subscription in a Pack One Elite subscription group with product ID `pro.packone.app.elite.monthly`.
- The App Store, not the binary, owns the live price and billing-period display. Configure the intended territory pricing and localization in App Store Connect and attach the subscription to the app version as required.
- Configure App Store Server Notifications V2 for both Production and Sandbox to `https://api.packone.pro/growth/v1/apple-subscriptions/notifications`.
- The subscription must be cleared for sale/testing under the required Apple agreements, tax and banking state.
- Do not treat a successful StoreKit sheet as entitlement proof. The backend must verify the Apple-signed transaction before the app finishes the transaction; gameplay continues to authorize only through server capabilities.
- Patreon/manual and Apple grants are independent sources. An Apple cancellation, expiry, refund or revocation must never remove a valid Patreon/manual grant.

## iOS normal release

1. Merge application changes to reviewed current `main`.
2. Update the TestFlight release-request file through a reviewed PR.
3. Merge only after required CI is green.
4. The guarded TestFlight workflow allocates a new iOS build number, signs exact reviewed main and uploads, then **separately** verifies Apple processing, attachment to an already-editable intended App Store version (where permitted), and internal TestFlight distribution. An upload can succeed while attachment or distribution verification fails; do not infer App Store release from TestFlight visibility.
5. Verify the exact build is `VALID` / `APP_STORE_ELIGIBLE`, and check internal distribution (`IN_BETA_TESTING`, complete group list, at least one existing internal group). Follow the recovery procedure below if the final check fails; do not rebuild for a delayed association read.
6. Optionally install that exact build on a physical iPhone for supplemental QA; lack of this test is not a release blocker. A TestFlight-only request does not authorize steps 9–15 or a public release.
7. Run applicable automated/simulator regression coverage, with optional physical-device checks for: Dailies, practice, account flows, Apple/Google/email sign-in, career/leaderboard, share, relaunch/resume, slow-network sanity, accessibility basics, deletion, upgrade continuity, and Apple Elite subscribe/restore/manage.
8. Confirm Sign in with Apple Hide My Email delivery and Apple-confirmed account deletion/revocation. Separately exercise StoreKit Sandbox/TestFlight renewal, cancellation-at-period-end, billing grace, refund/revocation, Restore Purchases, same-account binding, wrong-account rejection, and duplicate-provider protection.
9. Only for a separately owner-authorized public-release workflow: in App Store Connect, verify that the intended version is present, editable and permitted by the current review state; attach only the explicitly selected, already-verified build. Never work around an ineligible version by modifying or submitting another version.
10. Fill metadata from `docs/mobile-store-submission.md`.
11. Preserve the approved storefronts. The first launch was US and Canada only. For 1.9.1 build 101557, the owner approved keeping the existing 83 storefronts on December 20, 2026 after readback 50632810825. The reviewed workflow checks both countries, the complete inventory, no preorders and no automatic additions. For manual release, copy the successful submission's `territoryDigest` into `territory_digest` on the exact build request. Stop if the storefront set changes. Never change availability as part of this workflow.
12. Select **Manually release this version**.
13. Submit for App Review.
14. After approval, keep the app in Pending Developer Release until the owner explicitly approves launch.
15. Manually release.

## TestFlight upload succeeded but distribution verification failed

Keep binary upload, processing, App Store attachment, internal distribution,
physical acceptance and public release as distinct checkpoints.

1. Inspect the failed job's actual step and record the uploaded build number,
   source SHA, run ID, upload result, Apple processing state and audience.
   If upload succeeded and Apple reports `VALID` / `APP_STORE_ELIGIBLE`,
   preserve that exact build. Do not rerun the signing/upload job solely to
   satisfy a failed post-upload read.
2. Internal group association can lag the processing state. Re-read the
   exact build after processing, using the protected read-only
   [iOS TestFlight status workflow](../.github/workflows/ios-testflight-status.yml)
   and reviewed status request, or inspect it in App Store Connect. Validate
   the request with its existing CI contracts before merging. Look for
   `IN_BETA_TESTING`, a complete group list, and an existing internal group
   associated with the build. Do not assume an all-builds group has already
   propagated. Do not create groups, invite testers, change external access,
   submit to App Review or regenerate a binary to resolve a read delay.
3. If the group remains absent after rechecking, reconcile the existing
   authorized internal group and exact build in App Store Connect. Any
   provider mutation must use the protected, reviewed, narrowly scoped
   release process; verify the association afterward. Escalate if that
   access is unavailable, rather than circumventing the guard.
4. Record the evidence level accurately. An owner who sees the exact build
   in TestFlight can confirm availability; label this **owner-observed** if
   the independent API read is incomplete or unavailable. Do not mark the
   failed workflow green or confuse availability with physical visual,
   account, accessibility or purchase acceptance. No public release follows
   automatically.

**December 1 example:** iOS 1.7 / 101422 in [signed iOS run 46670212008](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46670212008) completed signing,
native/privacy validation, upload and Apple processing as `VALID` /
`APP_STORE_ELIGIBLE`. The finalizer reported no associated internal beta
group immediately after processing. The owner subsequently confirmed the
exact build in TestFlight. Do not rebuild it for that verification failure.
The earlier exact-main RC freshness failure is recorded in
[current state](CURRENT-STATE.md#december-1-2026-my-pack-one-mobile-settings-and-stats-testflight);
it did not produce an RC manifest. Preserve the exact-main guard for future
release candidates.

## Android normal release

1. Merge application changes to reviewed current `main`.
2. Update the Android internal-release request file through a reviewed PR.
3. Merge only after CI is green.
4. The guarded workflow allocates a new Play-safe `versionCode`, builds/signs the AAB, and uploads it to Internal Testing.
5. Verify the exact internal-track version through the read-only status workflow.
6. Validate applicable automated/emulator product/account/upgrade regressions. A representative physical Android device pass is optional, not a release prerequisite.
7. Complete the Play App content and listing fields from `docs/mobile-store-submission.md`.
8. Publish the approved build to the Pack One `production-access` Closed Testing track.
9. Confirm installability through the tester opt-in flow and complete any Play production-access qualification period.
10. Apply for Production access when eligible.
11. For the first public production release, use the selected production countries. Google does not offer a percentage staged rollout for the first release.
12. For later Android updates, use a staged rollout when appropriate and increase only after reviewing Android Vitals / crash / ANR signals.

## Hotfix

### iOS

1. Fix the issue on a branch, review it, and merge to current `main`.
2. Upload a new build under the existing marketing version when Apple permits it; otherwise create the next patch version.
3. Validate the smallest relevant automated/simulator regression set plus all security/account flows touched by the fix. Physical-device checks are optional.
4. Submit the replacement build.
5. For a qualifying urgent production problem, request Apple expedited review using Apple's current App Review process.
6. Keep manual release enabled so approval does not automatically ship before owner approval.

### Android

1. Fix, review, and merge to current `main`.
2. Produce a new monotonically higher `versionCode`.
3. Validate internally first.
4. Promote through the appropriate testing/production path.
5. For updates after the initial release, start with a staged rollout when practical.

## Stop / rollback / containment

### Before Apple release
- With manual release selected, simply do not click Release This Version.
- If a release action was initiated but should not proceed, cancel it in App Store Connect if the current state permits.

### After Apple release
- Ship a corrected build/version through App Review.
- If an unsafe old client must be retired, raise the server-controlled minimum supported iOS version/build only after the replacement is actually available in the App Store.

### Google Play
- Pack One intentionally does **not** use Managed Publishing for the first production launch. Before launch, keep control by not starting the public production release until owner approval and all gates are satisfied.
- For later staged updates, halt/pause the rollout if metrics or acceptance show a problem.
- Google can halt a fully rolled-out release when there is a prior version to restore, but the first release on a track cannot be halted back to a prior version because none exists.
- If an unsafe old client must be retired, raise the server-controlled minimum supported Android version/build only after the replacement is available to affected users.

## Force-update emergency procedure

1. Do not raise the minimum-supported version merely because a new build exists.
2. Confirm the replacement build is available to the intended store population.
3. Verify the replacement's cold-start version check succeeds.
4. Raise the Neon `mobile_minimum_supported_versions_v1` floor to the replacement marketing/build version.
5. Confirm the old version shows the blocking update-required screen and the replacement remains allowed.
6. Record the exact old/new versions, reason, time, and store availability evidence in the release issue.

## Evidence retained for every release

Record in the mobile tracker:
- merge commit SHA
- store marketing version
- iOS build number / Android versionCode
- CI run IDs
- signing/upload success (separate from overall workflow result)
- store processing/audience and editable version attachment result
- exact-build TestFlight/Play distribution verification, evidence source (provider vs owner observation), and any unresolved finalizer error
- physical-device QA result, if performed; otherwise `not performed (optional)`
- forced-update check result
- store submission/review status
- final release time and countries
- any rollback/hotfix action

## Optional Daily reminders (#1151)

See [Daily reminder implementation and release](DAILY-REMINDERS.md) for per-device consent, notification credentials, automated validation and optional signed physical-device QA. This feature does not authorize replacing pending submissions, changing testers/tracks or restarting any testing clock. The existing reviewed signed-build controls are unchanged.
