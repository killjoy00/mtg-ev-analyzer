// #2018 real API/SQL acceptance. Only the backend gate's short-lived
// disposable Neon branch is accepted. All published diagnostics are aggregate.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Client} from 'pg';
import {gameDateKey} from '../game-date.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {PLAYER_PRACTICE_DIFFICULTY_VERSION,comparablePlayerPracticeReroll,ratePlayerPractice} from '../worker/player-practice-difficulty.mjs';
import {loadPracticeContext,loadPracticeRatingScope,currentPracticeAnchor} from '../worker/player-practice-cache.mjs';
import {selectCachedDatabaseRun,loadCachedCustomSetMetadata,loadPuzzleMetadata,selectDatabaseReroll} from '../worker/draft-run-selection.mjs';
import {countFilteredPractice} from '../worker/filtered-practice-service.mjs';
import {FILTER_LAYOUT_SHA256,FILTERED_PRACTICE_ATTRIBUTE_VERSION} from '../worker/filtered-practice-filters.mjs';
import {selectPlayerPracticeReroll} from '../worker/player-practice-reroll.mjs';
import {publicDifficulty} from '../draft-run-difficulty.mjs';
import {materializePracticeDay,verifyPracticeDay,refreshPractice,verifyPractice,prepareAndVerifyPractice,practiceConnectionOptions,withPracticePreparationLock} from '../scripts/packone-materialize-player-practice.mjs';
import {maintainFilteredPractice} from '../scripts/filtered-practice-maintain.mjs';
import {observePracticePreparation,inspectPracticeWait} from './support/practice-query-observer.mjs';
if(!process.argv.includes('--dev-fixtures')||!process.env.PACK1_CI_CONNECTION||process.argv[2]!==process.env.PACK1_CI_CONNECTION||!process.env.CI_RESOURCE_EXPIRES||!/^br-[a-z0-9-]+$/.test(process.env.PACK1_CI_BRANCH_ID||''))
 throw Error('Requires the disposable backend gate connection and expiry');
const full=process.env.PACK1_FULL_PRACTICE_ACCEPTANCE==='1';
const connection=fs.readFileSync(process.argv[2],'utf8').trim();
process.env.DATABASE_URL=connection;
process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='off';
const client=new Client(practiceConnectionOptions(connection));
const q=(...a)=>client.query(...a);
const version=PLAYER_PRACTICE_DIFFICULTY_VERSION,V=DRAFT_RUN_CORPUS_VERSION;
const timings={};let stage='connection';
function measure(name,start){(timings[name]??=[]).push(Math.round(performance.now()-start));}
const unpack=v=>typeof v==='string'?JSON.parse(v):v;
const privateFields=/difficulty_anchors|calendarHash|featureHash|modelHash|batchId|predicted_trophy|predicted_score/;
try{
 await client.connect();
 const {default:growth,query}=await import('../worker/growth-function.js');
 const {default:api}=await import('../worker/draft-run-function.mjs');
 const {withPracticeAccess}=await import('./practice-access-fixture.mjs');
 const call=async(service,path,body,token,expected=200,timing=null)=>{
  const request=new Request('https://packone.pro'+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(45000)});
  const result=await withPracticeAccess(request,query,async request=>{
   const start=performance.now();try{return await service.fetch(request);}finally{if(timing)measure(timing,start);}
  });
  const data=await result.json();
  assert.ok((Array.isArray(expected)?expected:[expected]).includes(result.status),'Unexpected isolated API status: '+result.status);
  assert.doesNotMatch(JSON.stringify(data),privateFields,'Private prediction receipts must never reach clients');
  return Array.isArray(expected)?{status:result.status,data}:data;
 };
 let day=gameDateKey();const guest=await call(growth,'/v1/session',{displayName:'QA calibrated Practice fixture'}),friend=await call(growth,'/v1/session',{displayName:'QA calibrated replay fixture'});
 const start=(body,kind)=>call(api,'/v1/runs',body,guest.token,200,kind);
 const stored=async run=>{
  const row=(await q('SELECT puzzle_ids,seen_sources,difficulty_anchors,difficulty_version,seed,custom_set_ids,practice_filters FROM draft_run_sessions WHERE id=$1::uuid',[run.id])).rows[0];
  assert.ok(row);return {...row,puzzle_ids:unpack(row.puzzle_ids),seen_sources:unpack(row.seen_sources),difficulty_anchors:unpack(row.difficulty_anchors),custom_set_ids:unpack(row.custom_set_ids)};
 };
 const checkNew=async run=>{
  assert.equal(run.difficulty_version,version);const row=await stored(run);
  assert.equal(row.difficulty_version,version);assert.equal(row.puzzle_ids.length,8);
  assert.equal(new Set(row.seen_sources).size,row.seen_sources.length);
  for(let i=0;i<8;i++)currentPracticeAnchor(row.difficulty_anchors[i],row.puzzle_ids[i]);
  return row;
 };
 const checkParity=async(run,body)=>{
  const row=await checkNew(run);
  const baseline=await selectCachedDatabaseRun(q,V,row.seed,body.environment||'mixed',{day,setIds:body.setIds||[]});
  assert.deepEqual(baseline.map(p=>p.puzzle_id),row.puzzle_ids,'Active mode must not change the unrestricted draw');
  return row;
 };
 const move=async(run,type='pack',expected=200)=>call(api,'/v1/runs/'+run.id+'/reroll',{round:run.answers.length,puzzleId:run.current.puzzle_id,revision:run.revision,type},guest.token,expected,'reroll');
 const checkedMove=async(run,type='pack',{concurrent=false}={})=>{
  const old=await checkNew(run),index=run.answers.length;
  let result;
  if(concurrent){
   const both=await Promise.all([move(run,type,[200,409]),move(run,type,[200,409])]);
   assert.deepEqual(both.map(r=>r.status).sort((a,b)=>a-b),[200,409],'Exactly one concurrent reroll may commit');
   result=both.find(r=>r.status===200).data;
  }else result=await move(run,type);
  const next=await checkNew(result),before=currentPracticeAnchor(old.difficulty_anchors[index],old.puzzle_ids[index]),after=currentPracticeAnchor(next.difficulty_anchors[index],next.puzzle_ids[index]);
  assert.notEqual(next.puzzle_ids[index],old.puzzle_ids[index]);
  assert.deepEqual(after.original,before.original);assert.equal(after.history.length,before.history.length+1);
  assert.ok(comparablePlayerPracticeReroll(after.current,before.current,before.original));
  assert.equal(result.rerolls[type],run.rerolls[type]-1);
  assert.equal(next.seen_sources.length,old.seen_sources.length+1);
  if(type==='pack'&&!rowIsFiltered(old))assert.equal(result.current.set_id,run.current.set_id);
  if(type==='set')assert.notEqual(result.current.set_id,run.current.set_id);
  return result;
 };
 const rowIsFiltered=row=>row.practice_filters!=null;
 const pickTrophy=async(run,token=guest.token)=>{
  const card=(await q("SELECT payload->>'historical_pick_id' card FROM draft_run_verified_puzzles WHERE puzzle_id=$1",[run.current.puzzle_id])).rows[0]?.card;
  assert.ok(card);
  const next=await call(api,'/v1/runs/'+run.id+'/pick',{round:run.answers.length,puzzleId:run.current.puzzle_id,revision:run.revision,cardId:card},token,200,'pick');
  const answer=next.answers.at(-1);assert.equal(answer.score,100);assert.equal(answer.historicalMatch,true);
  if(run.difficulty_version===version){assert.equal(answer.difficulty.version,version);assert.deepEqual(Object.keys(answer.difficulty).sort(),['band','rating','version']);}
  return next;
 };
 const fingerprint=async()=>(await q("SELECT md5(coalesce(string_agg(to_jsonb(s)::text,'' ORDER BY day,environment),'')) digest FROM draft_run_schedules s")).rows[0].digest;
 stage='legacy';
 const legacy=await start({environment:'powered-cube'},'legacy-start');
 assert.equal(legacy.difficulty_version,DRAFT_RUN_DIFFICULTY_VERSION);
 const published=await fingerprint();
 stage='install';
 if(!(await q("SELECT to_regclass('draft_run_player_practice_batches') IS NOT NULL installed")).rows[0].installed){
  await q(fs.readFileSync('migrations/0101_player_practice_predictions.sql','utf8'));
  await q(fs.readFileSync('migrations/0102_player_practice_measurement_receipts.sql','utf8'));
 }
 // Production copies may predate this owner-gated migration.
 await q(fs.readFileSync('migrations/0104_player_practice_finalize_coverage.sql','utf8'));
 await q(fs.readFileSync('migrations/0105_player_practice_revision_identity.sql','utf8'));
 stage='revision-recovery';
 const earlier=await loadPracticeContext(q,{day,corpusVersion:V});
 if(full){
  await q('SELECT pack1_bump_serving_revision()');
  await assert.rejects(loadPracticeContext(q,{day,corpusVersion:V}),e=>e.playerDailyReason==='serving_snapshot_unavailable');
 }
 stage='missing-batch-fallback';
 // Restore the standard serving snapshot, not the calibrated cache. A
 // new ordinary run must work with one recorded legacy version.
 if(full){
  const {preparePracticeContext}=await import('../scripts/packone-materialize-player-practice.mjs');
  await preparePracticeContext(q,{day,corpusVersion:V});
  process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='on';
  const deferred=await start({environment:'powered-cube'},'deferred-start');
  assert.equal(deferred.difficulty_version,DRAFT_RUN_DIFFICULTY_VERSION);
  const record=await stored(deferred);
  assert.equal(record.difficulty_version,DRAFT_RUN_DIFFICULTY_VERSION);
  assert.ok(record.difficulty_anchors.every(a=>a.version===DRAFT_RUN_DIFFICULTY_VERSION));
  assert.equal((await q(`SELECT EXISTS(SELECT 1 FROM analytics_events WHERE event_props->>'run_id'=$1 AND event_props->>'practice_rating_deferred'='true') recorded`,[deferred.id])).rows[0].recorded,true);
  // Set choice is the only required availability during a rating gap.
  const setsResponse=await call(api,'/v1/practice-sets',undefined,guest.token);
  assert.equal(setsResponse.filters_ready,false);
  assert.ok(setsResponse.sets.length>0);
  const chosen=[setsResponse.sets[0].set_id];
  const setOnly=await start({setIds:chosen},'gap-set-only-start');
  assert.equal(setOnly.difficulty_version,DRAFT_RUN_DIFFICULTY_VERSION);
  assert.equal(setOnly.current.set_id,chosen[0]);
  assert.deepEqual((await stored(setOnly)).custom_set_ids,chosen);
  // Fault injection is restricted to the calibrated context read on the
  // disposable HTTP transport. The ordinary selector and session INSERT use
  // the real unchanged database path. No release metadata is mutated.
  stage='rating-context-faults';
  const savedFetch=globalThis.fetch;
  for(const fault of ['undated-candidate','older-candidate','transport']){
   let hits=0;
   globalThis.fetch=async(input,init)=>{
    let sql;
    try{sql=JSON.parse(init?.body||'{}').query;}catch{}
    if(typeof sql!=='string'||!sql.includes('jsonb_agg(to_jsonb(c) ORDER BY c.set_id)'))return savedFetch(input,init);
    hits++;
    if(fault==='transport')return new Response(JSON.stringify({code:'22000',message:'QA calibrated context unavailable'}),{status:400,headers:{'content-type':'application/json'}});
    const response=await savedFetch(input,init);
    if(!response.ok)return response;
    const result=await response.json(),index=result.fields.findIndex(f=>f.name==='calendar');
    assert.ok(index>=0&&result.rows.length===1);
    const calendar=unpack(result.rows[0][index]);
    const extra={set_id:'qa-practice-calendar-fault',status:'Candidate',release_date:fault==='undated-candidate'?null:'1990-01-01'};
    result.rows[0][index]=JSON.stringify([...calendar,extra]);
    return new Response(JSON.stringify(result),{status:response.status,headers:{'content-type':'application/json'}});
   };
   try{
    const available=await call(api,'/v1/practice-sets',undefined,guest.token);
    assert.equal(available.filters_ready,false);assert.deepEqual(available.sets,setsResponse.sets);
    const run=await start({setIds:chosen},'fault-set-only-start');
    const record=await stored(run);
    assert.equal(run.difficulty_version,DRAFT_RUN_DIFFICULTY_VERSION);
    assert.deepEqual(record.custom_set_ids,chosen);
    assert.ok(record.difficulty_anchors.every(a=>a.version===DRAFT_RUN_DIFFICULTY_VERSION));
    const baseline=await selectCachedDatabaseRun(q,V,record.seed,'mixed',{day,setIds:chosen});
    assert.deepEqual(record.puzzle_ids,baseline.map(p=>p.puzzle_id));
    assert.equal((await q(`SELECT EXISTS(SELECT 1 FROM analytics_events WHERE event_props->>'run_id'=$1 AND event_props->>'practice_rating_deferred'='true') recorded`,[run.id])).rows[0].recorded,true);
    assert.ok(hits>=2,'Both actual catalog and start must exercise the faulty rating context');
   }finally{globalThis.fetch=savedFetch;}
  }
  console.log(JSON.stringify({playerPracticeContextFallback:'passed',cases:3,setChoicePreserved:true}));
  stage='missing-batch-fallback';
  const ready=await maintainFilteredPractice(q,{sets:['powered-cube'],fetchPrintings:async()=>{throw Error('Missing retained filter facts');}});
  assert.equal(ready.status,'ready');
  for(const filters of [{pickPosition:['early','middle','late']},{difficulty:['hard']}]){
   const body={environment:'powered-cube',filters};
   await call(api,'/v1/practice-filters/count',body,guest.token,503);
   await call(api,'/v1/runs',body,guest.token,503);
  }
  await call(api,'/v1/practice-filters/values?environment=powered-cube&kind=card&q=land',undefined,guest.token,503);
  process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='off';
 }
 stage='materialization';
 const clock=new Date(),started=performance.now();
 const prep=full?await observePracticePreparation(client,
  new Client({connectionString:connection,application_name:'pack1-ci-practice-observer',connectionTimeoutMillis:5000,statement_timeout:4000,query_timeout:5000}),
  observed=>prepareAndVerifyPractice(observed,{log:entry=>console.log(JSON.stringify(entry))}),
  {log:entry=>console.log(JSON.stringify(entry))}):null;
 const refresh=prep?prep.refreshed:{days:[await materializePracticeDay(client,day,{environments:['powered-cube']})]};
 const verified=prep?prep.verified:[await verifyPracticeDay(client,day,{environments:['powered-cube']})];
 assert.ok(verified.every(d=>d.verified&&d.results.length>0));
 assert.ok(refresh.days.every(d=>d.results.length>0));
 const ctx=await loadPracticeContext(q,{day,corpusVersion:V});
 if(full)assert.notEqual(ctx.servingRevision,earlier.servingRevision,'Producer must recover the new serving revision');
 const repeated=await materializePracticeDay(client,day,{environments:['powered-cube']});
 assert.ok(repeated.results.length===1&&repeated.results.every(r=>r.reused));
 assert.equal(await fingerprint(),published,'Practice preparation must not touch any Daily schedule');
 console.log(JSON.stringify({playerPracticeMaterialization:'passed',full,days:verified.map(d=>({day:d.day,batches:d.results.length,predictions:d.results.reduce((n,r)=>n+r.rows,0)})),elapsedMs:Math.round(performance.now()-started)}));
 // Check the real batch-finalization lock against a concurrent prediction
 // mutation. The second batch is a QA-only clone with a synthetic feature
 // hash, never a current serving key. The isolated branch expires.
 stage='sql-js-parity';
 // Compare stored SQL output with the frozen JS evaluation on real
 // retained puzzle payloads across every requested environment and round.
 let parityCount=0,maxTrophyError=0,maxScoreError=0;
 for(const environment of full?['mixed','latest','powered-cube']:['powered-cube']){
  if(!ctx.sets[environment].length)continue;
  const scope=await loadPracticeRatingScope(q,ctx,environment);
  for(const batch of scope.batches){
   const rows=(await q(`WITH sampled AS (SELECT DISTINCT ON(round) puzzle_id,round,slot,trophy,score
    FROM draft_run_player_practice_predictions WHERE batch_id=$1::bigint ORDER BY round,md5(puzzle_id||'2018-ci-parity'))
    SELECT s.*,p.payload FROM sampled s JOIN draft_run_verified_puzzles p ON p.puzzle_id=s.puzzle_id COLLATE "default"`,[batch.batch_id])).rows;
   assert.ok(rows.length>0);
   for(const p of rows){
    const js=ratePlayerPractice({setId:batch.set_id,environment,pickNumber:Number(p.round)+Number(environment==='powered-cube'),payload:unpack(p.payload),day:ctx.day,releaseDate:ctx.setReleaseDates[batch.set_id],releaseDates:ctx.releaseDates},ctx.fit);
    const t=Math.abs(js.t-Number(p.trophy)),score=Math.abs(js.s-Number(p.score));
    assert.ok(t<=1e-10&&score<=1e-10&&js.slot===p.slot,'Stored SQL/JS prediction mismatch');
    parityCount++;maxTrophyError=Math.max(maxTrophyError,t);maxScoreError=Math.max(maxScoreError,score);
   }
  }
 }
 console.log(JSON.stringify({playerPracticeParity:'passed',parityCount,maxTrophyError,maxScoreError}));
 stage='publication-race';
 const cubeScope=await loadPracticeRatingScope(q,ctx,'powered-cube');
 const real=cubeScope.batches[0].batch_id;
 const shadow=(await q(`INSERT INTO draft_run_player_practice_batches(snapshot_id,serving_revision,environment,set_id,difficulty_version,model_hash,feature_hash,created_for_day,calendar_hash)
 SELECT snapshot_id,serving_revision,environment,set_id,difficulty_version,model_hash,repeat('f',64),created_for_day,calendar_hash FROM draft_run_player_practice_batches WHERE id=$1::bigint RETURNING id::text`,[real])).rows[0].id;
 const copied=await q(`INSERT INTO draft_run_player_practice_predictions(batch_id,puzzle_id,round,slot,trophy,score)
 SELECT $1::bigint,puzzle_id,round,slot,trophy,score FROM draft_run_player_practice_predictions WHERE batch_id=$2::bigint`,[shadow,real]);
 const writer=new Client({connectionString:connection,statement_timeout:20000}),publisher=new Client({connectionString:connection,statement_timeout:20000});
 let pending=null,blocked=false;
 try{
  await Promise.all([writer.connect(),publisher.connect()]);
  const pid=(await publisher.query('SELECT pg_backend_pid() pid')).rows[0].pid;
  await writer.query('BEGIN');
  await writer.query('UPDATE draft_run_player_practice_predictions SET score=score WHERE batch_id=$1::bigint AND puzzle_id=(SELECT puzzle_id FROM draft_run_player_practice_predictions WHERE batch_id=$1::bigint LIMIT 1)',[shadow]);
  pending=publisher.query('UPDATE draft_run_player_practice_batches SET row_count=$2,completed_at=now() WHERE id=$1::bigint',[shadow,copied.rowCount]).then(result=>({result}),error=>({error}));
  for(let i=0;i<30;i++){
   if((await q('SELECT cardinality(pg_blocking_pids($1::int))>0 blocked',[pid])).rows[0].blocked){blocked=true;break;}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.ok(blocked,'Finalization must serialize with prediction mutations');
  // Prove the diagnostic query can see a real blocked publisher before
  // relying on it to distinguish the intermittent cold-preparation stall.
  const evidence=await inspectPracticeWait(q,pid);
  assert.equal(evidence.waitType,'Lock');
  assert.ok(evidence.blockerCount>0&&evidence.waitingLocks.length>0);
  assert.ok(evidence.blockers.length>0);
  console.log(JSON.stringify({practiceQueryObserverLockContract:'passed',waitType:evidence.waitType,waitingLocks:evidence.waitingLocks,blockerCount:evidence.blockerCount}));
  await writer.query('ROLLBACK');
  const finished=await pending;
  if(finished.error)throw finished.error;
  assert.equal(finished.result.rowCount,1);
  await assert.rejects(q('UPDATE draft_run_player_practice_predictions SET score=score WHERE batch_id=$1::bigint AND puzzle_id=(SELECT puzzle_id FROM draft_run_player_practice_predictions WHERE batch_id=$1::bigint LIMIT 1)',[shadow]),/immutable/);
 }finally{
  await writer.query('ROLLBACK').catch(()=>{});
  if(pending)await pending;
  await Promise.allSettled([writer.end(),publisher.end()]);
 }
 console.log(JSON.stringify({playerPracticePublicationRace:'passed',finalizationBlocked:true,immutableAfterCommit:true}));
 // A run can cross Pacific midnight during full cold materialization. Both
 // dates were prepared above; derive the actual day again for API parity.
 day=gameDateKey();
 stage='active';
 process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='on';
 if(full){
  // The standard filter matrix has its own publication lifecycle. Ratings
  // alone must not switch the UI back on after the serving revision bump.
  const response=await call(api,'/v1/practice-sets',undefined,guest.token);
  const ready=await q(`SELECT set_id FROM draft_run_filtered_practice_ready WHERE snapshot_id=$1::bigint AND revision=$2::bigint AND layout_sha256=$3 AND attribute_version=$4`,[ctx.snapshotId,ctx.servingRevision,FILTER_LAYOUT_SHA256,FILTERED_PRACTICE_ATTRIBUTE_VERSION]);
  const setIds=response.sets.map(s=>s.set_id);
  assert.ok(setIds.length>0);
  const complete=setIds.every(id=>ready.rows.some(row=>row.set_id===id));
  assert.equal(response.filters_ready,complete);
  console.log(JSON.stringify({practiceFilterReadiness:'passed',baseInventoryRequired:true}));
 }
 // Separate database sessions must not overlap protected/periodic writers.
 const contender=new Client(practiceConnectionOptions(connection));
 await contender.connect();
 try{
  await withPracticePreparationLock(client,async()=>{
   await assert.rejects(withPracticePreparationLock(contender,async()=>assert.fail('overlapping producer'),{waitMs:0}),{practiceFailure:'lock_busy'});
  });
  assert.equal(await withPracticePreparationLock(contender,async()=>true,{waitMs:0}),true);
 }finally{await contender.end();}
 console.log(JSON.stringify({practicePreparationLock:'passed',concurrentWriterBlocked:true,released:true}));
 let cube=await start({environment:'powered-cube'},'active-start');
 await checkParity(cube,{environment:'powered-cube'});
 // The actual mode-aware path must retain frozen scores and two original-
 // anchored pack rerolls. Also exercise a saved session across drain mode.
 cube=await checkedMove(cube,'pack',{concurrent:true});
 process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='drain';
 const drain=await start({environment:'powered-cube'},'drain-start');
 assert.equal(drain.difficulty_version,DRAFT_RUN_DIFFICULTY_VERSION);
 cube=await checkedMove(cube);
 await move(cube,'pack',409);
 while(!cube.complete)cube=await pickTrophy(cube);
 assert.equal(cube.score,100);
 const share=await call(api,'/v1/runs/'+cube.id+'/share',{},guest.token);
 const replay=await call(api,'/v1/runs',{challenge:share.id},friend.token);
 const original=await stored(cube),replayed=await checkNew(replay);
 assert.deepEqual(replayed.puzzle_ids,original.puzzle_ids);
 assert.deepEqual(replayed.difficulty_anchors.map(a=>a.current),original.difficulty_anchors.map(a=>a.current));
 assert.deepEqual(replay.rerolls,{pack:0,set:0});
 await pickTrophy(replay,friend.token);
 const resumed=await call(api,'/v1/runs/'+legacy.id,undefined,guest.token);
 assert.equal(resumed.difficulty_version,DRAFT_RUN_DIFFICULTY_VERSION);
 await pickTrophy(resumed);
 process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='on';
 stage='direct-off';
 const abandoned=await start({environment:'powered-cube'},'before-off-start');
 await checkNew(abandoned);
 process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='off';
 const offRun=await call(api,'/v1/runs/'+abandoned.id,undefined,guest.token);
 assert.deepEqual(offRun.rerolls,{pack:0,set:0});
 await move(abandoned,'pack',409);
 assert.equal((await stored(abandoned)).difficulty_version,version);
 assert.equal((await start({environment:'powered-cube'},'off-start')).difficulty_version,DRAFT_RUN_DIFFICULTY_VERSION);
 process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='on';
 stage='exhaustion';
 // Force a genuinely exhausted source pool on one explicitly QA-owned
 // session. Use the actual API and verify that the failed request leaves
 // the revision, token, current decision and private anchor unchanged.
 const exhausted=await start({environment:'powered-cube'},'exhaustion-start');
 const exhaustedRow=await checkNew(exhausted);
 const currentContext=await loadPracticeContext(q,{day,corpusVersion:V});
 const marked=await q(`UPDATE draft_run_sessions SET seen_sources=(SELECT jsonb_agg(DISTINCT source_draft_hash) FROM draft_run_serving_inventory WHERE snapshot_id=$2::bigint AND set_id='powered-cube') WHERE id=$1::uuid AND measurement_qa AND player_id=$3::uuid`,[exhausted.id,currentContext.snapshotId,guest.playerId]);
 assert.equal(marked.rowCount,1);
 await move(exhausted,'pack',409);
 const unchanged=await call(api,'/v1/runs/'+exhausted.id,undefined,guest.token);
 assert.equal(unchanged.revision,exhausted.revision);
 assert.deepEqual(unchanged.rerolls,exhausted.rerolls);
 assert.equal(unchanged.current.puzzle_id,exhausted.current.puzzle_id);
 assert.deepEqual((await stored(exhausted)).difficulty_anchors,exhaustedRow.difficulty_anchors);
 stage='mixed-start';
 if(full){
  let mixed=await start({},'active-mixed-start');await checkParity(mixed,{});
  stage='mixed-set-reroll';
  mixed=await checkedMove(mixed,'set');
  stage='sets-only-start';
  const sets=await loadCachedCustomSetMetadata(q,V,day);assert.ok(sets.length>0);
  const chosen=[sets[0].set_id];
  const selected=await start({setIds:chosen},'active-sets-start');await checkParity(selected,{setIds:chosen});
  assert.equal(selected.current.set_id,chosen[0]);assert.equal(selected.rerolls.set,0);
 }
 // Rebuild only from already-retained facts if a revision invalidated
 // readiness. Never fetch external provider data in this acceptance suite.
 stage='filtered-readiness';
 const maintenance=await maintainFilteredPractice(q,{sets:['powered-cube'],fetchPrintings:async()=>{throw Error('Missing retained filter facts');}});
 assert.equal(maintenance.status,'ready','Retained Cube filter facts must publish the current matrix');
 const nonDifficulty={pickPosition:['early','middle','late']};
 const nonDifficultyRun=await start({environment:'powered-cube',filters:nonDifficulty},'active-non-difficulty-filtered-start');
 await checkNew(nonDifficultyRun);
 const filters={difficulty:['medium'],pickPosition:['early','middle','late']};
 stage='filtered-count';
 const count=await countFilteredPractice(q,V,{environment:'powered-cube',setIds:[],filters,day});
 assert.ok(count.playable&&count.matchingPicks>=8&&count.unknownPicks===0);
 const wireCount=await call(api,'/v1/practice-filters/count',{environment:'powered-cube',filters},guest.token,200,'filtered-count');
 assert.deepEqual(wireCount,count);
 stage='filtered-values';
 const names=await call(api,'/v1/practice-filters/values?environment=powered-cube&kind=card&q=land',undefined,guest.token,200,'filtered-values');
 assert.ok(Array.isArray(names.values)&&names.values.every(v=>typeof v.value==='string'&&Number.isSafeInteger(v.picks)));
 stage='filtered-start';
 let filtered=await start({environment:'powered-cube',filters},'active-filtered-start');
 const filteredStored=await checkNew(filtered);
 assert.ok(filteredStored.difficulty_anchors.every(a=>a.current.band==='medium'));
 stage='filtered-reroll';
 filtered=await checkedMove(filtered);assert.equal((await stored(filtered)).difficulty_anchors[0].current.band,'medium');
 await pickTrophy(filtered);
 stage='performance';
 if(full){
  const perfGuest=await call(growth,'/v1/session',{displayName:'QA calibrated benchmark fixture'});
  const samples={legacy:{start:[],reroll:[]},calibrated:{start:[],reroll:[]}},plans=[];
  const planSummary=p=>{
   const nodes=[];const walk=n=>{nodes.push({node:n['Node Type'],index:n['Index Name']||null,rows:n['Actual Rows'],loops:n['Actual Loops']});for(const c of n.Plans||[])walk(c);};walk(p.Plan);
   return {execution_ms:p['Execution Time'],planning_ms:p['Planning Time'],shared_hit:p.Plan['Shared Hit Blocks'],shared_read:p.Plan['Shared Read Blocks'],nodes};
  };
  // Same endpoint, same branch, alternating mode/order. QA-only sessions,
  // six samples for each mode/environment. Report all outcomes and timings.
  for(const environment of ['powered-cube','mixed']){
   for(let i=0;i<6;i++)for(const mode of i%2?['calibrated','legacy']:['legacy','calibrated']){
    process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY=mode==='calibrated'?'on':'off';
    const startLabel='perf-'+environment+'-'+mode+'-start',rerollLabel='perf-'+environment+'-'+mode+'-reroll';
    const run=await call(api,'/v1/runs',{environment},perfGuest.token,200,startLabel);
    assert.equal(run.difficulty_version,mode==='calibrated'?version:DRAFT_RUN_DIFFICULTY_VERSION);
    const response=await call(api,'/v1/runs/'+run.id+'/reroll',{round:0,puzzleId:run.current.puzzle_id,revision:run.revision,type:'pack'},perfGuest.token,[200,409],rerollLabel);
    samples[mode].start.push({environment,ms:timings[startLabel].at(-1)});
    samples[mode].reroll.push({environment,status:response.status,ms:timings[rerollLabel].at(-1)});
    // Capture one actual candidate-query plan in each mode and environment,
    // using the recorded pre-reroll source and seed from the real API run.
    if(i===0){
     const row=await stored(run),[source]=await loadPuzzleMetadata(q,V,[run.current.puzzle_id],DRAFT_RUN_DIFFICULTY_VERSION);
     const raw=(await q('SELECT environment,selection_version,serving_policy_version,day FROM draft_run_sessions WHERE id=$1::uuid',[run.id])).rows[0];
     let candidate=null;
     const capture=async(sql,params)=>{if(/ORDER BY (?:p\.)?distance.*LIMIT 20/s.test(sql))candidate={sql,params};return q(sql,params);};
     if(mode==='legacy')await selectDatabaseReroll(capture,V,source,{environment,type:'pack',round:0,seed:row.seed,excludedSources:row.seen_sources,selectionVersion:raw.selection_version,servingPolicyVersion:raw.serving_policy_version,difficultyVersion:DRAFT_RUN_DIFFICULTY_VERSION,anchor:publicDifficulty(source),day});
     else {
      const receipts=unpack((await q('SELECT difficulty_anchors FROM draft_run_sessions WHERE id=$1::uuid',[run.id])).rows[0].difficulty_anchors);
      const original=receipts[0].original;
      await selectPlayerPracticeReroll(capture,{...row,...raw,corpus_version:V,puzzle_ids:[run.current.puzzle_id,...row.puzzle_ids.slice(1)],difficulty_anchors:[{original,current:original,history:[original]},...row.difficulty_anchors.slice(1)]},{round:0,type:'pack',day});
     }
     assert.ok(candidate,'Expected actual candidate SQL for plan');
     const plan=(await q('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+candidate.sql,candidate.params)).rows[0]['QUERY PLAN'][0];
     plans.push({environment,mode,...planSummary(plan)});
    }
   }
  }
  const summary={};
  for(const [mode,data] of Object.entries(samples))for(const kind of ['start','reroll'])for(const environment of ['mixed','powered-cube']){
   const rows=data[kind].filter(x=>x.environment===environment),values=rows.filter(x=>kind==='start'||x.status===200).map(x=>x.ms).sort((a,b)=>a-b);
   assert.ok(values.length>=4,'Insufficient successful paired performance samples');
   summary[environment+'-'+mode+'-'+kind]={n:rows.length,success:values.length,p50_ms:values[Math.ceil(values.length*.5)-1],p95_ms:values[Math.ceil(values.length*.95)-1]};
  }
  const storage=(await q(`SELECT (SELECT count(*)::bigint FROM draft_run_player_practice_predictions) rows,
   pg_relation_size('draft_run_player_practice_predictions') heap_bytes,
   pg_indexes_size('draft_run_player_practice_predictions') index_bytes,
   pg_total_relation_size('draft_run_player_practice_predictions') total_bytes,
   pg_total_relation_size('draft_run_player_practice_batches') batch_bytes`)).rows[0];
  console.log(JSON.stringify({playerPracticePerformance:'measured',summary,plans,storage}));
  process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='on';
 }
 stage='availability';
 if(full){
  // One deterministic anchor per public band and pick position in every
  // current set/environment batch. This conservative same-pick sample
  // measures availability without pretending to cover all session histories.
  const context=await loadPracticeContext(q,{day,corpusVersion:V}),report=[];
  for(const environment of ['mixed','latest','powered-cube']){
   if(!context.sets[environment].length)continue;
   const scope=await loadPracticeRatingScope(q,context,environment);
   for(const batch of scope.batches){
    const a=(await q(`WITH inv AS MATERIALIZED (
     SELECT pr.puzzle_id,pr.band,pr.trophy,pr.score,i.source_draft_hash,i.pick_number,p.candidate_count,p.consensus_top_gap::float8 gap,p.support_entropy::float8 entropy
     FROM draft_run_player_practice_predictions pr JOIN draft_run_player_practice_batches b ON b.id=pr.batch_id
     JOIN draft_run_serving_inventory i ON i.snapshot_id=b.snapshot_id AND i.puzzle_id=pr.puzzle_id
     JOIN draft_run_verified_puzzles p ON p.puzzle_id=i.puzzle_id COLLATE "default"
     WHERE pr.batch_id=$1::bigint
    ), anchors AS (
     SELECT DISTINCT ON(band,pick_number) * FROM inv ORDER BY band,pick_number,md5(puzzle_id||'practice-acceptance')
    ), first_pass AS (
     SELECT a.*,b.puzzle_id b_id,b.trophy b_t,b.score b_s,b.source_draft_hash b_source,b.candidate_count b_count,b.gap b_gap,b.entropy b_entropy
     FROM anchors a LEFT JOIN LATERAL (
      SELECT b.* FROM inv b WHERE b.source_draft_hash<>a.source_draft_hash AND b.band=a.band AND b.pick_number=a.pick_number
       AND abs(b.trophy-a.trophy)<=.1 AND abs(b.score-a.score)<=.08
       AND (abs(b.candidate_count-a.candidate_count)::float8/greatest(1,b.candidate_count,a.candidate_count)*.15+abs(b.gap-a.gap)*.25+abs(b.entropy-a.entropy)*.15)<=.16
      ORDER BY md5(b.puzzle_id||a.puzzle_id) LIMIT 1
     ) b ON true
    ), chain AS (
     SELECT a.*,EXISTS(SELECT 1 FROM inv c WHERE a.b_id IS NOT NULL AND c.source_draft_hash NOT IN(a.source_draft_hash,a.b_source)
      AND c.band=a.band AND c.pick_number=a.pick_number
      AND abs(c.trophy-a.trophy)<=.1 AND abs(c.score-a.score)<=.08 AND abs(c.trophy-a.b_t)<=.1 AND abs(c.score-a.b_s)<=.08
      AND (abs(c.candidate_count-a.b_count)::float8/greatest(1,c.candidate_count,a.b_count)*.15+abs(c.gap-a.b_gap)*.25+abs(c.entropy-a.b_entropy)*.15)<=.16) chained
     FROM first_pass a
    ) SELECT band,count(*)::int anchors,count(b_id)::int available,count(*) FILTER(WHERE chained)::int chained FROM chain GROUP BY band ORDER BY band`,[batch.batch_id])).rows;
    assert.ok(a.length>0&&a.every(x=>x.anchors>=x.available&&x.available>=x.chained));
    report.push({environment,set:batch.set_id,bands:a});
   }
  }
  assert.ok(report.length===Object.values(context.sets).reduce((n,ids)=>n+ids.length,0));
  // Availability is sampled, not guaranteed. Reject a material regression
  // against the recorded 861/861 baseline rather than merely logging counts.
  const total=report.flatMap(x=>x.bands).reduce((a,b)=>({anchors:a.anchors+b.anchors,available:a.available+b.available,chained:a.chained+b.chained}),{anchors:0,available:0,chained:0});
  assert.ok(total.anchors>0&&total.available/total.anchors>=.98&&total.chained/total.anchors>=.95,'Sampled replacement availability fell below provisional acceptance floors');
  for(const set of report){
   const n=set.bands.reduce((a,b)=>a+b.anchors,0),chains=set.bands.reduce((a,b)=>a+b.chained,0);
   assert.ok(n>0&&chains/n>=.80,'A set/environment has insufficient sampled chained replacements');
  }
  console.log(JSON.stringify({playerPracticeAvailability:'passed',setsAndEnvironments:report.length,total,report}));
 }
 assert.equal(await fingerprint(),published,'Acceptance never regenerates existing Dailies');
 const summary=Object.fromEntries(Object.entries(timings).map(([k,a])=>{const b=[...a].sort((x,y)=>x-y);return [k,{n:a.length,median_ms:b[Math.floor(b.length/2)],max_ms:b.at(-1)}];}));
 console.log(JSON.stringify({playerPracticeEndpoints:'passed',full,legacy:true,active:true,drain:true,replay:true,filtered:true,concurrentReroll:true,exhaustedReroll:true,matchedFilteredPicks:count.matchingPicks,timings:summary}));
}catch(error){
 console.error(JSON.stringify({playerPracticeAcceptance:'failed',stage,reason:/^[0-9A-Z]{5}$/.test(error?.code||'')?error.code:error?.code==='ERR_ASSERTION'?'assertion':'acceptance_failed'}));
 process.exitCode=1;
}finally{process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='off';await client.end();}
