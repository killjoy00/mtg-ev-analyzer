import assert from 'node:assert/strict';
import test from 'node:test';
import {CONTENT_DAILY_POLICY,CONTENT_D24_POLICY,classifyDailyContent,credibleDailyEasy,dailyContentWeight} from '../worker/player-daily-content.mjs';
import {dailyContentGroupKey,selectDailyContentSlate,selectProgressiveContentSlate} from '../worker/player-daily-slate.mjs';
import {conditionalMissGrade,dailyBalanceTargets,dailyOptimizerReference,optimizeDailySlate,optimizeOriginalDailySlate,scoreDailySlate} from '../worker/player-daily-optimize.mjs';
import {selectDailyWithoutRepeats} from '../worker/draft-run-daily.mjs';

const candidate=(i,x={})=>({round:i,pick:i,set:'fra',src:'source-'+i,card:'card-'+i,
  t:.53,s:.79,raw:.52,margin:0,off:false,credible:2,clear:true,slot:'n',...x});
const asBand=(row,band)=>({...row,band,requested:band});
const easy=(i,x={})=>candidate(i,{t:.75,s:.85,raw:.74,slot:'e',...x});
const hard=(i,x={})=>candidate(i,{t:.35,s:.68,raw:.25,slot:'h',...x});
const split=(i,x={})=>candidate(i,{t:.42,s:.84,raw:.32,slot:'s',...x});
const history=()=>({sources:new Set(),decisions:new Set(),easyAnswers:new Set(),recentAnswers:new Set()});

test('content screening resolves slot overlap before scheduling',()=>{
  assert.equal(classifyDailyContent(easy(4,{raw:.975})),null);
  assert.equal(classifyDailyContent(candidate(6,{t:.75,s:.84})), 'easy');
  assert.equal(classifyDailyContent(candidate(4,{t:.69,s:.78})),null);
  assert.equal(classifyDailyContent(candidate(4,{t:.649,s:.78})),'medium-normal');
  assert.equal(classifyDailyContent(candidate(4,{t:.6499,s:.78})),'medium-normal');
  assert.equal(classifyDailyContent(candidate(4,{t:.65,s:.78})),null);
  assert.equal(classifyDailyContent(candidate(4,{t:.65,s:.80})),'easy');
  assert.equal(classifyDailyContent(split(4)), 'medium-split');
});

test('Easy weighting admits a plausible alternative and discounts dominance',()=>{
  assert.equal(credibleDailyEasy(easy(4,{margin:-.5})),true);
  assert.ok(dailyContentWeight(easy(4), 'easy')>
    dailyContentWeight(easy(4,{raw:.96,margin:3,credible:1}), 'easy'));
  assert.equal(credibleDailyEasy(easy(4,{margin:null})),false);
});

test('expected-grade and miss-grade challengers operate independently of trophy boundaries',()=>{
  const example={t:.55,s:.85};
  assert.equal(classifyDailyContent(candidate(4,example)),'medium-normal');
  for(const alternate of [{normalGradeMax:.84},{normalMissMax:.65}]){
    const policy={...CONTENT_DAILY_POLICY,bounds:{...CONTENT_DAILY_POLICY.bounds,...alternate}};
    assert.equal(classifyDailyContent(candidate(4,example),policy),null);
  }
  const highCeiling={...CONTENT_DAILY_POLICY,bounds:{...CONTENT_DAILY_POLICY.bounds,easyMax:.95}};
  assert.equal(classifyDailyContent(easy(2,{t:.93,s:.94}),highCeiling),'easy');
});

test('a certain trophy pick contributes zero expected misses',()=>{
  assert.equal(conditionalMissGrade(1,1),null);
  assert.equal(conditionalMissGrade(.75,.875),.5);
  const rows=[asBand(easy(1,{t:1,s:1}),'easy')];
  const reference=dailyOptimizerReference([{band:'easy',rows}]);
  const targets=dailyBalanceTargets(rows,reference);
  assert.equal(targets.expectedMiss,null);
  assert.deepEqual(scoreDailySlate(rows,targets),{balance:0,evidence:1});
});

test('a D24 swap preserves exact slots, eligible sources and known choice evidence',()=>{
  const original=asBand(candidate(3,{t:.42,tag:'power-versus-fit'}),'medium-normal');
  const easyPick=asBand(easy(1),'easy');
  const target={expectedTrophy:.65,expectedMiss:.6,mediumTrophy:[.55],mediumMiss:[.55]};
  const other={...original,src:'new',card:'new-card',t:.55,s:.7975};
  const result=optimizeDailySlate([original,easyPick],{
    poolFor:()=>[
      {...other,tag:null},
      {...other,src:easyPick.src},
      {...other,set:'other'},
      {...other,round:4},
      {...other,card:easyPick.card},
      other,
    ],
    targets:target,random:()=>0,policy:CONTENT_DAILY_POLICY,
  });
  assert.equal(result.rows[0].src,'new');
  assert.equal(result.rows[0].band,original.band);
  assert.equal(result.rows[0].requested,original.requested);
  assert.equal(result.rows[1],easyPick);
  assert.equal(result.receipt.accepted,1);
  assert.equal(result.receipt.evaluations,2);
  assert.equal(result.receipt.before.evidence,result.receipt.after.evidence);
  assert.ok(result.receipt.after.balance<result.receipt.before.balance);
});

test('optimizer preserves a fresh Easy answer and handles a thin pool',()=>{
  const original=asBand(easy(1,{t:.70}),'easy');
  const oldAnswer=easy(1,{src:'alternate',card:'old',t:.84});
  const noChange=optimizeDailySlate([original],{
    poolFor:()=>[oldAnswer],recentEasy:new Set(['fra:old']),
    targets:{expectedTrophy:.84,expectedMiss:.5,mediumTrophy:[],mediumMiss:[]},
    random:()=>0,policy:CONTENT_DAILY_POLICY,
  });
  assert.equal(noChange.rows[0],original);
  assert.equal(noChange.receipt.evaluations,1);
  assert.equal(noChange.receipt.accepted,0);
});

test('recent-answer safeguard rejects newly repeated contested answers',()=>{
  const original=asBand(candidate(4,{t:.42,s:.79}),'medium-normal');
  const alternate=candidate(4,{src:'alternate',card:'old',t:.55,s:.81});
  const inputs={poolFor:()=>[alternate],targets:{expectedTrophy:.55,expectedMiss:.58,
    mediumTrophy:[.55],mediumMiss:[.58]},random:()=>0,policy:CONTENT_DAILY_POLICY};
  assert.equal(optimizeDailySlate([original],inputs).rows[0].src,'alternate');
  assert.equal(optimizeDailySlate([original],{
    ...inputs,recentAnswers:new Set(['fra:old']),
  }).rows[0].src,original.src);
});

test('unknown drafting contexts can win a contested swap on balance',()=>{
  const known=asBand(candidate(4,{t:.41,s:.88,tag:'power-versus-fit'}),'medium-normal');
  const unknown=candidate(4,{src:'unknown',card:'different',t:.60,s:.82});
  const inputs={poolFor:()=>[unknown],targets:{expectedTrophy:.60,expectedMiss:.55,
    mediumTrophy:[.60],mediumMiss:[.55]},random:()=>0,evidenceWeight:.15};
  assert.equal(optimizeDailySlate([known],{...inputs,policy:CONTENT_DAILY_POLICY}).rows[0].src,known.src);
  const neutral={...CONTENT_DAILY_POLICY,neutralUnrecognized:true,contextPreferenceLimit:1};
  assert.equal(optimizeDailySlate([known],{...inputs,policy:neutral}).rows[0].src,'unknown');
});

test('original D24 keeps its slot-first objective without requiring a content tag',()=>{
  const original=asBand(split(4,{tag:'power-versus-fit'}),'medium-split');
  original.requested='medium-normal';
  const alternative=candidate(4,{src:'different',tag:null});
  const reference=dailyOptimizerReference([
    {band:'medium-split',rows:[original]}, {band:'medium-normal',rows:[alternative]},
  ]);
  const out=optimizeOriginalDailySlate([original],{
    poolFor:()=>({pool:[alternative],band:'medium-normal',size:1}),reference,random:()=>0,
  });
  assert.equal(out.rows[0].band,'medium-normal');
  assert.equal(out.rows[0].requested,'medium-normal');
  assert.ok(out.receipt.evaluations<=24);
});

test('content and D24 use the same allocation and reject repeats in fallback tiers',()=>{
  const groups=[['easy',easy(1)],['easy',easy(2)],['medium-normal',candidate(3)],
    ['medium-normal',candidate(4)],['medium-split',split(5)],['hard',hard(6)],
    ['medium-normal',candidate(7)],['medium-normal',candidate(8)]];
  const plan={seed:'content-fixture',environment:'latest',sets:Array(8).fill('fra'),bands:groups.map(([b])=>b)};
  const catalog=new Map(groups.map(([band,row])=>[dailyContentGroupKey(row.set,row.round,band),[row]]));
  const reference=dailyOptimizerReference(groups.map(([band,row])=>({band,rows:[row]})));
  const h=history();
  const base=selectDailyContentSlate(plan,catalog,h,CONTENT_DAILY_POLICY,0,{reference});
  const d24=selectDailyContentSlate(plan,catalog,h,CONTENT_D24_POLICY,0,{reference});
  assert.deepEqual(d24.rows,base.rows);
  assert.equal(d24.comparison.evaluations,1);
  assert.ok(d24.comparison.evaluations<=24);
  assert.equal(d24.comparison.recentAnswerGuard,true);
  assert.throws(()=>selectDailyContentSlate(plan,catalog,h,CONTENT_D24_POLICY,0),/Missing Daily optimizer reference/);
  h.decisions.add('source-3:3');
  assert.equal(selectDailyContentSlate(plan,catalog,h,CONTENT_DAILY_POLICY,0,{reference}),null);
  assert.ok(selectDailyContentSlate(plan,catalog,h,CONTENT_DAILY_POLICY,2,{reference}));
});

test('progressive cap relaxes only the affected pool and preserves strict repeat exclusions',()=>{
  const slots=[['easy',easy(1)],['easy',easy(2)],['medium-normal',candidate(3,{raw:.985})],
    ['medium-normal',candidate(4)],['medium-split',split(5)],['hard',hard(6)],
    ['medium-normal',candidate(7)],['medium-normal',candidate(8)]];
  const plan={seed:'scarcity-fixture',environment:'latest',sets:Array(8).fill('fra'),bands:slots.map(([band])=>band)};
  const catalog=new Map(slots.map(([band,row])=>[dailyContentGroupKey(row.set,row.round,band),[row]]));
  catalog.set(dailyContentGroupKey('fra',3,'medium-split'),[split(3,{src:'split-three'})]);
  catalog.get(dailyContentGroupKey('fra',4,'medium-normal')).push(candidate(4,{raw:.998,src:'not-needed'}));
  const policy={...CONTENT_DAILY_POLICY,rawCap:undefined,progressive:'slots-first'};
  const h=history();
  const strict=selectProgressiveContentSlate(plan,catalog,h,policy,0);
  assert.equal(strict.capRelaxed,1);
  assert.equal(strict.capEmergency,0);
  assert.equal(strict.capReason,'exact_slots');
  assert.equal(strict.rows[2].band,'medium-normal');
  assert.equal(strict.rows[3].src,'source-4');
  const capFirst=selectProgressiveContentSlate(plan,catalog,h,{...policy,progressive:'cap-first'},0);
  assert.equal(capFirst.capRelaxed,0);
  assert.equal(capFirst.rows[2].band,'medium-split');
  catalog.get(dailyContentGroupKey('fra',3,'medium-normal')).push(candidate(3,{src:'emergency',raw:.996}));
  h.sources.add('source-3');
  const emergency=selectProgressiveContentSlate(plan,catalog,h,policy,0);
  assert.equal(emergency.capEmergency,1);
  assert.equal(emergency.rows[2].src,'emergency');
  const emergencyLast={...policy,progressive:'emergency-last'};
  const slotFallback=selectProgressiveContentSlate(plan,catalog,h,emergencyLast,0);
  assert.equal(slotFallback.capEmergency,0);
  assert.equal(slotFallback.rows[2].src,'split-three');
  h.sources.add('split-three');
  const requiredEmergency=selectProgressiveContentSlate(plan,catalog,h,emergencyLast,0);
  assert.equal(requiredEmergency.capEmergency,1);
  assert.equal(requiredEmergency.capReason,'availability');
  h.sources.delete('split-three');
  h.decisions.add('emergency:3');
  const noRepeat=selectProgressiveContentSlate(plan,catalog,h,policy,0);
  assert.equal(noRepeat.capEmergency,0);
  assert.equal(noRepeat.rows[2].src,'split-three');
});

test('floating the Hard slot can preserve the Daily mix without relaxing the cap',()=>{
  const targets=['easy','easy','medium-normal','medium-normal','medium-split','hard','medium-normal','medium-normal'];
  const rows=[easy(1),easy(2),candidate(3),candidate(4),split(5),candidate(6),hard(7),candidate(8)];
  const served=targets.with(5,'medium-normal').with(6,'hard');
  const plan={seed:'floating-fixture',environment:'latest',sets:Array(8).fill('fra'),bands:targets};
  const catalog=new Map(rows.map((row,i)=>[dailyContentGroupKey(row.set,row.round,served[i]),[row]]));
  const policy={...CONTENT_DAILY_POLICY,rawCap:undefined,progressive:'cap-first'};
  assert.equal(selectProgressiveContentSlate(plan,catalog,history(),policy,0),null);
  const floated=selectProgressiveContentSlate(plan,catalog,history(),{...policy,progressive:'float-first'},0);
  assert.equal(floated.floated,true);
  assert.equal(floated.capStage,0);
  assert.deepEqual(floated.rows.map(row=>row.band),served);
});

test('the reviewed scarcity sequence exhausts each cap before relaxing existing repeat protections',async()=>{
  const targets=['easy','easy','medium-normal','medium-normal','medium-split','hard','medium-normal','medium-normal'];
  const recentSource=hard(6,{src:'recent-source'});
  const eligibleAt99=hard(6,{src:'eligible-at-99',raw:.985});
  const rows=[easy(1),easy(2),candidate(3),candidate(4),split(5),recentSource,candidate(7),candidate(8)];
  const plan={seed:'scarcity-repeat-order',environment:'latest',sets:Array(8).fill('fra'),bands:targets};
  const catalog=new Map(rows.map((row,i)=>[dailyContentGroupKey(row.set,row.round,targets[i]),[row]]));
  const hardPool=catalog.get(dailyContentGroupKey('fra',6,'hard'));
  const policy={...CONTENT_DAILY_POLICY,rawCap:undefined,progressive:'float-first'};
  const choose=async(exclude,tier)=>{
    const h={...history(),sources:new Set(exclude?.sources),decisions:new Set(exclude?.decisions)};
    const slate=selectProgressiveContentSlate(plan,catalog,h,policy,0);
    if(!slate)throw Object.assign(Error('No Daily'),{status:503});
    return {slate,tier};
  };
  const exclusions={sources:[recentSource.src],decisions:[]};
  hardPool.push(eligibleAt99);
  const at99=await selectDailyWithoutRepeats(choose,exclusions);
  assert.equal(at99.tier,'decision_and_source');
  assert.equal(at99.slate.capStage,1);
  hardPool.pop();
  const repeatFallback=await selectDailyWithoutRepeats(choose,exclusions,{warn:()=>{}});
  assert.equal(repeatFallback.tier,'decision_only');
  assert.equal(repeatFallback.slate.capStage,0);
  assert.equal(repeatFallback.slate.rows[5].src,recentSource.src);
});
