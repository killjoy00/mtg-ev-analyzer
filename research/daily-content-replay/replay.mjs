import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {requiredSetRounds} from '../../draft-run-policy.mjs';
import {SLOT_FALLBACKS} from '../../draft-run-difficulty.mjs';
import {seededRandom} from '../../gameplay.mjs';
import {planPlayerDaily} from '../../worker/player-daily-shadow.mjs';
import {playerDailySeed} from '../../worker/player-daily-model.mjs';

const bands={e:'easy', n:'medium-normal', s:'medium-split', h:'hard'};
const environments=['mixed','latest','powered-cube'];
const window=Array.from({length:8},(_,i)=>i+1);
const groupKey=(set,round,band)=>JSON.stringify([set,round,band]);
const decisionKey=({src,pick})=>src+':'+pick;
const answerKey=({set,card})=>set+':'+card;
const dayNumber=day=>Date.parse(day+'T00:00:00Z')/86400000;
const fromDayNumber=n=>new Date(n*86400000).toISOString().slice(0,10);
const sum=a=>a.reduce((s,v)=>s+v,0);
const mean=a=>a.length?sum(a)/a.length:null;

export function dominantPick(row,{extreme=.975,consensus=.90,margin=2}={}){
  if(row.raw>=extreme)return true;
  return row.raw>=consensus&&row.margin!==null&&row.margin>=margin
    &&row.off===false&&row.credible===1;
}

export function classifyContent(row,policy){
  if(policy.rawCap!==undefined&&row.raw>=policy.rawCap)return null;
  if(policy.dominance&&dominantPick(row,policy.dominance))return null;
  if(!policy.bounds)return bands[row.slot]??null;
  if(row.slot==='h'||row.slot==='s')return bands[row.slot];
  const {easyMin,easyMax,normalMax}=policy.bounds;
  if(row.t>=easyMin&&row.t<=easyMax&&row.s>=.80)return 'easy';
  if(row.t>=.40&&row.t<=normalMax&&row.s>=.75&&row.s<=.89)return 'medium-normal';
  return null;
}

const separation={easyMin:.67,easyMax:.90,normalMax:.64};
const narrowGap={...separation,easyMin:.65,normalMax:.649};
const bounded={bounds:narrowGap,rawCap:.975,easyVariety:true,preferAwayFromDominance:true};
const alternatives=[
  {name:'current'},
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
  {name:'content-first',...bounded,softClear:true,quality:true},
  {name:'content-first-95',...bounded,rawCap:.95,softClear:true,quality:true},
];

export function credibleEasy(row){
  // A clear favorite with an alternative and corroborating card evidence.
  // An unfamiliar card or weak data leaves this as an ordinary Easy draw.
  return row.credible>=2&&row.raw>=.50&&row.margin!==null&&row.margin>=-1
    &&(row.pick<=2||row.off===false);
}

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

function loadInventory(directory,batches){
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
    (inventories[batch.environment]??={})[batch.set_id]=rows;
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
    grade[environment]={groups,sets:Object.keys(sets),inventoryStats};
  }
  return grade;
}

function historyFor(history,day){
  const decisions=new Set(),sources=new Set(),easyAnswers=new Set();
  for(const row of history){
    const age=day-row.day;
    if(age<0||age>=28)continue;
    decisions.add(decisionKey(row));
    if(age<7)sources.add(row.src);
    if(row.slot==='easy'&&row.environment!=='powered-cube'&&row.card)easyAnswers.add(answerKey(row));
  }
  return {decisions,sources,easyAnswers};
}

function draw(plan,catalog,history,policy,tier){
  const random=seededRandom(plan.seed+':player-daily-draw');
  const cube=plan.environment==='powered-cube';
  const windows=window.map(round=>[round+Number(cube),round+Number(cube)]);
  const groups=[];
  const forbidden=row=>tier<2&&history.decisions.has(decisionKey(row))||
    tier===0&&history.sources.has(row.src);
  for(const set of new Set(plan.sets)){
    for(const round of window){
      const pick=windows[round-1][0];
      for(const band of Object.values(bands)){
        const available=catalog.get(groupKey(set,round,band));
        if(available?.some(row=>!forbidden(row)))groups.push({set_id:set,pick_number:pick,band,n:1});
      }
    }
  }
  let assignment;
  try{
    assignment=requiredSetRounds(groups,plan.bands,windows,random,plan.sets);
  }catch(error){
    if(error.status===503)return null;
    throw error;
  }
  const used=new Set(),answers=new Set(history.easyAnswers),selected=[];
  for(const round of window){
    const requested=plan.bands[round-1],set=assignment.get(round-1);
    let chosen=null;
    for(const band of [requested,...(SLOT_FALLBACKS[requested]??[])]){
      let pool=(catalog.get(groupKey(set,round,band))??[])
        .filter(row=>!used.has(row.src)&&!forbidden(row));
      if(!pool.length)continue;
      const size=pool.length;
      if(band==='easy'&&!cube){
        const clear=pool.filter(row=>row.clear||(policy.broaderEasy&&credibleEasy(row)));
        if(clear.length||policy.softClear){
          const preferred=policy.softClear?pool:clear;
          const fresh=preferred.filter(row=>row.card&&!answers.has(answerKey(row)));
          pool=fresh.length?fresh:preferred;
        }
      }
      const ticket=random();
      if(policy.easyVariety||policy.quality||policy.preferAwayFromDominance){
        // Keep every eligible member of the serving preference tier in play.
        const weights=pool.map(row=>{
          const easyWeight=policy.softClear?contentEasyWeight(row):
            policy.broaderEasy&&credibleEasy(row)?3:policy.easyVariety&&row.credible>=2?1.5:1;
          const positive=band==='easy'?easyWeight:policy.quality&&row.tag?1.5:1;
          const negative=policy.preferAwayFromDominance&&dominantPick(row,{extreme:1});
          return positive*(negative ? .5 : 1);
        });
        let weighted=ticket*sum(weights);
        chosen=pool.find((_,i)=>(weighted-=weights[i])<0)??pool.at(-1);
      }else chosen=pool[Math.floor(ticket*pool.length)];
      chosen={...chosen,band,requested,size,drawSize:pool.length};
      break;
    }
    if(!chosen)return null;
    used.add(chosen.src);
    if(chosen.band==='easy'&&!cube&&chosen.card)answers.add(answerKey(chosen));
    selected.push(chosen);
  }
  return selected;
}

function contentEasyWeight(row){
  const clarity=credibleEasy(row)?4:row.clear?1.75:1;
  return clarity*(row.raw>=.95 ? .35 : 1);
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
  return {
    trials:outcomes.length,failures:outcomes.length-runs.length,
    scheduleFallbacks:runs.filter(o=>o.rows.some(r=>r.band!==r.requested)).length,
    slotsFallenBack:rows.filter(r=>r.band!==r.requested).length,
    repeatRelaxations:runs.filter(o=>o.tier>0).length,
    tagged:rows.filter(r=>r.tag).length,
    uniqueAnswerCards:new Set(rows.filter(r=>r.card).map(answerKey)).size,
    minimumDrawPool:rows.length?Math.min(...rows.map(r=>r.drawSize)):null,
    smallDrawPools:rows.filter(r=>r.drawSize<5).length,
    pairedMedium,overlap,picks:rows.length,byBand:bandsServed,
    meanT:mean(rows.map(r=>r.t)),meanGrade:mean(rows.map(r=>r.s)),
  };
}

function scenario({meta,catalog,history:initial,policy,start,days,repeat,corpus}){
  const history=[...initial];
  const results=Object.fromEntries(environments.map(env=>[env,[]]));
  for(let n=0;n<days;n++){
    const di=start+n,day=fromDayNumber(di);
    for(const environment of environments){
      const suffix=repeat?':research-'+repeat:'';
      const seed=playerDailySeed(day,environment,corpus)+suffix;
      const plan=planPlayerDaily({metadata:meta,day,environment,seed});
      const past=historyFor(history,di);
      let rows=null,tier=0;
      for(;tier<3;tier++){
        rows=draw(plan,catalog[environment].groups,past,policy,tier);
        if(rows)break;
      }
      results[environment].push({rows,tier,day});
      for(const r of rows??[])history.push({...r,day:di,slot:r.band,environment});
    }
  }
  return results;
}

export function replay(directory,{start='2026-12-09',days=23,replicates=5,corpus='elite-trophy-colour-stage-v11'}={}){
  const batches=JSON.parse(fs.readFileSync(path.join(directory,'batches.json'),'utf8'));
  const inventory=loadInventory(directory,batches);
  const meta=batches.filter(row=>row.environment==='mixed').map(row=>({
    ...row,set_name:row.set_id,regular_run:true,
  }));
  const history=JSON.parse(fs.readFileSync(path.join(directory,'history.json'),'utf8')).map(row=>({
    ...row,pick:Number(row.pick_number),set:row.set_id,day:dayNumber(row.day),
  }));
  const begin=dayNumber(start);
  const initial=history.filter(row=>row.day<begin);
  const output={start,days,replicates,corpus,arms:{},baselineSourceParity:{}};
  for(const policy of alternatives){
    const catalog=indexInventory(inventory,policy);
    if(policy.quality&&!Object.values(catalog).some(e=>e.inventoryStats.tags))continue;
    const results=Object.fromEntries(environments.map(env=>[env,[]]));
    for(let repeat=0;repeat<replicates;repeat++){
      const simulated=scenario({meta,catalog,history:initial,policy,start:begin,days,repeat,corpus});
      for(const env of environments)results[env].push(...simulated[env]);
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
  const [directory,days,replicates,start]=process.argv.slice(2);
  if(!directory)throw Error('Provide the private inventory export directory.');
  process.stdout.write(JSON.stringify(replay(directory,{
    days:days?Number(days):23,replicates:replicates?Number(replicates):5,start,
  }),null,2)+'\n');
}
