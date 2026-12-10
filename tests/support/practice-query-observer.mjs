// Isolated CI only. Record bounded, aggregate PostgreSQL wait evidence for
// the exact producer connection. Never publish SQL text, backend IDs, query
// arguments, connection strings or application-provided labels.
const WAIT_SQL=`WITH blockers AS MATERIALIZED (SELECT pg_blocking_pids($1::int) pids)
 SELECT a.state,a.wait_event_type,a.wait_event,cardinality(b.pids)::int blocker_count,
  (SELECT coalesce(jsonb_agg(to_jsonb(l)),'[]'::jsonb) FROM (
    SELECT locktype,mode,count(*)::int n FROM pg_locks WHERE pid=a.pid AND NOT granted GROUP BY locktype,mode
  ) l) waiting_locks,
  (SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM (
    SELECT backend_type,state,wait_event_type,
     CASE WHEN lower(ltrim(query)) LIKE 'insert%' THEN 'insert'
          WHEN lower(ltrim(query)) LIKE 'update%' THEN 'update'
          WHEN lower(ltrim(query)) LIKE 'delete%' THEN 'delete'
          WHEN lower(ltrim(query)) LIKE 'select%' THEN 'select'
          WHEN lower(ltrim(query)) LIKE 'alter%' THEN 'alter'
          WHEN lower(ltrim(query)) LIKE 'create%' THEN 'create'
          WHEN lower(ltrim(query)) LIKE 'vacuum%' THEN 'vacuum'
          ELSE 'other' END statement_class,count(*)::int n
    FROM pg_stat_activity WHERE pid=ANY(b.pids) GROUP BY 1,2,3,4
  ) x) blockers,
  (SELECT count(*)::int FROM pg_stat_activity WHERE leader_pid=a.pid) parallel_workers
 FROM pg_stat_activity a CROSS JOIN blockers b WHERE a.pid=$1::int`;
const enumLabel=value=>typeof value==='string'&&/^[A-Za-z0-9_ ()-]{1,64}$/.test(value)?value:null;
const smallCount=value=>Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null;
const array=value=>Array.isArray(value)?value:[];
export async function inspectPracticeWait(query,pid){
 const row=(await query(WAIT_SQL,[pid])).rows[0];
 if(!row)return {state:'backend_missing',waitType:null,wait:null,blockerCount:0,waitingLocks:[],blockers:[],parallelWorkers:0};
 return {
  state:enumLabel(row.state),waitType:enumLabel(row.wait_event_type),wait:enumLabel(row.wait_event),
  blockerCount:smallCount(row.blocker_count),
  waitingLocks:array(row.waiting_locks).map(l=>({type:enumLabel(l.locktype),mode:enumLabel(l.mode),count:smallCount(l.n)})),
  blockers:array(row.blockers).map(b=>({type:enumLabel(b.backend_type),state:enumLabel(b.state),waitType:enumLabel(b.wait_event_type),statementClass:enumLabel(b.statement_class),count:smallCount(b.n)})),
  parallelWorkers:smallCount(row.parallel_workers),
 };
}
export function practiceQueryPhase(sql){
 const s=typeof sql==='string'?sql.trim():typeof sql?.text==='string'?sql.text.trim():'';
 if(/^BEGIN\b/i.test(s))return 'begin';
 if(/^COMMIT\b/i.test(s))return 'commit';
 if(/^ROLLBACK\b/i.test(s))return 'rollback';
 if(s.includes('pg_try_advisory_lock'))return 'preparation_lock';
 if(s.includes('pg_advisory_unlock'))return 'preparation_unlock';
 if(s.includes('jsonb_agg(to_jsonb(c) ORDER BY c.set_id)'))return 'context';
 if(s.includes('pack1_build_serving_snapshot('))return 'snapshot_build';
 if(/^INSERT INTO draft_run_player_practice_batches\b/.test(s))return 'batch_claim';
 if(/^INSERT INTO draft_run_player_practice_predictions\b/.test(s))return 'prediction_insert';
 if(/^UPDATE draft_run_player_practice_batches\b/.test(s))return 'batch_finalize';
 if(/^DELETE FROM draft_run_player_practice_batches\b/.test(s))return 'retention_delete';
 if(s.includes('FROM draft_run_player_practice_batches b WHERE'))return 'batch_validate';
 if(s.includes('JOIN draft_run_player_practice_batches b ON'))return 'rating_scope';
 if(s.includes('EXCEPT SELECT p.puzzle_id'))return 'membership_verify';
 if(s.includes('SELECT count(*)::int n FROM draft_run_serving_inventory'))return 'inventory_count';
 if(s.includes('FROM draft_run_serving_revision'))return 'revision_check';
 return 'other';
}
const failureClass=error=>error?.message==='Query read timeout'?'client_query_timeout':
 /^[0-9A-Z]{5}$/.test(error?.code||'')?error.code:'query_failed';
// Work uses the same existing client and deadlines. The observer does not
// take application locks, retry queries, change SQL or interrupt the writer.
export async function observePracticePreparation(client,observer,work,{log=()=>{},intervalMs=5000,now=()=>performance.now()}={}){
 let pid,active=null,pending=null,unavailable=false,timer;
 const stats={};
 const disabled=()=>{if(!unavailable){unavailable=true;log({practiceQueryObservation:'unavailable'});}};
 try{
  pid=(await client.query('SELECT pg_backend_pid() pid')).rows[0]?.pid;
  if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Observer target unavailable');
  await observer.connect();
 }catch{disabled();}
 function sample(){
  if(unavailable||pending||!active)return;
  const target=active;
  pending=(async()=>{
   try{
    const evidence=await inspectPracticeWait((...a)=>observer.query(...a),pid);
    if(active!==target)return;
    const at=now(),signature=JSON.stringify(evidence);
    if(signature!==target.signature||at-target.lastSample>=60000){
     target.signature=signature;target.lastSample=at;
     log({practiceQueryObservation:'sample',phase:target.phase,elapsedMs:Math.round(at-target.started),...evidence});
    }
   }catch{disabled();}
  })().finally(()=>{pending=null;});
 }
 if(!unavailable){timer=setInterval(sample,intervalMs);timer.unref?.();}
 const observed={query:async(...args)=>{
  const phase=practiceQueryPhase(args[0]),started=now();
  const target={phase,started,lastSample:started,signature:null};
  active=target;
  try{return await client.query(...args);}
  catch(error){log({practiceQueryObservation:'failure',phase,reason:failureClass(error),elapsedMs:Math.round(now()-started)});throw error;}
  finally{
   const ms=Math.round(now()-started),s=stats[phase]??={count:0,totalMs:0,maxMs:0};
   s.count++;s.totalMs+=ms;s.maxMs=Math.max(s.maxMs,ms);
   if(active===target)active=null;
  }
 }};
 try{return await work(observed);}
 finally{
  clearInterval(timer);
  if(pending)await pending;
  await observer.end().catch(()=>{});
  log({practiceQueryObservation:'summary',observerAvailable:!unavailable,phases:stats});
 }
}
