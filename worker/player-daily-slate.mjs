import {requiredSetRounds} from '../draft-run-policy.mjs';
import {SLOT_FALLBACKS} from '../draft-run-difficulty.mjs';
import difficultyPolicy from '../data/v7-difficulty-policy.json' with {type:'json'};
import {seededRandom} from '../gameplay.mjs';
import {CONTENT_DAILY_VERSION,contentBands as bands,credibleDailyEasy as credibleEasy,dailyContentWeight} from './player-daily-content.mjs';
import {dailyBalanceTargets,optimizeDailySlate,optimizeOriginalDailySlate,scoreDailySlate} from './player-daily-optimize.mjs';

const window=Array.from({length:8},(_,i)=>i+1);
const earlyRounds=difficultyPolicy.run_mix.early_rounds;
export const dailyContentGroupKey=(set,round,band)=>JSON.stringify([set,round,band]);
const groupKey=dailyContentGroupKey;
const decisionKey=({src,pick})=>src+':'+pick;
const answerKey=({set,card})=>set+':'+card;
const sum=a=>a.reduce((s,v)=>s+v,0);
const capTier=row=>row.raw<.975?0:row.raw<.99?1:2;

export function selectDailyContentSlate(plan,catalog,history,policy,tier,{reference,exactOnly=false,capStage}={}){
  if(policy.optimizer&&!reference)throw Error('Missing Daily optimizer reference');
  if(policy.guardRecentCards&&!(history.recentAnswers instanceof Set))throw Error('Missing recent Daily answers');
  const random=seededRandom(plan.seed+':player-daily-draw');
  const cube=plan.environment==='powered-cube';
  const windows=window.map(round=>[round+Number(cube),round+Number(cube)]);
  const groups=[];
  const forbidden=row=>tier<2&&history.decisions.has(decisionKey(row))||
    tier===0&&history.sources.has(row.src)||capStage!==undefined&&capTier(row)>capStage;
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
    assignment=requiredSetRounds(groups,plan.bands,windows,random,plan.sets,{exactOnly});
  }catch(error){
    if(error.status===503)return null;
    throw error;
  }
  const eligiblePool=(set,round,requested,used,answers)=>{
    for(const band of [requested,...(exactOnly?[]:SLOT_FALLBACKS[requested]??[])]){
      let pool=(catalog.get(groupKey(set,round,band))??[])
        .filter(row=>!used.has(row.src)&&!forbidden(row));
      if(!pool.length)continue;
      if(capStage!==undefined&&capStage>0){
        const lowest=pool.reduce((min,row)=>Math.min(min,capTier(row)),capStage);
        pool=pool.filter(row=>capTier(row)===lowest);
      }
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
    poolFor:row=>(catalog.get(groupKey(row.set,row.round,row.band))??[])
      .filter(candidate=>!forbidden(candidate)&&(capStage===undefined||capTier(candidate)<=capTier(row))),
    targets,random:replacementRandom,policy,recentEasy:history.easyAnswers,rotateEasy:!cube,
    recentAnswers:policy.guardRecentCards?history.recentAnswers:undefined,
    evidenceWeight:policy.evidenceWeight,
  });
  return {rows:optimized.rows,comparison:optimized.receipt};
}

export function selectProgressiveContentSlate(plan,catalog,history,policy,tier,{reference}={}){
  // Try strict repeat exclusions throughout. Moving to a documented repeat
  // fallback tier, if enabled by the caller, happens outside this function.
  const capStages=[0,1,2];
  const exactCaps=policy.progressive==='slots-first'?capStages:
    policy.progressive==='emergency-last'?[0,1]:[];
  const float=policy.progressive==='float-first';
  const attempts=[...exactCaps.map(capStage=>({exactOnly:true,capStage})),
    ...capStages.map(capStage=>({exactOnly:false,capStage}))];
  for(const attempt of attempts){
    const select=(planned,options)=>selectDailyContentSlate(planned,catalog,history,policy,tier,{reference,...options});
    let slate=select(plan,attempt),floated=false;
    if(float&&(!slate||slate.rows.some(row=>row.band!==row.requested))){
      // Move an Easy among the early rounds or the Hard among late rounds.
      // Keep whole-slate difficulty counts when another placement can fill.
      const options={...attempt,exactOnly:true};
      const early=nearbyBandOrders(plan.bands.slice(0,earlyRounds),'easy');
      const late=nearbyBandOrders(plan.bands.slice(earlyRounds),'hard');
      for(const [i,first] of early.entries()){
        for(const [j,last] of late.entries()){
          if(i===0&&j===0)continue;
          const replacement=select({...plan,bands:[...first,...last]},options);
          if(!replacement)continue;
          slate=replacement;
          floated=true;
          break;
        }
        if(floated)break;
      }
    }
    if(!slate)continue;
    const capRelaxed=slate.rows.filter(row=>capTier(row)===1).length;
    const capEmergency=slate.rows.filter(row=>capTier(row)===2).length;
    const reason=capRelaxed+capEmergency===0?null:
      exactCaps.length&&selectDailyContentSlate(plan,catalog,history,policy,tier,{reference,capStage:0})
        ?'exact_slots':'availability';
    return {...slate,capStage:attempt.capStage,capRelaxed,capEmergency,capReason:reason,floated};
  }
  return null;
}

function nearbyBandOrders(bands,anchor){
  const orders=[bands];
  for(const [i,band] of bands.entries()){
    if(band!==anchor)continue;
    for(const [j,neighbor] of bands.entries()){
      if(neighbor!==anchor)orders.push(bands.with(i,neighbor).with(j,anchor));
    }
  }
  return orders;
}
