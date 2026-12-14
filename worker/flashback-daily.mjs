// Flashback Draft Daily (issue 1808). The owner manages the dates in Admin
// (public.pack1_flashback_events, migration 0114): no fetching, no inferred
// rotations, at most one event on any Pacific game day.
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {loadLiveSetMetadata,selectDatabaseRun} from './draft-run-selection.mjs';

export const FLASHBACK_ENVIRONMENT='flashback';
export const flashbackTitle=event=>`Flashback Draft: ${event.shortName}`;

export const FLASHBACK_EVENTS_SQL=`SELECT id,revision,set_id,short_name,starts_on::text AS starts_on,ends_on::text AS ends_on
 FROM public.pack1_flashback_events ORDER BY starts_on,id`;
export const flashbackEventFromRow=row=>Object.freeze({id:String(row.id),revision:Number(row.revision),setId:String(row.set_id),
  shortName:String(row.short_name),start:String(row.starts_on).slice(0,10),end:String(row.ends_on).slice(0,10)});

// Admin edits reach every function instance within this window. A failed read
// is never cached, so the next request retries.
export const FLASHBACK_CACHE_MS=60_000;
let cached=null;
export function clearFlashbackEventCache(){cached=null;}
export async function loadFlashbackEvents(query,{now=Date.now}={}) {
  const at=now();
  if(cached&&at-cached.at<FLASHBACK_CACHE_MS)return cached.events;
  const events=Object.freeze((await query(FLASHBACK_EVENTS_SQL)).rows.map(flashbackEventFromRow));
  cached={at,events};
  return events;
}

// Inclusive Pacific game days, the same boundary as every other Daily.
export function flashbackEventOn(day,events) {
  const active=events.filter(e=>e.start<=day&&day<=e.end);
  if(active.length>1)throw Error('Overlapping Flashback events need one Daily each.');
  return active[0]||null;
}
export async function flashbackEventFor(query,day,options) {
  return flashbackEventOn(day,await loadFlashbackEvents(query,options));
}
export function nextFlashbackEvent(day,events) {
  return events.filter(e=>day<e.start).sort((a,b)=>a.start.localeCompare(b.start))[0]||null;
}

const unavailable=message=>Object.assign(Error(message),{status:503});

// The scheduled set or nothing: never substitute another set.
// Pass event to check a proposed Admin event against the same rules.
export async function selectFlashbackDaily(query,day,{version=DRAFT_RUN_CORPUS_VERSION,exclude=null,report=null,selector=selectDatabaseRun,event:proposed}={}) {
  const event=proposed===undefined?await flashbackEventFor(query,day):proposed;
  if(!event)throw unavailable('No Flashback Draft today.');
  const live=(await loadLiveSetMetadata(query,version)).some(s=>s.set_id===event.setId);
  if(!live)throw unavailable('The Flashback set is not Live in the current corpus.');
  const seed=`daily:${FLASHBACK_ENVIRONMENT}:${event.setId}:${day}:${version}`;
  let picks;
  try {picks=await selector(query,version,seed,'mixed',{daily:true,day,setIds:[event.setId],flashback:true,exclude,report});}
  catch(error) {
    // Practice reports thin single-set coverage as a request error. For a
    // Daily it means unavailable, so repeat tiers relax and alerts classify it.
    if(Number(error?.status)===400)throw unavailable('The Flashback set lacks complete eight-pick coverage.');
    throw error;
  }
  const first=Number(picks[0]?.pick_number);
  if(picks.length!==8||new Set(picks.map(p=>p.source_draft_hash)).size!==8||![1,2].includes(first)||
     picks.some((p,i)=>!p.source_draft_hash||p.set_id!==event.setId||Number(p.pack_number??1)!==1||Number(p.pick_number)!==first+i))
    throw unavailable('Invalid Flashback selection.');
  return {event,picks};
}
