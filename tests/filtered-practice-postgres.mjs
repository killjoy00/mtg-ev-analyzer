// Local disposable PostgreSQL only. Synthetic facts are scoped to this
// rolled-back fixture transaction, never to the player corpus.
//
// Every catalog option, plus random multi-filter combinations, is counted by
// the production adapter (over the published match matrix) and compared with
// the independent source-audit evaluator for exact matches, drafts and
// unknown picks. Facts deliberately include genuine historical gaps.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {practiceBatchKeys,loadPracticeRatingScope,loadPracticeRatings,initialPracticeAnchor,replacePracticeAnchor,practiceRerollBounds,publicPracticeDifficulty} from '../worker/player-practice-cache.mjs';
import {PLAYER_PRACTICE_DIFFICULTY_VERSION,playerPracticeBand} from '../worker/player-practice-difficulty.mjs';
import {fixturePool,postgresTransport,SQL_CONNECTION} from './support/postgres-fixture.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION,V7_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {DRAFT_RUN_SELECTION_VERSION,maxRunPick} from '../draft-run-policy.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {FILTER_CATALOG} from '../practice-filter-catalog.mjs';
import {deriveFilteredPracticeDetails} from '../worker/filtered-practice-details.mjs';
import {createFilteredPracticeInventory,compileFilteredPracticeMatrixPredicate,FILTERED_DAILY_PROTECTION_SQL,FILTER_LAYOUT_SHA256} from '../worker/filtered-practice-filters.mjs';
import {sampleFilteredPractice} from '../worker/filtered-practice-sampler.mjs';
import {countFilteredPractice,drawFilteredPractice,rerollFilteredPractice,filteredPracticeValues} from '../worker/filtered-practice-service.mjs';
import {customSetsFromSnapshot} from '../worker/draft-run-selection.mjs';
import {expectedOption,rankQuintiles} from '../scripts/filtered-practice-source-audit.mjs';
import {maintainFilteredPractice} from '../scripts/filtered-practice-maintain.mjs';
import {inspectFilteredPracticeCache} from '../worker/player-cache-watchdog.mjs';

const pool=fixturePool(),client=await pool.connect(),q=(sql,params=[])=>client.query(sql,params);
const metadata='a'.repeat(64),strength='b'.repeat(64),catalog='c'.repeat(64);
let seed=1992;const rnd=()=>((seed=Math.imul(seed^seed>>>15,2246822507)+0x6d2b79f5|0)>>>0)/2**32;
const pick=xs=>xs[Math.floor(rnd()*xs.length)];
const int=(lo,hi)=>lo+Math.floor(rnd()*(hi-lo+1));
const chance=p=>rnd()<p;
const NAMES=['Alpha','Beta','Gamma','Delta','Echo'],TYPES=['Elf','Human','Time Lord'];
const sample=(xs,n)=>[...new Set(Array.from({length:n},()=>pick(xs)))].sort();
const SETS=['dsk','mom','powered-cube'];
const combine=(entry,filters)=>{
 let unknown=false;
 for(const [k,values] of Object.entries(filters)){
  const results=values.map(v=>expectedOption(entry,k,v));
  if(results.includes(true))continue;
  if(results.some(x=>x==null)){unknown=true;continue;}
  return false;
 }
 return unknown?null:true;
};
try{
 await q('BEGIN');
 let savepoints=0;
 const fails=async(run,expected,message)=>{const name='expected_failure_'+(++savepoints);await q('SAVEPOINT '+name);try{await assert.rejects(run,expected,message);}finally{await q('ROLLBACK TO SAVEPOINT '+name);}};
 const snap=(await q('SELECT pack1_build_serving_snapshot($1,$2,$3) AS snapshot',[DRAFT_RUN_CORPUS_VERSION,DRAFT_RUN_DIFFICULTY_VERSION,SERVING_POLICY_VERSION])).rows[0].snapshot;
 const snapshotId=String(snap.id),snapshotRevision=String(snap.revision);
 const rows=(await q("SELECT i.puzzle_id,i.source_draft_hash,i.set_id,i.pick_number,i.band,r.rating,r.target_support_ratio,f.credible_count,f.trophy_off_colour FROM draft_run_serving_inventory i JOIN draft_run_puzzle_ratings r ON r.puzzle_id=i.puzzle_id COLLATE \"default\" AND r.difficulty_version=$3 JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=i.puzzle_id COLLATE \"default\" AND f.feature_version='stakes-v1' WHERE i.snapshot_id=$1::bigint AND i.set_id=ANY($2::text[]) ORDER BY i.puzzle_id",[snapshotId,SETS,DRAFT_RUN_DIFFICULTY_VERSION])).rows;
 const inScope=(await q('SELECT count(*)::int n FROM draft_run_serving_inventory WHERE snapshot_id=$1::bigint AND set_id=ANY($2::text[])',[snapshotId,SETS])).rows[0].n;
 assert.equal(rows.length,inScope,'every fixture pick has a rating and features');
 // The writer accepts exactly the keys the production derivation emits.
 const FACT_KEYS=Object.keys(deriveFilteredPracticeDetails({})).sort();
 const eventOf=new Map(),facts=[],decks=new Map();
 for(const row of rows){
  const event=eventOf.get(row.source_draft_hash)??(eventOf.set(row.source_draft_hash,chance(.7)?'PremierDraft':'TradDraft'),eventOf.get(row.source_draft_hash));
  const n=Number(row.pick_number),size=Math.max(3,16-n),prior=n-1,lands=int(0,2),rare=pick([0,0,0,1,1,2,3,4]),mythic=pick([0,0,0,1,2]),special=pick([0,0,0,0,1]);
  const uncommon=int(0,Math.max(0,size-rare-mythic-special)),common=Math.max(0,size-rare-mythic-special-uncommon),nonland=size-lands;
  const rated=!chance(.15),top3=rated?int(0,30)/10:null,packNames=sample(NAMES,3),priorNames=prior?sample(NAMES,Math.min(prior,3)):[];
  const priorRare=prior?int(0,Math.min(prior,2)):0,priorMythic=prior?int(0,Math.min(prior-priorRare,1)):0,priorCreatures=prior?int(0,prior):0;
  const fact={pack_size:size,pack_common:common,pack_uncommon:uncommon,pack_rare:rare,pack_mythic:mythic,pack_special:special,pack_names:packNames,
   pack_creatures:int(0,size),pack_planeswalkers:pick([0,0,0,1]),pack_nonbasic_lands:pick([0,0,1]),trophy_name:pick(packNames),trophy_rarity:pick(['common','uncommon','rare','mythic']),
   trophy_types:sample(['Creature','Instant','Sorcery','Artifact','Enchantment','Land','Planeswalker'],2),prior_size:prior,prior_rare:priorRare,prior_mythic:priorMythic,prior_names:priorNames,prior_creatures:priorCreatures,
   first_rarity:prior?pick(['common','uncommon','rare','mythic']):null,source_event_type:event,premier_record:event==='PremierDraft'?pick(['7-0','7-1','7-2',null]):null,
   pack_multicolor:int(0,3),pack_colorless:int(0,2),pack_color_spells:Array.from({length:5},()=>int(0,nonland)),pack_cheap_spells:int(0,nonland),pack_expensive_spells:int(0,nonland),pack_nonland_spells:nonland,
   pack_creature_types:sample(TYPES,int(0,2)).filter(()=>true),trophy_colors:int(0,31),trophy_mana_value:int(0,7),prior_colors:prior?int(0,31):0,prior_multicolor:prior?chance(.5):false,
   prior_cheap_creature:prior?chance(.5):false,prior_expensive_spell:prior?chance(.5):false,
   pack_best_strength:rated?top3+1:null,pack_top3_strength:top3,pack_strength_gap:rated?int(0,5)/2:null,pack_strong_count:rated?int(0,4):null,pack_exceptional_count:rated?int(0,3):null,
   pack_strong_common:rated?chance(.3):null,pack_weak_rare_strong_common:rated?chance(.1):null,trophy_strongest:rated?chance(.5):null,trophy_passed_stronger:rated?chance(.5):null,
   first_exceptional:prior?(chance(.1)?null:chance(.2)):false};
  assert.deepEqual(Object.keys(fact).sort(),FACT_KEYS.filter(k=>k!=='puzzle_id'));
  facts.push({puzzle_id:row.puzzle_id,...fact});
  const key=row.set_id+'\u0000'+row.source_draft_hash;
  if(!decks.has(key))decks.set(key,{set:row.set_id,source_draft_hash:row.source_draft_hash,source_event_type:event,
   ...(chance(.25)?{deck_names:null,main_colors:null,splash_colors:null}:{deck_names:sample(NAMES,3),main_colors:pick([3,5,9,6,24,7,13,28]),splash_colors:pick([0,0,8,16])})});
 }
 const writeFacts=async(set,x)=>Number((await q('SELECT pack1_write_filtered_practice_facts($1,$2,$3,$4::jsonb) AS n',[set,metadata,strength,JSON.stringify(x)])).rows[0].n);
 const writeDecks=async(set,x)=>Number((await q('SELECT pack1_write_filtered_practice_decks($1,$2,$3::jsonb) AS n',[set,catalog,JSON.stringify(x)])).rows[0].n);
 const refresh=async set=>(await q('SELECT pack1_refresh_filtered_practice_set($1::bigint,$2::bigint,$3,$4,$5,$6) AS ready',[snapshotId,snapshotRevision,set,metadata,strength,catalog])).rows[0].ready;
 const bySet=set=>facts.filter(f=>rows.find(r=>r.puzzle_id===f.puzzle_id).set_id===set);
 for(const set of SETS){
  const own=bySet(set);
  for(let i=0;i<own.length;i+=500)assert.equal(await writeFacts(set,own.slice(i,i+500)),own.slice(i,i+500).length);
  const ownDecks=[...decks.values()].filter(d=>d.set===set).map(({set,...d})=>d);
  assert.equal(await writeDecks(set,ownDecks),ownDecks.length);
 }
 // A misspelled or missing derived key is rejected rather than stored as NULL.
 await fails(()=>q('SELECT pack1_write_filtered_practice_facts($1,$2,$3,$4::jsonb)',['dsk',metadata,strength,JSON.stringify([{...bySet('dsk')[0],pack_colour_spells:[0,0,0,0,0]}])]),/do not match the fact schema/);
 const inv=(filters,setIds=SETS)=>createFilteredPracticeInventory(q,{snapshotId,snapshotRevision,difficultyVersion:DRAFT_RUN_DIFFICULTY_VERSION,setIds,filters});
 await fails(()=>inv({difficulty:['hard']}).counts(),{status:503},'not published yet');
 const ready={};
 for(const set of SETS){ready[set]=await refresh(set);assert.equal(ready[set].layout,FILTER_LAYOUT_SHA256);}
 assert.equal(await writeFacts('dsk',bySet('dsk').slice(0,1)),0,'unchanged facts do not invalidate readiness');
 // Exercise the exact compact watchdog SQL against the verified fixture
 // generation, including duplicate group rows and all sets outside SETS.
 const expectedMissing=new Set(snap.groups.map(g=>g.set_id).filter(set=>!SETS.includes(set))).size;
 const watchdogBefore=await inspectFilteredPracticeCache(q);
 assert.deepEqual(watchdogBefore,{snapshotId,revision:snapshotRevision,missing:expectedMissing});

 // Expected values from the independent evaluator.
 const factById=new Map(facts.map(f=>[f.puzzle_id,f]));
 const entries=rows.map(row=>{
  const a=factById.get(row.puzzle_id),deck=decks.get(row.set_id+'\u0000'+row.source_draft_hash);
  return {id:row.puzzle_id,source:row.source_draft_hash,set:row.set_id,pick:Number(row.pick_number),a,d:{deck_names:deck.deck_names,main_colors:deck.main_colors,splash_colors:deck.splash_colors},
   row:{band:row.band,rating:row.rating==null?null:Number(row.rating),target_support_ratio:row.target_support_ratio==null?null:Number(row.target_support_ratio),credible_count:row.credible_count==null?null:Number(row.credible_count),trophy_off_colour:row.trophy_off_colour==null?null:row.trophy_off_colour===true||row.trophy_off_colour==='t'},quintile:null};
 });
 const cohorts=new Map();
 for(const e of entries)if(e.a.pack_top3_strength!=null){const k=e.set+':'+e.a.source_event_type+':'+e.pick;if(!cohorts.has(k))cohorts.set(k,[]);cohorts.get(k).push(e);}
 for(const list of cohorts.values())rankQuintiles(list);
 assert.ok(entries.some(e=>e.quintile!=null),'fixture cohorts are large enough to rank');
 const protectedRows=(await q(FILTERED_DAILY_PROTECTION_SQL)).rows,protectedSources=new Set(protectedRows.map(r=>r.source_draft_hash));
 const eligibleNow=()=>entries.filter(e=>e.pick>=1&&e.pick<=maxRunPick(e.set==='powered-cube'?'powered-cube':'mixed')&&!protectedSources.has(e.source));
 const drafts=(filters,setIds=SETS)=>new Set(eligibleNow().filter(e=>setIds.includes(e.set)&&combine(e,filters)===true).map(e=>e.source)).size;
 const expect=(filters,setIds=SETS,size=8)=>{
  let picks=0,unknown=0;
  for(const e of eligibleNow()){if(!setIds.includes(e.set))continue;const m=combine(e,filters);if(m===true)picks++;else if(m==null)unknown++;}
  return {matchingPicks:picks,unknownPicks:unknown,playable:drafts(filters,setIds)>=size};
 };
 // Independent reference draw: every matching pick with its ticket, then each
 // draft's lowest (fresh first) ticket, as a full per-draft grouping would.
 const referenceDraw=async(filters,setIds,seed,{size=8,excludedSources=[],recentPuzzleIds=[]}={})=>{
  const params=[String(snapshotId),'{'+setIds.join(',')+'}'],p=compileFilteredPracticeMatrixPredicate(filters,params);
  params.push(seed);
  const rows=(await q("SELECT m.puzzle_id,m.source_draft_hash,m.set_id,m.source_key::text AS draft,hashint8extended(m.source_key # m.pick_number,hashtextextended($"+params.length+"::text,0))::text AS ticket FROM draft_run_filtered_practice_matrix m WHERE m.snapshot_id=$1::bigint AND m.set_id=ANY($2::text[]) AND "+p.matches+p.where.map(x=>' AND '+x).join(''),params)).rows
   .filter(r=>!protectedSources.has(r.source_draft_hash)&&!excludedSources.includes(r.source_draft_hash));
  const key=r=>[recentPuzzleIds.includes(r.puzzle_id)?1:0,BigInt(r.ticket),r.puzzle_id];
  const less=(a,b)=>{const x=key(a),y=key(b);return x[0]-y[0]||(x[1]<y[1]?-1:x[1]>y[1]?1:0)||(x[2]<y[2]?-1:x[2]>y[2]?1:0);};
  const best=new Map();
  for(const r of rows){const k=r.set_id+':'+r.draft;if(!best.has(k)||less(r,best.get(k))<0)best.set(k,r);}
  return [...best.values()].sort(less).slice(0,size).map(r=>r.puzzle_id).sort();
 };
 const v7=DRAFT_RUN_DIFFICULTY_VERSION===V7_DIFFICULTY_VERSION;
 let checked=0,positive=0,negative=0,unknownChecked=0,draws=0,probed=0,short=0;
 const SEARCH={packCardNames:'Alpha',trophyCardNames:'Beta',priorCardNames:'Gamma',packCreatureTypes:'Time Lord',deckCardNames:'Delta'};
 const optionValues=criterion=>FILTER_CATALOG[criterion].options?.map(o=>o.value)??[SEARCH[criterion],'Zulu'];
 for(const criterion of Object.keys(FILTER_CATALOG)){
  for(const value of optionValues(criterion)){
   if(criterion==='difficulty'&&value.startsWith('medium-')&&!v7)continue;
   const filters={[criterion]:[value]},expected=expect(filters),actual=await inv(filters).counts();
   assert.deepEqual(actual,expected,criterion+'='+value);
   checked++;if(expected.matchingPicks)positive++;if(expected.matchingPicks<eligibleNow().length-expected.unknownPicks)negative++;if(expected.unknownPicks)unknownChecked++;
  }
 }
 // Random multi-criteria combinations: OR within a criterion, AND across.
 const criteria=Object.keys(FILTER_CATALOG).filter(c=>c!=='difficulty'||v7);
 for(let i=0;i<60;i++){
  const filters={};
  for(const criterion of sample(criteria,int(2,3))){
   const values=optionValues(criterion),choice=FILTER_CATALOG[criterion].choice==='single'?1:int(1,2);
   filters[criterion]=sample(values,choice);
  }
  const scope=chance(.3)?[pick(SETS)]:SETS;
  const size=chance(.5)?8:int(1,8),enough=drafts(filters,scope)>=size;
  // Few matching picks from enough drafts exercises the bounded draft probe.
  if(enough&&expect(filters,scope,size).matchingPicks<size*11)probed++;if(!enough)short++;
  assert.deepEqual(await inv(filters,scope).counts({},size),expect(filters,scope,size),JSON.stringify({filters,scope,size}));
  if(drafts(filters,scope)>=size){
   const seed='combo-'+i,drawn=(await inv(filters,scope).sample(seed,{size})).selected.map(x=>x.puzzle_id).sort();
   assert.deepEqual(drawn,await referenceDraw(filters,scope,seed,{size}),'bounded draw equals full per-draft draw '+JSON.stringify({filters,scope,size}));
   draws++;
  }
  checked++;
 }
 assert.ok(positive>80&&negative>80&&unknownChecked>=10&&draws>=10&&probed>=3&&short>=3,`coverage: ${positive} positive, ${negative} negative, ${unknownChecked} unknown, ${draws} draws, ${probed} probed, ${short} short`);

 // Draws: eight distinct drafts, every pick matches, deterministic per seed.
 const broad={pickPosition:['early','middle','late']};
 const run=await sampleFilteredPractice(inv(broad),'fixture-seed');
 assert.equal(new Set(run.map(x=>x.source_draft_hash)).size,8);
 const byId=new Map(entries.map(e=>[e.id,e]));
 const tough={packRarity:['no-rares'],trophyColors:['W','G']};
 const toughRun=await sampleFilteredPractice(inv(tough),'fixture-tough').catch(e=>e);
 if(!(toughRun instanceof Error))for(const x of toughRun)assert.equal(combine(byId.get(x.puzzle_id),tough),true);
 else assert.equal(toughRun.status,409);
 assert.deepEqual(await sampleFilteredPractice(inv(broad),'fixture-seed'),run);
 for(const seed of ['a','b','c','d']){
  const recent=entries.slice(0,200).map(e=>e.id);
  assert.deepEqual((await inv(broad).sample(seed,{recentPuzzleIds:recent})).selected.map(x=>x.puzzle_id).sort(),await referenceDraw(broad,SETS,seed,{recentPuzzleIds:recent}),'fresh picks first');
  draws++;
 }
 const replacement=await sampleFilteredPractice(inv(broad),'fixture-reroll',{size:1,excludedSources:run.map(x=>x.source_draft_hash),recentPuzzleIds:run.map(x=>x.puzzle_id)});
 assert.ok(!run.some(x=>x.source_draft_hash===replacement[0].source_draft_hash));
 await fails(()=>sampleFilteredPractice(inv({packCardNames:['Zulu']}),'none'),{status:409});

 // Only TODAY's Daily is protected, and its whole source draft is left out.
 const victim=run[0],today=(await q("SELECT (statement_timestamp() AT TIME ZONE 'America/Los_Angeles')::date::text AS d")).rows[0].d;
 const others=entries.filter(e=>e.source!==victim.source_draft_hash).slice(0,7).map(e=>e.id);
 const schedule=day=>q("INSERT INTO draft_run_schedules(day,environment,corpus_version,puzzle_ids,difficulty_version,selection_version,daily_featured_sets,scoring_version,serving_policy_version) VALUES($1::date,'latest',$2,$3::jsonb,$4,$5,'[]'::jsonb,'trophy-consensus-v3',$6) ON CONFLICT(day,environment) DO UPDATE SET puzzle_ids=excluded.puzzle_ids",[day,DRAFT_RUN_CORPUS_VERSION,JSON.stringify([victim.puzzle_id,...others]),DRAFT_RUN_DIFFICULTY_VERSION,DRAFT_RUN_SELECTION_VERSION,SERVING_POLICY_VERSION]);
 const tomorrow=(await q("SELECT ($1::date+1)::text AS d",[today])).rows[0].d;
 const before=await inv(broad).counts();
 await schedule(tomorrow);
 assert.deepEqual(await inv(broad).counts(),before,'a future Daily is not hidden');
 await schedule(today);
 for(const r of (await q(FILTERED_DAILY_PROTECTION_SQL)).rows)protectedSources.add(r.source_draft_hash);
 assert.ok(protectedSources.has(victim.source_draft_hash));
 const after=await inv(broad).counts();
 assert.deepEqual(after,expect(broad));assert.ok(after.matchingPicks<before.matchingPicks);
 for(let i=0;i<5;i++)assert.ok(!(await sampleFilteredPractice(inv(broad),'after-'+i)).some(x=>x.source_draft_hash===victim.source_draft_hash));

 // Service layer used by the API: server-resolved scope, counts, draws,
 // rerolls and name search, all on the same protected inventory.
 const V=DRAFT_RUN_CORPUS_VERSION,cube={environment:'powered-cube',setIds:[],day:today};
 const cubeCount=await countFilteredPractice(q,V,{...cube,filters:broad});
 assert.deepEqual(cubeCount,{...expect(broad,['powered-cube']),set_ids:['powered-cube']});
 const drawn=await drawFilteredPractice(q,V,{...cube,filters:broad,seed:'service'});
 assert.equal(new Set(drawn.picked.map(x=>x.source_draft_hash)).size,8);
 assert.deepEqual(drawn.setIds,['powered-cube']);assert.equal(String(drawn.servingRevision),snapshotRevision);
 const fakeSession={environment:'powered-cube',custom_set_ids:[],practice_filters:broad,seed:'service',seen_sources:drawn.picked.map(x=>x.source_draft_hash),puzzle_ids:drawn.picked.map(x=>x.puzzle_id)};
 const swapped=await rerollFilteredPractice(q,V,fakeSession,{round:0,day:today});
 assert.ok(swapped&&!fakeSession.seen_sources.includes(swapped.source_draft_hash)&&combine(byId.get(swapped.puzzle_id),broad)===true);
 assert.equal(await rerollFilteredPractice(q,V,{...fakeSession,practice_filters:{packCardNames:['Zulu']}},{round:0,day:today}),null,'no match keeps the reroll');
 const names=await filteredPracticeValues(q,V,{...cube,kind:'card',search:'alph'});
 assert.equal(names[0].value,'Alpha');assert.ok(names[0].picks>0);
 assert.deepEqual(await filteredPracticeValues(q,V,{...cube,kind:'card',search:'a'}),[],'one letter does not search');
 await fails(()=>filteredPracticeValues(q,V,{...cube,kind:'deck',search:'alpha'}),{status:400});
 const live=customSetsFromSnapshot((await q('SELECT pack1_serving_snapshot($1,$2,$3) AS s',[V,DRAFT_RUN_DIFFICULTY_VERSION,SERVING_POLICY_VERSION])).rows[0].s,today).map(x=>x.set_id).filter(id=>SETS.includes(id));
 // The small fixture has too few picks for regular sets to qualify for custom
 // practice, so only cube scope runs end to end here; chosen regular sets
 // still have to be available for practice.
 if(live.length)assert.deepEqual(await countFilteredPractice(q,V,{environment:'mixed',setIds:live,filters:broad,day:today}),{...expect(broad,live),set_ids:[...live].sort()});
 else await fails(()=>countFilteredPractice(q,V,{environment:'mixed',setIds:['dsk'],filters:broad,day:today}),{status:400});
 await fails(()=>countFilteredPractice(q,V,{environment:'mixed',setIds:['not-a-set'],filters:broad,day:today}),{status:400});

 // Exercise the exact worker SQL-over-HTTP transport on this same
 // uncommitted fixture. Native pg accepts array parameters that the
 // worker stringifies; the production adapter must encode them itself.
 const savedFetch=globalThis.fetch,savedConnection=process.env.DATABASE_URL;
 try{
  process.env.DATABASE_URL=SQL_CONNECTION;
  globalThis.fetch=postgresTransport(client);
  const {query:wireQuery}=await import('../worker/growth-function.js');
  assert.deepEqual(await countFilteredPractice(wireQuery,V,{...cube,filters:broad}),cubeCount);
  const wireDraw=await drawFilteredPractice(wireQuery,V,{...cube,filters:broad,seed:'service'});
  assert.deepEqual(wireDraw.picked,drawn.picked);
  assert.deepEqual(await rerollFilteredPractice(wireQuery,V,fakeSession,{round:0,day:today}),swapped);
  assert.deepEqual(await filteredPracticeValues(wireQuery,V,{...cube,kind:'card',search:'alph'}),names);
  if(live.length)assert.deepEqual(await countFilteredPractice(wireQuery,V,{environment:'mixed',setIds:live,filters:broad,day:today}),{...expect(broad,live),set_ids:[...live].sort()});
 }finally{
  globalThis.fetch=savedFetch;
  if(savedConnection===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=savedConnection;
 }
 console.log('Filtered Practice service: real SQL-over-HTTP parameter encoding and raw-text result contract passed.');

 // #2018: run the same actual count/draw adapter against a separately
 // published, complete calibrated rating cache. Old-schema/dormant checks
 // above run first; install only the owner-gated cache on this fixture.
 await q(fs.readFileSync('migrations/0101_player_practice_predictions.sql','utf8'));
 await q(fs.readFileSync('migrations/0104_player_practice_finalize_coverage.sql','utf8'));
 const ctx={snapshotId,servingRevision:snapshotRevision,day:today,modelHash:'a'.repeat(64),calendarHash:'b'.repeat(64),
  setReleaseDates:{dsk:'2024-09-27',mom:'2023-04-21'},releaseDates:['2023-04-21','2024-09-27'],
  fit:{bounds:{"maxAgeDays":1474,"maxRank":22}},sets:{mixed:['dsk','mom'],'powered-cube':['powered-cube']}};
 // Only Cube is needed for the actual new filter contract; no invented
 // current release calendar or real-player outcomes in this fixture.
 const environment='powered-cube',setIds=['powered-cube'];
 const [key]=practiceBatchKeys(ctx,environment);
 const batch=(await q("INSERT INTO draft_run_player_practice_batches(snapshot_id,serving_revision,environment,set_id,difficulty_version,model_hash,feature_hash,created_for_day,calendar_hash) VALUES($1::bigint,$2::bigint,$3,$4,$5,$6,$7,$8::date,$9) RETURNING id::text",[snapshotId,snapshotRevision,environment,key.set_id,PLAYER_PRACTICE_DIFFICULTY_VERSION,ctx.modelHash,key.feature_hash,today,ctx.calendarHash])).rows[0].id;
 const calibrated=new Map(),cubeEntries=entries.filter(e=>e.set==='powered-cube'&&e.pick>=2&&e.pick<=maxRunPick('powered-cube'));
 assert.ok(entries.some(e=>e.set==='powered-cube'&&e.pick>maxRunPick('powered-cube')),'Fixture contains archived out-of-window picks');
 const slots=['easy','medium-normal','medium-split','hard'];
 const ratingValues=[[.75,.85],[.5,.76],[.45,.85],[.35,.6]];
 for(const [i,e] of cubeEntries.entries()){
  const slot=slots[i%4],[t,s]=ratingValues[i%4];calibrated.set(e.id,{slot,band:playerPracticeBand(slot),t,s});
 }
 await fails(()=>loadPracticeRatingScope(q,ctx,environment),{status:503},'incomplete batch is not serveable');
 await fails(()=>q('UPDATE draft_run_player_practice_batches SET completed_at=now(),row_count=$2 WHERE id=$1::bigint',[batch,cubeEntries.length]),/coverage mismatch/,'empty cache cannot publish');
 for(let i=0;i<cubeEntries.length;i+=300){
  const data=cubeEntries.slice(i,i+300).map(e=>({id:e.id,round:e.pick-1,...calibrated.get(e.id)}));
  await q("INSERT INTO draft_run_player_practice_predictions(batch_id,puzzle_id,round,slot,trophy,score) SELECT $1::bigint,id,round,slot,t,s FROM jsonb_to_recordset($2::jsonb) AS x(id text,round smallint,slot text,t float8,s float8)",[batch,JSON.stringify(data)]);
 }
 const firstCube=cubeEntries[0];
 const archivedCube=entries.find(e=>e.set==='powered-cube'&&e.pick>maxRunPick('powered-cube'));
 const finalize=()=>q('UPDATE draft_run_player_practice_batches SET completed_at=now(),row_count=$2 WHERE id=$1::bigint',[batch,cubeEntries.length]);
 await fails(async()=>{
  await q('UPDATE draft_run_player_practice_predictions SET round=1+round%10 WHERE batch_id=$1::bigint AND puzzle_id=$2',[batch,firstCube.id]);
  await finalize();
 },/coverage mismatch/,'correct count with a wrong round cannot publish');
 await fails(async()=>{
  await q('UPDATE draft_run_player_practice_predictions SET puzzle_id=$3 WHERE batch_id=$1::bigint AND puzzle_id=$2',[batch,firstCube.id,archivedCube.id]);
  await finalize();
 },/coverage mismatch/,'correct count with an archived pick cannot publish');
 await finalize();
 await fails(()=>q('UPDATE draft_run_player_practice_predictions SET score=score WHERE batch_id=$1::bigint',[batch]),/immutable/);
 await fails(()=>q('UPDATE draft_run_player_practice_batches SET row_count=row_count WHERE id=$1::bigint',[batch]),/immutable/);
 const scope=await loadPracticeRatingScope(q,ctx,environment);
 const newInv=filters=>createFilteredPracticeInventory(q,{snapshotId,snapshotRevision,difficultyVersion:DRAFT_RUN_DIFFICULTY_VERSION,setIds,filters,playerRatingScope:scope});
 const eligibleCube=eligibleNow().filter(e=>e.set==='powered-cube');
 const expectedNew=(filters,size=8)=>{
  const {difficulty,...other}=filters;let picks=0,unknown=0;const sources=new Set();
  for(const e of eligibleCube){
   if(difficulty&&!difficulty.includes(calibrated.get(e.id).band))continue;
   const match=combine(e,other);if(match===true){picks++;sources.add(e.source);}else if(match==null)unknown++;
  }
  return {matchingPicks:picks,unknownPicks:unknown,playable:sources.size>=size};
 };
 for(const band of ['easy','medium','hard']){
  for(const extra of [{},{pickPosition:['early','middle']},{packRarity:['no-rares']}]) {
   const filters={difficulty:[band],...extra},expected=expectedNew(filters);
   assert.deepEqual(await newInv(filters).counts(),expected);
   if(expected.playable){
    const picks=await sampleFilteredPractice(newInv(filters),'new-'+band+JSON.stringify(extra));
    assert.equal(new Set(picks.map(x=>x.source_draft_hash)).size,8);
    assert.ok(picks.every(x=>calibrated.get(x.puzzle_id).band===band&&combine(byId.get(x.puzzle_id),extra)===true));
    const receipts=await loadPracticeRatings(q,scope,picks.map(x=>x.puzzle_id));
    assert.ok(receipts.every((r,i)=>r.puzzleId===picks[i].puzzle_id&&r.band===band&&r.version===PLAYER_PRACTICE_DIFFICULTY_VERSION));
    assert.deepEqual(Object.keys(publicPracticeDifficulty(receipts[0])).sort(),['band','rating','version']);
    const anchor=initialPracticeAnchor(receipts[0]),bounds=practiceRerollBounds(anchor,receipts[0].puzzleId);
    const [replacement]=await sampleFilteredPractice(newInv(filters),'new-reroll-'+band,{size:1,excludedSources:picks.slice(0,1).map(p=>p.source_draft_hash),ratingBounds:bounds});
    const [rated]=await loadPracticeRatings(q,scope,[replacement.puzzle_id]);
    const updated=replacePracticeAnchor(anchor,receipts[0].puzzleId,rated);
    assert.deepEqual(updated.original,anchor.original);assert.equal(updated.history.length,2);
   }
  }
 }
 assert.deepEqual(await newInv(broad).counts(),await inv(broad,setIds).counts(),'non-difficulty filters retain exactly the same inventory');
 assert.deepEqual(await newInv(broad).sample('unchanged'),await inv(broad,setIds).sample('unchanged'),'non-difficulty draw is identical');
 assert.ok(eligibleCube.some(e=>calibrated.get(e.id).band!==e.row.band),'fixture distinguishes legacy and calibrated bands');
 console.log('Calibrated Practice: actual PostgreSQL publication, immutable rows, exact filter counts and seeded draws, receipts and reroll bounds passed.');

 // Readiness fails closed: changed facts, incomplete processing, layout drift.
 const first=bySet('dsk')[0];
 assert.equal(await writeFacts('dsk',[{...first,pack_names:null}]),1);
 await fails(()=>inv(broad).counts(),{status:503});
 await fails(()=>refresh('dsk'),error=>/processing is incomplete/.test(error.message)&&/pack_names/.test(error.detail));
 assert.equal(await writeFacts('dsk',[first]),1);
 await refresh('dsk');
 assert.deepEqual(await inv(broad).counts(),after);
 await q("UPDATE draft_run_filtered_practice_ready SET layout_sha256=repeat('0',64) WHERE snapshot_id=$1::bigint AND set_id='mom'",[snapshotId]);
 await fails(()=>inv(broad).counts(),{status:503});
 assert.deepEqual(await inspectFilteredPracticeCache(q),{...watchdogBefore,missing:expectedMissing+1},'wrong filter layout is missing readiness');
 assert.deepEqual(await inv(broad,['dsk']).counts(),expect(broad,['dsk']),'other sets keep working');
 // A chosen set that is not ready waits; the default scope uses ready sets only.
 if(live.includes('mom'))await fails(()=>countFilteredPractice(q,V,{environment:'mixed',setIds:['mom'],filters:broad,day:today}),{status:503});
 if(live.includes('dsk'))assert.ok((await countFilteredPractice(q,V,{environment:'mixed',setIds:[],filters:broad,day:today})).set_ids.every(id=>id!=='mom'));
 // Maintenance after a revision change (#1992 release): a new snapshot is
 // rebuilt from stored facts without Scryfall, the set with layout drift is
 // repaired, superseded rows are pruned, and a second run has nothing to do.
 const noScryfall=async()=>{throw Error('Scryfall must not be called when stored facts cover the set.');};
 const maintain=()=>maintainFilteredPractice(q,{sets:SETS,fetchPrintings:noScryfall,digests:async()=>({strength,catalog})});
 const repaired=await maintain();
 assert.equal(repaired.status,'ready');
 assert.deepEqual(repaired.results.map(r=>[r.set,r.action]),[['mom','rebuilt']],'only the drifted set is processed');
 assert.deepEqual(await inspectFilteredPracticeCache(q),watchdogBefore,'maintenance restores the exact verified readiness');
 await q('SELECT pack1_bump_serving_revision()');
 const oldMatrix=Number((await q('SELECT count(*)::int n FROM draft_run_filtered_practice_matrix WHERE snapshot_id=$1::bigint',[snapshotId])).rows[0].n);
 assert.ok(oldMatrix>0);
 const moved=await maintain();
 assert.equal(moved.status,'ready');
 assert.notEqual(moved.revision,snapshotRevision);
 assert.deepEqual(moved.results.map(r=>[r.set,r.action]).sort(),SETS.map(set=>[set,'rebuilt']).sort());
 assert.ok(moved.results.every(r=>Number.isInteger(r.rebuild_ms)&&r.matrix_picks>0));
 assert.equal(moved.pruned.matrix_rows,oldMatrix,'superseded matrix rows are pruned');
 assert.equal(Number((await q('SELECT count(*)::int n FROM draft_run_filtered_practice_ready WHERE snapshot_id=$1::bigint',[snapshotId])).rows[0].n),0);
 const next=(await q('SELECT pack1_build_serving_snapshot($1,$2,$3) AS s',[V,DRAFT_RUN_DIFFICULTY_VERSION,SERVING_POLICY_VERSION])).rows[0].s;
 assert.equal(String(next.revision),moved.revision);
 const nextInv=createFilteredPracticeInventory(q,{snapshotId:String(next.id),snapshotRevision:String(next.revision),difficultyVersion:DRAFT_RUN_DIFFICULTY_VERSION,setIds:SETS,filters:broad});
 assert.deepEqual(await nextInv.counts(),after,'the rebuilt snapshot counts exactly as before');
 const idle=await maintain();
 assert.deepEqual([idle.status,idle.results.length,idle.pruned.matrix_rows],['ready',0,0],'nothing to do once ready');
 // Stored facts that fail readiness (made before a derivation fix) are
 // rescored, not retried from storage on every run.
 const [gapSet]=SETS,gapPick=bySet(gapSet)[0];
 assert.equal((await q("UPDATE draft_run_filtered_practice_facts SET pack_common=NULL WHERE puzzle_id=$1 AND attribute_version='filtered-practice-facts-v3'",[gapPick.puzzle_id])).rowCount,1);
 await q('DELETE FROM draft_run_filtered_practice_ready WHERE set_id=$1',[gapSet]);
 // Production runs each statement on its own; give each one a savepoint so a
 // failed refresh does not abort the enclosing fixture transaction.
 const statement=async(sql,params)=>{await q('SAVEPOINT maintenance_statement');try{const r=await q(sql,params);await q('RELEASE SAVEPOINT maintenance_statement');return r;}catch(error){await q('ROLLBACK TO SAVEPOINT maintenance_statement');throw error;}};
 const rescored=[];
 const healed=await maintainFilteredPractice(statement,{sets:SETS,fetchPrintings:noScryfall,digests:async()=>({strength,catalog}),
   rescoreSet:async(query,snap,set)=>{
     rescored.push(set);
     await query('SELECT pack1_write_filtered_practice_facts($1,$2,$3,$4::jsonb)',[set,metadata,strength,JSON.stringify([gapPick])]);
     await query('SELECT pack1_refresh_filtered_practice_set($1::bigint,$2::bigint,$3,$4,$5,$6)',[snap.id,snap.revision,set,metadata,strength,catalog]);
     return {action:'rescored'};
   }});
 assert.deepEqual(rescored,[gapSet],'only the set whose stored facts fail readiness is rescored');
 assert.equal(healed.status,'ready');
 assert.deepEqual(healed.results.map(r=>[r.set,r.action]),[[gapSet,'rescored']]);
 // A forced run rescores named sets even when ready (after a fix that changes
 // their facts) and never touches the others.
 const forcedSets=[];
 const forced=await maintainFilteredPractice(statement,{sets:[SETS[1]],force:true,fetchPrintings:noScryfall,digests:async()=>({strength,catalog}),
   rescoreSet:async(query,snap,set)=>{forcedSets.push(set);return {action:'rescored'};}});
 assert.deepEqual([forced.status,forcedSets],['ready',[SETS[1]]]);
 await assert.rejects(maintainFilteredPractice(statement,{force:true}),/explicit sets/);
 console.log('PASS: '+checked+' exact filter counts on real PostgreSQL ('+positive+' with matches, '+negative+' with non-matches, '+unknownChecked+' with unknowns), '+draws+' draws identical to a full per-draft draw, today-only Daily protection, fail-closed readiness, and maintenance after a revision change and after stored facts fail readiness.');
}finally{await q('ROLLBACK').catch(()=>{});client.release();await pool.end();}
