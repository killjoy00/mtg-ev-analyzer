// node scripts/load_all_trophies.mjs CONNECTION_FILE [IMPORT_DIR] [--validate-only]
// Direct reviewed connections only: the remote /v1/trophy-import load path is retired.
// Stream artifacts; preserve existing payloads; resume additive inserts safely.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';
import {createHash} from 'node:crypto';
import {validateDraftRunPuzzle, interestingDraftRunPuzzle, draftRunDifficulty, DRAFT_RUN_CORPUS_VERSION, V5_CORPUS_VERSION, V5_CONTEXT_MODEL_VERSION, V6_CORPUS_VERSION, V6_CONTEXT_MODEL_VERSION, V7_CORPUS_VERSION, V7_CONTEXT_MODEL_VERSION} from '../draft-run.mjs';
import {verifyProvenance as verifyV7NewSet} from './v7-new-set-import.mjs';
import {refreshServingStatistics} from '../worker/serving-statistics.mjs';
import {corpusDatabase} from './neon-corpus-db.mjs';
import {sameSourceSnapshotManifest} from './source-snapshot-manifest.mjs';
import {verifyStagedSnapshot} from './verify-staged-snapshot.mjs';
import {checkTrophyDecks} from './trophy-deck-coverage.mjs';
import {scoreImportedPuzzles} from './score-puzzle-selection.mjs';
import {readCatalogCopyArtifacts,storeCopyArtifact} from './lab-copy-outcome-ingest.mjs';
if(process.argv[2]?.startsWith('https://'))throw Error('Remote trophy import is disabled; pass a reviewed direct connection file.');
const directory=process.argv[3]||'generated/trophy-import';
const catalog=JSON.parse(fs.readFileSync(path.join(directory,'catalog.json')));
const uncappedModel={[V5_CORPUS_VERSION]:V5_CONTEXT_MODEL_VERSION,[V6_CORPUS_VERSION]:V6_CONTEXT_MODEL_VERSION}[catalog.corpus_version];
if(uncappedModel && catalog.sets.some(s=>s.model_version!==uncappedModel||s.training_mode!=='all-qualified'||s.training_cap!==null||!Number.isInteger(s.training_drafts)||s.training_drafts<1||s.training_drafts!==s.qualified_training_drafts))throw Error(`Mixed, capped, or incomplete ${uncappedModel} training evidence`);
const registry=JSON.parse(fs.readFileSync('corpus/draft-run/catalog.json'));
const policy=JSON.parse(fs.readFileSync('data/selection-policy.json'));
const supported=s=>!policy.retired_set_fingerprints.includes(createHash('sha256').update(String(s).toLowerCase()).digest('hex'));
if(catalog.requested_sets.some(s=>!supported(s))||catalog.sets.some(s=>!supported(s.id)))throw Error('Import contains a permanently retired environment');
const allowed=new Set(registry.sets.map(s=>s.id));
// While v7 is served the importer builds v10/v6 parents (scripts/importer_identity.py).
// They are inputs to the v7 rescoring build, never served as they are.
if(DRAFT_RUN_CORPUS_VERSION===V7_CORPUS_VERSION&&catalog.corpus_version===V6_CORPUS_VERSION)throw Error('Import holds v7 parent puzzles; rescore them with the v7 new-set build before loading');
if(!catalog.complete || Object.keys(catalog.errors).length || catalog.corpus_version!==DRAFT_RUN_CORPUS_VERSION) throw Error('Incomplete or incompatible import');
// A v7 import is a new set rescored by the v7 new-set build (scripts/v7-new-set-import.mjs)
// and must carry that provenance; the checked-in baseline registry is still the v10 one.
const v7Import=catalog.corpus_version===V7_CORPUS_VERSION;
if(v7Import)for(const s of catalog.sets)verifyV7NewSet(s);
if(catalog.sets.some(s=>s.model_version!==(v7Import?V7_CONTEXT_MODEL_VERSION:registry.model_version)))throw Error('Import and baseline model versions differ');
if(new Set(catalog.requested_sets).size!==catalog.sets.length || catalog.sets.some(s=>!catalog.requested_sets.includes(s.id)))throw Error('Set accounting mismatch');
async function hash(file) { const h=createHash('sha256'); for await(const c of fs.createReadStream(file)) h.update(c);return h.digest('hex'); }
async function* records(file) { const lines=readline.createInterface({input:fs.createReadStream(file).pipe(zlib.createGunzip()),crlfDelay:Infinity});for await(const line of lines) if(line)yield JSON.parse(line); }
function fileFor(s,key) {if(!/^[a-z0-9-]+$/.test(s.id)||path.basename(s[key])!==s[key])throw Error('Unsafe artifact path');return path.join(directory,s.id,s[key]);}
const copyArtifacts=await readCatalogCopyArtifacts(directory,catalog);
// Every file is checked before any SQL mutation, including excluded-trophy accounting.
for(const s of catalog.sets) {
  if(!/^[a-f0-9]{64}$/.test(s.source_snapshot_id||'')||!/^premier-(modern-skill-buckets|historical-arena-rank)-v1$/.test(s.schema_version||''))throw Error('Missing or invalid source snapshot identity: '+s.id);
  for(const key of ['puzzle_file','ledger_file'])if(await hash(fileFor(s,key))!==s[key+'_sha256'])throw Error('Checksum mismatch: '+s.id);
  let total=0, included=0, qualified=0, decisions=0, additional=0;const sources=new Map();
  for await(const d of records(fileFor(s,'ledger_file'))) {
    if(sources.has(d.draft_id)||!['included','excluded'].includes(d.status))throw Error('Duplicate or invalid trophy ledger');
    sources.set(d.draft_id,d);total++;included+=d.status==='included';qualified+=Boolean(d.qualified);decisions+=d.puzzles||0;additional+=d.additional_puzzles||0;
  }
  if(total!==s.source_trophies||included!==s.included_trophies||qualified!==s.qualified_trophies||total-included!==s.excluded_trophies||decisions!==s.total_puzzles||additional!==s.additional_puzzles)throw Error('Trophy accounting mismatch: '+s.id);
  const byHash=new Map([...sources.values()].filter(d=>d.qualified).map(d=>[d.source_draft_hash,d]));const counts=new Map();let count=0;let last='';
  for await(const p of records(fileFor(s,'puzzle_file'))) {
    if(!validateDraftRunPuzzle(p)||p.set_id!==s.id||!byHash.has(p.source_draft_hash)||p.puzzle_id<=last||[...p.candidates,...p.prior_picks].some(c=>!c.image_url?.startsWith('https://')))throw Error('Invalid puzzle: '+s.id);
    const d=byHash.get(p.source_draft_hash);
    const expected=createHash('sha256').update(`${DRAFT_RUN_CORPUS_VERSION}|${s.source_snapshot_id}|${s.id}|${d.draft_id}|${p.pick_number}`).digest('hex').slice(0,32);
    if(p.puzzle_id!==expected||p.source_snapshot_id!==s.source_snapshot_id||p.source_fingerprint!==d.source_fingerprint)throw Error('Puzzle provenance mismatch');
    last=p.puzzle_id;count++;counts.set(p.source_draft_hash,(counts.get(p.source_draft_hash)||0)+1);
  }
  if(count!==s.additional_puzzles||[...byHash].some(([h,d])=>(counts.get(h)||0)!==d.additional_puzzles))throw Error('Puzzle accounting mismatch');
  console.log(s.id,count,'additional decisions validated');
  await checkTrophyDecks(s.id,counts,DRAFT_RUN_CORPUS_VERSION);
}
if(process.argv.includes('--validate-only'))process.exit(0);
const query=corpusDatabase(process.argv[2]);
const stageOnly=process.argv.includes('--stage-only');
async function batchInsert(puzzles,sourceSnapshotId) {
  const {insertTrophyBatch}=await import('../worker/trophy-import.mjs');
  const added=await insertTrophyBatch(query,puzzles,{sourceSnapshotId});
  await scoreImportedPuzzles(query,puzzles);
  return added;
}
async function loadSet(s) {
  if(!s.total_puzzles)return;
  const existing=(await query('SELECT corpus_version FROM corpus_set_versions WHERE set_id=$1 AND corpus_version=$2',[s.id,DRAFT_RUN_CORPUS_VERSION])).rows[0];
  if(existing?.corpus_version!==DRAFT_RUN_CORPUS_VERSION)throw Error('Baseline environment missing: '+s.id);
  const snapshotManifest=JSON.stringify({full_import:s});
  const snapshot=(await query(`INSERT INTO corpus_source_snapshots(
    source_snapshot_id,set_id,event_type,corpus_version,schema_version,draft_sha256,game_sha256,draft_etag,game_etag,
    draft_last_modified,game_last_modified,importer_identity,model_identity,manifest,lifecycle_status)
    VALUES($1,$2,'PremierDraft',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,'Blocked')
    ON CONFLICT(source_snapshot_id) DO NOTHING
    RETURNING source_snapshot_id,manifest,lifecycle_status`,
    [s.source_snapshot_id,s.id,DRAFT_RUN_CORPUS_VERSION,s.schema_version,s.source_archive.sha256,s.skill_source.sha256,
     s.source_archive.etag||null,s.skill_source.etag||null,s.source_archive.last_modified||null,s.skill_source.last_modified||null,
     s.import_version,s.model_version,snapshotManifest])).rows[0]
    ||(await query('SELECT source_snapshot_id,manifest,lifecycle_status FROM corpus_source_snapshots WHERE source_snapshot_id=$1',[s.source_snapshot_id])).rows[0];
  if(snapshot?.source_snapshot_id!==s.source_snapshot_id||!sameSourceSnapshotManifest(snapshot?.manifest,snapshotManifest))throw Error('Existing source snapshot differs; immutable snapshot cannot be rewritten: '+s.id);
  if(stageOnly&&snapshot.lifecycle_status==='Candidate') {
    async function* existingLedger() {
      for await(const d of records(fileFor(s,'ledger_file')))yield {source_draft_hash:d.source_draft_hash||createHash('sha256').update(`${s.id}|${d.draft_id}`).digest('hex').slice(0,32),event_type:'PremierDraft',wins:d.wins??7,losses:d.losses??null,qualified:d.qualified,included:d.status==='included',puzzle_count:d.puzzles||0,exclusion_reason:d.reason||d.trajectory_limit||null};
    }
    const verified=await verifyStagedSnapshot(query,s,records(fileFor(s,'puzzle_file')),existingLedger());
    console.log(s.id,JSON.stringify(verified),'immutable Candidate verified; import skipped');
    return;
  }
  let batch=[],added=0;
  for await(const p of records(fileFor(s,'puzzle_file'))) {batch.push(p);if(batch.length===250){added+=await batchInsert(batch,s.source_snapshot_id);batch=[];}}
  if(batch.length)added+=await batchInsert(batch,s.source_snapshot_id);
  const actual=(await query('SELECT count(*)::int puzzles FROM draft_run_verified_puzzles WHERE set_id=$1 AND corpus_version=$2 AND source_snapshot_id=$3',[s.id,DRAFT_RUN_CORPUS_VERSION,s.source_snapshot_id])).rows[0];
  if(Number(actual.puzzles)!==s.total_puzzles)throw Error('Database count does not match verified import: '+s.id);
  let ledgerBatch=[];
  const save=async()=>{if(!ledgerBatch.length)return;await query(`INSERT INTO corpus_source_snapshot_trajectories(source_snapshot_id,source_draft_hash,event_type,wins,losses,qualified,included,puzzle_count,exclusion_reason) SELECT $1,x.* FROM jsonb_to_recordset($2::jsonb) AS x(source_draft_hash text,event_type text,wins smallint,losses smallint,qualified boolean,included boolean,puzzle_count integer,exclusion_reason text) ON CONFLICT(source_snapshot_id,source_draft_hash) DO UPDATE SET losses=EXCLUDED.losses,qualified=EXCLUDED.qualified,included=EXCLUDED.included,puzzle_count=EXCLUDED.puzzle_count,exclusion_reason=EXCLUDED.exclusion_reason`,[s.source_snapshot_id,JSON.stringify(ledgerBatch)]);ledgerBatch=[];};
  for await(const d of records(fileFor(s,'ledger_file'))){ledgerBatch.push({source_draft_hash:d.source_draft_hash||createHash('sha256').update(`${s.id}|${d.draft_id}`).digest('hex').slice(0,32),event_type:'PremierDraft',wins:d.wins??7,losses:d.losses??null,qualified:d.qualified,included:d.status==='included',puzzle_count:d.puzzles||0,exclusion_reason:d.reason||d.trajectory_limit||null});if(ledgerBatch.length===1000)await save();}await save();
  if(stageOnly)await query("UPDATE corpus_set_versions SET manifest=jsonb_set(manifest,'{full_import}',$3::jsonb),manifest_updated_at=now(),last_successful_import=now() WHERE set_id=$1 AND corpus_version=$2",[s.id,DRAFT_RUN_CORPUS_VERSION,JSON.stringify(s)]);
  else await query("UPDATE draft_run_verified_sets SET manifest=jsonb_set(manifest,'{full_import}',$2::jsonb) WHERE set_id=$1",[s.id,JSON.stringify(s)]);
  await query("UPDATE corpus_sources SET import_status='complete',last_error=NULL WHERE set_id=$1 AND event_type='PremierDraft'",[s.id]);
  console.log(s.id,added,'inserted;',actual.puzzles,'available');
}
let next=0;
await Promise.all(Array.from({length:4},async()=>{while(next<catalog.sets.length)await loadSet(catalog.sets[next++]);}));
// v7 ratings (gameplay-risk-v1), as the v7 release prepares them for every stored set.
if(v7Import){
  const difficultyPolicy=JSON.parse(fs.readFileSync('data/v7-difficulty-policy.json'));
  for(const s of catalog.sets)if(s.total_puzzles){
    const r=(await query('SELECT pack1_prepare_v7_difficulty($1,$2::jsonb)::int inserted',[s.id,JSON.stringify(difficultyPolicy)])).rows[0];
    console.log(s.id,Number(r.inserted),'v7 difficulty ratings prepared');
  }
}
await refreshServingStatistics(query);
if(copyArtifacts.length){
  // The optional editorial schema may not yet have been released. Keep
  // the reviewed aggregate artifact available for recovery; never block
  // the main game's Candidate ingestion for unavailable Lab storage.
  const storage=(await query("SELECT to_regclass('public.pack1_lab_copy_outcomes') IS NOT NULL AS ready")).rows[0]?.ready;
  if(storage===true||storage==='t'){
    for(const artifact of copyArtifacts){
      try{await storeCopyArtifact(query,artifact);}
      catch{console.warn(artifact.set_id+': Lab outcome retention failed; verified candidate corpus preserved');}
    }
  }else console.warn('Lab outcome storage not installed; reviewed artifact retained');
}
console.log('All verified supplements loaded; prior payloads preserved; serving statistics refreshed.');
