# Platform attribution — privacy and release review (#1897)

Development draft; not a published policy, declaration, release authorization, or legal determination. Review date: 2026-11-29. Related: #1896. See [implementation contract](PLATFORM-ATTRIBUTION.md).

## Current behavior reviewed and change matrix

Repository evidence: privacy/index.html and terms/index.html; mobile/src/nativeEditorial.ts; mobile/app/account-privacy.tsx; retention-events.mjs; worker/growth-function.js, worker/draft-run-function.mjs and worker/account-deletion.mjs; patreon-policy.mjs; worker/apple-subscriptions.mjs; native ad/consent components; .github/scripts/google-play-data-safety.mjs and existing store audit workflow. The current policy already covers player-linked game history, first-party events, account/session identifiers, advertising/commerce, and optional decision-report platform/version/build. It does not clearly describe generalized gameplay platform stamps combined with eligibility for sponsorship planning. Existing results/privacy preferences and AdMob UMP choices are distinct, not a universal analytics opt-out. No policy, declaration, SDK or consent behavior changed in this PR.

| Area | Current behavior | Proposed behavior | New personal data? | Disclosure / consent impact | Recommended action |
|---|---|---|---|---|---|
| Web | Existing account or guest credential, game history, selected first-party events and session storage | Coarse gateway transport on accepted starts, completions, resume and selected existing events; Daily membership-only eligibility snapshot | Yes, additional attributes linked to existing records; no new identity | Clarify product analytics and aggregate planning purpose; assess existing storage/access choices for all purposes | Documentation update and owner legal/privacy review; do not assume first-party analytics exemption |
| iOS | Existing native token, gameplay, optional reports, existing advertising SDK and privacy choices | Validated coarse native OS header on existing game and selected event requests; no device ID or version/build extension | Yes, linked usage attributes | Product Interaction/Gameplay Content/User ID as applicable; Analytics, App Functionality for existing uses, Advertising Data or Developer's Advertising/Marketing or Third-Party Advertising only as applicable to actual use | Compare live App Privacy labels before release; no new ATT prompt solely for this first-party feature; keep existing SDK/ATT/UMP review separate |
| Android | Existing game/session and advertising disclosures; data-safety script describes first-party app interactions and identifiers | Same coarse attribution; no Advertising ID collection for this feature | Yes, linked usage attributes | App activity/App interactions and User IDs, Analytics, evaluate advertising/marketing purpose; TLS existing transport; existing deletion; whether required or optional depends on actual choices | Compare live Data Safety declarations and actual SDK behavior; update if needed; retain existing consent controls |
| Internal reporting | Existing authorized Admin metrics | Bounded aggregate counts, existing linkage, unknown category retained; no new public user-level endpoint | Linked source data remain personal; aggregates reduce risk | Additional aggregate commercial planning purpose; role-restricted access | Minimize retention, audit role/access, no raw identifiers in exports/logs |
| External sponsorship | No delivery evidence in this issue | Sitewide 30-complete-day planning summary only when at least 20 eligible identities and no unknown/blocked eligibility; no granular external exports | No user-level disclosure intended; residual small-cell/differencing risk | Disclose aggregate planning; future click/render/viewable impressions and sponsor links require separate review | No automatic sponsor sharing; owner review each release; fixed non-overlapping reporting periods, suppress complements, no raw IDs, user-specific tracking parameters, scripts or pixels |
| Deletion | Existing account cleanup deletes linked player gameplay and analytics; account/provider handling separate | Added fields follow existing records; resume FK cascades when run removed | No new identity | Existing deletion promise must cover new data | Run deletion contract, verify anonymous/guest rights process, backups and exports before release |

## Minimal proposed policy sentence (owner approval; do not publish)

“We record whether you play on the web, iOS or Android and your advertising eligibility to improve Pack One and plan sponsorships.”

Existing retention, rights, choices and disclosures remain in force; verify whether they need separate amendments. Eligibility here is a membership-only planning state, not consent or actual ad delivery. There is no new collection of advertising IDs, precise location, raw UA/IP for measurement, fingerprints, device IDs, cross-company links, or third-party SDKs. Existing ingress/network security and ads are not changed by this statement.

## Platform and jurisdiction decisions

- Apple: [App Privacy details](https://developer.apple.com/app-store/app-privacy-details/) and [User privacy and data use](https://developer.apple.com/app-store/user-privacy-and-data-use/). Coarse platform is not a Device ID. Treat player-linked data as linked; evaluate Product Interaction, Gameplay Content, Other Usage Data and User ID as relevant. Existing ads/diagnostics disclosures must be accurate independently. This PR does not link to third-party data for targeted ads or advertising measurement and does not introduce a data broker transfer. Aggregate sponsorship planning is a purpose to evaluate explicitly, not evidence of a third-party advertising tracking implementation. No new ATT prompt proposed on the basis of platform attribution alone. Live App Store Connect selections have not been independently verified; a read-back is required, not an assumption that repository guidance equals the live declaration.
- Google: [Data Safety](https://support.google.com/googleplay/android-developer/answer/10787469) and [User Data policy](https://support.google.com/googleplay/android-developer/answer/10144311). Review App interactions, User IDs, collection required/optional, purposes, sharing, transport and deletion. Current checked-in form-building script distinguishes first-party Analytics/App functionality from existing AdMob categories. Live Play Console selections and their effective published version are not verified. No new declaration submission authorized.
- GDPR/UK GDPR: [GDPR Articles 3, 5, 6, 13, 17, 21](https://eur-lex.europa.eu/eli/reg/2016/679/oj); applicability depends on establishment, offering services or monitoring behavior in relevant territory. Treat account/guest-linked usage as personal data. Document necessity, lawful basis, purpose compatibility, transparency, minimization, retention and rights. Legitimate interests would require a documented balancing assessment, not an automatic conclusion.
- ePrivacy/PECR: [ICO storage/access rules](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guidance-on-the-use-of-storage-and-access-technologies/what-are-the-pecr-rules/) and [exceptions](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guidance-on-the-use-of-storage-and-access-technologies/what-are-the-exceptions/). Existing auth cookies/token transport and event session storage must be assessed by purpose. No new storage/access mechanism is added; that does not establish an exception for repurposed access. Where statistical exceptions apply, meet their restrictions and any objection requirement; advertising purpose is not automatically exempt. Review applicable EU member-state rules separately. If a choice/control is required, implement it before enabling collection, or defer that purpose.
- US state laws: [California CCPA](https://oag.ca.gov/privacy/ccpa) and [Texas TDPSA](https://www.texasattorneygeneral.gov/consumer-protection/file-consumer-complaint/consumer-privacy-rights/texas-data-privacy-and-security-act). Applicability depends on operator size, revenue/processing thresholds, residency, targeting and exemptions. Texas generally exempts SBA-defined small businesses except certain sensitive-data sales. No evidence establishing all thresholds or exceptions; owner must confirm business facts and other relevant states. No personal data sold/shared for targeted advertising by this change; separate existing ad integrations must be evaluated and applicable opt-outs honored.

## Retention and operational decisions

Owner decision (November 30, 2026, #1897): retain the lifecycle platform/eligibility stamps, first-party resume observations and selected analytical event attributes alongside the associated gameplay records under the existing account-deletion contract. Review continued necessity after 12 months, justify retention by category and prune when no longer needed; no separate automatic 90-day cutoff. Longer-term aggregate statistics must be non-identifying and small-cell protected. The owner approved the one-sentence wording and proposed retention approach, not publication, legal compliance, or production release. No new TTL is implemented or verified. Confirm existing event retention, Neon backup/PITR windows and restoration/deletion reapplication process, internal report/export retention and guest deletion workflow before release. No new export of raw data; delete or restrict any derived user-linked copies. A restore must not resurrect deleted accounts into active processing. Confirm access, deletion and retention in isolated development, not production writes.

## Acceptance evidence and blockers

All tests must be run on the final head, not inferred from earlier passing revisions. The PostgreSQL client contract, gateway runtime and native unit tests are synthetic; they do not establish actual mobile device behavior. The table identifies where evidence is implemented and what must be checked, not a claim that the current CI is green.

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
| 17 | Supporter/Elite excluded | Membership snapshot policy parity tests; review Apple/manual/Google grant states with current code |
| 18 | No prohibited identifiers/SDK | Diff review |
| 19 | No unnecessary ATT prompt | Diff review; separate existing AdMob checks |
| 20 | Existing privacy choices | Existing native/privacy and browser regression suites; owner purpose/control decision |
| 21 | Admin-only | Admin authentication and route tests |
| 22 | Performance/regression | Final CI, isolated representative load/query-plan review; no unverified production deployment |
| 23 | Privacy/store decisions | This matrix and owner-approved live declaration read-back; pending |

Release gates: final green CI (including isolated PostgreSQL and backend schema), representative query latency/load and no gameplay regression, physical old/new iOS and Android plus mobile web, verify production/development branch identifiers and migration ordering with Android billing, confirm live Apple/Google declarations, owner decisions on lawful basis/controls, retention/backup/exports and wording, and explicit release approval. Do not treat this document as approval. Apply additive migration 0087 to isolated development before new workers; test older gateway/clients; roll back runtime first if needed, leaving additive fields without rewriting existing history. Never deploy, change public policy/store labels, or release native builds from this draft without owner approval.

Owner-approved performance scope update: criterion 22 uses the exact live-production versus integrated attribution backend comparison described in PLATFORM-DEVICE-ACCEPTANCE.md. Independent absolute capacity work remains #1924. No change to criterion 23 or privacy, legal, deployment and disclosure gates.
