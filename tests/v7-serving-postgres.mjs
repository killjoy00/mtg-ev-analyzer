// Runs ONLY after the disposable local PostgreSQL fixture was created
// (scripts/prepare-test-database.mjs). Migration 0089 is owner-gated, so the
// fixture does not hold it: this test applies it inside its own transaction.
// Issue #1863 step 5: migration 0089 keeps v6 serving exactly as it was, stores
// findability, and the findability policy builds the inventory the JavaScript
// rule and readiness SQL expect. Everything runs inside one rolled-back
// transaction; the fixture is unchanged afterwards. Synthetic fixture data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fixturePool} from './support/postgres-fixture.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SERVING_POLICY_VERSION,FINDABILITY_SERVING_POLICY_VERSION,servingPolicyRow,servingQualitySql,meetsServingQuality} from '../serving-quality.mjs';
import {corpusMembership} from '../worker/corpus-components.mjs';

const pool=fixturePool(),client=await pool.connect();
const query=(text,values=[])=>client.query(text,values);
const v7=FINDABILITY_SERVING_POLICY_VERSION;
const build=async policy=>(await query('SELECT pack1_build_serving_snapshot($1,$2,$3)->>\'id\' id',[DRAFT_RUN_CORPUS_VERSION,DRAFT_RUN_DIFFICULTY_VERSION,policy])).rows[0].id;
const matches=async(policy,snapshot)=>(await query('SELECT pack1_serving_snapshot_matches_current($1,$2,$3,$4::bigint) ok',[DRAFT_RUN_CORPUS_VERSION,DRAFT_RUN_DIFFICULTY_VERSION,policy,snapshot])).rows[0].ok;
const inventory=async snapshot=>(await query('SELECT puzzle_id FROM draft_run_serving_inventory WHERE snapshot_id=$1::bigint ORDER BY puzzle_id',[snapshot])).rows.map(r=>r.puzzle_id);
// The readiness verifier's expected set (worker/corpus-readiness.mjs), for any policy.
const expected=async policy=>(await query(`SELECT p.puzzle_id FROM draft_run_verified_puzzles p
  JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version=$2
  WHERE (${corpusMembership({serving:true})}) AND p.interesting AND p.pack_number=1 AND ${servingQualitySql(policy)}
   AND NOT EXISTS(SELECT 1 FROM draft_run_pick_removal_members m JOIN draft_run_pick_removals q USING(decision_key) WHERE m.puzzle_id=p.puzzle_id AND q.removed)
   AND NOT EXISTS(SELECT 1 FROM corpus_source_exclusions x WHERE x.set_id=p.set_id AND x.corpus_version=p.corpus_version AND x.source_draft_hash=p.source_draft_hash)
  ORDER BY p.puzzle_id`,[DRAFT_RUN_CORPUS_VERSION,DRAFT_RUN_DIFFICULTY_VERSION])).rows.map(r=>r.puzzle_id);
let tests=0;
const check=(ok,message)=>{assert.ok(ok,message);tests++;};
try {
  await query('BEGIN');
  check(!(await query("SELECT to_regclass('draft_run_serving_policies') t")).rows[0].t,'The fresh fixture does not hold the owner-gated migration');
  // A fresh cache from the pre-0089 function, whatever earlier suites did to the fixture.
  await query('UPDATE draft_run_serving_revision SET revision=revision+1 WHERE singleton');
  const existing=await build(SERVING_POLICY_VERSION);
  check(existing&&await matches(SERVING_POLICY_VERSION,existing),'The pre-0089 builder and carry check agree');
  await query(fs.readFileSync('migrations/0089_v7_findability_serving_policies.sql','utf8'));
  // v6: the recorded row is the old literal, and the cache built before 0089
  // still equals what the derived functions expect.
  const v6Row=(await query('SELECT * FROM draft_run_serving_policies WHERE policy_version=$1',[SERVING_POLICY_VERSION])).rows[0];
  check(v6Row&&v6Row.minimum_target_support_ratio===servingPolicyRow(SERVING_POLICY_VERSION).minimum_target_support_ratio
    &&v6Row.minimum_findability===null&&v6Row.minimum_candidates===null,'v6 settings row equals serving-quality.mjs');
  check(existing&&await matches(SERVING_POLICY_VERSION,existing),'Cache built by the pre-0089 function matches the derived function');
  await query('UPDATE draft_run_serving_revision SET revision=revision+1 WHERE singleton');
  const rebuilt=await build(SERVING_POLICY_VERSION);
  const v6Inventory=await inventory(rebuilt);
  check(v6Inventory.length>0,'v6 inventory is not empty');
  assert.deepEqual(v6Inventory,await inventory(existing));tests++;
  assert.deepEqual(v6Inventory,await expected(SERVING_POLICY_VERSION));tests++;

  // Policy rows are immutable and unknown policies are refused everywhere.
  await query('SAVEPOINT immutable');
  await assert.rejects(query('UPDATE draft_run_serving_policies SET minimum_target_support_ratio=.3 WHERE policy_version=$1',[SERVING_POLICY_VERSION]),/immutable/);tests++;
  await query('ROLLBACK TO SAVEPOINT immutable');
  for(const sql of ['SELECT pack1_build_serving_snapshot($1,$2,$3)','SELECT pack1_register_readiness_key($1,$2,$3,\'serving-cache-v1\')']) {
    await query('SAVEPOINT unknown');
    await assert.rejects(query(sql,[DRAFT_RUN_CORPUS_VERSION,DRAFT_RUN_DIFFICULTY_VERSION,v7]),/Unsupported/);tests++;
    await query('ROLLBACK TO SAVEPOINT unknown');
  }

  // Findability is the trophy's stored probability; out of range or missing is NULL.
  const f=async payload=>(await query('SELECT pack1_trophy_findability($1::jsonb) f',[JSON.stringify(payload)])).rows[0].f;
  const cards=[{id:'a',model_probability:.6},{id:'t',model_probability:.25},{id:'b',model_probability:.15}];
  check(await f({historical_pick_id:'t',candidates:cards})===.25,'findability reads the trophy probability');
  check(await f({historical_pick_id:'x',candidates:cards})===null,'missing trophy has no findability');
  check(await f({historical_pick_id:'t',candidates:[{id:'t',model_probability:3}]})===null,'out-of-range support is not a probability');

  // v7: record the settings row as the release stage does, give fixture
  // ratings their findability, and build under the findability policy.
  const row=servingPolicyRow(v7);
  await query(`INSERT INTO draft_run_serving_policies(policy_version,minimum_target_support_ratio,minimum_findability,minimum_candidates)
    VALUES($1,$2,$3,$4)`,[row.policy_version,row.minimum_target_support_ratio,row.minimum_findability,row.minimum_candidates]);
  const keyId=(await query('SELECT pack1_register_readiness_key($1,$2,$3,\'serving-cache-v1\') id',[DRAFT_RUN_CORPUS_VERSION,DRAFT_RUN_DIFFICULTY_VERSION,v7])).rows[0].id;
  check(keyId,'v7 readiness key registers once its settings row exists');
  const before=await build(v7);
  check((await inventory(before)).length===0,'Ratings without stored findability never serve under the findability policy');
  await query(`UPDATE draft_run_puzzle_ratings r SET findability=pack1_trophy_findability(p.payload)
    FROM draft_run_verified_puzzles p WHERE p.puzzle_id=r.puzzle_id AND r.difficulty_version='support-ratio-v1'`);
  await query('UPDATE draft_run_serving_revision SET revision=revision+1 WHERE singleton');
  const v7Snapshot=await build(v7);
  const v7Inventory=await inventory(v7Snapshot);
  check(v7Inventory.length>0,'v7 inventory is not empty');
  assert.deepEqual(v7Inventory,await expected(v7));tests++;
  check(await matches(v7,v7Snapshot),'v7 carry check agrees with the v7 builder');
  check(JSON.stringify(v7Inventory)!==JSON.stringify(v6Inventory),'The policies select different inventories');
  const payloads=(await query('SELECT payload FROM draft_run_verified_puzzles WHERE puzzle_id=ANY($1::text[])',[v7Inventory])).rows.map(r=>typeof r.payload==='string'?JSON.parse(r.payload):r.payload);
  check(payloads.length===v7Inventory.length&&payloads.every(p=>meetsServingQuality(p,v7)),'Every v7 decision meets the JavaScript findability rule');
  // The v6 cache is still current for its own key after the v7 build.
  check(await matches(SERVING_POLICY_VERSION,rebuilt),'The v6 cache is unaffected by the v7 build');
  console.log(`v7 serving PostgreSQL contract passed ${tests} checks (v6 ${v6Inventory.length} decisions, v7 ${v7Inventory.length}).`);
} finally {
  await query('ROLLBACK').catch(()=>{});
  client.release();await pool.end();
}
