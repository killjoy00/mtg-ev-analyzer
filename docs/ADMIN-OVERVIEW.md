# Admin overview and reporting pages

Overview at `/admin/` contains three fixed distinct Daily player-ID counts (latest Pacific game day, last seven days and last 30 days), one filterable activity chart and compact platform breakdown, and a retention strip. The seven-day change uses the previous seven-day aggregate. Counts are not sums of daily distinct IDs; the 30-day figure is the all-format, all-platform aggregate independent of chart filters. Missing values remain unavailable. The chart and table use matching dates, format and platform; exact chart values are available on expansion. Detailed activity, Custom Practice, starts, cross-platform transitions and attribution reports are available on demand under Players & Retention. Growth owns acquisition and has a read-only inventory fallback when Sponsorships is not enabled for the viewer. Enabled owner sponsorship management hosts the same inventory report. Operational summary cards and redundant tool shortcuts are removed; player feedback is reachable from Puzzle Performance, accounts from Players, and campaign/creator tools from their existing sections. Historical Lab research is retained separately.

## Page map

| Page | URL | Primary job |
| --- | --- | --- |
| Overview | `/admin/` | Player counts, activity chart, platform breakdown, retention |
| Players & Retention | `/admin/?area=players` | First-Daily cohorts, mature returns, repeat play and detailed activity (7/30/90 days) |
| Marketing & Growth | `/admin/?area=growth` | Source/campaign performance, first-Daily retention, YouTube results |
| Puzzle Performance | `/admin/?area=insights` | Draft decisions, difficulty, partial credit, quality watchlist, export |
| Publishing | `/admin/?area=publishing` | Active channels, creator publishing summary and owner email controls |
| Player Feedback | `/admin/?area=reports` | Broken decisions, repeated complaints, profiles |
| Sets & Data | `/admin/?area=corpus` | Live and awaiting sets, source inventory, verification, status changes |
| Sponsorships | `/admin/?area=sponsorships` | Owner-only campaign drafts, previews, exclusive scheduling, lifecycle and aggregate reports; visible only when management is enabled |
| Settings | `/admin/?area=team` | Owner-only administrator access and audit |
| Users | `/admin/?area=users` | Authenticated account directory, guest vs signed-in activity, account actions |
| Campaign Links | `/admin/?area=campaign-links` | Campaign report, existing links and new links |
| Creator Challenges | `/admin/?area=creator-challenges` | Existing challenges first, then creation/publishing |
| Patreon | `/admin/?area=patreon` | Owner-only editorial calendar, draft review, season posts, setup and verification history |

Existing deep links and mutation protections remain intact. The secondary tools
are not deleted or replaced by mock screens.

## Definitions and guardrails

- Daily reporting dates are Pacific game dates. A first-Daily player is counted by
  the date of their first-ever **completed** Daily across all corpus versions.
  Preserve calendar dates rather than shifting them into another time zone.
  Sponsorship campaign start/end fields are actual instants shown and edited in
  the viewer's local time zone; prices are in dollars. Follow the [design system](DESIGN-SYSTEM.md#human-readable-values-and-labels)
  and [Owner sponsorship guide](ADMIN-OWNER-OPERATIONS.md#sponsorship-management-owner-only).
- Next-day and seven-day return rates divide **returned / mature**, aggregating
  denominators across attribution groups. They do not average percentages or
  count people whose follow-up period is still open.
- Linked accounts are combined; guests use browser/player identities. QA and
  admin players are excluded according to the existing Habits contract.
- Trend weekly players are deduplicated within each week. Observed players
  who merely saw a pick are not the same as completed-run players.
- Platform reporting counts starts and completions independently, across all corpus versions. Daily uses Pacific game date; non-Daily uses start date and accepted completion date (legacy persistence-time fallback is labeled). Start-cohort rates include eventual completions, even on another platform or outside the window. Unknown and older native clients remain visible. Cross-platform adoption counts existing linked account or guest identities with observed completed play on both web and native; unlinked guests are never guessed to be the same person. Observed resumes require a valid unfinished-run view after at least 30 minutes without recorded activity; no retroactive inference or counting polling. These are internal aggregate counts, not sponsor impressions.
- The Players & Retention platform cohorts use the first-ever eligible Daily start and completed Daily day, across all corpus versions. First-start conversion means a completed Daily within seven Pacific game days; retention uses mature next-day, seven-day and 3-in-7 denominators. Returns may happen on any platform. Multiple first-day platform categories are mixed/uncertain, not a guessed ordering. The optional report loads on expansion and never equates first gameplay with installs, site visits or account sign-ups.
- Open Audience and sponsorship inventory under Marketing & Growth or Sponsorships. Select 7, 30, 90 or custom complete Pacific days and apply dates. Audience covers all formats while the placement filters affect inventory; web-only rows (page views, visitor IDs, browser sessions, country breakdowns and readable active time) are labeled `(web)`, while screen visits and gameplay counts cover all platforms. QA, `measurement_qa` and admin players are excluded across audience and placement queries. Passive checks cover home, leaderboard and verified Daily results even while delivery is off, using their own rate-limit bucket separate from live sponsorship delivery. Gross visits deduplicate by player, placement, platform and ephemeral visit ID; in-screen Daily pick review (web and native) and native leaderboard filter switches reuse the current visit ID rather than counting repeat visits. Visible proxies require an eligible visit and nearby content in view for one second. They can undercount when there is no anchor. Keep forecasts internal. They require seven or more observed days without gaps and at least ten eligible IDs. Bookings remove any overlapping Pacific day and still display booked days when a slot has no observed visits in the selected window or platform. The lower quartile estimate is a planning scenario. Gameplay start/final pick do not check advertising membership. Repeat checks deduplicate per player/Pacific day/platform/placement; mixed states are blocked. Unobserved checks and other ad providers are not inferred. The shareable count requires observations on every day of a fixed 30-day window, reconciled eligibility and at least 20 eligible identities. Never present gameplay completions or observed checks as impressions; use the separate campaign report for render/viewability/click evidence.
- Platform trends include daily, Monday-based weekly, monthly distinct active IDs and returning identities, clipped to the selected custom or preset window. Coverage includes earliest observed attribution stamps and the historical unstamped count. Returning is based on prior Daily play, not a causal claim.
- Marketing first-touch attribution is client-observed and best effort. Its
  tracked arrivals, first tracked players and authoritative Daily sessions
  must never be treated as one exact conversion denominator.
- Campaign comparisons reuse the Habits first-Daily cohorts and seven-day
  mature denominators, not a second retention query. Always show returned / eligible.
  Fewer than 20 eligible people is labeled a small sample; those campaigns are
  not ranked by return rate. A full week must have elapsed for eligibility.
- Publishing: a successful workflow is not proof of a public post. Patreon
  reports verified publication only when the independent check succeeds.
  Email counts represent subscribed settings, not necessarily sendable mail.
- Overview never publishes, retries operations, edits users, or fetches owner
  team records. Failed reads say unavailable, not zero. Owner-only actions and
  CSRF/confirmation protections are unchanged.
- Set readiness is healthy only when current and verified. Live-set metadata
  does not replace a fixed Daily.

## Verify platform reports after promotion

Use read-only Admin views and aggregate database checks for the same Pacific
date window. Reconcile starts and accepted completions separately across the
platform buckets, including both unknown categories. Compare the matrix with
completed runs and confirm QA/staff are excluded. Distinct identities can
appear in more than one platform row, so use the all-platform distinct total.
With direct delivery off, passive placement checks still record visits and
visible proxies unless `PACK1_INVENTORY_DISABLED=1`, while paid campaign
renders, viewability and clicks remain zero. The campaign report is the source
for any actual render or viewability metrics.
See the [staged acceptance runbook](PLATFORM-DEVICE-ACCEPTANCE.md).

## Incomplete measurements — not fabricated

These need dedicated reporting or native analytics work: account creation to
first Daily; one-and-done registered accounts;
app store impressions, installs, attribution and conversion;
native sharing; and reliable
last-successful-public-post status for every automated destination.

The new pages deliberately avoid deriving those from mismatched counts.
Implement each with a documented definition and a bounded aggregation before
displaying it as a real KPI.

## Checks

`node --test tests/admin-overview.test.mjs tests/admin-subpages-ux.test.mjs`

`tests/admin-e2e.mjs` exercises new navigation, the player cohort report,
account directory, creator/campaign tools, and the retained security contracts.
Screenshots use synthetic accounts and data only.

The Players & Retention page keeps the existing all-cohort Ever 3-in-7 and rolling seven-day Daily health reports inside **More on Daily habits**. Marketing & Growth keeps the full YouTube watch-time, Short format, retention-point and subscriber report under **Full YouTube report**. Moving a report never discards a measured field.

**Campaign comparison caveat:** Habits combines linked accounts, while campaign-performance Daily sessions use each player ID's own recorded source. Linking a guest identity can make campaign rows differ. Do not divide a cohort count by Daily starts to claim a conversion rate. The linked-source fixture tests that these numbers are not silently reassigned. Growth summary totals include only the first 80 returned campaign groups and are not all-site totals.

**Feedback triage performance:** Open decision reports still prioritize broken picks and repeated independent reporters. The priority query counts reporters only for puzzle IDs in the *filtered open inbox*. Reviewed/dismissed/all-status pages first select the requested 25 reports, then count reports only on those pages' puzzle IDs. The existing `draft_run_decision_reports_puzzle_idx` supports the grouped lookups. This prevents an all-history aggregation on each chronological inbox request. A live `EXPLAIN` on representative data is still useful to monitor growth; the code and tests do not claim a measured speedup.

Marketing & Growth also retains the original Daily result-share funnel (finishers, sharers, tracked visits, attributed starts/completions, dated visits and both directional rates). It loads only if an admin expands **Sharing Daily results**, keeping the main report fast. Its Daily type filter and selected date window are passed to the original read-only measurements endpoint; no new share tracking is implied.

## November 22: presentation cleanup

The Sets & Data page now shows the existing set status above the inventory
table, with detailed snapshot and model evidence still available on demand.
Marketing has one definitions panel and no duplicate links; Publishing labels
workflow history as such, rather than proof that a post appeared. Overview,
Players, Puzzle Performance and the other tools use shorter, more direct copy.
The existing report sources, filters, controls, and access checks have not
changed. No new tracking, backend endpoint, metric or schema was added.
The eligible news audience in Publishing was added separately in PR #1746.

## Actionable analytics follow-up (#2119)

Players requests the optional `audience=1` extension to Habits only. The baseline Habits query and Overview remain unchanged. The additional bounded query uses the same all-corpus linked-account/guest identity and QA/admin exclusions. Calendar weeks are Monday-based; the date range clips partial weeks, and today is excluded. New = first Daily in the calendar week; retained = played the previous calendar week; reactivated = played before but not the previous calendar week. The active-day buckets partition the weekly audience. Weekly first-Daily cohorts follow each person's first date at offsets 7–13, 14–20, 21–27, 28–34, and count only fully elapsed follow-up windows. The older API returns no audience field; display unavailable, never zero. Growth groups the complete Habits source cohorts and sums returned/mature denominators independently of capped campaign-performance rows. Players and Growth remember the explicit 7/30/90-day preference in the session; Insights honors it when no explicit date range exists and records submitted filters in the URL. Overview retains its independent default.

Sponsorship management loads the first active campaign's measured report before draft configuration. The printable HTML export and existing JSON export are built exclusively from the server's sponsor-safe aggregate, and withhold all detail when its suppression flag is set. Booked-time progress is not impression progress. Publishing shows verified creator publication dates only when a live-verification receipt exists; other channels link to existing editorial or delivery records, or explicitly say independent public-post verification is unavailable. The social time is a workflow target, not a verified publication. App-store acquisitions and independently verified public-post status across channels still require provider evidence.

New account follow-up uses current account linkage, fully elapsed seven-day registration cohorts, and the earliest recorded acquisition touch on a linked player before registration. Previously played, same-day, first completed Daily on days 1–7, linked without observed first Daily by day 7, and unlinked are mutually exclusive mature categories. Source may be unknown; no same-day chronological or causal conversion claim. App-store installs still require provider data. Insights requests an optional historical calibration comparison for up to 90 days: aggregate only after the Pacific game date closes, exact day/environment/round/puzzle/corpus/scoring/selection/difficulty-version match to the stored player-selection receipt, and separate model, policy, fit and calendar identities. Report observed-answer-weighted prediction and actual averages plus matched/eligible counts; never publish open-day predictions or recompute past predictions with today's model.

## YouTube and expanded sponsorship reconciliation

The quick Shorts report uses YouTube Data API per-video lifetime view and like counts, separately from the bounded Analytics request for views, engagement, watch time and retention. Missing data is unavailable, not zero; a provider-reported zero remains zero. Retention shows **Not reported** when YouTube answers with no rows, as it can for new or rarely viewed Shorts, and **Request failed** when the request itself fails. The release check reports the same difference as `youtube_retention`. The most recent returned channel-day row is delayed Analytics, not today's realtime count. Retrieval time is not the provider's processing cutoff. Read-only credentials are preserved in both reviewed release paths and passed only to production Draft Run. The recent-upload list remains bounded to 50 uploads in the requested 60-day window, not the entire channel.

Sponsorship inventory follows all nine in-app reservations in the canonical policy, including shared presenting-home and leaderboard checks. They are not format-specific, and do not change the legacy result-only sponsor-safe planning denominator. Missing observations are unavailable rather than measured zero. Legacy and presenting layouts have distinct reservations; checked opportunities do not mean a banner or credit actually rendered. Provider social planning reads the selected Pacific-date window from the authenticated YouTube channel and configured public Bluesky account. Counts are lifetime public-post statistics, not in-window impressions. Owner campaigns can reserve Bluesky and YouTube scope independently of the nine in-app slots. A campaign report only matches verified public posts from the configured account, within the half-open campaign period, with an exact `Sponsored by [Sponsor]` caption line and explicit reserved channel. A draft never counts, and older/capped or unavailable provider coverage never becomes a zero. Only complete verified public aggregates enter the existing sponsor-safe export; actual sponsor-art exposure and unique social audience are not inferred. The motion publisher can insert an escaped visible sponsor credit and exact caption line only under the separate social approval for the active, booked channels. It works before or alongside the website and mobile releases. Booking and reporting do not turn on that gate. No real campaign, social publication, mode switch or native store submission is implied.
