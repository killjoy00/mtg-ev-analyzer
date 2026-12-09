// Selection-only policy for the read-only Daily content trial. The predictor
// still supplies the probability and the awarded-score estimates.
export const CONTENT_DAILY_VERSION='content-first-v1';
export const CONTENT_DAILY_POLICY=Object.freeze({
  name:'content-first',
  bounds:Object.freeze({easyMin:.65,easyMax:.90,normalBelow:.65}),
  rawCap:.975,
  easyVariety:true,
  preferAwayFromDominance:true,
  softClear:true,
  quality:true,
});
export const CONTENT_D24_POLICY=Object.freeze({
  ...CONTENT_DAILY_POLICY,
  name:'content-d24-variety',
  optimizer:true,
  evidenceWeight:.15,
  guardRecentCards:true,
});

export const DAILY_CONTENT_CANDIDATE=Object.freeze({
  ...CONTENT_D24_POLICY,name:'daily-content-v1',rawCap:undefined,progressive:'float-first',
  bounds:Object.freeze({...CONTENT_D24_POLICY.bounds,easyMax:.95,normalMissMax:.65}),
  neutralUnrecognized:true,contextPreferenceLimit:1,
});

export const contentBands=Object.freeze({e:'easy',n:'medium-normal',s:'medium-split',h:'hard'});

export function dominantDailyPick(row,{extreme=.975,consensus=.90,margin=2}={}){
  if(row.raw>=extreme)return true;
  return row.raw>=consensus&&row.margin!==null&&row.margin>=margin
    &&row.off===false&&row.credible===1;
}

export function classifyDailyContent(row,policy=CONTENT_DAILY_POLICY){
  if(policy.rawCap!==undefined&&row.raw>=policy.rawCap)return null;
  if(policy.dominance&&dominantDailyPick(row,policy.dominance))return null;
  if(!policy.bounds)return contentBands[row.slot]??null;
  if(row.slot==='h'||row.slot==='s')return contentBands[row.slot];
  const {easyMin,easyMax,normalMax,normalBelow,easyGradeMin=.80,normalGradeMax=.89,normalMissMax=1}=policy.bounds;
  if(row.t>=easyMin&&row.t<=easyMax&&row.s>=easyGradeMin)return 'easy';
  const inNormalRange=normalBelow===undefined?row.t<=normalMax:row.t<normalBelow;
  if(row.t>=.40&&inNormalRange&&row.s>=.75&&row.s<=normalGradeMax
    &&row.s-row.t<=normalMissMax*(1-row.t))return 'medium-normal';
  return null;
}

export function credibleDailyEasy(row){
  return row.credible>=2&&row.raw>=.50&&row.margin!==null&&row.margin>=-1
    &&(row.pick<=2||row.off===false);
}

export function dailyContentWeight(row,band,policy=CONTENT_DAILY_POLICY){
  let positive;
  if(band==='easy'&&policy.softClear){
    const clarity=credibleDailyEasy(row)?4:row.clear?1.75:1;
    positive=clarity*(row.raw>=.95 ? .35 : 1);
  }else if(band==='easy'){
    positive=policy.broaderEasy&&credibleDailyEasy(row)?3:
      policy.easyVariety&&row.credible>=2?1.5:1;
  }else{
    positive=policy.quality&&row.tag?1.5:1;
  }
  const dominant=policy.preferAwayFromDominance&&dominantDailyPick(row,{extreme:1});
  return positive*(dominant ? .5 : 1);
}

export function hasDailyChoiceEvidence(row){
  return row.band==='easy'?credibleDailyEasy(row):Boolean(row.tag);
}
