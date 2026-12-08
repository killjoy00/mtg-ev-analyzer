// DIAGNOSTIC ONLY (issue #1728 practice timeout): every 20 s, print non-idle
// sessions on the disposable CI branch with wait events and blockers. SQL text
// is this repository's own code (parameters are not shown); no credentials.
import {corpusDatabase} from './neon-corpus-db.mjs';
const query=corpusDatabase(process.argv[2]);
const SQL=`SELECT pid,state,backend_type,coalesce(wait_event_type,'-') wt,coalesce(wait_event,'-') w,
 extract(epoch FROM now()-xact_start)::int xact_s,extract(epoch FROM now()-query_start)::int query_s,
 pg_blocking_pids(pid) blocked_by,left(regexp_replace(query,'\\s+',' ','g'),160) q
 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
  AND (state IS DISTINCT FROM 'idle' OR xact_start IS NOT NULL) ORDER BY query_start`;
const LOCKS=`SELECT l.pid,l.locktype,l.mode,l.granted,coalesce(c.relname,l.relation::text,'-') rel
 FROM pg_locks l LEFT JOIN pg_class c ON c.oid=l.relation
 WHERE l.pid IN (SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND state IS DISTINCT FROM 'idle')
  AND (NOT l.granted OR l.locktype IN ('advisory','transactionid') OR l.mode IN ('ExclusiveLock','AccessExclusiveLock','ShareLock','RowExclusiveLock'))
 ORDER BY l.pid,l.granted`;
for(;;){
 const t=new Date().toISOString().slice(11,19);
 try{
  const rows=(await query(SQL)).rows;
  console.log(`[diag ${t}] sessions=${rows.length}`);
  for(const r of rows)console.log(`[diag ${t}] ${JSON.stringify(r)}`);
  if(rows.some(r=>r.query_s>=20)){for(const l of (await query(LOCKS)).rows)console.log(`[diag ${t}] lock ${JSON.stringify(l)}`);}
 }catch(e){console.log(`[diag ${t}] error ${String(e.message).slice(0,200)}`);}
 await new Promise(r=>setTimeout(r,20000));
}
