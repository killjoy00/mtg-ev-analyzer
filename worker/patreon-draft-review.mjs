// Owner-paired saved-draft ledger and operational review notification.
// No named article content, addresses, tickets or private URLs in logs.
import {createHash} from 'node:crypto';
import {editorialOperationsAdmin,editorialOperationsAvailable,notifyGuideApproval} from './patreon-editorial-operations.mjs';
import {findRegisteredPatreonPublications} from '../patreon-post-read.mjs';
import {validWeekEnd,validSeasonKey,WEEKLY_HASH} from '../weekly-patreon-contract.mjs';
import {weeklyDue} from '../scripts/pack-one-weekly-data.mjs';
import {nativeTitle} from '../weekly-native-contract.mjs';
const one=async(q,sql,args=[])=>(await q(sql,args)).rows[0]||null;
const yes=x=>x===true||x==='t'||x==='true';
const hash=x=>createHash('sha256').update(x).digest('hex');
const fail=(message,status=409)=>{throw Object.assign(Error(message),{weeklySafe:true,status});};
const fields=(b,keys)=>{if(!b||Object.keys(b).some(k=>!keys.includes(k)))fail('draft-invalid-request',400);};
const labels={'weekly':'Weekly','pick-of-week':'Pick of the Week','season-results':'Season Results & Awards','midseason-guide':'Midseason Set Guide'};
const shapes={
 weekly:{version:4,table:'patreon_weekly_native_runs',key:'week_end',cast:'::date',body:'body_sha256',manifest:'manifest_sha256',names:'patreon_weekly_native_pending_names'},
 'pick-of-week':{version:7,table:'patreon_native_pick_runs',key:'publication_day',cast:'::date',body:'body_sha256',manifest:'manifest_sha256'},
 'season-results':{version:5,table:'patreon_season_runs',key:'post_key',cast:'',body:'native_body_sha256',manifest:'native_manifest_sha256',names:'patreon_season_pending_names'},
 'midseason-guide':{version:6,table:'patreon_season_runs',key:'post_key',cast:'',body:'native_body_sha256',manifest:'native_manifest_sha256'}
};
const shape=kind=>{if(!Object.hasOwn(shapes,kind))fail('draft-invalid-kind',400);return shapes[kind];};
export function draftEdition(kind,data){
 shape(kind);
 const key=kind==='weekly'?validWeekEnd(data.end):kind==='pick-of-week'?data.publication_day:validSeasonKey(data.postKey);
 if(kind==='pick-of-week'&&(!/^20\d\d-\d\d-\d\d$/.test(key)||!Number.isFinite(Date.parse(key+'T12:00:00Z'))||new Date(key+'T12:00:00Z').toISOString().slice(0,10)!==key||new Date(key+'T12:00:00Z').getUTCDay()!==3))fail('draft-invalid-edition');
 if(kind==='season-results'&&!key.startsWith('pack-one-season:results:')||kind==='midseason-guide'&&!key.startsWith('pack-one-season:guide:'))fail('draft-invalid-edition');
 return {key,edition:kind+':'+key};
}
export async function draftReviewPolicy(query){
 const available=await one(query,"SELECT to_regclass('public.patreon_editorial_review_config') IS NOT NULL AS ready");
 if(!yes(available?.ready))return {available:false,active:false,from:null};
 const config=await one(query,"SELECT enabled_from::text AS enabled_from,enabled_from<=(clock_timestamp() AT TIME ZONE 'America/Los_Angeles')::date AS active FROM patreon_editorial_review_config WHERE singleton");
 if(!config)fail('draft-configuration-missing',503);
 return {available:true,active:yes(config.active),from:config.enabled_from};
}
export const draftWriteAction=action=>typeof action==='string'&&/^(?:native|pick-native|season-native|season-guide-native)-(?:status|prepare|claim|admit|review|find|finish)$/.test(action);
export const automaticMutation=action=>typeof action==='string'&&/^(?:(?:native|pick-native|season|season-native|season-guide-native|lab)-)?(?:prepare|claim|admit|confirm|queued)$/.test(action);
function scoped(s,kind,alias='r'){
 return s.table==='patreon_season_runs'?" AND "+alias+".transport='native' AND "+alias+".kind='"+kind+"'":'';
}
const ownerSQL="SELECT p.owner_auth_id::text AS owner_id,u.email FROM patreon_weekly_publisher_pairing p JOIN pack1_admins a ON a.auth_user_id=p.owner_auth_id AND a.role='owner' JOIN neon_auth.\"user\" u ON u.id=p.owner_auth_id WHERE p.singleton AND p.token_sha256=$1 AND p.notice_confirmed_at IS NOT NULL AND u.\"emailVerified\"=true";
const validEmail=x=>typeof x==='string'&&x.length<=320&&/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(x);
async function receipt(query,kind,key){
 const s=shape(kind);
 return one(query,"SELECT r.title,r.state,r.last_status,r.admitted_at,r.snapshot_ticket_sha256,r."+s.body+" AS body_sha256,r."+s.manifest+" AS manifest_sha256 FROM "+s.table+" r WHERE r."+s.key+"=$1"+s.cast+scoped(s,kind),[key]);
}
async function currentNames(query,kind,key,expected=null){
 const s=shape(kind);
 if(!s.names)return expected===null||expected.length===0;
 const row=await one(query,"SELECT count(*)::int AS total,count(*) FILTER(WHERE p.auth_user_id IS NULL OR p.deletion_requested_at IS NOT NULL OR pack1_identity_attachment_allowed(p.auth_user_id) IS DISTINCT FROM true OR pack1_results_publishable_name(p.auth_user_id) IS DISTINCT FROM p.name_to_remove)::int AS blocked"+(expected===null?"":",count(*) FILTER(WHERE EXISTS(SELECT 1 FROM jsonb_to_recordset($2::jsonb) AS x(auth_id uuid,name text) WHERE x.auth_id=p.auth_user_id AND x.name=p.name_to_remove))::int AS matched")+" FROM "+s.names+" p WHERE p."+s.key+"=$1"+s.cast,expected===null?[key]:[key,JSON.stringify(expected)]);
 return row&&Number(row.blocked)===0&&(expected===null||Number(row.total)===expected.length&&Number(row.matched)===expected.length);
}
const sameDraft=(r,p)=>r&&r.edition_key===p.edition&&r.draft_id===p.draftId&&r.ticket_sha256===p.ticketHash&&r.body_sha256===p.bodyHash&&r.manifest_sha256===p.manifestHash&&r.owner_auth_id===p.ownerId;
function mailEnvelope(row,email,env){
 const sender=String(env.PACK1_RESULTS_SENDER_EMAIL||''),name=String(env.PACK1_RESULTS_SENDER_NAME||'');
 if(!String(env.PACK1_RESULTS_RESEND_API_KEY||'').startsWith('re_')||!validEmail(sender)||!name||name.length>200||/[\r\n<>]/.test(name))return null;
 return {from:name+' <'+sender+'>',to:[email],subject:'Pack One: '+labels[row.kind]+' draft ready',text:row.title+' is saved in Patreon and ready for review. The publisher did not publish it.\n\nReview draft: https://www.patreon.com/PackOne/posts/'+row.draft_id+'/edit\n\nBefore publishing a named article, confirm current name permissions in Pack One Patreon admin. Edit and publish from Patreon when ready.'};
}
export async function notifyEditorialDrafts(query,{tokenHash,env=process.env,fetcher=fetch}){
 const owner=await one(query,ownerSQL,[tokenHash]);
 if(!validEmail(owner?.email))return {status:'notification-unavailable'};
 const rows=(await query("SELECT edition_key,kind,receipt_key,title,draft_id,ticket_sha256,body_sha256,manifest_sha256 FROM patreon_editorial_drafts WHERE owner_auth_id=$1::uuid AND ready_at IS NOT NULL AND public_confirmed_at IS NULL AND notification_state IN ('pending','sending') ORDER BY ready_at LIMIT 4",[owner.owner_id])).rows;
 let sent=0,attention=0;
 for(const row of rows){
  const r=await receipt(query,row.kind,row.receipt_key);
  if(!r||r.state!=='handoff'||r.last_status!=='admitted'||r.snapshot_ticket_sha256!==row.ticket_sha256||r.body_sha256!==row.body_sha256||r.manifest_sha256!==row.manifest_sha256||!await currentNames(query,row.kind,row.receipt_key)){
   await query("UPDATE patreon_editorial_drafts SET notification_state='attention' WHERE edition_key=$1 AND notification_state IN ('pending','sending')",[row.edition_key]);attention++;continue;
  }
  const envelope=mailEnvelope(row,owner.email,env);
  if(!envelope)return {status:'notification-unavailable',sent,attention};
  const digest=hash(JSON.stringify(envelope));
  // Re-read the verified owner destination. A changed pairing/address or
  // envelope cannot reuse a prior send. Resend idempotency lasts 24h; the
  // conservative 23h window never retries an ambiguous older submission.
  const reserved=await one(query,"UPDATE patreon_editorial_drafts d SET notification_state='sending',notify_started_at=coalesce(notify_started_at,clock_timestamp()),last_attempt_at=clock_timestamp(),envelope_sha256=$2 WHERE edition_key=$1 AND owner_auth_id=$3::uuid AND ready_at IS NOT NULL AND public_confirmed_at IS NULL AND notification_state IN ('pending','sending') AND (notify_started_at IS NULL OR notify_started_at>clock_timestamp()-interval '23 hours') AND (last_attempt_at IS NULL OR last_attempt_at<clock_timestamp()-interval '2 minutes') AND (envelope_sha256 IS NULL OR envelope_sha256=$2) AND EXISTS(SELECT 1 FROM patreon_weekly_publisher_pairing p JOIN pack1_admins a ON a.auth_user_id=p.owner_auth_id AND a.role='owner' JOIN neon_auth.\"user\" u ON u.id=p.owner_auth_id WHERE p.singleton AND p.token_sha256=$4 AND p.owner_auth_id=d.owner_auth_id AND u.\"emailVerified\"=true AND u.email=$5) RETURNING edition_key",[row.edition_key,digest,owner.owner_id,tokenHash,owner.email]);
  if(!reserved){
   await query("UPDATE patreon_editorial_drafts SET notification_state='attention' WHERE edition_key=$1 AND notification_state='sending' AND (notify_started_at<=clock_timestamp()-interval '23 hours' OR envelope_sha256 IS DISTINCT FROM $2)",[row.edition_key,digest]);
   continue;
  }
  try{
   const response=await fetcher('https://api.resend.com/emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{authorization:'Bearer '+env.PACK1_RESULTS_RESEND_API_KEY,'content-type':'application/json','Idempotency-Key':'packone-draft-'+hash(row.edition_key+':'+row.draft_id+':'+row.ticket_sha256)},body:JSON.stringify(envelope)});
   if(!response.ok){
    if(response.status>=400&&response.status<500&&![408,409,429].includes(response.status)){await query("UPDATE patreon_editorial_drafts SET notification_state='attention' WHERE edition_key=$1 AND notification_state='sending'",[row.edition_key]);attention++;}
    continue;
   }
   const result=await response.json();
   if(typeof result?.id!=='string'||!result.id||result.id.length>200)continue;
   await query("UPDATE patreon_editorial_drafts SET notification_state='sent',notified_at=clock_timestamp(),provider_id=$2 WHERE edition_key=$1 AND notification_state='sending' AND envelope_sha256=$3",[row.edition_key,result.id,digest]);sent++;
  }catch{/* Ambiguous send: retry the identical envelope only inside the bounded idempotency window. */}
 }
 return {status:'notifications-checked',sent,attention};
}
// One bounded campaign scan, at most every 15 minutes per registered draft.
// A missing/unpublished post never releases the edition's reservation.
export async function reconcileEditorialPublications(query,{tokenHash,env=process.env,read=findRegisteredPatreonPublications}){
 const owner=await one(query,ownerSQL,[tokenHash]);
 if(!owner?.owner_id)fail('draft-owner-email-unverified');
 const rows=(await query("WITH due AS (SELECT edition_key FROM patreon_editorial_drafts WHERE owner_auth_id=$1::uuid AND public_confirmed_at IS NULL AND (last_public_check_at IS NULL OR last_public_check_at<=clock_timestamp()-interval '15 minutes') ORDER BY last_public_check_at NULLS FIRST,created_at LIMIT 20 FOR UPDATE SKIP LOCKED) UPDATE patreon_editorial_drafts d SET last_public_check_at=clock_timestamp() FROM due WHERE d.edition_key=due.edition_key RETURNING d.edition_key,d.draft_id",[owner.owner_id])).rows;
 if(!rows.length)return {status:'public-readback-checked',observed:0};
 const byId=new Map(rows.map(r=>[r.draft_id,r]));
 if(byId.size!==rows.length)fail('draft-public-readback-invalid');
 const found=await read({ids:[...byId.keys()],token:env.PACKONE_WEEKLY_PATREON_READ_TOKEN});
 if(!Array.isArray(found)||found.length>rows.length||new Set(found.map(x=>x.id)).size!==found.length||
    found.some(x=>!byId.has(x.id)||x.url!=='https://www.patreon.com/posts/'+x.id||!Number.isFinite(Date.parse(x.publishedAt))))fail('draft-public-readback-invalid');
 let observed=0;
 for(const item of found){
  const row=byId.get(item.id);
  const saved=await one(query,"SELECT pack1_patreon_editorial_record_publication($1,$2::uuid,$3,$4,$5::timestamptz) ok",[row.edition_key,owner.owner_id,item.id,item.url,item.publishedAt]);
  if(yes(saved?.ok))observed++;
 }
 return {status:'public-readback-checked',observed};
}
export async function draftReviewDevice(body,{query,tokenHash,open,clock=()=>new Date(),env,policy}){
 if(!policy?.active)fail('draft-only-not-enabled');
 if(body.action==='draft-public-readback'){fields(body,['action']);return reconcileEditorialPublications(query,{tokenHash,env});}
 if(body.action==='draft-notify'){
  fields(body,['action']);
  const result=await notifyEditorialDrafts(query,{tokenHash,env});
  // Approval notification is deliberately independent of draft-ready mail.
  // A failure must not suppress already-completed draft email reporting.
  try{
   if(await editorialOperationsAvailable(query)){
    const owner=await one(query,ownerSQL,[tokenHash]);
    if(validEmail(owner?.email))await notifyGuideApproval(query,{tokenHash,owner,env,envelopeFor:email=>{
     const base=mailEnvelope({kind:'midseason-guide',title:'Guide approval',draft_id:'1'},email,env);
     return base?{...base,subject:'Pack One: Midseason guide ready for approval',text:'The midseason guide is ready for your preliminary evidence review. No Patreon draft has been created yet.\n\nReview the exact guide: https://packone.pro/admin/?area=patreon#season-patreon-controls\n\nAfter you approve it, the publisher can prepare a Patreon draft and send the usual draft-ready email.'}:null;
    }});
   }
  }catch{/* Guide delivery is retried only under its own ledger. */}
  return result;
 }
 if(body.action==='draft-overview'){
  fields(body,['action']);
  const owner=await one(query,ownerSQL,[tokenHash]);
  if(!owner?.owner_id)fail('draft-owner-email-unverified');
  const rows=(await query("SELECT DISTINCT ON (kind) kind,receipt_key,ready_at,public_confirmed_at FROM patreon_editorial_drafts WHERE owner_auth_id=$1::uuid ORDER BY kind,created_at DESC",[owner.owner_id])).rows;
  const lanes={};
  for(const row of rows){
   const r=await receipt(query,row.kind,row.receipt_key);
   if(row.public_confirmed_at)lanes[row.kind]='owner-published';
   else if(r?.state==='verified')lanes[row.kind]='already-verified';
   else if(r?.state==='handoff'&&r.last_status==='admitted'&&row.ready_at&&await currentNames(query,row.kind,row.receipt_key))lanes[row.kind]='draft-ready';
   else lanes[row.kind]='draft-incomplete';
  }
  const mail=await one(query,"SELECT count(*) FILTER(WHERE notification_state='attention')::int AS attention,count(*) FILTER(WHERE notification_state IN ('pending','sending'))::int AS pending,count(*) FILTER(WHERE notification_state='sent')::int AS sent FROM patreon_editorial_drafts WHERE owner_auth_id=$1::uuid AND ready_at IS NOT NULL AND public_confirmed_at IS NULL",[owner.owner_id]);
  const email=Number(mail?.attention)>0?'email-attention':Number(mail?.pending)>0?'email-pending':Number(mail?.sent)>0?'email-sent':'email-none';
  return {status:'draft-overview',lanes,email};
 }
 fields(body,['action','kind','ticket','manifest_sha256','draftId','savedVerified']);
 const ready=body.action==='draft-ready';
 if(!['draft-register','draft-ready'].includes(body.action)||!/^\d{1,20}$/.test(body.draftId||'')||!WEEKLY_HASH.test(body.manifest_sha256||'')||ready&&body.savedVerified!==true||!ready&&body.savedVerified!==undefined)fail('draft-invalid-request',400);
 const kind=body.kind,s=shape(kind),d=open(body.ticket,{tokenHash,now:clock(),expectedVersion:s.version});
 const {key,edition}=draftEdition(kind,d);
 const owner=await one(query,ownerSQL,[tokenHash]);
 if(!validEmail(owner?.email))fail('draft-owner-email-unverified');
 const r=await receipt(query,kind,key),ticketHash=hash(body.ticket);
 if(!r||r.state!=='handoff'||r.last_status!=='admitted'||!r.admitted_at||r.snapshot_ticket_sha256!==ticketHash||r.body_sha256!==d.body_sha256||r.manifest_sha256!==body.manifest_sha256||r.title!==d.title)fail('draft-receipt-mismatch');
 if(!await currentNames(query,kind,key,d.placements))fail('draft-consent-changed');
 const p={edition,draftId:body.draftId,ticketHash,bodyHash:d.body_sha256,manifestHash:body.manifest_sha256,ownerId:owner.owner_id};
 if(!ready){
  await query("INSERT INTO patreon_editorial_drafts(edition_key,kind,receipt_key,title,owner_auth_id,draft_id,ticket_sha256,body_sha256,manifest_sha256) SELECT $1,$2,$3,$4,p.owner_auth_id,$6,$7,$8,$9 FROM patreon_weekly_publisher_pairing p JOIN pack1_admins a ON a.auth_user_id=p.owner_auth_id AND a.role='owner' WHERE p.singleton AND p.owner_auth_id=$5::uuid AND p.token_sha256=$10 AND p.notice_confirmed_at IS NOT NULL ON CONFLICT DO NOTHING",[edition,kind,key,d.title,owner.owner_id,p.draftId,ticketHash,p.bodyHash,p.manifestHash,tokenHash]);
 }else{
  await query("UPDATE patreon_editorial_drafts d SET ready_at=coalesce(ready_at,clock_timestamp()) WHERE edition_key=$1 AND draft_id=$2 AND ticket_sha256=$3 AND body_sha256=$4 AND manifest_sha256=$5 AND owner_auth_id=$6::uuid AND EXISTS(SELECT 1 FROM patreon_weekly_publisher_pairing p JOIN pack1_admins a ON a.auth_user_id=p.owner_auth_id AND a.role='owner' WHERE p.singleton AND p.token_sha256=$7 AND p.owner_auth_id=d.owner_auth_id AND p.notice_confirmed_at IS NOT NULL)",[edition,p.draftId,ticketHash,p.bodyHash,p.manifestHash,p.ownerId,tokenHash]);
 }
 const saved=await one(query,"SELECT edition_key,draft_id,ticket_sha256,body_sha256,manifest_sha256,owner_auth_id::text,ready_at FROM patreon_editorial_drafts WHERE edition_key=$1",[edition]);
 if(!sameDraft(saved,p)||ready&&!saved.ready_at)fail('draft-receipt-conflict');
 return {status:ready?'draft-ready':'draft-registered'};
}
const weeklyRetryAvailable=async query=>yes((await one(query,"SELECT to_regprocedure('public.pack1_patreon_weekly_retry_unregistered(date,text)') IS NOT NULL ok"))?.ok);
async function weeklyRetryCandidate(query,week,now){
 if(weeklyDue(now)?.end!==week||!await weeklyRetryAvailable(query))return null;
 return one(query,`SELECT r.title,r.snapshot_ticket_sha256 FROM patreon_weekly_native_runs r
  WHERE r.week_end=$1::date AND r.state='review' AND r.last_status='review-before-confirm-create'
  AND r.admitted_at IS NOT NULL AND r.claimed_at+interval '20 minutes'<=clock_timestamp()
  AND r.public_url IS NULL AND r.published_at IS NULL AND r.verified_at IS NULL
  AND pack1_patreon_weekly_retry_window(r.week_end,clock_timestamp())
  AND EXISTS(SELECT 1 FROM patreon_weekly_native_config WHERE singleton AND enabled)
  AND EXISTS(SELECT 1 FROM patreon_editorial_schedule s WHERE s.kind='weekly' AND NOT s.paused AND (s.resume_after IS NULL OR r.week_end+1>s.resume_after))
  AND NOT EXISTS(SELECT 1 FROM patreon_editorial_skips WHERE kind='weekly' AND receipt_key=r.week_end::text)
  AND NOT EXISTS(SELECT 1 FROM patreon_editorial_drafts WHERE kind='weekly' AND receipt_key=r.week_end::text)
  AND NOT EXISTS(SELECT 1 FROM patreon_weekly_native_replacements WHERE week_end=r.week_end)
  AND NOT EXISTS(SELECT 1 FROM patreon_weekly_runs WHERE week_end=r.week_end)
  AND NOT EXISTS(SELECT 1 FROM patreon_weekly_native_retired_attempts WHERE week_end=r.week_end)
  AND NOT EXISTS(SELECT 1 FROM patreon_weekly_native_pending_names p WHERE p.week_end=r.week_end AND (p.auth_user_id IS NULL OR p.deletion_requested_at IS NOT NULL))`,[week]);
}
export async function draftReviewAdmin(body,{query,owner,policy,env=process.env,clock=()=>new Date(),read=findRegisteredPatreonPublications,find}){
 if(['draft-admin-operations-status','draft-admin-schedule','draft-admin-skip'].includes(body.action)){
  if(!policy.available)return {status:'schema-unavailable'};
  if(body.action!=='draft-admin-operations-status'&&!policy.active)fail('draft-only-not-enabled',409);
  const result=await editorialOperationsAdmin(body,{query,owner,now:clock()});
  if(body.action==='draft-admin-operations-status'&&result.status==='available'){
   for(const r of result.history){
    if(r.registered&&!r.published)r.namesCurrent=!!await currentNames(query,r.kind,r.key);
    if(policy.active&&r.kind==='weekly'&&!r.registered&&r.state==='review'&&r.stage==='review-before-confirm-create'){
     const candidate=await weeklyRetryCandidate(query,r.key,clock());
     r.retryAvailable=!!candidate&&candidate.title===nativeTitle(r.key);
    }
   }
   if(await weeklyRetryAvailable(query))result.retiredWeeklyAttempts=(await query("SELECT (week_end+1)::text AS day FROM patreon_weekly_native_retired_attempts WHERE receipt->>'last_status'='review-before-confirm-create' ORDER BY retired_at DESC LIMIT 5")).rows;
  }
  return result;
 }
 if(body.action==='draft-admin-retry-unregistered-weekly'){
  fields(body,['action','weekEnd','publisherStopped','cleanupConfirmed','editorTestPassed']);
  if(!policy.active||body.publisherStopped!==true||body.cleanupConfirmed!==true||body.editorTestPassed!==true)
   fail('weekly-retry-confirmation-required',400);
  let week;try{week=validWeekEnd(body.weekEnd);}catch{fail('weekly-retry-ineligible',400);}
  const paired=await one(query,"SELECT 1 FROM patreon_weekly_publisher_pairing p JOIN pack1_admins a ON a.auth_user_id=p.owner_auth_id AND a.role='owner' WHERE p.singleton AND p.owner_auth_id=$1::uuid AND p.notice_confirmed_at IS NOT NULL",[owner]);
  if(!paired||typeof find!=='function')fail('weekly-retry-ineligible');
  const candidate=await weeklyRetryCandidate(query,week,clock());
  if(!candidate||candidate.title!==nativeTitle(week)||!WEEKLY_HASH.test(candidate.snapshot_ticket_sha256||''))fail('weekly-retry-ineligible');
  // Official complete campaign scan; a private/unpublished match or any read
  // failure also refuses recovery. Owner's library inspection covers blank or
  // renamed drafts that the API might not enumerate.
  if(await find(candidate.title)!==null)fail('weekly-retry-existing-post');
  const result=await one(query,'SELECT pack1_patreon_weekly_retry_unregistered($1::date,$2) ok',[week,candidate.snapshot_ticket_sha256]);
  if(!yes(result?.ok))fail('weekly-retry-ineligible');
  return {status:'weekly-retry-authorized'};
 }
 if(['draft-admin-recover','draft-admin-check-publication'].includes(body.action)){
  if(!policy.active||!await editorialOperationsAvailable(query))fail('draft-operations-unavailable');
  const recovering=body.action==='draft-admin-recover';
  fields(body,recovering?['action','edition','draftId','publisherPaused','confirmed']:['action','edition','draftId']);
  if(typeof body.edition!=='string'||body.edition.length>180||typeof body.draftId!=='string'||!/^\d{1,20}$/.test(body.draftId)||recovering&&(body.publisherPaused!==true||body.confirmed!==true))fail('draft-recovery-confirmation-required',400);
  const d=await one(query,"SELECT edition_key,kind,receipt_key,title,draft_id,ticket_sha256,body_sha256,manifest_sha256,ready_at,created_at,public_confirmed_at FROM patreon_editorial_drafts WHERE edition_key=$1 AND owner_auth_id=$2::uuid AND draft_id=$3",[body.edition,owner,body.draftId]);
  if(!d||d.public_confirmed_at)fail('draft-recovery-ineligible');
  const r=await receipt(query,d.kind,d.receipt_key);
  if(!r||r.title!==d.title||r.snapshot_ticket_sha256!==d.ticket_sha256||r.body_sha256!==d.body_sha256||r.manifest_sha256!==d.manifest_sha256||!r.admitted_at||!['handoff','queued','review','verified'].includes(r.state))fail('draft-receipt-mismatch');
  if(recovering){
   // Owner may inspect and manually finish the SAME draft only. This never
   // marks ready, resets a claim, resends mail, or grants Publish permission.
   if(d.ready_at||r.state==='verified'||!await currentNames(query,d.kind,d.receipt_key))fail('draft-recovery-ineligible');
   const saved=await one(query,"UPDATE patreon_editorial_drafts SET recovery_requested_at=coalesce(recovery_requested_at,clock_timestamp()) WHERE edition_key=$1 AND owner_auth_id=$2::uuid AND draft_id=$3 AND ready_at IS NULL AND public_confirmed_at IS NULL AND ticket_sha256=$4 RETURNING edition_key",[d.edition_key,owner,d.draft_id,d.ticket_sha256]);
   if(!saved)fail('draft-recovery-ineligible');
   return {status:'manual-review-recorded',url:'https://www.patreon.com/PackOne/posts/'+d.draft_id+'/edit'};
  }
  // A bounded official read of the exact registered ID, not a title search.
  // Missing means unconfirmed, never permission to recreate.
  const found=await read({ids:[d.draft_id],token:env.PACKONE_WEEKLY_PATREON_READ_TOKEN});
  if(!Array.isArray(found)||found.length>1||found.some(x=>x.id!==d.draft_id||x.url!=='https://www.patreon.com/posts/'+d.draft_id||!Number.isFinite(Date.parse(x.publishedAt))))fail('draft-public-readback-invalid');
  if(!found.length)return {status:'publication-unconfirmed'};
  const item=found[0],saved=await one(query,"SELECT pack1_patreon_editorial_record_publication($1,$2::uuid,$3,$4,$5::timestamptz) ok",[d.edition_key,owner,d.draft_id,item.url,item.publishedAt]);
  if(!yes(saved?.ok))fail('draft-public-readback-invalid');
  return {status:'owner-published'};
 }
 if(!policy.available)return {status:'schema-unavailable'};
 if(body.action==='draft-admin-status'){
  fields(body,['action']);
  const rows=(await query("SELECT edition_key,kind,receipt_key,title,draft_id,ready_at,notification_state,public_confirmed_at,public_url FROM patreon_editorial_drafts WHERE owner_auth_id=$1::uuid ORDER BY created_at DESC LIMIT 20",[owner])).rows;
  const drafts=[];
  for(const r of rows)drafts.push({edition:r.edition_key,title:r.title,url:r.public_confirmed_at?r.public_url:'https://www.patreon.com/PackOne/posts/'+r.draft_id+'/edit',ready:!!r.ready_at,published:!!r.public_confirmed_at,notification:r.notification_state,namesCurrent:r.public_confirmed_at?null:!!await currentNames(query,r.kind,r.receipt_key)});
  return {status:'available',enabled:policy.active,from:policy.from,drafts};
 }
 if(body.action!=='draft-admin-enable')fail('draft-invalid-request',400);
 fields(body,['action','editorConnected','oldWritersStopped','draftOnly']);
 if(body.editorConnected!==true||body.oldWritersStopped!==true||body.draftOnly!==true)fail('draft-activation-confirmation-required',400);
 const row=await one(query,"SELECT u.email FROM neon_auth.\"user\" u JOIN pack1_admins a ON a.auth_user_id=u.id AND a.role='owner' JOIN patreon_weekly_publisher_pairing p ON p.owner_auth_id=u.id AND p.singleton AND p.notice_confirmed_at IS NOT NULL WHERE u.id=$1::uuid AND u.\"emailVerified\"=true",[owner]);
 if(!validEmail(row?.email))fail('draft-owner-email-unverified');
 if(!mailEnvelope({kind:'weekly',title:'Configuration check',draft_id:'1'},row.email,env))fail('draft-notification-unavailable');
 // One-way cutover. Do not silently restore automatic publishing by
 // switching this off. Future transport cutovers still require their gates.
 await query("WITH activated AS (UPDATE patreon_editorial_review_config SET enabled_from=coalesce(enabled_from,(clock_timestamp() AT TIME ZONE 'America/Los_Angeles')::date) WHERE singleton RETURNING enabled_from), weekly AS (UPDATE patreon_weekly_native_config SET enabled=true WHERE singleton AND EXISTS(SELECT 1 FROM activated) RETURNING singleton) UPDATE patreon_season_config SET results_enabled_from=coalesce(results_enabled_from,(SELECT enabled_from FROM activated)),native_guides_enabled_from=coalesce(native_guides_enabled_from,(SELECT enabled_from FROM activated)) WHERE singleton AND EXISTS(SELECT 1 FROM weekly)");
 return {status:'draft-only-enabled'};
}
