# Workflow inventory and retirement

This is the December 15, 2026 source inventory at [b57226bf](https://github.com/killjoy00/mtg-ev-analyzer/tree/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows).
The 218 workflows included 70 production controls, 32 development checks, 23
scheduled workflows, 31 reusable research jobs, 45 historical controls and
17 completed one-offs. No pair was proven interchangeable. For example,
the shipped refit and split recovery paths have separate source contracts.
PR validation, daily schedules and release commands can coexist in one file.

## How to use the inventory

Names omit the .yml extension. The area describes responsibility, not an
individual assignee. Engineering maintains required checks, Platform maintains
backend deployment and monitoring, and Web maintains Pages. Gameplay & data
covers corpus, schedulers and gameplay maintenance. Identity & billing covers
provider integrations, session and account controls. Mobile releases owns
app validation and storefront controls. Publishing covers creator and social
delivery. Model research owns reproducible experiments and their artifacts.
Consult the [documentation map](README.md) for the operating runbooks.

The events, token permissions and action pins below describe the **baseline**.
Branch push identifies a branch filter without main. Message marks workflows
reading commit messages. A write flag includes job-level write grants and OIDC.
Read includes explicitly empty permissions. These flags do not measure access
via separate secrets. Pins count full SHA references among external action
steps, counting repeated uses. The inventory found 676 pinned uses out of 1,397.
Since that baseline, external Actions in active workflows and composite
actions must use full commit IDs. Resolve the release against the upstream
repository and check the commit before updating each family. Run
`node --test tests/privileged-action-pins.test.mjs` and the affected jobs.
For rollback, restore the previously verified commit ID through a reviewed
change. Keep request gates in place, inspect push paths and confirm a
workflow change alone cannot replay a provider operation.

Limit credentials to the consuming step, including recovery steps that open or
seal evidence. Run `node --test tests/workflow-credential-scope.test.mjs`
before merging. Keep third-party install steps separate. When changing
the localhost authentication workflow, the exact-revision QA opt-in is
required. Verify restoration in QA before any further action.

## Lifecycle

1. When adding a workflow, record its area, purpose, triggers, callers, side
   effects and end condition. Use the smallest token scope. Pin external
   actions at a reviewed commit after resolving and verifying the upstream
   release. Review the tag diff before updating. Keep privileged action tests.
2. Prefer an existing reviewed manual operation over a new dispatcher.
   Separate PR validation from privileged jobs. Require explicit current-main
   checks and a reviewed request for writes. Never paste trigger markers in
   a commit title or body. Changing a self-triggered workflow can run it.
3. Before retirement check literal and computed callers, scheduled and
   upstream triggers, scripts, test fixtures, release paths, OIDC identities,
   rollback instructions and execution records. Historical status alone
   conveys no authority to delete. Keep the control when evidence is missing.
4. Remove a completed wrapper in a separate review. Link the last verified
   run and immutable source. Preserve research code, inputs, approvals and
   rollback evidence. Roll back through a reviewed PR after checking trigger
   effects. Never replay an old provider request as part of restoration.

## Decisions

The three historical Traditional measurement workflows run for their research
inputs or manual dispatch. Workflow maintenance alone should not recompute
dozens of historical environments using changing external downloads. Keep
the original archive hashes and reject substituted data. The independent
Traditional release evidence gate still checks changes to its own workflow.

Rows with run links are retired. Their source links point to the immutable
pre-cleanup tree. The thirteen research wrappers only responded to changes
to themselves on specific experiment branches. Their runs succeeded, and
the research and release work is recorded in #1863, #1951 and #1963.
Their analysis scripts stay in place. In particular the single-read protocol,
refit, split refit, release and rollback controls are retained.

The October rollout verifier targeted two fixed runs and one revision. It
completed successfully at the time. Both input archives have since expired.
The original assertions remain in `scripts/independent-rollout-evidence.mjs`.
This wrapper had no dispatch, deployment, schedule or callers. Keep the
current acceptance workflows and their evidence gates separate from this
historical result.

The one-time TRK dispatch in #2069 is complete. The general filtered Practice
workflow remains. The Reality Fracture Short has a publication receipt in
#1263. Its dedicated uploader is preserved in [Git history](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/scripts/upload-rfa-youtube-short-once.mjs).
The iOS 1.4 listing and obsolete tablet cleanup ran successfully. Their
write scripts and workflows are now inert text under
[store operations](archive/store-operations/), still checked by their
historical contract tests. No active release request or artwork was changed.

This change leaves 201 executable workflows, 511 tracked files under scripts/
and 39 under .github/scripts/ before other maintenance PRs. The site browser
check needs only its script and root package manifests. The sparse checkout
was exercised against an isolated preview with the API disabled. The normal
monitor retains its usual API checks, retry, schedule, reports and alert path.

## Baseline by file

| Workflow | Classification | Area | Events | Token | Pins | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| `account-deletion-controls` | Active production | Identity & billing | manual | read | 0/2 | Keep |
| `account-deletion-maintenance` | Active production | Identity & billing | manual | write | 0/0 | Keep |
| `admin-live-acceptance` | Active development | Gameplay & data | push, manual | read | 0/2 | Keep |
| `android-closed-testing` | Active production | Mobile releases | push, manual | write | 1/3 | Keep |
| `android-edge-to-edge-acceptance` | Active development | Mobile releases | PR, manual | read | 0/0 | Keep |
| `android-exact-aab-production` | Active production | Mobile releases | push | write | 1/4 | Keep |
| `android-exact-aab-release` | Active production | Mobile releases | push | write | 1/4 | Keep |
| `android-fixture-validation` | Active development | Mobile releases | branch push | read | 0/0 | Keep |
| `android-internal-rollout` | Active production | Mobile releases | push | write | 1/3 | Keep |
| `android-internal-status` | Active production | Mobile releases | push, manual | write | 1/2 | Keep |
| `android-internal-testing` | Active production | Mobile releases | PR, manual | write | 2/11 | Keep |
| `android-play-billing-candidate` | Active development | Mobile releases | PR | read | 0/3 | Keep |
| `android-production-bundle` | Active production | Mobile releases | push, PR, manual | write | 2/16 | Keep |
| `android-tablet-store-captures` | Active development | Mobile releases | PR, manual | read | 1/15 | Keep |
| `app-store-app-availability` | Active production | Mobile releases | push | read | 0/2 | Keep |
| `app-store-creative-audit` | Active development | Mobile releases | push, manual | read | 0/3 | Keep |
| `app-store-creatives-1.4` | Historical | Mobile releases | push | read | 0/2 | Keep |
| `app-store-elite-config` | Active production | Mobile releases | push, manual | read | 0/2 | Keep |
| [`app-store-listing-1.4`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/app-store-listing-1.4.yml) | Completed one-off | Mobile releases | push, manual | read | 0/2 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/44431607048) |
| `app-store-screenshots` | Active production | Mobile releases | push, manual | read | 0/3 | Keep |
| `app-store-submission-metadata` | Active production | Mobile releases | push | read | 0/2 | Keep |
| `app-store-subscription-access-probe` | Active production | Mobile releases | push, manual | read | 0/2 | Keep |
| `app-store-trophy-creatives-1.5` | Historical | Mobile releases | PR, push | read | 0/8 | Keep |
| `app-store-version` | Active production | Mobile releases | push | read | 0/3 | Keep |
| `apple-associated-domains` | Recurring maintenance | Mobile releases | manual, schedule, PR, push | read | 3/3 | Keep |
| `apple-subscription-reconcile` | Recurring maintenance | Identity & billing | schedule, manual | read | 0/2 | Keep |
| `audit-frozen-outcomes` | Reusable research | Model research | manual | read | 0/10 | Keep |
| `audit-google-play-media` | Active development | Mobile releases | PR, push | write | 1/6 | Keep |
| `auth-email-verification-policy` | Active production | Identity & billing | push | read | 0/2 | Keep |
| `auth-localhost-hardening` | Active production | Identity & billing | push, PR, manual | read | 0/4 | Keep |
| `auth-verification-qa` | Active development | Identity & billing | push, manual | read | 0/2 | Keep |
| `auth-webhook-alert` | Recurring maintenance | Identity & billing | schedule, manual, push, PR | write | 0/2 | Keep |
| `auth-webhook-release` | Active production | Identity & billing | push | read | 0/2 | Keep |
| `backend-gate` | Recurring maintenance | Platform | manual, schedule, branch push, upstream, PR | read | 1/11 | Keep |
| `backfill-legacy-sets` | Historical | Gameplay & data | manual | write | 0/4 | Keep |
| `build-more-sets` | Active production | Gameplay & data | manual, push | write | 0/6 | Keep |
| `build-powered-cube` | Active production | Gameplay & data | manual, push | write | 0/8 | Keep |
| `build-replay-data` | Active production | Gameplay & data | manual | write | 0/4 | Keep |
| `campaign-link-publish` | Active production | Publishing | manual | write | 0/3 | Keep |
| `capacity-dispatch-once` | Historical | Platform | push | write | 0/1 | Keep |
| `card-image-release` | Active production | Gameplay & data | manual | write | 0/2 | Keep |
| `card-strength-benchmark` | Reusable research | Model research | PR, manual | read | 0/2 | Keep |
| `cloudflare-audit` | Active development | Web | manual, push | read | 0/3 | Keep |
| `contextual-value-v1-development` | Reusable research | Model research | manual | read | 0/3 | Keep |
| `contextual-value-v1-pooled-development` | Reusable research | Model research | push, manual | read | 0/17 | Keep |
| `corpus-activation-smoke` | Recurring maintenance | Gameplay & data | schedule, manual | read | 0/2 | Keep |
| `corpus-health-refresh` | Active production | Gameplay & data | manual | read | 0/3 | Keep |
| `corpus-health-report` | Recurring maintenance | Gameplay & data | schedule, manual | read | 0/2 | Keep |
| `corpus-health` | Active production | Gameplay & data | manual | read | 0/3 | Keep |
| `corpus-operations` | Recurring maintenance | Gameplay & data | schedule, manual | read | 0/9 | Keep |
| `creator-production-canary` | Active production | Publishing | push | read | 0/3 | Keep |
| `csp-report-only-preview` | Active development | Web | manual, PR | read | 3/3 | Keep |
| `daily-calendar-migration` | Historical | Gameplay & data | manual | read | 0/2 | Keep |
| `daily-generation` | Active production | Gameplay & data | manual | write | 0/0 | Keep |
| `daily-reminder-contracts` | Active development | Gameplay & data | PR | read | 0/2 | Keep |
| `daily-reveal-contract` | Active development | Gameplay & data | PR, manual | read | 0/4 | Keep |
| `daily-social-post` | Recurring maintenance | Publishing | push, schedule, PR, manual | write | 0/26 | Keep |
| `decision-context` | Reusable research | Model research | PR, manual | read | 0/2 | Keep |
| `deploy-functions` | Active production | Platform | manual | read | 0/2 | Keep |
| `e2e` | Recurring maintenance | Web | manual, schedule, PR, push | read | 0/4 | Keep |
| `easy-forward-check` | Recurring maintenance | Model research | schedule, manual | read | 0/2 | Keep |
| `edge-preview` | Active development | Platform | manual, push | read | 1/3 | Keep |
| `edge-tests` | Active development | Platform | PR, push | read | 0/2 | Keep |
| `egress-recovery` | Recurring maintenance | Platform | schedule, manual, PR, push | read | 0/4 | Keep |
| `filtered-practice-maintenance` | Active production | Gameplay & data | upstream, manual | read | 0/2 | Keep |
| `format-research` | Reusable research | Model research | manual | read | 0/7 | Keep |
| `frozen-scoring` | Reusable research | Model research | manual | read | 0/8 | Keep |
| `google-play-access` | Active production | Mobile releases | push, manual | write | 1/2 | Keep |
| `google-play-billing-setup` | Active production | Identity & billing | push | write | 1/3 | Keep |
| `google-play-data-safety` | Active production | Mobile releases | push | write | 1/4 | Keep |
| `google-play-feature-graphic` | Active production | Mobile releases | push | write | 1/2 | Keep |
| `google-play-listing-assets` | Active production | Mobile releases | push | write | 1/2 | Keep |
| `google-play-scheduler-release` | Active production | Identity & billing | push, manual | read | 0/1 | Keep |
| `holdout-isolation-validation` | Reusable research | Model research | branch push, manual | read | 0/4 | Keep |
| `import-all-trophies` | Active production | Gameplay & data | manual | read | 0/6 | Keep |
| [`independent-rollout-evidence`](https://github.com/killjoy00/mtg-ev-analyzer/blob/f3fe26e35f2ca812eb87a4c7d868361568b872cf/.github/workflows/independent-rollout-evidence.yml) | Completed one-off | Model research | PR | read | 0/3 | [Verified run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/37180907946) |
| `ios-testflight-status` | Active production | Mobile releases | push, manual | read | 0/3 | Keep |
| `ios-testflight` | Active production | Mobile releases | PR, push, manual | read | 0/8 | Keep |
| `lab-copy-outcomes-backfill` | Historical | Publishing | manual, PR | read | 0/3 | Keep |
| `lab-outcome-contracts` | Active development | Publishing | PR, manual | read | 0/3 | Keep |
| `launch-alert` | Recurring maintenance | Platform | schedule, manual, push, PR | write | 0/5 | Keep |
| `launch-distributed-preview` | Active development | Platform | workflow_call | read | 1/13 | Keep |
| `launch-distributed` | Active development | Platform | PR, manual | read | 0/6 | Keep |
| `launch-load` | Active development | Platform | PR, manual | read | 1/4 | Keep |
| `leaderboard-live-readback` | Active development | Gameplay & data | push, upstream, manual | read | 0/2 | Keep |
| `mobile-exact-main-rc` | Active production | Mobile releases | push, manual | read | 0/15 | Keep |
| `mobile-native-baseline` | Active development | Mobile releases | manual | read | 1/6 | Keep |
| `mobile-store-screenshots` | Active production | Mobile releases | push, manual, workflow_call, PR | read | 1/18 | Keep |
| `mobile` | Active development | Gameplay & data | PR, push | read | 0/2 | Keep |
| `model-rollout-request` | Active production | Gameplay & data | push | write | 0/2 | Keep |
| `neon-inventory-audit` | Recurring maintenance | Platform | schedule, manual | read | 0/2 | Keep |
| `neon-scheduler-release` | Active production | Platform | manual | read | 0/1 | Keep |
| `pack-one-lab-digest` | Active production | Publishing | PR | read | 0/2 | Keep |
| `pack-one-lab-review` | Active production | Publishing | PR | read | 0/2 | Keep |
| `pack-one-season-hardening-migration` | Historical | Gameplay & data | manual | read | 0/2 | Keep |
| `pack-one-season-migration` | Historical | Gameplay & data | manual | read | 0/2 | Keep |
| `pages-deploy` | Active production | Web | push, manual | write | 3/12 | Keep |
| `pages-post-deploy-verify` | Active production | Web | push, upstream, manual | read | 0/2 | Keep |
| `pages-release-gate` | Active development | Web | PR, push, manual | read | 0/4 | Keep |
| `patreon-desktop-feed` | Recurring maintenance | Publishing | schedule, manual, PR | write | 0/4 | Keep |
| `patreon-desktop` | Active production | Publishing | push, PR, manual | read | 0/2 | Keep |
| `patreon-mobile-codespace-smoke` | Active development | Mobile releases | PR, manual | read | 1/2 | Keep |
| `patreon-publishing` | Active production | Publishing | push, PR, manual | write | 0/8 | Keep |
| `patreon-reconcile` | Recurring maintenance | Publishing | schedule, manual | read | 0/2 | Keep |
| `platform-attribution-performance` | Reusable research | Engineering | PR | read | 1/6 | Keep |
| `player-daily-content-development` | Active development | Gameplay & data | PR, manual | read | 0/2 | Keep |
| `player-daily-precompute` | Recurring maintenance | Platform | schedule, upstream, manual | read | 0/4 | Keep |
| `player-practice-precompute` | Recurring maintenance | Platform | schedule, upstream, manual | read | 0/4 | Keep |
| `pool-aware-ai-review-reference` | Reusable research | Model research | branch push, manual | read | 5/5 | Keep |
| `pool-aware-assessment-preparation` | Reusable research | Model research | branch push, manual | read | 3/3 | Keep |
| `pool-aware-refit-fixing` | Reusable research | Model research | branch push, manual | read | 6/6 | Keep |
| `pool-aware-refit-formats` | Reusable research | Model research | branch push, manual | read | 4/4 | Keep |
| `pool-aware-refit-pilot` | Reusable research | Model research | branch push, manual | read | 3/3 | Keep |
| `pool-aware-refit-synergy` | Reusable research | Model research | branch push, manual | read | 4/4 | Keep |
| `pool-aware-skill-context-validation` | Reusable research | Model research | branch push, manual | read | 13/13 | Keep |
| `pool-aware-skill-contrast` | Reusable research | Model research | branch push, manual | read | 14/14 | Keep |
| `pool-aware-skill-expansion` | Reusable research | Model research | branch push, manual | read | 13/13 | Keep |
| `pool-aware-skill-recovery` | Reusable research | Model research | branch push, manual | read | 16/16 | Keep |
| `pool-aware-statistical-combine` | Reusable research | Model research | branch push, manual | read | 5/5 | Keep |
| `pool-aware-statistical-coverage-recovery` | Reusable research | Model research | branch push, manual | read | 11/11 | Keep |
| `pool-aware-statistical-validation` | Reusable research | Model research | branch push, manual | read | 10/10 | Keep |
| `pool-aware-v7-alsa-selected-redundancy` | Historical | Model research | branch push | read | 15/15 | Keep |
| [`pool-aware-v7-calibration-layer`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/pool-aware-v7-calibration-layer.yml) | Completed one-off | Model research | branch push | read | 12/12 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46218343204) |
| `pool-aware-v7-calibration-training-discovery` | Historical | Model research | branch push | read | 15/15 | Keep |
| `pool-aware-v7-context-stage` | Historical | Model research | branch push | read | 11/11 | Keep |
| `pool-aware-v7-difficulty-backtest-baseline` | Historical | Model research | branch push, message | read | 3/3 | Keep |
| [`pool-aware-v7-difficulty-bands`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/pool-aware-v7-difficulty-bands.yml) | Completed one-off | Model research | branch push, message | read | 4/4 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47272267156) |
| [`pool-aware-v7-difficulty-random-mix`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/pool-aware-v7-difficulty-random-mix.yml) | Completed one-off | Model research | branch push, message | read | 4/4 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47260443481) |
| `pool-aware-v7-difficulty-release` | Historical | Model research | branch push, message | read | 4/4 | Keep |
| [`pool-aware-v7-difficulty-risk-fit`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/pool-aware-v7-difficulty-risk-fit.yml) | Completed one-off | Model research | branch push, message | read | 4/4 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47276252724) |
| [`pool-aware-v7-difficulty-score-risk`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/pool-aware-v7-difficulty-score-risk.yml) | Completed one-off | Model research | branch push, message | read | 4/4 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/47266563973) |
| `pool-aware-v7-final-release-check` | Historical | Model research | branch push, manual | read | 22/22 | Keep |
| [`pool-aware-v7-joint-acceptance-dry-run`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/pool-aware-v7-joint-acceptance-dry-run.yml) | Completed one-off | Model research | branch push | read | 11/11 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46351460758) |
| `pool-aware-v7-joint-combined-round` | Historical | Model research | branch push, message | read | 10/10 | Keep |
| [`pool-aware-v7-joint-develop`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/pool-aware-v7-joint-develop.yml) | Completed one-off | Model research | branch push, message | read | 16/16 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46538870409) |
| [`pool-aware-v7-joint-embedding-parity`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/pool-aware-v7-joint-embedding-parity.yml) | Completed one-off | Model research | branch push, message | read | 5/5 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46444971185) |
| `pool-aware-v7-joint-final-finish` | Historical | Model research | branch push, message | read | 26/26 | Keep |
| `pool-aware-v7-joint-final-rerun` | Historical | Model research | branch push, message | read | 19/19 | Keep |
| `pool-aware-v7-joint-final` | Historical | Model research | branch push, message | read | 53/53 | Keep |
| `pool-aware-v7-joint-isolated-shadow` | Historical | Model research | branch push, message | read | 11/11 | Keep |
| [`pool-aware-v7-joint-metrics-certify`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/pool-aware-v7-joint-metrics-certify.yml) | Completed one-off | Model research | branch push | write | 5/5 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46341284510) |
| `pool-aware-v7-joint-metrics-contract` | Historical | Model research | branch push | read | 2/2 | Keep |
| [`pool-aware-v7-joint-metrics`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/pool-aware-v7-joint-metrics.yml) | Completed one-off | Model research | branch push | read | 25/25 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46332423142) |
| [`pool-aware-v7-joint-recipe-exports`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/pool-aware-v7-joint-recipe-exports.yml) | Completed one-off | Model research | branch push, message | read | 6/6 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46638342272) |
| `pool-aware-v7-joint-rehearsal` | Historical | Model research | branch push, message | read | 17/17 | Keep |
| `pool-aware-v7-joint-runtime-check` | Historical | Model research | branch push, message | read | 4/4 | Keep |
| `pool-aware-v7-joint-shipped-refit-split` | Reusable research | Model research | branch push, message | read | 16/16 | Keep |
| `pool-aware-v7-joint-shipped-refit` | Reusable research | Model research | branch push, message | read | 8/8 | Keep |
| `pool-aware-v7-joint-source-overlap` | Historical | Model research | branch push, message | read | 5/5 | Keep |
| `pool-aware-v7-joint-tables` | Historical | Model research | branch push, message | read | 6/6 | Keep |
| `pool-aware-v7-neutral-release-check` | Historical | Model research | branch push, manual | read | 20/20 | Keep |
| `pool-aware-v7-parser-release-check` | Historical | Model research | branch push, manual | read | 23/23 | Keep |
| [`pool-aware-v7-per-change-gate`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/pool-aware-v7-per-change-gate.yml) | Completed one-off | Model research | branch push | read | 15/15 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46208605290) |
| [`pool-aware-v7-rarity-post-gate`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/pool-aware-v7-rarity-post-gate.yml) | Completed one-off | Model research | branch push | read | 20/20 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/46208726331) |
| `pool-aware-v7-rarity-shrinkage-ab` | Historical | Model research | branch push | read | 0/0 | Keep |
| `pool-aware-v7-rarity-shrinkage` | Historical | Model research | branch push, manual | read | 0/0 | Keep |
| `pool-aware-v7-retrofit-develop` | Historical | Model research | branch push, message | read | 13/13 | Keep |
| `pool-aware-v7-retrofit-exports` | Historical | Model research | branch push, message | read | 10/10 | Keep |
| `pool-aware-v7-reviewed-release-check` | Historical | Model research | branch push, manual | read | 44/44 | Keep |
| `pool-aware-v7-scale-holdout` | Historical | Model research | branch push | read | 12/12 | Keep |
| `portfolio-store-status` | Recurring maintenance | Mobile releases | manual, schedule, PR, push | write | 1/9 | Keep |
| `practice-performance` | Reusable research | Gameplay & data | PR, manual | read | 2/5 | Keep |
| `prepare-rebuild` | Historical | Gameplay & data | manual | write | 0/6 | Keep |
| `private-compute-history` | Active production | Platform | manual, push | read | 0/2 | Keep |
| `production-auth-binding-guard` | Recurring maintenance | Identity & billing | upstream, schedule, manual | read | 0/2 | Keep |
| `production-auth-webhook-config` | Active production | Identity & billing | push | read | 0/2 | Keep |
| `production-browser` | Active development | Web | manual | read | 0/3 | Keep |
| `production-recovery-smoke` | Active development | Platform | push | read | 0/2 | Keep |
| `production-smoke` | Recurring maintenance | Platform | push, upstream, manual, schedule | read | 0/0 | Keep |
| `publish-approved-six-screenshots` | Historical | Mobile releases | PR, push | write | 1/16 | Keep |
| `publish-card-image-source` | Active production | Gameplay & data | manual, push, message | write | 0/3 | Keep |
| `publish-puzzle-components` | Active production | Gameplay & data | push, manual, message | write | 0/11 | Keep |
| `publish-reviewed-google-play-tablets` | Historical | Mobile releases | PR, push | write | 1/9 | Keep |
| `publish-reviewed-play-trophy-feature` | Historical | Mobile releases | PR, push | write | 1/10 | Keep |
| [`publish-rfa-short-once`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/publish-rfa-short-once.yml) | Completed one-off | Publishing | PR, push | write | 0/4 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/39476120079) |
| `purge-retired-data` | Historical | Gameplay & data | push, manual | write | 0/2 | Keep |
| `quota-benchmark` | Reusable research | Model research | PR, push, manual | read | 0/4 | Keep |
| `quota-stage-forensics` | Reusable research | Platform | push, PR, manual | read | 0/4 | Keep |
| `quota-timeout-repro` | Reusable research | Platform | PR, push | read | 0/4 | Keep |
| `real-card-creative-sources` | Active production | Gameplay & data | push | read | 0/3 | Keep |
| `rebuild-v4-draft-run-corpus` | Historical | Gameplay & data | manual, push, message | write | 0/21 | Keep |
| `rebuild-v5-draft-run-corpus` | Historical | Gameplay & data | manual | write | 0/16 | Keep |
| `rebuild-v6-draft-run-corpus` | Active production | Gameplay & data | manual | write | 0/16 | Keep |
| `rebuild-v7-draft-run-corpus` | Active production | Gameplay & data | manual | write | 3/4 | Keep |
| `refresh-powered-cube-images` | Active production | Gameplay & data | manual | write | 0/8 | Keep |
| `regenerate-draft-run-corpus` | Active production | Gameplay & data | manual | write | 0/3 | Keep |
| `release-v5-corpus` | Historical | Gameplay & data | manual | write | 0/7 | Keep |
| `release-v6-corpus` | Active production | Gameplay & data | manual | write | 0/7 | Keep |
| `release-v7-corpus` | Active production | Gameplay & data | manual | write | 5/6 | Keep |
| [`remove-stale-google-play-tablet-screenshots`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/remove-stale-google-play-tablet-screenshots.yml) | Completed one-off | Mobile releases | PR, push | write | 1/5 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/45286199419) |
| `reset-development` | Active production | Platform | manual | write | 0/2 | Keep |
| `results-android-internal` | Active production | Mobile releases | push | write | 1/4 | Keep |
| `results-policy-live-acceptance` | Active development | Identity & billing | PR | read | 0/2 | Keep |
| `results-privacy-live-acceptance` | Active development | Identity & billing | PR | read | 0/2 | Keep |
| `retire-corpus-versions` | Active production | Gameplay & data | manual | read | 0/2 | Keep |
| `score-puzzle-selection` | Active production | Gameplay & data | manual | read | 0/2 | Keep |
| `secure-auth-release` | Active production | Identity & billing | push | write | 1/7 | Keep |
| `self-share-cleanup` | Historical | Gameplay & data | manual | read | 0/2 | Keep |
| `serving-maintenance` | Recurring maintenance | Gameplay & data | schedule, manual | read | 0/2 | Keep |
| `site-browser-check` | Recurring maintenance | Web | schedule, manual, push | read | 0/3 | Keep |
| `site-csp-inventory` | Active development | Web | manual, PR, push | read | 3/3 | Keep |
| `social-motion-review` | Reusable research | Publishing | PR | read | 0/5 | Keep |
| `store-dec` | Historical | Mobile releases | PR, push | write | 1/4 | Keep |
| `store-listing-copy` | Active production | Mobile releases | push | write | 1/4 | Keep |
| `store-submission-config` | Active production | Mobile releases | push | write | 1/3 | Keep |
| `store-submission-live-audit` | Active development | Mobile releases | push | write | 1/4 | Keep |
| `test` | Recurring maintenance | Engineering | manual, schedule, PR, push | inherited | 0/9 | Keep |
| `traditional-inventory-phase1` | Historical | Gameplay & data | PR, manual | read | 0/7 | Keep |
| `traditional-phase2` | Historical | Gameplay & data | PR, manual | read | 0/8 | Keep |
| `traditional-puzzles` | Active production | Gameplay & data | manual | read | 0/11 | Keep |
| `traditional-release-gate` | Active development | Gameplay & data | PR | read | 0/7 | Keep |
| `traditional-v4-revalidation` | Historical | Gameplay & data | PR, manual | read | 0/14 | Keep |
| [`trk-custom-practice-maintenance-once`](https://github.com/killjoy00/mtg-ev-analyzer/blob/b57226bf253f3dd5709eac3c478288c79cb8d1d2/.github/workflows/trk-custom-practice-maintenance-once.yml) | Completed one-off | Gameplay & data | push, message | write | 0/1 | [run](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/48217431053) |
| `v7-new-set-fit` | Active production | Gameplay & data | manual | read | 5/5 | Keep |
| `v7-new-set-parity` | Reusable research | Gameplay & data | manual | read | 7/7 | Keep |
| `v7-traditional-additions-contract` | Active development | Gameplay & data | branch push, message | read | 0/3 | Keep |
| `weekly-editor-update` | Active production | Publishing | PR, push, manual | read | 0/2 | Keep |
| `weekly-private-windows` | Active production | Publishing | PR, push, manual | write | 0/5 | Keep |
