import {dailyContentWeight,hasDailyChoiceEvidence} from './player-daily-content.mjs';

export const DAILY_OPTIMIZER_VERSION='d24-content-v1';
const budget=24;

const sum=values=>values.reduce((a,b)=>a+b,0);
const mean=values=>values.length?sum(values)/values.length:0;
const answerKey=row=>row.card?row.set+':'+row.card:null;

export function conditionalMissGrade(trophy,score){
  return trophy===1?null:(score-trophy)/(1-trophy);
}

function weightedQuantile(values,q){
  const ticket=q*sum(values.map(x=>x.weight));
  let seen=0;
  for(const {value,weight} of values){
    seen+=weight;
    if(seen>=ticket)return value;
  }
  return values.at(-1)?.value??null;
}

function mediumQuantile(count,index,original){
  return count===1?.5:original&&count===2?[.375,.625][index]:
    original&&count===4?[.15,.375,.625,.85][index]:.15+.7*index/(count-1);
}

// Persist only quantiles the eight-round optimizer can request. Keep the
// complete eligible inventory's equally weighted group means as the reference.
export function compactDailyReference(reference){
  const quantiles=new Set(Array.from({length:8},(_,i)=>Array.from({length:i+1},(_,j)=>mediumQuantile(i+1,j,false))).flat());
  return {byBand:Object.fromEntries(reference.byBand),medium:Object.fromEntries(Object.entries(reference.medium).map(
    ([name,values])=>[name,Object.fromEntries([...quantiles].map(q=>[q,weightedQuantile(values,q)]))],
  ))};
}

// Give each set and pick group equal influence on the slot's reference,
// independent of how many decisions its archive contains.
export function dailyOptimizerReference(groups){
  const byBand=new Map(),medium={trophy:[],miss:[]};
  for(const {band,rows} of groups){
    if(!rows.length)continue;
    const totals=byBand.get(band)??{groups:0,trophy:0,misses:0,missPoints:0};
    totals.groups++;
    totals.trophy+=mean(rows.map(row=>row.t));
    totals.misses+=mean(rows.map(row=>1-row.t));
    totals.missPoints+=mean(rows.map(row=>row.s-row.t));
    byBand.set(band,totals);
    if(band!=='medium-normal')continue;
    for(const row of rows)medium.trophy.push({value:row.t,weight:1/rows.length});
    const withMiss=rows.filter(row=>row.t<1);
    for(const row of withMiss)medium.miss.push({value:conditionalMissGrade(row.t,row.s),weight:1/withMiss.length});
  }
  for(const values of Object.values(medium))values.sort((a,b)=>a.value-b.value);
  return {byBand,medium};
}

export function dailyBalanceTargets(rows,reference,{original=false}={}){
  const slots=rows.map(row=>{
    const value=reference.byBand instanceof Map?reference.byBand.get(row.band):reference.byBand[row.band];
    if(!value)throw Error('Daily balance reference is missing '+row.band);
    return value;
  });
  const expectedTrophy=mean(slots.map(x=>x.trophy/x.groups));
  const expectedMisses=sum(slots.map(x=>x.misses/x.groups));
  const expectedMiss=expectedMisses?sum(slots.map(x=>x.missPoints/x.groups))/expectedMisses:null;
  const medium=rows.filter(row=>row.band==='medium-normal');
  const marginalTargets=(count,distribution)=>Array.from({length:count},(_,i)=>{
    const q=mediumQuantile(count,i,original);
    return Array.isArray(distribution)?weightedQuantile(distribution,q):distribution[q];
  });
  return {
    expectedTrophy,expectedMiss,
    mediumTrophy:marginalTargets(medium.length,reference.medium.trophy),
    mediumMiss:marginalTargets(medium.filter(row=>row.t<1).length,reference.medium.miss),
  };
}

function squaredError(actual,targets,scale){
  if(actual.length!==targets.length||targets.includes(null))return 0;
  return mean(actual.toSorted((a,b)=>a-b).map((value,i)=>((value-targets[i])/scale)**2));
}

export function scoreDailySlate(rows,targets,{original=false}={}){
  const medium=rows.filter(row=>row.band==='medium-normal');
  const miss=medium.map(row=>conditionalMissGrade(row.t,row.s)).filter(value=>value!==null);
  const trophy=mean(rows.map(row=>row.t));
  const misses=sum(rows.map(row=>1-row.t));
  const overallMiss=misses?sum(rows.map(row=>row.s-row.t))/misses:null;
  const spread=squaredError(medium.map(row=>row.t),targets.mediumTrophy,.15)
    +squaredError(miss,targets.mediumMiss,.20);
  const center=((trophy-targets.expectedTrophy)/.06)**2
    +(overallMiss===null||targets.expectedMiss===null?0:((overallMiss-targets.expectedMiss)/.10)**2);
  const evidence=rows.filter(hasDailyChoiceEvidence).length;
  return {balance:(original&&!medium.length?2:spread)+.65*center,evidence};
}

function allowedReplacement(row,current,others,{recentEasy,recentAnswers,rotateEasy,policy}){
  if(row.src===current.src||row.set!==current.set||row.round!==current.round
    ||others.some(other=>row.src===other.src))return false;
  const oldAnswer=answerKey(current),newAnswer=answerKey(row);
  if(newAnswer!==null&&newAnswer!==oldAnswer&&others.some(other=>answerKey(other)===newAnswer))return false;
  if(newAnswer!==null&&newAnswer!==oldAnswer&&recentAnswers?.has(newAnswer)&&!recentAnswers.has(oldAnswer))return false;
  if(rotateEasy&&current.band==='easy'&&newAnswer!==oldAnswer
    &&(oldAnswer===null||!recentEasy.has(oldAnswer))
    &&(newAnswer===null||recentEasy.has(newAnswer)))return false;
  if(policy.neutralUnrecognized&&current.band!=='easy')return true;
  const proposed={...row,band:current.band};
  return (!hasDailyChoiceEvidence(current)||hasDailyChoiceEvidence(proposed))
    &&dailyContentWeight(row,current.band,policy)>=dailyContentWeight(current,current.band,policy);
}

// The caller supplies the same eligible set/round/slot pools used by the draw.
// One baseline evaluation plus at most 23 replacements. Randomness is isolated
// from the initial draw and no query or external action occurs here.
export function optimizeDailySlate(baseline,{poolFor,targets,random,policy,recentEasy=new Set(),recentAnswers,rotateEasy=true,evidenceWeight=0}){
  const initial=scoreDailySlate(baseline,targets);
  let rows=baseline,current=initial,accepted=0,evaluations=1;
  const objective=(slate,value)=>{
    if(!policy.neutralUnrecognized)return value.balance-evidenceWeight*value.evidence;
    const easyEvidence=slate.filter(row=>row.band==='easy'&&hasDailyChoiceEvidence(row)).length;
    const recognized=Math.min(policy.contextPreferenceLimit??1,value.evidence-easyEvidence);
    return value.balance-evidenceWeight*(easyEvidence+recognized);
  };
  for(let proposal=1;proposal<budget;proposal++){
    const index=Math.floor(random()*rows.length),previous=rows[index];
    const others=rows.filter((_,i)=>i!==index);
    const pool=poolFor(previous).filter(row=>allowedReplacement(row,previous,others,{recentEasy,recentAnswers,rotateEasy,policy}));
    const ticket=random();
    if(!pool.length)continue;
    const choice=pool[Math.floor(ticket*pool.length)];
    const next=rows.with(index,{...choice,band:previous.band,requested:previous.requested,
      size:previous.size,drawSize:previous.drawSize});
    const value=scoreDailySlate(next,targets);
    evaluations++;
    if(objective(next,value)>=objective(rows,current)-1e-12)continue;
    rows=next;
    current=value;
    accepted++;
  }
  return {rows,receipt:{strategy:DAILY_OPTIMIZER_VERSION,evaluations,accepted,
    evidenceWeight,recentAnswerGuard:Boolean(recentAnswers),before:initial,after:current}};
}

// The original D24 control only optimizes the published difficulty balance
// objective and slot fallback priority. It applies the caller's normal draw
// constraints and does not use the revised content or novelty objectives.
export function optimizeOriginalDailySlate(baseline,{poolFor,reference,random}){
  const assess=rows=>scoreDailySlate(rows,dailyBalanceTargets(rows,reference,{original:true}),{original:true});
  const fallbackCount=rows=>rows.filter(row=>row.band!==row.requested).length;
  const before=assess(baseline);
  let rows=baseline,current=before,accepted=0,evaluations=1,fallbacks=fallbackCount(rows);
  for(let proposal=1;proposal<budget;proposal++){
    const index=Math.floor(random()*rows.length),previous=rows[index];
    const others=rows.filter((_,i)=>i!==index);
    const {pool,band,size}=poolFor(previous,others);
    const ticket=random();
    if(!pool.length)continue;
    const replacement=pool[Math.floor(ticket*pool.length)];
    const next=rows.with(index,{...replacement,band,requested:previous.requested,size,drawSize:pool.length});
    const nextFallbacks=fallbackCount(next);
    const value=assess(next);
    evaluations++;
    if(nextFallbacks>fallbacks||nextFallbacks===fallbacks&&value.balance>=current.balance-1e-12)continue;
    rows=next;
    current=value;
    fallbacks=nextFallbacks;
    accepted++;
  }
  return {rows,receipt:{strategy:'d24-original-objective',evaluations,accepted,before,after:current}};
}
