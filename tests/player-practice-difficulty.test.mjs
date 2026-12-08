import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {predictPlayerDailyRecency,predictPlayerPracticeRecency} from '../worker/player-daily-calibration.mjs';
import {rawRecency,monthRecency,monthAgeDays} from '../worker/player-daily-recency.mjs';
import {practiceFeatureHash} from '../worker/player-practice-cache.mjs';
import {mapBAward} from '../map-b.mjs';
import {classifyPlayerPractice,ratePlayerPractice,playerPracticeBand,PLAYER_PRACTICE_DIFFICULTY_VERSION,comparablePlayerPracticeReroll,playerPracticeRerollDistance} from '../worker/player-practice-difficulty.mjs';
const artifact=JSON.parse(readFileSync(new URL('../research/player-calibration-rank-age-env-43-fit.json',import.meta.url)));
const payload={historical_pick_id:'t',prior_picks:[{mana_cost:'{2}{U}'},{mana_cost:'{U}{R}'}],candidates:[
 {id:'t',model_probability:.45,mana_cost:'{2}{U}',rarity:'uncommon',type_line:'Creature'},
 {id:'a',model_probability:.30,mana_cost:'{W/U}',rarity:'rare',type_line:'Instant'},
 {id:'b',model_probability:.15,mana_cost:'{3}',rarity:'common',type_line:'Artifact'},
 {id:'c',model_probability:.10,mana_cost:'',rarity:'common',type_line:'Land'},
]};
const context=(environment,round)=>({setId:environment==='powered-cube'?'powered-cube':'fra',environment,pickNumber:round+Number(environment==='powered-cube'),payload,day:'2026-12-06',releaseDate:'2026-10-02',releaseDates:artifact.trainingReleaseDates});
const choice={t:.5,s:.76,altGood:.25,good:2,top:.5,goodMass:.8};

test('exact frozen Daily prediction and award parity for all shared positions at whole-month age',()=>{
 // Daily and Practice evaluate set age in whole calendar months. Fixture FRA
 // (released 2026-10-02) counts as exactly two months old all December.
 const at=day=>rawRecency({setId:'fra',day,releaseDate:'2026-10-02',releaseDates:artifact.trainingReleaseDates});
 assert.deepEqual(at('2026-12-01'),{ageDays:60,rank:at('2026-12-06').rank});
 for(const environment of ['mixed','latest','powered-cube'])for(let round=1;round<=8;round++){
  const c=context(environment,round),{slot,...daily}=predictPlayerDailyRecency(c,artifact.fit);
  assert.deepEqual(predictPlayerPracticeRecency(c,artifact.fit),daily);
  assert.deepEqual(predictPlayerDailyRecency({...c,day:'2026-12-31'},artifact.fit),predictPlayerDailyRecency({...c,day:'2026-12-01'},artifact.fit));
  assert.deepEqual(predictPlayerPracticeRecency({...c,day:'2026-12-31'},artifact.fit),daily);
  assert.deepEqual(daily.cards.map(x=>x.grade),payload.candidates.map(x=>x.id==='t'?100:mapBAward(x.model_probability,.45,c.setId)));
 }
});
test('actual later positions supported only by Practice, including Cube P1P11',()=>{
 for(const environment of ['mixed','latest','powered-cube']){
  let prior=predictPlayerPracticeRecency(context(environment,8),artifact.fit);
  for(const round of [9,10]){
   const c=context(environment,round),p=predictPlayerPracticeRecency(c,artifact.fit);
   assert.equal(p.round,round);assert.notDeepEqual(p.cards,prior.cards);
   assert.ok(p.t>=0&&p.t<=1&&p.s>=p.t&&p.s<=1);
   assert.ok(Math.abs(p.cards.reduce((n,x)=>n+x.probability,0)-1)<1e-12);
   assert.throws(()=>predictPlayerDailyRecency(c,artifact.fit),/context/);
   assert.equal(ratePlayerPractice(c,artifact.fit).version,PLAYER_PRACTICE_DIFFICULTY_VERSION);
   prior=p;
  }
  for(const round of [0,11])assert.throws(()=>predictPlayerPracticeRecency(context(environment,round),artifact.fit),/context/);
 }
});
test('exhaustive Practice labels omit Daily selection gates and preserve split shape',()=>{
 assert.equal(classifyPlayerPractice({...choice,t:.65,s:.8,round:10,findability:.05,candidateCount:3}),'easy');
 assert.equal(classifyPlayerPractice({...choice,t:.05,s:.6,round:1}),'hard');
 assert.equal(classifyPlayerPractice({...choice,t:.1,s:.8}),'medium-split');
 assert.equal(classifyPlayerPractice({...choice,t:.1,s:.8,altGood:.19}),'medium-normal');
 assert.equal(classifyPlayerPractice({...choice,t:.62,s:.75}),'medium-normal');
 assert.equal(classifyPlayerPractice({...choice,t:.8,s:.85}),'easy');
 assert.equal(classifyPlayerPractice({...choice,t:.55,s:.74}),'hard');
 assert.equal(playerPracticeBand('medium-split'),'medium');
 assert.equal(playerPracticeBand('medium-normal'),'medium');
 for(let ti=0;ti<=100;ti++)for(let si=ti;si<=100;si++){
  const p={...choice,t:ti/100,s:si/100};
  assert.ok(['easy','medium-normal','medium-split','hard'].includes(classifyPlayerPractice(p)));
 }
 for(const p of [{...choice,t:NaN},{...choice,s:.2},{...choice,good:1.5}])assert.throws(()=>classifyPlayerPractice(p),/Invalid/);
});
test('rerolls use both axes and current plus immutable original anchor',()=>{
 const r=(t,s,slot='easy')=>({t,s,slot,band:playerPracticeBand(slot),version:PLAYER_PRACTICE_DIFFICULTY_VERSION});
 const anchor=r(.75,.85),current=r(.83,.91);
 assert.equal(comparablePlayerPracticeReroll(r(.80,.9),current,anchor),true);
 assert.equal(comparablePlayerPracticeReroll(r(.92,.97),current,anchor),false);
 assert.equal(comparablePlayerPracticeReroll(r(.78,.95),current,anchor),false);
 assert.equal(comparablePlayerPracticeReroll(r(.73,.84,'medium-normal'),current,anchor),false);
 assert.equal(playerPracticeRerollDistance(anchor,anchor,anchor),0);
 assert.throws(()=>comparablePlayerPracticeReroll({...anchor,version:'gameplay-risk-v1'},current,anchor),/identity/);
});

test('combined Practice context accepts real numeric snapshot IDs and raw JSON HTTP rows',async()=>{
 const {loadPracticeContext}=await import('../worker/player-practice-cache.mjs');
 const {validateServingCalendar}=await import('../worker/player-daily-model.mjs');
 const calendar=artifact.trainingReleaseDates.map((date,i)=>({set_id:'fixture-'+i,status:'Live',release_date:date}));
 const day='2026-12-07',metadata=[...calendar.map(c=>({...c,regular_run:true})),{set_id:'powered-cube',status:'Live',regular_run:false}];
 const snapshot={snapshot_id:'123',serving_revision:'456'};
 const row={calendar,snapshot,metadata};
 for(const raw of [false,true]){
  let queries=0;
  const ctx=await loadPracticeContext(async()=>{queries++;return {rows:[raw?Object.fromEntries(Object.entries(row).map(([k,v])=>[k,JSON.stringify(v)])):row]};},{day,corpusVersion:'test-corpus'});
  assert.equal(queries,1);
  assert.equal(ctx.snapshotId,'123');assert.equal(ctx.servingRevision,'456');
  assert.equal(ctx.modelHash,validateServingCalendar(calendar,day).modelHash);
  assert.deepEqual(ctx.sets.latest,[calendar.at(-1).set_id]);
  assert.deepEqual(ctx.sets['powered-cube'],['powered-cube']);
 }
 for(const snapshot of [null,{snapshot_id:'abc',serving_revision:'456'},{snapshot_id:'123',serving_revision:'abc'}]){
  await assert.rejects(loadPracticeContext(async()=>({rows:[{...row,snapshot}]}),{day,corpusVersion:'test-corpus'}),e=>e.status===503&&e.playerDailyReason==='serving_snapshot_unavailable');
 }
});

test('optional ratings preserve unrestricted set choices on any rating failure, but retry revision changes',async()=>{
 const {loadOptionalPracticeRatings,loadPracticeContext,practiceBatchKeys}=await import('../worker/player-practice-cache.mjs');
 const calendar=artifact.trainingReleaseDates.map((date,i)=>({set_id:'fixture-'+i,status:'Live',release_date:date}));
 const setId=calendar.at(-1).set_id,day='2026-12-07',metadata=calendar.map(c=>({...c,regular_run:true}));
 const row={calendar,snapshot:{snapshot_id:'123',serving_revision:'456'},metadata};
 const args={day,corpusVersion:'fixture',environment:'mixed',choices:[{set_id:setId}],ids:['fixture-puzzle'],servingRevision:'456'};
 const ctx=await loadPracticeContext(async()=>({rows:[row]}),args);
 const [key]=practiceBatchKeys(ctx,'mixed',[setId]);
 const batch={batch_id:'99',set_id:setId,feature_hash:key.feature_hash,row_count:1};
 const prediction={batch_id:'99',puzzle_id:args.ids[0],set_id:setId,slot:'easy',trophy:.8,score:.9};
 const cases=[
  {name:'calendar metadata absent',rows:[{...row,calendar:[...calendar,{set_id:'candidate-undated',status:'Candidate',release_date:null}]}]},
  {name:'historical calendar changed',rows:[{...row,calendar:[...calendar,{set_id:'candidate-older',status:'Candidate',release_date:'1990-01-01'}]}]},
  {name:'unexpected selector set',rows:[row],args:{...args,choices:[{set_id:'missing-set'}]}},
  {name:'context transport',failAt:0,rows:[]},
  {name:'batch transport',failAt:1,rows:[row]},
  {name:'missing batch',rows:[row,null]},
  {name:'invalid batch',rows:[row,{...batch,batch_id:'invalid'}]},
  {name:'prediction transport',failAt:2,rows:[row,batch]},
  {name:'missing receipt',rows:[row,batch,null]},
  {name:'corrupt receipt',rows:[row,batch,{...prediction,trophy:2}]},
 ];
 for(const c of cases){
  let i=0;
  const result=await loadOptionalPracticeRatings(async()=>{
   const n=i++;if(n===c.failAt)throw Error('fixture transport failure');
   if(n>=c.rows.length)throw Error('unexpected extra query');
   return {rows:c.rows[n]?[c.rows[n]]:[]};
  },c.args||args);
  assert.deepEqual(result,{retry:false,ratings:null,deferred:true},c.name);
 }
 let calls=0;
 assert.deepEqual(await loadOptionalPracticeRatings(async()=>{calls++;return {rows:[{...row,snapshot:{...row.snapshot,serving_revision:'457'}}]};},args),{retry:true,ratings:null,deferred:false});
 assert.equal(calls,1);
 const inputs=[row,batch,prediction];calls=0;
 const ready=await loadOptionalPracticeRatings(async()=>({rows:[inputs[calls++]]}),args);
 assert.equal(calls,3);assert.equal(ready.retry,false);assert.equal(ready.deferred,false);
 assert.equal(ready.ratings.length,1);assert.equal(ready.ratings[0].puzzleId,args.ids[0]);assert.equal(ready.ratings[0].version,PLAYER_PRACTICE_DIFFICULTY_VERSION);
});


test('active picker readiness requires both caches and a current revision, without affecting dormant catalog',async()=>{
 const {practiceFiltersReady}=await import('../worker/filtered-practice-service.mjs');
 const {loadPracticeContext,practiceBatchKeys}=await import('../worker/player-practice-cache.mjs');
 const {countFilteredPractice}=await import('../worker/filtered-practice-service.mjs');
 const calendar=artifact.trainingReleaseDates.map((date,i)=>({set_id:'fixture-'+i,status:'Live',release_date:date}));
 const metadata=calendar.map(c=>({...c,regular_run:true,set_name:c.set_id}));
 const day='2026-12-07',chosen=calendar.at(-1).set_id,other=calendar.at(-2).set_id;
 const contextRow={calendar,snapshot:{snapshot_id:'123',serving_revision:'456'},metadata};
 const ctx=await loadPracticeContext(async()=>({rows:[contextRow]}),{day,corpusVersion:'fixture'});
 const batches=practiceBatchKeys(ctx,'mixed').map((k,i)=>({...k,batch_id:String(i+1),row_count:100}));
 const snapshot={id:'123',revision:'456',metadata,groups:[chosen,other].flatMap(set_id=>Array.from({length:7},(_,i)=>i+2).flatMap(pick_number=>['medium','hard'].map(band=>({set_id,pick_number,band,sources:1000}))))};
 const query=(ready,revision='456',ratings=batches)=>async(sql)=>{
  if(sql.includes('jsonb_agg(to_jsonb(c)'))return {rows:[contextRow]};
  if(sql.includes('jsonb_to_recordset'))return {rows:ratings};
  if(sql.includes('pack1_serving_snapshot'))return {rows:[{snapshot}]};
  if(sql.includes('draft_run_filtered_practice_ready'))return {rows:ready.map(set_id=>({set_id}))};
  if(sql.includes('SELECT revision::text'))return {rows:[{revision}]};
  throw Error('Unexpected readiness query');
 };
 const old=process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY;
 try{
  process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='off';
  assert.equal(await practiceFiltersReady(async()=>assert.fail('Dormant readiness needs no rating queries'),'fixture',day),true);
  process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY='on';
  assert.equal(await practiceFiltersReady(query([chosen,other]),'fixture',day),true);
  assert.equal(await practiceFiltersReady(query([chosen]),'fixture',day),false);
  assert.equal(await practiceFiltersReady(query([chosen,other],'457'),'fixture',day),false);
  assert.equal(await practiceFiltersReady(query([chosen,other],'456',batches.slice(1)),'fixture',day),false);
  await assert.rejects(countFilteredPractice(query([chosen]),'fixture',{environment:'mixed',setIds:[chosen],day,filters:{difficulty:['hard']}}),{status:503});
 }finally{if(old===undefined)delete process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY;else process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY=old;}
});

test('Practice age changes only at calendar-month boundaries, so batches are reused within a month',()=>{
 assert.equal(monthAgeDays('2026-12-01','2026-12-01'),0);
 assert.equal(monthAgeDays('2026-12-31','2026-12-01'),0);
 assert.equal(monthAgeDays('2026-12-01','2026-11-30'),30);
 assert.equal(monthAgeDays('2027-01-01','2026-10-02'),90);
 assert.throws(()=>monthAgeDays('2026-12-01','2027-01-01'),/after scheduled day/);
 const releaseDates=artifact.trainingReleaseDates;
 assert.deepEqual(monthRecency({setId:'powered-cube',day:'2026-12-06',releaseDate:null,releaseDates:[]}),rawRecency({setId:'powered-cube',day:'2026-12-06',releaseDate:null,releaseDates:[]}));
 const exact=rawRecency({setId:'fra',day:'2026-12-06',releaseDate:'2026-10-02',releaseDates});
 assert.deepEqual(monthRecency({setId:'fra',day:'2026-12-06',releaseDate:'2026-10-02',releaseDates}),{ageDays:60,rank:exact.rank});
 const ctx=day=>({day,releaseDates,setReleaseDates:{fra:'2026-10-02'},fit:artifact.fit});
 const december=practiceFeatureHash(ctx('2026-12-01'),'fra');
 for(const day of ['2026-12-02','2026-12-15','2026-12-31'])assert.equal(practiceFeatureHash(ctx(day),'fra'),december);
 assert.notEqual(practiceFeatureHash(ctx('2027-01-01'),'fra'),december);
});
