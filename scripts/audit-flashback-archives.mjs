import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import catalog from '../corpus/draft-run/catalog.json' with {type:'json'};
import {CORPUS_THRESHOLDS} from '../corpus-quality.mjs';

// Archive inventory only. Never interpret historical rows as serving eligibility.
console.log('Historical inventory only',catalog.model_version);
// Set IDs to audit, e.g. `node scripts/audit-flashback-archives.mjs tla dsk`.
// The default is the January 2027 events seeded by migration 0114.
const setIds=process.argv.slice(2).length?process.argv.slice(2):['tla','dsk','lci','fin'];
for(const setId of setIds) {
  const entry=catalog.sets.find(s=>s.id===setId);
  if(!entry?.source_archive?.url.endsWith(`.${setId.toUpperCase()}.PremierDraft.csv.gz`))
    throw Error('Missing matching Premier archive for '+setId);
  const rows=JSON.parse(gunzipSync(readFileSync(new URL(`../corpus/draft-run/${setId}.json.gz`,import.meta.url))));
  if(rows.length!==entry.puzzles||rows.some(p=>p.set_id!==setId||(p.pack_number??1)!==1||p.event_match_wins!==7||
      p.source_evidence!==catalog.verification||!p.source_draft_hash||p.model_version!==catalog.model_version))
    throw Error('Archive mismatch for '+setId);
  const counts=Array.from({length:9},(_,i)=>new Set(rows.filter(p=>p.pick_number===i+1).map(p=>p.source_draft_hash)).size);
  console.log(setId,entry.trophy_drafts,'trophies, distinct sources at P1P1 to P1P9',counts.join(', '));
  // Without P1P1 the Daily runs P1P2 to P1P9, as the Powered Cube Daily does.
  const window=counts[0]>=CORPUS_THRESHOLDS.sourcesPerPickBand?counts.slice(0,8):counts.slice(1,9);
  if(entry.trophy_drafts<CORPUS_THRESHOLDS.qualifiedTrophies||
     window.some(n=>n<CORPUS_THRESHOLDS.sourcesPerPickBand))process.exitCode=1;
}
