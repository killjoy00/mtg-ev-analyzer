// Shared bounded serving-snapshot scan for offline filter metadata and facts.
// No query is issued by importing this module. Operators supply an explicit
// database connection, set, serving snapshot ID and expected revision.
export function validateFilterScope({snapshotId,revision,setId}){
 if(!/^[1-9][0-9]*$/.test(String(snapshotId))||!/^[0-9]+$/.test(String(revision))||typeof setId!=='string'||!/^[-a-z0-9]{2,40}$/.test(setId))throw Error('Explicit snapshot, revision and one set are required.');
 return {snapshotId:String(snapshotId),revision:String(revision),setId};
}
export async function requireFilterSnapshot(query,scope){
 const {snapshotId,revision,setId}=validateFilterScope(scope);
 const row=(await query("SELECT s.id::text,s.revision::text FROM draft_run_serving_snapshots s JOIN draft_run_serving_revision v ON v.singleton AND v.revision=s.revision WHERE s.id=$1::bigint AND s.revision=$2::bigint AND EXISTS(SELECT 1 FROM draft_run_serving_inventory i WHERE i.snapshot_id=s.id AND i.set_id=$3)",[snapshotId,revision,setId])).rows[0];
 if(!row||String(row.id)!==snapshotId||String(row.revision)!==revision)throw Error('Serving snapshot/revision changed or set has no eligible puzzles.');
}
const parse=value=>typeof value==='string'?JSON.parse(value):value;
export async function* scanFilterPuzzles(query,scope,{batchSize=500}={}){
 const {snapshotId,revision,setId}=validateFilterScope(scope);
 if(!Number.isInteger(batchSize)||batchSize<1||batchSize>1000)throw Error('Invalid filter batch size.');
 let cursor='';
 // Select membership via indexed IDs and authoritative exact source joins.
 // Use the database's own ordering for the cursor; never split by a guessed
 // time/pick cutoff or expose payloads in logs.
 for(;;){
  const page=(await query("WITH page AS MATERIALIZED (SELECT puzzle_id,source_draft_hash,set_id FROM draft_run_serving_inventory WHERE snapshot_id=$1::bigint AND set_id=$2 AND puzzle_id>$3 ORDER BY puzzle_id LIMIT $4::int) SELECT i.puzzle_id,i.source_draft_hash,i.set_id,p.pick_number,p.candidate_count,p.payload,CASE WHEN p.source_snapshot_id IS NOT NULL THEN st.event_type ELSE lt.event_type END AS source_event_type,CASE WHEN p.source_snapshot_id IS NOT NULL THEN st.wins ELSE lt.wins END AS source_wins,CASE WHEN p.source_snapshot_id IS NOT NULL THEN st.losses ELSE lt.losses END AS source_losses FROM page i JOIN draft_run_verified_puzzles p ON p.puzzle_id=i.puzzle_id COLLATE \"default\" LEFT JOIN corpus_source_snapshot_trajectories st ON st.source_snapshot_id=p.source_snapshot_id AND st.source_draft_hash=p.source_draft_hash AND st.qualified AND st.included LEFT JOIN corpus_trophy_trajectories lt ON p.source_snapshot_id IS NULL AND lt.set_id=p.set_id AND lt.corpus_version=p.corpus_version AND lt.source_draft_hash=p.source_draft_hash AND lt.qualified AND lt.included WHERE p.pack_number=1 ORDER BY i.puzzle_id",[snapshotId,setId,cursor,batchSize])).rows;
  if(!page.length)break;
  const next=page.at(-1).puzzle_id;
  if(typeof next!=='string'||!next||next===cursor||new Set(page.map(r=>r.puzzle_id)).size!==page.length)throw Error('Invalid filter scan cursor or duplicate puzzle.');
  cursor=next;
  yield page.map(row=>{
    const payload=parse(row.payload);
    if(!payload||typeof payload!=='object')throw Error('Invalid verified puzzle payload.');
    return {...payload,puzzle_id:row.puzzle_id,set_id:row.set_id,source_draft_hash:row.source_draft_hash,pick_number:Number(row.pick_number),candidate_count:Number(row.candidate_count),source_event_type:row.source_event_type,source_wins:row.source_wins,source_losses:row.source_losses};
  });
  if(page.length<batchSize)break;
 }
 await requireFilterSnapshot(query,{snapshotId,revision,setId});
}
