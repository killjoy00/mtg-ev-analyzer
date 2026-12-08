// Issue #1728: the v7 parents of a set that is not stored yet.
//
// A v7 puzzle is a v10 parent rescored by the shipped v7 recipe
// (scripts/v7-corpus.mjs). For stored sets the parents come from the database
// (`v7-corpus.mjs export-parents`). A new set has none, so this reads the
// importer's own output (while v7 is served it builds the v10/v6 parent
// identity: scripts/importer_identity.py) and applies the same membership as
// the export: pack 1 (every stored puzzle), the model's pick window, and the
// loader's own validation. No database access.
//
//   node scripts/v7-new-set-parents.mjs IMPORT_DIR SET_ID OUT_DIR
//
// Writes, mode 0600 (they name puzzles; they leave a job only sealed):
//   OUT_DIR/parents-SET.jsonl   payloads, ordered by puzzle id (export-parents format)
//   OUT_DIR/rows-SET.json       the joint tables' parent rows (pool_aware_v7_joint_production.parent_rows)
// Prints counts and digests only.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {validateDraftRunPuzzle,interestingDraftRunPuzzle,V6_CORPUS_VERSION,V6_CONTEXT_MODEL_VERSION} from '../draft-run.mjs';
import selectionPolicy from '../data/selection-policy.json' with {type:'json'};

export const ROWS_FORMAT='v7-new-set-parent-rows-1';
const sha256=value=>createHash('sha256').update(value).digest('hex');

export function maxPick(setId,policy=selectionPolicy) {
  const value=Number(setId==='powered-cube'?policy.max_pick?.['powered-cube']:policy.max_pick?.mixed);
  if(!Number.isInteger(value)||value<1)throw Error('The selection policy has no max pick.');
  return value;
}

// One parent payload as the joint tables read a stored row
// (pool_aware_v7_joint_production.puzzles; `stored` ratings are not read for new sets).
export function parentRow(p) {
  const names=p.candidates.map(c=>c.name),trophy=p.candidates.find(c=>c.id===p.historical_pick_id);
  if(!trophy||new Set(names).size!==names.length)throw Error('A parent puzzle has no unique trophy candidate.');
  return {puzzle_id:p.puzzle_id,corpus_version:p.corpus_version,mode:p.source_event_type||'PremierDraft',
    pick:Number(p.pick_number),interesting:interestingDraftRunPuzzle(p),names,trophy:trophy.name,
    support:p.candidates.map(c=>Number(c.model_probability)),pool:p.prior_picks.map(c=>c.name),
    source_hash:p.source_draft_hash};
}

// Pure: importer catalog entry and puzzles -> parents and rows.
export function newSetParents({entry,puzzles,setId}) {
  if(!/^[a-z0-9-]{2,40}$/.test(setId||'')||entry?.id!==setId)throw Error('Set identity mismatch.');
  if(entry.corpus_version!==V6_CORPUS_VERSION||entry.model_version!==V6_CONTEXT_MODEL_VERSION)
    throw Error('The import is not the v10/v6 parent identity.');
  const limit=maxPick(setId),counts={imported:0,outside_pick_window:0,parents:0,interesting:0};
  const parents=[],seen=new Set();
  for(const p of puzzles) {
    counts.imported++;
    if(p.set_id!==setId||p.source_snapshot_id!==entry.source_snapshot_id||!validateDraftRunPuzzle(p,V6_CORPUS_VERSION))
      throw Error('An imported puzzle fails the loader validation.');
    if(seen.has(p.puzzle_id))throw Error('An imported puzzle appears twice.');
    seen.add(p.puzzle_id);
    if(Number(p.pick_number)>limit){counts.outside_pick_window++;continue;}
    parents.push(p);
  }
  if(counts.imported!==entry.total_puzzles)throw Error('Imported puzzle count differs from the catalog.');
  parents.sort((a,b)=>a.puzzle_id<b.puzzle_id?-1:1);
  const rows=parents.map(parentRow);
  counts.interesting=rows.filter(r=>r.interesting).length;
  counts.parents=parents.length;
  return {parents,rows,counts};
}

function readGzipLines(file) {
  return zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
}

export function run(importDir,setId,outDir) {
  const catalog=JSON.parse(fs.readFileSync(path.join(importDir,'catalog.json'),'utf8'));
  if(!catalog.complete||Object.keys(catalog.errors||{}).length)throw Error('The import is incomplete.');
  const entry=catalog.sets.find(s=>s.id===setId);
  if(!entry||path.basename(entry.puzzle_file)!==entry.puzzle_file)throw Error('The set is not in the import.');
  const puzzleFile=path.join(importDir,setId,entry.puzzle_file);
  if(sha256(fs.readFileSync(puzzleFile))!==entry.puzzle_file_sha256)throw Error('Puzzle file checksum mismatch.');
  const {parents,rows,counts}=newSetParents({entry,puzzles:readGzipLines(puzzleFile),setId});
  fs.mkdirSync(outDir,{recursive:true,mode:0o700});
  const parentsFile=path.join(outDir,`parents-${setId}.jsonl`),rowsFile=path.join(outDir,`rows-${setId}.json`);
  const parentsText=parents.map(p=>JSON.stringify(p)).join('\n')+'\n';
  fs.writeFileSync(parentsFile,parentsText,{mode:0o600});
  const rowsText=JSON.stringify({format:ROWS_FORMAT,set_id:setId,parent_corpus_version:V6_CORPUS_VERSION,
    model_version:V6_CONTEXT_MODEL_VERSION,source_snapshot_id:entry.source_snapshot_id,rows});
  fs.writeFileSync(rowsFile,rowsText,{mode:0o600});
  const summary={set_id:setId,source_snapshot_id:entry.source_snapshot_id,...counts,
    parents_sha256:sha256(parentsText),rows_sha256:sha256(rowsText)};
  console.log(JSON.stringify(summary));
  return summary;
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [importDir,setId,outDir]=process.argv.slice(2);
  if(!importDir||!setId||!outDir){console.error('usage: v7-new-set-parents.mjs IMPORT_DIR SET_ID OUT_DIR');process.exit(2);}
  run(importDir,setId,outDir);
}
