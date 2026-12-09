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
// All producer entrypoints share a database-scoped session advisory lock.
const preparationLock=[2018,71207];
export const practiceConnectionOptions=connectionString=>({
 connectionString,connectionTimeoutMillis:30000,statement_timeout:600000,
 query_timeout:630000,keepAlive:true,keepAliveInitialDelayMillis:10000,
});
const connectionFailure=error=>error?.message==='Query read timeout'||['ECONNRESET','ETIMEDOUT','EPIPE','57P01','57P02','57P03','08000','08003','08006'].includes(error?.code);
async function rollback(query,error){if(!connectionFailure(error))await query('ROLLBACK');}
const preparationFailure=reason=>Object.assign(Error('Practice preparation '+reason),{practiceFailure:reason});
async function currentRevision(query){
 const revision=String((await query('SELECT revision::text FROM draft_run_serving_revision WHERE singleton')).rows[0]?.revision);
 if(!/^\d+$/.test(revision))throw preparationFailure('revision_unavailable');
 return revision;
}
export async function requirePracticeRevision(query,revision,{lock=false}={}){
 const result=await query('SELECT revision::text FROM draft_run_serving_revision WHERE singleton AND revision=$1::bigint'+(lock?' FOR SHARE':''),[revision]);
 if(result.rows[0]?.revision!==revision)throw preparationFailure('revision_changed');
}
// Only classify a failed operation as a revision interruption when an
// independent read after rollback confirms it. Never query a dead connection.
export async function classifyPracticeFailure(query,revision,error){
 if(error?.practiceFailure==='revision_changed'||connectionFailure(error))return error;
 try{if(await currentRevision(query)!==revision)return preparationFailure('revision_changed');}catch{}
 return error;
}
export function practicePreparationFailureReason(error){
 const known=['lock_busy','revision_changed','revision_unavailable','revision_key_conflict','batch_missing','batch_incomplete','coverage_mismatch','context_changed','membership_mismatch','day_changed'];
 return connectionFailure(error)?'connection_unavailable':known.includes(error?.practiceFailure)?error.practiceFailure:/^[0-9A-Z]{5}$/.test(error?.code||'')?error.code:'precompute_failed';
}
export async function withPracticePreparationLock(client,work,{waitMs=300000,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),now=Date.now,log=()=>{}}={}){
 if(!Number.isSafeInteger(waitMs)||waitMs<0||waitMs>300000)throw Error('Invalid Practice preparation lock deadline');
 const deadline=now()+waitMs;let failedConnection=false;
 do{
  const result=await client.query('SELECT pg_try_advisory_lock($1::int,$2::int) locked',preparationLock);
  if(result.rows[0]?.locked===true)break;
  if(now()>=deadline)throw Object.assign(Error('Practice preparation lock busy'),{practiceFailure:'lock_busy'});
  await sleep(Math.min(5000,Math.max(0,deadline-now())));
 }while(true);
 try{
  log({event:'practice_preparation',stage:'lock_acquired'});
  return await work();
 }catch(error){failedConnection=connectionFailure(error);throw error;}
 finally{
  // Do not queue more commands on a timed-out connection. The CLI closes
  // it and PostgreSQL releases session locks on disconnect.
  if(!failedConnection){
   const result=await client.query('SELECT pg_advisory_unlock($1::int,$2::int) unlocked',preparationLock);
   if(result.rows[0]?.unlocked!==true)throw Error('Practice preparation lock lost');
  }
 }
}
export const preparationDurationClass=ms=>ms<5*60000?'under_5m':ms<15*60000?'5_to_15m':ms<30*60000?'15_to_30m':'over_30m';
// The CLI always prepares and verifies all environments. A bounded
// programmatic scope lets recurring isolated tests exercise the real writer
// without rebuilding the entire production-sized prediction corpus.
function checkedEnvironments(environments){
 if(!Array.isArray(environments)||!environments.length||new Set(environments).size!==environments.length||environments.some(e=>!envs.includes(e)))throw Error('Invalid Practice preparation scope');
 return environments;
}
export async function preparePracticeContext(query,{day,corpusVersion,expectedRevision=null}){
 const revision=expectedRevision??await currentRevision(query);
 let ctx;
 try{ctx=await loadPracticeContext(query,{day,corpusVersion});}
 catch(error){
  if(error?.playerDailyReason!=='serving_snapshot_unavailable')throw error;
  // A superseded producer must not start the expensive offline rebuild
  // after discovering that its pinned generation is no longer available.
  // The standard builder independently detects changes during its build.
  await requirePracticeRevision(query,revision);
  await query('SELECT pack1_build_serving_snapshot($1,$2,$3)',[corpusVersion,DRAFT_RUN_DIFFICULTY_VERSION,SERVING_POLICY_VERSION]);
  await requirePracticeRevision(query,revision);
  ctx=await loadPracticeContext(query,{day,corpusVersion});
 }
 if(ctx.servingRevision!==revision)throw preparationFailure('revision_changed');
 return ctx;
}
const expectedSQL=`SELECT count(*)::int n FROM draft_run_serving_inventory
 WHERE snapshot_id=$1::bigint AND set_id=$2 AND pick_number BETWEEN CASE WHEN set_id='powered-cube' THEN 2 ELSE 1 END AND CASE WHEN set_id='powered-cube' THEN 11 ELSE 10 END`;
function parameters(ctx,environment,k){return [ctx.snapshotId,environment,k.set_id,PLAYER_PRACTICE_DIFFICULTY_VERSION,ctx.modelHash,k.feature_hash,ctx.servingRevision];}
const baseKeySQL='snapshot_id=$1::bigint AND environment=$2 AND set_id=$3 AND difficulty_version=$4 AND model_hash=$5 AND feature_hash=$6';
const keySQL=baseKeySQL+' AND serving_revision=$7::bigint';
// No explicit conflict target: this producer remains compatible with the old
// schema until the separately reviewed owner-gated identity migration runs.
// A conflict must still resolve to the exact revision, not an obsolete batch.
export async function insertPracticeBatch(query,ctx,environment,k){
 return (await query(`INSERT INTO draft_run_player_practice_batches(snapshot_id,environment,set_id,difficulty_version,model_hash,feature_hash,serving_revision,created_for_day,calendar_hash)
  VALUES($1::bigint,$2,$3,$4,$5,$6,$7::bigint,$8::date,$9)
  ON CONFLICT DO NOTHING RETURNING id::text`,[...parameters(ctx,environment,k),ctx.day,ctx.calendarHash])).rows[0]||null;
}
async function expectedCount(query,ctx,setId){
 const n=Number((await query(expectedSQL,[ctx.snapshotId,setId])).rows[0]?.n);
 if(!Number.isSafeInteger(n)||n<=0)throw Error('Empty Practice inventory');
 return n;
}
async function assertBatch(query,ctx,environment,k,expected){
 const row=(await query(`SELECT b.id::text,b.row_count,b.completed_at,b.serving_revision::text,
 (SELECT count(*)::int FROM draft_run_player_practice_predictions p WHERE p.batch_id=b.id) actual
 FROM draft_run_player_practice_batches b WHERE ${keySQL}`,parameters(ctx,environment,k))).rows[0];
 if(!row)throw preparationFailure('batch_missing');
 if(!row.completed_at||row.serving_revision!==ctx.servingRevision||Number(row.row_count)!==expected||Number(row.actual)!==expected)
  throw preparationFailure('batch_incomplete');
 return row.id;
}
export async function materializePracticeDay(client,day,{corpusVersion=DRAFT_RUN_CORPUS_VERSION,environments=envs,onProgress=()=>{},expectedRevision=null}={}){
 const requested=checkedEnvironments(environments),query=(...a)=>client.query(...a),results=[];
 const revision=expectedRevision??await currentRevision(query);
 let ctx;
 try{
  await requirePracticeRevision(query,revision);
  ctx=await preparePracticeContext(query,{day,corpusVersion,expectedRevision:revision});
  if(ctx.servingRevision!==revision)throw preparationFailure('revision_changed');
 }catch(error){throw await classifyPracticeFailure(query,revision,error);}
 for(const environment of requested)for(const k of ctx.sets[environment].length?practiceBatchKeys(ctx,environment):[]){
  const setId=k.set_id;
  onProgress({event:'practice_preparation',stage:'batch_started',environment,setId});
  await query('BEGIN');
  try{
   await requirePracticeRevision(query,revision);
   const expected=await expectedCount(query,ctx,setId);
   const batch=await insertPracticeBatch(query,ctx,environment,k);
   if(!batch){
    try{await assertBatch(query,ctx,environment,k,expected);}
    catch(error){
     if(error?.practiceFailure==='batch_missing'&&(await query(`SELECT 1 FROM draft_run_player_practice_batches WHERE ${baseKeySQL} AND serving_revision<>$7::bigint LIMIT 1`,parameters(ctx,environment,k))).rows.length)
      throw preparationFailure('revision_key_conflict');
     throw error;
    }
    await requirePracticeRevision(query,revision,{lock:true});
    await query('COMMIT');results.push({environment,setId,rows:expected,reused:true});
    onProgress({event:'practice_preparation',stage:'batch_complete',environment,setId,reused:true});continue;
   }
   const snap=Number(ctx.snapshotId);
   if(!Number.isSafeInteger(snap))throw Error('Invalid Practice snapshot');
   const sql=inventoryChoiceSQL(ctx.fit,[setId],snap,null,{latestSet:ctx.sets.latest[0],recency:ctx,materializeEnvironment:environment,practiceOnly:true});
   const inserted=await query(`INSERT INTO draft_run_player_practice_predictions(batch_id,puzzle_id,round,slot,trophy,score)
    SELECT $1::bigint,puzzle_id,round,slot,trophy,score FROM (${sql}) p`,[batch.id]);
   if(inserted.rowCount!==expected)throw preparationFailure('coverage_mismatch');
   const current=await loadPracticeContext(query,{day,corpusVersion});
   if(current.servingRevision!==revision)throw preparationFailure('revision_changed');
   if(current.snapshotId!==ctx.snapshotId||current.calendarHash!==ctx.calendarHash||
      current.modelHash!==ctx.modelHash||JSON.stringify(current.sets)!==JSON.stringify(ctx.sets))throw preparationFailure('context_changed');
   const done=await query(`UPDATE draft_run_player_practice_batches SET row_count=$2,completed_at=now() WHERE id=$1::bigint
    AND EXISTS(SELECT 1 FROM draft_run_serving_revision WHERE singleton AND revision=$3::bigint FOR SHARE)`,[batch.id,expected,ctx.servingRevision]);
   if(done.rowCount!==1)throw preparationFailure('revision_changed');
   await query('COMMIT');results.push({environment,setId,rows:expected,reused:false});
   onProgress({event:'practice_preparation',stage:'batch_complete',environment,setId,reused:false});
  }catch(error){await rollback(query,error);throw await classifyPracticeFailure(query,revision,error);}
 }
 await requirePracticeRevision(query,revision);
 return {day,results};
}
export async function verifyPracticeDay(client,day,{corpusVersion=DRAFT_RUN_CORPUS_VERSION,environments=envs,expectedRevision=null}={}){
 const requested=checkedEnvironments(environments),query=(...a)=>client.query(...a),results=[];
 const revision=expectedRevision??await currentRevision(query);
 await requirePracticeRevision(query,revision);
 await query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try{
  const ctx=await loadPracticeContext(query,{day,corpusVersion});
  if(ctx.servingRevision!==revision)throw preparationFailure('revision_changed');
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
    if(row?.exact!==true||!scope.batches.some(b=>b.batch_id===batchId))throw preparationFailure('membership_mismatch');
    results.push({environment,setId:k.set_id,rows:expected});
   }
  }
  await query('COMMIT');
 }catch(error){await rollback(query,error);throw await classifyPracticeFailure(query,revision,error);}
 await requirePracticeRevision(query,revision);
 return {day,verified:true,results};
}
export function practiceRefreshDays(now=new Date()){return [gameDateKey(now),gameDateKey(nextGameDateBoundary(now))];}
// Preserve the two currently required feature keys, including reused old
// clamped/Cube batches, and a two-day grace period for in-flight requests.
// For carried snapshots, also wait two days from the current revision's
// creation before pruning prior revisions, even if their batches are older.
// Served session receipts are independent of the prediction cache.
export async function prunePracticeCache(client,days,{corpusVersion=DRAFT_RUN_CORPUS_VERSION,expectedRevision=null}={}){
 const query=(...a)=>client.query(...a),revision=expectedRevision??await currentRevision(query);
 await requirePracticeRevision(query,revision);
 await query('BEGIN');
 try{
  const contexts=[];
  for(const day of days)contexts.push(await loadPracticeContext(query,{day,corpusVersion}));
  const ctx=contexts[0];
  if(contexts.some(c=>c.servingRevision!==revision))throw preparationFailure('revision_changed');
  if(contexts.some(c=>c.snapshotId!==ctx.snapshotId))throw preparationFailure('context_changed');
  const keep=new Set();
  for(const c of contexts)for(const environment of envs){
   if(!c.sets[environment].length)continue;
   for(const b of (await loadPracticeRatingScope(query,c,environment)).batches)keep.add(b.batch_id);
  }
  const lock=await query('SELECT revision FROM draft_run_serving_revision WHERE singleton AND revision=$1::bigint FOR SHARE',[ctx.servingRevision]);
  if(lock.rowCount!==1)throw preparationFailure('revision_changed');
  if(!keep.size)throw Error('Practice retention scope unavailable');
  const removed=await query(`DELETE FROM draft_run_player_practice_batches
   WHERE snapshot_id=$1::bigint AND (serving_revision=$2::bigint OR
    (serving_revision<$2::bigint AND EXISTS(
      SELECT 1 FROM draft_run_readiness_jobs j WHERE j.cache_snapshot_id=$1::bigint
      AND j.revision=$2::bigint AND j.state='ready' AND j.created_at<=now()-interval '2 days')))
   AND created_for_day<$3::date-2 AND NOT(id=ANY($4::bigint[]))`,[ctx.snapshotId,ctx.servingRevision,days[0],[...keep]]);
  await query('COMMIT');return {pruned_batches:removed.rowCount};
 }catch(error){await rollback(query,error);throw await classifyPracticeFailure(query,revision,error);}
}
export async function refreshPractice(client,now=new Date(),options={}){
 if(options.environments)throw Error('Practice refresh must prepare every environment before retention');
 const days=practiceRefreshDays(now),results=[],query=(...a)=>client.query(...a);
 const expectedRevision=options.expectedRevision??await currentRevision(query);
 const scoped={...options,expectedRevision};
 for(const day of days)results.push(await materializePracticeDay(client,day,scoped));
 const retention=await prunePracticeCache(client,days,scoped);
 await requirePracticeRevision(query,expectedRevision);
 return {days:results,retention};
}
export async function verifyPractice(client,now=new Date(),options={}){
 const results=[],query=(...a)=>client.query(...a),expectedRevision=options.expectedRevision??await currentRevision(query);
 for(const day of practiceRefreshDays(now))results.push(await verifyPracticeDay(client,day,{...options,expectedRevision}));
 await requirePracticeRevision(query,expectedRevision);
 return results;
}
// Hold the session lock through exact verification, including a bounded
// date-boundary retry. Committed batches are reusable after interruption.
export async function prepareAndVerifyPractice(client,{clock=()=>new Date(),log=()=>{},waitMs=300000,corpusVersion=DRAFT_RUN_CORPUS_VERSION}={}){
 return withPracticePreparationLock(client,async()=>{
  const started=Date.now(),query=(...a)=>client.query(...a),expectedRevision=await currentRevision(query);
  for(let attempt=0;attempt<2;attempt++){
   const date=clock(),days=practiceRefreshDays(date);
   const refreshed=await refreshPractice(client,date,{corpusVersion,onProgress:log,expectedRevision});
   if(practiceRefreshDays(clock()).join(',')!==days.join(','))continue;
   const verified=await verifyPractice(client,date,{corpusVersion,expectedRevision});
   if(practiceRefreshDays(clock()).join(',')!==days.join(','))continue;
   log({event:'practice_preparation',stage:'coverage_verified',duration:preparationDurationClass(Date.now()-started)});
   return {refreshed,verified};
  }
  throw preparationFailure('day_changed');
 },{waitMs,log});
}
export function deferredRatingStatus(total,deferred){
 if(!Number.isSafeInteger(total)||!Number.isSafeInteger(deferred)||total<0||deferred<0||deferred>total)throw Error('Invalid Practice monitoring aggregate');
 if(total<20)return 'insufficient_volume';
 return deferred/total>=.10?'elevated_deferral':'normal';
}
export async function practiceDeferralStatus(query){
 const row=(await query(`SELECT count(*)::int total,
  count(*) FILTER(WHERE event_props->>'practice_rating_deferred'='true')::int deferred
  FROM analytics_events
  WHERE event_name='game_started' AND created_at>=now()-interval '1 hour'
  AND event_props->>'daily'='false' AND event_props->>'challenge'='false'
  AND (event_props->>'difficulty_version'='player-practice-v1' OR event_props->>'practice_rating_deferred'='true')`,[])).rows[0];
 return deferredRatingStatus(Number(row?.total),Number(row?.deferred));
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 const action=process.argv[2];
 if(process.env.PACK1_PLAYER_PRACTICE_PRECOMPUTE!=='1'||!process.env.DATABASE_URL||!['--prepare','--refresh','--verify','--monitor'].includes(action))
   throw Error('Explicit reviewed Practice preparation and private connection required');
 const {Client}=await import('pg');
 const client=new Client(practiceConnectionOptions(process.env.DATABASE_URL)),log=event=>console.log(JSON.stringify(event));
 try{
  await client.connect();
  if(action==='--prepare')await prepareAndVerifyPractice(client,{log});
  else if(action!=='--monitor')await withPracticePreparationLock(client,async()=>{
   const started=Date.now();
   if(action==='--verify')await verifyPractice(client);
   else await refreshPractice(client,new Date(),{onProgress:log});
   log({event:'practice_preparation',stage:action==='--verify'?'coverage_verified':'refresh_complete',duration:preparationDurationClass(Date.now()-started)});
  },{log});
  if(action==='--monitor'){
   const status=await practiceDeferralStatus((...a)=>client.query(...a));
   log({event:'practice_rating_monitor',status});
   if(status==='elevated_deferral')console.warn('::warning title=Practice ratings::Calibrated assignment fallback is elevated; inspect private telemetry.');
  }
 }
 catch(error){
  const reason=practicePreparationFailureReason(error);
  console.error(JSON.stringify({event:'practice_prediction_precompute_failed',reason}));process.exitCode=1;
 }
 finally{await client.end();}
}
