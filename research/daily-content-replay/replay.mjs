import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {planPlayerDaily} from '../../worker/player-daily-shadow.mjs';
import {playerDailySeed} from '../../worker/player-daily-model.mjs';

import {
  CONTENT_DAILY_POLICY,CONTENT_D24_POLICY,contentBands as bands,dominantDailyPick as dominantPick,
  classifyDailyContent as classifyContent,credibleDailyEasy as credibleEasy,
} from '../../worker/player-daily-content.mjs';
import {dailyContentGroupKey as groupKey,selectDailyContentSlate,selectProgressiveContentSlate} from '../../worker/player-daily-slate.mjs';
import {dailyOptimizerReference} from '../../worker/player-daily-optimize.mjs';
import {difficultyChallengers,moderateGradeChallengers,reviewedCandidate} from './difficulty-challengers.mjs';
export {dominantPick,classifyContent,credibleEasy};
const environments=['mixed','latest','powered-cube'];
const decisionKey=({src,pick})=>src+':'+pick;
const answerKey=({set,card})=>set+':'+card;
const dayNumber=day=>Date.parse(day+'T00:00:00Z')/86400000;
const fromDayNumber=n=>new Date(n*86400000).toISOString().slice(0,10);
const sum=a=>a.reduce((s,v)=>s+v,0);
const mean=a=>a.length?sum(a)/a.length:null;

const separation={easyMin:.67,easyMax:.90,normalMax:.64};
const narrowGap={...separation,easyMin:.65,normalMax:.649};
const bounded={bounds:narrowGap,rawCap:.975,easyVariety:true,preferAwayFromDominance:true};
const tighterEasy={...CONTENT_DAILY_POLICY.bounds,easyMax:.85};
const openContext={...CONTENT_D24_POLICY,contextPreferenceLimit:1,neutralUnrecognized:true};
const alternatives=[
  ...difficultyChallengers,
  ...moderateGradeChallengers,
  reviewedCandidate,
  {name:'current'},
  {name:'current-original-d24',optimizer:true,originalD24:true},
  {name:'raw-95',rawCap:.95},
  {name:'bands',bounds:separation},
  {name:'bands-raw-95',bounds:separation,rawCap:.95},
  {name:'bands-raw-97-5',bounds:separation,rawCap:.975},
  {name:'bands-targeted',bounds:separation,dominance:{}},
  {name:'bands-targeted-90',bounds:separation,dominance:{extreme:.95,consensus:.90,margin:2}},
  {name:'bands-targeted-narrower-gap',bounds:narrowGap,dominance:{}},
  {name:'bands-targeted-wider-gap',bounds:{...separation,easyMin:.70,normalMax:.62},dominance:{}},
  {name:'bands-targeted-varied-easy',bounds:separation,dominance:{},easyVariety:true},
  {name:'bands-targeted-context',bounds:separation,dominance:{},quality:true},
  {name:'bands-targeted-varied-easy-context',bounds:separation,dominance:{},easyVariety:true,quality:true},
  {name:'bounded-easy',...bounded},
  {name:'bounded-easy-context',...bounded,quality:true},
  {name:'bounded-easy-credible',...bounded,broaderEasy:true},
  {name:'bounded-easy-credible-context',...bounded,broaderEasy:true,quality:true},
  {name:'soft-clear',...bounded,softClear:true},
  CONTENT_DAILY_POLICY,
  {...CONTENT_DAILY_POLICY,name:'content-original-d24',optimizer:true,originalD24:true},
  {...CONTENT_DAILY_POLICY,name:'content-easy-85',bounds:tighterEasy},
  {...CONTENT_DAILY_POLICY,name:'content-easy-85-uncapped',bounds:tighterEasy,rawCap:undefined},
  {...CONTENT_DAILY_POLICY,name:'content-uncapped',rawCap:undefined},
  {...CONTENT_DAILY_POLICY,name:'content-cap-99',rawCap:.99},
  {...CONTENT_DAILY_POLICY,name:'progressive-slots-first',rawCap:undefined,progressive:'slots-first'},
  {...CONTENT_DAILY_POLICY,name:'progressive-cap-first',rawCap:undefined,progressive:'cap-first'},
  {...CONTENT_DAILY_POLICY,name:'progressive-float-first',rawCap:undefined,progressive:'float-first'},
  {...CONTENT_DAILY_POLICY,name:'progressive-emergency-last',rawCap:undefined,progressive:'emergency-last'},
  {...CONTENT_DAILY_POLICY,name:'content-d24-balance',optimizer:true},
  {...CONTENT_DAILY_POLICY,name:'content-d24',optimizer:true,evidenceWeight:.15},
  CONTENT_D24_POLICY,
  {...openContext,name:'content-d24-neutral-unknown'},
  {...openContext,name:'content-d24-cap-99-neutral-unknown',rawCap:.99},
  {...openContext,name:'content-d24-easy-85-neutral-unknown',bounds:tighterEasy},
  {name:'content-first-95',...bounded,rawCap:.95,softClear:true,quality:true},
];

const double=(line,at)=>Buffer.from(line.slice(at,at+16),'hex').readDoubleBE(0);
export function parseRecord(line,set,ordinal){
  if(!/^[0-9a-f]{12}(?:[0-9a-f]{8}|-{8})[1-8][ehnos][0-9a-f]{48}(?:[0-9a-f]{4}|----)[01u][0-3u][01]$/.test(line))
    throw Error('Invalid row in '+set+' at '+ordinal);
  const round=Number(line[20]);
  return {
    set,round,pick:round+Number(set==='powered-cube'),slot:line[21],ordinal,
    src:line.slice(0,12),card:line[12]==='-'?null:line.slice(12,20),
    t:double(line,22),s:double(line,38),raw:double(line,54),
    margin:line[70]==='-'?null:Buffer.from(line.slice(70,74),'hex').readInt16BE(0)/100,
    off:line[74]==='u'?null:line[74]==='1',
    credible:line[75]==='u'?null:Number(line[75]),clear:line[76]==='1',
  };
}

function loadInventory(directory,batches,sourceRetention){
  const inventories={};
  for(const batch of batches){
    const text=fs.readFileSync(path.join(directory,batch.id+'.txt'),'utf8').trimEnd();
    const rows=text?text.split('\n').map((line,i)=>parseRecord(line,batch.set_id,i)):[];
    if(!rows.length||rows.length>Number(batch.row_count))throw Error('Unexpected row count in batch '+batch.id);
    const tagPath=path.join(directory,batch.id+'-content.json');
    if(fs.existsSync(tagPath)){
      const tags=JSON.parse(fs.readFileSync(tagPath,'utf8'));
      for(const row of rows)row.tag=tags[decisionKey(row)]??null;
    }
    (inventories[batch.environment]??={})[batch.set_id]=sourceRetention===1?rows:
      rows.filter(row=>Number.parseInt(row.src.slice(0,8),16)/2**32<sourceRetention);
  }
  return inventories;
}

function indexInventory(inventory,policy){
  const grade={};
  for(const [environment,sets] of Object.entries(inventory)){
    const groups=new Map();
    const inventoryStats={rows:0,cells:0,bySlot:{},raw95ByCurrent:{},dominantByCurrent:{},
      tags:0,removedRaw95ByCurrent:{},removedDominantByCurrent:{},lateEasy:0,withinScope:0,normalAt65:0};
    for(const rows of Object.values(sets)){
      for(const row of rows){
        inventoryStats.rows++;
        const current=bands[row.slot];
        if(current){
          inventoryStats.withinScope++;
          if(current==='medium-normal'&&row.t>=.65)inventoryStats.normalAt65++;
          if(row.raw>=.95)inventoryStats.raw95ByCurrent[current]=(inventoryStats.raw95ByCurrent[current]??0)+1;
          if(dominantPick(row))inventoryStats.dominantByCurrent[current]=(inventoryStats.dominantByCurrent[current]??0)+1;
        }
        const band=classifyContent(row,policy);
        if(!band){
          if(current&&row.raw>=.95)inventoryStats.removedRaw95ByCurrent[current]=(inventoryStats.removedRaw95ByCurrent[current]??0)+1;
          if(current&&dominantPick(row))inventoryStats.removedDominantByCurrent[current]=(inventoryStats.removedDominantByCurrent[current]??0)+1;
          continue;
        }
        if(row.tag)inventoryStats.tags++;
        if(band==='easy'&&row.round>5)inventoryStats.lateEasy++;
        inventoryStats.bySlot[band]=(inventoryStats.bySlot[band]??0)+1;
        const key=groupKey(row.set,row.round,band);
        if(!groups.has(key))groups.set(key,[]);
        groups.get(key).push(row);
      }
    }
    inventoryStats.cells=groups.size;
    const reference=(policy===CONTENT_DAILY_POLICY||policy.optimizer)
      ?dailyOptimizerReference([...groups].map(([key,rows])=>({band:JSON.parse(key)[2],rows})))
      :undefined;
    grade[environment]={groups,reference,inventoryStats};
  }
  return grade;
}

export function loadReviewInventory(directory,policy,{sourceRetention=1,environment}={}){
  const batches=JSON.parse(fs.readFileSync(path.join(directory,'batches.json'),'utf8'))
    .filter(row=>!environment||row.environment===environment);
  const catalog=indexInventory(loadInventory(directory,batches,sourceRetention),policy);
  return {batches,catalog};
}

function historyFor(history,day){
  const decisions=new Set(),sources=new Set(),easyAnswers=new Set(),recentAnswers=new Set();
  for(const row of history){
    const age=day-row.day;
    if(age<0||age>=28)continue;
    decisions.add(decisionKey(row));
    if(age<7){
      sources.add(row.src);
      if(row.card)recentAnswers.add(answerKey(row));
    }
    if(row.slot==='easy'&&row.environment!=='powered-cube'&&row.card)easyAnswers.add(answerKey(row));
  }
  return {decisions,sources,easyAnswers,recentAnswers};
}

function summarize(outcomes){
  const runs=outcomes.filter(o=>o.rows!==null);
  const rows=runs.flatMap(o=>o.rows);
  const bandsServed={};
  for(const band of Object.values(bands)){
    const cohort=rows.filter(r=>r.band===band);
    bandsServed[band]={
      n:cohort.length,
      trophy:mean(cohort.map(r=>r.t)),
      grade:mean(cohort.map(r=>r.s)),
      missGrade:sum(cohort.map(r=>1-r.t))?sum(cohort.map(r=>r.s-r.t))/sum(cohort.map(r=>1-r.t)):null,
      raw95:cohort.filter(r=>r.raw>=.95).length,
      raw97_5:cohort.filter(r=>r.raw>=.975).length,
      raw99:cohort.filter(r=>r.raw>=.99).length,
      dominant:cohort.filter(r=>dominantPick(r)).length,
      minT:cohort.length?Math.min(...cohort.map(r=>r.t)):null,
      maxT:cohort.length?Math.max(...cohort.map(r=>r.t)):null,
      atLeastTwoCredible:cohort.filter(r=>r.credible>=2).length,
      corroboratedChoice:cohort.filter(credibleEasy).length,
      tagged:cohort.filter(r=>r.tag).length,
    };
  }
  let pairedMedium=0,overlap=0;
  for(const {rows:picks} of runs){
    const easy=picks.filter(r=>r.band==='easy');
    if(!easy.length)continue;
    const floor=Math.min(...easy.map(r=>r.t));
    const normal=picks.filter(r=>r.band==='medium-normal');
    pairedMedium+=normal.length;
    overlap+=normal.filter(r=>r.t>=floor).length;
  }
  const comparisons=runs.map(run=>run.comparison).filter(Boolean);
  const optimization=comparisons.length?{
    trials:comparisons.length,
    changed:comparisons.filter(r=>r.accepted>0).length,
    evaluations:mean(comparisons.map(r=>r.evaluations)),
    maximumEvaluations:Math.max(...comparisons.map(r=>r.evaluations)),
    startingBalance:mean(comparisons.map(r=>r.before.balance)),
    endingBalance:mean(comparisons.map(r=>r.after.balance)),
    startingEvidence:sum(comparisons.map(r=>r.before.evidence)),
    endingEvidence:sum(comparisons.map(r=>r.after.evidence)),
  }:undefined;
  return {
    optimization,
    trials:outcomes.length,failures:outcomes.length-runs.length,
    scheduleFallbacks:runs.filter(o=>o.rows.some(r=>r.band!==r.requested)).length,
    slotsFallenBack:rows.filter(r=>r.band!==r.requested).length,
    floatedDailies:runs.filter(o=>o.floated).length,
    fewerThanTwoEasy:runs.filter(o=>o.rows.filter(r=>r.band==='easy').length<2).length,
    missingHard:runs.filter(o=>!o.rows.some(r=>r.band==='hard')).length,
    repeatRelaxations:runs.filter(o=>o.tier>0).length,
    capRelaxationDailies:runs.filter(o=>o.capRelaxed>0).length,
    capEmergencyDailies:runs.filter(o=>o.capEmergency>0).length,
    capRelaxedPicks:sum(runs.map(o=>o.capRelaxed??0)),
    capEmergencyPicks:sum(runs.map(o=>o.capEmergency??0)),
    capNeededForAvailability:runs.filter(o=>o.capReason==='availability').length,
    capNeededForExactSlots:runs.filter(o=>o.capReason==='exact_slots').length,
    tagged:rows.filter(r=>r.tag).length,
    recognizedAtLeastOnce:runs.filter(run=>run.rows.some(row=>row.band!=='easy'&&row.tag)).length,
    recognizedMultiple:runs.filter(run=>run.rows.filter(row=>row.band!=='easy'&&row.tag).length>=2).length,
    repeatedAnswerPicks7d:sum(runs.map(run=>run.repeatedAnswers)),
    uniqueAnswerCards:new Set(rows.filter(r=>r.card).map(answerKey)).size,
    minimumDrawPool:rows.length?Math.min(...rows.map(r=>r.drawSize)):null,
    smallDrawPools:rows.filter(r=>r.drawSize<5).length,
    pairedMedium,overlap,picks:rows.length,byBand:bandsServed,
    meanT:mean(rows.map(r=>r.t)),meanGrade:mean(rows.map(r=>r.s)),
  };
}

function scenario({meta,catalog,history:initial,policy,start,days,repeat,corpus,forcedMainSets,strictRepeats}){
  const history=[...initial];
  const results=Object.fromEntries(environments.map(env=>[env,[]]));
  for(let n=0;n<days;n++){
    const di=start+n,day=fromDayNumber(di);
    for(const environment of environments){
      const suffix=repeat?':research-'+repeat:'';
      const seed=playerDailySeed(day,environment,corpus)+suffix;
      const plan=planPlayerDaily({metadata:meta,day,environment,seed});
      if(environment==='mixed'&&forcedMainSets.length)plan.sets.splice(6,forcedMainSets.length,...forcedMainSets);
      const past=historyFor(history,di);
      let slate=null,tier=0;
      const {groups,reference}=catalog[environment];
      const select=policy.progressive?selectProgressiveContentSlate:selectDailyContentSlate;
      for(;tier<(strictRepeats?1:3);tier++){
        slate=select(plan,groups,past,policy,tier,{reference});
        if(slate)break;
      }
      const slateRows=slate?.rows??null;
      const repeatedAnswers=slateRows?.filter(row=>row.card&&past.recentAnswers.has(answerKey(row))).length??0;
      results[environment].push({rows:slateRows,comparison:slate?.comparison,tier,day,repeatedAnswers,floated:slate?.floated,
        capRelaxed:slate?.capRelaxed,capEmergency:slate?.capEmergency,capReason:slate?.capReason});
      for(const r of slate?.rows??[])history.push({...r,day:di,slot:r.band,environment});
    }
  }
  return results;
}

export function replay(directory,{start='2026-12-09',days=23,replicates=5,arms,privateSlates,
  sourceRetention=1,forceThinMain=false,strictRepeats=false,corpus='elite-trophy-colour-stage-v11'}={}){
  const batches=JSON.parse(fs.readFileSync(path.join(directory,'batches.json'),'utf8'));
  if(!(sourceRetention>0&&sourceRetention<=1))throw Error('Invalid retained source fraction');
  const inventory=loadInventory(directory,batches,sourceRetention);
  const meta=batches.filter(row=>row.environment==='mixed').map(row=>({
    ...row,set_name:row.set_id,regular_run:true,
  }));
  const history=JSON.parse(fs.readFileSync(path.join(directory,'history.json'),'utf8')).map(row=>({
    ...row,pick:Number(row.pick_number),set:row.set_id,day:dayNumber(row.day),
  }));
  const begin=dayNumber(start);
  const initial=history.filter(row=>row.day<begin);
  const oldest=meta.toSorted((a,b)=>b.release_date.localeCompare(a.release_date)).slice(4);
  const forcedMainSets=forceThinMain?oldest.sort((a,b)=>Number(a.row_count)-Number(b.row_count)).slice(0,2).map(r=>r.set_id):[];
  const output={start,days,replicates,corpus,sourceRetention,forcedMainSets,strictRepeats,arms:{},baselineSourceParity:{}};
  for(const policy of alternatives.filter(policy=>!arms||arms.includes(policy.name))){
    const catalog=indexInventory(inventory,policy);
    if(policy.quality&&!Object.values(catalog).some(e=>e.inventoryStats.tags))continue;
    const results=Object.fromEntries(environments.map(env=>[env,[]]));
    for(let repeat=0;repeat<replicates;repeat++){
      const simulated=scenario({meta,catalog,history:initial,policy,start:begin,days,repeat,corpus,forcedMainSets,strictRepeats});
      for(const env of environments){
        results[env].push(...simulated[env]);
        if(privateSlates&&repeat===0)privateSlates.push(...simulated[env].map(r=>({
          env,policy:policy.name,day:r.day,tier:r.tier,
          rows:r.rows?.map(({set,pick,src,t,s,raw,band,requested})=>({set,pick,src,t,s,raw,band,requested}))??null,
        })));
      }
      if(policy.name==='current'&&repeat===0){
        for(const env of environments){
          const live=history.filter(r=>r.environment===env&&r.day===begin);
          const chosen=simulated[env][0]?.rows??[];
          output.baselineSourceParity[env]={
            live:live.length,selected:chosen.length,
            sameSourceAndPick:chosen.filter((r,i)=>r.src===live[i]?.src&&r.pick===live[i].pick).length,
          };
        }
      }
    }
    output.arms[policy.name]=Object.fromEntries(environments.map(env=>[
      env,{inventory:catalog[env].inventoryStats,...summarize(results[env])},
    ]));
  }
  return output;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const [directory,days,replicates,start,armList,retention,stress,repeatMode]=process.argv.slice(2);
  if(!directory)throw Error('Provide the private inventory export directory.');
  process.stdout.write(JSON.stringify(replay(directory,{
    days:days?Number(days):23,replicates:replicates?Number(replicates):5,start,arms:armList?.split(','),
    sourceRetention:retention?Number(retention):1,forceThinMain:stress==='thin-main',
    strictRepeats:repeatMode==='strict-repeats',
  }),null,2)+'\n');
}
