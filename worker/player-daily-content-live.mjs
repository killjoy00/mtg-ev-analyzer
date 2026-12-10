import {gunzipSync} from 'node:zlib';
import {EASY_RULE,SELECTION_FEATURE_VERSION} from '../puzzle-selection.mjs';
import {playerDailyPoolSQL,toPgArray} from './draft-run-selection.mjs';
import {loadPlayerDailyContext} from './player-daily-model.mjs';
import {DAILY_CONTENT_CANDIDATE,classifyDailyContent} from './player-daily-content.mjs';
import {dailyContentGroupKey,selectProgressiveContentSlate} from './player-daily-slate.mjs';

const policy=DAILY_CONTENT_CANDIDATE;
const names={easy:'easy','medium-normal':'normal','medium-split':'split',hard:'hard'};
const json=value=>typeof value==='string'?JSON.parse(value):value;
const bool=value=>value===true||value==='t';
const failure=reason=>Object.assign(Error('Daily content candidate unavailable'),{status:503,playerDailyReason:reason});
const MAX_DECODED_BYTES=24*1024*1024;
export const DAILY_CONTENT_VERSION=policy.name;

export const CONTENT_CACHE_READ=`SELECT d.batch_id::text,b.set_id,d.catalog_key,d.reference,d.candidate_count,
 encode(d.candidates,'base64') AS encoded FROM draft_run_daily_content_cache d
 JOIN draft_run_player_daily_batches b ON b.id=d.batch_id
 WHERE d.batch_id=ANY($1::bigint[]) AND d.policy_version=$2 ORDER BY b.set_id`;

const CONTENT_ANSWER_HISTORY=`SELECT DISTINCT p.set_id,f.trophy_card_id,
 CASE WHEN s.player_selection->>'strategy'='player'
  THEN s.player_selection->'rounds'->(q.ordinality::int-1)->>'served_slot'='easy'
    AND s.player_selection->'rounds'->(q.ordinality::int-1)->>'puzzle_id'=q.id
  ELSE r.band='easy' END AS easy,
 s.environment,s.day>=$1::date-6 AS recent
 FROM draft_run_schedules s CROSS JOIN LATERAL jsonb_array_elements_text(s.puzzle_ids) WITH ORDINALITY q(id,ordinality)
 JOIN draft_run_verified_puzzles p ON p.puzzle_id=q.id
 JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=q.id AND f.feature_version=$2
 LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=q.id AND r.difficulty_version=
   CASE WHEN s.difficulty_version='legacy' THEN 'support-ratio-v1' ELSE s.difficulty_version END
 WHERE s.day BETWEEN $1::date-$3::int AND $1::date AND f.trophy_card_id IS NOT NULL`;

export function decodeContentBatch({encoded,set_id:set,candidate_count},groups){
  const rows=JSON.parse(gunzipSync(Buffer.from(encoded,'base64'),{maxOutputLength:MAX_DECODED_BYTES}));
  if(!Array.isArray(rows)||rows.length!==Number(candidate_count))throw failure('content_cache_invalid');
  const cube=set==='powered-cube';
  for(const [id,src,card,round,slot,t,s,raw,margin,off,credible,clear,tag] of rows){
    const row={id,src,card,round,slot,t,s,raw,margin,off,credible,clear,tag,set,pick:round+Number(cube)};
    const band=classifyDailyContent(row,policy);
    if(!id||!src||!Number.isInteger(round)||round<1||round>8||
      ![t,s,raw].every(value=>Number.isFinite(value)&&value>=0&&value<=1)||s<t||!band)
      throw failure('content_cache_invalid');
    const key=dailyContentGroupKey(set,round,band);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(row);
  }
}

export async function prepareContentDaily(query,prepared){
  const cached=(await query(CONTENT_CACHE_READ,[toPgArray(prepared.batches),policy.name])).rows;
  const sets=new Set(prepared.plan.sets);
  if(cached.length!==sets.size||cached.some(row=>!sets.delete(row.set_id))||
    new Set(cached.map(row=>row.catalog_key)).size!==1)throw failure('content_cache_missing');
  const groups=new Map();
  for(const row of cached)decodeContentBatch(row,groups);
  const reference=json(cached[0].reference);
  if(!reference?.byBand||!reference?.medium)throw failure('content_cache_invalid');
  const history={easyAnswers:new Set(),recentAnswers:new Set()};
  for(const row of (await query(CONTENT_ANSWER_HISTORY,[prepared.plan.day,SELECTION_FEATURE_VERSION,EASY_RULE.answer_repeat_days-1])).rows){
    const key=`${row.set_id}:${row.trophy_card_id}`;
    if(bool(row.recent))history.recentAnswers.add(key);
    if(bool(row.easy)&&row.environment!=='powered-cube')history.easyAnswers.add(key);
  }
  return {groups,reference,history};
}

export async function selectContentDaily(query,prepared,content,exclude){
  const {ctx,input,plan,batches}=prepared;
  const history={...content.history,sources:new Set(exclude?.sources),decisions:new Set(exclude?.decisions)};
  const chosen=selectProgressiveContentSlate(plan,content.groups,history,policy,0,{reference:content.reference});
  if(!chosen)throw failure('content_candidate_shortage');
  const pool=playerDailyPoolSQL(input.corpusVersion,plan.environment,batches,exclude);
  pool.params.push(toPgArray(chosen.rows.map(row=>row.id)));
  const data=(await query(`WITH chosen AS MATERIALIZED (SELECT unnest($${pool.params.length}::text[]) puzzle_id)
   SELECT live.* FROM chosen z CROSS JOIN LATERAL (
    SELECT p.puzzle_id,p.set_id,p.source_draft_hash,p.pick_number,c.slot,c.trophy,c.score,r.findability AS raw,
     f.trophy_card_id,round(f.trophy_strength_margin*100)::float8/100 AS margin,
     f.trophy_off_colour AS off,f.credible_count AS credible,
     coalesce(r.target_support_ratio>=${EASY_RULE.min_trophy_support_ratio} AND f.trophy_strength_margin>=${EASY_RULE.min_strength_margin}
       AND (c.round<${EASY_RULE.colour_fit_from_pick} OR f.trophy_off_colour IS FALSE),false) AS clear
    ${pool.from} WHERE ${pool.where} AND p.puzzle_id=z.puzzle_id OFFSET 0
   ) live`,pool.params)).rows;
  const byId=new Map(data.map(row=>[row.puzzle_id,row]));
  if(data.length!==8||new Set(chosen.rows.map(row=>row.src)).size!==8)throw failure('content_choice_ineligible');
  const rows=chosen.rows.map(row=>{
    const live=byId.get(row.id);
    if(!live||live.set_id!==row.set||live.source_draft_hash!==row.src||Number(live.pick_number)!==row.pick||
      Number(live.trophy)!==row.t||Number(live.score)!==row.s||Number(live.raw)!==row.raw||live.slot[0]!==row.slot||
      (live.trophy_card_id??null)!==row.card||(live.margin==null?null:Number(live.margin))!==row.margin||
      (live.off==null?null:bool(live.off))!==row.off||
      (live.credible==null?null:Number(live.credible))!==row.credible||bool(live.clear)!==row.clear)
      throw failure('content_choice_ineligible');
    return {...live,slot:names[row.band],requested_slot:names[row.requested]};
  });
  const current=await loadPlayerDailyContext(query,input);
  if(current.snapshotId!==ctx.snapshotId||current.servingRevision!==ctx.servingRevision||
    current.modelHash!==ctx.modelHash||current.calendarHash!==ctx.calendarHash)throw failure('serving_inputs_changed');
  const {accepted,evaluations,before,after}=chosen.comparison;
  Object.defineProperty(rows,'content',{value:{version:policy.name,cap_stage:chosen.capStage,floated:chosen.floated,
    cap_relaxed:chosen.capRelaxed,cap_emergency:chosen.capEmergency,
    accepted,evaluations,starting_balance:before.balance,ending_balance:after.balance}});
  return rows;
}
