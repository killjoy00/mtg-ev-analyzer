// Issue #1728: resume an interrupted v7 new-set load from the same sealed fit.
//
// load_all_trophies.mjs inserts the immutable source snapshot before its puzzle
// and ledger batches. If a load stops in between, the next discovery no longer
// lists the set as pending (its archives are registered). A retry of the same
// fit may continue only into that exact snapshot: the rebuilt import must name
// the persisted snapshot, for the same set and corpus version, with an identical
// stored manifest (which carries the parents and scores digests the snapshot ID
// is derived from). The loader's own inserts are idempotent and refuse any
// differing payload, and its final count check proves the load complete.
//
//   node scripts/v7-new-set-resume.mjs CONNECTION CATALOG.json
// Exits non-zero unless the load is a resumable continuation. Prints counts only.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {V7_CORPUS_VERSION} from '../draft-run.mjs';
import {sameSourceSnapshotManifest} from './source-snapshot-manifest.mjs';
import {verifyImportCatalog} from './v7-new-set-import.mjs';

const RESUMABLE=new Set(['Blocked','Candidate']);

// Pure. stored: the corpus_source_snapshots row for the import's snapshot, or undefined.
export function resumeDecision(catalog,stored) {
  const {entry}=verifyImportCatalog(catalog);
  if(!stored)return {resume:false,reason:'no persisted snapshot for this fit'};
  if(stored.source_snapshot_id!==entry.source_snapshot_id||stored.set_id!==entry.id||stored.corpus_version!==V7_CORPUS_VERSION)
    return {resume:false,reason:'the persisted snapshot is not this import'};
  if(!RESUMABLE.has(stored.lifecycle_status))return {resume:false,reason:'the persisted snapshot is '+stored.lifecycle_status};
  if(!sameSourceSnapshotManifest(stored.manifest,JSON.stringify({full_import:entry})))
    return {resume:false,reason:'the persisted manifest differs from this fit'};
  return {resume:true,set_id:entry.id,source_snapshot_id:entry.source_snapshot_id,lifecycle_status:stored.lifecycle_status};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [connection,catalogFile]=process.argv.slice(2);
  if(!connection||!catalogFile)throw Error('usage: v7-new-set-resume.mjs CONNECTION CATALOG.json');
  const catalog=JSON.parse(fs.readFileSync(catalogFile,'utf8'));
  const {corpusDatabase}=await import('./neon-corpus-db.mjs');
  const query=corpusDatabase(connection);
  const stored=(await query('SELECT source_snapshot_id,set_id,corpus_version,lifecycle_status,manifest FROM corpus_source_snapshots WHERE source_snapshot_id=$1',
    [catalog.sets?.[0]?.source_snapshot_id||''])).rows[0];
  const decision=resumeDecision(catalog,stored);
  console.log(JSON.stringify(decision));
  if(!decision.resume)process.exitCode=1;
}
