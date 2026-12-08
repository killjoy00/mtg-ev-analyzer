// #1986 selection-only immutable model identity and serving-day cache identity.
import {createHash} from 'node:crypto';
import artifact from '../research/player-calibration-rank-age-env-43-fit.json' with {type:'json'};
import {FEATURE_NAMES_43,RECENCY_CALIBRATION_VERSION,validateRecencyFit} from './player-daily-calibration.mjs';
import {releaseCalendar} from './player-daily-recency.mjs';

export const PLAYER_DAILY_POLICY='combined-2-8';
export const PLAYER_DAILY_SELECTION_VERSION='eight-pick-player-v1';
const hash=value=>createHash('sha256').update(value).digest('hex');
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const dayValid=day=>typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&new Date(Date.parse(day)).toISOString().slice(0,10)===day;
export function validatePlayerDailyArtifact(a=artifact){
 if(a.modelVersion!==RECENCY_CALIBRATION_VERSION||a.policyVersion!==PLAYER_DAILY_POLICY||
    !same(a.featureNames,FEATURE_NAMES_43)||!Array.isArray(a.trainingPeriod)||a.trainingPeriod.length!==2||
    a.trainingPeriod.some(d=>!dayValid(d))||a.trainingPeriod[0]>a.trainingPeriod[1])
  throw Error('Player Daily model identity mismatch');
 validateRecencyFit(a.fit);
 const dates=releaseCalendar(a.trainingReleaseDates);
 if(!same(dates,a.trainingReleaseDates)||dates.some(d=>d>a.trainingPeriod[1])||
    hash(dates.join(','))!==a.trainingReleaseCalendarSha256)
  throw Error('Player Daily training calendar fingerprint mismatch');
 return {artifact:a,modelHash:hash(JSON.stringify(a))};
}
// STX was explicitly retired and undated when the fit was frozen. No other
// undated regular set is implicitly ignored; STX becoming Live also fails.
export function validateServingCalendar(rows,day,a=artifact){
 if(!dayValid(day))throw Error('Invalid scheduled Daily day');
 const {modelHash}=validatePlayerDailyArtifact(a);
 const releaseBySet={};
 for(const row of rows){
  if(typeof row.set_id!=='string'||! /^[a-z0-9-]+$/.test(row.set_id)||Object.hasOwn(releaseBySet,row.set_id))throw Error('Invalid or duplicate release metadata');
  if(row.release_date==null&&row.set_id==='stx'&&row.status==='Retired')continue;
  if(!dayValid(row.release_date))throw Object.assign(Error('Missing or invalid regular release date for '+row.set_id),{playerDailyReason:'release_metadata'});
  releaseBySet[row.set_id]=row.release_date;
 }
 const dates=releaseCalendar(Object.values(releaseBySet));
 // Owner decision 2026-12-08 (#1728): freeze the calendar only through the
 // last release the model was trained on. A set dated after it (TRK, released
 // 2026-11-13, loaded after training) is a new set, not a historical edit, even
 // when its date falls inside the training period. Earlier dates stay frozen.
 const lastTrainingRelease=a.trainingReleaseDates.at(-1);
 const prefix=dates.filter(d=>d<=lastTrainingRelease);
 if(!same(prefix,a.trainingReleaseDates)||hash(prefix.join(','))!==a.trainingReleaseCalendarSha256)
  throw Object.assign(Error('Player Daily historical release calendar changed; review required'),{playerDailyReason:'release_calendar_changed'});
 const releaseDates=dates.filter(d=>d<=day);
 if(!releaseDates.length)throw Error('No released regular sets');
 return {day,releaseDates,setReleaseDates:releaseBySet,modelHash,
  // Include the set-to-date mapping as well as dates; identical distinct
  // dates do not establish unchanged metadata for each individual set.
  calendarHash:hash(JSON.stringify(Object.entries(releaseBySet).filter(([,d])=>d<=day).sort(([a],[b])=>a.localeCompare(b)))),
  modelVersion:a.modelVersion,policyVersion:a.policyVersion,fit:a.fit};
}
export const PLAYER_DAILY_CALENDAR_SQL=`SELECT set_id,status,release_date::text FROM draft_run_environment_policy WHERE regular_run AND set_id<>'powered-cube' ORDER BY set_id`;
export const PLAYER_DAILY_SNAPSHOT_SQL=`SELECT s.id::text snapshot_id,s.revision::text serving_revision
 FROM draft_run_serving_snapshots s JOIN draft_run_serving_revision r ON r.singleton AND r.revision=s.revision
 WHERE s.corpus_version=$1 AND s.difficulty_version=$2 AND s.serving_policy_version=$3 AND s.cache_schema='serving-cache-v1'
 ORDER BY s.id DESC LIMIT 1`;
export async function loadPlayerDailyContext(query,{day,corpusVersion,difficultyVersion,servingPolicyVersion}){
 const calendar=validateServingCalendar((await query(PLAYER_DAILY_CALENDAR_SQL,[])).rows,day);
 const snapshot=(await query(PLAYER_DAILY_SNAPSHOT_SQL,[corpusVersion,difficultyVersion,servingPolicyVersion])).rows[0];
 if(!snapshot||!/^\d+$/.test(String(snapshot.snapshot_id))||!/^\d+$/.test(String(snapshot.serving_revision)))
  throw Object.assign(Error('Current player Daily inventory snapshot unavailable'),{status:503,playerDailyReason:'serving_snapshot_unavailable'});
 return {...calendar,corpusVersion,snapshotId:String(snapshot.snapshot_id),servingRevision:String(snapshot.serving_revision)};
}
export const playerDailySeed=(day,environment,version)=>`daily:${environment}:${day}:${version}:${PLAYER_DAILY_SELECTION_VERSION}`;
// Predictions depend on the day only through whole-month age and the release
// calendar (calendar_hash), so batches are keyed by the first of the month and
// reused by every Daily in that month with the same calendar and revision.
export const playerDailyCacheDay=day=>{if(!dayValid(day))throw Error('Invalid scheduled Daily day');return day.slice(0,8)+'01';};
export const playerDailyBatchParams=(c,environment,setId)=>[playerDailyCacheDay(c.day),environment,setId,c.corpusVersion,c.modelHash,c.calendarHash,c.snapshotId,c.servingRevision];
// A complete marker is not enough: validate retained count and all rounds.
export const PLAYER_DAILY_BATCH_COMPLETENESS=`(SELECT count(*)::int FROM draft_run_player_daily_predictions p WHERE p.batch_id=b.id) stored_count,
 (SELECT count(DISTINCT p.round)::int FROM draft_run_player_daily_predictions p WHERE p.batch_id=b.id) round_count`;
export const PLAYER_DAILY_BATCH_MATCH=`day=$1::date AND environment=$2 AND set_id=$3 AND corpus_version=$4 AND model_hash=$5 AND calendar_hash=$6 AND snapshot_id=$7::bigint AND serving_revision=$8::bigint`;
