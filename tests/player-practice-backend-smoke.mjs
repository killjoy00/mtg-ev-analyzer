// #2018 real API/SQL acceptance. Only the backend gate's short-lived
// disposable Neon branch is accepted. All published diagnostics are aggregate.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Client} from 'pg';
import {gameDateKey} from '../game-date.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {PLAYER_PRACTICE_DIFFICULTY_VERSION,comparablePlayerPracticeReroll} from '../worker/player-practice-difficulty.mjs';
import {loadPracticeContext,currentPracticeAnchor} from '../worker/player-practice-cache.mjs';
import {selectCachedDatabaseRun,loadCachedCustomSetMetadata} from '../worker/draft-run-selection.mjs';
import {countFilteredPractice} from '../worker/filtered-practice-service.mjs';
import {materializePracticeDay,verifyPracticeDay,refreshPractice,verifyPractice} from '../scripts/packone-materialize-player-practice.mjs';
import {maintainFilteredPractice} from '../scripts/filtered-practice-maintain.mjs';
if(!process.argv.includes('--dev-fixtures')||!process.env.PACK1_CI_CONNECTION||process.argv[2]!==process.env.PACK1_CI_CONNECTION||!process.env.CI_RESOURCE_EXPIRES||!/^br-[a-z0-9-]+$/.test(process.env.PACK1_CI_BRANCH_ID||''))
 throw Error('Requires the disposable backend gate connection and expiry');
const full=process.env.GITHUB_HEAD_REF==='feat/2018-player-practice-difficulty';
const connection=fs.readFileSync(process.argv[2],'utf8').trim();
process.env.DATABASE_URL=connection;
process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='off';
const client=new Client({connectionString:connection,statement_timeout:600000});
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
  assert.equal(result.status,expected,'Unexpected isolated API status');
  assert.doesNotMatch(JSON.stringify(data),privateFields,'Private prediction receipts must never reach clients');
  return data;
 };
 const day=gameDateKey(),guest=await call(growth,'/v1/session',{displayName:'QA calibrated Practice fixture'}),friend=await call(growth,'/v1/session',{displayName:'QA calibrated replay fixture'});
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
 const checkedMove=async(run,type='pack')=>{
  const old=await checkNew(run),index=run.answers.length;
  const result=await move(run,type);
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
  await q(fs.readFileSync('migrations/0100_player_practice_predictions.sql','utf8'));
  await q(fs.readFileSync('migrations/0101_player_practice_measurement_receipts.sql','utf8'));
 }
 stage='revision-recovery';
 const earlier=await loadPracticeContext(q,{day,corpusVersion:V});
 if(full){
  await q('SELECT pack1_bump_serving_revision()');
  await assert.rejects(loadPracticeContext(q,{day,corpusVersion:V}),e=>e.playerDailyReason==='serving_snapshot_unavailable');
 }
 stage='materialization';
 const clock=new Date(),started=performance.now();
 const refresh=full?await refreshPractice(client,clock):{days:[await materializePracticeDay(client,day,{environments:['powered-cube']})]};
 const verified=full?await verifyPractice(client,clock):[await verifyPracticeDay(client,day,{environments:['powered-cube']})];
 assert.ok(verified.every(d=>d.verified&&d.results.length>0));
 assert.ok(refresh.days.every(d=>d.results.length>0));
 const ctx=await loadPracticeContext(q,{day,corpusVersion:V});
 if(full)assert.notEqual(ctx.servingRevision,earlier.servingRevision,'Producer must recover the new serving revision');
 const repeated=await materializePracticeDay(client,day,{environments:['powered-cube']});
 assert.ok(repeated.results.length===1&&repeated.results.every(r=>r.reused));
 assert.equal(await fingerprint(),published,'Practice preparation must not touch any Daily schedule');
 console.log(JSON.stringify({playerPracticeMaterialization:'passed',full,days:verified.map(d=>({day:d.day,batches:d.results.length,predictions:d.results.reduce((n,r)=>n+r.rows,0)})),elapsedMs:Math.round(performance.now()-started)}));
 stage='active';
 process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='on';
 let cube=await start({environment:'powered-cube'},'active-start');
 await checkParity(cube,{environment:'powered-cube'});
 // The actual mode-aware path must retain frozen scores and two original-
 // anchored pack rerolls. Also exercise a saved session across drain mode.
 cube=await checkedMove(cube);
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
 stage='mixed-and-custom';
 if(full){
  let mixed=await start({},'active-mixed-start');await checkParity(mixed,{});
  mixed=await checkedMove(mixed,'set');
  const sets=await loadCachedCustomSetMetadata(q,V,day);assert.ok(sets.length>0);
  const chosen=[sets[0].set_id];
  const selected=await start({setIds:chosen},'active-sets-start');await checkParity(selected,{setIds:chosen});
  assert.equal(selected.current.set_id,chosen[0]);assert.equal(selected.rerolls.set,0);
 }
 // Rebuild only from already-retained facts if a revision invalidated
 // readiness. Never fetch external provider data in this acceptance suite.
 const maintenance=await maintainFilteredPractice(q,{sets:['powered-cube'],fetchPrintings:async()=>{throw Error('Missing retained filter facts');}});
 assert.equal(maintenance.status,'ready','Retained Cube filter facts must publish the current matrix');
 const filters={difficulty:['medium'],pickPosition:['early','middle','late']};
 const count=await countFilteredPractice(q,V,{environment:'powered-cube',setIds:[],filters,day});
 assert.ok(count.playable&&count.matchingPicks>=8&&count.unknownPicks===0);
 let filtered=await start({environment:'powered-cube',filters},'active-filtered-start');
 const filteredStored=await checkNew(filtered);
 assert.ok(filteredStored.difficulty_anchors.every(a=>a.current.band==='medium'));
 filtered=await checkedMove(filtered);assert.equal((await stored(filtered)).difficulty_anchors[0].current.band,'medium');
 await pickTrophy(filtered);
 assert.equal(await fingerprint(),published,'Acceptance never regenerates existing Dailies');
 const summary=Object.fromEntries(Object.entries(timings).map(([k,a])=>{const b=[...a].sort((x,y)=>x-y);return [k,{n:a.length,median_ms:b[Math.floor(b.length/2)],max_ms:b.at(-1)}];}));
 console.log(JSON.stringify({playerPracticeEndpoints:'passed',full,legacy:true,active:true,drain:true,replay:true,filtered:true,matchedFilteredPicks:count.matchingPicks,timings:summary}));
}catch(error){
 console.error(JSON.stringify({playerPracticeAcceptance:'failed',stage,reason:/^[0-9A-Z]{5}$/.test(error?.code||'')?error.code:error?.code==='ERR_ASSERTION'?'assertion':'acceptance_failed'}));
 process.exitCode=1;
}finally{process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='off';await client.end();}
