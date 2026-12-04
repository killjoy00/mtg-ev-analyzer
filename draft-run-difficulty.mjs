import {V7_PARENT_CORPUS_VERSION,V7_COMPONENT_CARRY} from './corpus-components.mjs';
import {SERVING_POLICY_VERSION,FINDABILITY_SERVING_POLICY_VERSION} from './serving-quality.mjs';

export const SUPPORT_RATIO_DIFFICULTY_VERSION = 'support-ratio-v1';
export const V7_DIFFICULTY_VERSION = 'findability-quantile-v1';
export const DRAFT_RUN_DIFFICULTY_VERSION = SERVING_POLICY_VERSION===FINDABILITY_SERVING_POLICY_VERSION
  ? V7_DIFFICULTY_VERSION : SUPPORT_RATIO_DIFFICULTY_VERSION;
const v7Corpora=new Set([V7_PARENT_CORPUS_VERSION,...Object.values(V7_COMPONENT_CARRY)]);
export const difficultyVersionForCorpus=corpus=>v7Corpora.has(corpus)?V7_DIFFICULTY_VERSION:SUPPORT_RATIO_DIFFICULTY_VERSION;
export const LEGACY_DIFFICULTY_VERSION = 'legacy';
export const recordedRatingVersion=version=>version===LEGACY_DIFFICULTY_VERSION?SUPPORT_RATIO_DIFFICULTY_VERSION:version;
export const supportsDifficultyVersion=version=>[LEGACY_DIFFICULTY_VERSION,SUPPORT_RATIO_DIFFICULTY_VERSION,V7_DIFFICULTY_VERSION].includes(version);
export const MAX_REROLL_RATING_DELTA = 10;

export function difficultyBand(rating) {
  if (!Number.isInteger(rating) || rating < 0 || rating > 100) throw Error('Invalid difficulty rating.');
  return rating < 50 ? 'easy' : rating < 80 ? 'medium' : 'hard';
}

// This measures ambiguity between leading choices, not a calibrated human
// success probability. Model/target disagreement is separate evidence.
export function rateDraftRunPuzzle(puzzle, version=puzzle?.difficulty_version??SUPPORT_RATIO_DIFFICULTY_VERSION) {
  if(version===V7_DIFFICULTY_VERSION) {
    const rating=Number(puzzle?.rating),ratio=Number(puzzle?.top_two_ratio);
    const targetRatio=puzzle?.target_support_ratio==null?null:Number(puzzle.target_support_ratio);
    if(puzzle?.difficulty_version!==version||puzzle.rating==null||puzzle.top_two_ratio==null||
      !Number.isFinite(ratio)||ratio<0||ratio>1||targetRatio==null||!Number.isFinite(targetRatio)||targetRatio<0||targetRatio>1)
      throw Error('Missing versioned difficulty evidence.');
    return {version,rating,band:difficultyBand(rating),topTwoRatio:ratio,targetSupportRatio:targetRatio,
      modelTargetDisagreement:targetRatio<0.2};
  }
  if(version!==SUPPORT_RATIO_DIFFICULTY_VERSION)throw Error('Unsupported difficulty version.');
  const cards = puzzle?.candidates || puzzle?.pack;
  let ratio, targetRatio;
  if (cards) {
    const values = cards.map(c => Number(c.model_probability)).sort((a,b) => b-a);
    if (values.length < 2 || values.some(v => !Number.isFinite(v) || v < 0) || !(values[0] > 0)) throw Error('Invalid difficulty evidence.');
    ratio = values[1] / values[0];
    const target = cards.find(c => c.id === (puzzle.historical_pick_id || puzzle.historicalPickId));
    targetRatio = target ? Number(target.model_probability) / values[0] : null;
  } else {
    if (puzzle?.difficulty_version !== SUPPORT_RATIO_DIFFICULTY_VERSION || puzzle.top_two_ratio == null) throw Error('Missing versioned difficulty evidence.');
    ratio = Number(puzzle.top_two_ratio);
    targetRatio = puzzle.target_support_ratio == null ? null : Number(puzzle.target_support_ratio);
  }
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) throw Error('Invalid difficulty evidence.');
  const rating = Math.round(100 * ratio);
  return { version:SUPPORT_RATIO_DIFFICULTY_VERSION, rating, band:difficultyBand(rating), topTwoRatio:ratio,
    targetSupportRatio:targetRatio, modelTargetDisagreement:targetRatio != null && targetRatio < 0.2 };
}

export function publicDifficulty(puzzle) {
  const {version,rating,band} = rateDraftRunPuzzle(puzzle);
  return {version,rating,band};
}
