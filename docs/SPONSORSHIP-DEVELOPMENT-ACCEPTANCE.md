# Sponsorship development acceptance
Tracking: #1896. Implementation: #1900. Approved design: #1899. No advertiser booking, live delivery, or production publication is implied by this implementation.

## Configuration and dependencies

- Coordinate migration 0088 with #1895 and #1898; reconcile the ordered manifest, migration-ledger fixtures, gateway, membership providers, native API header and schema verifier on the actual merge base. Never bypass a migration or apply this candidate to production for testing.
- Management is owner-only and disabled unless the backend has PACK1_SPONSORSHIP_ADMIN_ENABLED=1. Campaigns begin as drafts, with explicit scheduling; booking conflict constraints arbitrate overlaps atomically.
- Delivery independently requires PACK1_SPONSORSHIP_DELIVERY_ENABLED=1 on the backend and the reviewed web or native release flag. The checked-in web flag is false. Native delivery is false without EXPO_PUBLIC_PACKONE_SPONSORSHIPS_ENABLED=1 and remains false for screenshot fixtures. Start with isolated test flags only.
- Paid sponsorships use the existing daily inventory and do not replace the separate affiliate/programmatic configuration. No automated billing, self-service advertiser portal, giveaway administration or sponsor contacts.

## Data and privacy review

The current Privacy page describes first-party player/session-linked gameplay analytics and existing affiliate and programmatic advertising, but does not explicitly describe direct sponsorship impression reporting. The Terms already separate advertising from gameplay and affirm editorial independence. Preserve those promises; have the owner approve the following factual additions before any release or store declaration update:

> When an eligible player sees a clearly labeled direct sponsorship, Pack One may record the campaign and placement, platform category, display and viewability estimates, and outbound link activation using its existing Pack One player identifier. Pack One uses a short-lived random placement identifier to avoid counting the same event repeatedly. These first-party events are used to operate and report sponsorships, are removed through the existing account deletion process, and are not provided to advertisers as individual-level records. Sponsors receive only aggregate reports, with small groups withheld. Pack One does not include sponsor tracking pixels or send account identifiers to sponsor websites. When you choose an external link, that website applies its own privacy practices.

Review Apple/Google privacy disclosures, applicable advertising and age requirements, rights to supplied logo artwork, and Wizards' fan-content policy before monetization. Do not present this draft as a legal compliance determination. Existing Google consent handling is unchanged. Do not introduce advertiser IDs, third-party analytics or remarketing. Use uploaded metadata-stripped logos and owner-approved links without player-level identifiers; preserve the existing deletion contract. Public fixtures must use fictional sponsors and no live credentials or private data.

## Verification before activation

- All required checks must pass on the actual final head. Verify real Postgres reservation conflicts, same-slot adjacent intervals, revision concurrency, issuance, owner scoping, event order and replay deduplication.
- Test both completed and unplayed home rows across 320, 390, 768 and 1440 px and native phones/tablets; confirm exact result order and keyboard/screen reader access. Test all formats, general slot priority, no programmatic result ads, and no practice/pick/reveal/leaderboard ads.
- Verify free/guest, current Supporter/Elite, store entitlements, missing/stale membership, account transitions, pause/end and cache expiry. Test navigation and resume. Use physical iOS and Android devices in addition to automated checks; no real sponsor campaign for QA.
- Viewability is first-party estimated, not independently audited; native uses periodic intersection with the scroll viewport and foreground/focus gating. Reports distinguish opportunities, renders, viewability and click activations. Unique reach is tracked player IDs, not people; no historical platform data is inferred. Export only aggregate rows with small cohorts suppressed.
- Verify the pending migration sequence and assess index creation on production-sized analytics storage before owner-authorized rollout. Keep the kill switches off until all privacy, device, CI and owner release gates are satisfied.
