# Sponsorship development acceptance
Tracking: #1896. Implementation: #1900. Approved design: #1899. Dormant infrastructure release: #1911. Admin formatting: #1917. Owner-authorized management-only installation completed November 30, 2026. Public delivery was verified off. This record does not authorize advertiser booking, outreach, delivery, policy publication or store activation.

## Configuration and dependencies

- **Independent sponsorship release (owner decision, 2026-11-30).** #1900 merged independently and #1911 completed the dormant rollout. #1895/#1901 (Android IAP) and #1898 (platform attribution) were not prerequisites. #1904 is compatibility testing only and must not be merged or used to authorize a release.
- Migration 0088 was installed independently. Preserve its immutable identity, earlier 0086 and the actual reviewed migration sequence. Never renumber a released migration, pull unreviewed compatibility migrations into a release, bypass the migration gate or apply a candidate to production for testing.
- Existing Patreon, Apple, Google Play and provider-independent paid capability checks must suppress sponsorships for eligible ad-free members. Preserve the membership status contract already on main; no billing feature development or new attribution pipeline is needed to launch sponsorships.
- Management is owner-only and disabled unless the backend has PACK1_SPONSORSHIP_ADMIN_ENABLED=1. Campaigns begin as drafts, with explicit scheduling; booking conflict constraints arbitrate overlaps atomically.
- Web and production mobile clients request inventory. The [reviewed release mode](RELEASE-MIGRATIONS-AND-DIAGNOSTICS.md#sponsorship-release-and-emergency-stop) controls delivery. Web can start while mobile stays off. Enable mobile only after both store releases. [Social credit](FEATURED-PICK-MORNINGS.md#gated-presenting-partner-social-delivery) has independent approval. Use isolated fixtures for tests.
- Paid sponsorships use the existing daily inventory and do not replace the separate affiliate/programmatic configuration. No automated billing, self-service advertiser portal, giveaway administration or sponsor contacts.
- **December 1 commercial decision:** a sponsor-provided giveaway qualifies for a discount on an existing sponsorship under the [monetization policy](../MONETIZATION.md#december-1-2026-giveaway-sponsorship-discounts). Record the discounted cash price with the existing Admin field. No giveaway-specific package, inventory, automatic pricing, entry system, new release gate or public activation is authorized by this decision.

## Data and privacy review

On December 1, 2026, the owner approved the following exact sentence for the existing Advertising and commerce links section of the website and native Privacy pages, superseding the longer draft:

> We measure ad views and clicks and may share aggregated results with sponsors.

The existing player identifier, platform eligibility, advertising and account-deletion disclosures remain intact. The approved sentence is included in this policy change; public web deployment and native distribution require their ordinary release verification. Sponsor reports remain aggregate-only, with small groups withheld; creative uses no third-party tracking pixels or account identifiers in outbound links. The five-minute placement ID is an event-validation window, not an analytics retention promise. Confirm actual store disclosures and any necessary consent before enabling delivery.

### Verified policy requirements (2026-11-30)

- [Wizards Fan Content Policy, sections 1 and 6](https://company.wizards.com/en/legal/fancontentpolicy) permits sponsorship to support freely accessible fan content, with clear sponsor attribution and no harmful or competitor sponsorships, unreasonable promotion, or implied Wizards relationship. It also restricts use of Wizards IP in other games and charging for fan content. The owner confirmed on December 1, 2026 that Pack One's intellectual property and sponsorship rights review is complete. Record this as owner-confirmed completion, not an independent legal opinion. Continue screening actual sponsor creative and destinations against the applicable restrictions; the confirmation is not blanket approval of every sponsor.
- [Apple App Review Guidelines, 2.5.18](https://developer.apple.com/app-store/review/guidelines/) requires age-appropriate ads, in-app information about selection/targeting, and a way to report inappropriate ads. Direct sponsor cards now provide a contextual explanation and a player-initiated report email to the existing support contact, including only campaign ID and placement. Test that this works with VoiceOver/TalkBack, including the missing-mail-client fallback. Confirm the existing AdMob report mechanism separately; do not expand its delivery. Review Notes must describe the feature and allow review; do not remotely activate undisclosed functionality.
- [Apple app privacy details](https://developer.apple.com/app-store/app-privacy-details/) distinguish collected advertising/interaction data and its purpose from cross-company tracking. Review User ID, Advertising Data and Product Interaction for linked third-party-advertising and analytics purposes; first-party reporting without linkage to third-party data does not itself establish ATT tracking.
- [Google Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469) includes ad-performance measurement in Advertising or marketing purposes. Review app interactions and existing player identifiers as collected data and advertising/analytics purposes. Verify the actual declarations, age rating and applicable child/teen privacy obligations. Do not infer store compliance from a passing build.

Only approve family-appropriate creative and destinations that meet the rights constraints; route complaints to the operator for review and pause offending campaigns. Do not accept third-party pixels, cross-company identifier matching, or personalized sponsor creative. Store labels, actual privacy notice/consent, and sponsor-specific creative screening remain activation gates. Do not present this draft as a legal compliance determination. Existing Google consent handling is unchanged. Do not introduce advertiser IDs, third-party analytics or remarketing. Use uploaded metadata-stripped logos and owner-approved links without player-level identifiers; preserve the existing deletion contract. Public fixtures must use fictional sponsors and no live credentials or private data.

## Standalone release verification before activation

- All required checks must pass on the actual final head. Verify real Postgres reservation conflicts, same-slot adjacent intervals, revision concurrency, issuance, owner scoping, event order and replay deduplication.
- Test both completed and unplayed home rows across 320, 390, 768 and 1440 px and native phones/tablets; confirm exact result order and keyboard/screen reader access. Test all formats, general slot priority, no programmatic result ads, and no ads during practice, picks or reveals. Only booked presenting campaigns get leaderboard credit.
- Verify free/guest, current Supporter/Elite, store entitlements, missing/stale membership, account transitions, pause/end and cache expiry. A paused campaign stops new issuance immediately; already issued creatives expire within five minutes, and subsequent event writes are rejected if the revision or active window changed. Test navigation and resume. Physical iOS and Android checks are optional supplements to automated checks; no real sponsor campaign for QA.
- Viewability is first-party estimated, not independently audited; native uses periodic intersection with the scroll viewport and foreground/focus gating. Reports distinguish opportunities, renders, viewability and click activations. Unique reach is tracked player IDs, not people; no historical platform data is inferred. Export only aggregate rows with small cohorts suppressed.
- The initial migration and management-only installation are complete. For future releases review the migration ledger, actual upgrade sequence and any index-build impact. Privacy, rights, store and applicable functional acceptance apply to future public activation, not dormant infrastructure. No real sponsor bookings or activation during QA.

## Owner acceptance and staged rollout

This is the dated November 30 dormant release record and the remaining future activation gates. It does not authorize a commercial launch. Android IAP, platform attribution and the compatibility PR were not dependencies.

| Gate | Required evidence | Current disposition |
| --- | --- | --- |
| Standalone CI | Exact #1900 head `d4197ed`: all 16 applicable workflows passed; #1911 all six workflows passed including real PostgreSQL and seven isolated Neon domains | Passed |
| Signed-in eligibility and campaign lifecycle | Synthetic real PostgreSQL account sessions, free/Supporter/Elite/Apple/Google Play/manual partial grants, stale/pending/expired membership, cross-account rejection, revoked session, CSRF, pause/resume/revision/TTL/end checks | Passed in isolated fixtures; no real production mutation test |
| Mobile device and accessibility | Isolated review builds on physical iOS and Android with sponsor delivery enabled only against a disposable test service | Not performed |
| Privacy and store review | Publish approved copy; compare actual Apple privacy labels and Google Play Data safety declarations/age rating to the implementation; confirm applicable privacy choices | Exact sentence owner-approved December 1; release verification and store/consent checks remain |
| Rights and creative | Complete Pack One rights review; screen intended sponsors/destinations | Rights review complete per owner December 1; per-sponsor creative screening remains |
| Infrastructure installation | #1911 protected rollout; migration 0088, owner management, empty initial inventory and delivery disabled verified | Deployed and verified November 30 |
| Public activation | Approved actual sponsor, privacy/rights/store and functional acceptance and explicit activation | Not authorized |

### Verified deployment record

- [#1900](https://github.com/killjoy00/mtg-ev-analyzer/pull/1900) merged as
  `ba141c4`; [#1911](https://github.com/killjoy00/mtg-ev-analyzer/pull/1911)
  merged as `154a91a`. The [protected release 46521615010](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46521615010),
  [Pages 46521613482](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46521613482)
  and [production smoke 46521615092](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46521615092)
  succeeded. Live smoke verified management enabled, public issuance disabled,
  protected Admin route and published assets.
- Independent read-only production verification confirmed migration 0088
  executed, seven exclusion constraints, write serialization trigger and both
  valid reporting indexes. Initial inventory was empty. No production test
  campaigns or signed-in Owner mutation tests were performed.
- [#1917](https://github.com/killjoy00/mtg-ev-analyzer/pull/1917) passed all
  five applicable PR checks and merged as `db03fc4`.
  [Pages 46570866661](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46570866661)
  and [production smoke 46570868207](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46570868207)
  passed with the fix retained. Local date/time controls, explicit time zone,
  exact USD conversion, editing and copying were tested in isolated fixtures.
  Independent direct inspection of the updated signed-in production editor
  was unavailable.
- See [Owner operations](ADMIN-OWNER-OPERATIONS.md#sponsorship-management-owner-only).
  Successful infrastructure installation is not an activated native build,
  live advertising, an advertiser agreement or approval of activation gates.

### December 1 homepage layout follow-up

[#1922](https://github.com/killjoy00/mtg-ev-analyzer/pull/1922) merged as
`b5b5b98` after all 14 applicable exact-head PR workflows passed.
The [final browser screenshot evidence](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46571307984/artifacts/15450619531)
was inspected at 320, 390, 768 and 1440px for zero, one, two and three
fictional format sponsors and all three plus the general banner, including
mixed completion states and dark-mode completed Dailies. Actions remained
aligned, disclosure/outbound actions remained separate, and empty slots did
not reserve space. See the [review record](https://github.com/killjoy00/mtg-ev-analyzer/pull/1922#issuecomment-7300706229)
and [placement contract](SPONSORSHIP-PLACEMENTS.md#responsive-implementation).

[Pages deployment 46670590286](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46670590286),
[public verifier 46671829578](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46671829578)
and [protected backend promotion 46678429811](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46678429811)
via [#1928](https://github.com/killjoy00/mtg-ev-analyzer/pull/1928) succeeded.
The protected release retained dormant delivery and existing Google Play
checkout mode. These are release and synthetic layout checks, not real
campaign delivery or signed-in production creative inspection.

Native source and build/validation checks passed, but the opt-in PR device
screenshot workflow was skipped and ordinary screenshot fixtures disable
sponsor rendering. No mobile distribution was initiated by this work.
Accessibility checks remain outstanding for public sponsorship activation. The physical-device checks below are optional; no commercial or policy approval is implied.
An intentionally skipped optional capture is not itself a merge gate for
dormant, validated source changes.

### December 8 presenting-partner visual review (design only)

The owner approved the refined preview treatment recorded in the
[presenting-partner placement contract](SPONSORSHIP-PLACEMENTS.md#presenting-partner-visual-variant-december-8-2026).
The temporary creative source used exactly 800 × 320 (transparent horizontal
logo, light/dark versions), 1600 × 400 (desktop banner), and 1200 × 600 (mobile
banner). This is synthetic visual QA, not an implementation release.

- The initial isolated capture produced browser home/leaderboard and social
  evidence and successful native simulator capture jobs. The native jobs used
  the original visual variant, not the subsequently approved refinement.
- The revised browser capture verified home and results, including a named
  sponsor link, keyboard-operable information disclosure and a separate report
  link. The final desktop home, Powered Cube and archived Latest Set capture
  jobs passed; the mixed results mobile spacing assertion initially failed and
  passed after a narrow-screen clearance correction
  ([final retry](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/48212984621)).
  The archived Latest Set was a historical fixture, not an actual Star Trek
  Daily. Passing these fixture jobs is not visual review of every corrected
  image, production behavior, native parity of the refined design or acceptance
  on physical devices.
- Before implementing or activating the variant, verify actual approved asset
  files and both themes; exact presenting scope, exclusivity, ad-free suppression
  and empty-slot behavior; date/status wrapping; one banner and no repeated row
  attribution; all three current-format results; leaderboard attribution only
  for the applicable variant; and separate sponsor link and 44-unit info control
  with keyboard and native accessibility tests. Review actual high-resolution
  application captures and social creative before approval. Keep social
  previews isolated from live publishing.
- The existing seven-slot Admin model and all release, rights, store, privacy,
  membership and emergency-stop safeguards remain unchanged by the design
  review. No real booking, activation, data change, publishing or deployment is
  authorized.

### Optional physical-device QA script

Use fictional creative, an isolated database and test player/account identities, not real advertisers or production analytics. Record the exact commit, build ID, platform/OS, device model, and pass/fail for each row. Test on a phone per platform and tablet/large display where supported. Browser automation and successful build compilation do not substitute for this.

1. **Home:** all three unplayed rows and general banner, then a mix of completed/unplayed rows and all-completed home; verify scope disclosures, no overlap with Play/View result, no horizontal overflow. Verify the general banner has at most one provider and the correct fallback with no direct booking.
2. **Results:** complete each Daily and verify the single correct placement between result actions and pick review. Check that practice, friend/creator challenges and pick/reveal show no direct sponsor. Leaderboards show no standalone ad; verify only the authorized presenting attribution, and none for other campaigns. Test dark/light, landscape and large text.
3. **Accessibility:** navigate the card with VoiceOver/TalkBack; confirm the paid label is announced, sponsor link and the labelled information/report control are separate targets, focus order works, and a missing mail client shows the support fallback. Do not submit a real complaint.
4. **Eligibility:** guest/free, Supporter/Elite/Apple/Google Play, stale or pending membership, sign-in/out, account change, background/resume and cross-tab refresh. Ineligible or unresolved membership must hide direct placements; no new sponsorship events.
5. **Lifecycle:** pause/end, change revision, expiry and return from external browser. The server denies stale events and new issuance after pause/end; already issued display is bounded by the five-minute expiry. Verify no duplicate render/viewability/click counts, and no account identifiers in destination/report URLs.

### Release sequence and rollback

- The secure-auth release installed owner-only management with public delivery off, preserved provider mode and verified flags and disabled public endpoint. Preserve that state until a separately approved activation. A sponsorship QA build must use an isolated API origin and explicit sponsorship opt-in, with applicable review notes. Do not silently activate dormant store functionality or use production for QA.
- Before future gated releases, inspect the reviewed migration plan and ledger plus any new index-build impact. Schema verification precedes backend deployment. Do not apply compatibility-PR migrations. Management and delivery are separate; follow the [release runbook](RELEASE-MIGRATIONS-AND-DIAGNOSTICS.md#sponsorship-release-and-emergency-stop) before changing flags.
- Keep no real campaign scheduled during this initial infrastructure rollout. Verify owner-only Admin authorization and no delivery with delivery disabled. Only after approved privacy/store/rights checks, functional acceptance and owner authorization, enable reviewed client and server delivery paths, preview approved creative and explicitly schedule a permitted campaign. No automatic advertiser billing.
- Emergency stop: disable server delivery immediately, pause the campaign, disable client delivery on the next supported configuration/release, and verify the endpoint refuses issuance and events. Keep the additive tables/ledger intact; no destructive rollback or bypass of existing ad-free, auth, deletion or AdMob consent safeguards. Previously issued creative may remain visible until its expiry (up to five minutes).
