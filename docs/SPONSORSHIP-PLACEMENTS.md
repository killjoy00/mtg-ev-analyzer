# Direct sponsorship placement contract

Owner-approved design direction (November 29, 2026), with presenting-partner refinements on December 8 and 10, 2026. See [#1896](https://github.com/killjoy00/mtg-ev-analyzer/issues/1896). This document describes the design for previews. Booking, implementation and release have separate approval steps.

## Approved placements

Design for the website, iOS and Android. Use a balanced, restrained presentation consistent with existing Pack One typography, colors, spacing and layout. Keep the sponsor separate from picks, scoring, standings, sharing and primary game actions.

| Surface | Position | Treatment |
| --- | --- | --- |
| Daily home banner | Existing Daily-home monetization slot, after Daily content and applicable practice/custom links | Sponsor logo, short message, explicit paid-sponsorship disclosure and secondary outbound CTA. Retain as an available sponsorship placement. |
| Format attribution on Daily home | Inside the sponsored format's row: a dedicated column at wide web widths, stacked beneath the row at narrower widths and on native | Compact logo and explicit text identifying the sponsored format and sponsor; never displace the Play or View result action or create a second large banner. |
| Daily results | Immediately after the existing action choices (including next-Daily/back/leaderboard actions where present) and before "Your 8 picks" | Compact sponsor logo, short message, clear format-specific sponsorship disclosure and secondary outbound CTA. |

The single-format campaign may target Draft Run, Powered Cube or Latest Set; do not privilege one format. On all-format campaigns, identify the scope as all three Dailies. Exact campaign copy must reflect actual scope, not suggest unrelated formats are sponsored.

### Presenting-partner visual variant (December 8, 2026)

This is an approved visual direction for a single partner covering all three Dailies. It is not an active booking, authorization to change delivery, or a claim that the current production Admin supports this variant. Retain the standard single-format and generic banner designs above for campaigns that do not have this scope.

| Surface | Presenting-partner treatment |
| --- | --- |
| Daily home heading | Place one “Presented by” lockup with the horizontal wordmark immediately after the Dailies date. Keep the date and lockup together at the start of the header. Give the completion count its own space at the end of the header or on a second line when space is tight. |
| Daily home rows | No repeated sponsor logos or labels on the three rows in this variant. Preserve the numbered rows, copy, completion scores and aligned Play / View result buttons. |
| Daily home banner | Use one graphical banner in the existing monetization slot and preserve its aspect ratio. The adjacent dated header supplies the visible “Presented by” credit, so omit the separate “Paid sponsorship” tag above this banner. Give the banner link a name that identifies the sponsor and paid relationship. Keep the information icon in the upper-right corner with its own hit target. |
| Daily results | Show a single compact sponsor card after the result actions and before the pick recap, with a larger horizontal logo, clear attribution and a secondary named link such as “Visit [Sponsor]”. Apply consistently to Draft Run, Latest Set and Powered Cube. |
| Leaderboards | Where the campaign includes leaderboards, place a compact bordered attribution beside the format title on desktop and directly beneath it on mobile, above the format tabs. Use the sponsor mark, “Presented by,” and the readable sponsor name. Keep rankings and rows free of sponsor branding. |
| Featured social picks | Integrate concise, readable attribution into the existing Bluesky question graphic and YouTube Short visual template. Preserve the actual cards, question, reveal, existing timing and platform-specific disclosures. No additional posts or publication changes are implied by this design. |

#### Creative delivery specifications

| Asset | Source pixels | Aspect ratio |
| --- | ---: | ---: |
| Horizontal logo | 800 × 320 | 5:2 |
| Desktop banner | 1600 × 400 | 4:1 |
| Mobile banner | 1200 × 600 | 2:1 |

Request a transparent horizontal logo in light and dark versions, two separate banner files, and an optional square mark for leaderboard attribution. The dimensions above are delivery targets. Use a larger delivered banner when it fits the intended aspect ratio. Fit a horizontal wordmark of a different ratio inside its space without distorting it. Use the mobile file at web widths of 600 CSS pixels or less and on native phones. Scale the supplied files proportionally and keep copy, logo and call to action clear of the information control. Use approved, locally served artwork and links. Use fictional creative for public QA.

#### Repeatable browser screenshot review

The owner shares the artwork privately in ChatGPT and asks for Pack One sponsor screenshots. The agent finds the approved campaign details, chooses the artwork, runs the capture, and returns a private review bundle with the PNGs and asset manifest. The owner reviews the result in chat.

1. Gather the approved sponsor display name, HTTPS destination, placement scope and artwork in one handoff. Match one desktop and one mobile banner from the same creative variant when available. Select the light and dark marks by contrast against the actual page backgrounds.
2. Run the [local sponsor capture command](#local-sponsor-capture-command) from the current Pack One checkout. It uses the site pages with sample Daily status, completed runs and standings. Live network requests, campaign scheduling and publishing stay out of the capture session.
3. Capture the applicable screens below at 1440 CSS pixels on desktop and 390 on mobile. Save each view as an individual PNG. Use names that include surface, viewport and theme, such as `Daily-Home-Desktop-Dark.png`. Keep the sponsor and surrounding page controls in frame.

| Surface | Standard review set |
| --- | --- |
| Daily home | Desktop light, desktop dark, mobile light and mobile dark. Show all three Daily rows, the date and presenting credit, and the full banner. |
| Daily results | One desktop and one mobile view. Include the result actions, sponsor card and start of the pick recap. Verify the card and format-specific attribution on Draft Run, Latest Set and Powered Cube. |
| Leaderboards | One desktop and one mobile view when included in the campaign. Show the title, attribution, format tabs and sample standings. |

4. Check at 320, 390, 768 and 1440 CSS pixels. Confirm the banner uses the intended file at each width, the date and presenting credit stay together in unfinished and completed states, and the sponsor link and information control work independently. Check both themes for clipping, contrast and legibility.
5. Keep real-partner references private. Save the reviewed PNGs with an asset-to-placement list, the page state and theme used, and any approval decisions that apply to the next sponsor. Save separate native or social captures only when those surfaces are in the review scope.

#### Local sponsor capture command

The agent runs the capture from the current checkout. Install the development dependencies and Chromium from the repository root.

```sh
npm ci
npx playwright install chromium
```

For an existing Chromium or Chrome Headless Shell installation, set `PACKONE_SCREENSHOT_CHROMIUM` to its executable path when running the capture command.

Keep the artwork and campaign JSON outside the checkout. Use the approved placements and paths relative to the JSON file. This fictional example covers all three web surfaces.

```json
{
  "sponsorName": "Harbor Games",
  "shopUrl": "https://example.com/",
  "placements": ["home", "results", "leaderboards"],
  "assets": {
    "desktopBanner": "art/desktop-4x1.png",
    "mobileBanner": "art/mobile-2x1.png",
    "lightLogo": "art/wordmark-light.png",
    "darkLogo": "art/wordmark-dark.png",
    "lightIcon": "art/icon-light.png",
    "darkIcon": "art/icon-dark.png"
  }
}
```

```sh
node scripts/capture-sponsor-preview.mjs ../campaign.json --out ../sponsor-preview
```

- Set `placements` to the web surfaces you want to review. Home requires both banner sizes and a light-theme wordmark. Results require a light-theme wordmark. Leaderboards can use a square icon or the sponsor name alone.
- Dark-theme marks are optional. If omitted, the preview uses the corresponding light-theme artwork on a light background. Check the fallback visually. Use PNG, JPEG or WebP files. Supply transparent PNGs for marks when available.
- The preview defaults to the current Pacific Daily date and a sample Latest Set label. Set `previewDate` (YYYY-MM-DD) and `latestSetName` to use a specific date and set label.
- The output directory must be new. The command writes the standard PNGs for the selected placements, a narrow completed-home header and a mobile result-card detail when applicable, and a manifest of the artwork filenames and checked views. If `--out` is omitted, it prints the path to a temporary directory.
- Before sharing, check the previews for legibility and make sure the chosen files match the approved artwork. Keep real campaign inputs and captures out of the public repository.

#### Information and reporting control

Replace the persistent “About / report” text link on sponsor cards with a small, recognizable circled information icon in the upper-right corner. Keep a separate accessible hit target of at least 44 × 44 CSS pixels / native layout units, labelled “About or report this sponsorship”, with visible keyboard focus and native screen-reader support. Opening it reveals the existing contextual explanation and “Report inappropriate ad” action, including the existing mail-client fallback; closing it restores the compact card. Do not remove the report mechanism, hide the paid relationship, cover the wordmark or disclosure, or make the info target the advertiser link. Preserve the existing privacy-safe report contents and event validation.

On narrow screens, keep the presenting credit immediately after the date in reading order. If it wraps, place it directly beneath the date in the same header. Preserve the original single-format responsive row treatment when only individual formats are sponsored. All in-app sponsor surfaces, including the presenting header and leaderboard attribution, inherit the existing ad-free and unresolved-eligibility suppression rules. A future implementation must verify the complete scope and conflict arbitration before rendering any exclusive presenting-partner treatment; do not infer it solely from a generic banner or from three unrelated format reservations.

### Player-facing attribution

For standard format-specific placements, always name the sponsored format explicitly. For the all-Dailies presenting variant, the dated Dailies heading supplies the visible scope for the adjacent presenting lockup. Use a legible wordmark or visible sponsor name alongside “Presented by” and retain an accessible name containing the sponsor and scope. On results, retain the visible named sponsorship relationship in the context of the completed format. Examples (placeholder sponsor name):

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

All in-app sponsorship placements, including any future presenting-partner attribution, are hidden for qualifying signed-in Supporter and Elite members (including applicable native subscription entitlements) and for unresolved, stale, pending or failed eligibility. Preserve existing account identity, membership checks and invalidation. Clear sponsored content on account/membership transitions; do not create ad calls or impression records for ineligible viewers. Signed-out guest behavior follows the existing contract. No paid placement on practice, picks, reveal or editorial screens. Leaderboards remain free of standalone ads; only the restrained attribution specified for the presenting-partner variant may be considered under its separately reviewed scope.

## Development and release acceptance

Use an additive, feature-gated implementation, with server-controlled approved campaign dates, scope, placement, creative, destination, priority and exclusivity. Admin must support preview, scheduling, automatic expiry, disabling, overlap prevention and aggregate reports/exports. Build before outreach. No self-service or automated billing is required.

Measure actual eligibility, renders, viewable impressions, deduplicated tracked-ID reach and outbound clicks by placement, campaign, format and platform. Do not treat a completion or request as a viewable impression. Keep unknown platform visible and coordinate with the separate first-party platform attribution work. Use only necessary first-party analytics, no new advertising or device identifiers, no third-party sponsor tracking, no individual-level reports, and respect applicable privacy choices and deletion. Private operator reports retain appropriate access controls.

Before release, review the existing privacy policy, paid membership terms, Apple/Google requirements, applicable advertising disclosures and Wizards intellectual-property/fan-content rights. The owner may revise internal monetization design guidance; binding user promises and platform/legal requirements are not waived by this approval. Do not publish policy/store declaration changes or ship production releases without explicit owner authorization. Keep existing AdMob consent behavior unchanged.

Validate the schedule and exclusivity contract, ad-free and unknown eligibility, all three formats, both home states (unplayed/complete), existing account transitions, stale campaign data, exact placement order, keyboard/screen-reader access, responsive layouts, no interference with gameplay and privacy-safe reporting. Physical-device testing is optional supplemental QA and does not gate store rollout.

Use sanitized or fictional creative in public documentation, screenshots and test fixtures. An illustrative brand is not evidence of a signed sponsor. Do not publish partner details, unreleased business plans, production traffic or private operational evidence. No actual advertiser contact or release is authorized by this document.
