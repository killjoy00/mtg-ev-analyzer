// Drive the actual scheduled builder with a virtual write sink and a read-only
// database. The publication guard is checked natively before a receipt is kept.
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {buildDailySchedule,DAILY_SCHEDULE_SELECT,RECENT_DAILY_DECISIONS} from '../worker/draft-run-daily.mjs';
import {selectPreparedPlayerDaily} from '../worker/player-daily-live.mjs';
import {easyAnswerKey} from '../worker/draft-run-selection.mjs';

const REVISION_SQL='SELECT revision=$1::bigint AS valid FROM draft_run_serving_revision WHERE singleton';
const envs=['mixed','powered-cube','latest'];
const ms=n=>Math.round(n*10)/10;

export async function checkScheduledD24(query,day,{environment,includeOptimized=true}={}){
 const report=[];
 for(const active of includeOptimized?[false,true]:[false]){
  const store=new Map(),generated=new Map(),answers=new Set();
  const reads=new Map();
  let writes=0;
  const adapter=async(sql,params=[])=>{
   const key=params.slice(0,2).join(':');
   if(sql===DAILY_SCHEDULE_SELECT)return {rows:store.has(key)?[store.get(key)]:[]};
   if(sql.startsWith('INSERT INTO draft_run_schedules')){
    const receipt=JSON.parse(params[10]);
    if(receipt?.strategy!=='player')throw Error('Development acceptance fell back from the scheduled player selector');
    const guard=(await query(REVISION_SQL,[params[11]])).rows[0];
    if(!guard?.valid)return {rows:[]};
    const row={corpus_version:params[2],puzzle_ids:JSON.parse(params[3]),
      difficulty_version:params[4],selection_version:params[5],daily_featured_sets:JSON.parse(params[6]),
      scoring_version:params[7],serving_policy_version:params[8],selection_rule:params[9],receipt};
    writes++;
    store.set(key,row);
    return {rows:[{day:params[0]}]};
   }
   const begin=performance.now();
   const rows=(await query(sql,params)).rows;
   const kind=sql.startsWith('WITH d24_targets AS MATERIALIZED')?'d24':sql===RECENT_DAILY_DECISIONS?'history':'worker';
   const stat=reads.get(kind)??{calls:0,ms:0};
   stat.calls++;
   stat.ms+=performance.now()-begin;
   reads.set(kind,stat);
   if(sql===RECENT_DAILY_DECISIONS){
    const staged=[...generated.values()].flat().map(row=>({
     source_draft_hash:row.source_draft_hash,pick_number:row.pick_number,recent_source:true,
    }));
    return {rows:[...rows,...staged]};
   }
   return {rows};
  };
  const options={
   playerEnabled:true,
   selectPlayer:async(q,prepared,exclude)=>{
    const selected=await selectPreparedPlayerDaily(q,prepared,exclude,{
     developmentD24:active,extraRecentEasyAnswers:[...answers],
    });
    generated.set(prepared.plan.environment,selected);
    return selected;
   },
   legacySelector:async()=>{throw Error('Native scheduled selector fell back');},
   warn:()=>{},
  };
  for(const env of environment?[environment]:envs){
   const start=performance.now(),countBefore=writes;
   reads.clear();
   const out=await buildDailySchedule(adapter,day,env,options);
   if(!out.created||writes!==countBefore+1)throw Error('Expected one virtual publication');
   const same=await buildDailySchedule(adapter,day,env,options);
   if(same.created||same.schedule!==out.schedule||writes!==countBefore+1)
    throw Error('Scheduled read did not reuse publication');
   const rows=generated.get(env);
   if(!rows||rows.length!==8||new Set(rows.map(row=>row.source_draft_hash)).size!==8||
     rows.some((row,i)=>row.puzzle_id!==out.schedule.puzzle_ids[i]))
    throw Error('Missing or repeated source draft in the accepted slate');
   const receipt=out.schedule.receipt;
   if((active&&(!receipt.d24||receipt.d24.skipped))||(!active&&receipt.d24))
    throw Error('D24 opt-in and rollback modes disagree with the receipt');
   const sources=[...generated.values()].flat().map(row=>row.source_draft_hash);
   if(sources.length!==new Set(sources).size||receipt.repeat_tier!=='decision_and_source')throw Error('Unexpected repeat fallback');
   for(const row of rows)if(env!=='powered-cube'&&row.slot==='easy'&&row.trophy_card_id)answers.add(easyAnswerKey(row));
   report.push({mode:active?'development-d24':'current',day,environment:env,virtualPublication:true,
    elapsedMs:ms(performance.now()-start),queries:Object.fromEntries([...reads].map(([k,v])=>[k,{calls:v.calls,ms:ms(v.ms)}])),
    slotFallbacks:receipt.rounds.filter(row=>row.slot_fallback).length,receipt:receipt.d24??null});
  }
 }
 return report;
}

async function cli(){
 const [day,mode,environment]=process.argv.slice(2);
 if(!day||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day))throw Error('Supply the scheduled calendar date');
 if(environment&&!envs.includes(environment))throw Error('Unknown Daily environment');
 if(mode==='--rpc'){
  // Each RPC caller must enforce a native read-only transaction. The worker
  // never passes a schedule INSERT to this transport.
  const lines=createInterface({input:process.stdin,crlfDelay:Infinity})[Symbol.asyncIterator]();
  const query=async(sql,params)=>{
   process.stdout.write(JSON.stringify({query:{sql,params}})+'\n');
   const line=await lines.next();
   if(line.done)throw Error('Read-only query transport ended early');
   const reply=JSON.parse(line.value);
   if(reply.failed)throw Error('A development read query failed');
   return reply;
  };
  const report=await checkScheduledD24(query,day,{environment});
  process.stdout.write(JSON.stringify({report})+'\n');
  process.stdin.destroy();
  return;
 }
 if(!process.env.DATABASE_URL)throw Error('Supply the private read-only development DATABASE_URL');
 const {Client}=await import('pg');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:45000});
 await client.connect();
 try{
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const [{transaction_read_only:readOnly}]=(await client.query('SHOW transaction_read_only')).rows;
  if(readOnly!=='on')throw Error('Expected a read-only development transaction');
  const report=await checkScheduledD24((sql,params)=>client.query(sql,params),day,{environment});
  await client.query('ROLLBACK');
  console.log(JSON.stringify(report,null,2));
 }finally{
  await client.end();
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await cli();
