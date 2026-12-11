# Admin overview and reporting pages

Overview at `/admin/` is a read-only, analytics-first dashboard. Player activity and the 30-day default platform report come first, with a daily, weekly or monthly chart using exact period-level aggregate counts. The chart, compact platform table, and scope/date/format/platform selectors use the same selected period; the fixed seven-day comparison is explicitly separate. Retention and acquisition follow. Player feedback, set readiness, creator status, current Dailies and technical checks are secondary under **Operations and technical details**, loaded on expansion. Feedback is still available directly, with all moderation safeguards. The legacy blinded puzzle review is no longer an active Admin page; its frozen research assets and tests remain in Git for reproducibility, but its UI and fixtures are excluded from the site build. Pack One Lab is no longer mounted on Publishing or shipped as a browser module. This UI change does not modify scheduled jobs or publishing authorization.

Existing direct links (except the retired experiment), section navigation, browser history, metric definitions and access protections are retained. See #2109 for the redesign scope. Player counts are not derived by summing daily distinct IDs; missing values remain unavailable. Account details belong to Users; weekly player activity belongs to Overview; acquisition campaigns belong to Growth.

## Page map

| Page | URL | Primary job |
| --- | --- | --- |
| Overview | `/admin/` | Player activity, platform reporting, retention and acquisition; secondary operations |
| Players & Retention | `/admin/?area=players` | First-Daily cohorts, mature returns, first-touch cohorts and repeat play (7/30/90 days) |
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
- The internal sponsorship inventory observes the existing membership decision only when a direct sponsorship home or completed-Daily result placement is requested. Gameplay start/final pick do not check advertising membership. Repeat checks deduplicate per player/Pacific day/platform/placement; mixed states are blocked. Unobserved checks, delivery-off periods and other ad providers are not inferred. The shareable count requires observations on every day of a fixed 30-day window, reconciled eligibility and at least 20 eligible identities. Never present gameplay completions or observed checks as impressions; use the separate campaign report for render/viewability/click evidence.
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
With direct delivery off, the placement report has no new observations. The
campaign report is the source for any actual render or viewability metrics.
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
