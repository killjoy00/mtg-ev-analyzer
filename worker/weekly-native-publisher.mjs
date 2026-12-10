// Owner-paired native recap protocol. Distinct receipts from legacy composites.
// No provider credentials or personal identifiers leave the server.
import {collectWeeklyRecap,weeklyDue,addDays,assertNamedPublicationTime} from '../scripts/pack-one-weekly-data.mjs';
import {buildWeeklyEditorial} from '../scripts/pack-one-weekly-editorial.mjs';
import {nativeHash,nativeTitle,nativeTextManifest,validateNativeMedia,checkNativePackage,nativeReviewStage,NATIVE_REVIEW_STAGES} from '../weekly-native-contract.mjs';
import {WEEKLY_HASH,validWeekEnd,publicLocator,recapTitle,uniquePlacements,validPublication} from '../weekly-patreon-contract.mjs';

const one=async(q,sql,args=[])=>(await q(sql,args)).rows[0]||null;
const yes=v=>v===true||v==='t'||v==='true';
const fail=(message,status=409)=>{throw Object.assign(Error(message),{weeklySafe:true,status});};
const fields=(body,allowed)=>{if(Object.keys(body).some(k=>!allowed.includes(k)))fail('native-invalid-request',400);};
const object=v=>typeof v==='string'?JSON.parse(v):v;
const columns='week_end::text,title,state,body_sha256,manifest_sha256,text_manifest,media_manifest,snapshot_ticket_sha256,claimed_at,admitted_at,last_status,public_url,published_at';
const receipt=(q,end)=>one(q,'SELECT '+columns+' FROM patreon_weekly_native_runs WHERE week_end=$1::date',[validWeekEnd(end)]);
const replacement=(q,end)=>one(q,'SELECT original_public_url FROM patreon_weekly_native_replacements WHERE week_end=$1::date AND expires_at>clock_timestamp()',[end]);
const due=async(q,end)=>yes((await one(q,'SELECT pack1_patreon_weekly_native_due($1::date) ok',[end]))?.ok);
const ready=async q=>yes((await one(q,"SELECT to_regclass('patreon_weekly_native_config') IS NOT NULL ok"))?.ok);
const recoveryReady=async q=>yes((await one(q,"SELECT to_regprocedure('pack1_patreon_weekly_native_rearm(date,text)') IS NOT NULL ok"))?.ok);
const enabled=async q=>yes((await one(q,'SELECT enabled FROM patreon_weekly_native_config WHERE singleton'))?.enabled);
const pending=r=>r&&['handoff','queued','review'].includes(r.state)&&r.admitted_at;
const readReceipt=r=>({week_end:r.week_end,title:r.title,state:r.state,last_status:r.last_status,body_sha256:r.body_sha256,manifest_sha256:r.manifest_sha256,text_manifest:object(r.text_manifest),media_manifest:object(r.media_manifest)});

async function absent(find,title,old){
 if(old){
  if(!publicLocator(old.original_public_url))fail('native-original-invalid');
  const id=old.original_public_url.split('/').at(-1);
  if(await find(recapTitle(old.week_end),{absentId:id}))fail('native-original-still-present');
 }
 if(await find(title))fail('native-existing-public-post');
}
async function checkDue(query,find,end,now){
 if(!await enabled(query)||!await due(query,end))fail('native-outside-window');
 await assertNamedPublicationTime(query,now);
 const old=await replacement(query,end);
 await absent(find,nativeTitle(end),old?{...old,week_end:end}:null);
}
export async function nativeAdminAction(body,{query,find,clock}){
 if(!await ready(query))return {status:'schema-unavailable'};
 switch(body.action){
  case 'native-admin-status':{
   fields(body,['action']);
   const latest=(await query('SELECT week_end::text,title,state,last_status,public_url,claimed_at,snapshot_ticket_sha256 FROM patreon_weekly_native_runs ORDER BY week_end DESC LIMIT 5')).rows;
   const legacy=(await query("SELECT week_end::text,state,public_url FROM patreon_weekly_runs WHERE admitted_at IS NOT NULL ORDER BY week_end DESC LIMIT 5")).rows;
   const replacements=(await query('SELECT week_end::text,original_public_url,expires_at FROM patreon_weekly_native_replacements ORDER BY week_end DESC LIMIT 5')).rows;
   return {status:'available',enabled:await enabled(query),recovery_ready:await recoveryReady(query),latest,legacy,replacements};
  }
  case 'native-admin-enable':
   fields(body,['action','enabled','editorConnected']);
   if(typeof body.enabled!=='boolean'||body.enabled&&body.editorConnected!==true)fail('native-editor-connection-required',400);
   await query('UPDATE patreon_weekly_native_config SET enabled=$1::boolean WHERE singleton',[body.enabled]);
   return {status:body.enabled?'native-enabled':'native-disabled'};
  case 'native-admin-authorize-replacement':{
   fields(body,['action','week_end','original_url','deletedConfirmed']);
   const end=validWeekEnd(body.week_end),url=publicLocator(body.original_url);
   if(end<'2026-12-06'||!url||body.deletedConfirmed!==true)fail('native-original-invalid',400);
   const legacy=await one(query,'SELECT title,state,public_url,admitted_at FROM patreon_weekly_runs WHERE week_end=$1::date',[end]);
   if(!legacy?.admitted_at||legacy.title!==recapTitle(end)||legacy.public_url&&legacy.public_url!==url||await receipt(query,end))fail('native-replacement-ineligible');
   // The campaign lookup scans all pages and rejects the old resource ID
   // even if its title was edited. Incomplete API reads fail closed.
   await absent(find,nativeTitle(end),{week_end:end,original_public_url:url});
   const saved=await one(query,"INSERT INTO patreon_weekly_native_replacements(week_end,original_public_url,expires_at) VALUES($1::date,$2,clock_timestamp()+interval '7 days') ON CONFLICT(week_end) DO UPDATE SET expires_at=excluded.expires_at WHERE patreon_weekly_native_replacements.original_public_url=excluded.original_public_url AND NOT EXISTS(SELECT 1 FROM patreon_weekly_native_runs WHERE week_end=$1::date) RETURNING week_end::text",[end,url]);
   if(!saved)fail('native-replacement-ineligible');
   return {status:'replacement-authorized',week_end:end};
  }
  case 'native-admin-rearm':{
   fields(body,['action','week_end','expected_ticket_sha256','cleanupConfirmed']);
   const end=validWeekEnd(body.week_end);
   if(body.cleanupConfirmed!==true||!WEEKLY_HASH.test(body.expected_ticket_sha256||''))fail('native-cleanup-confirmation-required',400);
   if(!await recoveryReady(query)||await enabled(query))fail('native-rearm-paused-required');
   const previous=await receipt(query,end);
   const old=await one(query,'SELECT original_public_url FROM patreon_weekly_native_replacements WHERE week_end=$1::date',[end]);
   if(!previous||!['claimed','handoff','queued','review'].includes(previous.state)||previous.public_url||previous.published_at||previous.snapshot_ticket_sha256!==body.expected_ticket_sha256||!old)fail('native-rearm-ineligible');
   // The official API rejects existing nonpublic/unpublished matches too.
   // Owner cleanup confirmation covers blank or renamed private drafts.
   await absent(find,nativeTitle(end),{...old,week_end:end});
   const saved=await one(query,'SELECT pack1_patreon_weekly_native_rearm($1::date,$2) ok',[end,body.expected_ticket_sha256]);
   if(!yes(saved?.ok))fail('native-rearm-ineligible');
   return {status:'retry-armed',week_end:end};
  }
  default:fail('native-invalid-request',400);
 }
}

export async function nativeDeviceAction(body,{query,find,clock,tokenHash,seal,open,collect=collectWeeklyRecap,draftMode=false}){
 if(!await ready(query))return {status:'schema-unavailable',pending:[]};
 const now=clock();
 const ticket=()=>{
  const data=open(body.ticket,{tokenHash,now,expectedVersion:4});
  if(data.title!==nativeTitle(data.end)||data.body_sha256!==nativeHash(data.text_manifest)||!Array.isArray(data.text_manifest)||data.text_manifest.length>4000)fail('native-ticket-invalid');
  return data;
 };
 const bound=async()=>{
  const d=ticket(),r=await receipt(query,d.end);
  if(!r||r.snapshot_ticket_sha256!==nativeHash(body.ticket)||r.body_sha256!==d.body_sha256||r.manifest_sha256!==body.manifest_sha256)fail('native-claim-mismatch');
  return {d,r};
 };
 switch(body.action){
  case 'native-status':{
   fields(body,['action']);
   const rows=(await query("SELECT "+columns+" FROM patreon_weekly_native_runs WHERE state IN ('handoff','queued','review') AND admitted_at IS NOT NULL ORDER BY week_end LIMIT 20")).rows;
   return {status:await enabled(query)?'native-enabled':'native-disabled',pending:rows.map(readReceipt)};
  }
  case 'native-prepare':{
   fields(body,['action']);
   if(!await enabled(query))return {status:'native-disabled'};
   const recovery=draftMode?null:await one(query,'SELECT a.week_end::text FROM patreon_weekly_native_replacements a WHERE a.expires_at>clock_timestamp() AND NOT EXISTS(SELECT 1 FROM patreon_weekly_native_runs r WHERE r.week_end=a.week_end) ORDER BY a.week_end LIMIT 1');
   const gate=recovery?{start:addDays(recovery.week_end,-6),end:recovery.week_end}:weeklyDue(now);
   if(!gate||gate.end<'2026-12-06')return {status:'outside-window'};
   const existing=await receipt(query,gate.end);
   if(existing)return {status:existing.state==='verified'?'already-verified':'receipt-exists'};
   if(!await due(query,gate.end))return {status:'review-required'};
   await checkDue(query,find,gate.end,now);
   const snapshot=await collect(query,gate,{now});
   const editorial=buildWeeklyEditorial(snapshot.article);
   const text_manifest=nativeTextManifest(editorial,gate.end,{flexibleSlots:draftMode}),body_sha256=nativeHash(text_manifest);
   const data={version:4,tokenHash,end:gate.end,title:editorial.title,expires:now.getTime()+20*60*1000,placements:uniquePlacements(snapshot.placements),text_manifest,body_sha256};
   return {status:'prepared',week_end:gate.end,title:editorial.title,body_sha256,article:snapshot.article,ticket:seal(data)};
  }
  case 'native-claim':{
   fields(body,['action','ticket','body_sha256','media_manifest','manifest_sha256']);
   const d=ticket();
   if(body.body_sha256!==d.body_sha256)fail('native-body-mismatch');
   const media=validateNativeMedia(body.media_manifest,d.text_manifest);
   if(body.manifest_sha256!==nativeHash(media))fail('native-manifest-mismatch');
   await checkDue(query,find,d.end,now);
   const r=await one(query,"INSERT INTO patreon_weekly_native_runs(week_end,title,state,body_sha256,manifest_sha256,text_manifest,media_manifest,snapshot_ticket_sha256) VALUES($1::date,$2,'claimed',$3,$4,$5::jsonb,$6::jsonb,$7) ON CONFLICT DO NOTHING RETURNING week_end::text",[d.end,d.title,d.body_sha256,body.manifest_sha256,JSON.stringify(d.text_manifest),JSON.stringify(media),nativeHash(body.ticket)]);
   return {status:r?'claimed':'receipt-exists'};
  }
  case 'native-admit':{
   fields(body,['action','ticket','manifest_sha256']);
   const {d,r}=await bound();
   if(r.state!=='claimed')fail('native-claim-mismatch');
   await checkDue(query,find,d.end,now);
   const admitted=await one(query,'SELECT pack1_patreon_weekly_native_admit($1::date,$2::jsonb) ok',[d.end,JSON.stringify(d.placements)]);
   return {status:yes(admitted?.ok)?'admitted':'identity-changed'};
  }
  case 'native-confirm':{
   fields(body,['action','ticket','manifest_sha256']);
   const {d,r}=await bound();
   if(r.state!=='handoff')fail('native-claim-mismatch');
   const old=await replacement(query,d.end);
   if(old&&await find(recapTitle(d.end),{absentId:old.original_public_url.split('/').at(-1)}))fail('native-original-still-present');
   const result=await one(query,'SELECT pack1_patreon_weekly_native_confirm($1::date,$2::jsonb) ok',[d.end,JSON.stringify(d.placements)]);
   return {status:yes(result?.ok)?'publish-confirmed':'identity-changed'};
  }
  case 'native-queued':
  case 'native-review':{
   fields(body,body.action==='native-review'?['action','ticket','manifest_sha256','failure_stage']:['action','ticket','manifest_sha256']);
   const {d,r}=await bound();
   if(body.action==='native-queued'){
    if(r.state==='queued'||r.state==='verified')return {status:'queued-awaiting-verification'};
    const queued=await one(query,"UPDATE patreon_weekly_native_runs SET state='queued',last_status='queued' WHERE week_end=$1::date AND state='handoff' AND last_status='publish-confirmed' AND snapshot_ticket_sha256=$2 RETURNING state",[d.end,nativeHash(body.ticket)]);
    if(!queued)fail('native-publish-confirmation-required');
   }else {
    if(body.failure_stage!==undefined&&!NATIVE_REVIEW_STAGES.includes(body.failure_stage))fail('native-invalid-request',400);
    const stage=nativeReviewStage(body.failure_stage);
    await query("UPDATE patreon_weekly_native_runs SET state='review',last_status=CASE WHEN last_status IN ('publish-confirmed','queued') THEN 'review-after-confirm-' ELSE 'review-before-confirm-' END||$3 WHERE week_end=$1::date AND state IN ('claimed','handoff','queued') AND snapshot_ticket_sha256=$2",[d.end,nativeHash(body.ticket),stage]);
   }
   return {status:body.action==='native-queued'?'queued-awaiting-verification':'review-required'};
  }
  case 'native-find':{
   fields(body,['action','week_end']);
   const r=await receipt(query,body.week_end);
   if(!pending(r))fail('native-receipt-not-pending');
   const found=await find(r.title);
   return {found:found?{title:r.title,...validPublication(found,r,clock())}:null};
  }
  case 'native-finish':{
   fields(body,['action','week_end','url','publishedAt','body_sha256','manifest_sha256','visualVerified']);
   const r=await receipt(query,body.week_end);
   if(r?.state==='verified')return {status:'already-verified'};
   if(!pending(r)||body.visualVerified!==true||r.body_sha256!==body.body_sha256||r.manifest_sha256!==body.manifest_sha256||!checkNativePackage(readReceipt(r)))fail('native-receipt-not-verified');
   const found=validPublication(await find(r.title),r,clock());
   if(found.url!==body.url||found.publishedAt!==body.publishedAt)fail('native-receipt-not-verified');
   const done=await one(query,'SELECT pack1_patreon_weekly_native_finish($1::date,$2,$3::timestamptz) ok',[r.week_end,found.url,found.publishedAt]);
   if(!yes(done?.ok))fail('native-receipt-not-verified');
   return {status:'verified'};
  }
  default:fail('native-invalid-request',400);
 }
}
