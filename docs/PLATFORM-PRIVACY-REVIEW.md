# Platform attribution privacy and release review (#1897)

The December 1, 2026 review covers first-party product analytics and the existing placement eligibility decision. The owner approved publishing this exact sentence in the [website privacy policy](../privacy/index.html) and the [native privacy policy](../mobile/src/nativeEditorial.ts):

> We record which platform you play on and whether you're eligible to see ads to help us understand how players use Pack One and improve the experience.

The website and native Privacy screens use the same revision date. Older installed apps bundle the policy from their own release. The website is the published policy linked from the store listings. Existing advertising disclosures, ad choices and account controls continue to apply.

## Collection and actual use

| Data | Collection and purpose |
| --- | --- |
| Platform for play and existing events | The gateway derives a coarse platform from existing gameplay or event transport and the native app's platform value. Pack One uses it to understand play, repeat use and existing membership flows. The data follows the existing account or guest identifier. |
| Placement eligibility | When a direct sponsorship placement is checked, the handler reuses its membership decision. The resulting state measures placement eligibility. A check does not establish an impression, and passive placement checks run independently of campaign delivery. The web gateway supplies a country code for page views. Country and acquisition breakdowns require ten tracked IDs. No precise location or IP address is added to the events. |
| Admin and external reporting | Admin uses bounded aggregate reports. The staged release keeps direct sponsorship delivery off and has no sponsor data transfer. Review the purpose, disclosure and suppression controls before using or sharing the separate sponsor-planning aggregate. |

The December 18 inventory update adds authenticated passive checks on measured screens, separate from paid delivery. A temporary visit ID groups a visit with any nearby-content visibility observations. The web also records active time and uses the edge's coarse country code when available; it does not add raw IP addresses to analytics events. The update adds no device identifier, third-party analytics SDK, or raw analytics export. Existing ad SDK disclosures and choices cover that SDK's own data. See the [implementation contract](PLATFORM-ATTRIBUTION.md).

## Published store declaration read-back

- Apple publishes linked Gameplay Content, Product Interaction and User ID for Analytics and App Functionality. Those categories cover the new attributes attached to existing play and event records. The feature has no third-party ad linkage, tracking identifier or new ATT requirement. [Published App Privacy label](https://apps.apple.com/us/app/pack-one/id6814318676) · [Apple definitions](https://developer.apple.com/app-store/app-privacy-details/)
- Google Play publishes collected User IDs and Other actions for App Functionality and Analytics, and App interactions for Analytics as one of the purposes also disclosed for the existing ads SDK. User IDs and Other actions remain outside the published shared categories. The listing also shows encrypted transit and deletion requests. The published categories and purpose detail agree with the relevant rows of the prior protected submission. [Published Data Safety details](https://play.google.com/store/apps/datasafety?id=pro.packone.app&hl=en_US) · [Protected submission](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46507333785) · [Google definitions](https://support.google.com/googleplay/android-developer/answer/10787469)

The evidence is the effective public declarations and the repository submission record. Editable console drafts were outside this read-back. The published labels cover this release, with no declaration, permission or prompt change needed for its first-party attributes.

## Retention, deletion and existing choices

Retain new lifecycle fields, resume observations and selected analytics attributes with their associated gameplay/event records under the existing owner-approved retention decision. Review necessity after 12 months and prune when no longer needed. That review is an operational commitment, with no new automatic cutoff. Existing account deletion removes affected gameplay and analytics rows and 0087 cascades resume rows from deleted sessions. Keep guest requests on the existing privacy support channel. Internal analytics use aggregates and have no new raw export. Neon retains 24 hours of point-in-time recovery history. Follow the [recovery runbook](DATABASE-RECOVERY.md) to reconcile deletion operations before restored identities can sign in.

The new processing is linked first-party usage data, subject to applicable privacy obligations and the existing storage/choice assessment. The collected fields use existing game and account transport; this release adds no new storage technology or ad-consent purpose. Reassess the scope if Pack One adds collection sources, uses the data for advertising, or starts an external transfer. [ICO storage and access guidance](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guidance-on-the-use-of-storage-and-access-technologies/how-do-we-comply-with-the-pecr-rules/)

## Acceptance evidence

[Integrated CI and device release gate](PLATFORM-DEVICE-ACCEPTANCE.md) tracks the technical evidence and physical acceptance.

| # | Acceptance criterion | Evidence / gate |
|---|---|---|
| 1 | Web start and finish | Gateway + PostgreSQL lifecycle contract |
| 2 | iOS attribution | Native request/header contract; physical iOS verification |
| 3 | Android attribution | Native request/header contract; physical Android verification |
| 4 | Mobile browser stays web | Browser origin/cookie precedence tests; mobile browser verification |
| 5 | Older native clients | Native transport-only unknown OS tests; installed previous builds |
| 6 | Invalid/missing value | Gateway and worker enum/guard tests |
| 7 | Web start, iOS finish | PostgreSQL cross-platform lifecycle |
| 8 | Android start, web finish | PostgreSQL lifecycle |
| 9 | Result repair keeps final stamp | Injected persistence fault + different-platform retry |
| 10 | Duplicate final events prevented | Idempotent result/analytics assertions |
| 11 | Scoring, leaderboards unchanged | Existing regression suites |
| 12 | Filters reconcile | SQL aggregate and Admin browser tests |
| 13 | Distinct linked/guest identities | Grouped deduplication + mature adoption reporting; never sum platform uniques |
| 14 | Unknown historic activity retained | Migration defaults and synthetic unknown fixture |
| 15 | QA/admin excluded | Synthetic exclusion and SQL filters |
| 16 | Account deletion | Account deletion smoke and FK cascade |
| 17 | Supporter/Elite excluded | Placement-serving tests exercise current Supporter, Elite and provider grant protections |
| 18 | No prohibited identifiers/SDK | Diff review |
| 19 | No unnecessary ATT prompt | Diff review; separate existing AdMob checks |
| 20 | Existing privacy choices | Existing native privacy and browser regression suites |
| 21 | Admin-only | Admin authentication and route tests |
| 22 | Performance/regression | Final CI and nine passing paired route comparisons on the integrated candidate |
| 23 | Privacy/store decisions | Approved website notice and published label review; internal native policy and device acceptance are tracked separately |
