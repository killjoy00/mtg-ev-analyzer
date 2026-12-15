# Platform attribution release and device acceptance (#1897)

The owner authorized a staged production backend and gateway release, followed by protected internal iOS and Android testing. Public native distribution requires separate owner authorization and the checks in the [mobile release runbook](mobile-release-runbook.md). Physical-device QA is optional and does not gate distribution.

## Staging and internal distribution

1. Verify the exact integrated candidate and the [privacy review](PLATFORM-PRIVACY-REVIEW.md). The approved sentence and December 1 revision were read back at [packone.pro/privacy/](https://packone.pro/privacy/) after [#1913](https://github.com/killjoy00/mtg-ev-analyzer/pull/1913) and before the implementation merge.
2. Use the [protected backend promotion](RELEASE-MIGRATIONS-AND-DIAGNOSTICS.md#reviewed-backend-promotion). Apply additive 0087 through the ledger before deploying the Functions in each environment. Run the development and production Function smoke checks before updating the production gateway. Preserve the last reviewed runtime revision for rollback. Keep additive schema, history and the registered 0087 file on runtime rollback. Use a reviewed compatibility revision if the prior source predates the ledger entry.
3. Read back all production health revisions, schema compatibility, existing client behavior and protected gateway results. Reconcile the bounded Admin counts using aggregate, read-only checks. Direct sponsorship delivery stays off and Google Play checkout stays in its existing mode.
4. Queue internal signing from reviewed main via the [mobile release runbook](mobile-release-runbook.md). These builds target the production gateway. Automated QA uses separate test identities. Verify processing and exact installable build numbers in TestFlight and Google Play Internal Testing before requesting physical tests. On Android, sign the reviewed AAB, then use the exact-AAB workflow with the verified artifact and the internal track. A PR archive or bundle check does not distribute an app. Share access through existing tester groups privately.

## Integrated correctness and performance evidence

Candidate `5fb9540` passed the [backend schema gate](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46671109247), [core tests](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46671109090), [gateway](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46671108912), [mobile](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46671109214), [end-to-end](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46671109128), [Pages parity](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46671109151), and [social preview](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46671109253).

The [paired comparison](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46671108916) passed all nine route gates with cleanup. It compared the actual live pre-feature backend and integrated candidate using the same capped disposable production copy, fixed warmup and two 25-player waves per arm, disjoint matched QA identities, real isolated SQL and identical scoring/date/corpus. The limits were baseline plus the larger of 50 ms or 15% for p50 and 100 ms or 20% for p95, with matched route counts and zero HTTP or correctness errors. Carry this evidence forward for documentation and policy-only changes with a verified unchanged runtime. Independent distributed capacity remains #1924.

Production read-back found that the initial rollout recorded new starts and completions with unknown platform. The production gateway and the two reporting origins now verify platform with a separate, server-only credential. Direct callers retain their existing access, and historical platform remains unknown. [#1936](https://github.com/killjoy00/mtg-ev-analyzer/pull/1936) passed the [backend gate](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46699865391) and [all nine paired checks](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46699865367) with the original thresholds, production-shaped proof and verified cleanup. The [protected promotion](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46705027148) passed.

The subsequent live revision `8161349` passed read-only reconciliation of starts, accepted completions and transitions. Production QA verified browser-shaped desktop and mobile requests, older native transport, web-to-iOS finish and Android-to-web finish. The expected platforms and scores were persisted, and the QA runs met the reporting exclusion rules. Placement reporting was empty with delivery off. Read-only verification also found known-platform resume observations in production. The physical cross-platform resume case remains part of device acceptance.

All four [exact-main RC stages](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46720824783) passed on `8161349`. [#1935](https://github.com/killjoy00/mtg-ev-analyzer/pull/1935) then requested the protected internal builds.

## Internal device builds

| Platform | Exact build and access |
| --- | --- |
| iOS | Pack One 1.7 (101430). Open Pack One in [TestFlight](https://apps.apple.com/app/testflight/id899247664) with the existing internal tester account. Apple processing and group availability passed in the [protected upload](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46747719362). |
| Android | Pack One 1.0 (101357). Use the [Google Play testing link](https://play.google.com/apps/testing/pro.packone.app) with the existing internal tester account. The [exact-artifact release](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46752792244) confirmed the completed Internal Testing release after commit. |

## Optional physical-device QA

For the owner's iPhone and web check, sign in to the same regular Pack One account on TestFlight build 101430 and packone.pro. Start an untouched Daily on iPhone, make a pick, and advance to the next pack. Leave that run idle for at least 30 minutes, then reopen the same Daily in the browser. Confirm the pick carried over and finish the run. Check the saved score against the iOS start, web resume and web completion records. Regular-account play is included in normal reporting.

Android physical acceptance is tracked separately. The exact signed build is available on Internal Testing, and controlled production requests verified Android attribution. The emulator check used a preview fixture.

| Case | Steps | Verify internally |
| --- | --- | --- |
| Web | Start and finish a run in desktop browser; repeat in mobile browser | Web on both start and accepted finish |
| Older app | Complete a run on currently installed older native app | Native OS unknown, not web or inferred iOS/Android |
| New iOS | Install exact TestFlight build, start and finish | iOS start and finish, no duplicate events |
| New Android | Install exact internal-track build, start and finish | Android start and finish |
| Cross-platform | Start on iPhone and continue or finish on web with the same account. Use the same Daily format on both. | Separate accepted start and finish stamps, with the existing identity carried across platforms |
| Resume | Leave an unfinished eligible run for 30+ minutes, then reopen on another platform; reopen immediately again | One observed resume per platform/game date; immediate reopen not a new resume |
| Repair | Reload a completed result and replay a request if the QA harness allows | Accepted completion platform immutable; no extra results/events |
| Ads | If your regular account already has Supporter or Elite, check that it stays ad-free during normal play | Isolated contract tests cover ordinary, Supporter and Elite eligibility. Direct sponsorship delivery is disabled in this release. |
| Admin | Review platform and format counts, unknown bucket, matrix, cohorts, and QA exclusions | Reconcile totals; no personal or provider token data in reports |

Physical testing validates device transport and user-visible behavior; synthetic tests separately verify spoofing, conflict races, failure repair, deletion and authorization. Never create a real payment solely for analytics QA.

Record OS and exact build, scenario outcomes, and remaining exceptions privately. Publish only redacted acceptance status. Record unperformed physical-device scenarios as unverified; they do not gate release.
