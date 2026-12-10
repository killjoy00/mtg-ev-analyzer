# Launch response and usage controls

The production launch watcher requests a five-minute GitHub Actions schedule, but GitHub schedules are not a delivery guarantee. Alert-mode runs therefore persist a sanitized gateway-log coverage watermark in issue #596 (`[launch watcher] Coverage state`) instead of assuming the current run arrived on time. Each threshold calculation is still exactly a 15-minute window: window endpoints advance in five-minute steps, a two-minute settlement delay avoids treating the newest log edge as complete, a first run bootstraps two hours, and every later run replays the most recent 30 minutes for late log arrival before moving forward. Catch-up remains bounded to 30 new windows (2.5 hours) per run. If a run ends with recoverable backlog after successful inspection and state persistence, it routes a `coverage_pending` incident and immediately dispatches the same workflow as a serialized continuation. If a window failed or state could not be persisted, the immediate continuation is deferred, the incident remains active, and the independent schedule/watchdog retries from the durable state instead of rapidly repeating an identical failure. Continuations preserve the existing concurrency group, increment a reviewed depth counter, and stop after 12 chained passes. Dispatch failure or depth exhaustion routes `coverage_continuation_failed` and fails the run; the next independent schedule can start a new bounded chain. Recoverable coverage incidents close automatically once no corresponding condition remains. A `telemetry_unavailable` incident also closes automatically after a later run proves the coverage watermark persisted, no catch-up windows remain, no telemetry window failed, coverage is recoverable, and the run recorded no telemetry errors.

Coverage advances only through the last fully inspected new window. A failed, truncated, schema-invalid or inaccessible replay/catch-up interval stops forward progress; a later run starts from the durable watermark again. The workflow's concurrency group serializes alert-mode executions, and the state update re-reads and monotonically merges the issue body so a stale writer cannot move the watermark backward or erase recorded alert-window evidence. Duplicate retained events are keyed by verified provider/application event identity inside each query. If the exact gateway-request filter returns a recognized quota diagnostic, the watcher re-reads the full structured service window with the existing bounded completeness checks, reconciles every narrow request identity and value, and excludes only recognized non-request diagnostics. Unknown or malformed events, incomplete sampling, and missing or conflicting request identities still fail closed. Recent successful windows are deliberately replayed so an event that arrives late can still breach its original 15-minute threshold.

Workers Logs retention is plan-limited. The watcher uses the documented three-day minimum retention as a conservative recoverability bound even if the account may retain more. If the first missing 15-minute calculation requires logs older than that bound, the run reports `coverage_unrecoverable`, does not advance across the gap, routes a category-specific incident, and fails. Operators must not infer healthy coverage from a later current-window query after such a gap.

The existing independent Neon `pack1-account-deletion-maintenance` Function Trigger also checks the public sanitized coverage watermark after its deletion-maintenance work. If issue #596 is absent/invalid/inaccessible or `covered_through` is more than 30 minutes behind the trigger's edge-attested scheduled time, `pack1growth` logs a structured `launch_watcher_stale` event and returns 503 for that trigger invocation.

The same Neon invocation now owns a bounded recovery path for delayed or missing GitHub schedule materialization. It does **not** reimplement launch monitoring: it dispatches the existing `.github/workflows/launch-alert.yml` root with `continuation_depth=0`, after which the workflow's existing concurrency group, monotonic #596 state, replay windows, retention bound and #644 continuation chain remain authoritative. Recovery state is stored separately as `launch_watcher_recovery_dispatch_v1` in `settings` and is claimed with compare-and-set semantics so concurrent Neon invocations cannot intentionally create duplicate roots. A stale episode is limited to three independent root attempts. A failed dispatch may retry on the next ten-minute Neon interval; an accepted dispatch that shows no coverage progress waits 20 minutes before another attempt; an in-flight claim expires after ten minutes. Any coverage progress suppresses another independent root, and the first fresh check resets the recovery state.

Coverage cadence (#802): GitHub's five-minute schedule for `launch-alert.yml` was measured to materialize only every ~2–8 hours, so coverage used to advance only after it went stale, producing a stale log, a 503 and a recovery dispatch about every 30 minutes. The same Neon invocation now also dispatches the same root ahead of time while coverage is still fresh but at least 20 minutes old, at most once per 15 minutes (`launch_watcher_cadence_dispatch_v1` in `settings`, compare-and-set). A cadence failure is logged as `launch_watcher_cadence_dispatch` and never fails the invocation. The 30-minute stale definition, the recovery path above and the operator alert are unchanged and remain the incident signal if coverage stops advancing.

The dispatch credential is `PACK1_LAUNCH_WATCHER_GITHUB_TOKEN`, a fine-grained GitHub token restricted to `killjoy00/mtg-ev-analyzer` with Actions write permission. It is stored in the protected `pack-one-mobile-release` GitHub Environment, injected only into the production `pack1growth` deployment, and intentionally absent from development. The guarded release validates its shape before backend changes, development smoke requires launch recovery to be unconfigured, and production smoke requires it to be configured. `/health` exposes only a boolean configuration marker, never the token. Rotate the token by replacing the protected environment secret and rerunning the guarded release; do not widen the token to repository administration or move it to a repo-wide secret.

The Neon invocation also owns an independent operator route, but routine automatic recovery is intentionally quiet. A durable `settings` state starts a 30-minute alert grace period when coverage first becomes stale. If the watchdog restores fresh coverage during that grace period, the state resets silently and no stale or recovery email is sent. If coverage remains stale through the grace period, the already-provisioned Pack One Resend credential sends one transactional stale notification to Pack One's established product/support mailbox, `admin@packone.pro`; repeated ten-minute stale checks deduplicate that episode. A first transient GitHub dispatch response (HTTP 500/502/503/504) stays logged and the stale Neon trigger still returns 503, but its existing bounded ten-minute recovery retry is allowed before urgent email escalation. A second transient failure, a non-transient dispatch failure (including authentication), dispatch-state failure, or exhausted attempts bypasses the notification grace and alerts immediately. Routine stale coverage still has a 30-minute operator notification grace period. Alert emails distinguish persistence beyond grace from an urgent dispatch failure; this does not widen the 30-minute coverage freshness limit, change the three-attempt cap, or suppress failure logging. Fresh recovery always resets the operator state silently; there is no routine `Launch coverage recovered` email. The destination is the same public support mailbox documented for product support and store submission; the Auth deletion service-principal address is not used as an implicit alert recipient. Delivery is persisted as pending before the send and uses a deterministic provider idempotency key, so a failed or ambiguous send is retried without intentionally duplicating mail. Alert-delivery failure is itself logged.

The stale detector remains independent of GitHub schedule delivery even though the recovery action is authenticated to GitHub: detection runs on the Neon schedule, reads the sanitized public watermark, and does not depend on a GitHub Actions run being created first. It uses no production gameplay request, IP, player identity or QUOTA_KEY. If GitHub dispatch fails, the stale operator email and 503 remain observable through Neon. Manual deletion-maintenance recovery does not perform the stale check; only the independent Neon schedule does.

The watcher separately reads the last complete UTC day's production Worker requests and whole-project Neon compute/egress. It performs no SQL and does not keep computes awake. Daily Neon usage includes development and CI branches, is delayed, and is retained for operator context only; it does not route a production incident because the provider metric cannot attribute the usage to production. Release/PR `check` mode remains a current 15-minute verification and does not mutate the durable alert watermark.

Thresholds live in `scripts/launch-alert.mjs` and the gateway shares its latency boundaries through `launch-alert-policy.mjs`. The availability guard remains at least five 5xx and over 1% estimated requests per 15-minute window. Ten unclassified or network/application 429s remain an alert. Confirmed per-player mobile sign-in/signup limiter responses produce a separate `authentication_429` warning at ten events. Classification requires the protected origin's finite internal marker; incoming client headers, account-route guesses and unknown limits cannot downgrade an alert. The marker never reaches the browser, and no quota, counter, deadline or retry policy changes.

The gateway retains every response over five seconds or with a quota check over one second, every 4xx/5xx, and 10% of other successes. Each event carries its actual inclusion probability and a tail-sampling version. Weighted request estimates remain valid; latency counts are not multiplied by ten. Three retained responses over five seconds or quota checks over two seconds in a 15-minute window produce warnings. Quota checks over one second remain fully retained and reported for diagnosis; three such core gameplay/session checks per window still escalate after a continuous 30 minutes of breached five-minute endpoints, even below the two-second warning threshold. Slow-request escalation is unchanged. Admin/account-only quota slowness over the higher warning threshold remains visible as a warning. Mixed old/new gateway releases are explicitly reported as `legacy_or_mixed`; their latency counts do not establish a comparable full-retention baseline or an SLO. Gateway timing ends at response construction, not at complete body transfer or browser rendering. Diagnostic categories are finite feature/failure classes, not request logs or identities.

Every alert-mode run still sends one `GET https://api.packone.pro/draft/health?quick=1` through the gateway's quota Durable Object and origin, retrying once after five seconds. If both attempts fail to return 200 with `ok: true`, `gateway_probe_failed` is routed and the run fails. This probe does no database query. GitHub schedule delivery and the independent Neon coverage dispatcher retain their existing cadence and recovery bounds; this is not a new 1-5-minute independent uptime service. Real-traffic log thresholds and the probe complement each other, and neither certifies complete gameplay health.

The watcher now reads and validates project billing-period compute/transfer counters on every usage pass, including when normal daily v2 history succeeds. The 450-CU-hour/200-GB (200,000,000,000 decimal bytes) operator warning thresholds apply to those cumulative whole-project observations, with exact period boundaries and explicit scope; daily compute/public egress stay report-only. Daily public egress and cumulative all-network transfer are different metrics and are never subtracted or relabeled. Missing/negative counters, wrong project identity or a stale/invalid billing period fail visibly. Daily history still uses the existing bounded 403/404 fallbacks. Provider observation time does not prove that accounting has settled.

Set repository variable `PACK1_WORKERS_PLAN` only after verifying the actual account subscription (`free` or `paid`). Unknown/unconfigured plans preserve the 100,000-requests-per-complete-day volume warning, without calling it an outage. Paid-plan daily volume is report-only. For Free, a separate account-wide current UTC-day query warns at 80,000 requests and alerts at 95,000, allowing headroom before the 100,000 daily allowance; the provider may report with delay. These are not instantaneous or gateway-only counters. No billing permission, provider secret or subscription is changed. Truncated, malformed or inaccessible telemetry fails the check; a partial query is never silently marked covered.

Incidents use one open issue per category, without person assignments or repeated comments. Titles distinguish `[launch alert]`, `[launch warning]` and `[launch recovered]`; existing category issues are reused, including across paginated issue lists. A small allowlisted lifecycle marker records first/last breached window ends, observed episodes, current/worst severity, and `active`, `recovering`, `recovered` or `unknown` status. Existing evidence is retained. New issue bodies contain category/status and operating instructions, not detailed production telemetry. Recovery requires a fully inspected, persisted, current coverage target and 30 minutes beyond the last bad window; incomplete monitoring reports `unknown` rather than recovery. A successful explicit probe proves probe recovery. A recovered issue stays open for investigation, and a new breach updates the episode rather than being silently swallowed. Unchanged healthy states do not produce polling edits. `pause_outreach` is based on currently active alert-severity conditions, not a historical replay breach or a warning. Check that field and current incident status before resuming outreach; absence of a current breach does not identify its cause.

The 450-CU-hour compute warning was approved by the owner on November 26, 2026 (#1845), replacing 200 CU-hours. It is an internal warning threshold, not a provider allowance, cap or subscription change. A completed, watcher-authored compute warning acknowledges only the exact provider billing-period boundaries and threshold recorded in its sanitized lifecycle marker; the watcher retains the active warning in its usage report but does not open another identical issue after closure. A different billing period or threshold can warn again. Legacy warnings without the exact marker, unrelated categories and non-completed closures do not count as acknowledgements. An unavailable or incomplete acknowledgement lookup fails visibly without suppressing the warning or independent incidents.

Whole-project daily Neon compute/egress observations never create production incidents. Existing GitHub report retention and the independent Neon stale email route remain in place; no private-routing migration or recipient change is included. Do not publish expanded diagnostics or private source logs in an issue. `coverage_pending`, `coverage_continuation_failed` and cleanly recovered `telemetry_unavailable` incidents retain automatic closure; threshold, probe, usage and unrecoverable-coverage incidents remain operator-closed. A long-lived warning never suppresses an independent availability or monitoring failure. Issue #541 remains billing-period usage context only; #596 remains the unchanged coverage watermark. PR validation is offline and cannot post incidents. Zero retained events do not prove production instrumentation works; verify release-tagged events after the guarded gateway rollout.

## Egress recovery evidence (#541)

Use the `Egress recovery evidence` workflow (`egress-recovery.yml`) for a read-only provider observation. It runs on relevant PRs/main changes, by manual dispatch, and on a requested daily 15:43 UTC schedule. It retains `neon-egress-evidence/report.json` artifacts for 90 days and compares with the previous successful main observation. It makes bounded Neon metadata/history GET requests only: no SQL, corpus payload download, compute wakeup, resize or branch mutation. See `docs/reports/egress-recovery-2026-09-26.md` for the initial evidence and known limitations.

Always record provider, project/branch identity, exact metric, unit, scope, billing-period boundaries, collection timestamps and delta. `project.data_transfer_bytes` is a whole-project billing-period counter including production, development and CI; do not call it daily production traffic or subtract public-only history from it. `observed_at` is the collection time, not a provider consumption watermark. An unchanged counter proves only an unchanged reported counter, not zero actual traffic or settled recovery. Missing/incomplete/paginated history is not zero usage, and unowned/deleted branches prevent complete CI attribution. Do not assign the project-minus-visible-branches remainder to CI.

The evidence collector rejects comparisons across period, scope, metric or identity changes. A decreased counter within a period is an uncomparable provider correction/reset, never negative usage. A new billing period establishes a new baseline; wait for a second comparable observation for an interval delta. The history request excludes two recent hours and starts after the first complete post-fix UTC hour; that allowance is not a guarantee that provider accounting has settled. HTTP 403/404 history responses are retained as unavailable. Authentication, rate-limit and server failures remain visible failures.

Do not close #541 solely because the earlier no-op scan was fixed or because the counter stopped changing. The egress warning threshold was increased at owner request on October 27, 2026, from 50 GiB to 200 GB (200,000,000,000 decimal bytes), applying to the provider's cumulative whole-project billing-period transfer counter. This changes only the operator warning threshold: it did not change Neon billing allowances, consumption, or the compute threshold at that time. After rollout, verify the watcher reports the new threshold and that the former egress warning is recovered; close #1338 only with this change documented, not as evidence of lower consumption. Keep the evidence collector's distinct 5-GiB daily threshold and independent error/latency/quota/coverage incidents unchanged. No automatic closure is performed by the evidence workflow.

## Investigating slow requests (#1272) alongside quota latency (#1273)

The production `slow_requests` warning fires when a 15-minute window has five
requests over five seconds or two HTTP 5xx responses over five seconds. The
gateway retains every response over five seconds for investigation. Sustained
gameplay latency still escalates after a half hour of consecutive bad window
endpoints, each with at least three slow gameplay requests. See [#1851](https://github.com/killjoy00/mtg-ev-analyzer/issues/1851).

The **One-shot private quota timing investigation** workflow already collects
verified, read-only Cloudflare gateway records with quota handler records. Its
private report now includes a `slow_request_stages` section from those *same*
gateway rows, without additional provider queries or production traffic. Run
it on reviewed main or through its protected manual dispatch; the original
privacy, time-window, retention and readback controls still apply.

The section counts only observed responses taking **more than five seconds**
with `tail_sampling_version: 1` and `sample_rate: 1`. Incomplete or legacy
sampling is counted separately, never used to assert a total or a traffic SLO.
Slow responses are grouped into gameplay, account/profile, admin and other,
without raw request paths, user information, IPs or traces. Overlap with
quota checks over one second and upstream calls over five seconds is retained,
as are slow 5xx counts and the no-upstream subset.

A complete gateway-stage row has bounded total, quota and upstream durations.
The remaining gateway time is calculated only if the parts do not exceed the
total beyond five milliseconds of rounding allowance. Missing or inconsistent
timings remain explicitly unclassified. Dominance is **an observation, not a
root-cause assertion**: the residual can include request handling, queueing or
instrumentation, while gateway completion time excludes downstream body
delivery and browser rendering. Do not infer full-traffic p95 from a retained
slow-tail-only sample or treat a recovered incident as a verified fix.

### Read-only replay of recent latency breaches

The protected **One-shot private quota timing investigation** workflow now
discovers the current open machine-managed `slow_requests` and `slow_quota`
issues by category using bounded, read-only GitHub pagination. It ignores pull
requests and requires a single matching watcher-created issue per category.
On reviewed main, it collects the existing settled recent window **and**
up to two latest breached intervals, if they remain inside the conservative
three-day provider retention bound. For each issue, it queries only from
20 minutes before the reported breached-window end to five minutes after
(25 minutes total). It never treats that incident timestamp as the exact
offending request time. An `unknown` incident can replay its last observed
breach even when the last fully checked target is behind it. Both timestamps
must remain canonical and non-future, and the window must pass the same
settlement and retention bounds; replay does not establish recovery. Missing, malformed, mismatched or future issue
state fails the private diagnosis; absent open categories, expired retention
windows and windows not yet settled are explicitly skipped. An explicit operator time-window
override takes precedence and makes no incident lookups.

Replayed records use the **same verified, read-only telemetry queries**,
private report destination, fail-closed access checks and verified readback.
The workflow does not add a schedule, change alert thresholds, query Neon
or call application APIs. No raw traces, IPs, account details or request
paths appear in public Actions output or GitHub issue comments. A passing
workflow proves that the scoped report was saved privately, **not** that
the production latency root cause has been fixed.

### Automated, privacy-safe latency classification

The protected private forensics job now emits exactly one
`PACK1_LATENCY_TRIAGE` line **after** the private report has passed
verified readback. Each latency category gets a fixed-vocabulary stage
classification, its current verified issue number (or null), and a narrowly
scoped next engineering action.
The full measurements remain in private storage; the public line
does not expose timestamps, individual timings, exact counts,
routes, request traces, provider IDs, user data or arbitrary text.

The fixed public triage now also describes the **coarse traffic group** behind
the slow-request samples (`gameplay`, `admin`, `account`, `other`, `mixed`
or `unverified`). For slow quota, if quota dispatch/wait is dominant and
handler-completion coverage meets the established gate, it prints a coarse
`wait_signal`: `retry`, `handler_concurrency`, `cleanup_overlap`,
`multiple`, `no_majority` or `unverified`. A signal requires at least
three corroborating slow samples and a two-thirds majority of its own
measured population. Retry is assessed over all retained slow gateway
calls; concurrency and cleanup are assessed only over matched slow handler
completions. These populations must not be conflated. The private replay also summarizes retained slow-quota responses into
**mutually exclusive** completion classes: normal 2xx/3xx one-attempt
responses, retries, 429 rate-limit denials, 5xx failures, and unavailable
or unexpected results. After the established handler/timing coverage gate,
the public `wait_profile` is an allowlisted majority label only
(`single_attempt_success`, `retries`, `rate_limit_denials`, `errors`,
`mixed` or `unverified`). Its optional `traffic_context` uses the same
aggregate-only gameplay/account/admin/other vocabulary as slow requests. A
`single_attempt_success` majority changes the *investigation* target to
first-attempt Durable Object dispatch/queue/acknowledgement rather than to
retry policy; it is **not** evidence of a provider fault. No exact request
routes, counts, timings, tokens or user data are published.

If the gateway's **handler-vs-residual timing coverage is incomplete**,
the private report additionally groups only the missing-timing records by
validated gateway response status (success, HTTP 429, HTTP 5xx, or other).
The public `timing_gap` is then one of
`successful_response_missing_timing`, `denial_missing_timing`,
`error_missing_timing`, `mixed`, or `unverified`, but only when at
least three missing-timing records exist and a two-thirds status majority
is observed. Sparse or inconsistent evidence remains unverified, and the
next action is just to inspect the corresponding timing-header path.
A status-group finding does not establish why the header was absent.

When missing handler timings are concentrated in HTTP 5xx responses,
the private replay can now also correlate **pre-origin** slow gateway failures
with already retained Durable Object `quota_handler_start` and final
`quota_handler` events. The coarse `error_stage` is only published if at
least three such failures exist, the phase classes exactly cover them, and
one category has a verified two-thirds majority. Allowlisted possibilities
are `handler_transaction_error`, `handler_durability_error`,
`handler_completed_then_error`, `handler_completion_not_observed`,
`no_correlated_handler_logs`, `mixed` or `unverified`. A missing
completion or start log is missing **observation**, not proof the handler
never ran. A handler failure during durability does not reveal whether a
debit was committed. No protected quota policy, retries, storage.sync(),
per-user data or exact request traces change.

A fixed-label
signal is **correlation, not a causal diagnosis**: gateway dispatch/wait
also includes unmeasured remote queueing and response acknowledgement,
and handler concurrency does not prove queue delay. Sensitive traces,
exact counts, durations, request routes, network identities and customer
data remain solely in the verified private report.

Classification uses only the latest settled and retained issue-breach
window, never a quiet recent window as proof of recovery. A candidate
stage requires at least three observed slow samples, stage measurements
for at least 75% of them, and a two-thirds majority of attributable
samples. Small samples are explicitly **preliminary**, not confirmation
or proof of root cause. For quota-handler versus transport attribution,
the workflow also requires enough matched handler completions before
directing an investigation toward a specific provider substage.
Missing logs, expired windows, malformed telemetry, mixed stages and
unmatched completion records produce an explicit evidence gap instead
of an invented root cause. The corresponding private report remains
the definitive detailed source.

If the public stage is origin, investigate the corresponding Neon
function and SQL read-only evidence. For the quota handler, examine
durability versus transaction time without enabling the failed
reservation candidate. For quota transport/wait or gateway residual,
inspect boundary/dispatch instrumentation before changing timeouts
or blaming provider latency. Keep both incidents open until a tested
fix and independent real-traffic evidence justify closure.

The November 14 hosted synthetic confirmation
([run 43627818113](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/43627818113))
failed the unchanged quota reservation tail gate: only one of eight cohorts
in each A/B repeat improved all required tails. Although cached-credit
calls were fast and write decisions fell roughly 87%, the batch-write
path showed long client waits and aggregate client p99 regressions.
Keep production reservations off and do not close #1273 on that evidence.

If quota dominates, evaluate the existing preview-only reservation experiment
and its failed/pending provider tail-latency gates before considering rollout.
If upstream dominates, inspect the corresponding private Neon function and
SQL evidence without repeating writes or waking computes for diagnosis.
If residual dominates or stages are missing, examine the private gateway
failure classification and instrumentation before changing timeouts. Keep both
issues open until a reviewed fix is measured against equivalent traffic.

## Responding to a launch incident

1. Pause outreach and further load escalation. Inspect the watcher artifact, exact gateway release, latest secure-auth release, and load artifacts. Do not repeat mutations as diagnostic probes.
2. For 429s, inspect `quota_scope` and backend status. Request/session network limits indicate shared-network pressure or abuse; application 429s can be per-player/account limits. Do not rotate QUOTA_KEY to clear counters. Confirm legitimate shared-network traffic before proposing a policy change, and rerun the NAT and runtime gates.
3. If `quota_ms` is high, inspect Durable Object latency and errors. If `upstream_ms` dominates, inspect Neon Functions latency, compute state/size and database query plans. The five-second quota deadline and 120-second shared origin deadline bound requests; they are not latency targets.
4. A practice-cache refresh can return retryable 503 with Retry-After. Use `scripts/warm-practice-cache.mjs` through the guarded release/maintenance workflow, verify the current serving revision, and investigate bulk imports or policy changes that invalidated it. Do not bypass serving quality or silently use stale inventory.
5. For usage alerts, inspect the corresponding complete UTC day and separate production from disposable branch activity in Neon. Stop optional experiments and remove expired disposable branches after ownership verification. Do not downsize live compute during an incident without evidence.
6. Restore the last known-good reviewed Functions/gateway revision through the secure-auth release workflow if the new release caused errors. Deploy compatible backend Functions before the gateway. Keep additive migrations 0038/0039 and the existing QUOTA_KEY; do not drop cache tables or roll back corpus data as an application rollback. Verify cookie refresh, a guest Daily, release identity and alert query access afterward.

Public leaderboard/profile caching remains conditional on measured cost. Cached public results would need strict separation from authenticated self-profile responses, short explicit TTLs and purge semantics. Do not cache account/session or run mutation responses. Retained fixture plans and measured route latency determine whether that work is necessary for the declared launch target.

## Browser script errors

The main site (`index.html` via `bootstrap.mjs`) reports uncaught script errors and unhandled promise rejections as `client_error` product events through the existing `/v1/events` pipeline. Each event carries only `kind` (`error` or `rejection`), `context` (the message with URLs and email addresses replaced, 100 characters), `type` (same-origin `file:line:column`, or `(unknown)` for rejections), `surface` (page path without query or hash), plus the usual allowlisted game `mode`/`set` and browser-session id. Extension, third-party and opaque cross-origin errors, and offline/aborted/timed-out requests are not reported; a page sends at most five distinct reports. Server and gateway monitoring above remains the authority for API availability; these events show what broke in players' browsers.

Review after a release or a player report:

```sql
SELECT event_props->>'type' AS location, event_props->>'context' AS message,
       event_props->>'kind' AS kind, count(*) AS events, count(DISTINCT player_id) AS players,
       min(created_at) AS first_seen, max(created_at) AS last_seen
FROM analytics_events
WHERE event_name='client_error' AND created_at > now() - interval '7 days'
GROUP BY 1,2,3 ORDER BY players DESC, events DESC LIMIT 50;
```

The native apps do not report script errors yet; adding it changes the App Store privacy and Google Play Data Safety declarations.

## Rejected account and player sessions

The Growth function logs one JSON line per rejected session instead of a stack trace: `player_session_rejected` and `account_session_rejected` (401s, #803) and, since #1138, `account_csrf_rejected` (the web Account page's “Account request could not be verified.” 403). Each line carries only `event`, `reason`, a path with ids replaced by `:id`, a client class (`browser`, `native_account` or `no_origin`) and `release_commit`. Tokens, cookies and account identifiers are never logged. These lines live only in the Neon console's logs for the Growth function; nothing alerts on them. When a player reports the Account error, filter those logs for `account_csrf_rejected`: `missing` means the page could not read its security cookie, `invalid` means the cookie was malformed, and `mismatch` means the cookie belongs to a different session than the account cookie.
