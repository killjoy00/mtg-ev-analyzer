# Production database recovery

This runbook separates data recovery from application rollback and corpus rebuild. It was introduced after the September 29/30, 2026 cross-cutting launch audit (issue #778).

## Read-only maintenance observations

Run [the observation query](../scripts/maintenance-observation.sql) privately
on the same writer before and after a complete weekly cycle, including
ordinary Daily and Practice refreshes. Cover relevant release and recovery
operations separately. Use a read-only session with a short statement timeout.
Keep results out of public CI logs, issues and artifacts.

Compare the database identifier, writer start, statistics reset, table and
index identifiers and definition hashes. Restart the observation window if
counters decrease, definitions or identifiers change, or a restart or reset
interrupts the interval. A missing reset date leaves the lifetime of the
counters unknown. Catalog scans include administrative reads. A zero delta
does not prove that an index is safe to remove. Check constraints, query
plans, scheduled jobs, rollback and rare paths first.

- Expired and revoked sessions overlap. Deleting a session can also delete
  a reminder device by cascade. Check session renewal and rotation, sign-out,
  account deletion and reminder behavior together.
- Practice batches can be reused across days. Keep the serving revision,
  feature hashes and selected batch set together. Preserve the readiness
  checks and locks in `scripts/packone-materialize-player-practice.mjs`.
  Removing a batch can cascade to ratings used by filters and rerolls.
- Daily content depends on the prediction batch, catalog and policy.
  Deleting a parent can remove both content and predictions. Check current,
  planned, historical and recovery needs before proposing a change.
- The older Daily runs relation may be absent on a fresh schema. Verify
  both upgraded and fresh schemas and investigate reads before retirement.

Observation grants no deletion or retention authority. A cleanup proposal
needs an explicit scope, recovery point, rollback test and separate approval.

## Current recovery posture

Neon project: `Pack 1` (`patient-shadow-91417882`).

Serving production database branch: `br-orange-feather-ayps8kep`, named `production`. Since 2026-10-01 it is also Neon's primary and default branch. Pack One's Functions, schedulers, gateway and CI bind to the branch ID explicitly; Neon's name and default labels do not define the serving branch.

At the September 30 audit, Neon initially reported a **6-hour** history-retention window. After the restore drill and cost review, Pack One intentionally increased the production Neon history-retention setting to **86,400 seconds / 24 hours**.

Current recovery assets (verified 2026-11-07):

- Neon point-in-time history: **24 hours**;
- no manual or scheduled snapshots;
- serving branch: `br-orange-feather-ayps8kep` (`production`), with endpoint `ep-young-hall-ayl0754j`.

The drill's restored branch `br-dark-sound-ayxhwq1u`, its `ep-hidden-bonus-ayfmcpys` endpoint and the drill snapshot `pack1-dr-drill-2026-09-30` were removed on 2026-10-01 (see `docs/AUTH-HARDENING.md`). The only other long-lived branch is the development/QA branch `br-twilight-hill-ayffyd2b`.

On 2026-11-07 the September 22 manual snapshot `pre-0033-unique-usernames` was deleted to reduce storage cost. Restoring it would have discarded more than six weeks of later data. The 24-hour history window is now the only rewind point; take a fresh pre-risk snapshot (below) when an operation needs a longer one.

The same day the development/QA branch was reset from production. It had diverged into a near-full copy of production's data. A reset also copies production's Neon Auth configuration onto the child branch, so the branch's own auth settings (shared Google and email providers, localhost access, preview trusted origin, webhook disabled) were reapplied and checked against their pre-reset values. Repeat that check after any future reset; [Resetting the development branch](#resetting-the-development-branch) is now the supported way to do both.

## Resetting the development branch

Reset `br-twilight-hill-ayffyd2b` only with the **Reset development from production** workflow (`.github/workflows/reset-development.yml`, manual, `main` only, confirmation text `reset development`). A reset from the parent does more than replace development's data:

- **It deletes development's deployed Neon Functions** (`draftrunapi`, `pack1api`, `pack1growth`). Neon's branching documentation says a reset leaves functions in place; on this project the branch came back with none on both 2026-11-20 and 2026-11-21, and every development function URL answered `function not found` until a redeploy. Production releases depend on development: `deploy-functions.yml` runs the release smoke test against development before any production upload, and Daily generation, image refresh and account-deletion controls call development functions directly.
- **It copies production's Neon Auth settings onto development**: trusted domains, `allow_localhost` and the recovery webhook. Development's recovery webhook must stay disabled, or password-reset requests made on development could reach the production recovery receiver.

Use the protected environment on main and wait for imports, releases and QA work to finish. Inspect any development-only changes before discarding them. The three confirmation values are deliberately separate.

- `check development` builds all three production bundles and checks parentage, child branches, credentials, runtime settings and the development sign-in configuration. It makes no changes.
- `reset development` repeats those checks, snapshots the QA sign-in settings on the private runner, preserves the old database as a compute-free recovery branch named `qa-before-<run ID>`, replaces the development data from its parent, and restores the settings before deploying. It also attempts to restore sign-in settings if the provider call reports an error. The Auth API may still be starting after the database is ready. Only the settings reconciliation retries, with up to 30 ten-second waits and an eight-minute step limit. After acceptance, the backup expires in 24 hours. A failed run leaves the recovery copy in place for review. Check the actual branch state before any retry.
- `restore functions` redeploys the pinned services without resetting data. Use it if deployment failed after the data reset. The existing QA sign-in settings must be safe first. If sign-in restoration failed, disable the QA recovery webhook and recover the original trusted origins and localhost policy before redeploying.

The job holds both the corpus and secure release locks. It binds the development database explicitly, checks Apple sign-in configuration, attribution settings, reminder approvals, sponsorship controls and disabled results delivery, and plays all three unranked Daily modes. The workflow never deploys to production. Do not repeat a data reset to repair a failed service check.

On 2026-11-21 development's localhost access and disabled webhook were reapplied by hand after two resets made outside this workflow. Its preview trusted origin was not restored, because the value was not recorded; add it back before relying on preview sign-in against development.

This is deliberately lightweight disaster recovery. Pack One's user/account/history data is useful but not treated as high-value financial or safety-critical data. The goal is a practical one-day rewind window for bad migrations or accidental writes, not a high-availability or archival backup program.

## Local logical restore drill

From a clean checkout with the root Node dependencies installed and PostgreSQL
17 client and server binaries on PATH, run as a non-root user:

```sh
bash scripts/test-local-recovery.sh
```

The drill creates a temporary password-protected loopback cluster, applies
the fresh migration plan and exercises the real client, gateway and worker
on disposable fixtures. It adds a linked account, a membership and a historical
score. It fingerprints the source, stops that cluster and initializes a new
cluster for the restore. A database dump omits cluster roles. The drill
recreates only the three local non-login roles and memberships needed by
migration 0085. Restore with grants enabled so missing prerequisites fail.

Expect eight nonempty table matches and one role and column privilege
comparison. The drill also checks the recovered account relationship and
completed game marker. Missing data, mismatched privileges or a failed
restore stop the drill. The temporary clusters are removed on exit. Do not supply a
database URL, provider credentials or a production dump.

This checks PostgreSQL data recovery. It cannot certify a Neon history
timestamp, provider identities, Auth delivery, branch attachments or a live
cutover. Use the recovery types and verification checklist below for those.
The fresh fixture deliberately simulates managed Auth, uses historical
prerequisite tables and stages owner-gated migrations separately. Compare
the release ledger and installed markers before diagnosing schema drift.

## September 30 restore drill

A fresh manual snapshot of the serving production branch was restored to a new branch and then finalized. The data copy itself matched the source, but finalization **did change Neon control-plane identity**: `br-dark-sound-ayxhwq1u` became `main` / primary / default, the original `ep-hidden-bonus-ayfmcpys` endpoint moved to it, and `br-orange-feather-ayps8kep` was renamed and received `ep-young-hall-ayl0754j`.

Pack One's Functions, schedulers and gateway remained explicitly bound to `br-orange-feather-ayps8kep`, so application writes continued there. Neon Auth also remained enabled on that serving branch and began reporting the new `ep-young-hall-ayl0754j` Auth base. Code that still hardcoded the old Auth endpoint therefore sent Auth writes to the restored default branch while application writes continued on the serving branch, causing the September 30 sign-in incident.

Critical counts matched between production and the restored branch:

| Invariant | Production | Restored |
| --- | ---: | ---: |
| Neon Auth users | 6 | 6 |
| Players | 649 | 649 |
| Account links | 5 | 5 |
| Draft Run sessions | 500 | 500 |
| Completed Draft Runs | 262 | 262 |
| Ranked scores | 91 | 91 |
| Entitlement grants | 10 | 10 |
| Provider accounts | 3 | 3 |
| Apple subscription entitlements | 0 | 0 |
| Apple subscription notifications | 0 | 0 |
| Analytics events | 12,736 | 12,736 |
| Account-deletion operations | 2 | 2 |
| Verified puzzles | 3,371,134 | 3,371,134 |
| Corpus source snapshots | 143 | 143 |
| Serving-inventory rows | 2,052,976 | 2,052,976 |
| Settings rows | 27 | 27 |

Integrity checks also matched:

- duplicate owned username keys: 0;
- orphan account links: 0;
- orphan Draft Run sessions: 0;
- orphan entitlement grants: 0.

This proves that a current manual Neon snapshot can be restored to an isolated branch with the critical Pack One relational state intact. It does **not** prove an older point-in-time recovery, application cutover, DNS/custom-domain cutover, Function environment rebinding, scheduler restoration, or provider reconciliation.

## Recovery types

### Application rollback

Use the reviewed release workflow to restore the last known-good Functions/gateway revision when code caused the incident. Do not roll database state backward merely to undo application code.

Additive migrations normally remain in place during an application rollback.

### Point-in-time recovery

Use Neon history only when the required recovery point is still inside the configured history-retention window. Before any destructive restore, establish the exact incident timestamp and choose a recovery point that precedes the bad write.

A real production rewind/replacement requires explicit owner approval.

### Snapshot restore

Prefer restoring a snapshot onto a **new branch first**. Validate it before any production cutover.

Never overwrite the production branch merely to test recovery.

### Corpus rebuild

The checked-in corpus and source/provenance workflows can reconstruct serving evidence, but they are not substitutes for restoring account identity, career/history, scores, entitlements, provider state, analytics, or deletion operations.

## Isolated restore procedure

**Restore drills must not finalize or swap branches.** Finalizing a restore is a production cutover and requires explicit owner approval. On September 30, finalizing moved the original endpoint and the default/`main` label to the restored branch, which caused the Auth incident.

1. Record the incident/recovery reason and current serving production branch ID.
2. Create or select the exact Neon snapshot/recovery point.
3. Restore it to a new non-production branch.
4. Do not point public Functions, the gateway, schedulers, Auth, or store clients at the restored branch yet.
5. Run the integrity checks below.
6. Verify schema/function compatibility with the application revision that would serve the restored data.
7. **After any restore or restore finalization, re-list every endpoint and record which branch each endpoint is attached to. Re-read Neon Auth on the serving branch and record its exact `base_url`. Do not close the drill or incident until both match the intended serving branch.**
8. If a real cutover is required, separately review connection-string/function/scheduler/Auth implications and obtain explicit owner approval before replacing production.
9. After cutover, run production account, Daily, Practice, entitlement and monitoring smokes before reopening normal operation.
10. Keep the old branch/snapshot until the recovery has been independently accepted. Cleanup is a separate destructive action.

## Required post-restore checks

Run only read-only checks until a restored branch has been explicitly approved for mutation.

### Identity and account integrity

- Auth-user count and account-link count match the intended recovery point.
- No account link references a missing Auth user or player.
- Owned username keys remain unique.
- Account-deletion operations are reconciled before allowing deleted/pending identities to sign in.

### Gameplay and ranking integrity

- Draft Run session/completed-run counts are plausible for the recovery point.
- No Draft Run session references a missing player.
- Daily/ranked-score uniqueness constraints are intact.
- Recent completed runs can be read without replaying completion writes.

### Entitlement/provider integrity

- No entitlement grant references a missing Auth user.
- Patreon/provider records remain attached to the expected accounts.
- Apple entitlement/notification state is reconciled with Apple before granting access solely from potentially stale recovered state.

### Serving integrity

- Serving revision and serving inventory exist and agree with the restored corpus state.
- Current Live/Candidate corpus state and readiness records are internally coherent.
- Do not publish or activate a Candidate merely because the restored database contains it.

### Operational integrity

- Settings rows exist, but never print secret values into recovery evidence.
- Reconcile scheduled triggers, Function deployments, custom domains and external credentials separately; branch data restoration does not prove those control-plane objects are correct.
- After every restore/finalize operation, verify endpoint-to-branch attachments and the serving branch's Neon Auth `base_url`; a successful data restore does not prove Auth or compute routing stayed attached to the intended branch.
- Re-enable launch monitoring only after its durable watermark/state has been checked against the recovery point.

## Pack One recovery policy

Issue #778 adopts the following intentionally low-ceremony policy:

- **Point-in-time recovery window:** 24 hours in Neon.
- **Routine snapshots:** none. Do not create daily or weekly snapshot jobs solely for backup.
- **Pre-risk snapshots:** create a manual snapshot before a genuinely destructive or unusually risky production database operation when a clean rollback point would be useful.
- **Restore drills:** the September 30, 2026 snapshot drill verified that recovery path at the time. The local logical drill complements provider testing. Repeat after a material change to the Neon/recovery architecture, or roughly annually if no such change occurs; there is no monthly/quarterly drill requirement.
- **Notifications:** no success notifications and no recurring backup reminders. Surface only an actual recovery failure or a recovery event that needs owner action.
- **RTO:** no strict uptime SLA is adopted. Recovery should use the documented runbook with correctness favored over an artificial time target.
- **Older-than-24-hour loss:** accepted. If corruption is discovered outside the recovery window and no deliberate pre-risk snapshot covers it, Pack One may repair or recreate the affected low-value user/history state instead of maintaining longer archival recovery.

At the September 2026 observed write rate, moving from 6 hours to 24 hours of Neon history was estimated to add only about **$0.20-$0.25/month** in retained-change-history cost. This is an operating estimate, not a billing guarantee.

## Safety rules

- Never test by rewinding or replacing production.
- Never expose database URLs, provider tokens, user emails, names, auth tokens, or secret `settings` values in GitHub evidence.
- Treat branch deletion, snapshot deletion, and production restore/cutover as destructive operations requiring explicit approval.
- Application rollback and data rollback are different operations; choose the smallest one that addresses the incident.
