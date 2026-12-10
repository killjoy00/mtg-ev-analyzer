#!/usr/bin/env node
// #1986 Explicit precompute job. Never publishes a Daily or changes V7/Practice.
// One uncapped set/environment batch per transaction; the selector only reads
// fully committed batches for its month, model, calendar and serving revision.
// Every set a Daily could draw that day is prepared, so the month's batches
// serve every later Daily in the month with the same calendar and revision.
import {gameDateKey,nextGameDateBoundary} from '../game-date.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {liveRegularSets} from '../daily-selection.mjs';
import {loadLiveSetMetadata} from '../worker/draft-run-selection.mjs';
import {loadPlayerDailyContext,playerDailyBatchParams,PLAYER_DAILY_BATCH_MATCH,PLAYER_DAILY_BATCH_COMPLETENESS} from '../worker/player-daily-model.mjs';
import {inventoryChoiceSQL} from './packone-player-difficulty-env-inventory.mjs';
import {preparePlayerDaily,selectPreparedPlayerDaily,playerDailyReceipt,validatePlayerDailyReceipt} from '../worker/player-daily-live.mjs';
import {DAILY_CONTENT_VERSION,prepareContentDaily,selectContentDaily} from '../worker/player-daily-content-live.mjs';
import {dailyRepeatExclusion,loadRecentDailyDecisions,selectDailyWithoutRepeats} from '../worker/draft-run-daily.mjs';
import {DAILY_ENVIRONMENTS} from '../worker/daily-generation-results.mjs';
import {materializeDailyContent} from './packone-materialize-daily-content.mjs';

function predictionInventorySQL(ctx,setId,environment,latestSet){
 const snapshot=Number(ctx.snapshotId);
 if(!Number.isSafeInteger(snapshot))throw Error('Invalid inventory snapshot');
 const score=inventoryChoiceSQL(ctx.fit,[setId],snapshot,null,{latestSet,recency:ctx,materializeEnvironment:environment});
 const marker='), raw AS MATERIALIZED (';
 if(!score.includes(marker))throw Error('Prediction eligibility projection changed');
 return {score,count:score.split(marker)[0]+') SELECT count(*)::int n FROM base'};
}
async function expectedPredictionCount(query,countSQL){
 const expected=Number((await query(countSQL)).rows[0]?.n);
 if(!Number.isInteger(expected)||expected<=0)throw Error('Empty eligible prediction inventory');
 return expected;
}

export async function materializePlayerDaily(client,day,{corpusVersion=DRAFT_RUN_CORPUS_VERSION,difficultyVersion=DRAFT_RUN_DIFFICULTY_VERSION,servingPolicyVersion=SERVING_POLICY_VERSION,skipPublished=false,content=false}={}){
 const query=(...args)=>client.query(...args);
 const published=skipPublished?new Set((await query('SELECT environment FROM draft_run_schedules WHERE day=$1::date',[day])).rows.map(r=>r.environment)):new Set();
 const environments=['mixed','latest','powered-cube'].filter(environment=>!published.has(environment));
 if(!environments.length)return {day,results:[],skippedPublished:true};
 // The producer may build the standard revisioned inventory; a request-time
 // selector must never build an inventory or score a pack.
 const input={day,corpusVersion,difficultyVersion,servingPolicyVersion};
 let ctx;
 try{ctx=await loadPlayerDailyContext(query,input)}catch(error){
  if(error.playerDailyReason!=='serving_snapshot_unavailable')throw error;
  await query('SELECT pack1_build_serving_snapshot($1,$2,$3)',[corpusVersion,difficultyVersion,servingPolicyVersion]);
  ctx=await loadPlayerDailyContext(query,input);
 }
 const metadata=await loadLiveSetMetadata(query,corpusVersion);
 const latestSet=liveRegularSets(metadata,day)[0]?.set_id;
 if(!latestSet)throw Error('No released Latest Set');
 const results=[];
 for(const environment of environments){
  // Mixed may draw any Live regular set; Latest uses the newest; Cube is one set.
  const drawable=environment==='powered-cube'?['powered-cube']:environment==='latest'?[latestSet]:liveRegularSets(metadata,day).map(s=>s.set_id);
  for(const setId of new Set(drawable)){
   const params=playerDailyBatchParams(ctx,environment,setId),started=Date.now();
   await query('BEGIN');
   try{
    const {score,count}=predictionInventorySQL(ctx,setId,environment,latestSet);
    const expected=await expectedPredictionCount(query,count);
    const batch=(await query(`INSERT INTO draft_run_player_daily_batches(day,environment,set_id,corpus_version,model_hash,calendar_hash,snapshot_id,serving_revision,model_version,policy_version)
      VALUES($1::date,$2,$3,$4,$5,$6,$7::bigint,$8::bigint,$9,$10)
      ON CONFLICT(day,environment,set_id,corpus_version,model_hash,calendar_hash,snapshot_id,serving_revision) DO NOTHING RETURNING id::text`,[...params,ctx.modelVersion,ctx.policyVersion])).rows[0];
    if(!batch){
     const old=(await query(`SELECT row_count,completed_at,model_version,policy_version,${PLAYER_DAILY_BATCH_COMPLETENESS} FROM draft_run_player_daily_batches b WHERE ${PLAYER_DAILY_BATCH_MATCH}`,params)).rows[0];
     if(!old?.completed_at||old.model_version!==ctx.modelVersion||old.policy_version!==ctx.policyVersion||Number(old.row_count)!==expected||Number(old.stored_count)!==expected||Number(old.round_count)<1)throw Error('Incomplete or incompatible prediction batch');
     await query('COMMIT');
     results.push({environment,setId,rows:Number(old.row_count),reused:true,elapsedMs:Date.now()-started});
     continue;
    }
    const inserted=await query(`INSERT INTO draft_run_player_daily_predictions(batch_id,puzzle_id,round,slot,trophy,score)
      SELECT $1::bigint,puzzle_id,round,slot,trophy,score FROM (${score}) predictions`,[batch.id]);
    const current=await loadPlayerDailyContext(query,{day,corpusVersion,difficultyVersion,servingPolicyVersion});
    if(current.snapshotId!==ctx.snapshotId||current.servingRevision!==ctx.servingRevision||current.calendarHash!==ctx.calendarHash||current.modelHash!==ctx.modelHash)throw Error('Serving inputs changed while computing predictions');
    if(inserted.rowCount!==expected)throw Error('Prediction batch does not cover eligible inventory');
    // Serialize completion with the same row locked at publication. The
    // conditional row lock is rechecked if an invalidation wins the race.
    const completed=await query(`UPDATE draft_run_player_daily_batches SET row_count=$2,completed_at=now() WHERE id=$1::bigint
      AND EXISTS(SELECT 1 FROM draft_run_serving_revision WHERE singleton AND revision=$3::bigint FOR SHARE)`,[batch.id,inserted.rowCount,ctx.servingRevision]);
    if(completed.rowCount!==1)throw Error('Serving revision changed before batch completion');
    await query('COMMIT');
    results.push({environment,setId,rows:inserted.rowCount,reused:false,elapsedMs:Date.now()-started});
   }catch(error){await query('ROLLBACK');throw error;}
  }
 }
 const contentResults=content?await materializeDailyContent(client,day,{environments}):null;
 return {day,model:ctx.modelVersion,policy:ctx.policyVersion,snapshot:ctx.snapshotId,revision:ctx.servingRevision,results,
  ...(contentResults&&{content:contentResults})};
}
// The cache is disposable; schedule receipts are not. Batches are keyed by the
// first of their month: keep the current month (and the previous month for two
// days after it ends) plus future months. Expire superseded revisions only
// after a grace period, never the current revision of an active month.
export async function prunePlayerDailyCache(client,today){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(today))throw Error('Invalid retention day');
 const result=await client.query(`DELETE FROM draft_run_player_daily_batches b
   WHERE b.day<date_trunc('month',$1::date-2)::date OR (b.day>=date_trunc('month',$1::date)::date AND b.serving_revision<>
      (SELECT revision FROM draft_run_serving_revision WHERE singleton)
      AND b.completed_at<now()-interval '1 hour')`,[today]);
 return {prunedBatches:result.rowCount};
}
export function playerDailyRefreshDates(now=new Date()){
 const today=gameDateKey(now),tomorrow=gameDateKey(nextGameDateBoundary(now));
 return [today,tomorrow];
}
export async function refreshPlayerDailies(client,now=new Date(),{content=false}={}){
 const results=[];
 for(const day of playerDailyRefreshDates(now))results.push(await materializePlayerDaily(client,day,{skipPublished:true,content}));
 return {results,...await prunePlayerDailyCache(client,gameDateKey(now))};
}
// Release preflight: consistent read-only snapshot, same plan and cache
// checks as live serving, exact eligible count, eight-round dry selection.
// Rehearse in scheduler order and carry simulated picks forward in memory.
// The consistent snapshot and read-only transaction leave schedules untouched.
export async function verifyPlayerDailies(client,now=new Date(),{corpusVersion=DRAFT_RUN_CORPUS_VERSION,difficultyVersion=DRAFT_RUN_DIFFICULTY_VERSION,servingPolicyVersion=SERVING_POLICY_VERSION,content=false}={}){
 const query=(...args)=>client.query(...args),results=[],rehearsed=[];
 await query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try{
  for(const day of playerDailyRefreshDates(now)){
   const published=new Set((await query('SELECT environment FROM draft_run_schedules WHERE day=$1::date',[day])).rows.map(r=>r.environment));
   const environments=DAILY_ENVIRONMENTS.filter(e=>!published.has(e));
   const report={day,results:[]};
   if(!environments.length){results.push({...report,skippedPublished:true});continue;}
   const metadata=await loadLiveSetMetadata(query,corpusVersion);
   const latestSet=liveRegularSets(metadata,day)[0]?.set_id;
   if(!latestSet)throw Error('No released Latest Set');
   const recent=content?await loadRecentDailyDecisions(query,day):[];
   for(const environment of environments){
    const prepared=await preparePlayerDaily(query,{day,environment,corpusVersion,difficultyVersion,servingPolicyVersion});
    const sets=[...new Set(prepared.plan.sets)];
    if(sets.length!==prepared.batches.length)throw Error('Incomplete planned prediction batches');
    let rows=0;
    for(const [i,setId] of sets.entries()){
     const {count}=predictionInventorySQL(prepared.ctx,setId,environment,latestSet);
     const expected=await expectedPredictionCount(query,count);
     const batch=(await query('SELECT set_id,row_count FROM draft_run_player_daily_batches WHERE id=$1::bigint AND completed_at IS NOT NULL',[prepared.batches[i]])).rows[0];
     if(batch?.set_id!==setId||Number(batch.row_count)!==expected)throw Error('Prediction batch does not cover eligible inventory');
     rows+=expected;
    }
    const selected=await selectPreparedPlayerDaily(query,prepared,{sources:[],decisions:[]});
    if(selected.length!==8)throw Error('Incomplete prepared Daily rounds');
    const result={environment,batches:sets.length,rows,rounds:selected.length};
    if(content){
     const catalog=await prepareContentDaily(query,prepared);
     for(const row of rehearsed){
      if(!row.trophy_card_id)continue;
      const key=`${row.set_id}:${row.trophy_card_id}`;
      catalog.history.recentAnswers.add(key);
      if(row.slot==='easy'&&row.set_id!=='powered-cube')catalog.history.easyAnswers.add(key);
     }
     const exclusion=dailyRepeatExclusion([...recent,...rehearsed]);
     const {candidate,tier}=await selectDailyWithoutRepeats(async(exclude,tier)=>({
      candidate:await selectContentDaily(query,prepared,catalog,exclude),tier,
     }),exclusion,{environment,day});
     const receipt=playerDailyReceipt(prepared,candidate,tier);
     result.contentVersion=receipt.content.version;
     result.repeatTier=receipt.repeat_tier;
     for(const row of candidate)rehearsed.push({...row,recent_source:true});
    }
    report.results.push(result);
   }
   results.push(report);
  }
  await query('COMMIT');
  return {verified:true,results};
 }catch(error){await query('ROLLBACK');throw error;}
}

export async function verifyDailyContentReceipts(client,day){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day??''))throw Error('A Daily date is required');
 const {rows}=await client.query(`SELECT environment,selection_rule,puzzle_ids,player_selection
  FROM draft_run_schedules WHERE day=$1::date ORDER BY environment`,[day]);
 if(rows.length!==DAILY_ENVIRONMENTS.length||DAILY_ENVIRONMENTS.some(environment=>!rows.some(row=>row.environment===environment)))
  throw Error('All three published Dailies are required');
 return rows.map(row=>{
  validatePlayerDailyReceipt(row.player_selection,row.puzzle_ids);
  if(!row.selection_rule?.endsWith('+'+DAILY_CONTENT_VERSION)||row.player_selection.content?.version!==DAILY_CONTENT_VERSION)
   throw Error('Published Daily is missing its content receipt');
  return {environment:row.environment,version:row.player_selection.content.version,
   repeatTier:row.player_selection.repeat_tier,capStage:row.player_selection.content.cap_stage};
 });
}

if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 const day=process.argv[2],verify=day==='--verify',receipts=day==='--verify-receipts';
 if(!day||process.argv[3]!==((verify||receipts)?'--read-only':'--write')||process.env.PACK1_PLAYER_DAILY_PRECOMPUTE!=='1'||!process.env.DATABASE_URL)throw Error('Explicit refresh/write or verify/read-only mode, enabled precompute and private database connection required');
 const {Client}=await import('pg');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:300000});
 try{
  await client.connect();
  const options={content:process.env.PACK1_PLAYER_DAILY_CONTENT_PRECOMPUTE==='1'};
  const report=receipts?await verifyDailyContentReceipts(client,process.argv[4]):verify?await verifyPlayerDailies(client,undefined,options):day==='--refresh'?
   await refreshPlayerDailies(client,undefined,options):await materializePlayerDaily(client,day,options);
  console.log(JSON.stringify(report,null,2));
 }catch(error){
  // Do not leak connection strings, source IDs or query parameters in logs.
  console.error(JSON.stringify({event:'player_daily_precompute_failed',reason:error?.playerDailyReason||error?.code||'precompute_failed'}));
  process.exitCode=1;
 }finally{await client.end();}
}
