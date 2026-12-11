// Private owner operations. Never replace a reserved edition or create a second writer.
import {createHash} from 'node:crypto';
import {addDays,weeklyDue} from '../scripts/pack-one-weekly-data.mjs';
import {CLOSED_SEASON_SQL,midseasonDate,readSeasonResultsDue} from '../scripts/pack-one-season-editorial.mjs';
import {pickWindow} from '../patreon-native-additional-contract.mjs';
import {nativePickEdition} from '../patreon-native-pick-policy.mjs';
import {gameDateKey} from '../game-date.mjs';
const one=async(q,sql,args=[]) => (await q(sql,args)).rows[0]||null;
const yes=x=>x===true||x==='t'||x==='true';
const hash=x=>createHash('sha256').update(x).digest('hex');
const fail=(message,status=409)=>{throw Object.assign(Error(message),{weeklySafe:true,status});};
export const EDITORIAL_KINDS=Object.freeze(['weekly','pick-of-week','season-results','midseason-guide']);
const fields=(b,keys)=>{if(!b||Object.keys(b).some(k=>!keys.includes(k)))fail('editorial-operation-invalid',400);};
const centralDay=now=>{
 const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).map(x=>[x.type,x.value]));
 return p.year+'-'+p.month+'-'+p.day;
};
const weekday=d=>new Date(d+'T12:00:00Z').getUTCDay();
const activeSeason=q=>one(q,"SELECT id,set_id,set_name,start_date::text,end_date::text FROM draft_run_seasons WHERE end_date IS NULL");
export async function editorialOperationsAvailable(query){
 return yes((await one(query,"SELECT to_regclass('public.patreon_editorial_schedule') IS NOT NULL AND to_regclass('public.patreon_editorial_skips') IS NOT NULL AND to_regclass('public.patreon_editorial_guide_notices') IS NOT NULL AS operations_ready"))?.operations_ready);
}
function candidate(kind,key,day,extra={}){return {kind,key,day,...extra};}
// Same Central dates and stable edition keys as the writers. Thursday
// recovery retains Wednesday's key. The canceled December 9 Pick stays out.
export function weeklyCalendar(now=new Date()){
 const today=centralDay(now),dow=weekday(today);
 const monday=addDays(today,(8-dow)%7);
 let wednesday=addDays(today,(10-dow)%7);
 if(dow===4&&nativePickEdition(addDays(today,-1)))wednesday=addDays(today,-1);
 const rows=[];
 for(let i=0;i<2;i++){
  const d=addDays(monday,i*7);
  rows.push(candidate('weekly',addDays(d,-1),d));
 }
 for(let i=0;rows.filter(r=>r.kind==='pick-of-week').length<2&&i<5;i++){
  const d=addDays(wednesday,i*7);
  if(nativePickEdition(d))rows.push(candidate('pick-of-week',d,d,{fallback:addDays(d,1)}));
 }
 return rows;
}
export async function editorialCalendar(query,now=new Date()){
 const rows=weeklyCalendar(now),s=await activeSeason(query),today=gameDateKey(now);
 if(s){
  const due=midseasonDate(s);
  const guide=await one(query,"SELECT state,milestone::text FROM patreon_midseason_drafts WHERE season_id=$1",[s.id]);
  if(due)rows.push(candidate('midseason-guide','pack-one-season:guide:'+s.id,due,{setName:s.set_name,guideState:guide?.state||null,missed:due<today&&!guide}));
  rows.push(candidate('season-results','pack-one-season:results:'+s.id,null,{setName:s.set_name}));
 }
 const closed=(await query(CLOSED_SEASON_SQL,[today])).rows;
 if(closed.length>1)fail('editorial-season-ambiguous');
 if(closed.length===1)rows.push(candidate('season-results','pack-one-season:results:'+closed[0].id,today,{setName:closed[0].set_name}));
 return rows.sort((a,b)=>(a.day||'9999').localeCompare(b.day||'9999')||a.kind.localeCompare(b.kind));
}
export async function editorialPreparationAllowed(query,kind,now){
 if(!await editorialOperationsAvailable(query))return true; // previous backend schema
 let c=null;
 if(kind==='weekly'){
  const g=weeklyDue(now);if(g)c=candidate(kind,g.end,addDays(g.end,1));
 }else if(kind==='pick-of-week'){
  const g=pickWindow(now);if(g)c=candidate(kind,g.publication_day,g.publication_day);
 }else if(kind==='midseason-guide'){
  const s=await activeSeason(query);if(s){const day=midseasonDate(s);if(day)c=candidate(kind,'pack-one-season:guide:'+s.id,day);}
 }else if(kind==='season-results'){
  const cfg=await one(query,'SELECT results_enabled_from::text FROM patreon_season_config WHERE singleton');
  const g=await readSeasonResultsDue(query,now,{enabledFrom:cfg?.results_enabled_from});
  if(g)c=candidate(kind,g.key,g.milestone);
 }
 if(!c)return true; // existing lane owns its outside-window decision
 return yes((await one(query,'SELECT pack1_patreon_editorial_allowed($1,$2,$3::date) ok',[c.kind,c.key,c.day]))?.ok);
}
const HISTORY_SQL=[
 "WITH receipts AS (",
 "(SELECT 'weekly' kind,week_end::text receipt_key,(week_end+1)::text due_on,title,state,last_status,claimed_at,public_url,jsonb_array_length(text_manifest) text_blocks,jsonb_array_length(media_manifest) image_count FROM patreon_weekly_native_runs ORDER BY claimed_at DESC LIMIT 20)",
 "UNION ALL (SELECT 'pick-of-week',publication_day::text,publication_day::text,title,state,last_status,claimed_at,public_url,jsonb_array_length(text_manifest),jsonb_array_length(media_manifest) FROM patreon_native_pick_runs ORDER BY claimed_at DESC LIMIT 20)",
 "UNION ALL (SELECT kind,post_key,milestone::text,title,state,last_status,claimed_at,public_url,jsonb_array_length(native_text_manifest),jsonb_array_length(native_media_manifest) FROM patreon_season_runs WHERE transport='native' ORDER BY claimed_at DESC LIMIT 40))",
 "SELECT r.*,d.draft_id,d.ready_at,d.public_confirmed_at,d.notification_state,d.recovery_requested_at",
 "FROM receipts r LEFT JOIN patreon_editorial_drafts d ON d.kind=r.kind AND d.receipt_key=r.receipt_key AND d.owner_auth_id=$1::uuid",
 "ORDER BY r.claimed_at DESC LIMIT 80"
].join(' ');
const publicURL=url=>typeof url==='string'&&/^https:\/\/www\.patreon\.com\/posts\/\d{1,20}$/.test(url)?url:null;
const draftURL=id=>typeof id==='string'&&/^\d{1,20}$/.test(id)?'https://www.patreon.com/PackOne/posts/'+id+'/edit':null;
export async function editorialOperationsStatus(query,{owner,now}){
 const [calendar,settings,history,notice]=await Promise.all([
  editorialCalendar(query,now),
  query('SELECT kind,paused,resume_after::text FROM patreon_editorial_schedule ORDER BY kind'),
  query(HISTORY_SQL,[owner]),
  one(query,"SELECT n.notification_state FROM patreon_editorial_guide_notices n JOIN patreon_midseason_drafts d ON d.season_id=n.season_id AND d.evidence_sha256=n.evidence_sha256 JOIN draft_run_seasons s ON s.id=d.season_id WHERE s.end_date IS NULL AND d.state='draft' AND n.owner_auth_id=$1::uuid",[owner])
 ]);
 if(settings.rows.length!==4||new Set(settings.rows.map(r=>r.kind)).size!==4)fail('editorial-schedule-unavailable');
 const lanes=Object.fromEntries(settings.rows.map(r=>[r.kind,{paused:yes(r.paused),resumeAfter:r.resume_after||null}]));
 // Look up each exact calendar key, not a bounded recent-history slice.
 const entries=await Promise.all(calendar.map(async c=>{
  const r=await one(query,
   c.kind==='weekly'?"SELECT state FROM patreon_weekly_native_runs WHERE week_end=$1::date":
   c.kind==='pick-of-week'?"SELECT state FROM patreon_native_pick_runs WHERE publication_day=$1::date":
   "SELECT state FROM patreon_season_runs WHERE post_key=$1",[c.key]);
  const skip=!!await one(query,'SELECT 1 FROM patreon_editorial_skips WHERE kind=$1 AND receipt_key=$2',[c.kind,c.key]);
  const setting=lanes[c.kind],paused=setting.paused||!!(c.day&&setting.resumeAfter&&c.day<=setting.resumeAfter);
  return {...c,paused,skipped:skip,reserved:!!r,receiptState:r?.state||null,canSkip:!r&&!skip&&!c.missed&&c.guideState!=='rejected'};
 }));
 const skips=(await query('SELECT kind,receipt_key,due_on::text FROM patreon_editorial_skips ORDER BY created_at DESC LIMIT 40')).rows;
 return {status:'available',lanes,calendar:entries,guideNotice:notice?.notification_state||null,skips:skips.map(s=>({kind:s.kind,key:s.receipt_key,day:s.due_on})),
  history:history.rows.map(r=>({kind:r.kind,key:r.receipt_key,day:r.due_on,title:r.title,state:r.state,stage:r.last_status,registered:!!r.draft_id,saved:!!r.ready_at,ready:!!r.ready_at&&r.state==='handoff'&&r.last_status==='admitted',published:!!r.public_confirmed_at||r.state==='verified',ownerPublished:!!r.public_confirmed_at||r.last_status==='owner-published',textBlocks:Number(r.text_blocks),imageCount:Number(r.image_count),url:publicURL(r.public_url)||draftURL(r.draft_id),email:r.notification_state||null,recovery:!!r.recovery_requested_at}))};
}
export async function editorialOperationsAdmin(body,{query,owner,now=new Date()}){
 if(!await editorialOperationsAvailable(query))return {status:'schema-unavailable'};
 if(body.action==='draft-admin-operations-status'){
  fields(body,['action']);return editorialOperationsStatus(query,{owner,now});
 }
 if(body.action==='draft-admin-schedule'){
  fields(body,['action','kind','paused']);
  if(!EDITORIAL_KINDS.includes(body.kind)||typeof body.paused!=='boolean')fail('editorial-schedule-invalid',400);
  const row=await one(query,"UPDATE patreon_editorial_schedule SET paused=$2,resume_after=CASE WHEN paused AND NOT $2::boolean THEN (clock_timestamp() AT TIME ZONE 'America/Chicago')::date ELSE resume_after END,updated_at=clock_timestamp() WHERE kind=$1 RETURNING paused",[body.kind,body.paused]);
  if(!row)fail('editorial-schedule-unavailable');
  return {status:body.paused?'paused':'resumed-future'};
 }
 if(body.action==='draft-admin-skip'){
  fields(body,['action','kind','key','confirmed']);
  if(!EDITORIAL_KINDS.includes(body.kind)||typeof body.key!=='string'||body.confirmed!==true)fail('editorial-skip-invalid',400);
  const calendar=await editorialCalendar(query,now),c=calendar.find(r=>r.kind===body.kind&&r.key===body.key);
  if(!c||c.missed||c.guideState==='rejected')fail('editorial-skip-not-current-or-upcoming');
  const saved=await one(query,'SELECT pack1_patreon_editorial_skip($1,$2,$3::date) ok',[c.kind,c.key,c.day]);
  if(!yes(saved?.ok))fail('editorial-edition-already-reserved');
  return {status:'skipped'};
 }
 fail('editorial-operation-invalid',400);
}

// Preliminary guide approval mail is separate from a ready Patreon draft.
// Identical envelope retries only inside the provider idempotency window.
export async function notifyGuideApproval(query,{tokenHash,owner,env,envelopeFor,fetcher=fetch}){
 if(!await editorialOperationsAvailable(query))return {status:'not-available'};
 const rows=(await query("SELECT d.season_id,d.evidence_sha256,d.milestone::text FROM patreon_midseason_drafts d JOIN draft_run_seasons s ON s.id=d.season_id JOIN patreon_midseason_plans p ON p.season_id=d.season_id AND p.revision=d.plan_revision WHERE d.state='draft' AND s.end_date IS NULL LIMIT 2")).rows;
 if(rows.length!==1)return {status:'not-due'};
 const g=rows[0];
 if(!yes((await one(query,'SELECT pack1_patreon_editorial_allowed($1,$2,$3::date) ok',['midseason-guide','pack-one-season:guide:'+g.season_id,g.milestone]))?.ok))return {status:'not-due'};
 const envelope=envelopeFor(owner.email);
 if(!envelope)return {status:'notification-unavailable'};
 const args=[g.season_id,g.evidence_sha256,owner.owner_id,hash(JSON.stringify(envelope)),tokenHash,owner.email];
 await query("INSERT INTO patreon_editorial_guide_notices(season_id,evidence_sha256,owner_auth_id) VALUES($1,$2,$3::uuid) ON CONFLICT DO NOTHING",args.slice(0,3));
 const reserved=await one(query,"UPDATE patreon_editorial_guide_notices n SET notification_state='sending',notify_started_at=coalesce(notify_started_at,clock_timestamp()),last_attempt_at=clock_timestamp(),envelope_sha256=$4 WHERE season_id=$1 AND evidence_sha256=$2 AND owner_auth_id=$3::uuid AND notification_state IN ('pending','sending') AND (notify_started_at IS NULL OR notify_started_at>clock_timestamp()-interval '23 hours') AND (last_attempt_at IS NULL OR last_attempt_at<clock_timestamp()-interval '2 minutes') AND (envelope_sha256 IS NULL OR envelope_sha256=$4) AND EXISTS(SELECT 1 FROM patreon_weekly_publisher_pairing p JOIN pack1_admins a ON a.auth_user_id=p.owner_auth_id AND a.role='owner' JOIN neon_auth.\"user\" u ON u.id=p.owner_auth_id WHERE p.singleton AND p.token_sha256=$5 AND p.owner_auth_id=n.owner_auth_id AND u.\"emailVerified\"=true AND u.email=$6) AND EXISTS(SELECT 1 FROM patreon_midseason_drafts d JOIN draft_run_seasons s ON s.id=d.season_id JOIN patreon_midseason_plans p ON p.season_id=d.season_id AND p.revision=d.plan_revision WHERE d.season_id=n.season_id AND d.evidence_sha256=n.evidence_sha256 AND d.state='draft' AND s.end_date IS NULL AND pack1_patreon_editorial_allowed('midseason-guide','pack-one-season:guide:'||d.season_id,d.milestone)) RETURNING season_id",args);
 if(!reserved){
  await query("UPDATE patreon_editorial_guide_notices SET notification_state='attention' WHERE season_id=$1 AND evidence_sha256=$2 AND notification_state IN ('pending','sending') AND (owner_auth_id IS DISTINCT FROM $3::uuid OR (notification_state='sending' AND (notify_started_at<=clock_timestamp()-interval '23 hours' OR envelope_sha256 IS DISTINCT FROM $4)))",args.slice(0,4));
  return {status:'already-reserved'};
 }
 try{
  const r=await fetcher('https://api.resend.com/emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{authorization:'Bearer '+env.PACK1_RESULTS_RESEND_API_KEY,'content-type':'application/json','Idempotency-Key':'packone-guide-approval-'+hash(g.season_id+':'+g.evidence_sha256)},body:JSON.stringify(envelope)});
  if(!r.ok){
   if(r.status>=400&&r.status<500&&![408,409,429].includes(r.status))await query("UPDATE patreon_editorial_guide_notices SET notification_state='attention' WHERE season_id=$1 AND evidence_sha256=$2 AND notification_state='sending' AND envelope_sha256=$3",[args[0],args[1],args[3]]);
   return {status:'pending'};
  }
  const result=await r.json();
  if(typeof result?.id!=='string'||!result.id||result.id.length>200)return {status:'pending'};
  await query("UPDATE patreon_editorial_guide_notices SET notification_state='sent',notified_at=clock_timestamp(),provider_id=$3 WHERE season_id=$1 AND evidence_sha256=$2 AND notification_state='sending' AND envelope_sha256=$4",[args[0],args[1],result.id,args[3]]);
  return {status:'sent'};
 }catch{return {status:'pending'};}
}
