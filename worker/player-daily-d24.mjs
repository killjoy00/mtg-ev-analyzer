import {playerDailyInventoryCountsSQL,easyAnswerKey} from './draft-run-selection.mjs';
import {EASY_RULE,SELECTION_FEATURE_VERSION} from '../puzzle-selection.mjs';
import {seededRandom} from '../gameplay.mjs';
import {dailyOptimizerReference,optimizeOriginalDailySlate} from './player-daily-optimize.mjs';

export const NATIVE_D24_VERSION='d24-native-bounded-v1';
const OPTIONS_PER_ROUND=32;
const bands={easy:'easy',normal:'medium-normal',split:'medium-split',hard:'hard'};
const numeric=value=>value!==null&&value!==''&&Number.isFinite(Number(value));
const validEstimate=row=>numeric(row.trophy)&&numeric(row.score)&&Number(row.trophy)>=0&&
  Number(row.score)>=Number(row.trophy)&&Number(row.score)<=1;

export function d24PrefetchSQL(prepared,initial,exclude){
  const {batches,input,plan}=prepared;
  const {where,params}=playerDailyInventoryCountsSQL(batches,exclude);
  params.push(JSON.stringify(initial.map((row,i)=>({
    round:i+1,set_id:row.set_id,pick:Number(row.pick_number),slot:row.slot,exclude_id:row.puzzle_id,
  }))),input.difficultyVersion,SELECTION_FEATURE_VERSION,plan.seed);
  const [targets,difficulty,feature,seed]=params.slice(-4).map((_,i)=>'$'+(params.length-3+i));
  const text=`WITH d24_targets AS MATERIALIZED (
   SELECT * FROM jsonb_to_recordset(${targets}::jsonb)
   AS x(round int,set_id text,pick int,slot text,exclude_id text)
  )
  SELECT target.round,sample.* FROM d24_targets target CROSS JOIN LATERAL (
   WITH candidates AS MATERIALIZED (
    SELECT p.puzzle_id,p.set_id,p.source_draft_hash,p.pick_number,c.slot,c.trophy,c.score
    FROM draft_run_player_daily_batches b
    CROSS JOIN LATERAL (
     SELECT c.puzzle_id,c.round,c.slot,c.trophy,c.score
     FROM draft_run_player_daily_predictions c
     WHERE c.batch_id=b.id AND c.round=target.round AND c.slot=target.slot OFFSET 0
    ) c
    CROSS JOIN LATERAL (
     SELECT i.puzzle_id,i.set_id,i.source_draft_hash,i.pick_number
     FROM draft_run_serving_inventory i
     WHERE i.snapshot_id=b.snapshot_id AND i.puzzle_id=c.puzzle_id COLLATE "C"
       AND i.set_id=b.set_id AND i.pick_number=target.pick OFFSET 0
    ) p
    WHERE ${where} AND b.set_id=target.set_id AND p.puzzle_id<>target.exclude_id COLLATE "C"
    ORDER BY md5(p.puzzle_id||${seed}::text),p.puzzle_id COLLATE "C"
    LIMIT ${OPTIONS_PER_ROUND}
   )
   SELECT p.*,f.trophy_card_id,
    coalesce(r.target_support_ratio>=${EASY_RULE.min_trophy_support_ratio}
      AND f.trophy_strength_margin>=${EASY_RULE.min_strength_margin}
      AND (p.pick_number<${EASY_RULE.colour_fit_from_pick} OR f.trophy_off_colour IS FALSE),false) AS clear_easy
   FROM candidates p
   JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id COLLATE "default" AND r.difficulty_version=${difficulty}
   LEFT JOIN draft_run_puzzle_selection_features f
     ON f.puzzle_id=p.puzzle_id COLLATE "default" AND f.feature_version=${feature}
   ORDER BY p.puzzle_id COLLATE "C"
  ) sample ORDER BY target.round,sample.puzzle_id COLLATE "C"`;
  return {text,values:params};
}

export async function optimizeNativeDaily(query,prepared,initial,exclude,{recentEasy,clearEasyEnabled,reference}={}){
  const sql=d24PrefetchSQL(prepared,initial,exclude);
  const prefetched=(await query(sql.text,sql.values)).rows;
  const groups=new Map(initial.map((_,i)=>[i+1,[]]));
  const adapt=(row,round,requested_slot)=>({...row,round,requested_slot,band:bands[row.slot],
    requested:bands[requested_slot],src:row.source_draft_hash,card:row.trophy_card_id,set:row.set_id,
    t:Number(row.trophy),s:Number(row.score)});
  for(const candidate of prefetched){
    const round=Number(candidate.round),baseline=initial[round-1];
    if(!baseline||!candidate.puzzle_id||!candidate.source_draft_hash||!validEstimate(candidate)||
      candidate.set_id!==baseline.set_id||Number(candidate.pick_number)!==Number(baseline.pick_number)||
      candidate.slot!==baseline.slot||groups.get(round).length>=OPTIONS_PER_ROUND)
      throw Object.assign(Error('Invalid D24 candidate batch'),{playerDailyReason:'d24_invalid_prefetch'});
    groups.get(round).push(adapt(candidate,round,baseline.requested_slot));
  }
  const rows=initial.map((row,i)=>adapt({...row,clear_easy:Number(row.preference)>0},i+1,row.requested_slot));
  const anchor=reference??dailyOptimizerReference(rows.map(row=>({band:row.band,rows:[row,...groups.get(row.round)]})));
  const random=seededRandom(prepared.plan.seed+':d24-native');
  const result=optimizeOriginalDailySlate(rows,{reference:anchor,random,poolFor:(row,others)=>{
    const used=new Set(others.map(other=>other.src));
    let pool=groups.get(row.round).filter(candidate=>!used.has(candidate.src)&&candidate.src!==row.src);
    if(clearEasyEnabled&&row.slot==='easy'){
      const answers=new Set(recentEasy);
      for(const other of others)if(other.slot==='easy'&&other.trophy_card_id)answers.add(easyAnswerKey(other));
      const preference=candidate=>candidate.clear_easy&&candidate.trophy_card_id
        ?answers.has(easyAnswerKey(candidate))?1:2
        :0;
      const minimum=preference(row);
      pool=pool.filter(candidate=>preference(candidate)>=minimum);
      const best=pool.reduce((value,candidate)=>Math.max(value,preference(candidate)),minimum);
      pool=pool.filter(candidate=>preference(candidate)===best);
    }
    return {pool,band:row.band,size:pool.length};
  }});
  return {rows:result.rows,receipt:{...result.receipt,strategy:NATIVE_D24_VERSION,prefetched:prefetched.length}};
}
