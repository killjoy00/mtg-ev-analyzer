// #1986 gated Daily-only selector. Cheap indexed label reads, never scoring.
import {loadLiveSetMetadata,playerDailyPoolSQL,playerDailyInventoryCountsSQL,RECENT_EASY_ANSWERS,easyAnswerKey,toPgArray} from './draft-run-selection.mjs';
import {planPlayerDaily} from './player-daily-shadow.mjs';
import {loadPlayerDailyContext,playerDailySeed,playerDailyBatchParams,PLAYER_DAILY_BATCH_MATCH,PLAYER_DAILY_BATCH_COMPLETENESS} from './player-daily-model.mjs';
import {requiredSetRounds} from '../draft-run-policy.mjs';
import {SLOT_FALLBACKS} from '../draft-run-difficulty.mjs';
import {seededRandom} from '../gameplay.mjs';
import {EASY_RULE,SELECTION_FEATURE_VERSION} from '../puzzle-selection.mjs';
import {NATIVE_D24_VERSION,optimizeNativeDaily} from './player-daily-d24.mjs';

const bands={easy:'easy',normal:'medium-normal',split:'medium-split',hard:'hard'};
const slots=Object.fromEntries(Object.entries(bands).map(([a,b])=>[b,a]));
const unavailable=(reason)=>Object.assign(Error('Player Daily unavailable: '+reason),{status:503,playerDailyReason:reason});
const probability=v=>v!=null&&v!==''&&Number.isFinite(Number(v))&&Number(v)>=0&&Number(v)<=1;
const d24Skip=skipped=>({strategy:NATIVE_D24_VERSION,skipped});
export async function preparePlayerDaily(query,{day,environment,corpusVersion,difficultyVersion,servingPolicyVersion}){
 const input={day,corpusVersion,difficultyVersion,servingPolicyVersion};
 const ctx=await loadPlayerDailyContext(query,input);
 const metadata=await loadLiveSetMetadata(query,corpusVersion);
 if(metadata.some(s=>s.regular_run&&(!s.release_date||ctx.setReleaseDates[s.set_id]!==s.release_date)))
  throw unavailable('release_metadata');
 const plan=planPlayerDaily({metadata,day,environment,seed:playerDailySeed(day,environment,corpusVersion)});
 const batches=[];
 for(const setId of new Set(plan.sets)){
  const row=(await query(`SELECT id::text,row_count,model_version,policy_version,${PLAYER_DAILY_BATCH_COMPLETENESS} FROM draft_run_player_daily_batches b
    WHERE ${PLAYER_DAILY_BATCH_MATCH} AND completed_at IS NOT NULL`,playerDailyBatchParams(ctx,environment,setId))).rows[0];
  if(!row||!/^\d+$/.test(String(row.id))||row.model_version!==ctx.modelVersion||row.policy_version!==ctx.policyVersion)
    throw unavailable('prediction_batch_missing');
  if(Number(row.row_count)<=0)throw unavailable('prediction_batch_empty');
  if(Number(row.stored_count)!==Number(row.row_count)||Number(row.round_count)<1)throw unavailable('prediction_batch_incomplete');
  batches.push(String(row.id));
 }
 return {ctx,input,plan,batches};
}

export async function selectPreparedPlayerDaily(query,prepared,exclude,{clearEasyEnabled=process.env.PACK1_DAILY_CLEAR_EASY!=='off',extraRecentEasyAnswers=[],developmentD24=false}={}){
 const {ctx,input,plan,batches}=prepared,{environment,day}=plan,cube=environment==='powered-cube';
 const random=seededRandom(plan.seed+':player-daily-draw');
 const pool=()=>playerDailyInventoryCountsSQL(batches,exclude);
 const g=playerDailyInventoryCountsSQL(batches,exclude);
 const groups=(await query(`SELECT p.set_id,p.pick_number,c.slot,count(*)::int n ${g.from} WHERE ${g.where}
  GROUP BY p.set_id,p.pick_number,c.slot`,g.params)).rows.map(r=>({set_id:r.set_id,pick_number:Number(r.pick_number),band:bands[r.slot],n:Number(r.n)}));
 const windows=Array.from({length:8},(_,i)=>[i+1+Number(cube),i+1+Number(cube)]);
 let assignment;
 try{assignment=requiredSetRounds(groups,plan.bands,windows,random,plan.sets)}catch(error){if(Number(error?.status)===503)throw unavailable('candidate_shortage');throw error;}
 const recentEasy=new Set(clearEasyEnabled&&!cube?[...(await query(RECENT_EASY_ANSWERS,[day,EASY_RULE.answer_repeat_days-1,SELECTION_FEATURE_VERSION])).rows.map(easyAnswerKey),...extraRecentEasyAnswers]:[]);
 const initialEasyAnswers=developmentD24?new Set(recentEasy):null;
 const selected=[],used=new Set;
 for(let i=0;i<8;i++){
  const requested=plan.bands[i],setId=assignment.get(i),k=pool();
  if(!setId)throw unavailable('incomplete_set_assignment');
  const allowed=[requested,...(SLOT_FALLBACKS[requested]||[])].map(s=>slots[s]).filter(Boolean);
  const bind=(v,cast='')=>{k.params.push(v);return '$'+k.params.length+cast;};
  const requestedSlots=bind(toPgArray(allowed),'::text[]'),setParam=bind(setId),pickParam=bind(windows[i][0],'::int');
  const usedParam=bind(toPgArray([...used]),'::text[]');
  const recentParam=clearEasyEnabled&&!cube?bind(toPgArray([...recentEasy]),'::text[]'):null;
  // Restrict the expensive work to one materialized batch/round/slot pool.
  // The inventory ID is C-collated; ratings and features are default-collated.
  // Match each indexed key's collation explicitly, or the lateral lookups
  // can degrade into per-candidate scans of the entire rating/feature tables.
  // Current-revision inventory and the cache cover all eligibility inputs.
  // Clear-Easy features remain live. Independently validate every chosen row
  // against the original full serving predicate before publication.
  const featureParam=bind(SELECTION_FEATURE_VERSION);
  const ratingParam=bind(input.difficultyVersion);
  const batchRound=bind(i+1,'::int');
  const preference=recentParam?`CASE WHEN p.slot='easy' AND f.trophy_card_id IS NOT NULL
    AND r.target_support_ratio>=${EASY_RULE.min_trophy_support_ratio}
    AND f.trophy_strength_margin>=${EASY_RULE.min_strength_margin}
    AND (p.pick_number<${EASY_RULE.colour_fit_from_pick} OR f.trophy_off_colour IS FALSE)
    THEN CASE WHEN (p.set_id||':'||f.trophy_card_id)<>ALL(${recentParam}) THEN 2 ELSE 1 END ELSE 0 END`:'0';
  const draw=bind(random(),'::float8');
  // Choose the requested slot first (then permitted slot fallback); within
  // Easy prefer clear and fresh answers. Draw uniformly in stable C order.
  const row=(await query(`WITH available AS MATERIALIZED (
    WITH round_candidates AS MATERIALIZED (
      SELECT p.puzzle_id,p.set_id,p.source_draft_hash,p.pick_number,c.slot,c.trophy,c.score
      FROM draft_run_player_daily_batches b
      CROSS JOIN LATERAL (
       SELECT c.puzzle_id,c.round,c.slot,c.trophy,c.score FROM draft_run_player_daily_predictions c
       WHERE c.batch_id=b.id AND c.round=${batchRound} AND c.slot=ANY(${requestedSlots}) OFFSET 0
      ) c
      CROSS JOIN LATERAL (
       SELECT i.puzzle_id,i.set_id,i.source_draft_hash,i.pick_number FROM draft_run_serving_inventory i
       WHERE i.snapshot_id=b.snapshot_id AND i.puzzle_id=c.puzzle_id COLLATE "C"
       AND i.set_id=b.set_id AND i.pick_number=${pickParam} OFFSET 0
      ) p
      WHERE ${k.where} AND p.set_id=${setParam} AND p.pick_number=${pickParam}
        AND b.set_id=${setParam} AND c.round=${batchRound}
        AND c.slot=ANY(${requestedSlots}) AND p.source_draft_hash<>ALL(${usedParam})
    )
    SELECT p.*,f.trophy_card_id,array_position(${requestedSlots},p.slot) slot_rank,${preference} preference
    FROM round_candidates p
    JOIN LATERAL (SELECT r.target_support_ratio FROM draft_run_puzzle_ratings r
      WHERE r.puzzle_id=p.puzzle_id COLLATE "default" AND r.difficulty_version=${ratingParam} OFFSET 0) r ON true
    LEFT JOIN LATERAL (SELECT f.trophy_card_id,f.trophy_strength_margin,f.trophy_off_colour
      FROM draft_run_puzzle_selection_features f WHERE f.puzzle_id=p.puzzle_id COLLATE "default" AND f.feature_version=${featureParam} OFFSET 0) f ON true
  ), best_slot AS (SELECT min(slot_rank) rank FROM available),
  best_preference AS (SELECT max(preference) pref FROM available,best_slot WHERE slot_rank=rank),
  pool AS (SELECT a.* FROM available a,best_slot,best_preference WHERE a.slot_rank=rank AND a.preference=pref)
  SELECT * FROM pool ORDER BY puzzle_id COLLATE "C" LIMIT 1 OFFSET (SELECT floor(count(*)*${draw})::bigint FROM pool)`,k.params)).rows[0];
  if(!row)throw unavailable('candidate_shortage');
  if(!row.puzzle_id||!row.source_draft_hash||used.has(row.source_draft_hash)||row.set_id!==setId||
     Number(row.pick_number)!==windows[i][0]||!allowed.includes(row.slot)||!probability(row.trophy)||!probability(row.score)||
     Number(row.score)<Number(row.trophy))throw unavailable('invalid_cached_candidate');
  used.add(row.source_draft_hash);
  if(!cube&&row.slot==='easy'&&row.trophy_card_id)recentEasy.add(easyAnswerKey(row));
  selected.push({...row,requested_slot:slots[requested]});
 }
 let final=selected,d24=null;
 if(developmentD24){
  try{
   const optimized=await optimizeNativeDaily(query,prepared,selected,exclude,{
    recentEasy:initialEasyAnswers,clearEasyEnabled:clearEasyEnabled&&!cube,
   });
   final=optimized.rows;
   d24=optimized.receipt;
  }catch{
   d24=d24Skip('prefetch_unavailable');
  }
 }
 // Keep the full original live serving checks, including removals and
 // exclusions. Eight point lookups avoid a planner-dependent full corpus scan.
 const checked=playerDailyPoolSQL(input.corpusVersion,environment,batches,exclude);
 const idsParam=`$${checked.params.length+1}::text[]`;
 const liveChoicesValid=async rows=>{
  const ids=toPgArray(rows.map(r=>r.puzzle_id));
  const verified=(await query(`WITH chosen AS MATERIALIZED (SELECT unnest(${idsParam}) puzzle_id)
   SELECT live.* FROM chosen z CROSS JOIN LATERAL (
    SELECT p.puzzle_id,p.set_id,p.source_draft_hash,p.pick_number,c.slot,c.trophy,c.score,f.trophy_card_id
    ${checked.from} WHERE ${checked.where} AND p.puzzle_id=z.puzzle_id OFFSET 0
   ) live`,[...checked.params,ids])).rows;
  const byId=new Map(verified.map(r=>[r.puzzle_id,r]));
  return verified.length===8&&new Set(rows.map(r=>r.source_draft_hash)).size===8&&rows.every(r=>{
   const v=byId.get(r.puzzle_id);
   return v&&v.set_id===r.set_id&&v.source_draft_hash===r.source_draft_hash&&
     Number(v.pick_number)===Number(r.pick_number)&&v.slot===r.slot&&
     Number(v.trophy)===Number(r.trophy)&&Number(v.score)===Number(r.score)&&
     (r.slot!=='easy'||v.trophy_card_id===r.trophy_card_id);
  });
 };
 if(!await liveChoicesValid(final)){
  if(!d24?.accepted||!await liveChoicesValid(selected))
   throw Object.assign(Error('Cached choice failed live validation'),{playerDailyReason:'cached_choice_ineligible'});
  final=selected;
  d24=d24Skip('optimized_ineligible');
 }
 const current=await loadPlayerDailyContext(query,input);
 if(current.snapshotId!==ctx.snapshotId||current.servingRevision!==ctx.servingRevision||current.modelHash!==ctx.modelHash||current.calendarHash!==ctx.calendarHash)
  throw Object.assign(Error('Player Daily serving inputs changed'),{playerDailyReason:'serving_inputs_changed'});
 if(d24)Object.defineProperty(final,'d24',{value:d24});
 return final;
}
export function playerDailyReceipt(prepared,selected,tier){
 const {ctx}=prepared;
 if(selected.length!==8)throw Error('Incomplete player Daily receipt');
 const receipt={strategy:'player',model_version:ctx.modelVersion,policy_version:ctx.policyVersion,model_hash:ctx.modelHash,calendar_hash:ctx.calendarHash,
  snapshot_id:ctx.snapshotId,serving_revision:ctx.servingRevision,repeat_tier:tier,
  rounds:selected.map((r,i)=>({round:i+1,puzzle_id:r.puzzle_id,requested_slot:r.requested_slot,served_slot:r.slot,
   predicted_trophy:Number(r.trophy),predicted_score:Number(r.score),slot_fallback:r.requested_slot!==r.slot}))};
 if(selected.d24)receipt.d24=selected.d24;
 validatePlayerDailyReceipt(receipt,selected.map(r=>r.puzzle_id));
 return receipt;
}
export function validatePlayerDailyReceipt(receipt,ids){
 if(receipt?.strategy!=='player'||!Array.isArray(ids)||ids.length!==8||new Set(ids).size!==8||
    !Array.isArray(receipt.rounds)||receipt.rounds.length!==ids.length||
    receipt.rounds.some((r,i)=>r.round!==i+1||r.puzzle_id!==ids[i]||
      !Object.hasOwn(bands,r.requested_slot)||!Object.hasOwn(bands,r.served_slot)||
      !probability(r.predicted_trophy)||!probability(r.predicted_score)||r.predicted_score<r.predicted_trophy||
      r.slot_fallback!==(r.requested_slot!==r.served_slot)))
  throw Error('Invalid player Daily receipt ordering or identity');
 const d24=receipt.d24;
 if(d24&&(d24.strategy!==NATIVE_D24_VERSION||(!['prefetch_unavailable','optimized_ineligible'].includes(d24.skipped)&&
    (!Number.isInteger(d24.evaluations)||d24.evaluations<1||d24.evaluations>24||
     !Number.isInteger(d24.accepted)||d24.accepted<0||d24.accepted>=d24.evaluations||
     !Number.isInteger(d24.prefetched)||d24.prefetched<0||d24.prefetched>256))))
  throw Error('Invalid D24 receipt');
 return receipt;
}
