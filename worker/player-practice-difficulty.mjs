// #2018 Practice-only difficulty policy. Server-side; do not expose predictions
// or import this module from client code. The frozen Daily selector is separate.
import {predictPlayerPracticeRecency,RECENCY_CALIBRATION_VERSION} from './player-daily-calibration.mjs';

export const PLAYER_PRACTICE_MODEL_VERSION=RECENCY_CALIBRATION_VERSION;
export const PLAYER_PRACTICE_DIFFICULTY_VERSION='player-practice-v1';
export const PLAYER_PRACTICE_SLOTS=Object.freeze(['easy','medium-normal','medium-split','hard']);
export const PRACTICE_THRESHOLDS=Object.freeze({
 easyTrophy:.65,easyScore:.80,hardTrophy:.55,hardScore:.74,
 splitTrophy:.55,splitScore:.78,splitAlternative:.20,splitGoodChoices:2,splitTop:.70,splitGoodMass:.75,
});
const EPS=1e-12;
const probability=v=>typeof v==='number'&&Number.isFinite(v)&&v>=-EPS&&v<=1+EPS;
function assertOutcomes(p){
 if(!p||!probability(p.t)||!probability(p.s)||p.s+EPS<p.t)
  throw Error('Invalid player Practice prediction');
}
// Keep the two-target gates supported by #1986. Remove Daily-specific round,
// findability, candidate-count and lower trophy bounds. Medium Regular is the
// exhaustive remainder, not a reject bucket. Split requires strong alternative
// choices; low trophy probability alone does not imply a split.
export function classifyPlayerPractice(p){
 assertOutcomes(p);
 const {t,s,altGood,good,top,goodMass}=p,q=PRACTICE_THRESHOLDS;
 if(![altGood,top,goodMass].every(probability)||!Number.isInteger(good)||good<0)
  throw Error('Invalid player Practice choice evidence');
 if(t>=q.easyTrophy&&s>=q.easyScore)return 'easy';
 if(t<=q.hardTrophy&&s<=q.hardScore)return 'hard';
 if(t<=q.splitTrophy&&s>=q.splitScore&&altGood>=q.splitAlternative&&good>=q.splitGoodChoices&&top<=q.splitTop&&goodMass>=q.splitGoodMass)
  return 'medium-split';
 return 'medium-normal';
}
export function playerPracticeBand(slot){
 if(!PLAYER_PRACTICE_SLOTS.includes(slot))throw Error('Invalid player Practice slot');
 return slot.startsWith('medium-')?'medium':slot;
}
export function ratePlayerPractice(context,fit){
 const p=predictPlayerPracticeRecency(context,fit),slot=classifyPlayerPractice(p);
 return {version:PLAYER_PRACTICE_DIFFICULTY_VERSION,modelVersion:PLAYER_PRACTICE_MODEL_VERSION,slot,band:playerPracticeBand(slot),t:p.t,s:p.s};
}

// Candidate and both current/original anchors must have the same recorded
// version and public band. Both dimensions are compared independently so a
// large change on one axis cannot be canceled by a small change on the other.
// Initial tolerances are provisional pending inventory availability evidence.
export const PRACTICE_REROLL_TOLERANCES=Object.freeze({t:.10,s:.08});
function assertRating(r){
 assertOutcomes(r);
 if(r.version!==PLAYER_PRACTICE_DIFFICULTY_VERSION||r.band!==playerPracticeBand(r.slot))
  throw Error('Invalid player Practice rating identity');
}
export function playerPracticeRerollDistance(candidate,current,anchor){
 for(const r of [candidate,current,anchor])assertRating(r);
 if(candidate.band!==current.band||candidate.band!==anchor.band)return Infinity;
 const {t,s}=PRACTICE_REROLL_TOLERANCES;
 const distance=r=>Math.max(Math.abs(candidate.t-r.t)/t,Math.abs(candidate.s-r.s)/s);
 return Math.max(distance(current),distance(anchor));
}
export function comparablePlayerPracticeReroll(candidate,current,anchor){
 return playerPracticeRerollDistance(candidate,current,anchor)<=1+EPS;
}
