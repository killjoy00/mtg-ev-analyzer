import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fixturePool} from './support/postgres-fixture.mjs';
import {importComponents,validateComponents} from '../scripts/load-traditional-components.mjs';
import {verifyComponents} from '../scripts/verify-puzzle-components.mjs';
import {handleCorpusAdmin} from '../worker/corpus-admin.mjs';
import {awaitServingReadiness} from '../worker/corpus-readiness.mjs';
import {V6_PARENT_CORPUS_VERSION as previous,V6_CONTEXT_MODEL_VERSION as v6,
 V7_PARENT_CORPUS_VERSION as parent,V7_CONTEXT_MODEL_VERSION as v7} from '../corpus-components.mjs';
import policy from '../data/v7-difficulty-policy.json' with {type:'json'};

const prepared=await validateComponents(process.argv[2]);
const pool=fixturePool(), query=(sql,params=[])=>pool.query(sql,params);
const json=value=>JSON.stringify(value);
const id=value=>createHash('sha256').update(value).digest('hex');

async function seedParent(s) {
 const set=s.sid, old=id(set+'|fixture-v6'), next=id(set+'|fixture-v7');
 await query('INSERT INTO draft_run_verified_sets(set_id,corpus_version,manifest) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
  [set,parent,json({id:set,name:set.toUpperCase(),model_version:v7})]);
 await query(`INSERT INTO corpus_set_versions(set_id,corpus_version,manifest) VALUES($1,$2,$3)
  ON CONFLICT(set_id,corpus_version) DO UPDATE SET manifest=EXCLUDED.manifest`,[set,previous,json({full_import:{
  model_version:v6,input_signature:s.manifest.model_input_signature,
 }})]);
 await query(`INSERT INTO corpus_set_versions(set_id,corpus_version,manifest) VALUES($1,$2,'{}') ON CONFLICT DO NOTHING`,[set,parent]);
 for(const [snapshot,version,model,life,manifest] of [[old,previous,v6,'Superseded',{}],[next,parent,v7,'Approved',{v7_parent_snapshot_id:old}]]) {
  await query(`INSERT INTO corpus_source_snapshots(source_snapshot_id,set_id,event_type,corpus_version,schema_version,
   importer_identity,model_identity,manifest,lifecycle_status) VALUES($1,$2,'PremierDraft',$3,'historical-frozen','fixture',$4,$5,$6)`,
   [snapshot,set,version,model,json(manifest),life]);
 }
 await query(`INSERT INTO draft_run_environment_policy(set_id,regular_run,maximum_pick,daily_weight,selection_version,status,active_snapshot_id)
  VALUES($1,true,10,1,'first-pack-v2','Live',$2)
  ON CONFLICT(set_id) DO UPDATE SET status='Live',active_snapshot_id=EXCLUDED.active_snapshot_id`,[set,next]);
 // The disposable parent has no production artwork. Give each reviewed display
 // variant a Premier occurrence so the same-art check can exercise the import.
 // The separate development preflight compares against the actual Premier pool.
 const sample=s.puzzles[0],variants=new Map();
 for(const p of s.puzzles)for(const {model_probability,...card} of [...p.candidates,...p.prior_picks])variants.set(json(card),card);
 for(const [index,card] of [...variants.values()].entries()) {
  const pick=index%8+1;
  const leader=[.40,.55,.64][index%3];
  const candidates=[card,...sample.candidates.filter(c=>c.id!==card.id).slice(0,3)]
   .map((c,i)=>({...c,model_probability:i===0?leader:(1-leader)/3}));
  const prior_picks=Array.from({length:pick-1},(_,i)=>({id:'fixture-prior-'+i,name:'Fixture prior '+i}));
  const puzzle={...sample,puzzle_id:id(set+'|fixture-puzzle|'+index).slice(0,32),
   source_draft_hash:id(set+'|fixture-draft|'+index).slice(0,32),source_snapshot_id:undefined,corpus_version:parent,
   event_match_wins:7,event_match_losses:0,source_event_type:'PremierDraft',pick_number:pick,prior_picks,
   historical_pick_id:candidates[index%2].id,candidates};
  await query(`INSERT INTO draft_run_verified_puzzles(puzzle_id,set_id,source_snapshot_id,source_draft_hash,corpus_version,pick_number,
   candidate_count,consensus_top_gap,support_entropy,interesting,payload) VALUES($1,$2,$3,$4,$5,$6,$7,.2,.4,true,$8)`,
   [puzzle.puzzle_id,set,null,puzzle.source_draft_hash,parent,pick,puzzle.candidates.length,json(puzzle)]);
 }
 await query('SELECT pack1_prepare_v7_difficulty($1,$2::jsonb)',[set,json(policy)]);
}

async function preserved() {
 const result=(await query(`SELECT
   (SELECT md5(string_agg(puzzle_id||md5(payload::text),',' ORDER BY puzzle_id))
    FROM draft_run_verified_puzzles WHERE corpus_version=$1) AS premier,
   (SELECT md5(string_agg(d::text,',' ORDER BY day,environment)) FROM draft_run_schedules d) AS dailies`,[parent])).rows[0];
 return result;
}

try {
 for(const s of prepared)await seedParent(s);
 const before=await preserved();
 for(let attempt=0;attempt<2;attempt++) {
  await importComponents(query,prepared);
  await verifyComponents(query,prepared,'Candidate');
 }
 for(const s of prepared) {
  const component=s.manifest.component_version;
  const path='/v1/admin/corpus/'+s.sid+'/components/'+component+'/status';
  const result=await handleCorpusAdmin(new Request('https://packone.pro'+path,{method:'POST'}),query,async()=>({
   oldStatus:'Candidate',status:'Live',corpusVersion:parent,reason:'Disposable fixture publication',
  }),null,{provider:'github_actions',run_id:'fixture'});
  const readiness=result.ok?result.readiness:await awaitServingReadiness(query,{operationId:result.readiness?.operation_id??null,deadlineMs:180000});
  assert.ok(readiness.ready,`${s.sid}: fixture serving readiness ${readiness.state}: ${readiness.last_error?.message??readiness.message??'no diagnostic'}`);
 }
 await verifyComponents(query,prepared,'Live');
 assert.deepEqual(await preserved(),before,'Fixture changed existing Premier puzzles or Dailies');
 console.log('Verified staging, idempotent retry, publication and serving scope for all five sealed candidates.');
} finally {
 await pool.end();
}
