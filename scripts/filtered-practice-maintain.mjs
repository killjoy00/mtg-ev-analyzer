// Custom Practice maintenance (#1992): keep every set ready for the current
// serving snapshot. Run by .github/workflows/filtered-practice-maintenance.yml
// on corpus completion, watchdog dispatch or manual recovery; one run at a time.
//
// Readiness belongs to one serving snapshot and revision. A revision change
// (corpus import, corpus release, live components, an Admin pick removal)
// makes a new snapshot, so each run:
//  1. builds or reuses the current snapshot;
//  2. for each set that is not ready, rebuilds cutoffs, matrix and values from
//     the stored per-pick facts when they cover the set and match the current
//     inputs; otherwise fetches exact printing metadata from Scryfall and
//     rescores the set;
//  3. deletes matrix, value and cutoff rows of superseded snapshots in small
//     batches, so the request-path snapshot pruning has little left to cascade.
//
// Logs carry set codes, counts and timings only: never a connection string,
// puzzle, source, draft or player identifier, payload or raw error body.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {loadServingSnapshot} from '../worker/draft-run-selection.mjs';
import {FILTER_LAYOUT_SHA256,FILTERED_PRACTICE_ATTRIBUTE_VERSION} from '../worker/filtered-practice-filters.mjs';
import {printingId} from '../worker/filtered-practice-details.mjs';
import {fetchExactPrintings,readPinnedPrintingMetadata,METADATA_SCHEMA} from './build-filtered-practice-metadata.mjs';
import {loadFilteredPracticeInputs,scoreFilteredPracticeSet} from './score-filtered-practice.mjs';
import {catalogLoaders} from '../corpus/trophy-decks/index.mjs';

const STRENGTH_DIR=new URL('../corpus/card-strength/',import.meta.url);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const elapsed=start=>Math.round(performance.now()-start);
const PRUNE_BATCH=5000;

// Finite failure classes only; a raw database or provider message can carry
// identifiers or values.
export function failureClass(error){
 const text=String(error?.message||'');
 if(error?.code==='40001'||/revision changed/i.test(text))return 'revision_changed';
 if(/Scryfall rate limit/.test(text))return 'scryfall_rate_limited';
 if(/Scryfall/.test(text))return 'scryfall_failed';
 if(/Pinned metadata does not cover/.test(text))return 'metadata_stale';
 if(/Incomplete or stale|processing is incomplete|matrix is incomplete/.test(text))return 'facts_incomplete';
 if(error?.code==='57014'||/timeout/i.test(text))return 'timeout';
 return 'failed';
}

// The strength table and trophy deck catalog digests the scorer would use now.
// Stored facts made from other inputs are stale and the set is rescored.
export async function currentInputDigests(setId,{strengthDir=STRENGTH_DIR,loaders=catalogLoaders}={}){
 const strengthFile=new URL(setId+'.json',strengthDir);
 const strength=fs.existsSync(strengthFile)?digest(fs.readFileSync(strengthFile)):null;
 let catalog=null;
 if(loaders[setId]){const {encoded}=await loaders[setId]();catalog=digest(encoded);}
 return {strength,catalog};
}

export async function servingSets(query,snapshotId){
 return (await query('SELECT DISTINCT set_id FROM draft_run_serving_inventory WHERE snapshot_id=$1::bigint ORDER BY set_id',[snapshotId])).rows.map(r=>r.set_id);
}

export async function readySets(query,snapshot){
 return new Set((await query(
  'SELECT set_id FROM draft_run_filtered_practice_ready WHERE snapshot_id=$1::bigint AND revision=$2::bigint AND layout_sha256=$3 AND attribute_version=$4',
  [snapshot.id,snapshot.revision,FILTER_LAYOUT_SHA256,FILTERED_PRACTICE_ATTRIBUTE_VERSION])).rows.map(r=>r.set_id));
}

// Stored facts can be reused when every pick in the set has them, all from one
// metadata pin, and their strength and deck inputs match the current ones.
export async function storedFacts(query,snapshotId,setId){
 const row=(await query(`SELECT count(*)::int AS picks,count(a.puzzle_id)::int AS covered,
   count(DISTINCT a.metadata_sha256)::int AS metadata_versions,min(a.metadata_sha256) AS metadata_sha256,
   count(DISTINCT a.strength_sha256)::int AS strength_versions,min(a.strength_sha256) AS strength_sha256,
   count(DISTINCT d.catalog_sha256)::int AS catalog_versions,min(d.catalog_sha256) AS catalog_sha256
  FROM draft_run_serving_inventory i
  LEFT JOIN draft_run_filtered_practice_facts a ON a.puzzle_id=i.puzzle_id COLLATE "default" AND a.attribute_version=$3
  LEFT JOIN draft_run_filtered_practice_decks d ON d.set_id=i.set_id AND d.source_draft_hash=i.source_draft_hash AND d.source_event_type=a.source_event_type AND d.attribute_version=$3
  WHERE i.snapshot_id=$1::bigint AND i.set_id=$2`,[snapshotId,setId,FILTERED_PRACTICE_ATTRIBUTE_VERSION])).rows[0];
 return {picks:Number(row.picks),covered:Number(row.covered),metadataVersions:Number(row.metadata_versions),metadata:row.metadata_sha256,
  strengthVersions:Number(row.strength_versions),strength:row.strength_sha256,catalogVersions:Number(row.catalog_versions),catalog:row.catalog_sha256};
}

export function reusable(stored,current){
 return stored.picks>0&&stored.covered===stored.picks&&stored.metadataVersions===1&&stored.strengthVersions<=1&&stored.catalogVersions<=1
  &&(stored.strength??null)===current.strength&&(current.catalog===null?stored.catalogVersions===0:stored.catalog===current.catalog);
}

// Exact printing IDs in the set's serving inventory, aggregated in the
// database so payloads never cross the network for this step.
async function printingInventory(query,snapshotId,setId){
 const rows=(await query("WITH entries AS (SELECT c->>'image_url' AS image_url FROM draft_run_serving_inventory i JOIN draft_run_verified_puzzles p USING(puzzle_id) CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.payload->'candidates')='array' THEN p.payload->'candidates' ELSE '[]'::jsonb END || CASE WHEN jsonb_typeof(p.payload->'prior_picks')='array' THEN p.payload->'prior_picks' ELSE '[]'::jsonb END) c WHERE i.snapshot_id=$1::bigint AND i.set_id=$2) SELECT image_url,count(*)::int AS entries FROM entries GROUP BY image_url",[snapshotId,setId])).rows;
 const ids=new Set();let unresolved=0;
 for(const row of rows){const id=printingId(row);if(id)ids.add(id);else unresolved+=Number(row.entries);}
 const puzzles=Number((await query('SELECT count(*)::int AS n FROM draft_run_serving_inventory WHERE snapshot_id=$1::bigint AND set_id=$2',[snapshotId,setId])).rows[0].n);
 if(!puzzles||!ids.size)throw Error('No selected printing inventory.');
 return {ids:[...ids].sort(),unresolved,puzzles};
}

async function rescore(query,snapshot,setId,{fetchPrintings=fetchExactPrintings,pinDir}){
 const t0=performance.now();
 const inventory=await printingInventory(query,snapshot.id,setId);
 const t1=performance.now();
 const fetched=await fetchPrintings(inventory.ids);
 const pin={schema:METADATA_SCHEMA,set_id:setId,source:{provider:'Scryfall',endpoint:'https://api.scryfall.com/cards/collection'},requested_ids:inventory.ids,missing_ids:fetched.missing,records:fetched.records,scan_coverage:{puzzles:inventory.puzzles,unresolved_entries:inventory.unresolved}};
 const bytes=Buffer.from(JSON.stringify(pin,null,2)+'\n');
 readPinnedPrintingMetadata(bytes,setId);
 if(pinDir)fs.writeFileSync(pinDir+'/'+setId+'.json',bytes);
 const t2=performance.now();
 const inputs=await loadFilteredPracticeInputs(setId,bytes);
 const scored=await scoreFilteredPracticeSet(query,{snapshotId:snapshot.id,revision:snapshot.revision,setId},inputs,{batchSize:500});
 return {action:'rescored',picks:scored.puzzles,printings:fetched.records.length,missing_printings:fetched.missing.length,
  strength_rated_picks:Number(scored.ready.strengthRatedPicks),inventory_ms:Math.round(t1-t0),metadata_ms:Math.round(t2-t1),score_ms:elapsed(t2)};
}

async function rebuild(query,snapshot,setId,stored){
 const t0=performance.now();
 const row=(await query('SELECT pack1_refresh_filtered_practice_set($1::bigint,$2::bigint,$3,$4,$5,$6) AS ready',
  [snapshot.id,snapshot.revision,setId,stored.metadata,stored.strength??null,stored.catalog??null])).rows[0];
 const ready=typeof row?.ready==='string'?JSON.parse(row.ready):row?.ready;
 if(!ready||Number(ready.scoredPicks)!==stored.picks)throw Error('Filtered Practice readiness count mismatch.');
 return {action:'rebuilt',picks:stored.picks,matrix_picks:Number(ready.matrixPicks),rebuild_ms:elapsed(t0)};
}

// Rows of snapshots from earlier revisions can never be read again: every
// request checks the current revision. Delete them in bounded batches.
export async function pruneSuperseded(query,currentRevision,{batch=PRUNE_BATCH,maxBatches=200}={}){
 let matrix=0,batches=0;
 for(;batches<maxBatches;batches++){
  const n=Number((await query(`WITH doomed AS (SELECT m.snapshot_id,m.puzzle_id FROM draft_run_filtered_practice_matrix m
    JOIN draft_run_serving_snapshots s ON s.id=m.snapshot_id WHERE s.revision<$1::bigint LIMIT $2::int)
   , gone AS (DELETE FROM draft_run_filtered_practice_matrix m USING doomed d WHERE m.snapshot_id=d.snapshot_id AND m.puzzle_id=d.puzzle_id RETURNING 1)
   SELECT count(*)::int AS n FROM gone`,[currentRevision,batch])).rows[0].n);
  matrix+=n;if(n<batch)break;
 }
 const small=async table=>Number((await query(`WITH gone AS (DELETE FROM ${table} x USING draft_run_serving_snapshots s WHERE s.id=x.snapshot_id AND s.revision<$1::bigint RETURNING 1) SELECT count(*)::int AS n FROM gone`,[currentRevision])).rows[0].n);
 return {matrix_rows:matrix,value_rows:await small('draft_run_filtered_practice_values'),cutoff_rows:await small('draft_run_filtered_practice_cutoffs'),ready_rows:await small('draft_run_filtered_practice_ready'),complete:batches<maxBatches};
}

export async function installed(query){
 return Boolean((await query("SELECT to_regprocedure('pack1_refresh_filtered_practice_set(bigint,bigint,text,text,text,text)') IS NOT NULL AND to_regclass('draft_run_filtered_practice_matrix') IS NOT NULL AS ok")).rows[0]?.ok);
}

export async function maintainFilteredPractice(query,{log=()=>{},sets:only=null,force=false,fetchPrintings,pinDir,loadSnapshot=loadServingSnapshot,digests=currentInputDigests,rescoreSet=rescore}={}){
 if(force&&!only?.length)throw Error('Forced rescoring needs explicit sets.');
 const started=performance.now();
 if(!await installed(query)){log({stage:'not-installed'});return {status:'not_installed'};}
 const t=performance.now();
 const snapshot=await loadSnapshot(query,DRAFT_RUN_CORPUS_VERSION,{readiness:true});
 log({stage:'snapshot',revision:String(snapshot.revision),snapshot_ms:elapsed(t)});
 const all=await servingSets(query,snapshot.id),ready=await readySets(query,snapshot);
 // Forced: rescore the named sets even when ready (after a fix that changes
 // their facts). They answer "updating" only while their facts are rewritten.
 const pending=all.filter(id=>(force||!ready.has(id))&&(!only||only.includes(id)));
 log({stage:'plan',sets:all.length,ready:ready.size,pending:pending.length});
 const results=[];let stop=false;
 for(const setId of pending){
  if(stop)break;
  try{
   const stored=await storedFacts(query,snapshot.id,setId),current=await digests(setId);
   let result=null;
   // Stored facts that no longer pass readiness (made before a derivation
   // fix, say) are rescored rather than retried on every run.
   if(!force&&reusable(stored,current))try{result=await rebuild(query,snapshot,setId,stored);}catch(error){if(failureClass(error)!=='facts_incomplete')throw error;}
   result??=await rescoreSet(query,snapshot,setId,{fetchPrintings,pinDir});
   results.push({set:setId,...result});log({stage:'set',set:setId,...result});
  }catch(error){
   const failure=failureClass(error);
   results.push({set:setId,failure});log({stage:'set',set:setId,failure});
   // A newer revision makes this snapshot obsolete; the next run starts over.
   // Do not keep calling Scryfall after it limits or fails.
   if(['revision_changed','scryfall_rate_limited','scryfall_failed'].includes(failure))stop=true;
  }
 }
 const tp=performance.now();
 const pruned=await pruneSuperseded(query,snapshot.revision);
 log({stage:'prune',...pruned,prune_ms:elapsed(tp)});
 const failed=results.filter(r=>r.failure);
 const summary={status:failed.length?'incomplete':'ready',revision:String(snapshot.revision),sets:all.length,
  ready_before:ready.size,processed:results.length-failed.length,failed:failed.map(r=>({set:r.set,failure:r.failure})),
  skipped:pending.length-results.length,total_ms:elapsed(started)};
 log({stage:'complete',...summary});
 return {...summary,results,pruned};
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const [connectionFile,...flags]=process.argv.slice(2);
 if(!connectionFile)throw Error('Usage: node scripts/filtered-practice-maintain.mjs CONNECTION_FILE [--sets=a,b] [--rescore] [--pins=DIR] [--summary=FILE]');
 const flag=name=>flags.find(f=>f.startsWith('--'+name+'='))?.slice(name.length+3);
 const chosen=(flag('sets')||'').split(',').map(x=>x.trim()).filter(Boolean),sets=chosen.length?chosen:null,force=flags.includes('--rescore');
 const {default:pg}=await import('pg');
 const connection=fs.readFileSync(connectionFile,'utf8').trim();
 const pool=new pg.Pool({connectionString:connection,max:1,ssl:{rejectUnauthorized:true}});
 // Long set rebuilds run in the background; never hold a lock indefinitely.
 pool.on('connect',client=>client.query("SET statement_timeout='15min'; SET lock_timeout='30s'; SET application_name='pack1-filtered-practice-maintenance'"));
 const query=(sql,params=[])=>pool.query(sql,params);
 const pinDir=flag('pins');if(pinDir)fs.mkdirSync(pinDir,{recursive:true});
 try{
  const summary=await maintainFilteredPractice(query,{log:record=>console.log(JSON.stringify(record)),sets,force,pinDir});
  const file=flag('summary');if(file)fs.writeFileSync(file,JSON.stringify(summary,null,2)+'\n');
  if(summary.status==='incomplete')process.exitCode=1;
 }catch(error){console.log(JSON.stringify({stage:'failed',failure:failureClass(error)}));process.exitCode=1;}
 finally{await pool.end();}
}
