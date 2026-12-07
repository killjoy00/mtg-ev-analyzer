// #2018 Ordinary Practice rerolls use the existing geometry/window/source
// constraints and independently compare both calibrated axes to both anchors.
import {loadPracticeContext,loadPracticeRatingScope,loadPracticeRatings,practiceRerollBounds,replacePracticeAnchor} from './player-practice-cache.mjs';
import {loadPuzzleMetadata,toPgArray,servingCacheUnavailable,servingRevisionMatches} from './draft-run-selection.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SELECTABLE_ONLY_SETS} from '../draft-run-policy.mjs';
import {eligiblePickForRound,draftRunDifficulty,draftRunRerollDistance} from '../draft-run.mjs';
import {seededRandom} from '../gameplay.mjs';
export async function selectPlayerPracticeReroll(query,session,{round,type,day}){
 const environment=session.environment||'mixed',puzzleId=session.puzzle_ids[round],corpusVersion=session.corpus_version;
 if(!['pack','set'].includes(type)||environment==='powered-cube'&&type==='set'||session.day||session.challenge_id||session.creator_challenge_id||session.practice_filters)throw Error('Invalid Practice reroll');
 const custom=session.custom_set_ids||[];
 const [source]=await loadPuzzleMetadata(query,corpusVersion,[puzzleId],DRAFT_RUN_DIFFICULTY_VERSION);
 if(!source)throw servingCacheUnavailable();
 const opening=custom.length&&round===0&&source.pick_number===2?2:1;
 const picks=Array.from({length:12},(_,i)=>i+1).filter(p=>eligiblePickForRound(round,p,environment,session.selection_version,opening)&&Math.abs(p-source.pick_number)<=1);
 if(!picks.length)return null;
 const ctx=await loadPracticeContext(query,{day,corpusVersion});
 // Latest is not a fresh public Practice route. An old Latest session's
 // recorded version continues via the legacy path.
 const sets=(custom.length?custom:ctx.sets[environment]).filter(s=>environment==='powered-cube'||!SELECTABLE_ONLY_SETS.has(s));
 const scope=await loadPracticeRatingScope(query,ctx,environment,sets);
 const q=practiceRerollBounds(session.difficulty_anchors[round],puzzleId),a=draftRunDifficulty(source);
 const params=[ctx.snapshotId,ctx.servingRevision,toPgArray(scope.batches.map(b=>b.batch_id)),toPgArray(picks),toPgArray([...new Set([...(session.seen_sources||[]),source.source_draft_hash])]),source.set_id,q.band,q.minT,q.maxT,q.minS,q.maxS,
 a.pickNumber,a.candidateCount,a.topGap,a.entropy,a.priorPoolSize];
 // Compare exact legacy geometry as a secondary constraint, but never use
 // its band or scalar rating to admit or reject a new-version reroll.
 const distance=`(abs(i.pick_number-$12::float8)/3)*0.35
 +(abs(p.candidate_count-$13::float8)/greatest(1,p.candidate_count,$13::float8))*0.15
 +abs(p.consensus_top_gap::text::float8-$14::float8)*0.25
 +abs(p.support_entropy::text::float8-$15::float8)*0.15
 +(abs((i.pick_number-1)-$16::float8)/greatest(1,i.pick_number-1,$16::float8))*0.10`;
 const rows=(await query(`SELECT i.puzzle_id,i.source_draft_hash,i.set_id,${distance} distance
 FROM draft_run_player_practice_predictions pr
 JOIN draft_run_player_practice_batches b ON b.id=pr.batch_id
 JOIN draft_run_serving_revision v ON v.singleton AND v.revision=b.serving_revision
 JOIN draft_run_serving_inventory i ON i.snapshot_id=b.snapshot_id AND i.puzzle_id=pr.puzzle_id AND i.set_id=b.set_id
 JOIN draft_run_verified_puzzles p ON p.puzzle_id=i.puzzle_id COLLATE "default"
 WHERE b.snapshot_id=$1::bigint AND b.serving_revision=$2::bigint AND b.completed_at IS NOT NULL AND b.id=ANY($3::bigint[])
 AND i.pick_number=ANY($4::int[]) AND i.source_draft_hash<>ALL($5::text[]) AND i.set_id${type==='set'?'<>':'='}$6
 AND pr.band=$7 AND pr.trophy BETWEEN $8::float8 AND $9::float8 AND pr.score BETWEEN $10::float8 AND $11::float8
 AND (${distance})<=0.16 ORDER BY distance,i.puzzle_id COLLATE "C" LIMIT 20`,params)).rows;
 if(!await servingRevisionMatches(query,ctx.servingRevision))throw servingCacheUnavailable();
 if(!rows.length)return null;
 const ids=rows.map(r=>r.puzzle_id),[ratings,metadata]=await Promise.all([
  loadPracticeRatings(query,scope,ids),loadPuzzleMetadata(query,corpusVersion,ids,DRAFT_RUN_DIFFICULTY_VERSION)]);
 const eligible=rows.map((row,i)=>{
  const m=metadata[i];
  if(!m||m.source_draft_hash!==row.source_draft_hash||!picks.includes(m.pick_number))throw servingCacheUnavailable();
  // A numerical disagreement for one candidate must not strand other valid candidates.
  if(draftRunRerollDistance(source,m)>0.16)return null;
  return {...row,practiceAnchor:replacePracticeAnchor(session.difficulty_anchors[round],puzzleId,ratings[i]),servingRevision:ctx.servingRevision};
 }).filter(Boolean);
 if(!eligible.length)return null;
 const random=seededRandom(`${session.seed}:${round}:${type}:${puzzleId}`);
 return eligible[Math.floor(random()*eligible.length)];
}
