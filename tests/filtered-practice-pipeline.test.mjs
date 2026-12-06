import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchExactPrintings,readPinnedPrintingMetadata,buildPinnedPrintingMetadata,METADATA_SCHEMA} from '../scripts/build-filtered-practice-metadata.mjs';
import {scoreFilteredPracticeSet} from '../scripts/score-filtered-practice.mjs';
import {scanFilterPuzzles} from '../scripts/filtered-practice-scan.mjs';
const id=i=>'12345678-1234-1234-1234-'+String(i).padStart(12,'0');
const card=(i=1)=>({id:String(i),name:'Card '+i,rarity:'bonus',type_line:'Creature — Elf',image_url:'https://cards.scryfall.io/normal/front/1/2/'+id(i)+'.jpg'});
const printing=i=>({id:id(i),name:'Card '+i,layout:'normal',rarity:'common',colors:['G'],cmc:2,type_line:'Creature — Elf',mana_cost:'{1}{G}'});
const scope={setId:'fra',snapshotId:'144',revision:'362'};
const page=[{puzzle_id:'p1',source_draft_hash:'s1',set_id:'fra',pick_number:1,candidate_count:1,candidates:[card()],prior_picks:[],historical_pick_id:'1',source_event_type:'PremierDraft',source_wins:7,source_losses:1}];
const fixture=Buffer.from(JSON.stringify({schema:METADATA_SCHEMA,set_id:'fra',source:{provider:'Scryfall'},requested_ids:[id(1)],missing_ids:[],records:[printing(1)]}));
const readyRow={rows:[{id:'144',revision:'362'}]};
test('exact metadata collection is bounded, deduplicated, deterministic and accounts for missing IDs',async()=>{
 const calls=[];const fetcher=async(url,opts)=>{
  assert.equal(url,'https://api.scryfall.com/cards/collection');
  const batch=JSON.parse(opts.body).identifiers;calls.push(batch);
  const data=batch.filter(x=>x.id!==id(76)).map(x=>({...printing(Number(x.id.slice(-12))),oracle_text:'Not needed'})).reverse();
  return {ok:true,json:async()=>({data,not_found:batch.filter(x=>x.id===id(76))})};
 };
 const result=await fetchExactPrintings([...Array.from({length:76},(_,i)=>id(i+1)).reverse(),id(1)],{fetcher,wait:async()=>{}});
 assert.deepEqual(calls.map(c=>c.length),[75,1]);assert.equal(result.records.length,75);assert.deepEqual(result.missing,[id(76)]);assert.equal(result.records[0].id,id(1));assert.ok(!('oracle_text' in result.records[0]));
 await assert.rejects(()=>fetchExactPrintings([id(1)],{fetcher:async()=>({ok:true,json:async()=>({data:[],not_found:[]})})}),/omitted/);
 await assert.rejects(()=>fetchExactPrintings([id(1)],{fetcher:async()=>({ok:true,json:async()=>({data:[printing(2)],not_found:[]})})}),/unexpected/);
});
test('pin digest and set/coverage validation',()=>{
 const pin=readPinnedPrintingMetadata(fixture,'fra');assert.equal(pin.byPrinting.size,1);assert.match(pin.sha256,/^[a-f0-9]{64}$/);
 assert.throws(()=>readPinnedPrintingMetadata(fixture,'hob'),/wrong-set/);
 const missing=JSON.parse(fixture);missing.records=[];
 assert.throws(()=>readPinnedPrintingMetadata(Buffer.from(JSON.stringify(missing)),'fra'),/Incomplete/);
});
test('bounded scan takes authoritative trajectory fields, not payload claims',async()=>{
 const calls=[];const query=async(sql,params)=>{
  calls.push({sql,params});if(sql.startsWith('SELECT s.id'))return readyRow;
  return {rows:[{puzzle_id:'p',source_draft_hash:'source',set_id:'fra',pick_number:1,candidate_count:1,payload:{set_id:'fake',source_event_type:'TradDraft',source_wins:3,candidates:[card()],prior_picks:[]},source_event_type:'PremierDraft',source_wins:7,source_losses:2}]};
 };
 const rows=[];for await(const batch of scanFilterPuzzles(query,scope,{batchSize:2}))rows.push(...batch);
 assert.equal(rows[0].set_id,'fra');assert.equal(rows[0].source_event_type,'PremierDraft');assert.equal(rows[0].source_wins,7);
 assert.match(calls[0].sql,/st\.qualified AND st\.included/);assert.match(calls[0].sql,/p\.source_snapshot_id IS NULL/);
});
test('generator writes no puzzle/source identifiers and writer pins facts/decks before readiness',async()=>{
 const scan=async function*(){yield page;};
 const metadata=await buildPinnedPrintingMetadata(async()=>readyRow,scope,{scan,fetcher:async()=>({ok:true,json:async()=>({data:[printing(1)],not_found:[]})})});
 assert.deepEqual(metadata.requested_ids,[id(1)]);assert.equal(metadata.scan_coverage.puzzles,1);assert.ok(!JSON.stringify(metadata).includes('source_draft_hash'));
 const pin=readPinnedPrintingMetadata(Buffer.from(JSON.stringify(metadata)),'fra'),calls=[];
 const query=async(sql,params)=>{calls.push({sql,params});if(sql.startsWith('SELECT s.id'))return readyRow;if(sql.includes('pack1_refresh_filtered'))return {rows:[{ready:{scoredPicks:1,strengthRatedPicks:0,cutoffGroups:0}}]};return {rows:[{written:1}]};};
 const result=await scoreFilteredPracticeSet(query,scope,{metadata:pin,strength:null,catalog:null,catalogSha:null},{scan});
 assert.equal(result.puzzles,1);assert.equal(result.deckRows,1);assert.equal(result.coverage.pack_common,1);
 const factCall=calls.find(c=>c.sql.includes('pack1_write_filtered_practice_facts'));assert.equal(factCall.params[1],pin.sha256);
 const fact=JSON.parse(factCall.params[3])[0];assert.equal(fact.pack_common,1);assert.equal(fact.pack_special,0);assert.equal(fact.premier_record,'7-1');
 const deckCall=calls.find(c=>c.sql.includes('pack1_write_filtered_practice_decks'));assert.equal(JSON.parse(deckCall.params[2])[0].deck_names,null);
 assert.match(calls.at(-1).sql,/pack1_refresh_filtered_practice_set/);
 await assert.rejects(()=>scoreFilteredPracticeSet(query,scope,{metadata:pin,strength:null,catalog:null,catalogSha:null},{scan:async function*(){yield [{...page[0],candidates:[card(2)]}];}}),/does not cover/);
});
