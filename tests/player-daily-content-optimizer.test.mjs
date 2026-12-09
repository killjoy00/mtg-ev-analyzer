import assert from 'node:assert/strict';
import test from 'node:test';
import {CONTENT_DAILY_POLICY,CONTENT_D24_POLICY,classifyDailyContent,credibleDailyEasy,dailyContentWeight} from '../worker/player-daily-content.mjs';
import {dailyContentGroupKey,selectDailyContentSlate} from '../worker/player-daily-slate.mjs';
import {conditionalMissGrade,dailyBalanceTargets,dailyOptimizerReference,optimizeDailySlate,optimizeOriginalDailySlate,scoreDailySlate} from '../worker/player-daily-optimize.mjs';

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
