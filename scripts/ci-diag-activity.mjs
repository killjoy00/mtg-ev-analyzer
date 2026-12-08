// Diagnostic for #1728. Publish aggregate activity from the expiring CI database.
import {setTimeout as delay} from 'node:timers/promises';
import {corpusDatabase} from './neon-corpus-db.mjs';

const query=corpusDatabase(process.argv[2]);
const sample=`WITH active AS (
 SELECT state, coalesce(wait_event_type,'none') AS wait_type,
   coalesce(wait_event,'none') AS wait_event,
   extract(epoch FROM now()-query_start)::int AS elapsed_s,
   cardinality(pg_blocking_pids(pid)) AS blockers,
   CASE
     WHEN query LIKE 'INSERT INTO draft_run_player_practice_predictions%' THEN 'prediction_insert'
     WHEN query LIKE 'INSERT INTO draft_run_player_practice_batches%' THEN 'batch_insert'
     WHEN query LIKE 'UPDATE draft_run_player_practice_batches%' THEN 'batch_finalize'
     WHEN query ILIKE '%pack1_build_serving_snapshot%' THEN 'serving_snapshot'
     ELSE 'other'
   END AS operation
 FROM pg_stat_activity
 WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'
   AND (state IS DISTINCT FROM 'idle' OR xact_start IS NOT NULL)
) SELECT operation,state,wait_type,wait_event,count(*)::int AS sessions,
  max(elapsed_s) AS oldest_seconds,max(blockers) AS maximum_blockers
FROM active GROUP BY operation,state,wait_type,wait_event ORDER BY operation,state,wait_type,wait_event`;

for(;;) {
  try {
    const {rows}=await query(sample);
    console.log(JSON.stringify({diagnostic:'practice_activity',groups:rows}));
  } catch {
    console.log(JSON.stringify({diagnostic:'practice_activity',status:'sample_failed'}));
  }
  await delay(20000);
}
