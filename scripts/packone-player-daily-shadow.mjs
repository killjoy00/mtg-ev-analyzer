#!/usr/bin/env node
// #1986 read-only uncapped acceptance using the actual cached serving path.
// Precompute the target day first in development. This does not publish.
import {Client} from 'pg';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {DAILY_REPEAT_WINDOW_DAYS,RECENT_DAILY_DECISIONS,dailyRepeatExclusion,selectDailyWithoutRepeats} from '../worker/draft-run-daily.mjs';
import {preparePlayerDaily,selectPreparedPlayerDaily,playerDailyReceipt} from '../worker/player-daily-live.mjs';
import {decisionKey,easyAnswerKey} from '../worker/draft-run-selection.mjs';
if(!process.env.DATABASE_URL||!process.argv[2])throw Error('Private read-only DATABASE_URL and scheduled day required');
const day=process.argv[2],client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:55000});
await client.connect();
try{
 const query=(...args)=>client.query(...args);
 await query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 if((await query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');
 const recent=(await query(RECENT_DAILY_DECISIONS,[day,DAILY_REPEAT_WINDOW_DAYS.decision-1,DAILY_REPEAT_WINDOW_DAYS.source-1])).rows;
 const history=dailyRepeatExclusion(recent),sources=new Set(history.sources),decisions=new Set(history.decisions),easy=new Set,servedSources=new Set,reports=[];
 for(const environment of ['mixed','powered-cube','latest']){
  const start=Date.now(),prepared=await preparePlayerDaily(query,{day,environment,corpusVersion:DRAFT_RUN_CORPUS_VERSION,difficultyVersion:DRAFT_RUN_DIFFICULTY_VERSION,servingPolicyVersion:SERVING_POLICY_VERSION});
  let tier;
  const chosen=await selectDailyWithoutRepeats((exclude,t)=>{tier=t;return selectPreparedPlayerDaily(query,prepared,exclude,{extraRecentEasyAnswers:[...easy]});},{sources:[...sources],decisions:[...decisions]},{environment,day});
  const receipt=playerDailyReceipt(prepared,chosen,tier),composition={easy:0,normal:0,split:0,hard:0};
  for(const row of chosen){sources.add(row.source_draft_hash);servedSources.add(row.source_draft_hash);decisions.add(decisionKey(row));composition[row.slot]++;if(environment!=='powered-cube'&&row.slot==='easy'&&row.trophy_card_id)easy.add(easyAnswerKey(row));}
  reports.push({environment,day,elapsedMs:Date.now()-start,composition,repeatTier:tier,fallbacks:receipt.rounds.filter(r=>r.slot_fallback).length,sets:chosen.map(r=>r.set_id),snapshot:receipt.snapshot_id,revision:receipt.serving_revision,rounds:receipt.rounds.map(({puzzle_id,...r})=>r)});
 }
 await query('ROLLBACK');
 console.log(JSON.stringify({day,crossEnvironmentUniqueSources:servedSources.size,reports},null,2));
}finally{await client.end();}
