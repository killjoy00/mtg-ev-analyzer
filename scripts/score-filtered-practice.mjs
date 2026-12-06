// Explicit offline per-set materialization. This is also the reusable
// publication entrypoint once the existing activation workflow is connected.
// No player request fetches Scryfall, opens deck catalogs or expands payloads.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {printingId,deriveFilteredPracticeDetails,strengthContext,trophyDeckFilterFacts} from '../worker/filtered-practice-details.mjs';
import {readPinnedPrintingMetadata} from './build-filtered-practice-metadata.mjs';
import {scanFilterPuzzles,requireFilterSnapshot,validateFilterScope} from './filtered-practice-scan.mjs';
import {catalogLoaders} from '../corpus/trophy-decks/index.mjs';
import {decodeTrophyDeckCatalog} from '../worker/trophy-decks.mjs';
import {loadStrengthTable} from './score-puzzle-selection.mjs';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const STRENGTH_DIR=new URL('../corpus/card-strength/',import.meta.url);
export async function loadFilteredPracticeInputs(setId,metadataBytes,{strengthDir=STRENGTH_DIR,loadCatalog=catalogLoaders[setId]}={}){
 validateFilterScope({setId,snapshotId:1,revision:0});
 const metadata=readPinnedPrintingMetadata(metadataBytes,setId);
 const strength=loadStrengthTable(setId,strengthDir);
 // Pin the actual table bytes, not only the upstream archive hash: a changed
 // strength-table generator or changed values must invalidate the facts.
 if(strength)strength.sha256=digest(fs.readFileSync(new URL(setId+'.json',strengthDir)));
 let catalog=null,catalogSha=null;
 if(loadCatalog){
  const {encoded}=await loadCatalog();
  catalogSha=digest(encoded);
  catalog=decodeTrophyDeckCatalog(encoded);
  if(catalog.set_id!==setId)throw Error('Trophy deck catalog identity mismatch.');
 }
 return {metadata,strength:strengthContext(strength),catalog,catalogSha};
}
const count=value=>{
 const n=Number(value);
 if(value==null||!Number.isSafeInteger(n)||n<0)throw Error('Invalid filtered fact writer result.');
 return n;
};
export async function scoreFilteredPracticeSet(query,scope,inputs,{batchSize=500,scan=scanFilterPuzzles,log=()=>{}}={}){
 const pinned=validateFilterScope(scope);
 const {metadata,strength,catalog,catalogSha}=inputs;
 if(metadata?.data?.set_id!==pinned.setId||!metadata.byPrinting||!metadata.requested||!/^[a-f0-9]{64}$/.test(metadata.sha256??'')||(catalog&&catalog.set_id!==pinned.setId))throw Error('Wrong-set filtered Practice inputs.');
 await requireFilterSnapshot(query,pinned);
 const strengthSha=strength?.sha256??null;
 let puzzles=0,written=0,deckRows=0,deckWritten=0;
 const seenDecks=new Set(),coverage={},counts={pack_creatures:{},pack_multicolor:{},pack_concentrated_colors:{},pack_cheap_spells:{},pack_expensive_spells:{},pack_strong_count:{}};
 for await(const page of scan(query,pinned,{batchSize})){
  const facts=[],decks=[];
  for(const puzzle of page){
   if(puzzle.set_id!==pinned.setId)throw Error('Unexpected set in filtered scan.');
   for(const group of [puzzle.candidates,puzzle.prior_picks]){
    if(!Array.isArray(group))continue;
    for(const card of group){
     const id=printingId(card);
     // Explicitly missing IDs are allowed to stay unknown; an ID not covered
     // by the pin indicates newly added cards or wrong metadata. Rebuild pin.
     if(id&&!metadata.requested.has(id))throw Error('Pinned metadata does not cover the serving inventory. Regenerate it.');
    }
   }
   const fact=deriveFilteredPracticeDetails(puzzle,{byPrinting:metadata.byPrinting,strengthFacts:strength});
   facts.push({puzzle_id:puzzle.puzzle_id,...fact});
   for(const [key,value] of Object.entries(fact))if(value!=null)coverage[key]=(coverage[key]??0)+1;
   for(const [key,histogram] of Object.entries(counts)){
    const value=fact[key]??'unknown';
    histogram[value]=(histogram[value]??0)+1;
   }
   if(fact.source_event_type){
    const key=fact.source_event_type+':'+puzzle.source_draft_hash;
    if(!seenDecks.has(key)){
     seenDecks.add(key);
     const d=trophyDeckFilterFacts(catalog,puzzle.source_draft_hash,fact.source_event_type,pinned.setId);
     // Missing deck is an explicit unknown row, not evidence of no card.
     decks.push({source_draft_hash:puzzle.source_draft_hash,source_event_type:fact.source_event_type,deck_names:d?.deck_names??null,main_colors:d?.main_colors??null,splash_colors:d?.splash_colors??null});
    }
   }
  }
  if(facts.length){
   const result=await query('SELECT pack1_write_filtered_practice_facts($1,$2,$3,$4::jsonb) AS written',[pinned.setId,metadata.sha256,strengthSha,JSON.stringify(facts)]);
   written+=count(result.rows[0]?.written);
  }
  if(decks.length){
   const result=await query('SELECT pack1_write_filtered_practice_decks($1,$2,$3::jsonb) AS written',[pinned.setId,catalogSha??null,JSON.stringify(decks)]);
   deckWritten+=count(result.rows[0]?.written);
  }
  puzzles+=facts.length;deckRows+=decks.length;
 }
 if(!puzzles)throw Error('Empty filtered Practice set.');
 await requireFilterSnapshot(query,pinned);
 const row=(await query('SELECT pack1_refresh_filtered_practice_set($1::bigint,$2::bigint,$3,$4,$5,$6) AS ready',[pinned.snapshotId,pinned.revision,pinned.setId,metadata.sha256,strengthSha,catalogSha??null])).rows[0];
 const ready=typeof row?.ready==='string'?JSON.parse(row.ready):row?.ready;
 if(!ready||count(ready.scoredPicks)!==puzzles)throw Error('Filtered Practice readiness count mismatch.');
 const result={set:pinned.setId,puzzles,written,deckRows,deckWritten,coverage,distributions:counts,ready};
 log(JSON.stringify(result));return result;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const [connectionFile,snapshotId,revision,setId,metadataFile]=process.argv.slice(2);
 if(!connectionFile||!metadataFile||process.argv.length!==7)throw Error('Usage: node scripts/score-filtered-practice.mjs CONNECTION_FILE SNAPSHOT_ID REVISION SET_ID PINNED_METADATA_JSON (explicit authorized database only)');
 const {corpusDatabase}=await import('./neon-corpus-db.mjs');
 const inputs=await loadFilteredPracticeInputs(setId,fs.readFileSync(metadataFile));
 await scoreFilteredPracticeSet(corpusDatabase(connectionFile),{snapshotId,revision,setId},inputs,{log:console.log});
}
