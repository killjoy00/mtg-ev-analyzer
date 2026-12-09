import {requiredSetRounds} from '../draft-run-policy.mjs';
import {SLOT_FALLBACKS} from '../draft-run-difficulty.mjs';
import {seededRandom} from '../gameplay.mjs';
import {CONTENT_DAILY_VERSION,contentBands as bands,credibleDailyEasy as credibleEasy,dailyContentWeight} from './player-daily-content.mjs';
import {dailyBalanceTargets,optimizeDailySlate,optimizeOriginalDailySlate,scoreDailySlate} from './player-daily-optimize.mjs';

const window=Array.from({length:8},(_,i)=>i+1);
export const dailyContentGroupKey=(set,round,band)=>JSON.stringify([set,round,band]);
const groupKey=dailyContentGroupKey;
const decisionKey=({src,pick})=>src+':'+pick;
const answerKey=({set,card})=>set+':'+card;
const sum=a=>a.reduce((s,v)=>s+v,0);

export function selectDailyContentSlate(plan,catalog,history,policy,tier,{reference}={}){
  if(policy.optimizer&&!reference)throw Error('Missing Daily optimizer reference');
  if(policy.guardRecentCards&&!(history.recentAnswers instanceof Set))throw Error('Missing recent Daily answers');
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
  const eligiblePool=(set,round,requested,used,answers)=>{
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
      return {pool,band,size};
    }
    return {pool:[],band:requested,size:0};
  };
  const used=new Set(),answers=new Set(history.easyAnswers),selected=[];
  let recognized=0;
  for(const round of window){
    const requested=plan.bands[round-1],set=assignment.get(round-1);
    const {pool,band,size}=eligiblePool(set,round,requested,used,answers);
    if(!pool.length)return null;
    const ticket=random();
    let member;
    if(policy.easyVariety||policy.quality||policy.preferAwayFromDominance){
      // Apply a bounded boost to observed evidence, leaving every other member
      // in the same serving tier when context is unknown.
      const weightsPolicy=policy.contextPreferenceLimit!==undefined&&recognized>=policy.contextPreferenceLimit
        ?{...policy,quality:false}:policy;
      const weights=pool.map(row=>dailyContentWeight(row,band,weightsPolicy));
      let weighted=ticket*sum(weights);
      member=pool.find((_,i)=>(weighted-=weights[i])<0)??pool.at(-1);
    }else member=pool[Math.floor(ticket*pool.length)];
    const chosen={...member,band,requested,size,drawSize:pool.length};
    used.add(chosen.src);
    if(chosen.band==='easy'&&!cube&&chosen.card)answers.add(answerKey(chosen));
    if(chosen.band!=='easy'&&chosen.tag)recognized++;
    selected.push(chosen);
  }
  if(!reference)return {rows:selected,comparison:null};
  const targets=dailyBalanceTargets(selected,reference);
  if(!policy.optimizer){
    const baseline=scoreDailySlate(selected,targets);
    return {rows:selected,comparison:{strategy:CONTENT_DAILY_VERSION,evaluations:1,accepted:0,before:baseline,after:baseline}};
  }
  const replacementRandom=seededRandom(plan.seed+':d24');
  if(policy.originalD24){
    const original=optimizeOriginalDailySlate(selected,{
      poolFor:(row,others)=>{
        const otherSources=new Set(others.map(candidate=>candidate.src));
        const otherEasy=new Set([...history.easyAnswers,...others.filter(candidate=>candidate.band==='easy'&&candidate.card).map(answerKey)]);
        return eligiblePool(row.set,row.round,row.requested,otherSources,otherEasy);
      },reference,random:replacementRandom,
    });
    return {rows:original.rows,comparison:original.receipt};
  }
  const optimized=optimizeDailySlate(selected,{
    poolFor:row=>(catalog.get(groupKey(row.set,row.round,row.band))??[]).filter(candidate=>!forbidden(candidate)),
    targets,random:replacementRandom,policy,recentEasy:history.easyAnswers,rotateEasy:!cube,
    recentAnswers:policy.guardRecentCards?history.recentAnswers:undefined,
    evidenceWeight:policy.evidenceWeight,
  });
  return {rows:optimized.rows,comparison:optimized.receipt};
}
