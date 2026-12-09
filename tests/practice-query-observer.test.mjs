import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectPracticeWait,practiceQueryPhase,observePracticePreparation} from './support/practice-query-observer.mjs';

test('observer phase labels never include SQL or parameters',()=>{
 assert.equal(practiceQueryPhase('INSERT INTO draft_run_player_practice_predictions(batch_id) SELECT private_data'),'prediction_insert');
 assert.equal(practiceQueryPhase('UPDATE draft_run_player_practice_batches SET row_count=$2'),'batch_finalize');
 assert.equal(practiceQueryPhase('SELECT private_data'),'other');
});
test('wait inspection is scoped to the writer and excludes raw statement or backend identifiers',async()=>{
 const result=await inspectPracticeWait(async(sql,params)=>{
  assert.deepEqual(params,[123]);assert.match(sql,/pg_blocking_pids/);assert.match(sql,/pg_locks/);assert.match(sql,/pg_stat_activity/);
  return {rows:[{state:'active',wait_event_type:'Lock',wait_event:'transactionid',blocker_count:1,
   waiting_locks:[{locktype:'transactionid',mode:'ShareLock',n:1,pid:456}],
   blockers:[{backend_type:'client backend',state:'idle in transaction',wait_event_type:'Client',statement_class:'update',n:1,query:'private data'}],
   parallel_workers:0,query:'private data',pid:123}]};
 },123);
 assert.equal(result.waitType,'Lock');assert.equal(result.blockerCount,1);
 assert.deepEqual(result.waitingLocks,[{type:'transactionid',mode:'ShareLock',count:1}]);
 assert.doesNotMatch(JSON.stringify(result),/private data|123|456/);
});
test('diagnostic failure never changes the query result or its deadline',async()=>{
 const logs=[],client={query:async sql=>sql.includes('pg_backend_pid')?{rows:[{pid:123}]}:Promise.reject(Error('Query read timeout'))};
 const observer={connect:async()=>{throw Error('private connection');},end:async()=>{}};
 await assert.rejects(observePracticePreparation(client,observer,c=>c.query('INSERT INTO draft_run_player_practice_predictions private'),{log:x=>logs.push(x)}),/Query read timeout/);
 assert.equal(logs[0].practiceQueryObservation,'unavailable');
 assert.equal(logs[1].reason,'client_query_timeout');
 assert.equal(logs[1].phase,'prediction_insert');
 assert.doesNotMatch(JSON.stringify(logs),/private/);
});
