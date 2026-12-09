// Runs ONLY after the disposable local PostgreSQL fixture was created.
// The serving-cache builder and its carry-forward comparison must apply the
// same membership filters. 0064 filtered report-removed picks only in the
// builder, so after a removal no verified cache could carry to a new revision.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {insertPracticeBatch,requirePracticeRevision,classifyPracticeFailure} from '../scripts/packone-materialize-player-practice.mjs';
import {practiceBatchKeys,loadPracticeRatingScope} from '../worker/player-practice-cache.mjs';
import {fixturePool} from './support/postgres-fixture.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {verifyV6Cutover} from './support/v6-cutover-contract.mjs';

const pool=fixturePool(),client=await pool.connect();
const query=(text,values=[])=>client.query(text,values);
const KEY=[DRAFT_RUN_CORPUS_VERSION,DRAFT_RUN_DIFFICULTY_VERSION,SERVING_POLICY_VERSION];
const build=async()=>(await query('SELECT pack1_build_serving_snapshot($1,$2,$3)->>\'id\' id',KEY)).rows[0].id;
const matches=async snapshot=>(await query('SELECT pack1_serving_snapshot_matches_current($1,$2,$3,$4::bigint) ok',[...KEY,snapshot])).rows[0].ok;
let tests=0;
const check=(ok,message)=>{assert.ok(ok,message);tests++;};
try {
  await query('BEGIN');
  const before=await build();
  check(before&&await matches(before),'A freshly built cache matches current serving inputs');
  const victim=(await query('SELECT puzzle_id FROM draft_run_serving_inventory WHERE snapshot_id=$1::bigint ORDER BY puzzle_id LIMIT 1',[before])).rows[0]?.puzzle_id;
  check(victim,'The fixture cache holds at least one decision');

  await query(`INSERT INTO draft_run_pick_removals(decision_key,set_id,pick_number,removed,revision,reason,actor_id)
    SELECT repeat('ab',32),set_id,pick_number,true,1,'serving carry fixture','22222222-2222-4222-8222-222222222222'
    FROM draft_run_verified_puzzles WHERE puzzle_id=$1`,[victim]);
  await query('INSERT INTO draft_run_pick_removal_members(puzzle_id,decision_key) VALUES($1,repeat(\'ab\',32))',[victim]);
  await query('UPDATE draft_run_serving_revision SET revision=revision+1 WHERE singleton');

  const after=await build();
  check(after!==before,'A new serving revision builds a new cache');
  check(!(await query('SELECT 1 FROM draft_run_serving_inventory WHERE snapshot_id=$1::bigint AND puzzle_id=$2',[after,victim])).rows.length,
    'The builder excludes the removed decision');
  check(await matches(after)===true,'The rebuilt cache matches current inputs, so it can carry to the next revision');
  check(await matches(before)===false,'The cache that still holds the removed decision is not carried');

  console.log('PASS: '+tests+' real PostgreSQL serving-cache carry-forward assertions with a report-removed decision.');
  await query('ROLLBACK');
  await query('BEGIN');
  // Use an actually verified fixture and the real carry-forward function.
  // Install the owner-gated schema only inside this rolled-back fixture.
  for(const name of ['0101_player_practice_predictions.sql','0104_player_practice_finalize_coverage.sql'])
   await query(fs.readFileSync('migrations/'+name,'utf8'));
  const snapshotId=await build();
  const servingRevision=(await query('SELECT revision::text FROM draft_run_serving_revision WHERE singleton')).rows[0].revision;
  const ctx={snapshotId,servingRevision,day:'2026-12-09',modelHash:'a'.repeat(64),calendarHash:'b'.repeat(64),
   setReleaseDates:{},releaseDates:[],fit:{bounds:{maxAgeDays:1474,maxRank:22}},sets:{'powered-cube':['powered-cube']}};
  const environment='powered-cube',k=practiceBatchKeys(ctx,environment)[0];
  const publish=async(id,revision)=>{
   const {rowCount}=await query(`INSERT INTO draft_run_player_practice_predictions(batch_id,puzzle_id,round,slot,trophy,score)
    SELECT $1::bigint,puzzle_id,pick_number-1,'easy',.5,.75 FROM draft_run_serving_inventory
    WHERE snapshot_id=$2::bigint AND set_id='powered-cube' AND pick_number BETWEEN 2 AND 11`,[id,snapshotId]);
   assert.ok(rowCount>0);
   assert.equal((await query('UPDATE draft_run_player_practice_batches SET row_count=$2,completed_at=now() WHERE id=$1::bigint AND serving_revision=$3::bigint',[id,rowCount,revision])).rowCount,1);
  };
  const old=await insertPracticeBatch(query,ctx,environment,k);
  await publish(old.id,servingRevision);
  assert.equal((await loadPracticeRatingScope(query,ctx,environment)).batches[0].batch_id,old.id);
  // Production's constraint trigger executes at commit. Flush the real
  // deferred outbox here so the enclosing rollback still isolates this fixture.
  await query('SELECT pack1_bump_serving_revision()');
  await query('SET CONSTRAINTS serving_readiness_outbox IMMEDIATE');
  const nextRevision=(await query('SELECT revision::text FROM draft_run_serving_revision WHERE singleton')).rows[0].revision;
  assert.notEqual(nextRevision,servingRevision);
  assert.equal((await query('SELECT revision::text FROM draft_run_serving_snapshots WHERE id=$1::bigint',[snapshotId])).rows[0].revision,nextRevision,'Actual verified snapshot carried to new revision without rebuilding');
  const next={...ctx,servingRevision:nextRevision};
  assert.deepEqual(practiceBatchKeys(next,environment),[k],'identical prediction feature key across carried revision');
  await assert.rejects(requirePracticeRevision(query,servingRevision),{practiceFailure:'revision_changed'});
  assert.equal((await classifyPracticeFailure(query,servingRevision,Error('interrupted'))).practiceFailure,'revision_changed');
  await assert.rejects(loadPracticeRatingScope(query,next,environment),{playerPracticeReason:'ratings_pending'});
  assert.equal(await insertPracticeBatch(query,next,environment,k),null,'reproduce old unique-key collision');
  const migration=fs.readFileSync('migrations/0105_player_practice_revision_identity.sql','utf8');
  await query(migration);await query(migration);
  const fresh=await insertPracticeBatch(query,next,environment,k);
  assert.ok(fresh&&fresh.id!==old.id);
  await publish(fresh.id,nextRevision);
  assert.equal((await loadPracticeRatingScope(query,next,environment)).batches[0].batch_id,fresh.id);
  assert.equal(await insertPracticeBatch(query,next,environment,k),null,'same-revision duplicate still prevented');
  assert.equal((await query('SELECT count(*)::int n FROM draft_run_player_practice_batches WHERE snapshot_id=$1::bigint AND completed_at IS NOT NULL',[snapshotId])).rows[0].n,2,'prior immutable batch retained');
  console.log('PASS: Practice revision-key collision reproduced and fixed on actual carried snapshot; prior batch preserved.');
  await query('ROLLBACK');
  await query('BEGIN');
  await verifyV6Cutover(query);
} finally {
  await query('ROLLBACK').catch(()=>{});
  client.release();
  await pool.end();
}
