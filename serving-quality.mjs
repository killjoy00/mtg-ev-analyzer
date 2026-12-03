// Selection eligibility, independent of both frozen evidence and score awards.
// Each serving-policy version is a frozen settings record. Sessions and Daily
// schedules pin the version they were created with, so a recorded version's
// settings never change: a new threshold needs a new version.
export const LEGACY_SERVING_POLICY_VERSION='legacy-interesting-v1';
export const IMPLIED_SCORE_SERVING_POLICY_VERSION='trophy-implied-score-20-v1';
// v7 (issue #1863, research/POOL-AWARE-V7-SERVING-RULES.md section 2): the
// implied-score floor is replaced by a findability floor, J's probability for
// the trophy pick, plus the four-card minimum. The thresholds are provisional
// settings until the read-only player-response check (serving part 2).
export const FINDABILITY_SERVING_POLICY_VERSION='trophy-findability-12-v1';
export const SERVING_POLICIES=Object.freeze({
  [IMPLIED_SCORE_SERVING_POLICY_VERSION]:Object.freeze({
    version:IMPLIED_SCORE_SERVING_POLICY_VERSION,
    minimum_implied_trophy_score:20,
    minimum_findability:null,
    minimum_candidates:null,
  }),
  [FINDABILITY_SERVING_POLICY_VERSION]:Object.freeze({
    version:FINDABILITY_SERVING_POLICY_VERSION,
    minimum_implied_trophy_score:null,
    minimum_findability:.12,
    minimum_candidates:4,
    provisional:true,
  }),
});
// The policy new sessions and schedules pin. It follows the current corpus:
// tests/serving-quality.test.mjs requires the findability policy exactly when
// DRAFT_RUN_CORPUS_VERSION is a Map B (v7) corpus. Only the generated v7
// rollout commit (`node scripts/v7-corpus.mjs declare`) changes this line.
export const SERVING_POLICY_VERSION = 'trophy-implied-score-20-v1';

export function servingPolicy(value=SERVING_POLICY_VERSION) {
  const policy=typeof value==='string'?SERVING_POLICIES[value]:value?.version&&SERVING_POLICIES[value.version]===value?value:null;
  if(!policy)throw Error('Unknown serving policy: '+(value?.version||value));
  return policy;
}
// Array callbacks (`filter(meetsServingQuality)`) pass an index second.
const policyArgument=value=>typeof value==='string'||value&&typeof value==='object'?servingPolicy(value):servingPolicy();
const ratioOf=value=>value!=null&&Number.isFinite(Number(value))&&Number(value)>=0&&Number(value)<=1?Number(value):null;
function trophyCard(puzzle) {
  const cards=puzzle?.candidates||puzzle?.pack;
  return cards?{cards,target:cards.find(c=>c.id===(puzzle.historical_pick_id||puzzle.historicalPickId))}:null;
}

// v6 rule: the linear grade the trophy pick would earn as a non-trophy answer.
export function impliedTrophyScore(puzzle) {
 const cards=puzzle?.candidates||puzzle?.pack;
 let ratio=puzzle?.target_support_ratio==null?null:Number(puzzle.target_support_ratio);
 if(cards){const top=Math.max(...cards.map(c=>Number(c.model_probability))),target=cards.find(c=>c.id===(puzzle.historical_pick_id||puzzle.historicalPickId));ratio=top>0&&target?Number(target.model_probability)/top:null;}
 return ratio!=null&&Number.isFinite(ratio)&&ratio>=0&&ratio<=1?Math.round(95*ratio):null;
}
// Stored trophy probability. From the payload when present, otherwise from the
// stored rating column (`draft_run_puzzle_ratings.findability`).
export function trophyFindability(puzzle) {
  const trophy=trophyCard(puzzle);
  if(trophy)return trophy.target?ratioOf(trophy.target.model_probability):null;
  return ratioOf(puzzle?.findability);
}
function candidateCount(puzzle) {
  const cards=puzzle?.candidates||puzzle?.pack;
  const count=cards?cards.length:Number(puzzle?.candidate_count);
  return Number.isInteger(count)?count:null;
}
export function meetsServingQuality(puzzle,policyValue) {
  const policy=policyArgument(policyValue);
  if(policy.minimum_implied_trophy_score!=null) {
    const score=impliedTrophyScore(puzzle);
    if(score==null||score<policy.minimum_implied_trophy_score)return false;
  }
  if(policy.minimum_findability!=null) {
    const findability=trophyFindability(puzzle);
    if(findability==null||findability<policy.minimum_findability)return false;
  }
  if(policy.minimum_candidates!=null) {
    const count=candidateCount(puzzle);
    if(count==null||count<policy.minimum_candidates)return false;
  }
  return true;
}
// Ratings store float64 ratios. For valid nonnegative ratios, round(95*r)>=s
// iff r>=(s-.5)/95. A bare column lets the planner use its real distribution.
export function minimumTrophySupportRatio(policyValue) {
  const policy=policyArgument(policyValue);
  return policy.minimum_implied_trophy_score==null?null:(policy.minimum_implied_trophy_score-.5)/95;
}
const sqlNumber=value=>{
  if(!Number.isFinite(value))throw Error('Serving threshold must be finite');
  return `${value}::float8`;
};
const sqlAlias=value=>{if(!/^[a-z_][a-z0-9_]*$/.test(value))throw Error('Unsafe SQL alias');return value;};
// `p` is draft_run_verified_puzzles and `r` its support-ratio-v1 rating row.
export function servingQualitySql(policyValue,{puzzle='p',rating='r'}={}) {
  const policy=policyArgument(policyValue),p=sqlAlias(puzzle),r=sqlAlias(rating),parts=[];
  if(policy.minimum_implied_trophy_score!=null)parts.push(`${r}.target_support_ratio >= ${sqlNumber(minimumTrophySupportRatio(policy))}`);
  if(policy.minimum_findability!=null)parts.push(`${r}.findability >= ${sqlNumber(policy.minimum_findability)}`);
  if(policy.minimum_candidates!=null)parts.push(`${p}.candidate_count >= ${Number(policy.minimum_candidates)|0}`);
  if(!parts.length)throw Error('A serving policy needs at least one threshold');
  return parts.join(' AND ');
}
// Database functions read the same settings from draft_run_serving_policies
// (migration 0089). These are the row values; v7 staging writes and verifies them.
export function servingPolicyRow(policyValue) {
  const policy=policyArgument(policyValue);
  return {policy_version:policy.version,minimum_target_support_ratio:minimumTrophySupportRatio(policy),
    minimum_findability:policy.minimum_findability,minimum_candidates:policy.minimum_candidates};
}

export const CURRENT_SERVING_POLICY=servingPolicy();
// Kept for current callers. The score and SQL follow the pinned current policy;
// the ratio is the v6 rule's boundary (tests/serving-quality.test.mjs).
export const MINIMUM_IMPLIED_TROPHY_SCORE=CURRENT_SERVING_POLICY.minimum_implied_trophy_score;
export const MINIMUM_TROPHY_SUPPORT_RATIO=minimumTrophySupportRatio(IMPLIED_SCORE_SERVING_POLICY_VERSION);
export const SERVING_QUALITY_SQL=servingQualitySql(CURRENT_SERVING_POLICY);
// The findability rating column (migration 0089) is selected only under a
// policy that uses it, so current code runs unchanged on databases without it.
export const RATING_FINDABILITY_COLUMN=CURRENT_SERVING_POLICY.minimum_findability==null?'':',r.findability';
