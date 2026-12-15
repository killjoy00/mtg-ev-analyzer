# Pack One monetization

## December 1, 2026: giveaway sponsorship discounts

Giveaways are an in-kind contribution to an existing paid sponsorship, not a separate package, additional fee, or source of advertising inventory. This owner decision supersedes the November 29 standalone "$50 + prizes" offer in [#1896](https://github.com/killjoy00/mtg-ev-analyzer/issues/1896).

| Existing sponsorship | Standard cash rate (USD) | Cash rate with qualifying giveaway | Minimum sponsor-provided prize retail value |
| --- | ---: | ---: | ---: |
| Single Daily format, 30 days | $49 | $29 | $50 |
| All three Dailies, introductory 30 days | $99 | $59 | $100 |
| All three Dailies, renewal 30 days | $149 | $99 | $100 |
| Set launch, 14 days | $79 | $59 | $100 |

The December 1 owner-approved set-launch price of $79 supersedes the earlier $99 offer; the qualifying giveaway cash rate stays $59.

The sponsor supplies the prizes and covers shipping; prize value is separate from the discounted cash fee. Use the same duration, reserved placements, reporting and membership safeguards as the underlying package. Approved creative may promote the giveaway and link to its approved destination; do not promise extra placements, reach, social posts or separate promotion as part of the discount. Agree on prize details, eligible regions, free entry, rules, fulfillment and any necessary privacy/platform review before booking or promoting an actual giveaway. Entry handling and winner selection are not implemented in the sponsorship system; agree on an appropriate process for the individual campaign rather than promising a new in-app system.

Use the existing campaign price field to enter the agreed discounted cash amount; no new package, automatic discount logic, payment mechanism, schema, giveaway administration, or production activation is needed for this policy change. See the [Owner sponsorship guide](docs/ADMIN-OWNER-OPERATIONS.md#sponsorship-management-owner-only). Presenting-partner pricing remains deferred.

**Media kit and outreach copy:** "Giveaway partnerships: Provide prizes for the Pack One community and receive discounted sponsorship rates." Remove the standalone $50 giveaway offer from current sales materials; do not imply a separate advertising package.

## December 8, 2026: presenting-partner visual design (preview only)

The owner approved the generic [presenting-partner visual and creative contract](docs/SPONSORSHIP-PLACEMENTS.md#presenting-partner-visual-variant-december-8-2026).
Use an integrated dated Daily header lockup, one responsive home banner, clean
Daily rows and compact results cards with an accessible information/report
control. Where separately authorized, restrained leaderboard and featured social
attribution follow the same visual contract. Creative source sizes are 800 × 320
(horizontal logo), 1600 × 400 (desktop banner) and 1200 × 600 (mobile banner).
This records design approval only; it does not change existing prices, inventory,
booking rules, released capabilities or production activation. Preserve ad-free
commitments and all existing approval and release gates.

## November 29, 2026: approved direct sponsorship design (not deployed)

The owner approved three first-party direct sponsorship surfaces: the existing Daily-home banner, compact format-specific attribution within the corresponding Daily home row, and a Daily results sponsor card after the action choices and before "Your 8 picks". Format attribution must explicitly name the format, for example "Powered Cube sponsored by [Sponsor]". See the [direct sponsorship placement contract](docs/SPONSORSHIP-PLACEMENTS.md) for responsive design, eligibility, placement, inventory arbitration and acceptance requirements.

This design extends the internal monetization plan without changing the currently released placements or granting approval for production activation. Historical/current Google and affiliate descriptions below continue to apply to those providers; the direct sponsorship design does not extend their permitted placements. Retain AdMob and existing permitted fallbacks, prioritize a direct sponsor within the same inventory, and preserve all ad-free commitments. The owner approved compact format attribution coexisting with the separate general home banner, including AdMob, a permitted affiliate fallback or another direct sponsor; retain one sponsor per format row and at most one general banner. Privacy, membership terms, applicable rights and platform compliance remain release gates.

## November 18, 2026: ATT-denied iOS banner correction (code review only)

The owner reports that iOS 1.3 build **101036** was approved in the App Store
and AdMob shows the Pack One app as **Verified / Ready**. The signed build
has production AdMob enabled, but the current component suppresses all ads
when the iPhone's tracking permission is denied. Google's iOS SDK documentation
explicitly permits non-personalized ad requests without IDFA in that case.

The reviewed follow-up allows Google UMP-eligible guest/free users to request
a non-personalized Daily-home banner without ATT authorization. It retains
Google consent, membership exclusions, privacy manifest/usage auditing,
G-rated requests and the single Daily-home placement. This change is **not
present in approved build 101036** until a new binary is tested and released.
Review privacy disclosures before a new public App Store submission. Physical-device QA is optional and non-blocking under the [mobile release runbook](docs/mobile-release-runbook.md).


Updated November 17, 2026. Website Google AdSense remains disabled. The owner confirms that native iOS AdMob is approved and App Privacy disclosures are complete; the separately gated iOS 1.3 TestFlight candidate will enable AdMob. Public Patreon linking and the Elite post-purchase activation flow remain active.

## Membership

### Website discovery and entry points

The first-party membership comparison and existing purchase/connection page is
[Pack One Elite](https://packone.pro/elite/). Use ordinary header navigation
(available to guests and members), contextual links in the Practice introduction
and completed-Dailies handoff, and secondary non-Elite upgrade actions in My Pack
One. Learn belongs in the footer; do not add Elite there. Preserve free play and
existing membership states; do not add proactive promotions or interrupt gameplay.

Keep `/patreon/` permanently as a compatibility redirect. With JavaScript it
preserves the query string and fragment, including `#connect`; without JavaScript
it falls back to the membership landing page. The Patreon Welcome Note activation
route `/?patreon=activate`, OAuth callbacks, webhook paths, and provider-specific
purchase and restoration flows are unchanged. Use `/elite/` for new membership
links, not for replacing provider API paths.

The existing `membership_offer_viewed` event distinguishes web entry sources
`nav`, `practice_intro`, `daily_handoff`, `my_pack_one` and
`account_membership`; direct or unrecognized entries use `membership_page`.
These are offer views, not purchases. Use the existing membership funnel; no new
tracking system or promotional targeting is authorized.


The $3 Supporter and $7 Elite Member tiers both include ad-free browsing while signed in to Pack One with Patreon connected and verified. The policy is keyed to the Pack One campaign, tier IDs and provider state, never price: active patrons, former patrons that still retain the qualifying tier, free trials and gifted qualifying memberships are ad-free; declined memberships and declined/refunded/fraud/deleted charge states are not. Only Elite grants unlimited Cube practice and custom-set practice; regular practice remains free for authenticated accounts.

The Elite Patreon Welcome Note directs members to `https://packone.pro/?patreon=activate`. Pack One signs the member into the existing account flow as needed, authorizes Patreon only when necessary, and unlocks benefits only from authoritative provider-derived capabilities. Browser `patreon_activation_succeeded` is descriptive UX telemetry; conversion/abandonment reporting uses the server-only `elite_activated` entitlement transition with a 24-hour maturity window. Issue #181 is closed.

The Daily-home monetization slot sits after the Daily content and applicable practice/custom links, outside `#app` so Daily re-renders cannot replace it. While Google delivery is disabled, the slot shows one TCGplayer affiliate promotion to advertising-eligible visitors; when Google is enabled, the affiliate fallback is disabled rather than stacked with an AdSense unit. Neither provider appears in gameplay or result views, and the TCGplayer fallback is not used on editorial placements.

Guests may see the affiliate promotion without a membership lookup. Signed-in accounts use the same conservative `ads_allowed` boundary as display advertising: qualifying ad-free memberships suppress the affiliate promotion, and unknown, stale, pending or failed membership states keep the slot hidden. A signed-out Patreon member is treated as a guest because Pack One cannot verify the membership without the Pack One account session.

Account, Patreon-connect/disconnect and Elite-activation flows emit a nonce-only localStorage signal plus a same-tab event. An open tab clears any rendered Google or affiliate promotion on those signals and never refills it before a full reload. Changes made directly on patreon.com or by backend webhooks/scheduled reconciliation do not pass through a Pack One tab, so an already-open tab can retain its existing promotion until reload.

## Native Google AdMob: iOS 1.3 TestFlight (November 17; historical build 101036)

The owner has confirmed approval of the registered Pack One iOS AdMob
application and completion of Apple App Privacy disclosures. iOS 1.2 build
101034 was delivered to internal TestFlight testers with live ad requests
disabled. The **new iOS 1.3 TestFlight candidate** explicitly sets
`PACKONE_ADMOB_IOS_ENABLED=1` in both unsigned PR validation and the
protected signed iOS release workflow. Both archive paths must verify
the effective production Expo configuration has iOS AdMob enabled,
the production app and Daily banner IDs, and Android ads disabled.

Only the Daily home, after the Dailies, may show a native Google banner.
iOS has no TCGplayer fallback. No ads during picks, reveal, or editorial
views. Guest/free accounts may receive a banner; confirmed Supporter/Elite
or unknown/stale membership accounts never request ads. Google UMP must
allow requests, then iOS ATT must be granted *before* the Google SDK is
initialized; all ad requests are non-personalized and G-rated.

This section documents the **original TestFlight candidate for build 101036**
and is superseded by the November 18 correction above. At the time, it was
a **TestFlight-only release**. Do not submit to App Review or
publicly publish in this workflow. Real-device consent/ATT, ad rendering,
privacy choices, membership and subscription transitions still need
acceptance before public launch. The current implementation intentionally
shows no banner when UMP consent or ATT authorization does not permit it.
See `docs/mobile-admob-release.md`.

## Google AdSense: deferred

`ad-config.js` remains `enabled: false`. The public client is `ca-pub-1217971050094766` and the dormant Daily-home unit is `1543495960`; `articleTop` remains empty and Auto Ads are not used. Publisher verification metadata and `ads.txt` remain in place. With the release gate disabled, the loader makes no membership request and no Google advertising request. Static ad placeholders remain hidden even with JavaScript disabled, and `?adpreview=1` cannot bypass the disabled release gate.

This is technically prepared for later activation, not ready merely because a boolean can be flipped. Google AdSense approval, applicable consent/privacy work and explicit owner authorization all remain blockers to live delivery.

After those blockers are cleared, and only when the owner asks to activate ads:

1. Confirm approval in the AdSense account and re-confirm the public publisher/client and manual home-unit ID.
2. Complete the applicable consent setup and privacy copy before enabling delivery.
3. Enable only the reviewed Daily-home placement; keep Auto Ads, article ads and gameplay/result placements off.
4. Re-run guest, free-account, Supporter, Elite, stale/unknown and failed-membership checks before release. Qualifying ad-free memberships must not contact Google's advertising endpoint.
5. Measure whether revenue justifies any effect on completion, return visits and page speed.

No ad activation or Google account change was performed.

## TCGplayer / Impact: active affiliate trial

TCGplayer approved Pack One's Impact referral application on September 19, 2026. **All card-specific storefront links were retired on November 16, 2026**, including Draft Run result analysis and the four published set archives, on both the website and native apps. Card imagery, enlarged views, scores and model support remain.

The website's optional Daily-home affiliate promotion stays active while web AdSense remains disabled. Android retains its separate native Daily-home affiliate promotion. iOS 1.2 removes the native TCGplayer promotion entirely, regardless of whether AdMob is enabled.

The Daily-home route uses the approved Impact deep-link template `https://partner.tcgplayer.com/c/7742974/1780961/21018?u={url}`, with the fixed Magic shopping destination encoded into `{url}`. Web affiliate clicks are tracked by the `daily_home_banner` surface. Pack One may earn a commission from eligible purchases at no added cost to the buyer.

The Daily-home fallback is the one approved expansion of this experiment. It uses the official TCGplayer logo asset on a neutral Pack One surface, routes the CTA through the approved Impact deep-link template to TCGplayer's Magic category, carries the visible disclosure “Affiliate link. Pack One may earn a commission from purchases.”, and records the surface as `daily_home_banner`. The logo is served locally; no TCGplayer or Impact script/pixel loads merely because the banner is displayed.

Keep this measured: no store section, pricing feed, gameplay/result banner or additional affiliate placements. Compare the home-banner outbound clicks with Impact conversion reporting before expanding further. Affiliate links are not for the owner's personal purchases.

TCGplayer documents its [Impact-based affiliate program](https://docs.tcgplayer.com/docs/tcgplayer-affiliate-program). Its [partner guidelines](https://help.tcgplayer.com/hc/en-us/articles/31411199594391-TCGplayer-Partner-Guidelines) require clear disclosure and prohibit personal use of affiliate links.

The live domain remains `packone.pro`; no domain migration is pending.
