# Pack One: light tournament direction

For canonical logo/mark files, repo-owned fonts, production colors, social/store assets, and generator guidance, use the [Pack One brand and marketing asset guide](../assets/brand/README.md). This document remains the concise product visual-direction rationale.

The visual identity follows a printed tournament scorecard: clear numbering,
compact display type, readable labels, fine rules, and three decisive play actions.
Homepage and editorial decoration use restrained Pack One / P¹ brand marks rather
than Magic card art or generic fantasy imagery. Gameplay card images remain product
content rather than decorative brand treatment.

| Element | Choice | Purpose |
| --- | --- | --- |
| Headings, wordmark, scores | Barlow Condensed, 600–700 | Distinctive competitive character and compact hierarchy |
| Reading text and controls | Source Sans 3, 400–700 | Legibility across rules, accounts, results, and small screens |
| Page / surface | `#f7f8fa` / white | Light background with clearly separated game rows |
| Ink / muted text | `#101820` / `#5f6770` | Strong reading contrast |
| Primary blue | `#1e4d7a` | Play actions, progress, and Draft Run identity |
| Cube accent | `#976822` | A restrained second environment cue |

The three Dailies occupy compact numbered scorecard rows, with a muted rust accent
for Latest Set. See [Daily homepage scorecard](#daily-homepage-scorecard) for the
approved row, progress, sponsorship and handoff contracts.
Mobile play controls remain at least 44 pixels high,
keyboard focus is visible, and prior cards retain the established 85% size relationship
to pack cards until more picks would overflow one line; they then shrink to fit, never
below 62 pixels, and scroll sideways after that. On a pick, the header carries the set,
a "Pack 1 · Pick N" label and the round steps; the pack is labelled "Choose one". Wider
screens size the pack columns so the whole pack fits when it can (cards at least 150
pixels on desktop). The primary action stays in a bottom bar: Lock pick appears once a
card is chosen (immediately in Practice, where it holds rerolls), and Next pick floats in
the same place on the reveal. Views after the first open at the run header.

Guest website primary navigation is Daily Run, Practice, How To Play, Elite, and
Sign in. Practice and Elite remain visible while account status is being checked
or unavailable. Signed-in desktop navigation is Daily Run, Practice, Leaders,
Elite, and My Pack One. On narrow signed-in screens Daily Run is omitted from
the nav because the Pack One brand returns to Daily home; Practice, Leaders,
Elite, and My Pack One remain visible. Learn moves to the website footer, with
About, Contact, Privacy and Terms; do not duplicate Elite in the footer. Preserve
the existing How To Play and account-state rules. Apply changes consistently to
manual HTML, account-aware hydration and the generated guide templates.

Elite is an ordinary, plainly styled navigation destination, not a promotional
banner. Its canonical website destination is `/elite/`. Link the existing Elite
reference in the Practice introduction and the signed-in handoff after all three
Dailies are complete; do not create a competing call to action. In My Pack One,
non-Elite Become Elite / Upgrade to Elite actions are secondary. Members with
active Elite access see their existing access/management states instead of an
upgrade prompt. No proactive upsell, modal, urgency treatment, or extra
membership promotion on unfinished Dailies is authorized by this change.
Native navigation and provider-appropriate membership flows are intentional
exceptions; do not copy website navigation or purchase links into native tabs.

Practice is a dedicated hub with unlimited regular Draft Run practice plus Elite
Powered Cube and custom-set practice. Its three cards remain visible for guests,
free accounts, Elite accounts, and loading/error states. Guests must sign in for
any practice; free accounts can start only regular Draft Runs; Elite accounts can
start all three. Loading or failed access checks never expose a start action for
an unverified capability. How To Play is the beginner manual; Learn is
the broader hub for scoring, method, set coverage, and drafting guides.

Fonts are self-hosted WOFF2 files with their SIL Open Font Licenses. The same
typography is used in gameplay, editorial pages, profile settings, and admin.
Future work should preserve this structure and avoid introducing gradients,
glass panels, decorative AI imagery, unrelated fantasy/card illustration, or an
unrelated typeface system.

Every page shares one frame: the menu, the page content and the footer start and
end at the same edges (a 1188px frame with a 24px gutter, 16px at 700px and
narrower). Daily home, Practice, gameplay and set pages use the full frame width.
Reading pages, results, leaderboards and the custom-set picker keep their narrower
columns, but those columns start at the same left edge as the logo instead of
being centered. Running text stops at 68 characters.

At 700px and narrower keep the logo and navigation on one row when they fit;
allow the section links to wrap onto another row instead of clipping, scrolling
horizontally, or hiding a destination. At 600px and narrower the logo shows only
the P¹ mark (the link keeps its "Return to Pack One home" label). Keep navigation
targets at least 44px high, including when the header wraps. Check guest,
account-checking, and signed-in layouts at 320, 390, 768 and 1440px.

Text sizes come from one scale. Reading and interface text uses 11, 12, 13, 14,
16, 17 (long-form prose), 18 and 20px. Display headings use 22, 24, 28, 32, 36,
40, 48 and 60px. Page titles (`h1`) reach 60px on desktop and section titles
(`h2`) default to 24px on phones and 32px on desktop; fluid headings pass through
in-between sizes at middle widths. The "Pack One" wordmark, the final score, the
gameplay screen and the in-game set refresher keep their own tuned sizes.

Daily home and Practice use a 600-weight display heading (60px desktop, 48px on
phones). Where needed, mode labels use 12px, 700-weight reading type; do not
repeat format names as uppercase Daily-home labels. Entry actions are centered
within their allocated action area and are at least 48px high, except the compact
phone web Daily actions, which retain at least 44px. The set picker uses selectable
rows with the shared blue, surface, and border tokens. Gameplay retains its wider
card layout.

Verification includes responsive layouts at 320, 390, 768, and 1440 pixels and
direct visual inspection of the published homepage and gameplay.

## Daily homepage scorecard

The December 1, 2026 polish (#1922) retains the tournament-scorecard direction:

- Keep all three numbered rows immediately available, with one concise title,
  a short description when useful, and one primary game action. Use **Play** for
  unplayed rows and **View result** for completed rows; accessible names include
  the corresponding Daily format. Keep action tracks aligned across sponsored
  and unsponsored rows, even when copy wraps. Do not add repetitive format
  eyebrows or a new generic free-play banner.
- For a verified zero-completion, unclaimed-player state, the Draft Run row
  retains the restrained **Start here** treatment and **Free · No account required**
  cue. Do not duplicate this cue on other rows. Keep the P¹ motif decorative,
  subordinate to content, and hidden on completed rows and narrower web widths.
- Completed rows remain compact, with **Complete · score/100** and a prominent
  tabular score. Use the readable Pacific game date and a restrained **N of 3
  complete** on the date/status line only when today's completion count is
  verified. A pending, failed or prior-day response is not a verified zero.
  Preserve current-day saved progress during refresh where already supported;
  never transfer it across account or day boundaries. The reset countdown
  and streak remain post-completion cues for verified claimed players.
- The heading **Latest Set** is stable. Its secondary line uses the actual set
  name from the persisted current Pacific-day Latest Daily schedule, returned
  as the optional `latest_daily_set_name` Daily-status field. Resolve a single
  scheduled set through its catalog name; no extra scheduling write or newest-set
  guess is permitted. If the name is missing, blank, stale, unavailable, or just
  "Latest Set", omit the secondary description rather than repeating the heading.
  A completed Latest row may show the verified name alongside its score.
  This is a display contract, not set activation or a change to Daily selection.
- After all three Dailies are complete, show one **Practice** handoff. Guests
  receive the free-account action; claimed players receive Go to Practice and
  a concise explanation of unlimited regular Draft Runs and Elite Cube/custom
  practice. Do not duplicate Practice or Elite promotions beneath unfinished rows.
  Use the [approved copy](PACK-ONE-WRITING-GUIDELINES.md#daily-homepage-copy).
- Each format may have its own compact, clearly disclosed sponsorship. Use
  dedicated space only when a creative is actually displayed; never let an empty
  slot reserve room, obscure a score, widen an action track or intercept gameplay.
  Follow the [responsive sponsorship contract](SPONSORSHIP-PLACEMENTS.md#responsive-implementation).
  The separate general banner stays after Daily content and the applicable handoff.
- For an approved all-Dailies presenting-partner variant, integrate one wordmark
  and presenting credit into the existing date/status header, retain the clean
  three-row scorecard and replace the existing banner creative rather than
  adding a second placement. Use the [presenting-partner visual and asset contract](SPONSORSHIP-PLACEMENTS.md#presenting-partner-visual-variant-december-8-2026)
  for responsive layouts, compact results, subdued leaderboard attribution and
  accessible sponsor information controls. This variant does not change standard
  individual-format placements or authorize release.

Web (`daily-home.mjs`, `daily-home.css`) is the copy/layout reference; native
(`mobile/src/screens/index.tsx`) uses the same meanings and appropriately stacked
phone/tablet layout. Preserve format IDs and destinations independently of their
display order. At this release web order is Draft Run / Powered Cube / Latest
Set; native source already prepares Draft Run / Latest Set / Powered Cube.
The coordinated web ordering change belongs to the separately verified
[Star Trek launch](https://github.com/killjoy00/mtg-ev-analyzer/issues/1728);
do not use this polish as authorization to activate a set or change generation.

Review both themes, 320/390/768/1440px web layouts, long set names, text wrapping,
guest/claimed and unavailable states, completed/unplayed combinations, and zero,
one, two or three format sponsors with and without the general banner. Also
review the presenting variant in both themes with the three source asset ratios,
no row duplication, header wrapping and no collision between sponsor information,
wordmark and primary actions. Native
screenshot/device acceptance follows the [testing and release gates](testing.md#shared-resources-and-mobile-work),
not a new required PR check.

## Human-readable dates and times

This rule applies to every human-facing surface, including web, iOS, Android,
Admin, tables, forms, reports and notifications. Never display a raw ISO 8601
timestamp such as `2026-12-01T08:00:00.000Z` or require someone to enter one.
UTC/ISO timestamps are storage and API formats, not UI copy.

- Display dates in a readable format such as "Dec 1, 2026". When a time matters,
  use a readable clock time and an unambiguous time zone, such as
  "Dec 1, 2026, 2:00 AM CST" for the example above in Central Time.
- Use the viewer's local time zone by default. If a product rule uses a fixed
  time zone, preserve that rule and label it explicitly. Omit seconds and
  milliseconds unless the task genuinely requires that precision.
- Use native date/time pickers or equivalent accessible controls for editing.
  Clearly label the time zone, preserve the stored instant when unchanged,
  and handle daylight-saving transitions without silently shifting a booking
  or deadline. Convert to the required storage format at the API boundary.
- Raw timestamps may remain in machine-readable payloads, technical logs and
  developer documentation; they must not leak into human-readable views.
- Review every new or changed date/time field in context, including Admin,
  empty/error states and responsive layouts.

## Human-readable values and labels

Never expose storage or API representations directly in any human-facing
interface, including Admin. Format values at the presentation boundary;
preserve exact underlying values, types, units and calculation semantics.

| Value | Never show | Show instead (US English examples) |
| --- | --- | --- |
| Currency in integer cents | `4900` cents | $49.00 |
| Rate stored as a fraction | `0.47382` | 47.4% |
| Count | `123456` | 123,456 |
| Duration in milliseconds | `93000 ms` | 1 min 33 sec |
| Internal format key | `powered-cube` | Powered Cube |
| Missing value | `null`, `undefined`, `NaN` | Unavailable, or the specific reason |

- Currency: show the currency and conventional decimal precision. Enter USD
  prices in dollars with up to two decimal places; convert exactly to integer
  cents on save. Never expose minor units as price-entry fields.
- Percentages: verify whether the source is a fraction or already scaled to
  percentage points. Use appropriate precision, normally one decimal place
  for summaries; retain meaningful small values, denominators and uncertainty.
  Do not round intermediate calculations.
- Counts and durations: use locale-aware grouping and meaningful units. Keep
  necessary precision. Do not group years, card/set IDs or reference numbers
  as quantities.
- Map enums and internal keys to established product names and readable status
  labels. Distinguish actual zero from unavailable, loading, not applicable,
  suppressed, pending and failed measurements. Do not invent values. Keep
  technical identifiers only where needed for support or technical inspection.
- Calendar-only dates (including Pacific Daily game dates) are not instants;
  do not shift their day through time-zone conversion.
- Apply these rules to lists, charts, tables, previews, forms, accessible names,
  errors and human-readable reports. Machine-readable exports may retain
  their documented formats. Test formatting and edit/save round trips,
  including zero, missing data, boundary values, currency precision and
  relevant clock changes.

## Web and native product parity

The current website is the default reference for shared feature hierarchy,
destination names, copy, visible data, ordering and progressive disclosure.
Before changing an equivalent native screen, inspect the actual current web
implementation and its reachable states; do not infer parity from an older
proposal, screenshot, route name or guessed control. Keep native interaction
patterns (bottom tabs, safe areas, Back, OS appearance, native switches,
purchase/consent sheets, accessibility). Record deliberate platform exceptions
and their rationale in the [mobile parity inventory](mobile-parity-inventory.md).
Never add a native setting or duplicate destination merely because it existed
in an earlier native layout.

## Compact history, charts and secondary statistics

- Show a bounded, useful preview by default. Put older rows behind a clear,
  explicit View all/Show more action and manual pagination where appropriate;
  do not make a dashboard an automatically growing history feed.
- In private My Pack One Stats, show the last ten scores as compact dated
  vertical bars with readable values, five Recent games, five Best sets,
  six achievements (unlocked first), and five Daily finishes. Preserve the
  complete history, existing details/review/share paths, Current season and
  Past rankings. Keep set coverage and shared challenges under More stats
  with expandable detail. Public profiles and dedicated detail pages have
  their own requirements; do not apply private-preview limits indiscriminately.
- Preserve original values, actual live-catalog names and empty/loading
  states; do not invent a score or overstate what a chart measures. Support
  larger text, screen readers, narrow screens and readable action targets.
  Compactness is not permission to clip content or shrink tap targets.

## My Pack One

My Pack One retains the Pack One scorecard styling and exposes local Stats,
Insights and Settings navigation inside My Pack One, not new primary
bottom-navigation destinations. The independent Insights panel presents
evidence-based pick-depth, time, format and difficulty analysis; retain the
existing caveats and accessible count/uncertainty labels. See the
[Insights specification](MY-PACK-ONE-INSIGHTS.md).

For the shared signed-in Settings overview, use Profile, Membership,
Email & privacy preferences, and Account & security, in that order.
Native also retains About Pack One. Put card size inside the native Profile
detail (with guest access); follow the device theme without a separate theme
selector. Keep profile visibility and publication exclusion independent in
privacy preferences, and account deletion under Account & security. Display
only the device platform's store billing descriptions and management actions;
do not revoke access bought elsewhere or remove required authentication and
verification. This supersedes the older proposed standalone destinations.
See the [approved design and native follow-up](design-proposals/MY-PACK-ONE-ACCOUNT-REDESIGN-2026-11-23.md#november-30-2026-native-follow-up-to-the-current-website) and [PR #1921](https://github.com/killjoy00/mtg-ev-analyzer/pull/1921).
