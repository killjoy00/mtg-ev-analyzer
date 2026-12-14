import {randomUUID} from 'node:crypto';
import {gameDateKey} from '../game-date.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {loadLiveSetMetadata} from './draft-run-selection.mjs';
import {FLASHBACK_ENVIRONMENT,clearFlashbackEventCache,flashbackTitle,selectFlashbackDaily} from './flashback-daily.mjs';

// Flashback Draft calendar (issue 1808). Every administrator can view it; only
// the Owner can change it. An event that has started keeps its set, name and
// start date, so a published Daily never changes under players; its end date
// can still move. Rows: public.pack1_flashback_events (migration 0114).
export const FLASHBACK_ADMIN_PATH='/v1/admin/flashback';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const DAY=/^\d{4}-\d{2}-\d{2}$/;
export const FLASHBACK_MAX_DAYS=28;
const fail=(message,status=400,code='invalid_flashback_event')=>{throw Object.assign(new Error(message),{status,code});};
const owner=n=>`EXISTS(SELECT 1 FROM public.pack1_admins WHERE auth_user_id=$${n}::uuid AND role='owner')`;
const columns="id,revision,set_id,short_name,starts_on::text AS starts_on,ends_on::text AS ends_on,updated_at";

export const LIST_SQL=`SELECT ${columns.replace(/(^|,)(?=[a-z])/g,'$1e.')},
 (SELECT count(*)::int FROM draft_run_schedules s WHERE s.environment='${FLASHBACK_ENVIRONMENT}' AND s.day BETWEEN e.starts_on AND e.ends_on) AS generated_days
 FROM public.pack1_flashback_events e ORDER BY e.starts_on DESC,e.id LIMIT 200`;
const DETAIL_SQL=`SELECT ${columns} FROM public.pack1_flashback_events WHERE id=$1::uuid`;
const audit=(action,n)=>`audit AS (
 INSERT INTO public.pack1_flashback_event_changes(event_id,revision,action,owner_id,snapshot)
 SELECT id,revision,'${action}',$${n}::uuid,to_jsonb(saved) FROM saved
) SELECT id FROM saved`;
export const CREATE_SQL=`WITH saved AS (
 INSERT INTO public.pack1_flashback_events(id,set_id,short_name,starts_on,ends_on)
 SELECT $1::uuid,$2,$3,$4::date,$5::date WHERE ${owner(6)}
 RETURNING *
), ${audit('create',6)}`;
export const UPDATE_SQL=`WITH saved AS (
 UPDATE public.pack1_flashback_events e SET set_id=$2,short_name=$3,starts_on=$4::date,ends_on=$5::date,revision=e.revision+1,updated_at=now()
 WHERE e.id=$1::uuid AND e.revision=$7::int AND ${owner(6)}
 RETURNING e.*
), ${audit('update',6)}`;
// Only an upcoming event can be deleted, checked again in the statement.
export const DELETE_SQL=`WITH saved AS (
 DELETE FROM public.pack1_flashback_events e
 WHERE e.id=$1::uuid AND e.revision=$4::int AND e.starts_on>$2::date AND ${owner(3)}
 RETURNING e.*
), ${audit('delete',3)}`;

const daysBetween=(a,b)=>Math.round((Date.parse(b+'T12:00:00Z')-Date.parse(a+'T12:00:00Z'))/864e5);
const validDay=value=>DAY.test(value)&&new Date(value+'T12:00:00Z').toISOString().slice(0,10)===value;
const plain=value=>value&&typeof value==='object'&&!Array.isArray(value);

export function normalizeFlashbackEvent(input) {
  if(!plain(input)||Object.keys(input).some(key=>!['set_id','short_name','start','end'].includes(key)))fail('Invalid Flashback Draft details.');
  const setId=String(input.set_id??'').trim().toLowerCase();
  if(!/^[a-z0-9][a-z0-9-]{1,39}$/.test(setId))fail('Choose a set.');
  const shortName=String(input.short_name??'').replace(/\s+/g,' ').trim();
  if(!shortName||shortName.length>40||/[\u0000-\u001f\u007f<>]/.test(shortName))
    fail('Enter a short name of up to 40 characters, for example Avatar.');
  const start=String(input.start??''),end=String(input.end??'');
  if(!validDay(start)||!validDay(end))fail('Choose a start date and an end date.');
  if(end<start)fail('Choose an end date on or after the start date.');
  if(daysBetween(start,end)+1>FLASHBACK_MAX_DAYS)fail(`A Flashback Draft can run for up to ${FLASHBACK_MAX_DAYS} days. Choose an earlier end date.`);
  return {setId,shortName,start,end};
}

export const flashbackStatus=(event,today)=>today<event.start?'upcoming':today>event.end?'finished':'running';
function serialize(row,today) {
  const event={setId:row.set_id,shortName:row.short_name,start:String(row.starts_on).slice(0,10),end:String(row.ends_on).slice(0,10)};
  const status=flashbackStatus(event,today);
  const days=daysBetween(event.start,event.end)+1;
  return {id:row.id,revision:Number(row.revision),set_id:event.setId,short_name:event.shortName,title:flashbackTitle(event),
    start:event.start,end:event.end,status,days,
    days_so_far:status==='upcoming'?0:status==='finished'?days:daysBetween(event.start,today)+1,
    generated_days:row.generated_days==null?null:Number(row.generated_days),
    can_change:{details:status==='upcoming',end:status!=='finished',delete:status==='upcoming'},
    updated_at:row.updated_at};
}

// The same rules the Daily applies on the start date: the set must be Live and
// able to fill all eight picks on its own. Read-only.
async function checkSetCanRun(query,event,select) {
  try {await select(query,event.start,{event,version:DRAFT_RUN_CORPUS_VERSION});}
  catch(error) {
    if(Number(error?.status)!==503)throw error;
    if(/not Live/.test(error.message))fail('This set is not Live. Choose a Live set.',422,'flashback_set_not_live');
    fail('This set can’t fill all eight picks on its own, so it can’t run as a Daily. Choose another set.',422,'flashback_set_coverage');
  }
}

async function write(query,sql,params) {
  let result;
  try {result=await query(sql,params);}
  catch(error) {
    // Exclusion violation: another event already covers one of these days.
    if((error?.pgCode||error?.code)==='23P01')fail('These dates overlap another Flashback Draft. Choose different dates.',409,'flashback_overlap');
    throw error;
  }
  if(!result.rows.length)fail('This Flashback Draft changed since you opened it. Refresh and try again.',409,'flashback_revision_conflict');
  clearFlashbackEventCache();
  return result.rows[0].id;
}

export async function handleFlashbackAdmin(request,query,readJson,adminId,role,{
  today=gameDateKey(),newId=randomUUID,select=selectFlashbackDaily,liveSets=loadLiveSetMetadata,
}={}) {
  const url=new URL(request.url),path=url.pathname,method=request.method;
  const list=async()=>{
    const [events,sets]=await Promise.all([query(LIST_SQL),liveSets(query,DRAFT_RUN_CORPUS_VERSION)]);
    return {today,can_edit:role==='owner',max_days:FLASHBACK_MAX_DAYS,
      events:events.rows.map(row=>serialize(row,today)),
      sets:sets.map(s=>({set_id:s.set_id,set_name:s.set_name||s.set_id.toUpperCase()}))};
  };
  if(path===FLASHBACK_ADMIN_PATH&&method==='GET')return list();
  if(role!=='owner'||typeof adminId!=='string'||!UUID.test(adminId))fail('Only the Owner can change Flashback Drafts.',403,'OWNER_REQUIRED');
  if(path===FLASHBACK_ADMIN_PATH&&method==='POST') {
    const body=await readJson(request);
    if(!plain(body)||Object.keys(body).some(key=>key!=='event'))fail('Invalid Flashback Draft request.');
    const event=normalizeFlashbackEvent(body.event);
    if(event.start<=today)fail('Choose a start date after today. Today’s Dailies are already set.');
    await checkSetCanRun(query,event,select);
    await write(query,CREATE_SQL,[newId(),event.setId,event.shortName,event.start,event.end,adminId]);
    return list();
  }
  const match=path.match(/^\/v1\/admin\/flashback\/([a-f0-9-]{36})(\/delete)?$/);
  const id=match?.[1]||'';
  if(!UUID.test(id)||method!=='POST')fail('Not found.',404);
  const body=await readJson(request);
  if(!plain(body)||!Number.isSafeInteger(body.expected_revision)||body.expected_revision<1)fail('Invalid Flashback Draft request.');
  const current=(await query(DETAIL_SQL,[id])).rows[0];
  if(!current)fail('This Flashback Draft no longer exists. Refresh to see the current calendar.',404,'flashback_not_found');
  const existing=serialize(current,today);
  if(match[2]) {
    if(Object.keys(body).some(key=>key!=='expected_revision'))fail('Invalid Flashback Draft request.');
    if(!existing.can_change.delete)fail('A Flashback Draft that has started can’t be deleted. Change its end date instead.',409,'flashback_started');
    await write(query,DELETE_SQL,[id,today,adminId,body.expected_revision]);
    return list();
  }
  if(Object.keys(body).some(key=>!['event','expected_revision'].includes(key)))fail('Invalid Flashback Draft request.');
  const event=normalizeFlashbackEvent(body.event);
  if(existing.status==='finished')fail('This Flashback Draft has ended and can’t be changed.',409,'flashback_finished');
  if(existing.status==='running') {
    if(event.setId!==existing.set_id||event.shortName!==existing.short_name||event.start!==existing.start)
      fail('This Flashback Draft has started. You can only change its end date.',409,'flashback_started');
    if(event.end<today)fail('Choose an end date of today or later.');
  } else {
    if(event.start<=today)fail('Choose a start date after today. Today’s Dailies are already set.');
    if(event.setId!==existing.set_id||event.start!==existing.start)await checkSetCanRun(query,event,select);
  }
  await write(query,UPDATE_SQL,[id,event.setId,event.shortName,event.start,event.end,adminId,body.expected_revision]);
  return list();
}
