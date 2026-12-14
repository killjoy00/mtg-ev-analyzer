// Flashback Draft Daily (issue 1808). Fixed, owner-approved dates in
// data/flashback-calendar.json: no fetching, no inferred rotations.
import calendar from '../data/flashback-calendar.json' with {type:'json'};
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {loadLiveSetMetadata,selectDatabaseRun} from './draft-run-selection.mjs';

export const FLASHBACK_ENVIRONMENT='flashback';
export const FLASHBACK_EVENTS=Object.freeze(calendar.events.map(e=>Object.freeze({...e})));
export const flashbackTitle=event=>`Flashback Draft: ${event.shortName}`;

// Inclusive Pacific game days, the same boundary as every other Daily.
export function flashbackEventOn(day,events=FLASHBACK_EVENTS) {
  const active=events.filter(e=>e.start<=day&&day<=e.end);
  if(active.length>1)throw Error('Overlapping Flashback events need one Daily each.');
  return active[0]||null;
}
export function nextFlashbackEvent(day,events=FLASHBACK_EVENTS) {
  return events.filter(e=>day<e.start).sort((a,b)=>a.start.localeCompare(b.start))[0]||null;
}

const unavailable=message=>Object.assign(Error(message),{status:503});

// The scheduled set or nothing: never substitute another set.
export async function selectFlashbackDaily(query,day,{version=DRAFT_RUN_CORPUS_VERSION,exclude=null,report=null,selector=selectDatabaseRun}={}) {
  const event=flashbackEventOn(day);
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
