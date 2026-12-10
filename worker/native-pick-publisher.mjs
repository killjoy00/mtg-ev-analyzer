// Owner-paired, aggregate-only Pick protocol. No browser or provider
// credentials leave the existing server. The immutable Wednesday feed
// and edition-specific API readback are authoritative, not the title.
import {buildNativePickEditorial,additionalNativeTextManifest,checkNativePickFeed,pickWindow} from '../patreon-native-additional-contract.mjs';
import {nativePickEdition} from '../patreon-native-pick-policy.mjs';
import {nativeHash,validateNativeMedia,checkNativePackage,nativeReviewStage,NATIVE_REVIEW_STAGES} from '../weekly-native-contract.mjs';
import {validPublication} from '../weekly-patreon-contract.mjs';
const one=async(q,s,a=[])=>(await q(s,a)).rows[0]||null;
const object=v=>typeof v==='string'?JSON.parse(v):v;
const yes=v=>v===true||v==='true'||v==='t';
const fail=(message,status=409)=>{throw Object.assign(Error(message),{weeklySafe:true,status});};
const fields=(body,keys)=>{if(!body||Object.keys(body).some(k=>!keys.includes(k)))fail('native-pick-invalid-request',400);};
const BASE='https://raw.githubusercontent.com/killjoy00/mtg-ev-analyzer/packone-patreon-feed/';
const validDay=d=>typeof d==='string'&&/^20\d\d-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d+'T12:00:00Z'))&&new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d&&new Date(d+'T12:00:00Z').getUTCDay()===3;
const ready=async q=>yes((await one(q,"SELECT to_regclass('public.patreon_native_pick_runs') IS NOT NULL AS pick_ready"))?.pick_ready);
const columns='publication_day::text,title,state,last_status,edition_sha256,feed,text_manifest,media_manifest,body_sha256,manifest_sha256,snapshot_ticket_sha256,admitted_at,public_url,published_at';
const receipt=(q,day)=>{if(!validDay(day))fail('native-pick-invalid-day',400);return one(q,'SELECT '+columns+' FROM patreon_native_pick_runs WHERE publication_day=$1::date',[day]);};
const readReceipt=r=>({publication_day:r.publication_day,title:r.title,state:r.state,last_status:r.last_status,text_manifest:object(r.text_manifest),media_manifest:object(r.media_manifest),body_sha256:r.body_sha256,manifest_sha256:r.manifest_sha256});
const pending=r=>r&&['handoff','queued','review'].includes(r.state)&&r.admitted_at;
export async function loadFrozenNativePick(gate,{fetchImpl=fetch}={}){
 const response=await fetchImpl(BASE+gate.publication_day+'/post.json',{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),headers:{'Cache-Control':'no-cache'}});
 if(response.status===404)return null;
 if(!response.ok||Number(response.headers.get('content-length')||0)>100000)fail('native-pick-feed-unavailable');
 const raw=await response.text();
 if(raw.length>100000)fail('native-pick-feed-unavailable');
 return JSON.parse(raw);
}
function edition(f,now,expectedId=null){
 return {body:f.body,featureDay:f.feature_day,weekStart:f.week_start,weekEnd:f.week_end,publicationDay:f.publication_day,now,expectedId};
}
export async function nativePickDeviceAction(body,{query,clock=()=>new Date(),find,tokenHash,seal,open,loadFeed=loadFrozenNativePick,cutover=nativePickEdition}){
 if(!await ready(query))return {status:'schema-unavailable',pending:[]};
 const now=clock();
 const currentFeed=async()=>{
  const gate=pickWindow(now);
  if(!gate||!cutover(gate.publication_day))return null;
  const feed=await loadFeed(gate);
  if(!feed)return null;
  // Only the independently frozen native-only feed can authorize a writer.
  checkNativePickFeed(feed,{gate,now});
  if(feed.read_check!=='native-only')fail('native-pick-transport-conflict');
  return feed;
 };
 const findExact=async(f,expectedId=null)=>find(f.title,{edition:edition(f,clock(),expectedId)});
 const assertGate=async(d,{checkAbsence=true}={})=>{
  const f=await currentFeed();
  if(!f||f.publication_day!==d.publication_day||f.edition_sha256!==d.edition_sha256||f.title!==d.title||f.verified_public_url)fail('native-pick-outside-window');
  if(checkAbsence&&await findExact(f))fail('native-pick-existing-post');
  return f;
 };
 const ticket=()=>{
  const d=open(body.ticket,{tokenHash,now,expectedVersion:7});
  if(!validDay(d.publication_day)||!Array.isArray(d.text_manifest)||d.text_manifest.length>4000||d.body_sha256!==nativeHash(d.text_manifest)||d.placements.length!==0)fail('invalid-snapshot');
  checkNativePickFeed(d.feed);
  if(d.feed.publication_day!==d.publication_day||d.feed.edition_sha256!==d.edition_sha256||d.feed.title!==d.title)fail('invalid-snapshot');
  return d;
 };
 const bound=async()=>{
  const d=ticket(),r=await receipt(query,d.publication_day);
  if(!r||r.edition_sha256!==d.edition_sha256||r.snapshot_ticket_sha256!==nativeHash(body.ticket)||r.body_sha256!==d.body_sha256||r.manifest_sha256!==body.manifest_sha256)fail('native-pick-claim-mismatch');
  return {d,r};
 };
 switch(body.action){
  case 'pick-native-status':{
   fields(body,['action']);
   const rows=(await query("SELECT "+columns+" FROM patreon_native_pick_runs WHERE state IN ('handoff','queued','review') AND admitted_at IS NOT NULL ORDER BY publication_day LIMIT 20")).rows;
   const gate=pickWindow(now);
   return {status:'available',transport:gate?(cutover(gate.publication_day)?'native':'legacy'):'outside-window',pending:rows.map(readReceipt)};
  }
  case 'pick-native-prepare':{
   fields(body,['action']);
   const gate=pickWindow(now);
   if(!gate||!cutover(gate.publication_day))return {status:'outside-window'};
   const existing=await receipt(query,gate.publication_day);
   if(existing)return {status:existing.state==='verified'?'already-verified':'receipt-exists'};
   const feed=await currentFeed();
   if(!feed)return {status:'waiting-feed'};
   if(feed.verified_public_url){
    // A prior legacy/manual edition is never a new native send.
    if(!(await findExact(feed,feed.verified_public_url.split('/').at(-1))))fail('native-pick-existing-post');
    return {status:'public-confirmed'};
   }
   if(await findExact(feed))return {status:'unexpected-public-post'};
   const editorial=buildNativePickEditorial(feed),text_manifest=additionalNativeTextManifest(editorial,{kind:'pick-of-week'}),body_sha256=nativeHash(text_manifest);
   // Keep only allowlisted aggregate fields, not arbitrary metadata returned by the public feed.
   const frozen=Object.fromEntries(['version','kind','publication_day','week_start','week_end','feature_day','campaign_id','title','body','public','image_path','image_sha256','publication_key','edition_sha256'].map(k=>[k,feed[k]]));
   const d={version:7,tokenHash,expires:now.getTime()+20*60*1000,placements:[],publication_day:frozen.publication_day,edition_sha256:frozen.edition_sha256,title:frozen.title,feed:frozen,text_manifest,body_sha256};
   return {status:'prepared',publication_day:d.publication_day,title:d.title,article:frozen,body_sha256,ticket:seal(d)};
  }
  case 'pick-native-claim':{
   fields(body,['action','ticket','body_sha256','manifest_sha256','media_manifest']);
   const d=ticket();
   const media=validateNativeMedia(body.media_manifest,d.text_manifest);
   if(body.body_sha256!==d.body_sha256||body.manifest_sha256!==nativeHash(media))fail('native-pick-manifest-mismatch');
   await assertGate(d);
   const saved=await one(query,"INSERT INTO patreon_native_pick_runs(publication_day,edition_sha256,feed,title,state,text_manifest,media_manifest,body_sha256,manifest_sha256,snapshot_ticket_sha256) VALUES($1::date,$2,$3::jsonb,$4,'claimed',$5::jsonb,$6::jsonb,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING publication_day",[d.publication_day,d.edition_sha256,JSON.stringify(d.feed),d.title,JSON.stringify(d.text_manifest),JSON.stringify(media),d.body_sha256,body.manifest_sha256,nativeHash(body.ticket)]);
   return {status:saved?'claimed':'receipt-exists'};
  }
  case 'pick-native-admit':
  case 'pick-native-confirm':{
   fields(body,['action','ticket','manifest_sha256']);
   const {d,r}=await bound();
   const admit=body.action==='pick-native-admit';
   // An admitted draft may itself now appear in the official listing.
   // Check absence before creating a draft; at final consent revalidate
   // the same frozen edition and window without interpreting our own draft as a duplicate.
   await assertGate(d,{checkAbsence:admit});
   if(r.state!==(admit?'claimed':'handoff')||r.last_status!==(admit?'claimed':'admitted'))fail('native-pick-claim-mismatch');
   const saved=await one(query,admit?"UPDATE patreon_native_pick_runs SET state='handoff',admitted_at=clock_timestamp(),last_status='admitted' WHERE publication_day=$1::date AND snapshot_ticket_sha256=$2 AND state='claimed' AND last_status='claimed' RETURNING state":"UPDATE patreon_native_pick_runs SET last_status='publish-confirmed' WHERE publication_day=$1::date AND snapshot_ticket_sha256=$2 AND state='handoff' AND last_status='admitted' RETURNING state",[d.publication_day,nativeHash(body.ticket)]);
   return {status:saved?(admit?'admitted':'publish-confirmed'):'identity-changed'};
  }
  case 'pick-native-queued':
  case 'pick-native-review':{
   const review=body.action==='pick-native-review';
   fields(body,review?['action','ticket','manifest_sha256','failure_stage']:['action','ticket','manifest_sha256']);
   const {d,r}=await bound();
   if(review){
    if(body.failure_stage!==undefined&&!NATIVE_REVIEW_STAGES.includes(body.failure_stage))fail('native-pick-invalid-request',400);
    await query("UPDATE patreon_native_pick_runs SET state='review',last_status=CASE WHEN last_status IN ('publish-confirmed','queued') THEN 'review-after-confirm-' ELSE 'review-before-confirm-' END||$3 WHERE publication_day=$1::date AND snapshot_ticket_sha256=$2 AND state IN ('claimed','handoff','queued')",[d.publication_day,nativeHash(body.ticket),nativeReviewStage(body.failure_stage)]);
    return {status:'review-required'};
   }
   if(['queued','verified'].includes(r.state))return {status:'queued-awaiting-verification'};
   const saved=await one(query,"UPDATE patreon_native_pick_runs SET state='queued',last_status='queued' WHERE publication_day=$1::date AND snapshot_ticket_sha256=$2 AND state='handoff' AND last_status='publish-confirmed' RETURNING state",[d.publication_day,nativeHash(body.ticket)]);
   if(!saved)fail('native-publish-confirmation-required');
   return {status:'queued-awaiting-verification'};
  }
  case 'pick-native-find':
  case 'pick-native-finish':{
   const finish=body.action==='pick-native-finish';
   fields(body,finish?['action','publication_day','url','publishedAt','body_sha256','manifest_sha256','visualVerified']:['action','publication_day']);
   const r=await receipt(query,body.publication_day);
   if(finish&&r?.state==='verified')return {status:'already-verified'};
   if(!pending(r)||!checkNativePackage(readReceipt(r)))fail('native-pick-receipt-not-pending');
   const f=checkNativePickFeed(object(r.feed));
   if(f.edition_sha256!==r.edition_sha256||f.publication_day!==r.publication_day)fail('native-pick-receipt-invalid');
   const found=await findExact(f);
   if(!finish)return {found:found?{title:r.title,...validPublication(found,r,clock())}:null};
   if(body.visualVerified!==true||body.body_sha256!==r.body_sha256||body.manifest_sha256!==r.manifest_sha256)fail('native-pick-receipt-not-verified');
   const actual=validPublication(found,r,clock());
   if(actual.url!==body.url||actual.publishedAt!==body.publishedAt)fail('native-pick-receipt-not-verified');
   const saved=await one(query,"UPDATE patreon_native_pick_runs SET state='verified',last_status='verified',public_url=$2,published_at=$3::timestamptz,verified_at=clock_timestamp() WHERE publication_day=$1::date AND state IN ('handoff','queued','review') AND admitted_at IS NOT NULL AND $3::timestamptz>=admitted_at RETURNING state",[r.publication_day,actual.url,actual.publishedAt]);
   if(!saved)fail('native-pick-receipt-not-verified');
   return {status:'verified'};
  }
  default:fail('native-pick-invalid-request',400);
 }
}
