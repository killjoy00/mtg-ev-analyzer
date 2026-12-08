// Issue #1728: load a set that has no stored puzzles yet at the served v7 identity.
//
// The importer builds the set's v10 parents (scripts/importer_identity.py) and
// the v7 new-set fit (.github/workflows/v7-new-set-fit.yml) scores them with the
// shipped v7 recipe. This step turns that parent import and its score records
// into an ordinary loader import at the v7 corpus version, which
// load_all_trophies.mjs then validates and loads as it does every import:
//
//   * parents are the importer's puzzles in the model's pick window
//     (v7-new-set-parents.mjs), and must be the exact parents the fit scored;
//   * each puzzle is built by buildV7Corpus (v7-corpus.mjs), so the server's v4
//     rule must reproduce every precomputed grade, and every parent must be scored;
//   * the snapshot identity comes from the scoring inputs only (parent snapshot,
//     parents digest, scores digest; newSetSnapshotId) and puzzle ids follow the
//     loader's own rule under it (a new set has no v6 history to derive from).
//     The fit run and the sealed digest are transport evidence in the catalog,
//     never in the stored manifest: a repeat fit with the same scores reproduces
//     the same immutable snapshot, and one with different scores gets its own;
//   * the ledger and catalog are recounted for the puzzles that are kept.
//
//   node scripts/v7-new-set-import.mjs BUNDLE_DIR OUT_DIR --bundle-sha256 SEALED_SHA \
//     --builder-run-id ID --builder-sha SHA --ingestion-revision REV
//
// BUNDLE_DIR is the opened fit bundle: fit.json, import/ (the parent import) and
// scores/SET.jsonl. OUT_DIR receives catalog.json and SET/ for the loader.
// Printed output is counts and digests only.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {V6_CORPUS_VERSION,V6_CONTEXT_MODEL_VERSION,V7_CORPUS_VERSION,V7_CONTEXT_MODEL_VERSION} from '../draft-run.mjs';
import {buildV7Corpus,v7SnapshotId} from './v7-corpus.mjs';
import {newSetParents} from './v7-new-set-parents.mjs';

export const BUNDLE_FORMAT='v7-new-set-bundle-1';
export const PROVENANCE_FORMAT='v7-new-set-import-2';
export const TRANSPORT_FORMAT='v7-new-set-transport-1';
const sha256=value=>createHash('sha256').update(value).digest('hex');
const SHA=/^[a-f0-9]{64}$/;

export function loaderPuzzleId(snapshotId,setId,draftId,pick,version=V7_CORPUS_VERSION) {
  return sha256(`${version}|${snapshotId}|${setId}|${draftId}|${pick}`).slice(0,32);
}

export function newSetSnapshotId({parentSnapshotId,parentsSha256,scoresSha256}) {
  if(![parentSnapshotId,parentsSha256,scoresSha256].every(x=>SHA.test(x||'')))throw Error('Snapshot inputs must be digests.');
  return sha256(`${V7_CORPUS_VERSION}|v7-new-set|${parentSnapshotId}|${parentsSha256}|${scoresSha256}`);
}

export function parentsText(parents) {return parents.map(p=>JSON.stringify(p)).join('\n')+'\n';}

// Pure. entry/puzzles/ledger: the importer's v10 parent output for one set.
// records: the fit's score records. grade(puzzle, candidateId): the server rule.
export function rescoreNewSet({entry,puzzles,ledger,records,grade,fit}) {
  const setId=entry?.id;
  if(fit?.format!==BUNDLE_FORMAT||fit.set_id!==setId||fit.parent_source_snapshot_id!==entry.source_snapshot_id)
    throw Error('The fit bundle is not for this parent import.');
  const {parents,counts}=newSetParents({entry,puzzles,setId});
  if(sha256(parentsText(parents))!==fit.parents_sha256)throw Error('The fit scored different parents.');
  const parts=buildV7Corpus({version:V7_CORPUS_VERSION,modelVersion:V7_CONTEXT_MODEL_VERSION,parentVersion:V6_CORPUS_VERSION,
    components:{},parents,records,grade});
  if(parts.length!==1||parts[0].set_id!==setId||parts[0].kind!=='parent'||parts[0].counts.built!==parents.length)
    throw Error('Every parent must be rebuilt at the v7 identity.');
  // buildV7Corpus stamps the migrated-set identity; a new set's is its scoring inputs.
  const stamped=v7SnapshotId(V7_CORPUS_VERSION,entry.source_snapshot_id);
  const snapshotId=newSetSnapshotId({parentSnapshotId:entry.source_snapshot_id,parentsSha256:fit.parents_sha256,scoresSha256:fit.scores_sha256});
  const drafts=new Map();
  for(const d of ledger) {
    if(drafts.has(d.source_draft_hash))throw Error('A source draft appears twice in the ledger.');
    drafts.set(d.source_draft_hash,d);
  }
  const kept=new Map();
  const built=parts[0].puzzles.map(p=>{
    const d=drafts.get(p.source_draft_hash);
    if(!d?.qualified||d.status!=='included'||p.source_snapshot_id!==stamped)throw Error('A rebuilt puzzle has no included source draft.');
    kept.set(p.source_draft_hash,(kept.get(p.source_draft_hash)||0)+1);
    return {...p,source_snapshot_id:snapshotId,puzzle_id:loaderPuzzleId(snapshotId,setId,d.draft_id,p.pick_number)};
  }).sort((a,b)=>a.puzzle_id<b.puzzle_id?-1:1);
  if(new Set(built.map(p=>p.puzzle_id)).size!==built.length)throw Error('Two rebuilt puzzles share an id.');
  const reasons={...(entry.exclusion_reasons||{})};
  const rewritten=ledger.map(d=>{
    if(!d.qualified||d.status!=='included')return d;
    const n=kept.get(d.source_draft_hash)||0;
    if(n)return {...d,puzzles:n,additional_puzzles:n};
    reasons.outside_model_pick_window=(reasons.outside_model_pick_window||0)+1;
    return {...d,status:'excluded',puzzles:0,additional_puzzles:0,trajectory_limit:d.trajectory_limit||'outside_model_pick_window'};
  });
  const included=rewritten.filter(d=>d.status==='included').length;
  const provenance={format:PROVENANCE_FORMAT,parent_corpus_version:entry.corpus_version,parent_model_version:entry.model_version,
    parent_source_snapshot_id:entry.source_snapshot_id,parent_puzzle_file_sha256:entry.puzzle_file_sha256,
    parent_puzzles:counts.imported,outside_pick_window:counts.outside_pick_window,
    parents_sha256:fit.parents_sha256,scores_sha256:fit.scores_sha256,embedding_selection:fit.selection,
    joint_config_sha256:fit.joint_config_sha256,grade_mismatches:0};
  const out={...entry,corpus_version:V7_CORPUS_VERSION,model_version:V7_CONTEXT_MODEL_VERSION,source_snapshot_id:snapshotId,
    included_trophies:included,excluded_trophies:rewritten.length-included,exclusion_reasons:reasons,
    existing_puzzles_preserved:0,additional_puzzles:built.length,total_puzzles:built.length,v7_new_set:provenance};
  const transport={format:TRANSPORT_FORMAT,set_id:setId,source_snapshot_id:snapshotId,fit_run_id:String(fit.run_id||''),fit_bundle_sha256:fit.bundle_sha256||null};
  return {entry:out,transport,puzzles:built,ledger:rewritten,counts:{...counts,built:built.length,included_trophies:included}};
}

const gz=rows=>zlib.gzipSync(rows.map(r=>JSON.stringify(r)).join('\n')+(rows.length?'\n':''),{level:9});
const readGzipLines=file=>zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l));

export function verifyProvenance(entry) {
  const v=entry?.v7_new_set;
  if(entry?.corpus_version!==V7_CORPUS_VERSION||entry.model_version!==V7_CONTEXT_MODEL_VERSION||v?.format!==PROVENANCE_FORMAT
    ||v.parent_corpus_version!==V6_CORPUS_VERSION||v.parent_model_version!==V6_CONTEXT_MODEL_VERSION
    ||![v.parent_source_snapshot_id,v.parents_sha256,v.scores_sha256].every(x=>SHA.test(x||''))||'fit_run_id' in v||'fit_bundle_sha256' in v
    ||entry.source_snapshot_id!==newSetSnapshotId({parentSnapshotId:v.parent_source_snapshot_id,parentsSha256:v.parents_sha256,scoresSha256:v.scores_sha256})
    ||v.grade_mismatches!==0)
    throw Error('A v7 import set has no verified v7 new-set provenance: '+entry?.id);
  return v;
}

// The catalog of a v7 new-set import holds exactly one set, with its transport
// evidence (fit run and sealed digest) beside it rather than in the manifest.
export function verifyImportCatalog(catalog) {
  const t=catalog?.v7_new_set_transport,entry=catalog?.sets?.[0];
  if(catalog?.sets?.length!==1)throw Error('A v7 new-set import holds exactly one set.');
  verifyProvenance(entry);
  if(t?.format!==TRANSPORT_FORMAT||t.set_id!==entry.id||t.source_snapshot_id!==entry.source_snapshot_id
    ||!/^[0-9]+$/.test(t.fit_run_id||'')||!SHA.test(t.fit_bundle_sha256||''))
    throw Error('A v7 new-set import has no fit transport evidence: '+entry.id);
  return {entry,transport:t};
}

export async function run(bundleDir,outDir,builder,{bundleSha256}={}) {
  const draftRun=await import('../draft-run.mjs');
  const grade=(puzzle,id)=>draftRun.gradeDraftRunPickForVersion(puzzle,id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE).score;
  if(!draftRun.DRAFT_RUN_MAP_B_CORPORA.includes(V7_CORPUS_VERSION))throw Error('The server rule does not grade the v7 corpus.');
  if(!/^[0-9]+$/.test(builder?.run_id||'')||!/^[a-f0-9]{40}$/.test(builder?.sha||'')||!SHA.test(builder?.ingestion_revision||''))
    throw Error('Builder provenance is required.');
  if(!SHA.test(bundleSha256||''))throw Error('The sealed bundle digest is required.');
  const fit={...JSON.parse(fs.readFileSync(path.join(bundleDir,'fit.json'),'utf8')),bundle_sha256:bundleSha256};
  const importDir=path.join(bundleDir,'import');
  const catalog=JSON.parse(fs.readFileSync(path.join(importDir,'catalog.json'),'utf8'));
  if(!catalog.complete||Object.keys(catalog.errors||{}).length||catalog.corpus_version!==V6_CORPUS_VERSION)
    throw Error('The parent import is incomplete or not the v10 parent identity.');
  if(catalog.sets.length!==1||catalog.sets[0].id!==fit.set_id)throw Error('A fit bundle holds exactly its own set.');
  const entry=catalog.sets[0],setId=entry.id;
  if(!/^[a-z0-9-]{2,40}$/.test(setId))throw Error('Unsafe set id.');
  const read=key=>{
    if(path.basename(entry[key])!==entry[key])throw Error('Unsafe artifact path.');
    const file=path.join(importDir,setId,entry[key]);
    if(sha256(fs.readFileSync(file))!==entry[key+'_sha256'])throw Error('Parent import checksum mismatch.');
    return readGzipLines(file);
  };
  const scoresText=fs.readFileSync(path.join(bundleDir,'scores',`${setId}.jsonl`),'utf8');
  if(sha256(scoresText)!==fit.scores_sha256)throw Error('Score records differ from the fit.');
  const records=scoresText.split('\n').filter(Boolean).map(l=>JSON.parse(l));
  const result=rescoreNewSet({entry,puzzles:read('puzzle_file'),ledger:read('ledger_file'),records,grade,fit});
  const setDir=path.join(outDir,setId);
  fs.mkdirSync(setDir,{recursive:true,mode:0o700});
  for(const name of fs.readdirSync(path.join(importDir,setId)))
    if(/^(images|lab-copy-outcomes|metadata[\w.-]*)\.json$/.test(name))fs.copyFileSync(path.join(importDir,setId,name),path.join(setDir,name));
  const puzzleBytes=gz(result.puzzles),ledgerBytes=gz(result.ledger);
  fs.writeFileSync(path.join(setDir,entry.puzzle_file),puzzleBytes,{mode:0o600});
  fs.writeFileSync(path.join(setDir,entry.ledger_file),ledgerBytes,{mode:0o600});
  const out={...result.entry,puzzle_file_sha256:sha256(puzzleBytes),ledger_file_sha256:sha256(ledgerBytes)};
  const rewritten={...catalog,corpus_version:V7_CORPUS_VERSION,sets:[out],v7_new_set_transport:result.transport,builder:{...builder}};
  verifyImportCatalog(rewritten);
  fs.writeFileSync(path.join(outDir,'catalog.json'),JSON.stringify(rewritten,null,2)+'\n');
  const summary={set_id:setId,corpus_version:V7_CORPUS_VERSION,source_snapshot_id:out.source_snapshot_id,
    ...result.counts,puzzle_file_sha256:out.puzzle_file_sha256,ledger_file_sha256:out.ledger_file_sha256};
  console.log(JSON.stringify(summary));
  return summary;
}

function args(list) {
  const out={};
  for(let i=0;i<list.length;i+=2) {
    if(!list[i]?.startsWith('--')||list[i+1]===undefined)throw Error('Expected --name value pairs.');
    out[list[i].slice(2)]=list[i+1];
  }
  return out;
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [bundleDir,outDir,...rest]=process.argv.slice(2);
  const o=args(rest);
  if(!bundleDir||!outDir)throw Error('usage: v7-new-set-import.mjs BUNDLE_DIR OUT_DIR --bundle-sha256 SHA --builder-run-id ID --builder-sha SHA --ingestion-revision REV');
  await run(bundleDir,outDir,{run_id:o['builder-run-id'],sha:o['builder-sha'],ingestion_revision:o['ingestion-revision']},{bundleSha256:o['bundle-sha256']});
}
