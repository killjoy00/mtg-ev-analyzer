# Platform attribution release and device acceptance (#1897)

Release hold: this document does not authorize a merge, production schema change, deployment, privacy publication, store declaration change or public app release.

## Verified deployment constraints

- Existing iOS TestFlight and Android internal signing/upload jobs run only from current main, in the protected pack-one-mobile-release environment. Pull requests validate unsigned archives/bundles; they do not distribute installable builds. The existing signing jobs target production API configuration.
- Preview app identifiers differ from the registered production app identifiers. A preview API origin alone is insufficient: the gateway's isolated preview also requires a secret preview key, and the public PR's mobile client does not send that key. Never embed the key in a public source file, public artifact or distributable production build. Existing private capacity rehearsal provisions and cleans up its own isolated resources; it does not provide a persistent owner QA endpoint.
- Separate signed QA distribution would require provisioned QA app records/signing plus a credential-safe, access-controlled persistent QA backend. Do not weaken existing protected release workflows to achieve that.
- A staged alternative, requiring explicit owner authorization, is an approved backward-compatible production migration + worker + gateway release (without native public distribution or sponsorship activation), with designated QA identities. Then the protected main-only internal signing workflows can build the new clients against the actual gateway. This changes the earlier isolated-device-first sequence and is not an implied approval.

## Before requesting physical testing

1. Confirm exact-head backend gate, local PostgreSQL, mobile, gateway, web E2E and applicable signing-build checks. Record actual run links. Rehearse migration 0087 after 0086 on isolated database; prove rollback compatibility.
2. For this attribution release, run the owner-approved **paired production-code regression comparison** described below. Keep normal CI, correctness, authorization, privacy and cleanup gates. The absolute sustained distributed capacity rehearsal is tracked independently in #1924; do not claim capacity acceptance from a paired regression pass.
3. Confirm live App Store Connect App Privacy and Play Console Data safety selections against the approved policy and existing first-party analytics plus advertising purposes; capture review evidence, not account credentials. Do not change declarations without approval.
4. Establish approved test distribution path: provision isolated QA app/backend, or obtain explicit owner approval for staged production backend/gateway release. Verify the actual QA URL, build numbers, build environment, install access and test identity. No build may silently fall back to production. Do not mark device testing ready based on unsigned PR checks.
5. If staged production is approved, apply additive migration before deploying the worker; verify protected direct ingress and old client behavior before gateway release. Retain additive schema on runtime rollback; keep public app release separate. All physical acceptance uses designated QA identities and stays out of business aggregates.

## Physical test steps after distribution is verified

Use an isolated or designated QA account, signed in to the same existing linked identity on web, iOS and Android. Use distinct eligible formats/dates or practice runs to avoid a completed Daily blocking the next case.

| Case | Steps | Verify internally |
| --- | --- | --- |
| Web | Start and finish a run in desktop browser; repeat in mobile browser | Web on both start and accepted finish |
| Older app | Complete a run on currently installed older native app | Native OS unknown, not web or inferred iOS/Android |
| New iOS | Install exact TestFlight build, start and finish | iOS start and finish, no duplicate events |
| New Android | Install exact internal-track build, start and finish | Android start and finish |
| Cross-platform | Start on web, continue and finish in new iOS; start on Android, finish on web | Separate accepted start/finish stamps; same existing identity |
| Resume | Leave an unfinished eligible run for 30+ minutes, then reopen on another platform; reopen immediately again | One observed resume per platform/game date; immediate reopen not a new resume |
| Repair | Reload a completed result and replay a request if the QA harness allows | Accepted completion platform immutable; no extra results/events |
| Ads | Repeat eligible Daily cases with ordinary and verified ad-free QA memberships | Membership-only inventory state correct; no impression claims; no ads shown to ad-free members |
| Admin | Review platform and format counts, unknown bucket, matrix, cohorts, and QA exclusions | Reconcile totals; no personal or provider token data in reports |

Physical testing validates device transport and user-visible behavior; synthetic tests separately verify spoofing, conflict races, failure repair, deletion and authorization. Never create a real payment solely for analytics QA.

After physical acceptance, record device OS/builds, outcomes and exceptions, seek final approval, deploy only the approved components, and verify newly observed coverage. Historical unknown stays unknown.

## Owner-approved staged release (November 30, 2026)

The owner approved the staged backend/gateway-first route, conditional on validation, followed by internal mobile QA rather than public distribution. Do not enable sponsorship campaigns or change Google Play checkout mode. Exact previous candidate 6dc15e3 passed all 15 applicable workflows, including all seven Neon test domains; the standard distributed workflow skipped its capacity job. The explicit owner-only one-time 25-player request on this PR now opts into the existing guarded rehearsal. It must still pass normal source checks and exclusive-preview ownership, budget, safety and cleanup checks. No change to thresholds, runner secrets or production deployment permission. The previous main billing verification configuration is retained; latest main 54c7695 is the second merge parent. Actual store declaration/purpose assessment and approved disclosure remain separate release gates. Do not mark device acceptance or a public app release complete from CI alone.

Concurrent main integration: sponsorship foundation #1900 merged at ba141c4 with delivery default-off. The attribution candidate preserves both independent headers, admin navigation and owner-only controls, sponsor serving defaults, existing event guards, and immutable 0088 migration. Manifest orders 0086, 0087, 0088 on clean installations; release ledger skips an already executed 0088 and applies only missing 0087 if necessary. Fresh integrated CI and the requested load rehearsal are required before release. Main advanced independently with Android production request #1910; the attribution PR does not change that release request. No activation of sponsorships or purchases is implied.


## Owner-approved feature-scoped performance gate (November 30, 2026)
The latest distributed rehearsal 46533289604 passed database pinning and both Daily-start preflights, and failed the independent sustained read latency ceiling after initial gameplay. NAT/browser rehearsal 46533289716 passed. The owner directed a production comparison instead of blocking this attribution feature on unrelated absolute capacity. #1924 retains the original capacity policy, thresholds and investigation. The earlier full-capacity requirement above is superseded only for #1897, not for capacity certification or any other release.

The new owner-only exact-parent request runs `platform attribution regression comparison`: read the actual live SHA from all three production health endpoints, require a pre-attribution ancestor of the exact candidate, and check it has not changed during the comparison. On one verified disposable production clone capped at 2 CU, prepare the same 1,000 synthetic account/90,000 score fixture, run the exact production backend handler code before migration, apply the reviewed additive release plan only to that clone, and run the exact candidate with disjoint matched accounts. Each arm warms with five actors and measures two identical fixed 25-player waves: mixed guest/signed Dailies, eight decision views/picks, completion and score checks, representative leaderboard and status bursts, entitled practice and an existing event. Only exact isolated Neon SQL transport is allowed, with request/time/byte caps and no gateway attachment or provider calls. Both arms must complete with identical route sample counts (at least 25 each), zero correctness/HTTP errors, and the same corpus/scoring revision and game date. Compare route medians and p95 against the baseline plus max(50 ms, 15%) and max(100 ms, 20%) respectively; p99 is descriptive. A material regression blocks release; no post-hoc tolerance changes. These tolerances are a proposed engineering materiality choice, not an SLA. This is handler + real SQL regression evidence, not an exact replay of five real egress networks, and the candidate is second on a warmed clone containing a small number of extra synthetic runs; the identical warmup mitigates but does not eliminate order effects. Gateways and browsers remain covered by their separate CI and prior NAT result. If ambiguous or materially slower, investigate the relevant routes rather than waive the comparison. Verify cleanup and record exact artifact before staging. All privacy/disclosure, physical device and public-release approval requirements remain.
