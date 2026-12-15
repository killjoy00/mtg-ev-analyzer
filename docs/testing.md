# Testing Pack One

Run `npm run test:fast` for everyday changes. It runs syntax checks, ESLint, the full
non-replay JavaScript suite, and Python tests without downloading replay shards
or contacting services. The JavaScript runner blocks remote network access.
Corpus behavior uses a checked-in sample of real decisions, not generated packs.

Use Node 24 and Python 3.12 as in CI. Install root tooling with
`npm ci --ignore-scripts --no-audit --no-fund`. Repeat after lockfile changes.
Run `npm run lint` offline for the tracked root JavaScript inventory. Stage new
files before running it. The app under `mobile/` has its own lint gate.
The unused-binding baseline lists legacy names by file. Remove names as
you clean them up. New bindings and all other rule violations fail validation.

Install the pinned Python test tools once with `python -m pip install -r requirements-test.txt`.
The fast suite never downloads data. The historical v5 audit recomputation runs
when the pinned Git commit is available; shallow checkouts instead verify the
checked-in blinded review fixtures and skip only that historical recomputation.
CI sets `PACK1_REQUIRE_HISTORICAL_AUDIT=1` in both the fast and research jobs:
missing historical commits are then test failures, not skips, so reducing CI
checkout depth cannot silently disable that verification.

| Command or gate | Purpose | Required inputs |
| --- | --- | --- |
| `npm run test:fast` | Offline development and fast PR feedback | Installed dependencies |
| `npm run test:data` | Exhaustive corpus, consensus, scoring and distribution audits | Complete MSH, SOS, TMT and ECL replay shards |
| `npm run test:full` | All JavaScript checks with strict replay requirements | Complete replay shards |
| `npm test` | Compatibility command; reports unavailable replay suites | Installed dependencies; replay inputs when available |
| `node scripts/run-browser-tests.mjs --full` | All browser journeys, current Daily/Practice and explicit historical versions | Local site server and pinned Playwright browsers |
| `cd mobile && npm run test:shared` | Lint, types and every discovered mobile unit file once | Mobile dependencies |
| `cd mobile && npm test` | Shared checks plus fresh build/release configuration checks | Mobile dependencies and build environment |
| `postgres-contract` | Real SQL, migrations, gateway, worker and client behavior | Disposable PostgreSQL 17.6 service |
| Provider backend and capacity gates | Neon behavior, deployment, full corpus and performance limits | Existing isolated CI resources and secrets |

The CI `test` check requires the fast gate and, when selected, the full-data
audit. Replay hydration and its credentials belong only to the data job. Data
jobs cache downloaded shards by their checked-in manifest and model inputs.
Release/corpus workflows set `REQUIRE_REPLAY_SHARDS=1`, so missing data fails
instead of reducing coverage. An unreadable diff, unknown application path or
selection-infrastructure change keeps broad coverage. Root application HTML
is application code; registered backend tests remain selectable by their own paths.

## Immutable corpus fixtures

`tests/fixtures/draft-run/catalog.json` records each sample's checksum and the
original corpus checksum, plus a frozen fingerprint of every source puzzle's
gameplay fields. The fingerprint excludes only card-level `image_url`,
`mana_cost`, `rarity`, `type_line`, and `display_faces`, so image maintenance can
change display metadata without regenerating fixtures or accepted scores.
Tests still verify the current corpus checksum against its catalog, the frozen
gameplay fingerprint, and original archive/evidence provenance. Fixtures retain difficulty coverage, source
trajectories and real reroll alternatives. The fast and exhaustive modes share
the same behavior assertions; exhaustive mode increases corpus and seed coverage.

To refresh samples after a deliberate corpus change, run
`node scripts/build-test-corpus-fixture.mjs` and review the fixture diff and
provenance. Scoring expectations do not regenerate automatically. Only use
`--refresh-golden` when intentionally reviewing a model/score change, and review
the resulting expected scores independently. CI never regenerates expectations.

## Database and browser fixtures

`scripts/prepare-test-database.mjs` only accepts a local database named
`pack1` with the dedicated `pack1_ci` role through `PACK1_TEST_DATABASE_URL`
and refuses a nonempty database. The isolated service uses the production
database name so the existing migration maintenance guard stays intact.
It applies the manifest in order, imports the sample through production import
code and requires actual serving readiness. Historical migrations need the
environments that were imported before they originally ran. Empty legacy
retirement tables and provider-owned identity tables are explicit compatibility
fixtures; they do not claim to reproduce the external identity provider.
Current application schema, SQL functions, indexes and constraints come from
the repository's migrations. No production SQL is replaced by fake query results.

Use a draft PR or a push to `ci/test-fixture-*` for local-only backend CI. Manual dispatch on reviewed main requests the full provider sweep. See [CI and merging](CI-AND-MERGING.md#backend-gate-and-neon-compute) for the weekly schedule and domain routing.

For the synthetic restore exercise, install matching local PostgreSQL tools and run `bash scripts/test-local-recovery.sh` as an unprivileged user. This checks logical backup and restore in a disposable cluster. Follow [database recovery](DATABASE-RECOVERY.md) for provider recovery and production approval.

Browser invocations preload the production API guard and use the pinned
Playwright Chromium, including scripts that previously requested host Chrome.
Current Daily fixtures supply release metadata and a fixed date. The full
inventory retains historical selection versions and includes mixed, Cube and
latest-set Dailies. Failed journeys retain a trace, screenshot and browser
events in `artifacts/browser/`; the report lists every expected and executed
invocation, including its environment.

## Shared resources and mobile work

Distributed-load source checks wait outside the preview hostname lock. Once
the child workflow acquires the lock, it rechecks the exact source revision
before provisioning. Preview cleanup verifies branch, SHA, run and attempt,
and deletes only matching DNS records. Ambiguous writes are reconciled by
reading provider state. Sanitized ownership receipts are uploaded from
`artifacts/ci-resources/`; branch expiry remains a backstop. An ownership
mismatch fails cleanup rather than removing another run's resources. Distributed
latency, correctness, telemetry, resource and cleanup budgets remain unchanged.

Distributed capacity rehearsals are opt-in. PRs run the fast regressions and
report load-sensitive scope; they do not automatically provision the rehearsal.
Manually dispatch `launch-distributed.yml` on the PR branch to requalify 25 players
on five independent egress networks, including the complete 120-second hold,
drain and recovery. Dispatch `capacity_target=50` for the optional original
25→50 ladder and 600-second hold. The separate NAT PR workflow defaults to 25
and offers the same manual `capacity_target=50` choice. Its independent cold/warm
browser check remains required. Dispatches default to 25. Every job uses the same
selected policy; its fingerprint binds fixtures and reports, and the collector still
requires all five cohorts to complete and every selected stage to pass.
The complete October 7 five-egress 25→50 run qualified its exact revision at
50, including the 600-second hold; see [the retained capacity evidence](reports/DISTRIBUTED-CAPACITY-629.md).
A later 25-only run does not requalify that newer revision at 50. A policy change
requires a fresh run; earlier failed runs remain failed.

NAT reroll acceptance allows p95 of 3 seconds and p99 of 5 seconds. The 25-player
scenario produces four rerolls, so one slow request determines its p95. All other
NAT route budgets, the independent browser gate and distributed route budgets
retain their existing limits. Correctness, request-error and cleanup checks remain
required.

The distributed runner allows one second for each address during Node's
connection-family selection. Request deadlines and measured route latency
still include connection time; no application request is retried. Browser
run-start failures record the actual status and a bounded error code, keeping
network/HTTP failures visible independently of load-stage selection.

Gateway quota checks allow one fresh-stub retry only for an explicitly retryable
provider exception, excluding overload, timeout and abort. HTTP denials are never
retried. A lost acknowledgement can conservatively debit quota twice; application
requests are not replayed by this recovery. Protected preview error diagnostics
record bounded exception flags and whether upstream was called. NAT start records
retain anonymous actor/environment context and gateway/origin phase timings,
including Daily lookup, schedule, quota, metadata and selection.

Mobile jobs can reuse a successful shared-validation receipt for identical
repository inputs and runner OS. Every job still validates its current build
and release configuration. Concurrent first runs can both miss the cache;
release/upload jobs retain fresh validation. Unit suites are discovered once
and share one React setup and compiler helper.

Distinguish the evidence layers:

- **PR validation:** the fast `mobile` workflow covers native unit/type/config
  checks; run applicable build, browser, backend and other required checks on
  the current head. Merge only with the repository's required checks passed,
  no conflicting changes and no unresolved review.
- **Opt-in native capture:** the direct `Mobile store screenshots` PR event
  deliberately reports a skipped, nonblocking check even for screen changes.
  Full capture is available through its existing manual dispatch or a reviewed
  `.github/store-screenshot-request.json` change on main. Android-only reusable
  calls can opt in; their diff classifier selects actual capture scope and fails
  closed for unknown/unreadable changes. A skipped optional screenshot job is
  neither completed visual evidence nor an independent reason to block an
  otherwise validated merge. Do not weaken a required gate or ignore a failed
  check by calling it optional.
- **Visual and physical acceptance:** inspect actual browser artifacts for
  affected web layouts (including 320, 390, 768, 1440px and both themes).
  Inspect native screenshots against the authorized store/release acceptance
  criteria. Physical-device QA is optional under the [mobile release runbook](mobile-release-runbook.md). Build success does not establish
  device rendering, accessibility, distribution or production delivery.
  Sponsorship screenshot fixtures normally keep delivery off; sponsor-state
  acceptance requires explicitly enabled isolated fixtures and the separate
  [device script](SPONSORSHIP-DEVELOPMENT-ACCEPTANCE.md#device-acceptance-script)
  before public activation. Do not enable production delivery for QA.

Record the actual revision, workflows, inspected artifacts and outstanding
evidence separately. Do not claim a simulator or physical review was performed
when it was skipped or unavailable.

Android screenshot CI prepares the SDK before app compilation. Its reviewed
`mobile/android-toolchain.json` pins match React Native's installed version
catalog. NDK downloads must match Android's published archive size and checksum,
pass ZIP integrity checks, and provide a working compiler before installation.
Verified SDK packages and unsigned Gradle dependencies/build state are cached.
Dependency setup can recover once from corrupt bytes or transient HTTP failures;
compiler errors, app builds and screenshot assertions are never blindly retried.
`artifacts/native-build/` records the toolchain phase, expected/received bytes,
dependency-resolution attempts and build logs. When a build fails before capture,
missing screenshot uploads do not add misleading secondary errors. Successful
capture still requires its expected artifacts.

A push to `ci/android-fixture-*` runs mobile validation and the complete Android
screenshot/acceptance journey, without an iOS capture or store upload. This lets
toolchain fixes be verified on a real hosted runner before restarting PR gates.

## Reading failures

`artifacts/tests/js-*.json` records selected/excluded files, case counts,
duration, revision and whether selection, execution or assertions failed.
The corresponding JUnit XML contains individual failures. Mobile unit reports
record their complete inventory. Provider HTTP retries cover transient reads;
assertion failures and ambiguous mutations are not blindly retried. Keep the
fixture, provider, dataset and performance results distinct when diagnosing a
failure: a fast green check does not replace the selected slower gates.
