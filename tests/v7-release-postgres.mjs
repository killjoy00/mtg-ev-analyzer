// Runs ONLY after the disposable local PostgreSQL fixture was created.
// Issue #1863 step 6: the v7 activation and rollback compare-and-swaps move one
// Live set from its v10 snapshot to a synthetic v7 snapshot and back, inside a
// rolled-back transaction. Synthetic identities only.
import assert from 'node:assert/strict';
import {fixturePool} from './support/postgres-fixture.mjs';
import {V6_CORPUS_VERSION} from '../draft-run.mjs';
import {CORPUS_GATE_VERSION} from '../corpus-quality.mjs';
import {ACTIVATE_SQL,ROLLBACK_SQL} from '../scripts/v7-corpus-release.mjs';
import {v7SnapshotId} from '../scripts/v7-corpus.mjs';

const pool=fixturePool(),client=await pool.connect();
const query=(text,values=[])=>client.query(text,values);
const V7='elite-trophy-joint-fixture-v1',set='ktk';
try {
  await query('BEGIN');
  const before=(await query(`SELECT p.status,p.active_snapshot_id,s.lifecycle_status FROM draft_run_environment_policy p
    JOIN corpus_source_snapshots s ON s.source_snapshot_id=p.active_snapshot_id WHERE p.set_id=$1 AND s.corpus_version=$2`,[set,V6_CORPUS_VERSION])).rows[0];
  assert.ok(before&&before.status==='Live','fixture set is Live on v10');
  const target=v7SnapshotId(V7,before.active_snapshot_id);
  // As the stage does: the v10 baseline row carried to the v7 version first.
  await query(`INSERT INTO corpus_set_versions(set_id,corpus_version,manifest)
    SELECT set_id,$2,manifest-'full_import' FROM corpus_set_versions WHERE set_id=$1 AND corpus_version=$3`,[set,V7,V6_CORPUS_VERSION]);
  await query(`INSERT INTO corpus_source_snapshots(source_snapshot_id,set_id,event_type,corpus_version,schema_version,draft_sha256,game_sha256,
      importer_identity,model_identity,manifest,lifecycle_status)
    SELECT $1,set_id,event_type,$3,'premier-modern-skill-buckets-v1',draft_sha256,game_sha256,importer_identity,'j-fixture',
      manifest||jsonb_build_object('v7_parent_snapshot_id',source_snapshot_id),'Candidate'
    FROM corpus_source_snapshots WHERE source_snapshot_id=$2`,[target,before.active_snapshot_id,V7]);
  const mapping=JSON.stringify([{set_id:set,previous_snapshot_id:before.active_snapshot_id,target_snapshot_id:target}]);
  const identity=JSON.stringify({run_id:'fixture'});
  // Without a fresh ready health check on the target, nothing moves.
  let result=(await query(ACTIVATE_SQL,[mapping,V6_CORPUS_VERSION,V7,CORPUS_GATE_VERSION,1,'fixture',identity])).rows[0];
  assert.equal(Number(result.changed),0,'activation requires current health evidence');
  await query(`INSERT INTO corpus_health_checks(set_id,corpus_version,manifest_hash,gate_version,ready,report,source_snapshot_id)
    SELECT set_id,corpus_version,md5(manifest::text),$2,true,'{}'::jsonb,source_snapshot_id FROM corpus_source_snapshots WHERE source_snapshot_id=$1`,
    [target,CORPUS_GATE_VERSION]);
  // A wrong expected count also refuses the whole swap.
  result=(await query(ACTIVATE_SQL,[mapping,V6_CORPUS_VERSION,V7,CORPUS_GATE_VERSION,2,'fixture',identity])).rows[0];
  assert.equal(Number(result.changed),0,'partial activation is refused');
  result=(await query(ACTIVATE_SQL,[mapping,V6_CORPUS_VERSION,V7,CORPUS_GATE_VERSION,1,'fixture',identity])).rows[0];
  assert.deepEqual([result.changed,result.promoted,result.superseded,result.audited].map(Number),[1,1,1,1]);
  const active=(await query(`SELECT p.active_snapshot_id,s.lifecycle_status,(SELECT lifecycle_status FROM corpus_source_snapshots WHERE source_snapshot_id=$2) old
    FROM draft_run_environment_policy p JOIN corpus_source_snapshots s ON s.source_snapshot_id=p.active_snapshot_id WHERE p.set_id=$1`,[set,before.active_snapshot_id])).rows[0];
  assert.deepEqual(active,{active_snapshot_id:target,lifecycle_status:'Approved',old:'Superseded'});
  result=(await query(ROLLBACK_SQL,[mapping,V6_CORPUS_VERSION,V7,1,'fixture',identity])).rows[0];
  assert.deepEqual([result.changed,result.restored,result.staged,result.audited].map(Number),[1,1,1,1]);
  const restored=(await query(`SELECT p.active_snapshot_id,s.lifecycle_status,(SELECT lifecycle_status FROM corpus_source_snapshots WHERE source_snapshot_id=$2) v7
    FROM draft_run_environment_policy p JOIN corpus_source_snapshots s ON s.source_snapshot_id=p.active_snapshot_id WHERE p.set_id=$1`,[set,target])).rows[0];
  assert.deepEqual(restored,{active_snapshot_id:before.active_snapshot_id,lifecycle_status:'Approved',v7:'Candidate'});
  console.log('PASS: v7 activation and rollback compare-and-swap on the PostgreSQL fixture.');
} finally {
  await query('ROLLBACK').catch(()=>{});
  client.release();await pool.end();
}
