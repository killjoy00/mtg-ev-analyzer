// #1986 non-serving Daily planner. The caller supplies already verified,
// deck/land-gated candidates with frozen human predictions and repeat history.
// Nothing here publishes schedules or changes the archived V7 rating/awards.
import {dailySetPlan,latestSetPlan} from '../daily-selection.mjs';
import {requiredSetRounds} from '../draft-run-policy.mjs';
import {SLOT_FALLBACKS} from '../draft-run-difficulty.mjs';
import {seededRandom} from '../gameplay.mjs';

const slotNames={easy:'easy',normal:'medium-normal',split:'medium-split',hard:'hard'};
const inverse=Object.fromEntries(Object.entries(slotNames).map(([a,b])=>[b,a]));
const shuffle=(a,random)=>{
 a=[...a];for(let i=a.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;
};
export function playerDailySlots(random){
 const hard=2+Math.floor(random()*7);
 const easy=new Set(shuffle([1,2,3,4,5].filter(r=>r!==hard),random).slice(0,2));
 const nSplit=1+Math.floor(random()*2);
 const medium=shuffle([...Array(nSplit).fill('medium-split'),...Array(5-nSplit).fill('medium-normal')],random);
 return Array.from({length:8},(_,i)=>i+1===hard?'hard':easy.has(i+1)?'easy':medium.shift());
}
export function planPlayerDaily({metadata,day,environment,seed}){
 if(!['mixed','latest','powered-cube'].includes(environment)||!seed)throw Error('Invalid shadow Daily context');
 const random=seededRandom(seed+':player-daily-plan'),bands=playerDailySlots(random);
 const sets=environment==='powered-cube'?Array(8).fill('powered-cube'):
   environment==='latest'?latestSetPlan(metadata,day):dailySetPlan(metadata,day,random);
 return {environment,day,seed,bands,sets};
}
export function choosePlayerDaily(plan,rows,{excludeSources=[],excludeDecisions=[],recentEasyAnswers=[]}={}){
 const random=seededRandom(plan.seed+':player-daily-draw'),cube=plan.environment==='powered-cube',
   sources=new Set(excludeSources),decisions=new Set(excludeDecisions),easyAnswers=new Set(recentEasyAnswers),
   setIds=new Set(plan.sets),pools=new Map,ids=new Set;
 const key=(set,round,band)=>[set,round,band].join(':');
 const dk=r=>r.source_draft_hash+':'+(Number(r.round)+(cube?1:0));
 for(const row of rows){
  if(row.env!==plan.environment||!setIds.has(row.set_id)||!slotNames[row.slot])continue;
  const round=Number(row.round),t=Number(row.t),s=Number(row.s),d=Number(row.d),sd=Number(row.sd),ed=Number(row.ed);
  if(!row.puzzle_id||!row.source_draft_hash||!Number.isInteger(round)||round<1||round>8||
     [row.t,row.s,row.d,row.sd,row.ed].some(v=>v==null||v==='')||![t,s,d,sd,ed].every(Number.isFinite)||
     t<0||t>1||s<t||s>1)throw Error('Invalid shadow candidate');
  if(ids.has(row.puzzle_id))throw Error('Duplicate shadow candidate');ids.add(row.puzzle_id);
  if(sd>=-6||d>=-27||sources.has(row.source_draft_hash)||decisions.has(dk(row)))continue;
  const band=slotNames[row.slot],k=key(row.set_id,round,band);
  if(!pools.has(k))pools.set(k,[]);
  pools.get(k).push({...row,round,t,s,ed,band});
 }
 const groups=[];
 for(const a of pools.values()){
  // Match the live selector's uniform offset over stable C-ordered IDs.
  a.sort((x,y)=>x.puzzle_id<y.puzzle_id?-1:x.puzzle_id>y.puzzle_id?1:0);
  groups.push({set_id:a[0].set_id,pick_number:a[0].round+(cube?1:0),band:a[0].band,n:a.length});
 }
 const windows=Array.from({length:8},(_,i)=>[i+1+(cube?1:0),i+1+(cube?1:0)]);
 const assignment=requiredSetRounds(groups,plan.bands,windows,random,plan.sets);
 const used=new Set(sources),selected=[];
 for(let i=0;i<8;i++){
  const set=assignment.get(i),requested=plan.bands[i];
  let band=requested,pool=[];
  for(const b of [requested,...(SLOT_FALLBACKS[requested]||[])].filter(b=>inverse[b])){
   pool=(pools.get(key(set,i+1,b))||[]).filter(r=>!used.has(r.source_draft_hash));
   if(pool.length){band=b;break;}
  }
  // No source or decision-repeat relaxation in shadow. Report a failure
  // instead of quietly using the live selector's emergency escape hatch.
  if(!pool.length)throw Error('Shadow Daily has no eligible candidate in round '+(i+1)+' for '+requested);
  const poolSize=pool.length;
  if(band==='easy'&&!cube){
   const clear=pool.filter(r=>r.clear_easy===true||r.clear_easy==='t');
   if(clear.length){
    const fresh=clear.filter(r=>r.ed< -27&&!easyAnswers.has(r.set_id+':'+r.card));
    pool=fresh.length?fresh:clear;
   }
  }
  const chosen=pool[Math.floor(random()*pool.length)];
  used.add(chosen.source_draft_hash);
  if(band==='easy'&&!cube)easyAnswers.add(chosen.set_id+':'+chosen.card);
  selected.push({...chosen,requested,poolSize,drawPoolSize:pool.length,fallback:band!==requested});
 }
 return selected;
}
export function summarizePlayerDaily(plan,selected){
 const bands=Object.fromEntries(Object.keys(slotNames).map(k=>[k,0]));
 for(const r of selected)bands[r.slot]++;
 return {environment:plan.environment,day:plan.day,requested:plan.bands.map(b=>inverse[b]),
  sets:plan.sets,composition:bands,fallbacks:selected.filter(r=>r.fallback).length,
  uniqueSources:new Set(selected.map(r=>r.source_draft_hash)).size,
  minimumPool:Math.min(...selected.map(r=>r.poolSize)),
  predictedTrophy:100*selected.reduce((a,r)=>a+r.t,0)/selected.length,
  predictedScore:100*selected.reduce((a,r)=>a+r.s,0)/selected.length,
  rounds:selected.map(r=>({round:r.round,set:r.set_id,slot:r.slot,requested:inverse[r.requested],
   predictedTrophy:100*r.t,predictedScore:100*r.s,poolSize:r.poolSize,drawPoolSize:r.drawPoolSize}))};
}
