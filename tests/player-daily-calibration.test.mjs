import {environmentCalibration} from '../scripts/packone-player-difficulty-environment-study.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mapBAward} from '../map-b.mjs';
import {FEATURE_NAMES,legacyManaColors,legacyManaValue,conservativePrintedCost,validateFit,playerFeatures,predictPlayerDaily,classifyPlayerDaily,FEATURE_NAMES_43,RECENCY_CALIBRATION_VERSION,validateRecencyFit,predictPlayerDailyRecency,playerFeatures43} from '../worker/player-daily-calibration.mjs';

import {releaseCalendar,rawRecency,boundedRecency,recencyTerms} from '../worker/player-daily-recency.mjs';
import {inventoryChoiceSQL,shadowCandidateSQL} from '../scripts/packone-player-difficulty-env-inventory.mjs';

const fit=JSON.parse(readFileSync(new URL('../research/player-calibration-env-color-replay-fit.json',import.meta.url))).fit;
const payload={historical_pick_id:'t',prior_picks:[{mana_cost:'{2}{U}'},{mana_cost:'{U}{R}'}],candidates:[
 {id:'t',model_probability:.45,mana_cost:'{2}{U}',rarity:'uncommon',type_line:'Creature'},
 {id:'a',model_probability:.30,mana_cost:'{W/U}',rarity:'rare',type_line:'Instant'},
 {id:'b',model_probability:.15,mana_cost:'{3}',rarity:'common',type_line:'Artifact'},
 {id:'c',model_probability:.10,mana_cost:'',rarity:'common',type_line:'Land'},
]};
const arg={setId:'fra',pickNumber:4,environment:'mixed',payload};
const pred=(extra={})=>predictPlayerDaily({...arg,...extra},fit);

test('frozen fit has exactly 33 named finite features; invalid fits fail closed',()=>{
 assert.equal(FEATURE_NAMES.length,33);assert.equal(new Set(FEATURE_NAMES).size,33);
 assert.equal(validateFit(fit),fit);
 assert.throws(()=>validateFit({...fit,sd:[0,...fit.sd.slice(1)]}),/Invalid frozen/);
 assert.throws(()=>validateFit({...fit,weights:fit.weights.slice(1)}),/Invalid frozen/);
});

test('experimental mana parser recognizes ordinary, hybrid, alternative and missing costs',()=>{
 const fixtures=[
 ['{2}{U}{U}','Creature',['U'],['U'],4,false],
 ['{2/W}{B/P}','Instant',['W','B'],[],3,false],
 ['','Land — Island',[],[],0,false],
 ['{U} // {R}','Creature // Instant',[],[],0,true],
 ['','Creature',[],[],0,true],
 ['{X}{G}','Sorcery',['G'],['G'],1,false],
 ];
 for(const [cost,type,colors,required,mv,unknown] of fixtures){
  const p=conservativePrintedCost(cost,type);
  assert.deepEqual([p.colors,p.required,p.mv,p.unknown],[colors,required,mv,unknown]);
 }
 // The frozen model intentionally retains its training-time mana interpretation.
 assert.deepEqual(legacyManaColors('{2/W}{B/P}'),['W','B']);
 assert.equal(legacyManaValue('{2/W}{B/P}'),3);
});

test('frozen player predictor preserves Map B awards and normalizes probabilities',()=>{
 const before=JSON.stringify(payload),p=pred(),cube=pred({setId:'powered-cube',environment:'powered-cube',pickNumber:5});
 assert.equal(JSON.stringify(payload),before);
 for(const [q,set] of [[p,'fra'],[cube,'powered-cube']]){
  assert.ok(Math.abs(q.cards.reduce((n,c)=>n+c.probability,0)-1)<1e-14);
  assert.equal(q.t,q.cards[0].probability);
  assert.ok(Math.abs(q.s-q.cards.reduce((n,c)=>n+c.probability*c.grade/100,0))<1e-14);
  assert.deepEqual(q.cards.map(c=>c.grade),payload.candidates.map(c=>c.id==='t'?100:mapBAward(c.model_probability,.45,set)));
  assert.equal(q.round,4);
 }
 const latest=pred({environment:'latest'});
 assert.notEqual(latest.t,p.t);
 assert.notEqual(cube.t,p.t);
 const reverse=pred({payload:{...payload,candidates:[...payload.candidates].reverse()}});
 for(const c of p.cards)assert.ok(Math.abs(reverse.cards.find(x=>x.id===c.id).probability-c.probability)<1e-14);
});

test('feature order and empty pool, hybrid, colorless and environment behavior are explicit',()=>{
 const x=playerFeatures({setId:'fra',pickNumber:4,environment:'latest',findability:.45,expected:.8,pool:['{U}','{U}{R}'],cards:[
  {p:.30,grade:80,trophy:false,rarity:'rare',manaCost:'{W/U}',type:'Instant'},
  {p:.15,grade:50,trophy:false,rarity:'common',manaCost:'{3}',type:'Artifact'},
 ]});
 const a=Object.fromEntries(FEATURE_NAMES.map((k,i)=>[k,x[0][i]])),b=Object.fromEntries(FEATURE_NAMES.map((k,i)=>[k,x[1][i]]));
 assert.equal(a.fit,.5);assert.equal(a.fit_stage,.25);assert.equal(a.off,0);assert.equal(a.multi,1);assert.equal(a.cmc,.2);
 assert.equal(a.latest_logp,Math.log(.30));assert.ok(a.cube_logp===0);
 assert.equal(b.colorless,1);assert.equal(b.latest_colorless,1);assert.equal(b.fit,.5);
 const empty=playerFeatures({setId:'fra',pickNumber:1,environment:'mixed',findability:.45,expected:.8,pool:[],cards:[{p:.3,grade:80,trophy:false,manaCost:'{U}'}]})[0];
 assert.equal(empty[11],0);assert.equal(empty[13],0);
});

test('fixed research policy boundaries and Split priority; no old alternate-grade-count gate',()=>{
 const base={round:4,findability:.2,candidateCount:4,t:.5,s:.80,altGood:.1,good:1,top:.5,goodMass:.8};
 const label=extra=>classifyPlayerDaily({...base,...extra});
 assert.equal(label({t:.65,s:.80}),'easy');
 assert.equal(label({t:.65,s:.80,round:6}),'normal');
 assert.equal(label({t:.20,s:.74,round:2}),'hard');
 assert.equal(label({t:.20,s:.74,round:1}),'out');
 assert.equal(label({t:.199999,s:.70}),'out');
 assert.equal(label({t:.55,s:.74}),'hard');
 assert.equal(label({t:.55,s:.78,altGood:.20,good:2,goodMass:.75}),'split');
 assert.equal(label({t:.55,s:.78,altGood:.199999,good:2,goodMass:.75}),'normal');
 assert.equal(label({t:.4,s:.75}),'normal');
 assert.equal(label({t:.76,s:.89,round:6}),'normal');
 assert.equal(label({findability:.119999}),'ineligible');
 assert.equal(label({candidateCount:3}),'ineligible');
});

test('malformed payloads or context do not quietly invent predictions',()=>{
 assert.throws(()=>pred({payload:{...payload,historical_pick_id:'absent'}}),/trophy identity/);
 assert.throws(()=>pred({payload:{...payload,candidates:[...payload.candidates,payload.candidates[0]]}}),/trophy identity/);
 assert.throws(()=>pred({payload:{...payload,candidates:payload.candidates.map(c=>({...c,model_probability:0}))}}),/Empty probability/);
 assert.throws(()=>pred({environment:'powered-cube'}),/context/);
 assert.throws(()=>pred({pickNumber:9}),/context/);
});

const recencyArtifact=JSON.parse(readFileSync(new URL('../research/player-calibration-rank-age-env-43-fit.json',import.meta.url)));
const recencyFit=recencyArtifact.fit,calendar=recencyArtifact.trainingReleaseDates;
const releaseContext={...arg,day:'2026-12-06',releaseDate:'2026-10-02',releaseDates:calendar};
test('43-feature artifact is exact, versioned and validated',()=>{
 assert.equal(recencyArtifact.modelVersion,RECENCY_CALIBRATION_VERSION);
 assert.equal(recencyArtifact.policyVersion,'combined-2-8');
 assert.deepEqual(recencyArtifact.featureNames,FEATURE_NAMES_43);
 assert.equal(new Set(FEATURE_NAMES_43).size,43);
 assert.deepEqual(recencyFit.bounds,{maxAgeDays:1474,maxRank:22});
 assert.equal(validateRecencyFit(recencyFit),recencyFit);
 assert.throws(()=>validateRecencyFit({...recencyFit,bounds:{maxAgeDays:0,maxRank:1}}),/bounds/);
});
test('serving-day recency excludes future releases and transitions only on release day',()=>{
 const dates=releaseCalendar([...calendar,'2026-12-07','2026-12-07']);
 const before=rawRecency({...releaseContext,releaseDates:dates,day:'2026-12-06'});
 const after=rawRecency({...releaseContext,releaseDates:dates,day:'2026-12-07'});
 assert.deepEqual(before,{ageDays:65,rank:0});
 assert.deepEqual(after,{ageDays:66,rank:1});
 assert.equal(boundedRecency(before,recencyFit.bounds).current,1);
 assert.equal(boundedRecency(after,recencyFit.bounds).previous,1);
 assert.throws(()=>rawRecency({...releaseContext,releaseDate:null}),/ISO calendar date/);
 assert.throws(()=>rawRecency({...releaseContext,releaseDate:'2026-12-07',releaseDates:dates}),/after scheduled day/);
 assert.throws(()=>rawRecency({...releaseContext,releaseDate:'2026-10-01'}),/Missing regular set release/);
 assert.throws(()=>releaseCalendar(['2026-02-30']),/Invalid calendar date/);
});
test('recency clamps cap independent covariates and never make an old set current',()=>{
 const old=rawRecency({...releaseContext,setId:'ktk',releaseDate:'2014-09-26'});
 assert.ok(old.ageDays>1474);assert.ok(old.rank>22);
 const capped=boundedRecency(old,recencyFit.bounds);
 assert.equal(capped.ageDays,1474);assert.equal(capped.boundedRank,22);
 assert.equal(capped.current,0);assert.equal(capped.previous,0);
 assert.deepEqual(recencyTerms(old,-1,1,.5,recencyFit.bounds),recencyTerms({ageDays:1474,rank:22},-1,1,.5));
 const p=predictPlayerDailyRecency(releaseContext,recencyFit);
 const u=predictPlayerDailyRecency(releaseContext,{...recencyFit,bounds:{maxAgeDays:99999,maxRank:999}});
 assert.deepEqual(p,u);
 const oldContext={...releaseContext,setId:'ktk',releaseDate:'2014-09-26'};
 const k=predictPlayerDailyRecency(oldContext,recencyFit),ku=predictPlayerDailyRecency(oldContext,{...recencyFit,bounds:{maxAgeDays:99999,maxRank:999}});
 assert.notEqual(k.t,ku.t);
 assert.deepEqual(k.cards.map(c=>c.grade),ku.cards.map(c=>c.grade));
});
test('Cube has zero recency features and is independent of regular release dates',()=>{
 const cube={...releaseContext,setId:'powered-cube',environment:'powered-cube',pickNumber:5,releaseDate:undefined,releaseDates:undefined};
 assert.deepEqual(recencyTerms(rawRecency(cube),-1,1,.5,recencyFit.bounds).map(v=>v||0),Array(10).fill(0));
 assert.deepEqual(predictPlayerDailyRecency(cube,recencyFit),predictPlayerDailyRecency({...cube,day:'2027-12-06',releaseDates:['2027-01-01']},recencyFit));
});
test('SQL recency context fails closed on missing, invalid and wrong-day metadata',()=>{
 const recency={day:releaseContext.day,releaseDates:calendar,setReleaseDates:{fra:'2026-10-02'}};
 const sql=inventoryChoiceSQL(recencyFit,['fra'],144,10,{recency,parityOnly:true});
 assert.ok(sql.includes('least(1474'));assert.ok(sql.includes('least(22'));assert.ok(sql.includes('l.combined slot'));
 assert.throws(()=>inventoryChoiceSQL(recencyFit,['fra'],144,10,{recency:{...recency,setReleaseDates:{}}}),/Missing or invalid release date/);
 assert.throws(()=>inventoryChoiceSQL(recencyFit,['fra'],144,10,{recency:{...recency,day:'2026-10-01'}}),/Missing or invalid release date/);
 assert.throws(()=>shadowCandidateSQL(recencyFit,['fra'],144,{environment:'mixed',day:'2026-12-07',recency}),/scheduled day/);
});

test('training and serving builders agree on all 43 features across release ranks and Cube',()=>{
 const day='2026-12-06',dates=calendar;
 for(const [setId,releaseDate,environment,pickNumber] of [['fra','2026-10-02','mixed',4],['fra','2026-10-02','latest',1],['hob','2026-08-14','mixed',2],['msh','2026-06-26','mixed',6],['bro','2022-11-18','mixed',8],['powered-cube',null,'powered-cube',5]]){
  const q=payload.candidates.map(c=>+c.model_probability),total=q.reduce((a,b)=>a+b,0),leader=Math.max(...q);
  const cards=payload.candidates.map((c,i)=>({p:q[i]/total,grade:c.id===payload.historical_pick_id?100:mapBAward(q[i],leader,setId),trophy:c.id===payload.historical_pick_id,rarity:c.rarity,manaCost:c.mana_cost,type:c.type_line}));
  const findability=q[0],expected=cards.reduce((s,c)=>s+c.p*c.grade/100,0),pool=payload.prior_picks.map(p=>p.mana_cost);
  const actual=playerFeatures43({setId,pickNumber,environment,findability,expected,pool,cards},rawRecency({setId,day,releaseDate,releaseDates:dates}),null);
  const row={set_id:setId,pick_number:pickNumber,source_group:1,source_period:0,eligible:true,findability,expected,rating:70,release_date:releaseDate,pool,cells:[[environment,0,4,1,cards.reduce((s,c)=>s+c.grade,0),0,0,day,4,1,cards.reduce((s,c)=>s+c.grade,0)]],cards:cards.map(c=>[c.p,c.grade,c.trophy,c.rarity,c.manaCost,c.type,[[environment,0,1,day]]])};
  const [training]=environmentCalibration([row],'rank-age-env',{auditSpec:{rank:true,age:true,env:true,color:true},releaseDates:dates,featuresOnly:true});
  assert.equal(training.features.length,actual.length);
  for(let i=0;i<actual.length;i++)for(let j=0;j<43;j++)assert.ok(Math.abs(training.features[i][j]-actual[i][j])<1e-12,setId+' '+FEATURE_NAMES_43[j]);
 }
});
