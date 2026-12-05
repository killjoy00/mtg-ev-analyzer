import test from 'node:test';
import assert from 'node:assert/strict';
import {rateDraftRunPuzzle,publicDifficulty,difficultyBand,SUPPORT_RATIO_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {selectDraftRun,selectDraftRunReroll} from '../draft-run.mjs';
import {dailySetWeight,practiceSetWeight,chooseRunSet,REGULAR_SET_ORDER,PRACTICE_RECENCY_HALF_LIFE} from '../draft-run-policy.mjs';
import {seededRandom} from '../gameplay.mjs';
import {servingMetadata} from './support/v7-rollout-fixture.mjs';

const meta=(id,rating,{set='a',pick=1,entropy=.8,gap=.1}={})=>servingMetadata({puzzle_id:id,source_draft_hash:id,set_id:set,pick_number:pick,candidate_count:15-pick,
  consensus_top_gap:gap,support_entropy:entropy,top_two_ratio:rating/100,target_support_ratio:1,difficulty_version:SUPPORT_RATIO_DIFFICULTY_VERSION});

test('difficulty boundaries are explicit; ratios are independent of support scale',()=>{
  assert.deepEqual([0,49,50,79,80,100].map(difficultyBand),['easy','easy','medium','medium','hard','hard']);
  const puzzle={historical_pick_id:'c',candidates:[{id:'a',model_probability:.5},{id:'b',model_probability:.4},{id:'c',model_probability:.05},{id:'d',model_probability:.05}]};
  const rating=rateDraftRunPuzzle(puzzle);
  assert.equal(rating.rating,80);assert.equal(rating.band,'hard');assert.equal(rating.modelTargetDisagreement,true);
  assert.equal(rateDraftRunPuzzle({...puzzle,candidates:puzzle.candidates.map(c=>({...c,model_probability:c.model_probability*3}))}).rating,80);
  assert.deepEqual(Object.keys(publicDifficulty(puzzle)).sort(),['band','rating','version']);
  assert.throws(()=>rateDraftRunPuzzle({candidate_count:4}),/Missing/);
});

test('balanced runs enforce the easy cap and maintain a medium majority across seeds',()=>{
  const pool=[];
  for(let pick=1;pick<=12;pick++)for(let set=0;set<12;set++)for(const rating of [30,65,90])pool.push(meta(`${pick}-${set}-${rating}`,rating,{set:`s${set}`,pick}));
  for(let i=0;i<100;i++) {
    const run=selectDraftRun(pool,`difficulty-${i}`),bands=run.map(p=>rateDraftRunPuzzle(p).band);
    assert.equal(bands.filter(b=>b==='easy').length,1);
    assert.equal(bands.filter(b=>b==='medium').length,5);
    assert.equal(bands.filter(b=>b==='hard').length,2);
    assert.ok(bands.slice(5).every(b=>b!=='easy'));
    assert.equal(bands.slice(5).filter(b=>b==='hard').length,1);
    assert.deepEqual(run.map(p=>p.pick_number),[1,2,3,4,5,6,7,8]);
    assert.ok(run.slice(7).every(p=>p.pick_number>=8));
    assert.equal(new Set(run.map(p=>p.source_draft_hash)).size,8);
  }
  const noEasy=pool.filter(p=>p.top_two_ratio>=.5);
  assert.equal(selectDraftRun(noEasy,'no-easy').filter(p=>rateDraftRunPuzzle(p).band==='medium').length,6);
  assert.throws(()=>selectDraftRun(pool.filter(p=>p.top_two_ratio>=.8),'only-hard'),/balanced/);
});

test('Powered Cube starts at the first fully observed decision P1P2 when P1P1 is absent',()=>{
  const pool=[];
  for(let pick=2;pick<=12;pick++)for(let source=0;source<16;source++)for(const rating of [30,65,90]) {
    pool.push(meta(`cube-${pick}-${source}-${rating}`,rating,{set:'powered-cube',pick}));
  }
  for(let i=0;i<50;i++) {
    const run=selectDraftRun(pool,`cube-p1p2-${i}`,'powered-cube');
    const bands=run.map(p=>rateDraftRunPuzzle(p).band);
    assert.equal(run.length,8);
    assert.equal(run[0].pick_number,2);
    assert.deepEqual(run.map(p=>p.pick_number),[2,3,4,5,6,7,8,9]);
    assert.ok(run.slice(7).every(p=>p.pick_number>=9));
    assert.equal(new Set(run.map(p=>p.source_draft_hash)).size,8);
    assert.equal(bands.filter(b=>b==='easy').length,1);
    assert.equal(bands.filter(b=>b==='medium').length,5);
    assert.equal(bands.filter(b=>b==='hard').length,2);
  }
});

test('historical v3 selection retains exclusions and its original Daily recency bias',()=>{
  const pool=[];
  for(let pick=1;pick<=12;pick++)for(const set of ['hbg','sir','pio',...REGULAR_SET_ORDER])for(const rating of [30,65,90])pool.push(meta(`${pick}-${set}-${rating}`,rating,{set,pick}));
  for(let i=0;i<30;i++)for(const daily of [false,true]) {
    const run=selectDraftRun(pool,`policy-${i}`,'mixed',{daily,selectionVersion:'eight-pick-v3'});
    assert.ok(run.every(p=>!['hbg','sir','pio'].includes(p.set_id)&&p.pick_number<=10));
  }
  assert.equal(selectDraftRunReroll([meta('excluded',65,{set:'hbg'})],meta('source',65),{type:'set',round:0,seed:'exclude'}),null);
  const weightDay='2026-10-02',ids=[REGULAR_SET_ORDER[0],REGULAR_SET_ORDER[6],REGULAR_SET_ORDER.at(-1)];
  assert.deepEqual(ids.map(id=>dailySetWeight(id,undefined,weightDay)),[6,2,1]);
  assert.equal(PRACTICE_RECENCY_HALF_LIFE,12);
  assert.equal(practiceSetWeight(REGULAR_SET_ORDER[0],undefined,weightDay),1);
  assert.ok(Math.abs(practiceSetWeight(REGULAR_SET_ORDER[12],undefined,weightDay)-.5)<1e-12);
  for(const daily of [false,true]){
    const counts=Object.fromEntries(ids.map(id=>[id,0])),random=seededRandom('weight-check');
    for(let n=0;n<30000;n++)counts[chooseRunSet(ids,random,daily,undefined,weightDay)]++;
    const weights=ids.map(id=>daily?dailySetWeight(id,undefined,weightDay):practiceSetWeight(id,undefined,weightDay)),total=weights.reduce((a,b)=>a+b,0);
    ids.forEach((id,i)=>assert.ok(Math.abs(counts[id]/30000-weights[i]/total)<.01));
  }
  const historical=Object.fromEntries(ids.map(id=>[id,0])),historicalRandom=seededRandom('historical-practice-weight-check');
  for(let n=0;n<30000;n++)historical[chooseRunSet(ids,historicalRandom,false,'eight-pick-v3',weightDay)]++;
  ids.forEach(id=>assert.ok(Math.abs(historical[id]/30000-1/ids.length)<.01));
});

test('rerolls cannot cross bands, jump ratings, drift after two uses, or consume an unavailable replacement',()=>{
  const source=meta('source',49),crossBand=meta('cross',50),tooFar=meta('far',30),near=meta('near',45);
  const options={type:'pack',round:0,seed:'test'};
  assert.equal(selectDraftRunReroll([crossBand,tooFar],source,options),null);
  assert.equal(selectDraftRunReroll([crossBand,tooFar,near],source,options).puzzle_id,'near');
  const original=meta('original',60),first=meta('first',70),drift=meta('drift',79),valid=meta('valid',67);
  assert.equal(selectDraftRunReroll([drift],first,{...options,anchor:publicDifficulty(original)}),null);
  assert.equal(selectDraftRunReroll([drift,valid],first,{...options,anchor:publicDifficulty(original)}).puzzle_id,'valid');
  assert.ok(selectDraftRunReroll([crossBand],source,{...options,difficultyVersion:'legacy'}));
});

test('equal difficulty does not override source, environment, depth, or decision-shape restrictions',()=>{
  const source=meta('source',65,{set:'powered-cube',pick:2});
  const options={type:'pack',round:0,seed:'test',environment:'powered-cube',excludedSources:['seen']};
  const candidates=[meta('seen',65,{set:'powered-cube',pick:2}),meta('expansion',65,{pick:2}),meta('late',65,{set:'powered-cube',pick:12}),meta('shape',65,{set:'powered-cube',pick:2,entropy:0,gap:1})];
  assert.equal(selectDraftRunReroll(candidates,source,options),null);
});

test('a pinned v7 rating uses its stored band, even when the v6 ratio disagrees',async()=>{
  const {publicDifficulty,V7_DIFFICULTY_VERSION,SUPPORT_RATIO_DIFFICULTY_VERSION,difficultyVersionForCorpus}=await import('../draft-run-difficulty.mjs');
  const {V7_PARENT_CORPUS_VERSION,V6_PARENT_CORPUS_VERSION,V7_COMPONENT_CARRY}=await import('../corpus-components.mjs');
  const row={difficulty_version:V7_DIFFICULTY_VERSION,rating:'35',band:'easy',top_two_ratio:'.92',target_support_ratio:'1'};
  assert.deepEqual(publicDifficulty(row),{version:V7_DIFFICULTY_VERSION,rating:35,band:'easy'});
  assert.equal(difficultyVersionForCorpus(V6_PARENT_CORPUS_VERSION),SUPPORT_RATIO_DIFFICULTY_VERSION);
  assert.equal(difficultyVersionForCorpus(V7_PARENT_CORPUS_VERSION),V7_DIFFICULTY_VERSION);
  for(const version of Object.values(V7_COMPONENT_CARRY))assert.equal(difficultyVersionForCorpus(version),V7_DIFFICULTY_VERSION);
  assert.throws(()=>publicDifficulty({...row,rating:null}),/Missing versioned difficulty/);
});
test('v7 shuffles its simulated mix while v6 keeps its original composition',async()=>{
  const {runDifficultyBands,DRAFT_RUN_SELECTION_VERSION}=await import('../draft-run-policy.mjs');
  const {V7_DIFFICULTY_VERSION,SUPPORT_RATIO_DIFFICULTY_VERSION}=await import('../draft-run-difficulty.mjs');
  const counts=version=>Object.groupBy(runDifficultyBands(()=>.7,DRAFT_RUN_SELECTION_VERSION,version),x=>x);
  const v7=Object.fromEntries(Object.entries(counts(V7_DIFFICULTY_VERSION)).map(([b,n])=>[b,n.length]));
  assert.equal(v7.easy,2);assert.equal(v7.hard,1);
  assert.ok([1,2].includes(v7['medium-split']));assert.equal(v7['medium-split']+v7['medium-normal'],5);
  assert.deepEqual(Object.fromEntries(Object.entries(counts(SUPPORT_RATIO_DIFFICULTY_VERSION)).map(([b,n])=>[b,n.length])),{easy:1,medium:5,hard:2});
});

test('v7 run mix: 2 Easy in rounds 1-5, 1 Hard in rounds 6-8, 1-2 Medium Split, Normal for the rest',async()=>{
  const {v7RunSlots}=await import('../draft-run-policy.mjs');
  const {seededRandom}=await import('../gameplay.mjs');
  const splits=new Set();
  for(let seed=1;seed<=400;seed++){
    const slots=v7RunSlots(seededRandom(seed));
    assert.equal(slots.length,8);
    assert.deepEqual(slots.map((s,i)=>s==='easy'?i:-1).filter(i=>i>=0).every(i=>i<5),true);
    assert.equal(slots.filter(s=>s==='easy').length,2);
    assert.deepEqual(slots.map((s,i)=>s==='hard'?i:-1).filter(i=>i>=0).map(i=>i>=5),[true]);
    const split=slots.filter(s=>s==='medium-split').length;
    assert.ok(split===1||split===2);splits.add(split);
    assert.equal(slots.filter(s=>s==='medium-normal').length,5-split);
  }
  assert.deepEqual([...splits].sort(),[1,2],'both Split counts occur');
});

test('gameplay-risk-v1 ratings encode four buckets; other versions keep three bands',async()=>{
  const {difficultySlot,slotBand,slotSql,SLOT_FALLBACKS,V7_DIFFICULTY_VERSION,SUPPORT_RATIO_DIFFICULTY_VERSION}=await import('../draft-run-difficulty.mjs');
  const v7=r=>difficultySlot(r,V7_DIFFICULTY_VERSION);
  assert.deepEqual([0,49,50,64,65,79,80,100].map(v7),['easy','easy','medium-split','medium-split','medium-normal','medium-normal','hard','hard']);
  assert.deepEqual([49,64,65,80].map(r=>difficultySlot(r,SUPPORT_RATIO_DIFFICULTY_VERSION)),['easy','medium','medium','hard']);
  assert.equal(slotBand('medium-split'),'medium');assert.equal(slotBand('hard'),'hard');
  assert.deepEqual(SLOT_FALLBACKS.easy.slice(0,2),['medium','medium-split']);
  assert.deepEqual(SLOT_FALLBACKS['medium-split'],['medium-normal']);assert.deepEqual(SLOT_FALLBACKS.hard,[]);
  assert.match(slotSql(V7_DIFFICULTY_VERSION),/r\.rating<=64 THEN 'medium-split'/);assert.equal(slotSql(SUPPORT_RATIO_DIFFICULTY_VERSION),'r.band');
});

test('the slot predicate selects exactly the rows whose slot SQL equals the slot',async()=>{
  const {slotPredicate,slotSql,DIFFICULTY_SLOTS,V7_DIFFICULTY_VERSION,SUPPORT_RATIO_DIFFICULTY_VERSION}=await import('../draft-run-difficulty.mjs');
  // The CASE in slotSql, as JavaScript: a NULL rating falls to Medium Normal,
  // a NULL band yields NULL (never equal). Pinned to the SQL text below.
  assert.equal(slotSql(V7_DIFFICULTY_VERSION),"CASE WHEN r.band='medium' THEN CASE WHEN r.rating<=64 THEN 'medium-split' ELSE 'medium-normal' END ELSE r.band END");
  const viaCase=(version,{band,rating})=>version!==V7_DIFFICULTY_VERSION||band!=='medium'?band:(rating!=null&&rating<=64?'medium-split':'medium-normal');
  // The predicate's SQL, evaluated with SQL NULL semantics (NULL is not selected).
  const cmp=(v,op,n)=>v==null?null:op==='<='?v<=n:op==='>'?v>n:v===n;
  const and=(a,b)=>a===false||b===false?false:a==null||b==null?null:true;
  const or=(a,b)=>a===true||b===true?true:a==null||b==null?null:false;
  const evalPredicate=(sql,{band,rating})=>{
    if(sql==='FALSE')return false;
    let m=sql.match(/^r\.band='([a-z-]+)'$/);if(m)return cmp(band,'=',m[1]);
    m=sql.match(/^\(r\.band='medium' AND r\.rating<=64\)$/);if(m)return and(cmp(band,'=','medium'),cmp(rating,'<=',64));
    m=sql.match(/^\(r\.band='medium' AND \(r\.rating>64 OR r\.rating IS NULL\)\)$/);if(m)return and(cmp(band,'=','medium'),or(cmp(rating,'>',64),rating==null));
    throw Error('Unexpected predicate: '+sql);
  };
  for(const version of [V7_DIFFICULTY_VERSION,SUPPORT_RATIO_DIFFICULTY_VERSION])
    for(const slot of [...DIFFICULTY_SLOTS,'medium'])
      for(const band of ['easy','medium','hard',null])
        for(const rating of [null,0,49,50,64,65,79,80,100]) {
          const row={band,rating};
          assert.equal(evalPredicate(slotPredicate(version,slot),row)===true,viaCase(version,row)===slot,`${version} ${slot} ${band} ${rating}`);
        }
  assert.throws(()=>slotPredicate(V7_DIFFICULTY_VERSION,"easy' OR 1=1 --"),/Invalid difficulty slot/);
});

test('v7 practice is a free-for-all: each round\'s band follows the eligible inventory',async()=>{
  const {practiceBands}=await import('../worker/draft-run-selection.mjs');
  const {seededRandom}=await import('../gameplay.mjs');
  const groups=[{set_id:'a',pick_number:2,band:'easy',n:10},{set_id:'a',pick_number:2,band:'medium',n:60},{set_id:'a',pick_number:2,band:'hard',n:30}];
  const random=seededRandom(7),tally={easy:0,medium:0,hard:0};
  for(let i=0;i<4000;i++)tally[practiceBands(groups,[[1,3]],random)[0]]++;
  assert.ok(Math.abs(tally.easy/4000-.1)<.02&&Math.abs(tally.medium/4000-.6)<.03&&Math.abs(tally.hard/4000-.3)<.03,JSON.stringify(tally));
  assert.deepEqual(practiceBands(groups,[[5,6]],random),['medium'],'an empty window keeps Medium');
});
