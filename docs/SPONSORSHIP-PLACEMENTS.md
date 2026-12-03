# Direct sponsorship placement contract

Owner-approved design direction (November 29, 2026). Tracking: [#1896](https://github.com/killjoy00/mtg-ev-analyzer/issues/1896). This is a design contract, not evidence of released functionality or an active commercial partnership.

## Approved placements

Design for the website, iOS and Android. Use a balanced, restrained presentation consistent with existing Pack One typography, colors, spacing and layout. Keep the sponsor separate from picks, scoring, standings, sharing and primary game actions.

| Surface | Position | Treatment |
| --- | --- | --- |
| Daily home banner | Existing Daily-home monetization slot, after Daily content and applicable practice/custom links | Sponsor logo, short message, explicit paid-sponsorship disclosure and secondary outbound CTA. Retain as an available sponsorship placement. |
| Format attribution on Daily home | Inside the sponsored format's row: a dedicated column at wide web widths, stacked beneath the row at narrower widths and on native | Compact logo and explicit text identifying the sponsored format and sponsor; never displace the Play or View result action or create a second large banner. |
| Daily results | Immediately after the existing action choices (including next-Daily/back/leaderboard actions where present) and before "Your 8 picks" | Compact sponsor logo, short message, clear format-specific sponsorship disclosure and secondary outbound CTA. |

The single-format campaign may target Draft Run, Powered Cube or Latest Set; do not privilege one format. On all-format campaigns, identify the scope as all three Dailies. Exact campaign copy must reflect actual scope, not suggest unrelated formats are sponsored.

### Player-facing attribution

Always name the sponsored format explicitly. Examples (placeholder sponsor name):

- "Powered Cube sponsored by [Sponsor]"
- "Draft Run sponsored by [Sponsor]"
- "Latest Set sponsored by [Sponsor]"
- "All three Dailies sponsored by [Sponsor]" (only where the campaign covers all three).

For a generic home-banner placement, use "Paid sponsorship" or "Pack One sponsor" with a clear sponsor name; do not imply format exclusivity. Include the scope and sponsorship relationship in visible text and accessible names, not only logo artwork, a tooltip or metadata. A logo may supplement but must not replace the clear disclosure. Avoid implying a sponsor selected picks, determined scores or endorsed the model. All player-facing copy follows [writing guidelines](PACK-ONE-WRITING-GUIDELINES.md).

### Responsive implementation

- Web at 951px and wider: preserve the compact numbered scorecard with a flexible
  title/description and an aligned action track. A visible format sponsor gets a
  dedicated column between the copy and P¹ mark/action; completed rows omit the
  mark and keep the sponsor column and action. Unsponsored rows do not reserve
  an empty column. The Play and View result buttons remain aligned.
- Web at 601–950px: hide the P¹ stack, use a shared 140px action track, and put
  the compact sponsor below the row across the copy/action area.
- Web at 600px and narrower: use the compact 96px action track and at least
  44px-high gameplay buttons. Stack the sponsor below the row (below the guest cue
  where applicable), without widening an action or covering the score. Long
  text and the guest cue must wrap rather than expand the action track.
- Native: place the compact sponsor beneath the corresponding Daily row,
  preserving the primary action and separate sponsor link. Adapt to phone/tablet
  and results scrolling layout; do not copy the desktop column. Test text scaling,
  landscape, safe areas and light/dark appearances.
- For all widths and states, a hidden or empty slot occupies no visible space.
  See the [Daily homepage scorecard](DESIGN-SYSTEM.md#daily-homepage-scorecard).
- Use locally served, approved, aspect-ratio-preserving creative; no partner-hosted scripts, pixels or SDKs for direct sponsorship. Clear accessible disclosure and an explicit outbound action; no entire-format-card link interception, no accidental-tap placement, no sticky ad, interstitial or animation.
- At minimum test 320, 390, 768 and 1440 CSS pixels on web, and native supported phone/tablet sizes. Verify no overflow, clipping or overlap with primary actions in all membership states.

## Hybrid advertising and eligibility

Retain the existing programmatic/affiliate options. A booked direct sponsor takes priority in the same eligible banner slot. Unbooked Daily-home inventory may use the existing platform-specific permitted AdMob, AdSense (only if separately enabled), or affiliate fallback; never stack alternative providers in that slot. No new programmatic result placement, no new affiliate result placement, and no programmatic/affiliate change implied by direct results sponsorship.

The owner explicitly approved coexistence of compact format-specific sponsorship attribution and the general Daily-home banner, including when the banner displays AdMob, a permitted affiliate fallback or a different direct sponsor. Treat them as distinct inventory: each Daily row may have at most one applicable compact format sponsor, and the hub has at most one general banner. Do not stack competing providers within the banner slot, turn the compact format attribution into a second full banner, or sell overlapping exclusive rights. Implement deterministic campaign arbitration and conflict validation; test the combined layout with all three rows sponsored, including narrow screens and completed rows. Results show at most one applicable direct sponsor. All sponsor disclosures are advertising surfaces and must be suppressed for ad-free memberships just like banners.

All three approved placements are hidden for qualifying signed-in Supporter and Elite members (including applicable native subscription entitlements) and for unresolved, stale, pending or failed eligibility. Preserve existing account identity, membership checks and invalidation. Clear sponsored content on account/membership transitions; do not create ad calls or impression records for ineligible viewers. Signed-out guest behavior follows the existing contract. No paid placement on practice, picks, reveal, leaderboard, or editorial screens.

## Development and release acceptance

Use an additive, feature-gated implementation, with server-controlled approved campaign dates, scope, placement, creative, destination, priority and exclusivity. Admin must support preview, scheduling, automatic expiry, disabling, overlap prevention and aggregate reports/exports. Build before outreach. No self-service or automated billing is required.

Measure actual eligibility, renders, viewable impressions, deduplicated tracked-ID reach and outbound clicks by placement, campaign, format and platform. Do not treat a completion or request as a viewable impression. Keep unknown platform visible and coordinate with the separate first-party platform attribution work. Use only necessary first-party analytics, no new advertising or device identifiers, no third-party sponsor tracking, no individual-level reports, and respect applicable privacy choices and deletion. Private operator reports retain appropriate access controls.

Before release, review the existing privacy policy, paid membership terms, Apple/Google requirements, applicable advertising disclosures and Wizards intellectual-property/fan-content rights. The owner may revise internal monetization design guidance; binding user promises and platform/legal requirements are not waived by this approval. Do not publish policy/store declaration changes or ship production releases without explicit owner authorization. Keep existing AdMob consent behavior unchanged.

Validate the schedule and exclusivity contract, ad-free and unknown eligibility, all three formats, both home states (unplayed/complete), existing account transitions, stale campaign data, exact placement order, keyboard/screen-reader access, responsive layouts, no interference with gameplay and privacy-safe reporting. Perform physical-device acceptance before store rollout.

Use sanitized or fictional creative in public documentation, screenshots and test fixtures. An illustrative brand is not evidence of a signed sponsor. Do not publish partner details, unreleased business plans, production traffic or private operational evidence. No actual advertiser contact or release is authorized by this document.
