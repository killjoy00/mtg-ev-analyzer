import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {seededRandom} from '../../gameplay.mjs';
import {mapBAward} from '../../map-b.mjs';
import {predictPlayerDailyRecency} from '../../worker/player-daily-calibration.mjs';
import {CONTENT_DAILY_POLICY,classifyDailyContent} from '../../worker/player-daily-content.mjs';
import {environmentCalibration} from '../../scripts/packone-player-difficulty-environment-study.mjs';
import {difficultyChallengers,moderateGradeChallengers} from './difficulty-challengers.mjs';
import artifact from '../player-calibration-rank-age-env-43-fit.json' with {type:'json'};

const current={},narrow={...CONTENT_DAILY_POLICY,bounds:{...CONTENT_DAILY_POLICY.bounds,easyMax:.85}};
const experimental={proposed:CONTENT_DAILY_POLICY,tighterEasy:narrow,
  ...Object.fromEntries([...difficultyChallengers,...moderateGradeChallengers].map(policy=>[policy.name,policy]))};
const targetBands=['easy','medium-normal','medium-split','hard'];
const total=(rows,key)=>rows.reduce((sum,row)=>sum+row[key],0);
const mean=(rows,key)=>rows.length?total(rows,key)/rows.length:null;
const lastTrainingDay=artifact.trainingPeriod.at(-1);

function label(row,policy){
  return classifyDailyContent({...row,slot:row.slot[0]},policy);
}

export function historicalCells(panel,calendar,{nextReleaseOn='2026-12-09',fit=artifact.fit}={}){
  const currentReleases=Object.values(calendar).filter(Boolean);
  const rows=[];
  const excluded={serving:0,nonDailyPick:0,release:0};
  for(const cell of panel){
    const [set,pick,source,eligible,cards,pool,inDeck,isLand,inInventory,environment,day,answers,matches,earned]=cell;
    const cube=set==='powered-cube',releaseDate=calendar[set];
    if(!eligible||!inInventory||(!cube&&((pick>=4&&inDeck!==true)||(pick>=5&&isLand!==false)))){
      excluded.serving++;
      continue;
    }
    if(cube!==(environment==='powered-cube')){
      excluded.nonDailyPick++;
      continue;
    }
    if(!cube&&(!releaseDate||releaseDate>day)){
      excluded.release++;
      continue;
    }
    const payload={
      candidates:cards.map(([q,rarity,cost,type],id)=>({id:String(id),model_probability:q,rarity,mana_cost:cost,type_line:type})),
      historical_pick_id:String(cards.findIndex(c=>c[4])),
      prior_picks:(pool??[]).map(cost=>({mana_cost:cost})),
    };
    // The frozen calendar through Reality Fracture was still serving on
    // December 8. Star Trek first entered the supported calendar on Dec 9.
    const releases=day<nextReleaseOn?artifact.trainingReleaseDates:currentReleases;
    const prediction=predictPlayerDailyRecency({setId:set,pickNumber:pick,environment,day,releaseDate,
      releaseDates:releases,payload},fit);
    const row={day,environment,set,pick,source,answers,matches,earned,
      actualMatch:matches/answers,actualGrade:earned/answers,
      raw:prediction.findability,slot:prediction.slot,t:prediction.t,s:prediction.s};
    row.labels={current:label(row,current)};
    for(const [name,policy] of Object.entries(experimental))row.labels[name]=label(row,policy);
    rows.push(row);
  }
  return {rows,excluded};
}

function earlierFit(panel,calendar,cutoff){
  const train=[];
  const sources=new Set();
  for(const [set,pick,source,eligible,cards,pool,,,,environment,day,answers,matches,earned,bad,votes] of panel){
    if(day>=cutoff)continue;
    if(!Array.isArray(votes)||votes.length!==cards.length)throw Error('Missing aggregate card counts for the refit');
    if(set!=='powered-cube'&&(!calendar[set]||calendar[set]>day))continue;
    const totalSupport=cards.reduce((sum,card)=>sum+card[0],0);
    const leader=Math.max(...cards.map(card=>card[0]));
    const frozen=cards.map(([q,rarity,mana,type,trophy],i)=>[
      q/totalSupport,trophy?100:mapBAward(q,leader,set),trophy,rarity,mana,type,[[environment,0,votes[i],day]],
    ]);
    const expected=frozen.reduce((sum,[p,grade])=>sum+p*grade/100,0);
    train.push({set_id:set,pick_number:pick,source_group:source,source_period:0,eligible,
      findability:cards.find(card=>card[4])[0],expected,release_date:calendar[set],
      cells:[[environment,0,answers,matches,earned,bad,earned,day]],cards:frozen,pool:pool??[]});
    sources.add(source);
  }
  const fitted=environmentCalibration(train,artifact.modelVersion,{
    auditSpec:{rank:true,age:true,env:true,color:true},releaseDates:artifact.trainingReleaseDates,
    maxIter:150,clampRecency:true,fitOnly:true,
  });
  return {fit:fitted.fit,sources,trainCells:fitted.cells,trainAnswers:fitted.answers};
}

function summarizeBand(rows){
  const answers=total(rows,'answers'),matches=total(rows,'matches'),excl=answers-matches;
  return {cells:rows.length,answers,actualMatch:mean(rows,'actualMatch'),actualGrade:mean(rows,'actualGrade'),
    actualAnswerWeightedMatch:answers?matches/answers:null,actualAnswerWeightedGrade:answers?total(rows,'earned')/answers:null,
    missGrade:excl?(total(rows,'earned')-100*matches)/excl:null,
    predictedMissGrade:rows.length?100*rows.reduce((s,row)=>s+row.s-row.t,0)/rows.reduce((s,row)=>s+1-row.t,0):null,
    predictedMatch:mean(rows,'t'),predictedGrade:mean(rows,'s')};
}

function mediumTransitions(rows){
  const both=rows.filter(row=>row.labels.current==='medium-normal'&&row.labels.proposed==='medium-normal');
  const removed=rows.filter(row=>row.labels.current==='medium-normal'&&row.labels.proposed!=='medium-normal');
  const added=rows.filter(row=>row.labels.current!=='medium-normal'&&row.labels.proposed==='medium-normal');
  return Object.fromEntries(Object.entries({both,removed,added}).map(([key,group])=>[key,summarizeBand(group)]));
}

function mainReview(rows){
  const main=rows.filter(row=>row.environment==='mixed');
  const candidate='easy-95-medium-miss-max-65';
  const removedEasy=main.filter(row=>row.labels.current==='easy'&&row.labels[candidate]!=='easy');
  const classify=(band,group)=>summarizeBand(main.filter(row=>{
    const before=row.labels.current===band,after=row.labels[candidate]===band;
    return group==='retained'?before&&after:group==='added'?!before&&after:before&&!after;
  }));
  const transitions=Object.fromEntries(['easy','medium-normal'].map(band=>[band,Object.fromEntries(
    ['retained','added','removed'].map(group=>[group,classify(band,group)]),
  )]));
  return {...transitions,removedEasyRawCap:removedEasy.filter(row=>row.raw>=.975).length,
    removedEasyForecastCeiling:removedEasy.filter(row=>row.t>.95).length};
}

function summarize(rows,arm){
  const byBand=Object.fromEntries(targetBands.map(band=>[band,summarizeBand(rows.filter(r=>r.labels[arm]===band))]));
  const {easy, 'medium-normal':normal}=byBand;
  const events=Map.groupBy(rows,r=>r.environment+':'+r.day);
  let compared=0,inversions=0,gradeInversions=0;
  for(const sameSlate of events.values()){
    const es=sameSlate.filter(r=>r.labels[arm]==='easy');
    const ms=sameSlate.filter(r=>r.labels[arm]==='medium-normal');
    for(const e of es)for(const m of ms){
      compared++;
      if(m.actualMatch>=e.actualMatch)inversions++;
      if(m.actualGrade>=e.actualGrade)gradeInversions++;
    }
  }
  return {byBand,matchGap:easy.cells&&normal.cells?easy.actualMatch-normal.actualMatch:null,
    gradeGap:easy.cells&&normal.cells?easy.actualGrade-normal.actualGrade:null,
    matchedSameDayPairs:compared,sameDayInversions:inversions,sameDayGradeInversions:gradeInversions,
    excludedOrOther:rows.filter(r=>!targetBands.includes(r.labels[arm])).length};
}

function bootstrapGap(rows,arms,name){
  const clusters=[...Map.groupBy(rows,r=>r.source).values()];
  if(!clusters.length)return {};
  const random=seededRandom('daily-realized-review:'+name);
  const values=Object.fromEntries(arms.slice(1).map(arm=>[arm,{match:[],grade:[]}]));
  function sampledDifference(sample,arm){
    const easy=sample.filter(row=>row.labels[arm]==='easy');
    const medium=sample.filter(row=>row.labels[arm]==='medium-normal');
    if(!easy.length||!medium.length)return null;
    return [mean(easy,'actualMatch')-mean(medium,'actualMatch'),mean(easy,'actualGrade')-mean(medium,'actualGrade')];
  }
  for(let i=0;i<2000;i++){
    const sample=clusters.flatMap(()=>clusters[Math.floor(random()*clusters.length)]);
    const baseline=sampledDifference(sample,'current');
    if(!baseline)continue;
    for(const arm of arms.slice(1)){
      const next=sampledDifference(sample,arm);
      if(next){
        values[arm].match.push(next[0]-baseline[0]);
        values[arm].grade.push(next[1]-baseline[1]);
      }
    }
  }
  const interval=a=>{
    if(!a.length)return null;
    a.sort((x,y)=>x-y);
    return [a[Math.floor(.025*(a.length-1))],a[Math.ceil(.975*(a.length-1))]];
  };
  return Object.fromEntries(arms.slice(1).map(arm=>[arm,{sources:clusters.length,
    validReplicates:values[arm].match.length,matchGapDelta:interval(values[arm].match),gradeGapDelta:interval(values[arm].grade)}]));
}

export function realizedReview(panel,calendar){
  const {rows,excluded}=historicalCells(panel,calendar);
  const arms=['current',...Object.keys(experimental)];
  const cohorts={
    historicalDescriptive:rows.filter(r=>r.day<=lastTrainingDay),
    postFit:rows.filter(r=>r.day>lastTrainingDay),
    postFitPriorToToday:rows.filter(r=>r.day>lastTrainingDay&&r.day<'2026-12-09'),
  };
  let chronological=null;
  if(panel.some(cell=>Array.isArray(cell[15]))){
    const cutoff='2026-11-18';
    const {fit,sources,trainCells,trainAnswers}=earlierFit(panel,calendar,cutoff);
    const holdout=panel.filter(cell=>cell[10]>=cutoff&&cell[10]<=lastTrainingDay&&!sources.has(cell[2]));
    cohorts.earlierFitHeldOut=historicalCells(holdout,calendar,{fit}).rows;
    chronological={cutoff,trainCells,trainAnswers,excludedEarlierSources:sources.size};
  }
  return {modelTrainingEnds:lastTrainingDay,chronological,excluded,cohorts:Object.fromEntries(Object.entries(cohorts).map(([name,cohort])=>[
    name,{days:[...new Set(cohort.map(r=>r.day))].sort(),cells:cohort.length,answers:total(cohort,'answers'),
      all:Object.fromEntries(arms.map(arm=>[arm,summarize(cohort,arm)])),
      environments:Object.fromEntries(['mixed','latest','powered-cube'].map(env=>[
        env,Object.fromEntries(arms.map(arm=>[arm,summarize(cohort.filter(row=>row.environment===env),arm)])),
      ])),mediumTransitions:mediumTransitions(cohort),mainReview:mainReview(cohort),gapChangeIntervals:bootstrapGap(cohort,arms,name)},
  ]))};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const [panel,calendar]=process.argv.slice(2);
  if(!panel||!calendar)throw Error('Supply the private panel and release calendar');
  const load=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  process.stdout.write(JSON.stringify(realizedReview(load(panel),load(calendar)),null,2)+'\n');
}
