# Website operations: publishing, verification, monitoring and recovery

packone.pro is a static site served by GitHub Pages. The backend, database
and mobile apps are separate: no website incident needs a backend deploy, a
database change or an app release to recover.

## Why this exists (December 13, 2026)

A GitHub Pages deployment reported success while production served website
files whose contents did not match the deployed site. The homepage could not
start for many visitors for about three hours. Sanitized findings:

- The deployed files were byte-identical to the previous healthy release and
  to the recovery release. Source, Jekyll and artifact generation were not
  the cause. The fault was in how GitHub Pages published or served that one
  deployment; GitHub's internal cause is not known.
- The publication was started by an unrelated store-artwork merge, because
  branch publishing republished the whole site on every push to `main`.
- Nothing detected it: the deploy step does not check content, the
  post-deploy check only ran for some changes, the smoke test raced the
  deploy, and production monitoring only watched the API.
- Re-running the deploy failed on duplicate artifact names, and the website
  fix was held up by a pull request check that compared against the broken
  production site.
- Publishing the same content again fixed it.

## How publishing works

Workflow: **Pages deploy** (`.github/workflows/pages-deploy.yml`).

1. Every push to `main` builds the site with the same Jekyll action GitHub's
   branch publisher used, checks the output against the public-file allowlist
   (`scripts/check-pages-jekyll-parity.mjs`) and writes `site-manifest.json`:
   the size and SHA-256 of every published file.
2. It publishes only if the built content differs from what production
   serves (comparing content hashes, not changed paths). Store artwork,
   mobile, backend, docs and workflow-only changes produce identical content
   and do not publish. Renames, deletions and large or mixed commits are
   handled because the decision uses the real build output.
3. Before publishing, the new site is served locally and browser-checked in
   isolation. Production is never consulted to approve a release.
4. Publications are serialized (`pages-production` concurrency group). A run
   whose commit is no longer `main`'s head does not publish; the newer run does.
5. The **verify** job then proves production: every file byte for byte
   (`scripts/verify-pages-deployment.mjs`, retried for up to 10 minutes while
   Pages propagates), public routes and private-source exclusions
   (`scripts/verify-pages-production.mjs --enforce`), and a real browser
   (`scripts/site-browser-check.mjs`). A deploy is only successful when
   verify passes.

Artifact names include the run ID and attempt, so re-running a run can never
fail on duplicate artifacts.

## Manual runs (incident recovery)

Actions → **Pages deploy** → Run workflow, branch `main`. A reason is
required and shown in the run summary. Only people with write access can
run it.

| Situation | Mode | Notes |
|---|---|---|
| Production is corrupt or partly served (verify or monitor reports `static_resource`) | `republish` | Rebuilds current `main` and publishes even though nothing changed. This is what fixed December 13. |
| A website release is defective | `rollback` with the last good commit | Use the commit of the last run whose verify passed. Builds are deterministic, so the same commit produces the same files. |
| Normal publish that was skipped or needs retrying | `publish-if-changed` | Same as a push. |

To find the last verified release: the most recent Pages deploy run with a
green verify job; its summary lists the commit and content hash.

### Recovery checklist

1. Confirm it is a website incident: the monitor email says whether the API
   is healthy. If only the website fails, do not touch the backend.
2. Run **Pages deploy** with `republish` (or `rollback`).
3. Wait for its verify job. Recovery is confirmed only when all three verify
   steps pass. The monitor sends a recovery email after two clean checks.
4. If republishing twice does not fix it, treat it as a GitHub Pages
   problem: check githubstatus.com, then open a GitHub Support ticket
   (Pages) with the failing run URLs, the verify report artifact (it lists
   each failing path and reason) and the times. Keep player data out of it.

### Independent verification by hand

    node scripts/pages-site-manifest.mjs write <dir-with-the-built-site>
    node scripts/verify-pages-deployment.mjs --site <dir> --deadline-seconds 0
    node scripts/site-browser-check.mjs --out artifacts/manual-check

## Monitoring

| Layer | What | Cadence | Where it runs |
|---|---|---|---|
| Website monitor | DNS, TLS, connection, hosting, every homepage-critical file byte for byte against the live manifest, today's three Dailies, public API health | every 15 minutes | Neon schedule `pack1-site-monitor` → `pack1growth` `/internal/site-monitor` (AWS us-east-2, independent of GitHub) |
| Browser check | Homepage starts, three Dailies, Practice, leaderboard, account entry points, no empty or mistyped scripts | every 15 minutes, started by the website monitor (its own 10-minute GitHub schedule rarely runs) | `Website browser check` workflow (GitHub-hosted runners, Azure regions) |
| Deploy verification | Every file, routes, browser | each publication | `Pages deploy` verify job |

The website monitor owns alerting. It reads the browser check's latest
result, retries a failed check once, alerts only after two consecutive
failed checks (about 30 minutes after an outage starts), sends one email per incident to the operator address used by
the launch watcher (`worker/launch-watcher-alert.mjs`), reminds every three
hours or when the category changes, and sends one recovery email after two
consecutive clean checks. State is kept in the `settings` table under
`site_monitor_state_v1`. Nothing is written to the public repository.

GitHub ran none of the browser check's scheduled runs in its first hour
(December 14, 2026), and this repository has measured the launch watcher's
five-minute schedule running only every two to eight hours. So the website
monitor starts the browser check itself, through the workflow's
`workflow_dispatch` and the launch watcher's existing GitHub token, whenever
the newest result is more than 12 minutes old and no run is queued or
running. A claim in `settings` (`site_monitor_browser_dispatch_v1`) limits
this to one run per 10 minutes however many monitor calls overlap. Starting
the check is best effort: a refused or failed start is logged as
`browser_dispatch` in the `site_monitor` event and never fails the monitor or
sends an alert. A browser result older than 45 minutes is ignored rather than
treated as a failure, and the byte-for-byte, Daily and API checks do not
depend on it.

Categories: `dns`, `tls`, `connection`, `hosting`, `static_resource`,
`js_init`, `daily_content` (after 01:00 Pacific), `backend_api`.

All checks are read-only. The browser check aborts every non-GET request and
every third-party request, so it creates no players, runs, picks, analytics
events or ad impressions. File checks use a per-check query string so they
reach GitHub Pages rather than a cached CDN copy.

Once production has served a manifest, the monitor requires it; its absence
then counts as a `static_resource` failure.

The homepage also stops showing "Loading Pack One…" indefinitely: if the
app has not started after 25 seconds, it shows the existing "couldn’t load"
message and reports a `client_error` event (kind `startup_timeout`) when the
event pipeline still works.

## Cost and maintenance

- GitHub Actions minutes: free for this public repository (GitHub billing
  docs). The browser check runs about 96 times a day, plus any scheduled runs GitHub starts.
- GitHub Pages bandwidth: the website monitor reads about 0.5 MB per check
  (about 1.5 GB a month before compression); GitHub documents a soft limit of
  100 GB a month. Custom Actions publishing is exempt from the 10 builds per
  hour soft limit.
- Neon: one additional fifteen-minute schedule on the existing `pack1growth`
  function, about 2,880 invocations a month. At the Launch plan's published
  Functions rates ($0.10 active and $0.025 waiting per Capacity-Hour, $0.60
  per million invocations) and a measured 0.3 to 2 seconds per check, this is
  an estimated $0.08 to $0.25 a month. The check adds no database compute
  because the production compute already runs continuously. The cadence was
  chosen by the owner on December 14, 2026; every 5 minutes would alert in
  about 10 minutes instead of 30. Resend: a few emails per incident, on the existing key.
- Maintenance: the browser check depends on homepage selectors
  (`.daily-home-game[data-environment]`, `#startup-status`,
  `#practice-nav`, `#account-nav`, `#leaderboard-nav`,
  `[data-practice-hub]`). Changing those requires updating
  `scripts/site-browser-check.mjs`; the Pages release parity check runs it
  against every relevant pull request's own build, so a mismatch fails there
  first.

## Regression tests

- `tests/pages-deployment-verify.test.mjs`: manifest determinism, change
  detection (edits, renames, deletions), tamper rejection, empty or wrong
  bodies, propagation retries, stale releases, browser request guard.
- `tests/site-monitor.test.mjs`: every category, retry, two-check
  confirmation, deduplication, recovery confirmation, email retry, read-only
  traffic, Daily generation window, manifest arming.
- Pages release parity (pull requests): the browser check and byte verifier
  must pass on the change's own build and must detect a copy with empty
  `bootstrap.mjs` and `patreon-policy.mjs`.
