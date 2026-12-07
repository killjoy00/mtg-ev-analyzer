// Read-only schema gate for an already-active/draining deployment. Missing
// prediction *batches* must not prevent an unrelated security/backend hotfix.
// Only the separately authorized activation path can install these migrations.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
export async function verifyPlayerPracticeSchema(query,root='.'){
 const names=['0100_player_practice_predictions.sql','0101_player_practice_measurement_receipts.sql'];
 const result=await query(`SELECT name,sha256,state FROM pack1_applied_migrations WHERE name IN ('0100_player_practice_predictions.sql','0101_player_practice_measurement_receipts.sql')`,[]);
 if(result.rows.length!==names.length)throw Error('Practice schema migration ledger incomplete');
 for(const name of names){
  const expected=createHash('sha256').update(fs.readFileSync(root+'/migrations/'+name)).digest('hex');
  const row=result.rows.find(r=>r.name===name);
  if(row?.state!=='applied'||row.sha256!==expected)throw Error('Practice migration identity mismatch');
 }
 const row=(await query(`SELECT
  to_regclass('public.draft_run_player_practice_batches') IS NOT NULL
  AND to_regclass('public.draft_run_player_practice_predictions') IS NOT NULL
  AND to_regprocedure('public.pack1_finalize_player_practice_batch()') IS NOT NULL
  AND to_regprocedure('public.pack1_guard_player_practice_prediction()') IS NOT NULL
  AND pg_get_viewdef(to_regclass('public.draft_run_measurements'),true) LIKE '%player-practice-v1%'
  AND (SELECT count(*)=4 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled='O'
   AND tgname IN ('player_practice_batch_finalize','player_practice_prediction_insert_guard','player_practice_prediction_update_guard','player_practice_prediction_delete_guard')
   AND tgrelid IN (to_regclass('public.draft_run_player_practice_batches'),to_regclass('public.draft_run_player_practice_predictions'))) ok`,[])).rows[0];
 if(row?.ok!==true&&row?.ok!=='t')throw Error('Practice schema prerequisites unavailable');
 return true;
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  const {query}=await import('../worker/growth-function.js');
  await verifyPlayerPracticeSchema(query);
  console.log('Practice schema prerequisites verified (no rating data mutated).');
 }catch{console.error('Practice schema verification failed.');process.exitCode=1;}
}
