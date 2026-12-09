// Exercise the real worker publication path with a frozen development candidate.
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {buildDailySchedule,createOrderedDailyScheduleEnsurer} from '../../worker/draft-run-daily.mjs';
import {DAILY_ENVIRONMENTS,generateDailyEnvironmentResults} from '../../worker/daily-generation-results.mjs';
import {playerDailyPoolSQL} from '../../worker/draft-run-selection.mjs';
import {loadPlayerDailyContext} from '../../worker/player-daily-model.mjs';
import {classifyDailyContent} from '../../worker/player-daily-content.mjs';
import {selectProgressiveContentSlate} from '../../worker/player-daily-slate.mjs';
import {loadReviewInventory} from './replay.mjs';
import {reviewedCandidate as reviewPolicy} from './difficulty-challengers.mjs';

const slots={easy:'easy','medium-normal':'normal','medium-split':'split',hard:'hard'};
const ms=duration=>Math.round(duration*10)/10;
const digest=(value,length)=>createHash('md5').update(value).digest('hex').slice(0,length);
const source=value=>digest(value,12);

const RECENT_CARDS=`SELECT DISTINCT p.set_id,left(md5(f.trophy_card_id),8) AS card,
 CASE WHEN s.player_selection->>'strategy'='player'
  THEN s.player_selection->'rounds'->(q.ordinality::int-1)->>'served_slot'='easy' ELSE r.band='easy' END AS easy,
 s.environment
 FROM draft_run_schedules s CROSS JOIN LATERAL jsonb_array_elements_text(s.puzzle_ids) WITH ORDINALITY q(id,ordinality)
 JOIN draft_run_verified_puzzles p ON p.puzzle_id=q.id
 JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=q.id AND f.feature_version='stakes-v1'
 LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=q.id AND r.difficulty_version=s.difficulty_version
 WHERE s.day BETWEEN $1::date-6 AND $1::date AND f.trophy_card_id IS NOT NULL`;

function checkRowsSQL(prepared,exclude,candidates){
  const {plan,input,batches}=prepared;
  const pool=playerDailyPoolSQL(input.corpusVersion,plan.environment,batches,exclude);
  const params=[...pool.params,JSON.stringify(candidates.map(({src,set,pick})=>({src,set_id:set,pick})))];
  return {params,text:`WITH requests AS MATERIALIZED (
   SELECT DISTINCT * FROM jsonb_to_recordset($${params.length}::jsonb) AS x(src text,set_id text,pick int)
  ), lookup AS MATERIALIZED (
   SELECT q.src,i.puzzle_id FROM requests q JOIN draft_run_serving_inventory i ON i.set_id=q.set_id
    AND i.pick_number=q.pick AND left(md5(i.source_draft_hash),12)=q.src
   JOIN draft_run_player_daily_batches b ON b.id=ANY($2::bigint[]) AND b.set_id=i.set_id
    AND b.snapshot_id=i.snapshot_id AND b.serving_revision=(SELECT revision FROM draft_run_serving_revision WHERE singleton)
  )
  SELECT lookup.src,live.* FROM lookup CROSS JOIN LATERAL (
   SELECT p.puzzle_id,p.set_id,p.pick_number,p.source_draft_hash,c.slot AS old_slot,c.trophy,c.score,r.findability AS raw,
    left(md5(f.trophy_card_id),8) AS answer_key,
    (SELECT jsonb_agg(jsonb_build_object('name',a.card->>'name','support',a.card->'model_probability',
      'trophy',a.card->>'id'=p.payload->>'historical_pick_id') ORDER BY a.position)
      FROM jsonb_array_elements(p.payload->'candidates') WITH ORDINALITY a(card,position)) AS cards
   ${pool.from} WHERE ${pool.where} AND p.puzzle_id=lookup.puzzle_id COLLATE "default" OFFSET 0
  ) live`};
}

function cardSummary(cards){
  const trophy=cards.find(card=>card.trophy);
  const alternative=cards.filter(card=>!card.trophy).toSorted((a,b)=>Number(b.support)-Number(a.support))[0];
  return {trophy:trophy?.name,alternative:alternative?.name,
    alternativeSupport:alternative&&trophy?ms(100*Number(alternative.support)/Number(trophy.support)):null};
}

function checkChoices(rows,lookup){
  return rows.map(row=>{
    const candidate=lookup.get(`${row.set}:${row.pick}:${row.src}`);
    if(!candidate||Number(candidate.trophy)!==row.t||Number(candidate.score)!==row.s||
      Number(candidate.raw)!==row.raw||(candidate.answer_key??null)!==row.card||
      classifyDailyContent({...row,slot:candidate.old_slot[0]},reviewPolicy)!==row.band)
      throw Error('Frozen candidate failed exact live validation');
    return {...candidate,slot:slots[row.band],requested_slot:slots[row.requested]};
  });
}

export function frozenContentSelector(directory,{sourceRetention=1,onlyEnvironment}={}){
  const begin=performance.now();
  const {catalog,batches}=loadReviewInventory(directory,reviewPolicy,{sourceRetention,environment:onlyEnvironment});
  const stats={coldIndexMs:ms(performance.now()-begin),byEnvironment:{}};
  const selectPlayer=async(query,prepared,exclude)=>{
    const {plan,ctx,input}=prepared;
    const start=performance.now();
    const liveBatches=batches.filter(batch=>batch.environment===plan.environment&&plan.sets.includes(batch.set_id));
    if(prepared.batches.length!==liveBatches.length||liveBatches.some(batch=>!prepared.batches.includes(String(batch.id))))
      throw Error('Frozen inventory does not match prepared prediction batches');
    const sources=new Set((exclude?.sources??[]).map(source));
    const decisions=new Set((exclude?.decisions??[]).map(key=>{
      const colon=key.lastIndexOf(':');
      return source(key.slice(0,colon))+key.slice(colon);
    }));
    const cards=(await query(RECENT_CARDS,[plan.day])).rows;
    const history={sources,decisions,easyAnswers:new Set(),recentAnswers:new Set()};
    for(const row of cards){
      const key=`${row.set_id}:${row.card}`;
      history.recentAnswers.add(key);
      if(row.easy&&row.environment!=='powered-cube')history.easyAnswers.add(key);
    }
    const {groups,reference}=catalog[plan.environment];
    const before=selectProgressiveContentSlate(plan,groups,history,{...reviewPolicy,optimizer:false},0,{reference});
    const after=selectProgressiveContentSlate(plan,groups,history,reviewPolicy,0,{reference});
    if(!after||!before)throw Object.assign(Error('No eligible development Daily'),{status:503});
    const read=checkRowsSQL(prepared,exclude,[...before.rows,...after.rows]);
    const live=(await query(read.text,read.params)).rows;
    const lookup=new Map(live.map(row=>[`${row.set_id}:${row.pick_number}:${row.src}`,row]));
    if(live.length!==lookup.size)throw Error('Ambiguous frozen candidate identity');
    const prior=checkChoices(before.rows,lookup),chosen=checkChoices(after.rows,lookup);
    const current=await loadPlayerDailyContext(query,input);
    if(current.snapshotId!==ctx.snapshotId||current.servingRevision!==ctx.servingRevision||
      current.modelHash!==ctx.modelHash||current.calendarHash!==ctx.calendarHash)
      throw Error('Development serving inputs changed');
    if(new Set(chosen.map(row=>row.source_draft_hash)).size!==8)throw Error('Repeated source in an accepted Daily');
    const displaces=(row,i)=>row.card&&row.card!==before.rows[i].card&&history.recentAnswers.has(`${row.set}:${row.card}`)&&
      !history.recentAnswers.has(`${row.set}:${before.rows[i].card}`);
    if(after.rows.some(displaces))throw Error('D24 introduced a recent answer repeat');
    const swaps=chosen.flatMap((row,i)=>row.puzzle_id===prior[i].puzzle_id?[]:[{
      round:i+1,band:after.rows[i].band,before:cardSummary(prior[i].cards),after:cardSummary(row.cards),
    }]);
    stats.byEnvironment[plan.environment]={selectionMs:ms(performance.now()-start),floated:after.floated,
      capStage:after.capStage,comparison:after.comparison,swaps};
    return chosen;
  };
  return {selectPlayer,stats};
}

const STORED=`SELECT s.environment,s.selection_rule,s.player_selection->>'repeat_tier' AS tier,
 jsonb_array_length(s.puzzle_ids) AS rounds, cardinality(ARRAY(
  SELECT DISTINCT p.source_draft_hash FROM jsonb_array_elements_text(s.puzzle_ids) q(id)
  JOIN draft_run_verified_puzzles p ON p.puzzle_id=q.id)) AS sources
 FROM draft_run_schedules s WHERE day=$1::date ORDER BY environment`;

export async function scheduledReview(query,directory,day,{baseline=false,environment,sourceRetention}={}){
  const onlyEnvironment=environment==='latest'?undefined:environment;
  const {selectPlayer,stats}=baseline?{stats:{}}:frozenContentSelector(directory,{sourceRetention,onlyEnvironment});
  const errors=[];
  const opts={playerEnabled:true,selectPlayer,warn:(_,data)=>errors.push(JSON.parse(data).reason),
    legacySelector:async()=>{throw Error('Unexpected player-selector fallback');}};
  const build=(q,date,env)=>buildDailySchedule(q,date,env,opts);
  const started=performance.now();
  const ensure=createOrderedDailyScheduleEnsurer(build);
  const generate=(use)=>environment?use(query,day,environment).then(r=>[{environment,status:r.created?'created':'already_exists'}]):
    generateDailyEnvironmentResults(day,(date,env)=>use(query,date,env));
  const first=await generate(ensure);
  if(first.some(row=>row.status!=='created'))throw Error(`Expected new development schedules (${errors.join(', ')})`);
  const written=(await query(STORED,[day])).rows;
  const again=await generate(createOrderedDailyScheduleEnsurer((q,date,env)=>buildDailySchedule(q,date,env,{
    playerEnabled:false,legacySelector:async()=>{throw Error('A saved Daily regenerated during rollback');},
  })));
  if(again.some(row=>row.status!=='already_exists')||written.some(row=>Number(row.rounds)!==8||Number(row.sources)!==8))
    throw Error('Stored development Daily did not survive rollback');
  return {day,baseline,workerMs:ms(performance.now()-started),first,again,written,...stats};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [directory,day,mode,environment]=process.argv.slice(2);
  if(!directory||!/^\d{4}-\d{2}-\d{2}$/.test(day)||!['candidate','baseline'].includes(mode)||
    environment&&!DAILY_ENVIRONMENTS.includes(environment))throw Error('Supply private inventory, test day, mode and optional environment');
  const input=createInterface({input:process.stdin,crlfDelay:Infinity})[Symbol.asyncIterator]();
  const query=async(sql,params=[])=>{
    process.stdout.write(JSON.stringify({query:{sql,params}})+'\n');
    const line=await input.next();
    if(line.done)throw Error('Development query transport ended');
    const reply=JSON.parse(line.value);
    if(reply.failed)throw Error(`Development query failed (${reply.reason})`);
    return reply;
  };
  const report=await scheduledReview(query,directory,day,{baseline:mode==='baseline',environment});
  process.stdout.write(JSON.stringify({report})+'\n');
  process.stdin.destroy();
}
