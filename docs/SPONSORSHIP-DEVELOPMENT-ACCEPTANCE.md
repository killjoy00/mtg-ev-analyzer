# Sponsorship development acceptance
Tracking: #1896. Implementation: #1900. Approved design: #1899. No advertiser booking, live delivery, or production publication is implied by this implementation.

## Configuration and dependencies

- **Independent sponsorship release (owner decision, 2026-11-30).** #1900 is the release candidate; #1895/#1901 (Android IAP) and #1898 (platform attribution) are not prerequisites. #1904 is compatibility testing only and must not be merged or used to authorize a release.
- Preserve migration 0088 as an independent additive migration. Register and verify only the migrations present in the actual sponsorship release; do not include unfinished 0086/0087 code or renumber a released migration. When those later branches land, reconcile their manifests, ledger tests, gateway/client changes and membership contract against the then-current main, and test the actual upgrade path with 0088 already recorded. Never bypass a migration or apply a candidate to production for testing.
- Existing Apple/Patreon and provider-independent paid capability checks must suppress sponsorships for eligible ad-free members. Google Play's future release owns the equivalent membership integration and regressions; no purchase flow or new attribution pipeline is needed to launch sponsorships.
- Management is owner-only and disabled unless the backend has PACK1_SPONSORSHIP_ADMIN_ENABLED=1. Campaigns begin as drafts, with explicit scheduling; booking conflict constraints arbitrate overlaps atomically.
- Delivery independently requires PACK1_SPONSORSHIP_DELIVERY_ENABLED=1 on the backend and the reviewed web or native release flag. The checked-in web flag is false. Native delivery is false without EXPO_PUBLIC_PACKONE_SPONSORSHIPS_ENABLED=1 and remains false for screenshot fixtures. Start with isolated test flags only.
- Paid sponsorships use the existing daily inventory and do not replace the separate affiliate/programmatic configuration. No automated billing, self-service advertiser portal, giveaway administration or sponsor contacts.

## Data and privacy review

The current Privacy page describes first-party player/session-linked gameplay analytics and existing affiliate and programmatic advertising, but does not explicitly describe direct sponsorship impression reporting. The Terms already separate advertising from gameplay and affirm editorial independence. Preserve those promises; have the owner approve the following factual additions before any release or store declaration update:

> Pack One may show clearly labeled direct sponsorships to eligible players. We record placement eligibility, ad displays, estimated viewability and link clicks using our existing player identifier and coarse platform category. We use these records to operate and report sponsorships and remove attributable records through account deletion. Sponsors receive aggregate reports only, with small groups withheld. Sponsor creative uses no third-party tracking pixels or account identifiers in outbound links.

This is the proposed concise addition for both the website and native Privacy page, **not published policy**. Keep the existing AdMob/affiliate paragraphs intact. The five-minute placement ID is an event-validation window, not a promise that analytics records expire after five minutes. Confirm actual store disclosures and any necessary consent before enabling delivery.

### Verified policy requirements (2026-11-30)

- [Wizards Fan Content Policy, sections 1 and 6](https://company.wizards.com/en/legal/fancontentpolicy) permits sponsorship to support freely accessible fan content, with clear sponsor attribution and no harmful or competitor sponsorships, unreasonable promotion, or implied Wizards relationship. It also restricts use of Wizards IP in other games and charging for fan content. Confirm Pack One's actual use of Wizards IP, free access and separately paid benefits with the applicable rights holder/counsel before booking; do not treat permission to accept sponsors as blanket approval of the product or a sponsor.
- [Apple App Review Guidelines, 2.5.18](https://developer.apple.com/app-store/review/guidelines/) requires age-appropriate ads, in-app information about selection/targeting, and a way to report inappropriate ads. Direct sponsor cards now provide a contextual explanation and a player-initiated report email to the existing support contact, including only campaign ID and placement. Test that this works with VoiceOver/TalkBack, including the missing-mail-client fallback. Confirm the existing AdMob report mechanism separately; do not expand its delivery. Review Notes must describe the feature and allow review; do not remotely activate undisclosed functionality.
- [Apple app privacy details](https://developer.apple.com/app-store/app-privacy-details/) distinguish collected advertising/interaction data and its purpose from cross-company tracking. Review User ID, Advertising Data and Product Interaction for linked third-party-advertising and analytics purposes; first-party reporting without linkage to third-party data does not itself establish ATT tracking.
- [Google Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469) includes ad-performance measurement in Advertising or marketing purposes. Review app interactions and existing player identifiers as collected data and advertising/analytics purposes. Verify the actual declarations, age rating and applicable child/teen privacy obligations. Do not infer store compliance from a passing build.

Only approve family-appropriate creative and destinations that meet the rights constraints; route complaints to the operator for review and pause offending campaigns. Do not accept third-party pixels, cross-company identifier matching, or personalized sponsor creative. Store labels, actual privacy notice/consent, and rights approvals remain release gates. Do not present this draft as a legal compliance determination. Existing Google consent handling is unchanged. Do not introduce advertiser IDs, third-party analytics or remarketing. Use uploaded metadata-stripped logos and owner-approved links without player-level identifiers; preserve the existing deletion contract. Public fixtures must use fictional sponsors and no live credentials or private data.

## Standalone release verification before activation

- All required checks must pass on the actual final head. Verify real Postgres reservation conflicts, same-slot adjacent intervals, revision concurrency, issuance, owner scoping, event order and replay deduplication.
- Test both completed and unplayed home rows across 320, 390, 768 and 1440 px and native phones/tablets; confirm exact result order and keyboard/screen reader access. Test all formats, general slot priority, no programmatic result ads, and no practice/pick/reveal/leaderboard ads.
- Verify free/guest, current Supporter/Elite, store entitlements, missing/stale membership, account transitions, pause/end and cache expiry. A paused campaign stops new issuance immediately; already issued creatives expire within five minutes, and subsequent event writes are rejected if the revision or active window changed. Test navigation and resume. Use physical iOS and Android devices in addition to automated checks; no real sponsor campaign for QA.
- Viewability is first-party estimated, not independently audited; native uses periodic intersection with the scroll viewport and foreground/focus gating. Reports distinguish opportunities, renders, viewability and click activations. Unique reach is tracked player IDs, not people; no historical platform data is inferred. Export only aggregate rows with small cohorts suppressed.
- Verify the pending migration sequence and assess index creation on production-sized analytics storage before owner-authorized rollout. Keep the kill switches off until the sponsorship-specific privacy, device, CI and owner release gates are satisfied. Stage management and delivery separately; no real sponsor bookings or activation during QA.

## Owner acceptance and staged rollout

This section records the release evidence to collect, not a claim that any gate is complete. The standalone candidate has no dependency on Android IAP, platform attribution or the optional compatibility PR.

| Gate | Required evidence | Current disposition |
| --- | --- | --- |
| Standalone CI | Exact #1900 head, all applicable checks green, including real PostgreSQL and seven isolated Neon domains | Pending exact-head rerun |
| Signed-in eligibility and campaign lifecycle | Synthetic real PostgreSQL account sessions, free/Supporter/Elite/Apple/manual partial grants, stale/pending/expired membership, cross-account rejection, revoked session, CSRF, pause/resume/revision/TTL/end checks | Expanded contract in this candidate; execution pending |
| Mobile device and accessibility | Isolated review builds on physical iOS and Android with sponsor delivery enabled only against a disposable test service | Not performed |
| Privacy and store review | Approve concise copy; compare actual Apple privacy labels and Google Play Data safety declarations/age rating to the implementation; confirm applicable privacy choices | Owner review pending; no declaration or notice changed |
| Rights and creative | Confirm permitted use of card IP and paid features with applicable rights holder/counsel, and screen intended sponsors/destinations | Unconfirmed |
| Release authorization | Owner-approved staged release, with independent admin/delivery gates | Pending |

### Device acceptance script

Use fictional creative, an isolated database and test player/account identities, not real advertisers or production analytics. Record the exact commit, build ID, platform/OS, device model, and pass/fail for each row. Test on a phone per platform and tablet/large display where supported. Browser automation and successful build compilation do not substitute for this.

1. **Home:** all three unplayed rows and general banner, then a mix of completed/unplayed rows and all-completed home; verify scope disclosures, no overlap with Play/View result, no horizontal overflow. Verify the general banner has at most one provider and the correct fallback with no direct booking.
2. **Results:** complete each Daily and verify the single correct placement between result actions and pick review. Check that practice, friend/creator challenges, pick/reveal and leaderboard show no direct sponsor. Test dark/light, landscape and large text.
3. **Accessibility:** navigate the card with VoiceOver/TalkBack; confirm the paid label is announced, sponsor link and About/report are separate targets, focus order works, and a missing mail client shows the support fallback. Do not submit a real complaint.
4. **Eligibility:** guest/free, Supporter/Elite/Apple, stale or pending membership, sign-in/out, account change, background/resume and cross-tab refresh. Ineligible or unresolved membership must hide direct placements; no new sponsorship events.
5. **Lifecycle:** pause/end, change revision, expiry and return from external browser. The server denies stale events and new issuance after pause/end; already issued display is bounded by the five-minute expiry. Verify no duplicate render/viewability/click counts, and no account identifiers in destination/report URLs.

### Release sequence and rollback

- Build the standalone candidate with all delivery flags off by default. A sponsorship QA build must use an isolated API origin and explicit sponsorship opt-in, with the feature and review path disclosed in applicable review notes. Do not silently activate dormant store functionality or use production for QA.
- Before the gated release request, inspect the reviewed migration plan and ledger plus analytics index-build impact. The additive migration and schema verification precede backend deployment. Do not apply a migration from the optional compatibility PR. The existing admin and delivery feature gates are separate; stage owner-only management first, delivery only after all checks/approval. Review the actual release mechanism and deployment flags before changing them.
- Keep no real campaign scheduled during staging. Verify owner-only Admin authorization and no delivery with delivery disabled. Only after approved privacy/store/rights/device acceptance and owner authorization, enable reviewed client and server delivery paths, preview approved creative and explicitly schedule a permitted campaign. No automatic advertiser billing.
- Emergency stop: disable server delivery immediately, pause the campaign, disable client delivery on the next supported configuration/release, and verify the endpoint refuses issuance and events. Keep the additive tables/ledger intact; no destructive rollback or bypass of existing ad-free, auth, deletion or AdMob consent safeguards. Previously issued creative may remain visible until its expiry (up to five minutes).
