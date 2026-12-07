// Offline exact-printing metadata generator for #1992.
// The resulting compact JSON is a pinned build input, not a player API.
// No new 17Lands downloads; only public Scryfall printing IDs are sent.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {printingId} from '../worker/filtered-practice-details.mjs';
import {scanFilterPuzzles,requireFilterSnapshot,validateFilterScope} from './filtered-practice-scan.mjs';

export const METADATA_SCHEMA='filtered-practice-printings-v1';
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sorted=xs=>[...new Set(xs)].sort();
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const cardFields=['id','name','printed_name','flavor_name','layout','rarity','cmc','colors','mana_cost','type_line'];
const faceFields=['name','printed_name','flavor_name','colors','mana_cost','type_line'];
function compactFields(record,fields){
 return Object.fromEntries(fields.filter(k=>Object.hasOwn(record,k)).map(k=>[k,record[k]]));
}
export function compactPrinting(record){
 if(!record||!UUID.test(record.id??'')||typeof record.name!=='string'||!record.name||typeof record.layout!=='string')throw Error('Invalid exact Scryfall printing.');
 const out=compactFields(record,cardFields);
 if(Array.isArray(record.card_faces))out.card_faces=record.card_faces.map(f=>compactFields(f,faceFields));
 return out;
}
export async function fetchExactPrintings(ids,{fetcher=fetch,wait=sleep}={}){
 const wanted=sorted(ids);
 if(wanted.some(id=>typeof id!=='string'||!UUID.test(id)))throw Error('Invalid Scryfall printing IDs.');
 const records=[],missing=[];
 for(let i=0;i<wanted.length;i+=75){
  if(i)await wait(150);
  const batch=wanted.slice(i,i+75),requested=new Set(batch);
  let response;
  for(let attempt=0;attempt<3;attempt++){
   response=await fetcher('https://api.scryfall.com/cards/collection',{
    method:'POST',redirect:'error',headers:{'User-Agent':'PackOne/1.0 (https://packone.pro)','Accept':'application/json','Content-Type':'application/json'},
    body:JSON.stringify({identifiers:batch.map(id=>({id}))}),signal:AbortSignal.timeout(30000)
   });
   if(response.ok)break;
   if(response.status===429)throw Error('Scryfall rate limit reached; stop and retry later or use a bulk input.');
   if(![502,503,504].includes(response.status)||attempt===2)throw Error('Scryfall metadata request failed ('+response.status+').');
   await wait(1000*(attempt+1));
  }
  const body=await response.json();
  if(!Array.isArray(body?.data)||!Array.isArray(body?.not_found))throw Error('Invalid Scryfall collection response.');
  const accounted=new Set();
  for(const raw of body.data){
   const record=compactPrinting(raw);
   if(!requested.has(record.id)||accounted.has(record.id))throw Error('Scryfall returned an unexpected or duplicate printing.');
   records.push(record);accounted.add(record.id);
  }
  for(const item of body.not_found){
   if(!requested.has(item?.id)||accounted.has(item.id))throw Error('Scryfall returned invalid missing printing evidence.');
   missing.push(item.id);accounted.add(item.id);
  }
  // A partial network response is not evidence of an absent card.
  if(accounted.size!==requested.size)throw Error('Scryfall response omitted requested printing IDs.');
 }
 return {records:records.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0),missing:sorted(missing)};
}
export async function buildPinnedPrintingMetadata(query,scope,{fetcher=fetch,wait=sleep,batchSize=500,scan=scanFilterPuzzles}={}){
 const pinned=validateFilterScope(scope);
 await requireFilterSnapshot(query,pinned);
 const ids=new Set();let puzzles=0,unresolvedEntries=0;
 for await(const page of scan(query,pinned,{batchSize})){
  for(const puzzle of page){
   puzzles++;
   for(const group of [puzzle.candidates,puzzle.prior_picks]){
    if(!Array.isArray(group))continue;
    for(const card of group){const id=printingId(card);if(id)ids.add(id);else unresolvedEntries++;}
   }
  }
 }
 const {records,missing}=await fetchExactPrintings([...ids],{fetcher,wait});
 await requireFilterSnapshot(query,pinned);
 if(!puzzles||!ids.size)throw Error('No printing IDs in the selected serving set.');
 // No account/draft/puzzle identifiers or source payloads are written.
 return {schema:METADATA_SCHEMA,set_id:pinned.setId,source:{provider:'Scryfall',endpoint:'https://api.scryfall.com/cards/collection'},requested_ids:sorted(ids),missing_ids:missing,records,scan_coverage:{puzzles,unresolved_entries:unresolvedEntries}};
}
export function readPinnedPrintingMetadata(bytes,setId){
 const data=JSON.parse(bytes.toString());
 if(data?.schema!==METADATA_SCHEMA||data.set_id!==setId||data.source?.provider!=='Scryfall'||!Array.isArray(data.requested_ids)||!Array.isArray(data.records)||!Array.isArray(data.missing_ids))throw Error('Invalid or wrong-set pinned printing metadata.');
 const requested=new Set(data.requested_ids);
 if(requested.size!==data.requested_ids.length||[...requested].some(id=>!UUID.test(id)))throw Error('Invalid pinned printing inventory.');
 const byPrinting=new Map(),missing=new Set();
 for(const raw of data.records){
  const card=compactPrinting(raw);
  if(!requested.has(card.id)||byPrinting.has(card.id))throw Error('Unrequested or duplicate pinned printing.');
  byPrinting.set(card.id,card);
 }
 for(const id of data.missing_ids){
  if(!requested.has(id)||byPrinting.has(id)||missing.has(id))throw Error('Invalid pinned missing printing.');
  missing.add(id);
 }
 if(byPrinting.size+missing.size!==requested.size)throw Error('Incomplete pinned printing metadata.');
 return {byPrinting,requested,missing,sha256:sha(bytes),data};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const [connectionFile,snapshotId,revision,setId,output]=process.argv.slice(2);
 if(!connectionFile||!output||process.argv.length!==7)throw Error('Usage: node scripts/build-filtered-practice-metadata.mjs CONNECTION_FILE SNAPSHOT_ID REVISION SET_ID OUTPUT_JSON (explicit authorized database only)');
 const {corpusDatabase}=await import('./neon-corpus-db.mjs');
 const data=await buildPinnedPrintingMetadata(corpusDatabase(connectionFile),{snapshotId,revision,setId});
 const bytes=Buffer.from(JSON.stringify(data,null,2)+'\n');
 readPinnedPrintingMetadata(bytes,setId);
 // Atomic replace to avoid treating an interrupted write as a valid pin.
 const tmp=output+'.tmp';fs.writeFileSync(tmp,bytes);fs.renameSync(tmp,output);
 console.log(JSON.stringify({set:setId,printings:data.records.length,missing:data.missing_ids.length,unresolvedEntries:data.scan_coverage.unresolved_entries,sha256:sha(bytes)}));
}
