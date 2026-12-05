// Replay the actual Daily selector against a fixed, read-only inventory.
// The adapter implements only the queries used by selectDatabaseRun. It
// changes the draw inside a pool while retaining its eligibility and ordering.
import fs from 'node:fs';
import readline from 'node:readline';
import {createGunzip} from 'node:zlib';
import {selectDatabaseRun, decisionKey, RECENT_EASY_ANSWERS} from '../worker/draft-run-selection.mjs';
import {dailyRepeatExclusion, dailyRepeatTiers, DAILY_REPEAT_WINDOW_DAYS} from '../worker/draft-run-daily.mjs';
import {DRAFT_RUN_SELECTION_VERSION, runDifficultyBands} from '../draft-run-policy.mjs';
import {V7_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {seededRandom} from '../gameplay.mjs';
import {EASY_RULE, STAKES_RULE} from '../puzzle-selection.mjs';

const approaches=['neutral','offer','skill','combined'];
const weight=(row,arm)=>(arm==='offer'||arm==='combined'?row.offer_weight:1)
  *(arm==='skill'||arm==='combined'?row.skill_weight:1);
const by=(map,key)=>{if(!map.has(key))map.set(key,[]);return map.get(key);};
const add=(map,key,n=1)=>map.set(key,(map.get(key)||0)+n);
const diskArray=value=>JSON.parse('['+value.slice(1,-1)+']');
const cell=(set,pick,slot)=>[set,pick,slot].join('|');
const bookId=(s,p)=>s+':'+p;
const orderById=(a,b)=>a.puzzle_id<b.puzzle_id?-1:a.puzzle_id>b.puzzle_id?1:0;
const dayAt=(day,offset)=>new Date(Date.parse(day)+offset*86400000).toISOString().slice(0,10);
const isGate=row=>row.feature&&(row.pick_number<STAKES_RULE.deck_gate_from_pick||row.deck===true)
  &&(row.pick_number<STAKES_RULE.no_land_answer_from_pick||row.land===false);
const isClear=row=>row.band==='easy'&&row.ratio>=EASY_RULE.min_trophy_support_ratio
  &&row.margin!=null&&row.margin>=EASY_RULE.min_strength_margin
  &&(row.pick_number<EASY_RULE.colour_fit_from_pick||row.off_colour===false);

export function draw(rows,ticket,arm) {
  if(!rows.length)return null;
  const weights=rows.map(row=>weight(row,arm));
  // Preserve the floor-offset boundary exactly for the current neutral policy.
  if(weights.every(w=>w===1))return rows[Math.floor(ticket*rows.length)];
  let left=ticket*weights.reduce((sum,w)=>sum+w,0);
  for(const [i,w] of weights.entries()) {
    left-=w;
    if(left<0)return rows[i];
  }
  return rows.at(-1);
}

function inventory(rows) {
  const bySource=new Map(),byPick=new Map(),bySet=new Map(),counts=new Map(),byDecision=new Map();
  for(const row of rows) {
    const source=row.source_draft_hash,id=decisionKey(row);
    by(bySource,source).push(row);
    by(byPick,bookId(row.set_id,row.pick_number)).push(row);
    by(bySet,row.set_id).push(row);
    add(counts,cell(row.set_id,row.pick_number,row.slot));
    by(byDecision,id).push(row);
  }
  for(const pool of byPick.values())pool.sort(orderById);
  return {bySource,byPick,bySet,counts,byDecision};
}

function exclusions(sql,params) {
  return {
    sources:new Set([...sql.matchAll(/p\.source_draft_hash<>ALL\(\$(\d+)::text\[\]\)/g)]
      .flatMap(match=>diskArray(params[Number(match[1])-1]))),
    decisions:new Set([...sql.matchAll(/\(p\.source_draft_hash\|\|':'\|\|p\.pick_number\)<>ALL\(\$(\d+)::text\[\]\)/g)]
      .flatMap(match=>diskArray(params[Number(match[1])-1]))),
  };
}
const omitted=(row,exclude)=>exclude.sources.has(row.source_draft_hash)||exclude.decisions.has(decisionKey(row));

function groupRows(data,sets,exclude) {
  const counts=new Map([...data.counts].filter(([k])=>sets.has(k.split('|')[0])));
  for(const h of exclude.sources)for(const row of data.bySource.get(h)||[]) {
    if(sets.has(row.set_id))add(counts,cell(row.set_id,row.pick_number,row.slot),-1);
  }
  for(const id of exclude.decisions)for(const row of data.byDecision.get(id)||[]) {
    if(sets.has(row.set_id)&&!exclude.sources.has(row.source_draft_hash))add(counts,cell(row.set_id,row.pick_number,row.slot),-1);
  }
  return [...counts].filter(([,n])=>n>0).map(([key,n])=>{
    const [set_id,pick,band]=key.split('|');
    return {set_id,pick_number:Number(pick),band,n};
  });
}

function requestedSlot(sql) {
  if(sql.includes("r.band='medium' AND r.rating<="))return 'medium-split';
  if(sql.includes("r.band='medium' AND (r.rating>"))return 'medium-normal';
  if(sql.includes("r.band='hard'"))return 'hard';
  if(sql.includes("r.band='easy'"))return 'easy';
  throw Error('Unrecognized round slot in selector query.');
}

function queryAdapter(data,sets,history,arm,stats) {
  return async (sql,params)=>{
    if(sql.startsWith('SELECT p.set_id,p.release_date'))return {rows:sets};
    if(sql===RECENT_EASY_ANSWERS) {
      const [end,days]=params,start=dayAt(end,-days);
      return {rows:history.filter(row=>row.day>=start&&row.day<=end&&
        (row.environment==='mixed'||row.environment==='latest')&&row.band==='easy'&&row.trophy_card_id)};
    }
    if(sql.startsWith('SELECT p.set_id,count(*)')) {
      return {rows:diskArray(params[2]).map(set_id=>{
        const rows=(data.bySet.get(set_id)||[]).filter(row=>row.pick_number<=8);
        return {set_id,total:rows.length,scored:rows.filter(row=>row.feature).length,
          clear_easy:rows.filter(row=>row.off_colour!=null&&row.strength_version).length};
      })};
    }
    if(sql.startsWith('SELECT p.set_id,p.pick_number,CASE')) {
      const selected=sql.match(/p\.set_id=ANY\(\$(\d+)::text\[\]\)/);
      if(!selected)throw Error('Daily set plan missing from inventory query.');
      return {rows:groupRows(data,new Set(diskArray(params[Number(selected[1])-1])),exclusions(sql,params))};
    }
    const gated=sql.startsWith('WITH eligible AS MATERIALIZED');
    if(!gated&&!sql.startsWith('WITH chosen AS ('))throw Error('Unrecognized query in Daily research adapter.');
    const setParam=sql.match(/p\.set_id=\$(\d+)/);
    if(!setParam)throw Error('Round set missing from selector query.');
    const setId=params[Number(setParam[1])-1],roundSlot=requestedSlot(sql),exclude=exclusions(sql,params);
    let pool=[];
    for(let pick=params[1];pick<=params[2];pick++)pool.push(...(data.byPick.get(bookId(setId,pick))||[]));
    if(params[1]!==params[2])pool.sort(orderById);
    pool=pool.filter(row=>row.slot===roundSlot&&!omitted(row,exclude));
    if(gated) {
      pool=pool.filter(isGate);
      const clear=sql.includes('f.trophy_strength_margin>=');
      const recent=sql.includes("p.set_id||':'||coalesce(f.trophy_card_id,'')");
      const excludedAnswers=recent?new Set(diskArray(params.at(-2))):null;
      if(clear)pool=pool.filter(row=>isClear(row)&&(!excludedAnswers||
        !excludedAnswers.has(bookId(row.set_id,row.trophy_card_id||''))));
      const chosen=draw(pool,params.at(-1),arm);
      if(!chosen){stats.empty_gated_attempts++;return {rows:[]};}
      stats[clear?'clear_rounds':'gated_rounds']++;
      stats.available+=pool.length;
      return {rows:data.bySource.get(chosen.source_draft_hash).map(row=>metadata(row,chosen.puzzle_id))};
    }
    if(!pool.length)return {rows:[]};
    // The original SQL receives an integer offset, so keep exactly its neutral
    // selection. A weighted fallback needs the original fractional draw,
    // which the band SQL does not receive. Leave all fallback draws neutral.
    const chosen=pool[params.at(-1)];
    if(!chosen)throw Error('Group count and candidate pool disagree.');
    stats.band_draws++;
    stats.available+=pool.length;
    return {rows:data.bySource.get(chosen.source_draft_hash).map(row=>metadata(row,chosen.puzzle_id))};
  };
}

function metadata(row,selected_id) {
  return {...row,selected_id,difficulty_version:V7_DIFFICULTY_VERSION};
}

function scoreCounter() {
  return {n:0,skillN:0,find:0,expected:0,low:0,severe:0,
    strong:0,ordinary:0,gap:0,mapB:0,ordinaryFind:0,ordinaryLow:0,ordinarySevere:0,
    opportunity:[[0,0,0,0,0,0],[0,0,0,0,0,0]]};
}

function scoreRow(stats,row) {
  stats.n++;stats.find+=row.findability;stats.expected+=row.expected;
  stats.low+=row.under50;stats.severe+=row.under25;
  for(const [i,metric] of (row.opportunity||[]).entries())if(metric) {
    const sum=stats.opportunity[i];
    sum[0]++;for(const [j,x] of metric.entries())sum[j+1]+=x;
  }
  if(row.skill) {
    stats.skillN++;
    stats.strong+=row.skill.strong;stats.ordinary+=row.skill.ordinary;
    stats.gap+=row.skill.gap;stats.mapB+=row.skill.gap_map_b;
    stats.ordinaryFind+=row.skill.ordinary_trophy_probability;
    stats.ordinaryLow+=row.skill.under_50[1];stats.ordinarySevere+=row.skill.under_25[1];
  }
}

function scored(stats) {
  const {n,skillN}=stats;
  return {n,skill_n:skillN,findability:n?stats.find/n:null,strong_expected:n?stats.expected/n:null,
    strong_under_50:n?stats.low/n:null,strong_under_25:n?stats.severe/n:null,
    strong_on_matched:skillN?stats.strong/skillN:null,ordinary_expected:skillN?stats.ordinary/skillN:null,
    ordinary_trophy_probability:skillN?stats.ordinaryFind/skillN:null,
    ordinary_under_50:skillN?stats.ordinaryLow/skillN:null,ordinary_under_25:skillN?stats.ordinarySevere/skillN:null,
    gap:skillN?stats.gap/skillN:null,gap_map_b:skillN?stats.mapB/skillN:null,
    opportunity:stats.opportunity.map(([seen,...sum])=>({n:seen,
      mean_strength:seen?sum[0]/seen:null,mean_percentile:seen?sum[1]/seen:null,
      tails:seen?sum.slice(2).map(x=>x/seen):null}))};
}

function concentration(counts) {
  const sorted=[...counts.values()].sort((a,b)=>b-a),total=sorted.reduce((a,b)=>a+b,0);
  return {unique:counts.size,top10_share:total?sorted.slice(0,10).reduce((a,b)=>a+b,0)/total:null,
    effective_count:total?Math.exp(-sorted.reduce((a,b)=>a+(b/total)*Math.log(b/total),0)):0};
}

function atLeastTwo(p) {
  let p0=1,p1=0;
  for(const x of p){p1=p1*(1-x)+p0*x;p0*=1-x;}
  return 1-p0-p1;
}

async function simulate(data,meta,arm,start,days) {
  const history=meta.history.filter(row=>row.day<start),states={},attempts={},
    statesBySlot={},statesByPick={},statesByFormat={},risk={},trace={mixed:[],latest:[]};
  for(const e of ['mixed','latest']){
    states[e]=scoreCounter();statesBySlot[e]=new Map();statesByPick[e]=new Map();statesByFormat[e]=new Map();
    attempts[e]={gated_rounds:0,clear_rounds:0,band_draws:0,empty_gated_attempts:0,available:0};
    risk[e]={runs:0,failed:0,round_fallbacks:0,repeat_tiers:{},
      strong_two_under50:0,ordinary_two_under50:0,complete_dual_runs:0,
      strong_run_score:0,ordinary_run_score:0,answers:new Map(),offers:new Map()};
  }
  const countsFor=(map,key)=>{if(!map.has(key))map.set(key,scoreCounter());return map.get(key);};
  for(let i=0;i<days;i++){
    const day=dayAt(start,i);
    let mainScheduled=false;
    // In production Latest waits for Main before it reads today's history.
    for(const environment of ['mixed','latest']){
      if(environment==='latest'&&!mainScheduled){risk.latest.failed++;continue;}
      const report={},r=risk[environment],counter=states[environment];
      const seed=`daily:${environment}:${day}:${meta.parent}:${DRAFT_RUN_SELECTION_VERSION}`;
      const prevent=dailyRepeatExclusion(history.filter(x=>x.day>=dayAt(day,1-DAILY_REPEAT_WINDOW_DAYS.decision))
        .map(x=>({...x,recent_source:x.day>=dayAt(day,1-DAILY_REPEAT_WINDOW_DAYS.source)})));
      let rows=null,tier=null;
      for(const attempt of dailyRepeatTiers(prevent)){
        try {
          const current={gated_rounds:0,clear_rounds:0,band_draws:0,empty_gated_attempts:0,available:0};
          const query=queryAdapter(data,meta.sets,history,arm,current);
          rows=await selectDatabaseRun(query,meta.parent,seed,environment,{daily:true,day,exclude:attempt.exclude,report});
          for(const [key,value] of Object.entries(current))attempts[environment][key]+=value;
          tier=attempt.tier;
          break;
        } catch(e) {if(e.status!==503)throw e;}
      }
      if(!rows){r.failed++;continue;}
      if(environment==='mixed')mainScheduled=true;
      r.repeat_tiers[tier]=(r.repeat_tiers[tier]||0)+1;
      r.runs++;
      const wanted=runDifficultyBands(seededRandom(seed),DRAFT_RUN_SELECTION_VERSION,V7_DIFFICULTY_VERSION);
      const daily=scoreCounter();
      for(const [round,row] of rows.entries()){
        scoreRow(counter,row);
        scoreRow(daily,row);
        scoreRow(countsFor(statesBySlot[environment],row.slot),row);
        scoreRow(countsFor(statesByPick[environment],row.pick_number),row);
        scoreRow(countsFor(statesByFormat[environment],`${row.set_id}/${row.event}`),row);
        if(wanted[round]!==row.slot)r.round_fallbacks++;
        add(r.answers,bookId(row.set_id,row.answer));
        for(const name of row.offered)add(r.offers,bookId(row.set_id,name));
        history.push({day,environment,source_draft_hash:row.source_draft_hash,pick_number:row.pick_number,
          set_id:row.set_id,band:row.band,trophy_card_id:row.trophy_card_id});
      }
      r.strong_two_under50+=atLeastTwo(rows.map(row=>row.under50));
      r.strong_run_score+=rows.reduce((sum,row)=>sum+row.expected,0);
      const dayScores=scored(daily);
      trace[environment].push({day,expected:dayScores.strong_expected,findability:dayScores.findability,
        under50:dayScores.strong_under_50,opportunity:dayScores.opportunity.map(x=>x.tails?.[0]??null),
        gap:dayScores.gap,skill_n:dayScores.skill_n});
      if(rows.every(row=>row.skill)){
        r.complete_dual_runs++;
        r.ordinary_two_under50+=atLeastTwo(rows.map(row=>row.skill.under_50[1]));
        r.ordinary_run_score+=rows.reduce((sum,row)=>sum+row.skill.ordinary,0);
      }
    }
  }
  return Object.fromEntries(['mixed','latest'].map(e=>{
    const r=risk[e],{answers,offers,...counts}=r;
    const breakdown=map=>Object.fromEntries([...map].map(([key,value])=>[key,scored(value)]));
    return [e,{...counts,...scored(states[e]),puzzle_draws:attempts[e],
      strong_run_score:r.runs?r.strong_run_score/r.runs:null,
      strong_two_under50:r.runs?r.strong_two_under50/r.runs:null,
      ordinary_run_score:r.complete_dual_runs?r.ordinary_run_score/r.complete_dual_runs:null,
      ordinary_two_under50:r.complete_dual_runs?r.ordinary_two_under50/r.complete_dual_runs:null,
      answer_diversity:concentration(answers),offer_diversity:concentration(offers),
      by_slot:breakdown(statesBySlot[e]),by_pick:breakdown(statesByPick[e]),by_format:breakdown(statesByFormat[e]),
      trace:trace[e]}];
  }));
}

async function main() {
  const [file,out,start='2026-12-05',count='360',requested]=process.argv.slice(2);
  if(!file||!out)throw Error('Usage: node scripts/simulate-v7-selection-study.mjs inventory.jsonl.gz results.json [start] [days] [arms]');
  const selectedApproaches=requested?requested.split(','):approaches;
  if(!selectedApproaches.every(arm=>approaches.includes(arm)))throw Error('Unknown selection research arm.');
  const started=performance.now();
  const lines=readline.createInterface({input:fs.createReadStream(file).pipe(createGunzip()),crlfDelay:Infinity});
  let meta;const rows=[];
  for await(const line of lines){if(!meta)meta=JSON.parse(line);else rows.push(JSON.parse(line));}
  const data=inventory(rows),results={};
  for(const arm of selectedApproaches)results[arm]=await simulate(data,meta,arm,start,Number(count));
  const eligible=scoreCounter(),gated=scoreCounter();
  for(const row of rows){scoreRow(eligible,row);if(isGate(row))scoreRow(gated,row);}
  fs.writeFileSync(out,JSON.stringify({start,days:Number(count),seconds:(performance.now()-started)/1000,
    eligible:scored(eligible),gated:scored(gated),results},null,2)+'\n');
}

if(process.argv[1]?.endsWith('simulate-v7-selection-study.mjs'))await main();
