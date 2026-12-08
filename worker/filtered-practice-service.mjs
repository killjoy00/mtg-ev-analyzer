// Custom Practice (filtered) request handling (#1992). Elite only.
//
// The server resolves the current serving snapshot and the sets that are
// ready for Custom Practice; clients only send their chosen sets and filters.
// Sessions record their filters in draft_run_sessions.practice_filters so
// usage can be tracked separately from performance and community stats.
import {loadServingSnapshot,customSetsFromSnapshot,servingRevisionMatches,servingCacheUnavailable,toPgArray} from './draft-run-selection.mjs';
import {createFilteredPracticeInventory,normalizeFilteredPracticeFilters,FILTER_LAYOUT_SHA256,FILTERED_PRACTICE_ATTRIBUTE_VERSION} from './filtered-practice-filters.mjs';
import {sampleFilteredPractice} from './filtered-practice-sampler.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {PLAYER_PRACTICE_DIFFICULTY_VERSION} from './player-practice-difficulty.mjs';
import {practiceDifficultyEnabled,loadPracticeContext,loadPracticeRatingScope,loadPracticeRatings,practiceRerollBounds,replacePracticeAnchor} from './player-practice-cache.mjs';

export const FILTERED_SELECTION_VERSION='filtered-eight-pick-v1';
const updating=()=>Object.assign(Error('Filters are updating. Clear filters to practice these sets now.'),{status:503,retryAfter:5});
const badRequest=message=>Object.assign(Error(message),{status:400});

// Filters with at least one criterion, or null for sets-only practice.
export function filteredPracticeRequest(raw){
  if(raw==null)return null;
  const filters=normalizeFilteredPracticeFilters(raw,{difficultyVersion:DRAFT_RUN_DIFFICULTY_VERSION});
  return Object.keys(filters).length?filters:null;
}

async function filterReadySets(query,snapshot,setIds){
 return new Set((await query(
    'SELECT set_id FROM draft_run_filtered_practice_ready WHERE snapshot_id=$1::bigint AND revision=$2::bigint AND layout_sha256=$3 AND attribute_version=$4 AND set_id=ANY($5::text[])',
    [snapshot.id,snapshot.revision,FILTER_LAYOUT_SHA256,FILTERED_PRACTICE_ATTRIBUTE_VERSION,toPgArray(setIds)],
 )).rows.map(r=>r.set_id));
}

// Sets in scope: Powered Cube, the player's chosen sets, or every set that is
// available for custom practice today. Chosen sets that are not ready make the
// request wait rather than silently narrowing the player's choice.
export async function resolveFilteredScope(query,corpusVersion,{environment,setIds=[],day,playerDifficulty=false,requireAllRatings=false}){
  if(!['mixed','powered-cube'].includes(environment))throw badRequest('Choose regular sets or Powered Cube for Custom Practice.');
  if(environment==='powered-cube'&&setIds.length)throw badRequest('Custom sets use regular Draft Runs.');
  const snapshot=await loadServingSnapshot(query,corpusVersion);
  let wanted,allSelectable;
  if(environment==='powered-cube')wanted=allSelectable=['powered-cube'];
  else{
    const available=customSetsFromSnapshot(snapshot,day).map(s=>s.set_id);
    allSelectable=available;
    if(setIds.some(id=>!available.includes(id)))throw badRequest('Choose sets that are available for practice.');
    wanted=setIds.length?[...new Set(setIds)]:available;
  }
  const required=playerDifficulty&&requireAllRatings?allSelectable:wanted;
  const ready=await filterReadySets(query,snapshot,required);
  if(playerDifficulty&&requireAllRatings&&(!required.length||required.some(id=>!ready.has(id))))throw updating();
  const scoped=setIds.length||environment==='powered-cube'?wanted:wanted.filter(id=>ready.has(id));
  if(!scoped.length||scoped.some(id=>!ready.has(id)))throw updating();
  let playerRatingScope=null;
  if(playerDifficulty){
    try{
      const ctx=await loadPracticeContext(query,{day,corpusVersion});
      if(ctx.snapshotId!==String(snapshot.id)||ctx.servingRevision!==String(snapshot.revision))throw updating();
      if(requireAllRatings){
        // All advanced choices stay disabled until the environment is ready.
        const all=await loadPracticeRatingScope(query,ctx,environment);
        const selected=all.batches.filter(b=>scoped.includes(b.set_id));
        if(selected.length!==scoped.length)throw updating();
        playerRatingScope={...all,batches:selected,setIds:scoped};
      }else playerRatingScope=await loadPracticeRatingScope(query,ctx,environment,scoped);
    }catch(error){
      // Translate optional rating failures for new advanced requests into the
      // same readiness response used by both pickers. Historical calibrated
      // rerolls keep their strict prior error path.
      if(requireAllRatings)throw updating();
      throw error;
    }
  }
  return {snapshot,setIds:scoped.sort(),playerRatingScope};
}

function inventory(query,scope,filters){
  return createFilteredPracticeInventory(query,{snapshotId:scope.snapshot.id,snapshotRevision:scope.snapshot.revision,difficultyVersion:DRAFT_RUN_DIFFICULTY_VERSION,setIds:scope.setIds,filters,...(scope.playerRatingScope?{playerRatingScope:scope.playerRatingScope}:{})});
}

export async function countFilteredPractice(query,corpusVersion,{environment,setIds,filters,day}){
  const scope=await resolveFilteredScope(query,corpusVersion,{environment,setIds,day,playerDifficulty:practiceDifficultyEnabled(),requireAllRatings:true});
  const counts=await inventory(query,scope,filters).counts();
  return {...counts,set_ids:scope.setIds};
}

// Eight picks from eight different drafts; the caller stores the scope's
// serving revision so a concurrent publication retries instead of mixing.
export async function drawFilteredPractice(query,corpusVersion,{environment,setIds,filters,day,seed}){
  // All advanced filters wait for complete ratings; sets-only starts use
  // the independent ordinary selector and do not pass through this service.
  const scope=await resolveFilteredScope(query,corpusVersion,{environment,setIds,day,playerDifficulty:practiceDifficultyEnabled(),requireAllRatings:true});
  const picked=await sampleFilteredPractice(inventory(query,scope,filters),seed);
  const ratings=scope.playerRatingScope?await loadPracticeRatings(query,scope.playerRatingScope,picked.map(p=>p.puzzle_id)):null;
  return {picked,setIds:scope.setIds,servingRevision:scope.snapshot.revision,...(ratings?{ratings}:{})};
}

// A pack reroll keeps the session's filters and sets and never repeats a
// draft or pick already seen in the run.
export async function rerollFilteredPractice(query,corpusVersion,session,{round,day}){
  const environment=session.environment==='powered-cube'?'powered-cube':'mixed';
  const setIds=environment==='powered-cube'?[]:session.custom_set_ids;
  for(let attempt=0;attempt<2;attempt++){
    const playerDifficulty=session.difficulty_version===PLAYER_PRACTICE_DIFFICULTY_VERSION;
    const scope=await resolveFilteredScope(query,corpusVersion,{environment,setIds,day,playerDifficulty});
    const bounds=playerDifficulty?practiceRerollBounds(session.difficulty_anchors[round],session.puzzle_ids[round]):null;
    const [replacement]=await sampleFilteredPractice(inventory(query,scope,session.practice_filters),`${session.seed}:filtered-reroll:${round}:${session.seen_sources.length}`,{
      size:1,excludedSources:session.seen_sources,excludedPuzzleIds:session.puzzle_ids,recentPuzzleIds:session.puzzle_ids,...(bounds?{ratingBounds:bounds}:{}),
    }).catch(error=>{if(error.status===409)return [null];throw error;});
    if(!await servingRevisionMatches(query,scope.snapshot.revision))continue;
    if(replacement&&playerDifficulty){
      const [rating]=await loadPracticeRatings(query,scope.playerRatingScope,[replacement.puzzle_id]);
      const anchor=replacePracticeAnchor(session.difficulty_anchors[round],session.puzzle_ids[round],rating);
      return {...replacement,practiceAnchor:anchor,servingRevision:scope.snapshot.revision};
    }
    return replacement;
  }
  throw servingCacheUnavailable();
}

// Exact card names and creature types that appear in the player's sets, for
// search suggestions. Matches anywhere in the name; most common first.
export async function filteredPracticeValues(query,corpusVersion,{environment,setIds,kind,search,day}){
  if(!['card','creature-type'].includes(kind))throw badRequest('Choose cards or creature types.');
  if(typeof search!=='string'||search.length>64)throw badRequest('Search for a shorter name.');
  const term=search.trim();
  if(term.length<2)return [];
  const scope=await resolveFilteredScope(query,corpusVersion,{environment,setIds,day,playerDifficulty:practiceDifficultyEnabled(),requireAllRatings:true});
  const pattern='%'+term.replace(/[\\%_]/g,c=>'\\'+c)+'%';
  return (await query(
    'SELECT value,sum(picks)::int AS picks FROM draft_run_filtered_practice_values WHERE snapshot_id=$1::bigint AND kind=$2 AND set_id=ANY($3::text[]) AND value ILIKE $4 GROUP BY value ORDER BY (lower(value)=lower($5)) DESC,sum(picks) DESC,value LIMIT 20',
    [scope.snapshot.id,kind,toPgArray(scope.setIds),pattern,term],
  )).rows.map(r=>({value:r.value,picks:Number(r.picks)}));
}

// Set metadata remains usable even if the separate advanced-filter cache
// is unavailable. Never expose batch keys, probabilities or error details.
export async function practiceFiltersReady(query,corpusVersion,day){
 if(!practiceDifficultyEnabled())return true;
 try{
  // Same strict prerequisites as filtered starts/counts. Check ratings
  // first, then the matching base inventory, without reloading the context.
  const ctx=await loadPracticeContext(query,{day,corpusVersion});
  const all=await loadPracticeRatingScope(query,ctx,'mixed');
  const snapshot=await loadServingSnapshot(query,corpusVersion);
  if(ctx.snapshotId!==String(snapshot.id)||ctx.servingRevision!==String(snapshot.revision))return false;
  const wanted=customSetsFromSnapshot(snapshot,day).map(s=>s.set_id);
  if(!wanted.length||wanted.some(id=>!all.setIds.includes(id)))return false;
  const ready=await filterReadySets(query,snapshot,wanted);
  return wanted.every(id=>ready.has(id))&&await servingRevisionMatches(query,snapshot.revision);
 }catch{return false;}
}
export {updating as filteredPracticeUpdating};
