const SNAPSHOT_ID=/^[a-f0-9]{64}$/i;

// A production clone may contain a verified, newer full import instead of the
// legacy source manifest recorded in the checked-in catalog. It is current only
// when its exact verified import is bound to the active source snapshot.
export function clonedCorpusMatchesCatalog(catalog,rows) {
  if(typeof catalog?.corpus_version!=='string'||!catalog.corpus_version||
    !Array.isArray(catalog.sets)||!catalog.sets.length||!Array.isArray(rows))return false;
  return catalog.sets.every(set=>rows.some(row=>{
    if(row.set_id!==set.id||row.active_version!==catalog.corpus_version)return false;
    const original=typeof set.sha256==='string'&&SNAPSHOT_ID.test(set.sha256)&&row.checksum===set.sha256;
    const upgraded=row.import_version===catalog.corpus_version&&row.import_verified==='true'&&
      typeof row.import_snapshot==='string'&&SNAPSHOT_ID.test(row.import_snapshot)&&
      row.import_snapshot===row.active_snapshot;
    return original||upgraded;
  }));
}

// After an owner-approved release whose corpus is not checked in (v7), the
// copy's Live sets serve the release the code declares and the checked-in
// catalog is older. The release workflow already verified that corpus, so the
// copy is current when every Live set serves an approved snapshot of exactly
// the declared version.
export function clonedCorpusServesRelease(version,liveRows) {
  if(typeof version!=='string'||!version||!Array.isArray(liveRows)||!liveRows.length)return false;
  return liveRows.every(row=>row.status==='Live'&&row.active_version===version&&row.lifecycle_status==='Approved'&&
    typeof row.active_snapshot==='string'&&SNAPSHOT_ID.test(row.active_snapshot));
}
