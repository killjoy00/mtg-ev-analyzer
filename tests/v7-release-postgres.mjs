// Runs ONLY after the disposable local PostgreSQL fixture was created.
// Issue #1863 step 6, inside one rolled-back transaction:
// - migration 0089's constraints admit the v7 parent and the carried v7
//   Traditional components, and refuse a wrong model or parent;
// - after activation, the v7 serving cache serves a J puzzle that fails only the
//   old interesting shape, and excludes one below the findability floor or
//   under four cards (owner decision: four-card minimum and floor only);
// - the v7 activation and rollback compare-and-swaps move one Live set from its
//   v10 snapshot to a v7 snapshot and back, and rollback returns every Live v7
//   component to Candidate while v6 components stay Live.
// Synthetic identities and payloads only. 0089 is owner-gated, so the fixture
// does not hold it: this test applies it itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fixturePool} from './support/postgres-fixture.mjs';
import {V6_CORPUS_VERSION,V6_CONTEXT_MODEL_VERSION} from '../draft-run.mjs';
import {CORPUS_GATE_VERSION} from '../corpus-quality.mjs';
import {TRADITIONAL_V7_PHASE2_COMPONENT_VERSION} from '../corpus-components.mjs';
import {ACTIVATE_SQL,ROLLBACK_SQL} from '../scripts/v7-corpus-release.mjs';
import {v7SnapshotId,v7PuzzleId,V7_RELEASE} from '../scripts/v7-corpus.mjs';
import {servingPolicyRow,FINDABILITY_SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION,V7_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import difficultyPolicy from '../data/v7-difficulty-policy.json' with {type:'json'};
import {dailyGradeGateSql,dailyGradeGatePasses} from '../daily-grade-gates.mjs';
import {mapBTau} from '../map-b.mjs';
import {declaredModules} from './support/v7-declared.mjs';

const pool=fixturePool(),client=await pool.connect();
const query=(text,values=[])=>client.query(text,values);
const V7=V7_RELEASE.version,MODEL=V7_RELEASE.modelVersion,COMPONENT=TRADITIONAL_V7_PHASE2_COMPONENT_VERSION,set='ktk';
let checks=0;
const refused=async(sql,values,pattern,message)=>{
  await query('SAVEPOINT refused');
  await assert.rejects(query(sql,values),pattern,message);checks++;
  await query('ROLLBACK TO SAVEPOINT refused');
};
const insertPuzzle=`INSERT INTO draft_run_verified_puzzles(puzzle_id,set_id,source_draft_hash,corpus_version,pick_number,candidate_count,
  consensus_top_gap,support_entropy,interesting,payload) VALUES($1,$2,$3,$4,$5,$6,0.1,0.8,true,$7::jsonb)`;
try {
  await query('BEGIN');
  await query(fs.readFileSync('migrations/0089_v7_findability_serving_policies.sql','utf8'));
  const before=(await query(`SELECT p.status,p.active_snapshot_id,s.lifecycle_status FROM draft_run_environment_policy p
    JOIN corpus_source_snapshots s ON s.source_snapshot_id=p.active_snapshot_id WHERE p.set_id=$1 AND s.corpus_version=$2`,[set,V6_CORPUS_VERSION])).rows[0];
  assert.ok(before&&before.status==='Live','fixture set is Live on v10');
  const target=v7SnapshotId(V7,before.active_snapshot_id);
  // As the stage does: the v10 baseline row carried to the v7 version first.
  await query(`INSERT INTO corpus_set_versions(set_id,corpus_version,manifest)
    SELECT set_id,$2,manifest-'full_import' FROM corpus_set_versions WHERE set_id=$1 AND corpus_version=$3`,[set,V7,V6_CORPUS_VERSION]);
  await query(`INSERT INTO corpus_source_snapshots(source_snapshot_id,set_id,event_type,corpus_version,schema_version,draft_sha256,game_sha256,
      importer_identity,model_identity,manifest,lifecycle_status)
    SELECT $1,set_id,event_type,$3,'premier-modern-skill-buckets-v1',draft_sha256,game_sha256,importer_identity,$4,
      manifest||jsonb_build_object('v7_parent_snapshot_id',source_snapshot_id),'Candidate'
    FROM corpus_source_snapshots WHERE source_snapshot_id=$2`,[target,before.active_snapshot_id,V7,MODEL]);

  // Constraints: a v7 parent puzzle must carry the v7 model.
  const stored=(await query('SELECT payload,source_draft_hash,pick_number FROM draft_run_verified_puzzles WHERE set_id=$1 AND corpus_version=$2 AND pick_number BETWEEN 2 AND 7 ORDER BY puzzle_id LIMIT 1',[set,V6_CORPUS_VERSION])).rows[0];
  const base=typeof stored.payload==='string'?JSON.parse(stored.payload):stored.payload;
  const premier={...base,puzzle_id:v7PuzzleId(V7,base.puzzle_id),corpus_version:V7,model_version:MODEL};
  const premierArgs=p=>[p.puzzle_id,set,stored.source_draft_hash,V7,stored.pick_number,p.candidates.length,JSON.stringify(p)];
  await refused(insertPuzzle,premierArgs({...premier,model_version:V6_CONTEXT_MODEL_VERSION}),/draft_run_v7_model_identity/,'v7 parent with another model');
  await query(insertPuzzle,premierArgs(premier));checks++;

  // Constraints: a v7 component exists only under the v7 parent with the v7 model.
  const componentManifest=JSON.stringify({id:set,component_version:COMPONENT,model_version:MODEL,parent_corpus_version:V7});
  await query('INSERT INTO corpus_set_versions(set_id,corpus_version,manifest) VALUES($1,$2,$3::jsonb)',[set,COMPONENT,componentManifest]);
  const addComponent="INSERT INTO corpus_components(set_id,parent_version,component_version,event_type,model_version) VALUES($1,$2,$3,'TradDraft',$4)";
  await refused(addComponent,[set,V6_CORPUS_VERSION,COMPONENT,MODEL],/corpus_components_version_model_check/,'v7 component under the v10 parent');
  await refused(addComponent,[set,V7,COMPONENT,V7_RELEASE.parentVersion],/corpus_components_model_version_check/,'v7 component with a non-model version');
  await query(addComponent,[set,V7,COMPONENT,MODEL]);checks++;

  // Constraints: a v7 Traditional puzzle needs the v7 model, the v7 parent and its window.
  const trad={...base,puzzle_id:v7PuzzleId(COMPONENT,'fixture-traditional'),corpus_version:COMPONENT,model_version:MODEL,parent_corpus_version:V7,
    source_event_type:'TradDraft',event_match_wins:3,event_match_losses:0,model_source_event:'PremierDraft',skill_evidence:'win_rate_bucket',
    player_win_rate_bucket:.7,player_games_lower_bound:150};
  const tradArgs=p=>[p.puzzle_id,set,'e'.repeat(32),COMPONENT,p.pick_number,p.candidates.length,JSON.stringify(p)];
  await refused(insertPuzzle,tradArgs({...trad,parent_corpus_version:V6_CORPUS_VERSION}),/draft_run_source_evidence_required/,'v7 Traditional under v10');
  await refused(insertPuzzle,tradArgs({...trad,model_version:V6_CONTEXT_MODEL_VERSION}),/draft_run_source_evidence_required/,'v7 Traditional with the v6 model');
  const late=Array.from({length:8},(_,i)=>({id:'late-'+i,name:'Late '+i}));
  await refused(insertPuzzle,tradArgs({...trad,pick_number:9,prior_picks:late}),/draft_run_source_evidence_required/,'outside the Traditional window');
  await query(insertPuzzle,tradArgs(trad));checks++;
  const findability=(await query('SELECT findability FROM draft_run_puzzle_ratings WHERE puzzle_id=$1',[trad.puzzle_id])).rows[0]?.findability;
  assert.equal(findability,trad.candidates.find(c=>c.id===trad.historical_pick_id).model_probability,'the rating trigger stores findability');checks++;

  const mapping=JSON.stringify([{set_id:set,previous_snapshot_id:before.active_snapshot_id,target_snapshot_id:target}]);
  const identity=JSON.stringify({run_id:'fixture'});
  // Without a fresh ready health check on the target, nothing moves.
  let result=(await query(ACTIVATE_SQL,[mapping,V6_CORPUS_VERSION,V7,CORPUS_GATE_VERSION,1,'fixture',identity])).rows[0];
  assert.equal(Number(result.changed),0,'activation requires current health evidence');checks++;
  await query(`INSERT INTO corpus_health_checks(set_id,corpus_version,manifest_hash,gate_version,ready,report,source_snapshot_id)
    SELECT set_id,corpus_version,md5(manifest::text),$2,true,'{}'::jsonb,source_snapshot_id FROM corpus_source_snapshots WHERE source_snapshot_id=$1`,
    [target,CORPUS_GATE_VERSION]);
  // A wrong expected count also refuses the whole swap.
  result=(await query(ACTIVATE_SQL,[mapping,V6_CORPUS_VERSION,V7,CORPUS_GATE_VERSION,2,'fixture',identity])).rows[0];
  assert.equal(Number(result.changed),0,'partial activation is refused');checks++;
  result=(await query(ACTIVATE_SQL,[mapping,V6_CORPUS_VERSION,V7,CORPUS_GATE_VERSION,1,'fixture',identity])).rows[0];
  assert.deepEqual([result.changed,result.promoted,result.superseded,result.audited].map(Number),[1,1,1,1]);checks++;
  const active=(await query(`SELECT p.active_snapshot_id,s.lifecycle_status,(SELECT lifecycle_status FROM corpus_source_snapshots WHERE source_snapshot_id=$2) old
    FROM draft_run_environment_policy p JOIN corpus_source_snapshots s ON s.source_snapshot_id=p.active_snapshot_id WHERE p.set_id=$1`,[set,before.active_snapshot_id])).rows[0];
  assert.deepEqual(active,{active_snapshot_id:target,lifecycle_status:'Approved',old:'Superseded'});checks++;

  // Serving under the v7 policy: the loader's interesting flag (declared rule)
  // and the findability policy decide, not the v6 shape gate.
  const {draftRun}=await declaredModules();
  const row=servingPolicyRow(FINDABILITY_SERVING_POLICY_VERSION);
  await query(`INSERT INTO draft_run_serving_policies(policy_version,minimum_target_support_ratio,minimum_findability,minimum_candidates)
    VALUES($1,$2,$3,$4)`,[row.policy_version,row.minimum_target_support_ratio,row.minimum_findability,row.minimum_candidates]);
  const jPuzzle=(name,probs)=>{
    const payload={...premier,puzzle_id:v7PuzzleId(V7,'fixture-serving-'+name),source_snapshot_id:target,historical_pick_id:'j1',
      candidates:probs.map((q,i)=>({...base.candidates[i%base.candidates.length],id:'j'+i,name:'J card '+i,model_probability:q}))};
    return {name,payload,interesting:draftRun.interestingDraftRunPuzzle(payload)};
  };
  const served=[jPuzzle('leader-cap',[.8,.12,.05,.03]),jPuzzle('below-floor',[.85,.06,.05,.04]),jPuzzle('three-cards',[.5,.3,.2])];
  assert.deepEqual(served.map(s=>s.interesting),[true,true,false],'declared interesting: four-card minimum only');checks++;
  const insertServed=`INSERT INTO draft_run_verified_puzzles(puzzle_id,set_id,source_snapshot_id,source_draft_hash,corpus_version,pick_number,candidate_count,
      consensus_top_gap,support_entropy,interesting,payload) VALUES($1,$2,$3,$4,$5,$6,$7,0.1,0.8,$8,$9::jsonb)`;
  const servedArgs=(s,i)=>[s.payload.puzzle_id,set,target,String(i+1).repeat(32),V7,stored.pick_number,s.payload.candidates.length,s.interesting,JSON.stringify(s.payload)];
  for(const [i,s] of served.slice(0,2).entries())await query(insertServed,servedArgs(s,i));
  // The table also refuses fewer than four candidates, whatever the flag says.
  await refused(insertServed,servedArgs({...served[2],interesting:true},2),/candidate_count_check/,'three cards are refused at load');
  // Upgrade an already-staged parent and component using only stored values.
  const legacy=(await query('SELECT * FROM draft_run_puzzle_ratings WHERE puzzle_id=$1',[trad.puzzle_id])).rows[0];
  await query(fs.readFileSync('migrations/0090_v7_difficulty_quantiles.sql','utf8'));
  const policy=JSON.stringify(difficultyPolicy);
  assert.equal((await query('SELECT pack1_prepare_v7_difficulty($1,$2::jsonb) inserted',[set,policy])).rows[0].inserted,4);checks++;
  assert.equal((await query('SELECT pack1_prepare_v7_difficulty($1,$2::jsonb) inserted',[set,policy])).rows[0].inserted,0);checks++;
  await refused('SELECT pack1_prepare_v7_difficulty($1,$2::jsonb)',[set,JSON.stringify({...difficultyPolicy,hard_quantile:.81})],
    /Policy differs/,'pinned cuts and forecast are immutable');
  await refused('SELECT pack1_prepare_v7_difficulty($1,$2::jsonb)',['zz-none',JSON.stringify({...difficultyPolicy,version:'other'})],
    /Invalid v7 difficulty policy/,'only gameplay-risk-v1 is accepted');
  assert.deepEqual((await query('SELECT * FROM draft_run_puzzle_ratings WHERE puzzle_id=$1 AND difficulty_version=$2',
    [trad.puzzle_id,DRAFT_RUN_DIFFICULTY_VERSION])).rows[0],legacy);checks++;
  const derived=(await query('SELECT findability,band FROM draft_run_puzzle_ratings WHERE puzzle_id=$1 AND difficulty_version=$2',
    [trad.puzzle_id,V7_DIFFICULTY_VERSION])).rows[0];
  assert.equal(derived.findability,findability);checks++;
  // Four buckets from stored probabilities only, against fixed cuts (risks from
  // the fitted forecast: trap .593, normal .239, near-tie .128).
  await query(`INSERT INTO draft_run_v7_difficulty_cuts(set_id,difficulty_version,policy,hard_risk,easy_findability,eligible)
    VALUES('zz-a','gameplay-risk-v1',$1::jsonb,.3,.9,100),('zz-b','gameplay-risk-v1',$1::jsonb,.05,.9,100)`,[policy]);
  const pack=probs=>JSON.stringify({historical_pick_id:'c0',candidates:probs.map((q,i)=>({id:'c'+i,model_probability:q}))});
  const trophyAt=(probs,t)=>JSON.stringify({historical_pick_id:'c'+t,candidates:probs.map((q,i)=>({id:'c'+i,model_probability:q}))});
  const rate=async(payload,cut)=>Number((await query('SELECT pack1_v7_difficulty_rating($1::jsonb,$2) r',[payload,cut])).rows[0].r);
  const {difficultySlot}=await import('../draft-run-difficulty.mjs');
  const slotOf=async(payload,cut)=>difficultySlot(await rate(payload,cut),V7_DIFFICULTY_VERSION);
  assert.equal(await rate(pack([.95,.02,.02,.01]),'zz-a'),25,'obvious trophy: Easy');checks++;
  assert.equal(await rate(pack([.45,.1,.1,.1,.1,.15]),'zz-a'),88,'costly temptations: Hard');checks++;
  assert.equal(await slotOf(pack([.6,.25,.1,.05]),'zz-a'),'medium-normal');checks++;
  assert.equal(await slotOf(trophyAt([.33,.31,.30,.06],2),'zz-a'),'medium-split');checks++;
  assert.equal(await slotOf(trophyAt([.33,.31,.30,.06],2),'zz-b'),'medium-split','a forgiving near-tie is never Hard');checks++;
  assert.equal(await slotOf(pack([.4,.2,.2,.2]),'zz-b'),'medium-normal','no card below 50: no risk, never Hard');checks++;
  assert.equal(await slotOf(pack([.45,.1,.1,.1,.1,.15]),'zz-b'),'hard');checks++;
  // Actual SQL gate parity at every inclusive boundary (regular and Cube);
  // no rating or payload writes are needed for these synthetic cases.
  for(const set_id of ['fra','powered-cube'])for(const [slot,band,rating,grades,expected] of [
    ['medium-normal','medium',70,[100,30,1,0],true],
    ['medium-normal','medium',70,[100,80,1,0],true],
    ['medium-normal','medium',70,[100,29,1,0],false],
    ['medium-normal','medium',70,[100,81,1,0],false],
    ['hard','hard',82,[100,20,70,0],true],
    ['hard','hard',82,[100,19,70,0],false],
    ['hard','hard',82,[100,20,71,0],false],
    ['hard','hard',82,[100,20,20,0],true],
    ['hard','hard',82,[100,95,95,0],false],
    ['medium-split','medium',57,[100,95,95,0],true],
    ['easy','easy',30,[100,1,1,0],true],
  ]) {
    const payload={set_id,historical_pick_id:'c0',candidates:grades.map((g,i)=>({
      id:'c'+i,model_probability:i===0?1:(g/95)**mapBTau(set_id)
    }))};
    const actual=(await query(`SELECT ${dailyGradeGateSql()} passes
      FROM (SELECT $1::text set_id,$2::jsonb payload) p CROSS JOIN (SELECT $3::text band,$4::int rating) r`,
      [set_id,JSON.stringify(payload),band,rating])).rows[0].passes;
    assert.equal(actual,expected,'SQL exact grade boundary');checks++;
    assert.equal(actual,dailyGradeGatePasses(payload,slot),'SQL/server award parity');checks++;
  }
  const key=(await query('SELECT pack1_register_readiness_key($1,$2,$3,$4) id',
    [V7,V7_DIFFICULTY_VERSION,FINDABILITY_SERVING_POLICY_VERSION,'serving-cache-v1'])).rows[0].id;
  assert.ok(key!=null);checks++;
  await query('UPDATE draft_run_serving_revision SET revision=revision+1 WHERE singleton');
  const snapshotId=(await query("SELECT pack1_build_serving_snapshot($1,$2,$3)->>'id' id",[V7,V7_DIFFICULTY_VERSION,FINDABILITY_SERVING_POLICY_VERSION])).rows[0].id;
  const inventory=new Set((await query('SELECT puzzle_id FROM draft_run_serving_inventory WHERE snapshot_id=$1::bigint',[snapshotId])).rows.map(r=>r.puzzle_id));
  assert.deepEqual(served.map(s=>inventory.has(s.payload.puzzle_id)),[true,false,false],'served: leader cap only; excluded: below floor (and three cards, never stored)');checks++;
  assert.equal((await query('SELECT pack1_serving_snapshot_matches_current($1,$2,$3,$4::bigint) ok',[V7,V7_DIFFICULTY_VERSION,FINDABILITY_SERVING_POLICY_VERSION,snapshotId])).rows[0].ok,true);checks++;

  // As publication does once the environment is Live: the v7 component goes Live.
  await query("UPDATE corpus_components SET status='Live' WHERE set_id=$1 AND component_version=$2 AND parent_version=$3",[set,COMPONENT,V7]);
  const v6Live=(await query("SELECT count(*)::int n FROM corpus_components WHERE parent_version=$1 AND status='Live'",[V6_CORPUS_VERSION])).rows[0].n;
  result=(await query(ROLLBACK_SQL,[mapping,V6_CORPUS_VERSION,V7,1,'fixture',identity])).rows[0];
  assert.deepEqual([result.changed,result.restored,result.staged,result.components_paused,result.audited].map(Number),[1,1,1,1,1]);checks++;
  const restored=(await query(`SELECT p.active_snapshot_id,s.lifecycle_status,(SELECT lifecycle_status FROM corpus_source_snapshots WHERE source_snapshot_id=$2) v7
    FROM draft_run_environment_policy p JOIN corpus_source_snapshots s ON s.source_snapshot_id=p.active_snapshot_id WHERE p.set_id=$1`,[set,target])).rows[0];
  assert.deepEqual(restored,{active_snapshot_id:before.active_snapshot_id,lifecycle_status:'Approved',v7:'Candidate'});checks++;
  assert.equal((await query('SELECT status FROM corpus_components WHERE set_id=$1 AND component_version=$2',[set,COMPONENT])).rows[0].status,'Candidate');checks++;
  assert.equal((await query("SELECT count(*)::int n FROM corpus_components WHERE parent_version=$1 AND status='Live'",[V6_CORPUS_VERSION])).rows[0].n,v6Live,
    'v6 components under v10 are untouched');checks++;
  console.log(`PASS: v7 constraints, activation and rollback (components included) on the PostgreSQL fixture, ${checks} checks.`);
} finally {
  await query('ROLLBACK').catch(()=>{});
  client.release();await pool.end();
}
