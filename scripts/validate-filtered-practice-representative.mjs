// This one-off operator path is restricted to the owner-approved temporary
// clone, snapshot and representative sets. Never print a DB URL, raw query,
// source/draft/player IDs, puzzle rows, deck rows, or arbitrary error bodies.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {controlRequest} from './control-read.mjs';
import {corpusDatabase} from './neon-corpus-db.mjs';
import {fetchExactPrintings,readPinnedPrintingMetadata,METADATA_SCHEMA} from './build-filtered-practice-metadata.mjs';
import {scoreFilteredPracticeSet,loadFilteredPracticeInputs} from './score-filtered-practice.mjs';
import {requireFilterSnapshot,scanFilterPuzzles} from './filtered-practice-scan.mjs';
import {printingId} from '../worker/filtered-practice-details.mjs';
import {FILTER_CATALOG,FILTER_PRESETS} from '../practice-filter-catalog.mjs';
import {createFilteredPracticeInventory,FILTERED_DAILY_PROTECTION_SQL,FILTERED_PRACTICE_ATTRIBUTE_VERSION,compileFilteredPracticePredicate} from '../worker/filtered-practice-filters.mjs';
import {sampleFilteredPractice} from '../worker/filtered-practice-sampler.mjs';
import {maxRunPick} from '../draft-run-policy.mjs';
import {auditFact,expectedOption,rankQuintiles} from './filtered-practice-source-audit.mjs';
const PROJECT='patient-shadow-91417882',PARENT='br-orange-feather-ayps8kep',NAME='tmp-1992-elite-filtered-practice';
const ALL_SETS=['fra','hob','ktk','powered-cube','otj','mkm'];
const REPAIR=process.env.FILTERED_REPRESENTATIVE_SCOPE==='fra-repair';
const SETS=REPAIR?['fra']:ALL_SETS;
const SNAPSHOT='144',REVISION='362',DIFFICULTY='gameplay-risk-v1';
const expiry='2026-12-13T05:00:00Z';
const ROOT='artifacts/filtered-practice-representative';
const sorted=xs=>[...new Set(xs)].sort();
const asNumber=v=>Number(v);
const json=v=>typeof v==='string'?JSON.parse(v):v;
const truth=v=>v===true||v==='t';
const safeFailure=(stage,error)=>({stage,error:error?.name==='TimeoutError'?'timeout':error?.status===503?'readiness_unavailable':error?.status===409?'insufficient_inventory':error?.code&&/^[A-Z0-9]{5}$/.test(error.code)?error.code:'validation_failed'});
let stage='target-check';
let connectionFile;
const receipts=[];
function save(name,data){fs.writeFileSync(ROOT+'/results/'+name+'.json',JSON.stringify(data,null,2)+'\n');}
function progress(record){console.log(JSON.stringify(record));}
async function target(){
 const token=process.env.NEON_API_KEY;
 if(!token||process.env.GITHUB_REPOSITORY!=='killjoy00/mtg-ev-analyzer'||process.env.GITHUB_REF!=='refs/heads/feat/1992-filtered-practice')throw Error('Unauthorized operator environment.');
 const base='https://console.neon.tech/api/v2/projects/'+PROJECT;
 const get=route=>controlRequest(base+route,{provider:'Neon',token});
 const found=await get('/branches?search='+encodeURIComponent(NAME)+'&limit=100');
 if(!Array.isArray(found.branches)||found.pagination?.next)throw Error('Ambiguous branch inventory.');
 const matches=found.branches.filter(b=>b.name===NAME);
 if(matches.length!==1)throw Error('Target branch missing or ambiguous.');
 const id=matches[0].id;
 if(!/^br-[a-z0-9-]+$/.test(id)||id===PARENT)throw Error('Invalid clone.');
 const branch=(await get('/branches/'+id)).branch;
 if(branch.id!==id||branch.name!==NAME||branch.parent_id!==PARENT||branch.default!==false||branch.protected===true||Date.parse(branch.expires_at)!==Date.parse(expiry)||Date.parse(expiry)<=Date.now())throw Error('Clone identity or expiry changed.');
 const endpoints=(await get('/branches/'+id+'/endpoints')).endpoints;
 const eligible=endpoints.filter(e=>e.branch_id===id&&e.type==='read_write');
 if(eligible.length!==1)throw Error('Clone endpoint missing or ambiguous.');
 const endpoint=eligible[0];
 if(Number(endpoint.autoscaling_limit_max_cu)>1||Number(endpoint.autoscaling_limit_min_cu)>.25||Number(endpoint.suspend_timeout_seconds??endpoint.suspend_timeout)>300)throw Error('Clone compute cap changed.');
 const result=await get('/connection_uri?branch_id='+encodeURIComponent(id)+'&database_name=pack1&role_name=pack1_owner&pooled=false');
 const uri=new URL(result.uri);
 if(!['postgres:','postgresql:'].includes(uri.protocol)||uri.hostname!==endpoint.host||uri.pathname!=='/pack1'||uri.username!=='pack1_owner'||!uri.password||!uri.hostname.endsWith('.neon.tech'))throw Error('Connection is not owned by verified clone.');
 // Do not transfer the credentials to other steps or artifacts.
 connectionFile=process.env.RUNNER_TEMP+'/filtered-practice-representative.connection';
 fs.writeFileSync(connectionFile,uri.toString(),{mode:0o600,flag:'wx'});
 delete process.env.NEON_API_KEY;
 return corpusDatabase(connectionFile);
}
const scope=setId=>({setId,snapshotId:SNAPSHOT,revision:REVISION});
async function printingInventory(query,set){
 await requireFilterSnapshot(query,scope(set));
 // Aggregate URLs in the DB, rather than moving hundreds of MB of payloads
 // over HTTP solely to identify public printing IDs. The writer validates
 // every ID again against the pin during its bounded full-payload scan.
 const result=await query("WITH entries AS (SELECT c->>'image_url' AS image_url FROM draft_run_serving_inventory i JOIN draft_run_verified_puzzles p USING(puzzle_id) CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.payload->'candidates')='array' THEN p.payload->'candidates' ELSE '[]'::jsonb END || CASE WHEN jsonb_typeof(p.payload->'prior_picks')='array' THEN p.payload->'prior_picks' ELSE '[]'::jsonb END) c WHERE i.snapshot_id=$1::bigint AND i.set_id=$2) SELECT image_url,count(*)::int AS entries FROM entries GROUP BY image_url",[SNAPSHOT,set]);
 const ids=new Set();let unresolved=0;
 for(const row of result.rows){const id=printingId(row);if(id)ids.add(id);else unresolved+=Number(row.entries);}
 const n=Number((await query('SELECT count(*)::int AS n FROM draft_run_serving_inventory WHERE snapshot_id=$1::bigint AND set_id=$2',[SNAPSHOT,set])).rows[0].n);
 if(!n||!ids.size)throw Error('No selected printing inventory.');
 return {ids:[...ids].sort(),unresolved,puzzles:n};
}
async function auditSet(query,set,inputs){
 const protectedRows=(await query(FILTERED_DAILY_PROTECTION_SQL)).rows;
 const protectedIds=new Set(protectedRows.map(r=>r.puzzle_id)),protectedSources=new Set(protectedRows.map(r=>r.source_draft_hash).filter(Boolean));
 const audited=[],cohorts=new Map(),mismatches={},examples={},stats={};
 const note=(field)=>{mismatches[field]=(mismatches[field]??0)+1;};
 const measure=(key,val)=>{const obj=stats[key]??(stats[key]={known:0,unknown:0,at2:0,at3:0,at4:0,half:0,twoThirds:0,threeQuarters:0});if(val==null)obj.unknown++;else{obj.known++;if(val>=2)obj.at2++;if(val>=3)obj.at3++;if(val>=4)obj.at4++;if(val>=.5)obj.half++;if(val>=2/3)obj.twoThirds++;if(val>=.75)obj.threeQuarters++;}};
 for await(const page of scanFilterPuzzles(query,scope(set),{batchSize:1000})){
  const read=(await query("SELECT i.puzzle_id,i.band,r.rating,r.target_support_ratio,f.credible_count,f.trophy_off_colour,to_jsonb(a) AS facts,to_jsonb(d) AS deck,pack1_filter_strength_quintile(a.pack_top3_strength,c.cohort_size,c.cutoff_1,c.cutoff_2,c.cutoff_3,c.cutoff_4) AS quintile FROM draft_run_serving_inventory i JOIN draft_run_filtered_practice_facts a ON a.puzzle_id=i.puzzle_id COLLATE \"default\" AND a.attribute_version=$3 JOIN draft_run_puzzle_ratings r ON r.puzzle_id=i.puzzle_id COLLATE \"default\" AND r.difficulty_version=$4 JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=i.puzzle_id COLLATE \"default\" AND f.feature_version='stakes-v1' LEFT JOIN draft_run_filtered_practice_decks d ON d.set_id=i.set_id AND d.source_draft_hash=i.source_draft_hash AND d.source_event_type=a.source_event_type AND d.attribute_version=$3 LEFT JOIN draft_run_filtered_practice_cutoffs c ON c.snapshot_id=i.snapshot_id AND c.set_id=i.set_id AND c.source_event_type=a.source_event_type AND c.pick_number=i.pick_number AND c.attribute_version=$3 AND c.strength_sha256=a.strength_sha256 WHERE i.snapshot_id=$1::bigint AND i.puzzle_id IN (SELECT jsonb_array_elements_text($2::jsonb))",[SNAPSHOT,JSON.stringify(page.map(p=>p.puzzle_id)),FILTERED_PRACTICE_ATTRIBUTE_VERSION,DIFFICULTY])).rows;
  const byId=new Map(read.map(x=>[x.puzzle_id,x]));
  if(byId.size!==page.length)throw Error('Incomplete stored facts.');
  for(const puzzle of page){
   const row=byId.get(puzzle.puzzle_id),a=json(row.facts),d=json(row.deck);
   const expected=auditFact(puzzle,inputs);
   for(const [k,v] of Object.entries(expected.facts)){
    const actual=a[k];
    const equal=typeof v==='number'?actual!=null&&Math.abs(Number(actual)-v)<1e-7:JSON.stringify(actual??null)===JSON.stringify(v??null);
    if(!equal)note(k);
   }
   for(const [k,v] of Object.entries(expected.deck??{})){
    if(JSON.stringify(d?.[k]??null)!==JSON.stringify(v??null))note('deck.'+k);
   }
   const pack=expected.facts;
   measure('creatureShare',pack.pack_creatures==null||!pack.pack_size?null:pack.pack_creatures/pack.pack_size);
   measure('noncreatureShare',pack.pack_creatures==null||!pack.pack_size?null:(pack.pack_size-pack.pack_creatures)/pack.pack_size);
   measure('maxColorShare',expected.maxColorShare);
   measure('cheapSpells',pack.pack_cheap_spells);measure('expensiveSpells',pack.pack_expensive_spells);measure('strongCards',pack.pack_strong_count);
   const entry={a:expected.facts,d:expected.deck,row:{band:row.band,rating:row.rating==null?null:Number(row.rating),target_support_ratio:row.target_support_ratio==null?null:Number(row.target_support_ratio),credible_count:row.credible_count==null?null:Number(row.credible_count),trophy_off_colour:row.trophy_off_colour==null?null:truth(row.trophy_off_colour)},pick:puzzle.pick_number,source:puzzle.source_draft_hash,id:puzzle.puzzle_id,quintile:null,storedQuintile:row.quintile==null?null:Number(row.quintile)};
   if(pack.pack_top3_strength!=null&&pack.source_event_type){
    const key=pack.source_event_type+':'+entry.pick;
    if(!cohorts.has(key))cohorts.set(key,[]);
    cohorts.get(key).push(entry);
   }
   audited.push(entry);
  }
 }
 for(const list of cohorts.values())rankQuintiles(list);
 for(const entry of audited)if(entry.quintile!==entry.storedQuintile)note('strength_quintile');
 if(Object.keys(mismatches).length){save(set+'-source-mismatches',{set,mismatches,puzzles:audited.length});throw Error('Stored facts differ from independent source audit.');}
 progress({stage:set+':source-facts-verified',puzzles:audited.length});
 const eligible=audited.filter(x=>!protectedIds.has(x.id)&&!protectedSources.has(x.source)&&x.pick>=1&&x.pick<=maxRunPick(set==='powered-cube'?'powered-cube':'mixed'));
 // Search criteria use a known-present value (plus an explicit absent
 // sentinel) rather than asserting coverage of arbitrary user text.
 for(const [criterion,field,deck] of [['packCardNames','pack_names',false],['trophyCardNames','trophy_name',false],['priorCardNames','prior_names',false],['deckCardNames','deck_names',true],['packCreatureTypes','pack_creature_types',false]]){
  for(const entry of eligible){
   const value=(deck?entry.d:entry.a)?.[field];
   if(typeof value==='string'&&value){examples[criterion]=value;break;}
   if(Array.isArray(value)&&value.length){examples[criterion]=value[0];break;}
  }
 }
 const absent='__filter_audit_absent__';
 const cases=[];
 for(const [criterion,rule] of Object.entries(FILTER_CATALOG))for(const value of rule.options?.map(x=>x.value)??sorted([examples[criterion]??absent,absent])){
  cases.push({criterion,value,filters:{[criterion]:[value]}});
 }
 // Aggregate each option against the real stored rows and independent
 // raw-source evaluator. Grouped SQL executes all actual compiler predicates
 // with identical joins, protection and eligible pick windows.
 const counts=[];
 for(let offset=0;offset<cases.length;offset+=12){
  const batch=cases.slice(offset,offset+12);
  const params=[SNAPSHOT,set,DIFFICULTY,FILTERED_PRACTICE_ATTRIBUTE_VERSION,maxRunPick(set==='powered-cube'?'powered-cube':'mixed')];
  const expr=batch.map((c,j)=>{
   const pred=compileFilteredPracticePredicate(c.filters,params,{difficultyVersion:DIFFICULTY}).sql;
   return 'count(*) FILTER(WHERE ('+pred+') IS TRUE)::int AS p'+j+', count(DISTINCT i.source_draft_hash) FILTER(WHERE ('+pred+') IS TRUE)::int AS d'+j+',count(*) FILTER(WHERE ('+pred+') IS NULL)::int AS u'+j;
  });
  const out=(await query('WITH protected AS MATERIALIZED ('+FILTERED_DAILY_PROTECTION_SQL+') SELECT '+expr.join(',')+" FROM draft_run_serving_inventory i JOIN draft_run_filtered_practice_facts a ON a.puzzle_id=i.puzzle_id COLLATE \"default\" AND a.attribute_version=$4 JOIN draft_run_puzzle_ratings r ON r.puzzle_id=i.puzzle_id COLLATE \"default\" AND r.difficulty_version=$3 JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=i.puzzle_id COLLATE \"default\" AND f.feature_version='stakes-v1' LEFT JOIN draft_run_filtered_practice_decks d ON d.set_id=i.set_id AND d.source_draft_hash=i.source_draft_hash AND d.source_event_type=a.source_event_type AND d.attribute_version=$4 LEFT JOIN draft_run_filtered_practice_cutoffs c ON c.snapshot_id=i.snapshot_id AND c.set_id=i.set_id AND c.source_event_type=a.source_event_type AND c.pick_number=i.pick_number AND c.attribute_version=$4 AND c.strength_sha256=a.strength_sha256 WHERE i.snapshot_id=$1::bigint AND i.set_id=$2 AND i.pick_number BETWEEN 1 AND $5::int AND NOT EXISTS(SELECT 1 FROM protected x WHERE x.puzzle_id=i.puzzle_id OR x.source_draft_hash=i.source_draft_hash)",params)).rows[0];
  for(const [j,c] of batch.entries()){
   let picks=0,unknown=0;const sources=new Set();
   for(const entry of eligible){
    const match=expectedOption(entry,c.criterion,c.value);
    if(match===true){picks++;sources.add(entry.source);}else if(match==null)unknown++;
   }
   const actual={picks:Number(out['p'+j]),drafts:Number(out['d'+j]),unknown:Number(out['u'+j])};
   if(actual.picks!==picks||actual.drafts!==sources.size||actual.unknown!==unknown){
    save(set+'-predicate-mismatch',{set,criterion:c.criterion,option:FILTER_CATALOG[c.criterion].options?c.value:'search',actual,expected:{picks,drafts:sources.size,unknown}});throw Error('Filter count differs from source oracle.');
   }
   counts.push({criterion:c.criterion,option:FILTER_CATALOG[c.criterion].options?c.value:c.value===absent?'absent':'present',...actual});
  }
 }
 const inv=filters=>createFilteredPracticeInventory(query,{snapshotId:SNAPSHOT,snapshotRevision:REVISION,difficultyVersion:DIFFICULTY,setIds:[set],filters});
 const benchmark=[],byId=new Map(eligible.map(x=>[x.id,x]));
 for(const preset of FILTER_PRESETS){
  const durations=[],draws=[];let observed;
  for(let trial=0;trial<3;trial++){
   const inventory=inv(preset.filters);
   let start=performance.now();const c=await inventory.counts();durations.push(Math.round(performance.now()-start));
   if(observed&&JSON.stringify(observed)!==JSON.stringify(c))throw Error('Counts changed during benchmark.');
   observed=c;
   if(c.matchingDrafts>=8){
    start=performance.now();const run=await sampleFilteredPractice(inventory,'representative-'+trial);draws.push(Math.round(performance.now()-start));
    for(const item of run){
     const e=byId.get(item.puzzle_id);
     if(!e||!Object.entries(preset.filters).every(([k,values])=>values.some(v=>expectedOption(e,k,v)===true)))throw Error('Sampled puzzle fails raw source oracle.');
    }
   }
  }
  benchmark.push({preset:preset.id,...observed,count_ms:durations,sample_ms:draws});
 }
 return {auditedPicks:audited.length,protectedPicks:audited.length-eligible.length,validatedOptions:counts.length,counts,thresholdDistributions:stats,benchmark};
}
try{
 fs.mkdirSync(ROOT+'/pins',{recursive:true});fs.mkdirSync(ROOT+'/results',{recursive:true});
 const query=await target();progress({stage:'authorized-clone-verified'});
 // First finish the scoped materialization, then audit the materialized
 // sets. A single audit failure must not hide other successful set receipts.
 const cache=new Map(),missing=new Set(),materialized=[],failures=[];
 for(const set of SETS){
  try{
   stage=set+':printing-inventory';
   const inventory=await printingInventory(query,set);
   stage=set+':scryfall';
   const retainedPath='artifacts/filtered-practice-prior/pins/'+set+'.json';
   let bytes,pin;
   if(fs.existsSync(retainedPath)){
    bytes=fs.readFileSync(retainedPath);
    const retained=readPinnedPrintingMetadata(bytes,set);
    if(JSON.stringify([...retained.requested].sort())!==JSON.stringify(inventory.ids)||retained.data.scan_coverage.puzzles!==inventory.puzzles||retained.data.scan_coverage.unresolved_entries!==inventory.unresolved)throw Error('Retained printing inventory differs.');
    pin=retained.data;
    for(const record of retained.byPrinting.values())cache.set(record.id,record);
    for(const id of retained.missing)missing.add(id);
   }else{
    const wanted=inventory.ids.filter(id=>!cache.has(id)&&!missing.has(id));
    const fetched=await fetchExactPrintings(wanted);
    for(const record of fetched.records)cache.set(record.id,record);
    for(const id of fetched.missing)missing.add(id);
    pin={schema:METADATA_SCHEMA,set_id:set,source:{provider:'Scryfall',endpoint:'https://api.scryfall.com/cards/collection'},requested_ids:inventory.ids,missing_ids:inventory.ids.filter(id=>missing.has(id)),records:inventory.ids.filter(id=>cache.has(id)).map(id=>cache.get(id)),scan_coverage:{puzzles:inventory.puzzles,unresolved_entries:inventory.unresolved}};
    bytes=Buffer.from(JSON.stringify(pin,null,2)+'\n');
   }
   const checked=readPinnedPrintingMetadata(bytes,set);
   fs.writeFileSync(ROOT+'/pins/'+set+'.json',bytes);
   progress({stage:set+':metadata',printings:pin.records.length,missing:pin.missing_ids.length,sha256:checked.sha256});
   stage=set+':materialize';
   const inputs=await loadFilteredPracticeInputs(set,bytes);
   let scored;
   // All HOB rows were written in the first attempt; the repaired readiness
   // function verifies exact input digests and all rows before reuse. FRA is
   // rescored because its prepare-card metadata interpretation changed.
   if(set==='hob'&&fs.existsSync(retainedPath)&&!pin.records.some(r=>r.layout==='prepare')){
    const row=(await query('SELECT pack1_refresh_filtered_practice_set($1::bigint,$2::bigint,$3,$4,$5,$6) AS ready',[SNAPSHOT,REVISION,set,checked.sha256,inputs.strength?.sha256??null,inputs.catalogSha??null])).rows[0];
    const ready=json(row.ready);
    if(Number(ready.scoredPicks)!==inventory.puzzles)throw Error('Retained HOB completeness mismatch.');
    const decks=Number((await query("SELECT count(*)::int AS n FROM draft_run_filtered_practice_decks WHERE set_id=$1 AND attribute_version=$2",[set,FILTERED_PRACTICE_ATTRIBUTE_VERSION])).rows[0].n);
    scored={set,puzzles:inventory.puzzles,written:0,deckRows:decks,deckWritten:0,ready,reused:true};
   }else scored=await scoreFilteredPracticeSet(query,scope(set),inputs,{batchSize:1000});
   save(set+'-materialized',{set,metadataSha:checked.sha256,...scored});
   progress({stage:set+':materialized',puzzles:scored.puzzles,deckRows:scored.deckRows,strengthRatedPicks:scored.ready.strengthRatedPicks,cutoffGroups:scored.ready.cutoffGroups});
   materialized.push({set,scored,printings:pin.records.length,missing:pin.missing_ids.length});
  }catch(error){
   const receipt=safeFailure(stage,error);failures.push(receipt);progress({status:'failed',...receipt});
   // A rate limit or failed metadata transport is not permission to send
   // more requests. Stop acquisition, but retain verified completed sets.
   if(stage.endsWith(':scryfall'))break;
  }
 }
 for(const item of materialized){
  const {set,scored,printings,missing}=item;
  stage=set+':audit';
  try{
   const inputs=await loadFilteredPracticeInputs(set,fs.readFileSync(ROOT+'/pins/'+set+'.json'));
   const report=await auditSet(query,set,inputs);save(set+'-audit',{set,...report});
   receipts.push({set,puzzles:scored.puzzles,printings,missing,strengthRatedPicks:scored.ready.strengthRatedPicks,validatedOptions:report.validatedOptions});
   progress({stage:set+':audited',...receipts.at(-1),benchmark:report.benchmark.map(b=>({preset:b.preset,matchingDrafts:b.matchingDrafts,count_ms:b.count_ms,sample_ms:b.sample_ms}))});
  }catch(error){const receipt=safeFailure(stage,error);failures.push(receipt);progress({status:'failed',...receipt});}
 }
 // Only the follow-up repair job executes the final optimized multi-set
 // adapter. Check every selected set has a ready marker and measure without
 // expanding the authorized inventory. Do not return puzzle/source IDs.
 if(REPAIR){
  stage='optimized-multi-set-benchmark';
  const benchmark=[];
  for(const setIds of [ALL_SETS.filter(s=>s!=='powered-cube'),['powered-cube'],ALL_SETS]){
   for(const [label,filters] of [['hard',{difficulty:['hard']}],['contested',{split:['two-way','three-way']}],['rare-fest',{packRarity:['three-plus-rares-mythics']}],['cheap',{packManaCurve:['cheap-heavy']}],['expensive',{packManaCurve:['expensive-heavy']}],['bottom-strength',{packStrengthQuintile:['1'],packStrengthTraits:['no-strong']}]]){
    const inv=createFilteredPracticeInventory(query,{snapshotId:SNAPSHOT,snapshotRevision:REVISION,difficultyVersion:DIFFICULTY,setIds,filters});
    const durations=[],draws=[];let counts;
    for(let i=0;i<3;i++){
     let t=performance.now();const value=await inv.counts();durations.push(Math.round(performance.now()-t));
     if(counts&&JSON.stringify(value)!==JSON.stringify(counts))throw Error('Optimized counts changed.');
     counts=value;
     if(counts.matchingDrafts>=8){t=performance.now();const run=await sampleFilteredPractice(inv,'optimized-'+i);draws.push(Math.round(performance.now()-t));if(run.length!==8)throw Error('Invalid optimized draw.');}
    }
    benchmark.push({scope:setIds.length===1?'cube':setIds.length===ALL_SETS.length?'all-six':'five-regular',filter:label,...counts,count_ms:durations,sample_ms:draws});
   }
  }
  save('optimized-multi-set-benchmark',{cases:benchmark});
  progress({stage:'optimized-multi-set-benchmark',cases:benchmark});
 }
 const status=receipts.length===SETS.length&&!failures.length?'passed':'failed';
 save('summary',{status,materialized:materialized.map(x=>({set:x.set,puzzles:x.scored.puzzles})),sets:receipts,failures});
 progress({stage:'complete',status,sets:receipts,failures});
 if(status!=='passed')process.exitCode=1;
}catch(error){
 const result={status:'failed',...safeFailure(stage,error),completed:receipts};
 save('summary',result);progress(result);process.exitCode=1;
}finally{if(connectionFile)fs.rmSync(connectionFile,{force:true});}
