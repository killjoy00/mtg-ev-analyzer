# Rebuild release preparation

This is a staged backend release, separate from the automatically published browser. Main's previous production audit reported backend release 18f625f, corpus v6 and selection v3. Do not claim main equals live.

1. Merge the release-preparation PR after unit, browser and disposable Neon SQL gates. Its reviewed request dispatches `prepare-rebuild.yml` for development.
2. The job downloads the exact complete artifact from successful development import 35289844612, checks every source ledger and puzzle checksum, applies only additive migrations 0017/0018/0019 and verifies schema. It stages baseline/supplements under versioned manifests, retaining old single-version serving manifests for the old API. No puzzle is overwritten, no historical corpus is deleted, and no function is deployed.
3. Verify the development artifact's complete signatures/counts before an equivalent reviewed production staging request. This is necessary before deploying the v7 runtime; it is not publication of a new set. Existing Live policy is retained; Candidates remain non-serving.
4. Review frozen-model scoring results before choosing the final release revision. Deploy that reviewed main SHA to development using the established deployment workflow. Its HTTP acceptance uses unranked QA guest Dailies, checks denied anonymous practice, universal packs, no Daily rerolls, completion retries, scoring caps, universal result links and resume. SQL gates separately test authenticated capabilities and shared practice.
5. Deploy the identical verified revision to production. The workflow checks development's revision first and requires the v4-compatible browser. Verify actual release markers and full coverage, complete both guest Dailies, inspect account/leaderboard behavior and record measured latency. Already-created v3 Dailies remain v3 for that date; never replace them to make a smoke test pass.

Do not apply destructive migration 0016 to production. Do not restore the development branch over production. The `--stage-only` loader flag is required while the previous backend still reads single-version manifests. An existing file/ledger with missing losses remains unknown; artifact reuse does not constitute a complete source-outcome audit.

If staging fails, keep the previous functions serving their untouched corpus, diagnose the exact artifact/schema failure, and resume additive staging. After v4 sessions exist, rollback must retain v4 and historical compatibility; use a compatible reviewed revision or fix forward.

## Replay-shard persistence invariant

Replay shards under `data/*/shards/` are intentionally gitignored and must never be treated as ordinary working-tree output. A Git commit that contains rebuilt manifests, catalog entries, ledgers or path models is **not** a complete rebuild checkpoint by itself.

For any multi-job model/corpus rebuild:

1. Rebuild and validate the environment locally on the current runner.
2. Upload that environment's replay shards to the model-versioned R2 namespace using `scripts/r2_replay_shards.sh` with an explicit `REPLAY_MODEL_VERSION` and `REPLAY_SETS` scope while the checkout is still mixed-model.
3. Verify the scoped remote shard count exactly matches the local shard count before the runner is allowed to exit.
4. Commit and push the git-tracked outputs to the rollout branch.
5. On the final fresh runner, hydrate the complete model-versioned shard namespace from R2 **before** full provenance/audit checks, corpus construction, publication or rollout-PR creation.

GitHub-hosted runners are ephemeral. If a job ends before both the R2 shard checkpoint and the git-tracked checkpoint succeed, that stage is not durable and must be considered incomplete.

The rebuild workflow is intentionally covered by `tests/test_data_pipeline_workflows.py`. Changes that remove scoped R2 checkpointing, exact shard verification, or final hydration must fail CI rather than silently returning to runner-local shard storage.


## v7 corpus release (issue #1863)

The v7 release reuses the v6 shape: rebuild, then stage, activate, roll back and verify. The plan and its approvals are in `research/POOL-AWARE-V7-JOINT-PROTOCOL.md` ("plan from the verdict to live"). Nothing below runs on a push. Each workflow is dispatched by hand from `main` and refuses to read any data unless `main` holds a request file that matches the dispatched inputs exactly and records the owner's approval.

Names are in `model-versions.json` (v7): model `strong-player-colour-stage-v7`, corpus `elite-trophy-colour-stage-v11`. Each Live v6 Traditional component carries to a v7 component on the same window, under the v7 parent (`V7_COMPONENT_CARRY` in `corpus-components.mjs`):

- `traditional-premier-v7-phase2-v1` (P1P1 to P1P8);
- `traditional-premier-v7-p1p6-v1` (P1P1 to P1P6);
- `traditional-cube-p2p7-v7-v1` (P1P2 to P1P7).

1. **Rebuild** (`rebuild-v7-draft-run-corpus.yml`, request `.github/v7-corpus-rebuild-request.json`).
   - It also requires the owner's shipped-refit approval in the joint config.
   - It opens the shipped refit's sealed scores. It reads the stored v10 serving membership read-only: Premier puzzles and Live v6 Traditional components, the same membership the shadow scored.
   - `scripts/v7-corpus.mjs build` builds one part per set and target version, and checks every grade against the server's v4 rule. Every exported puzzle must have a score record and every score record must have an exported puzzle (`--max-unscored 0 --max-not-carried 0`).
   - The candidate is sealed to private storage, and only counts are uploaded.
   - The generated draft rollout PR changes four lines: the current corpus, scoring v4, the Map B list (`DRAFT_RUN_MAP_B_CORPORA`: the v7 parent and the three v7 components) and the findability serving policy. About 25 fixture-bound tests need v7 fixtures in that PR.
2. **Stage** (`release-v7-corpus.yml`, request `.github/v7-corpus-release-request.json`).
   - It applies migration 0089, which is owner-gated and runs on no other release path. 0089 admits the v7 model and components (0069 pattern) and pins the v7 parent's model.
   - It records the v7 serving-policy row. It captures each set's active v10 snapshot and the Live v6 components (sealed; this is the rollback target).
   - It loads the Premier parts under derived Blocked snapshots, and each Traditional part as a Candidate v7 component. The component's health record carries the v6 component's latest ready Traditional health check.
   - Each v7 snapshot carries its v10 snapshot's latest ready corpus health, after exact count, rating and findability checks, and is then promoted to Candidate by the usual rule. `check-corpus-health.mjs` skips derived v7 snapshots, because its import accounting is for direct imports.
   - It then verifies every staged byte and findability value. Serving does not change.
3. **Activate.**
   - One compare-and-swap moves every set from its v10 snapshot to its v7 snapshot. It is the v6 statement, and the bridge revision must be deployed first.
   - After readiness, each v7 component under a Live environment is published through the reviewed admin transition. Components of Candidate environments stay Candidate, as in v6. Component health checks must be under seven days old.
   - Readiness and serving quality are then verified. A re-run after a committed swap publishes what is left without moving pointers.
4. **Roll back.** Redeploy the v10 bridge first. Then the reverse compare-and-swap restores the captured v10 pointers and returns every v7 component to Candidate. The v6 components under v10 never leave Live.
5. **Verify.** `verify-active` re-checks the staged bytes, component status, the pointers, readiness and serving quality without changing anything.

For v7 corpora only, the stored "interesting" flag keeps just the four-card minimum. The leader cap and runner-up minimum were dropped by owner decision. Serving adds the findability floor. v6 corpora keep the v6 rule. During a v7 runtime, `/health` accepts the v10 checked-in catalog as its baseline.

Thresholds are settings. Each serving-policy version is a frozen record in `serving-quality.mjs`, mirrored by an immutable row in `draft_run_serving_policies`. Sessions and Dailies keep the version they were created with. To change a threshold, record a new version.
