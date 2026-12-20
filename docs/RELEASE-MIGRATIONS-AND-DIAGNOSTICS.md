# Reviewed releases and private diagnostics

The secure-auth release uses `scripts/apply-release-migrations.mjs` and the
`secure-auth-release` plan in `migrations/manifest.json`. Historical SQL is
immutable. A release applies only entries missing from `pack1_applied_migrations`.
The ledger records SHA-256 identities, state and whether application was executed
or established by the reviewed baseline.

## Baseline and recovery

`migrations/baseline.json` freezes historical file identities and a schema-only
contract for the already-upgraded database. It does not claim every historical
migration was applied: only the secure release's historical plan is baselined.
Columns (including nullability/defaults), constraints, valid indexes, functions,
views and triggers are checked before inserting baseline records atomically.
Any unexpected trigger blocks baselining. No application rows or identities are
stored in the contract.

The contract was compared with both current release environments and a fixture
built from the complete immutable migration history. Legacy compatibility-table
shells and retired-environment allowlists are outside this plan's contract; those
old retirement migrations are not marked applied. PostgreSQL's version-specific
named not-null constraints are omitted because column nullability is checked
directly. Explicit alternative fingerprints admit only reviewed historical
serving definitions that 0067 repairs. The removal-aware comparison from 0066
is retained. Baseline drift fails closed; do not regenerate fingerprints from
an unknown database merely to make a release pass.

A session advisory lock serializes runners. Transactional migration DDL and its
ledger entry commit together. An atomic PostgreSQL execution block prevents
embedded transaction control from splitting that commit. New psql meta-commands
(including external script includes) are rejected. Concurrent-index migrations record `running`
before execution. Failure records `failed`; an interrupted or failed entry blocks
later release attempts. Review the database privately, repair or roll back the
specific incomplete operation, validate its schema and identity, then explicitly
repair its ledger entry. Never blindly delete failed records or mark them applied.
Future nontransactional files must be self-contained; included mutable scripts
require a reviewed identity mechanism. Existing included maintenance SQL is
already covered by the verified historical baseline and is not replayed.

The PostgreSQL gate runs the actual release plan twice, tests simultaneous
runners and failures, checks serving invalidation and preserves saved-history
digests. Production warmup, schema validation and readiness gates remain enabled.

## Reviewed backend promotion

A successful merge and GitHub Pages deployment do not deploy Neon Functions.
For ordinary current secure-runtime changes (including read-only API additions),
use the existing reviewed `.github/secure-auth-release-request.json` request,
not a new dispatcher or an unguarded Functions upload. Inspect the current
request and actual deployed controls before editing; preserve the approved
`google_play` mode, dormant sponsorship controls, provider configuration,
reminder/results approvals and release boundary. The request reason describes
the authorized change; do not use it to authorize an unrelated feature.

Submit the minimal request as a reviewed PR, pass all required and applicable
checks, and squash-merge the verified head. The main-only
`release secure account auth` workflow (`.github/workflows/secure-auth-release.yml`)
runs in its existing protected environment. It verifies and applies the
reviewed schema, deploys and tests development first, then promotes that tested
revision to production, updates the fixed gateway and runs live smoke,
retained timing and results/scheduler checks. Preserve all gates and inspect
the exact release run through its final step. A deployment step passing before
a later gate fails is not complete production acceptance. Diagnose the actual
failure without bypassing gates or replaying unrelated rollout requests.
Use other specialized release workflows only for their documented scope;
the historical generic model-rollout deploy operation is not a substitute for
the current secure runtime's provider and gateway controls.

For the December 1 Daily homepage change, [#1922](https://github.com/killjoy00/mtg-ev-analyzer/pull/1922)
merged as `b5b5b98`; the separate [#1928](https://github.com/killjoy00/mtg-ev-analyzer/pull/1928)
request merged as `cac3758`, retained Google Play checkout mode, and
[release 46678429811](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46678429811)
passed every release stage including the production timing check. Website
[Pages deployment](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46670590286)
and [public verification](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46671829578)
are separate evidence. No new migration, set activation, store distribution or
sponsorship activation was requested by the homepage change.

## Sponsorship release and emergency stop

The initial management-only installation was authorized separately from public
activation. See the [acceptance record](SPONSORSHIP-DEVELOPMENT-ACCEPTANCE.md#verified-deployment-record).
Migration `0088_sponsorship_campaigns.sql` is additive and immutable. Do not
reapply or renumber it or remove its ledger entry, tables, reservation constraints,
serialization trigger or reporting indexes during a delivery rollback.

| Control | Dormant release configuration |
| --- | --- |
| Draft API `PACK1_SPONSORSHIP_ADMIN_ENABLED` | `1`: management available, still requires Owner authorization |
| Draft API `PACK1_SPONSORSHIP_DELIVERY_ENABLED` | `0`: public issuance and event recording off |
| Web `sponsorship-config.js` | Client readiness is independent of delivery |
| Native `productionSponsorshipsReviewed` | Client readiness is independent of delivery. Screenshot fixtures remain off |

The guarded secure-auth workflow reads the persistent reviewed mode in
`.github/sponsorship-delivery.json`. The default is `{"mode":"off"}`.
The mode is independent of unrelated release requests, and a mode change
triggers the existing protected release. The ordinary mode is **off**;
management is still available and every server issuance/event write is blocked.
**Web first.** After owner authorization, publish approved artwork and verify the
web release. Use a reviewed change to that same JSON file with exactly
`mode` set to `web-only`, `owner_approval` and `web_release`. Supply non-sensitive
evidence references only. No public mobile release is required for this mode.
The protected deployment allows only gateway-verified web requests to receive
creative and record campaign events. Native clients and unknown sources remain off.
[Bluesky and YouTube sponsorship](FEATURED-PICK-MORNINGS.md#gated-presenting-partner-social-delivery) uses its own approval and active booking.
Changing the web or app mode does not start or stop social credits. Confirm the exact mode on quick health.
The reviewed iOS status check and manual release accept both `off` and
`web-only`. Keep any approved web campaign running. Initial App Review submission
still requires `off`. Release requires the approved build and unchanged storefronts.
Releasing the app leaves mobile sponsorships disabled. After both updated apps
are publicly available, use the existing booking and reporting history for any
authorized expansion.

**All platforms.** A separately approved PR may switch delivery to `all-platforms`.
The live record must contain nonempty `owner_approval`, `web_release`,
`ios_release` and `android_release` evidence, and both reviewed client switches
must be true. These are recorded operator attestations, not automated proof
of store availability. The release validates them before deployment and checks
the exact requested server mode in development and production.

**Simultaneous web/iOS/Android launch:** after the applicable privacy, store
and device checks, prepare and publish the reviewed web client
(`sponsorship-config.js`, `enabled:true`) and approved native builds
(`productionSponsorshipsReviewed = true` in `mobile/src/config.ts`) while
the server mode remains off. Preview/development builds may explicitly opt in
against isolated fixtures with the existing Expo flag; screenshot fixtures
stay disabled. Verify the actual public versions and record their identifiers.
Then, only with explicit owner authorization, merge the mode-change PR with
the all-platforms activation evidence and execute the protected release.
Do not assume that a source switch or successful build means a public store
version is available. In this mode the same campaign runs across all three platforms and
older native installations without the reviewed capability cannot show sponsors.
Do not manually override flags, bypass environment approval or treat another
billing or gateway release as sponsorship authorization.

Verify the reviewed revision, ledger/schema, Owner authorization and flags
through protected release tests. The empty-inventory check is specific to
initial installation; never delete legitimate records to satisfy it.
The quick health route `https://api.packone.pro/draft/health?quick=1`
reports `sponsorship_admin_enabled`, `sponsorship_delivery_enabled` and `sponsorship_delivery_mode`.
With delivery off (including staged client-ready builds), `GET /draft/v1/sponsorships?surface=home` must return
`{"enabled":false,"creatives":{}}` without a player lookup or event write.
The management route must require authentication and Owner authorization.
Verify published assets and use isolated fixtures for signed-in mutations;
do not create production test bookings.

**Before public activation:** confirm separate commercial authorization,
rights/creative, privacy/consent, store disclosures and accessibility acceptance.
Physical-device QA is optional under the [mobile release runbook](mobile-release-runbook.md). Prepare and authorize an emergency-off path
consistent with the protected release mechanism; test it in isolation.
The browser fixture exercises client expiry and fresh navigation after a
simulated stop. The real PostgreSQL fixture verifies that disabling the
server gate blocks new issuance and event writes against a scheduled
campaign, and separately verifies a campaign pause. These checks require no
shared staging site or production campaign. The mode parser and smoke expectations are exercised in isolated unit tests;
verify the protected off-mode deployment and the rehearsed control before public delivery.

**Emergency stop after a future activation:** immediately pause all affected
campaigns in Owner Admin to stop new issuance and writes without waiting for a
release. For a social stop, also disable the separate social setting and verify any repository override. Already published posts are unaffected. Then merge the reviewed mode change back to `{"mode":"off"}` and
run the protected release to disable the global server gate across all platforms. Verify disabled issuance/event responses and no new sponsorship
event recording. Already issued creative expires within five minutes or at
campaign end, whichever is sooner. Restore client flags to off through
supported release paths. Keep campaign history, migration ledger, and
existing affiliate/AdMob consent, ad-free membership, auth, deletion and
reporting safeguards. Record only sanitized evidence in public records;
escalate to the Owner if the approved control is unavailable instead of
bypassing safeguards.

## Private request diagnostics

The gateway generates a random trace, overwrites caller-supplied traces and sends
it to NetworkQuota and the backend. Records contain allowlisted route/reason codes,
bounded timings and failure flags. They contain no IP, quota key, credentials,
raw account/session identifiers or response bodies. Anonymous object tags use a
domain-separated daily HMAC; they do not change the quota object's identity.

Use the existing private Workers observability destination, with no public tail
consumer. Join quota records by trace and provider Durable Object metadata.
Provider object analytics supply object location; `ingress_colo` describes ingress
only. The gateway's residual quota time includes transport, queueing and output
gate acknowledgement, so it cannot alone identify network latency. Handler
transaction/get/put/alarm timings and concurrency distinguish other stages.
Start records can survive a reset that prevents a completion record.

Quota timing version 2 explicitly awaits `storage.sync()` after the transaction.
The `quota_commit_wait` record precedes this wait; `quota_handler` reports its
`durability_ms`, `durability_confirmed` and last `phase`. Buffered `put()` or
transaction completion alone does not establish durable acknowledgement. Normal
output gates remain enabled, and this wait adds no database reads or writes.
Worker clocks advance only across I/O, so a zero timing is not proof of zero work.
The storage API documents the distinction between buffered writes and
[durable acknowledgement](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#sync).

Cleanup alarms also use timing version 2. Join `quota_alarm_start`,
`quota_alarm_commit_wait` and `quota_alarm` using the provider's object and
invocation metadata. Their fixed `action` is `clear` or `rearm`; their phase,
durability confirmation and bounded runtime retry metadata distinguish cleanup
work from durable acknowledgement. Logging success waits for `storage.sync()`;
logging failures cannot change cleanup or the runtime's retry behavior. The
alarm's `request_concurrency` snapshots active request handlers at entry; a
request's `cleanup_inflight` marks an alarm still executing when it entered.
These are local overlap indicators, not provider queue-depth measurements. The
cleanup delay, active-window protection, deletion operation and output gates
remain unchanged. A missing completion is not proof that cleanup did not run.

Request records also classify the quota state observed by existing reads as
`current`, `legacy`, `empty` or `unread`. This adds no reads or writes and exposes
no bucket values. `empty` does not distinguish a new object from a previously
cleared object by itself. Cleanup followed by a slow first write is a hypothesis
to investigate, not proof that cleanup caused a provider allocation delay.

Provider exceptions are reduced to fixed classifications, including SQLite
allocation failure, storage reset, provider internal error and transport reset.
The classification does not grant retry permission. Runtime termination can
prevent catch/finally from running; correlate the start or commit-wait record
with private provider exception records using the invocation ID in metadata.

Upstream response diagnostics retain only a validated `cf-ray` reference and a
boolean indicating that the backend echoed this request's random trace. The
reference and acknowledgement header are removed from public gateway responses.
The fields reset for each upstream attempt, including a proven-missing-session
refresh followed by its one permitted creation attempt. A missing acknowledgement
does not prove the backend never ran: an older deployment, thrown error or lost
response can also omit it. Preserve intentional allowlisted backend reason codes
and extract only allowlisted Postgres codes from the HTTP database adapter.
None of these fields establishes the cause of an older uncorrelated 520, and
response bodies are never used as diagnostic evidence.

For traced session creation and run starts, backend database records distinguish
waiting for HTTP response headers from waiting for the response body and decoding.
They wrap each attempt inside the existing rollback-only retry policy. They do
not issue extra queries, change timeouts or authorize retries. Request-local
context keeps concurrent traces separate. Only the first 12 database attempts
per request emit start/headers/completion detail; the backend completion record
reports total attempts, completed attempts, omitted detail and aggregate timings.
Aggregate durations sum attempts; parallel waits can overlap and are not CPU time
or a measure of compute charges.
Untraced requests, other route families and work after route completion emit no
database detail. A completed attempt can have failed; neither this counter nor a
missing response proves whether a mutation committed. Logs never contain SQL,
parameters, connection strings, rows, raw error text or request identifiers other
than the gateway's random correlation trace.
The HTTP database adapter also keeps provider response text out of exception
messages. Its SQLSTATE and constraint metadata remain readable by retry and
conflict handlers, but are not enumerable in ordinary exception logs.
A small allowlist preserves fixed SQL guard reasons and the existing reminder
domain codes. Dynamic dates, set identifiers, SQL details and unrecognized
provider messages are excluded.

Automatic platform tracing needs a separate privacy review before activation.
Its documented fetch and handler attributes include full URLs and paths. Query
string redaction alone does not remove identifiers embedded in a path. Keep
allowlisted application diagnostics when platform metadata cannot meet these
privacy constraints; do not enable raw request tracing as a debugging shortcut.

The local runtime check uses the repository's pinned deployment-tool installation:
`node tests/network-quota-runtime-smoke.mjs /absolute/path/to/pinned-tools`.
It runs SQLite Durable Objects in local workerd with disposable fixture state,
checking acknowledgement, restart persistence and legacy quota denial. It makes
no provider calls or production mutations.

The shared five-second quota deadline, denial handling and fresh-stub retry rules
remain enforced. Timeout, abort and overload never trigger a retry. A retryable
stub failure may conservatively overcount a committed debit. Backend session
creation is never retried after an ambiguous response. Backend reason headers
remain internal to the gateway; only allowlisted codes enter diagnostics.

Summaries for public monitoring remain sanitized. This instrumentation does not
change the monitoring watermark, alert thresholds or scheduled triggers.

## Compute history

`scripts/neon-compute-history.mjs` is a read-only collector for the v2 project and
branch consumption-history endpoints with `metrics=compute_unit_seconds`. Run
only in trusted infrastructure with the existing approved `NEON_API_KEY` and an
absolute private output path outside public artifacts:

```sh
node scripts/neon-compute-history.mjs FROM_UTC TO_UTC daily /private/history.json /private/ownership.json
```

Output is created exclusively with mode 0600; stdout contains no usage details.
The reviewed `private compute history` workflow runs only from main in the
existing protected environment, on manual dispatch or a merged request change.
It uses the existing approved `NEON_API_KEY` and a separate
`CLOUDFLARE_PRIVATE_REPORT_TOKEN` through `scripts/private-compute-report.mjs`
to write into the private operations bucket. It verifies that r2.dev access is
disabled and no custom domains exist, rechecks before the write, then verifies
the saved bytes by SHA-256 readback. There is no public artifact or usage output,
and no new schedule. Each run/attempt has its own object. Credentials are never
copied into reports. A missing capability or validation failure remains explicit;
raw usage pages needed to diagnose schema/coverage failures stay private.

The separate storage credential must be installed as a secret in the existing
`pack-one-mobile-release` GitHub environment by an authorized secret administrator.
It needs Cloudflare REST access to read the configured bucket's managed/custom
public-domain settings and read/write its report objects. An S3 access key alone
does not provide the privacy-configuration verification this collector requires.
Use the narrowest provider-supported scope for that bucket. Do not expand,
replace or reuse production gateway, audit, replay-storage or deployment
credentials. The workflow has no fallback to those credentials. If dedicated
access is missing or rejected, collection fails closed without publishing data.
After provisioning, manually dispatch `private compute history` and
`Egress recovery evidence` from reviewed main. Both must complete with verified
private readback before reporting collection as enabled. The storage capability
probe publishes only an allowlisted status; it never enumerates account tokens.

Default collection covers completed UTC days this month and the latest 167
complete UTC hours, leaving room inside the hourly retention boundary. Live and
recoverable deleted branch metadata are retained privately as inventory evidence;
names alone do not establish CI ownership. Exact reviewed ownership receipts may
be supplied through the private `compute-history/ownership.json` object. No
project-minus-branch difference is assigned to CI. A successful collection and
readback do not prove complete attribution or settled billing.

The existing egress-evidence schedule also writes privately through
`scripts/private-egress-report.mjs`. A verified immutable run copy precedes the
private latest-observation pointer used for counter comparisons. The first
private observation starts a new comparison baseline; missing history is never
zero usage. Its schedule and alert routing are unchanged, and PRs run only the
offline regressions without live credentials. Detailed reports are no longer
printed or uploaded as public workflow artifacts. This does not erase older
published evidence or move the launch-monitoring coverage watermark.
Hourly windows must fit the provider's 168-hour retention; daily windows fit
60 days. Windows are UTC-aligned and never silently shortened. Pagination loops,
conflicting frames, overlaps and invalid metrics fail. Missing metrics are not
zero. Reconciliation requires matching billing identities, plans and windows;
unmatched data and impossible negative differences remain unreconciled.

Ownership input is an array of exact `project_id`, `branch_id`, `owner`,
`evidence_type` and private `evidence_ref` records. Supported evidence types are
`creation_receipt`, `deletion_receipt` and `workflow_receipt`; owners are `CI`,
`investigation` and `other`. Retained evidence must actually establish ownership.
Conflicting ownership stays unattributed. Project-minus-returned-branch usage is
always unattributed. All observations remain provisional until independently
reconciled with settled billing. Functions capacity-hours and invocation costs
are excluded and must be reported separately.

## Health work

Quick health remains a liveness check. Ordinary full-health calls may reuse a
process-local aggregate for up to one minute only after reading the current
serving revision. Concurrent scans are coalesced per process. A revision change
during calculation prevents caching or returning that calculation. No puzzle,
eligibility decision, saved run or Daily is served from this aggregate cache.
Release validation explicitly uses `deep=1`, which always performs the full scan.
Process-local reuse does not establish a reduction in billed compute; measure
actual scan frequency and provider consumption separately.
