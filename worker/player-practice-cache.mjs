// #2018: authoritative private Practice cache and immutable session receipts.
import {createHash} from 'node:crypto';
import {validateServingCalendar,PLAYER_DAILY_CALENDAR_SQL,PLAYER_DAILY_SNAPSHOT_SQL} from './player-daily-model.mjs';
import {practiceRecency,boundedRecency} from './player-daily-recency.mjs';
import {PLAYER_PRACTICE_DIFFICULTY_VERSION,playerPracticeBand,comparablePlayerPracticeReroll,PRACTICE_REROLL_TOLERANCES} from './player-practice-difficulty.mjs';
import {toPgArray,servingCacheUnavailable} from './draft-run-selection.mjs';
import {liveRegularSets} from '../daily-selection.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';

export const practiceDifficultyMode=()=>{const mode=process.env.PACK1_PLAYER_PRACTICE_DIFFICULTY||'off';if(!['off','on','drain'].includes(mode))throw Error('Invalid Practice difficulty runtime mode');return mode;};
export const practiceDifficultyEnabled=()=>practiceDifficultyMode()==='on';
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const id=v=>/^[1-9][0-9]*$/.test(String(v));
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const dayValid=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(Date.parse(v)).toISOString().slice(0,10)===v;
const envValid=v=>['mixed','latest','powered-cube'].includes(v);
// Same exact bounded inputs => same logits. Practice age changes only at
// calendar-month boundaries, so batches are reused across days within a month.
// Actual date and calendar identity still belong to each served receipt.
export function practiceFeatureHash(ctx,setId){
 const raw=practiceRecency({setId,day:ctx.day,releaseDate:ctx.setReleaseDates[setId],releaseDates:ctx.releaseDates});
 const b=boundedRecency(raw,ctx.fit.bounds);
 return digest([b.age,b.rankLog,b.current,b.previous]);
}
export async function loadPracticeContext(query,{day,corpusVersion}){
 // One consistent MVCC read, rather than three sequential SQL-over-HTTP
 // requests. Reuse the exact frozen calendar/snapshot queries; never change
 // Daily's own context path or its model.
 const row=(await query(`SELECT
  (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.set_id) FROM (${PLAYER_DAILY_CALENDAR_SQL}) c) calendar,
  (SELECT to_jsonb(s) FROM (${PLAYER_DAILY_SNAPSHOT_SQL}) s) snapshot,
  (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.set_id) FROM (
    SELECT e.set_id,e.release_date::text,e.status,e.regular_run,e.set_name
    FROM draft_run_environment_policy e JOIN corpus_set_versions v ON v.set_id=e.set_id
    WHERE v.corpus_version=$1 AND e.status='Live'
  ) p) metadata`,[corpusVersion,DRAFT_RUN_DIFFICULTY_VERSION,SERVING_POLICY_VERSION])).rows[0];
 const unpack=v=>typeof v==='string'?JSON.parse(v):v;
 const calendar=validateServingCalendar(unpack(row?.calendar)||[],day),snapshot=unpack(row?.snapshot);
 if(!snapshot||!/^\d+$/.test(String(snapshot.snapshot_id))||!/^\d+$/.test(String(snapshot.serving_revision)))
  throw Object.assign(servingCacheUnavailable(),{playerDailyReason:'serving_snapshot_unavailable'});
 const ctx={...calendar,corpusVersion,snapshotId:String(snapshot.snapshot_id),servingRevision:String(snapshot.serving_revision)};
 const metadata=unpack(row?.metadata)||[];
 const regular=liveRegularSets(metadata,day).map(s=>s.set_id);
 const cube=metadata.some(s=>s.set_id==='powered-cube');
 if(!regular.length)throw servingCacheUnavailable();
 const sets={mixed:regular,latest:[regular[0]],'powered-cube':cube?['powered-cube']:[]};
 return {...ctx,sets};
}
export function practiceBatchKeys(ctx,environment,setIds=ctx.sets[environment]){
 if(!envValid(environment)||!Array.isArray(setIds)||!setIds.length||setIds.some(s=>!ctx.sets[environment].includes(s)))throw servingCacheUnavailable();
 return [...new Set(setIds)].sort().map(set_id=>({set_id,feature_hash:practiceFeatureHash(ctx,set_id)}));
}
// Keep a missing completed batch distinguishable from malformed data for
// offline preparation and strict filtered/reroll consumers.
export const practiceRatingsPending=()=>Object.assign(servingCacheUnavailable(),{playerPracticeReason:'ratings_pending'});
export async function loadPracticeRatingScope(query,ctx,environment,setIds=ctx.sets[environment]){
 const keys=practiceBatchKeys(ctx,environment,setIds);
 const result=await query(`SELECT b.id::text batch_id,b.set_id,b.feature_hash,b.row_count
 FROM jsonb_to_recordset($1::jsonb) k(set_id text,feature_hash text)
 JOIN draft_run_player_practice_batches b ON b.set_id=k.set_id AND b.feature_hash=k.feature_hash
 JOIN draft_run_serving_revision v ON v.singleton AND v.revision=b.serving_revision
 WHERE b.snapshot_id=$2::bigint AND b.serving_revision=$3::bigint AND b.environment=$4
 AND b.difficulty_version=$5 AND b.model_hash=$6 AND b.completed_at IS NOT NULL AND b.row_count>0
 ORDER BY b.set_id`,[JSON.stringify(keys),ctx.snapshotId,ctx.servingRevision,environment,PLAYER_PRACTICE_DIFFICULTY_VERSION,ctx.modelHash]);
 const bySet=new Map(result.rows.map(b=>[b.set_id,b]));
 if(keys.some(k=>!bySet.has(k.set_id)))throw practiceRatingsPending();
 if(result.rows.length!==keys.length||keys.some(k=>!id(bySet.get(k.set_id)?.batch_id)||bySet.get(k.set_id)?.feature_hash!==k.feature_hash||!Number.isSafeInteger(Number(bySet.get(k.set_id)?.row_count))))throw servingCacheUnavailable();
 return {ctx,environment,batches:keys.map(k=>bySet.get(k.set_id)),setIds:keys.map(k=>k.set_id)};
}
export function validatePracticeReceipt(r,puzzleId=r?.puzzleId){
 if(!r||r.version!==PLAYER_PRACTICE_DIFFICULTY_VERSION||!puzzleId||r.puzzleId!==puzzleId||
 !envValid(r.environment)||!dayValid(r.day)||!hex(r.calendarHash)||!hex(r.modelHash)||!hex(r.featureHash)||!id(r.snapshotId)||!id(r.servingRevision)||!id(r.batchId)||
 !Number.isFinite(r.t)||!Number.isFinite(r.s)||r.t<0||r.t>1||r.s<r.t||r.s>1||r.band!==playerPracticeBand(r.slot))
  throw servingCacheUnavailable();
 return r;
}
export function practiceReceipt(scope,row){
 const b=scope.batches.find(x=>String(x.batch_id)===String(row.batch_id)&&x.set_id===row.set_id);
 if(!b||row.trophy==null||row.score==null)throw servingCacheUnavailable();
 return validatePracticeReceipt({
  version:PLAYER_PRACTICE_DIFFICULTY_VERSION,puzzleId:row.puzzle_id,environment:scope.environment,day:scope.ctx.day,
  modelHash:scope.ctx.modelHash,calendarHash:scope.ctx.calendarHash,featureHash:b.feature_hash,
  snapshotId:scope.ctx.snapshotId,servingRevision:scope.ctx.servingRevision,batchId:String(b.batch_id),
  slot:row.slot,band:playerPracticeBand(row.slot),t:Number(row.trophy),s:Number(row.score),
 });
}
export async function loadPracticeRatings(query,scope,ids){
 if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length||ids.some(p=>typeof p!=='string'||!p))throw servingCacheUnavailable();
 const result=await query(`SELECT p.batch_id::text,p.puzzle_id,b.set_id,p.slot,p.trophy,p.score
 FROM draft_run_player_practice_predictions p JOIN draft_run_player_practice_batches b ON b.id=p.batch_id
 JOIN draft_run_serving_revision v ON v.singleton AND v.revision=b.serving_revision
 WHERE p.batch_id=ANY($1::bigint[]) AND p.puzzle_id=ANY($2::text[]) AND b.completed_at IS NOT NULL`,
 [toPgArray(scope.batches.map(b=>b.batch_id)),toPgArray(ids)]);
 const byId=new Map(result.rows.map(row=>[row.puzzle_id,practiceReceipt(scope,row)]));
 if(result.rows.length!==ids.length||ids.some(p=>!byId.has(p)))throw servingCacheUnavailable();
 return ids.map(p=>byId.get(p));
}
// The owner prioritizes ordinary and sets-only Practice over calibrated
// rating availability. This optional assignment runs AFTER the existing
// selector: it may neither redraw nor mix rating versions. It is not used
// for filtered starts, saved-session rerolls, replays, or Daily selection.
// A known revision mismatch must retry; when the optional query itself
// fails, the caller's existing revision-locked INSERT still enforces this.
export async function loadOptionalPracticeRatings(query,{day,corpusVersion,environment,choices,ids,servingRevision}){
 try{
  const ctx=await loadPracticeContext(query,{day,corpusVersion});
  if(ctx.servingRevision!==String(servingRevision))return {retry:true,ratings:null,deferred:false};
  const drawnSets=[...new Set(choices.map(p=>p.set_id))];
  const scope=await loadPracticeRatingScope(query,ctx,environment,drawnSets);
  const ratings=await loadPracticeRatings(query,scope,ids);
  return {retry:false,ratings,deferred:false};
 }catch{
  // Invalid/missing calendars, unexpected sets, transport failures, missing
  // batches and invalid receipts all keep the complete old rating version.
  // Do not expose the underlying error or any private prediction metadata.
  return {retry:false,ratings:null,deferred:true};
 }
}
// The existing rating field is a display ordinal, not a predicted outcome.
// Keep it strictly inside the public band. No raw probabilities or hashes
// enter answer, share, or client responses; original/current remain private.
export function publicPracticeDifficulty(receipt){
 const r=validatePracticeReceipt(receipt);
 const range=r.band==='easy'?[0,49]:r.band==='medium'?[50,79]:[80,100];
 const difficulty=1-(r.t+r.s)/2;
 return {version:r.version,band:r.band,rating:Math.round(range[0]+(range[1]-range[0])*difficulty)};
}
export function initialPracticeAnchor(receipt){
 const r=validatePracticeReceipt(receipt);return {original:r,current:r,history:[r]};
}
export function currentPracticeAnchor(anchor,puzzleId){
 if(!anchor)throw servingCacheUnavailable();
 const current=validatePracticeReceipt(anchor.current,puzzleId),original=validatePracticeReceipt(anchor.original);
 if(current.environment!==original.environment||current.modelHash!==original.modelHash||current.version!==original.version)throw servingCacheUnavailable();
 const history=anchor.history;
 if(!Array.isArray(history)||!history.length||history.length>3||new Set(history.map(r=>r?.puzzleId)).size!==history.length||history[0]?.puzzleId!==original.puzzleId||history.at(-1)?.puzzleId!==current.puzzleId)throw servingCacheUnavailable();
 for(const receipt of history){validatePracticeReceipt(receipt);if(receipt.environment!==current.environment||receipt.modelHash!==current.modelHash)throw servingCacheUnavailable();}
 const same=(a,b)=>Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>a[k]===b[k]);
 if(!same(history[0],original)||!same(history.at(-1),current))throw servingCacheUnavailable();
 return {original,current,history};
}
export function replacePracticeAnchor(anchor,puzzleId,replacement){
 const a=currentPracticeAnchor(anchor,puzzleId),r=validatePracticeReceipt(replacement);
 if(r.environment!==a.current.environment||r.modelHash!==a.current.modelHash||!comparablePlayerPracticeReroll(r,a.current,a.original))throw servingCacheUnavailable();
 if(a.history.some(h=>h.puzzleId===r.puzzleId)||a.history.length>=3)throw servingCacheUnavailable();
 return {original:a.original,current:r,history:[...a.history,r]};
}
// Bound each predicted axis independently around both the current and initial
// receipts. SQL and JS use identical tolerances; recheck after SQL selection.
export function practiceRerollBounds(anchor,puzzleId){
 const {current,original}=currentPracticeAnchor(anchor,puzzleId),{t,s}=PRACTICE_REROLL_TOLERANCES;
 if(current.band!==original.band)throw servingCacheUnavailable();
 return {band:current.band,minT:Math.max(current.t,original.t)-t,maxT:Math.min(current.t,original.t)+t,
 minS:Math.max(current.s,original.s)-s,maxS:Math.min(current.s,original.s)+s};
}
