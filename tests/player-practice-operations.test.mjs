import test from 'node:test';
import assert from 'node:assert/strict';
import {practiceConnectionOptions,withPracticePreparationLock,requirePracticeRevision,classifyPracticeFailure,practicePreparationFailureReason,deferredRatingStatus,practiceDeferralStatus,preparationDurationClass} from '../scripts/packone-materialize-player-practice.mjs';
import {consecutivePreparationFailures,inspectPracticeMaintenance} from '../scripts/player-practice-maintenance-status.mjs';
test('bounded native connection and query deadlines',()=>{
 const options=practiceConnectionOptions('fixture');
 assert.equal(options.connectionTimeoutMillis,30000);
 assert.ok(options.query_timeout>options.statement_timeout&&options.query_timeout<=660000);
 assert.equal(options.keepAlive,true);
});
test('producer lock serializes work, waits only within the deadline and unlocks on ordinary failure',async()=>{
 let calls=[],time=0,attempts=0;
 const client={query:async(sql,args)=>{calls.push(sql);assert.deepEqual(args,[2018,71207]);return {rows:[sql.includes('try_advisory')?{locked:++attempts===2}:{unlocked:true}]};}};
 assert.equal(await withPracticePreparationLock(client,async()=>42,{now:()=>time,sleep:async ms=>{time+=ms;}}),42);
 assert.equal(calls.length,3);assert.match(calls.at(-1),/advisory_unlock/);
 attempts=1;calls=[];
 await assert.rejects(withPracticePreparationLock(client,async()=>{throw Error('fixture ordinary failure');}),/ordinary failure/);
 assert.match(calls.at(-1),/advisory_unlock/);
 attempts=1;calls=[];
 await assert.rejects(withPracticePreparationLock(client,async()=>{throw Error('Query read timeout');}),/Query read timeout/);
 assert.equal(calls.length,1,'Do not queue more work on a timed-out connection');
 time=0;calls=[];
 const busy={query:async sql=>{calls.push(sql);return {rows:[{locked:false}]};}};
 await assert.rejects(withPracticePreparationLock(busy,async()=>assert.fail('Cannot prepare without lock'),{waitMs:10,now:()=>time,sleep:async ms=>{time+=ms;}}),{practiceFailure:'lock_busy'});
 assert.equal(time,10);assert.equal(calls.length,2);
});
test('monitoring exposes categories only and excludes inactive legacy activity',async()=>{
 assert.equal(deferredRatingStatus(19,19),'insufficient_volume');
 assert.equal(deferredRatingStatus(20,1),'normal');
 assert.equal(deferredRatingStatus(20,2),'elevated_deferral');
 assert.throws(()=>deferredRatingStatus(1,2));
 assert.equal(preparationDurationClass(817000),'5_to_15m');
 const status=await practiceDeferralStatus(async sql=>{
  assert.match(sql,/event_name='game_started'/);assert.match(sql,/practice_rating_deferred/);
  return {rows:[{total:20,deferred:2}]};
 });
 assert.equal(status,'elevated_deferral');
});
test('bounded maintenance history skips dormant and development runs',async()=>{
 assert.equal(consecutivePreparationFailures('success',['failure','failure']),'healthy');
 assert.equal(consecutivePreparationFailures('failure',['skipped','failure']),'consecutive_failures');
 const paths=[];
 const status=await inspectPracticeMaintenance({token:'fixture',runId:'10',current:'failure',fetcher:async url=>{
  paths.push(url);
  const data=url.includes('/workflows/')?{workflow_runs:[{id:10,event:'schedule'},{id:9,event:'workflow_dispatch'},{id:8,event:'schedule'},{id:7,event:'workflow_run'}]}:
   {jobs:[{name:'precompute',conclusion:url.includes('/8/')?'skipped':'failure'}]};
  return {ok:true,json:async()=>data};
 }});
 assert.equal(status,'consecutive_failures');assert.equal(paths.length,3);
});

test('revision interruptions are sanitized, checked after failure and never queried on dead connections',async()=>{
 let calls=0;
 const q=async(sql,params)=>{calls++;return {rows:sql.includes('revision=$1')?params[0]==='7'?[{revision:'7'}]:[]:[{revision:'7'}]};};
 await requirePracticeRevision(q,'7',{lock:true});
 await assert.rejects(requirePracticeRevision(q,'6'),{practiceFailure:'revision_changed'});
 const original=Object.assign(Error('private details'),{code:'23505'});
 assert.equal(await classifyPracticeFailure(q,'7',original),original);
 assert.equal(practicePreparationFailureReason(await classifyPracticeFailure(q,'6',original)),'revision_changed');
 const before=calls,timeout=Error('Query read timeout');
 assert.equal(await classifyPracticeFailure(q,'6',timeout),timeout);
 assert.equal(calls,before);
 assert.equal(practicePreparationFailureReason(timeout),'connection_unavailable');
 assert.equal(practicePreparationFailureReason(Error('private details')),'precompute_failed');
});
