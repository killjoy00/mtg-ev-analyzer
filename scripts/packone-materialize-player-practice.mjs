#!/usr/bin/env node
// #2018 offline producer; reuse the standard serving snapshot and immutable
// coefficients. No request-time inference, no schedule or legacy-rating writes.
import {gameDateKey,nextGameDateBoundary} from '../game-date.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {loadPracticeContext,practiceBatchKeys,loadPracticeRatingScope} from '../worker/player-practice-cache.mjs';
import {PLAYER_PRACTICE_DIFFICULTY_VERSION} from '../worker/player-practice-difficulty.mjs';
import {inventoryChoiceSQL} from './packone-player-difficulty-env-inventory.mjs';
const envs=['mixed','latest','powered-cube'];
// The CLI always prepares and verifies all environments. A bounded
// programmatic scope lets recurring isolated tests exercise the real writer
// without rebuilding the entire production-sized prediction corpus.
function checkedEnvironments(environments){
 if(!Array.isArray(environments)||!environments.length||new Set(environments).size!==environments.length||environments.some(e=>!envs.includes(e)))throw Error('Invalid Practice preparation scope');
 return environments;
}
export async function preparePracticeContext(query,{day,corpusVersion}){
 try{return await loadPracticeContext(query,{day,corpusVersion});}
 catch(error){
  if(error?.playerDailyReason!=='serving_snapshot_unavailable')throw error;
  // The offline producer may build/reuse the standard snapshot after an
  // import or eligibility change. The request path must never build it.
  await query('SELECT pack1_build_serving_snapshot($1,$2,$3)',[corpusVersion,DRAFT_RUN_DIFFICULTY_VERSION,SERVING_POLICY_VERSION]);
  return loadPracticeContext(query,{day,corpusVersion});
 }
}
const expectedSQL=`SELECT count(*)::int n FROM draft_run_serving_inventory
 WHERE snapshot_id=$1::bigint AND set_id=$2 AND pick_number BETWEEN CASE WHEN set_id='powered-cube' THEN 2 ELSE 1 END AND CASE WHEN set_id='powered-cube' THEN 11 ELSE 10 END`;
function parameters(ctx,environment,k){return [ctx.snapshotId,environment,k.set_id,PLAYER_PRACTICE_DIFFICULTY_VERSION,ctx.modelHash,k.feature_hash];}
const keySQL='snapshot_id=$1::bigint AND environment=$2 AND set_id=$3 AND difficulty_version=$4 AND model_hash=$5 AND feature_hash=$6';
async function expectedCount(query,ctx,setId){
 const n=Number((await query(expectedSQL,[ctx.snapshotId,setId])).rows[0]?.n);
 if(!Number.isSafeInteger(n)||n<=0)throw Error('Empty Practice inventory');
 return n;
}
async function assertBatch(query,ctx,environment,k,expected){
 const row=(await query(`SELECT b.id::text,b.row_count,b.completed_at,b.serving_revision::text,
 (SELECT count(*)::int FROM draft_run_player_practice_predictions p WHERE p.batch_id=b.id) actual
 FROM draft_run_player_practice_batches b WHERE ${keySQL}`,parameters(ctx,environment,k))).rows[0];
 if(!row?.completed_at||row.serving_revision!==ctx.servingRevision||Number(row.row_count)!==expected||Number(row.actual)!==expected)
  throw Error('Practice batch is incomplete');
 return row.id;
}
export async function materializePracticeDay(client,day,{corpusVersion=DRAFT_RUN_CORPUS_VERSION,environments=envs}={}){
 const requested=checkedEnvironments(environments),query=(...a)=>client.query(...a),ctx=await preparePracticeContext(query,{day,corpusVersion}),results=[];
 for(const environment of requested)for(const k of ctx.sets[environment].length?practiceBatchKeys(ctx,environment):[]){
  const params=parameters(ctx,environment,k),setId=k.set_id;
  await query('BEGIN');
  try{
   const expected=await expectedCount(query,ctx,setId);
   const batch=(await query(`INSERT INTO draft_run_player_practice_batches(snapshot_id,environment,set_id,difficulty_version,model_hash,feature_hash,serving_revision,created_for_day,calendar_hash)
   VALUES($1::bigint,$2,$3,$4,$5,$6,$7::bigint,$8::date,$9)
   ON CONFLICT(snapshot_id,environment,set_id,difficulty_version,model_hash,feature_hash) DO NOTHING RETURNING id::text`,
   [...params,ctx.servingRevision,ctx.day,ctx.calendarHash])).rows[0];
   if(!batch){
    await assertBatch(query,ctx,environment,k,expected);
    await query('COMMIT');results.push({environment,setId,rows:expected,reused:true});continue;
   }
   const snap=Number(ctx.snapshotId);
   if(!Number.isSafeInteger(snap))throw Error('Invalid Practice snapshot');
   const sql=inventoryChoiceSQL(ctx.fit,[setId],snap,null,{latestSet:ctx.sets.latest[0],recency:ctx,materializeEnvironment:environment,practiceOnly:true});
   const inserted=await query(`INSERT INTO draft_run_player_practice_predictions(batch_id,puzzle_id,round,slot,trophy,score)
    SELECT $1::bigint,puzzle_id,round,slot,trophy,score FROM (${sql}) p`,[batch.id]);
   if(inserted.rowCount!==expected)throw Error('Practice prediction coverage mismatch');
   const current=await loadPracticeContext(query,{day,corpusVersion});
   if(current.snapshotId!==ctx.snapshotId||current.servingRevision!==ctx.servingRevision||current.calendarHash!==ctx.calendarHash||
      current.modelHash!==ctx.modelHash||JSON.stringify(current.sets)!==JSON.stringify(ctx.sets))throw Error('Practice inventory changed during preparation');
   const done=await query(`UPDATE draft_run_player_practice_batches SET row_count=$2,completed_at=now() WHERE id=$1::bigint
    AND EXISTS(SELECT 1 FROM draft_run_serving_revision WHERE singleton AND revision=$3::bigint FOR SHARE)`,[batch.id,expected,ctx.servingRevision]);
   if(done.rowCount!==1)throw Error('Practice serving revision changed');
   await query('COMMIT');results.push({environment,setId,rows:expected,reused:false});
  }catch(error){await query('ROLLBACK');throw error;}
 }
 return {day,results};
}
export async function verifyPracticeDay(client,day,{corpusVersion=DRAFT_RUN_CORPUS_VERSION,environments=envs}={}){
 const requested=checkedEnvironments(environments),query=(...a)=>client.query(...a),results=[];
 await query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try{
  const ctx=await loadPracticeContext(query,{day,corpusVersion});
  for(const environment of requested){
   if(!ctx.sets[environment].length)continue;
   const scope=await loadPracticeRatingScope(query,ctx,environment);
   for(const k of practiceBatchKeys(ctx,environment)){
    const expected=await expectedCount(query,ctx,k.set_id);
    const batchId=await assertBatch(query,ctx,environment,k,expected);
    // Exact membership, not just cardinality. Missing/unexpected rows fail.
    const row=(await query(`SELECT NOT EXISTS(
       SELECT i.puzzle_id FROM draft_run_serving_inventory i WHERE i.snapshot_id=$1::bigint AND i.set_id=$2 AND i.pick_number BETWEEN CASE WHEN i.set_id='powered-cube' THEN 2 ELSE 1 END AND CASE WHEN i.set_id='powered-cube' THEN 11 ELSE 10 END
       EXCEPT SELECT p.puzzle_id FROM draft_run_player_practice_predictions p WHERE p.batch_id=$3::bigint
     ) exact`,[ctx.snapshotId,k.set_id,batchId])).rows[0];
    if(row?.exact!==true||!scope.batches.some(b=>b.batch_id===batchId))throw Error('Practice batch membership mismatch');
    results.push({environment,setId:k.set_id,rows:expected});
   }
  }
  await query('COMMIT');return {day,verified:true,results};
 }catch(error){await query('ROLLBACK');throw error;}
}
export function practiceRefreshDays(now=new Date()){return [gameDateKey(now),gameDateKey(nextGameDateBoundary(now))];}
// Preserve the two currently required feature keys, including reused old
// clamped/Cube batches, and a two-day grace period for in-flight requests.
// Served session receipts are independent of the prediction cache.
export async function prunePracticeCache(client,days,{corpusVersion=DRAFT_RUN_CORPUS_VERSION}={}){
 const query=(...a)=>client.query(...a);
 await query('BEGIN');
 try{
  const contexts=[];
  for(const day of days)contexts.push(await loadPracticeContext(query,{day,corpusVersion}));
  const ctx=contexts[0];
  if(contexts.some(c=>c.snapshotId!==ctx.snapshotId||c.servingRevision!==ctx.servingRevision))throw Error('Practice snapshot changed during retention');
  const keep=new Set();
  for(const c of contexts)for(const environment of envs){
   if(!c.sets[environment].length)continue;
   for(const b of (await loadPracticeRatingScope(query,c,environment)).batches)keep.add(b.batch_id);
  }
  const lock=await query('SELECT revision FROM draft_run_serving_revision WHERE singleton AND revision=$1::bigint FOR SHARE',[ctx.servingRevision]);
  if(lock.rowCount!==1||!keep.size)throw Error('Practice retention scope unavailable');
  const removed=await query(`DELETE FROM draft_run_player_practice_batches
   WHERE snapshot_id=$1::bigint AND serving_revision=$2::bigint
   AND created_for_day<$3::date-2 AND NOT(id=ANY($4::bigint[]))`,[ctx.snapshotId,ctx.servingRevision,days[0],[...keep]]);
  await query('COMMIT');return {pruned_batches:removed.rowCount};
 }catch(error){await query('ROLLBACK');throw error;}
}
export async function refreshPractice(client,now=new Date(),options={}){
 if(options.environments)throw Error('Practice refresh must prepare every environment before retention');
 const days=practiceRefreshDays(now),results=[];
 for(const day of days)results.push(await materializePracticeDay(client,day,options));
 return {days:results,retention:await prunePracticeCache(client,days,options)};
}
export async function verifyPractice(client,now=new Date(),options={}){
 const results=[];for(const day of practiceRefreshDays(now))results.push(await verifyPracticeDay(client,day,options));return results;
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 const verify=process.argv[2]==='--verify';
 if(process.env.PACK1_PLAYER_PRACTICE_PRECOMPUTE!=='1'||!process.env.DATABASE_URL||!['--refresh','--verify'].includes(process.argv[2]))
  throw Error('Explicit reviewed Practice preparation and private connection required');
 const {Client}=await import('pg');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:600000});
 try{await client.connect();console.log(JSON.stringify(await (verify?verifyPractice:refreshPractice)(client),null,2));}
 catch(error){console.error(JSON.stringify({event:'practice_prediction_precompute_failed',reason:/^[0-9A-Z]{5}$/.test(error?.code||'')?error.code:'precompute_failed'}));process.exitCode=1;}
 finally{await client.end();}
}
