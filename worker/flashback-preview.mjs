// Internal only. No registration in the ranked Daily environment list.
import calendar from '../data/flashback-calendar.json' with {type:'json'};
import versions from '../model-versions.json' with {type:'json'};
import {gameDateKey} from '../game-date.mjs';
import {corpusGates} from '../corpus-quality.mjs';
import {selectDatabaseRun} from './draft-run-selection.mjs';

export const firstDay='2027-01-05';
export function rotationAt(now,events=calendar.events) {
  const day=gameDateKey(now);
  if(day<firstDay)return {active:[],next:[]};
  const active=events.filter(e=>e.start<=day&&day<=e.end);
  const future=events.filter(e=>day<e.start).sort((a,b)=>a.start.localeCompare(b.start));
  return {active,next:future.filter(e=>e.start===future[0].start)};
}

// Evidence must come from the trusted registry, never request parameters.
// Keep previews unavailable unless this exact event and pool were reviewed.
export function previewPlan(now,setId,evidence,checkedAt=calendar.checkedAt) {
  const events=rotationAt(now).active.filter(e=>e.setId===setId);
  if(events.length!==1)throw Error('No unique active Flashback event');
  const [event]=events;
  const age=Number(new Date(now))-Date.parse(checkedAt);
  if(!(age>=0&&age<=48*3600000))throw Error('Refresh the Flashback schedule');
  if(!evidence||evidence.setId!==setId||evidence.format!=='PremierDraft'||
     evidence.poolVerified!==true||evidence.eventName!==event.name||
     evidence.status!=='Live'||evidence.modelVersion!==versions.v7.model_version||
     evidence.corpusVersion!==versions.v7.corpus_version||!corpusGates(evidence.metrics??{}).ready)
    throw Error('Flashback corpus unavailable');
  const day=gameDateKey(now);
  return {key:`flashback:${setId}:${day}`,day,setId,version:evidence.corpusVersion};
}

export async function previewFlashback(query,now,setId,evidence,checkedAt) {
  const plan=previewPlan(now,setId,evidence,checkedAt);
  // Use Daily grade gates and the single-set coverage/alternate opener logic.
  const picks=await selectDatabaseRun(query,plan.version,plan.key,'mixed',
    {daily:true,day:plan.day,setIds:[setId]});
  if(picks.length!==8||new Set(picks.map(p=>p.source_draft_hash)).size!==8||
     picks.some(p=>!p.source_draft_hash||p.set_id!==setId||p.corpus_version!==plan.version||
       p.pack_number!==1||!Number.isInteger(p.pick_number)||p.pick_number<1||p.pick_number>8))
    throw Error('Invalid Flashback selection');
  return {...plan,puzzleIds:picks.map(p=>p.puzzle_id)};
}
