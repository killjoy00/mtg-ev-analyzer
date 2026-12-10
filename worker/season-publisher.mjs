// Extend the existing owner-paired Patreon endpoint with separate stable
// season receipts. No additional bearer, DB login, or provider credentials.
import {createHash} from 'node:crypto';
import {collectSeasonResults,collectMidseasonGuide,readSeasonResultsDue,midseasonDate,midseasonDue,guideGameOutcomes} from '../scripts/pack-one-season-editorial.mjs';
import {assertNamedPublicationTime} from '../scripts/pack-one-weekly-data.mjs';
import {validSeasonKey,uniquePlacements,validPublication,WEEKLY_HASH,validateSeasonPrepared,seasonTitle} from '../weekly-patreon-contract.mjs';
import {buildSeasonResultsEditorial} from '../scripts/pack-one-weekly-editorial.mjs';
import {buildNativeGuidePresentation,additionalNativeTextManifest} from '../patreon-native-additional-contract.mjs';
import {nativeHash,nativeSeasonTextManifest,validateNativeMedia,checkNativePackage,nativeReviewStage,NATIVE_REVIEW_STAGES} from '../weekly-native-contract.mjs';

const one=async(q,s,a=[])=>(await q(s,a)).rows[0]||null;
const object=v=>typeof v==='string'?JSON.parse(v):v;
const yes=v=>v===true||v==='t'||v==='true';
const fail=(message,status=400)=>{throw Object.assign(Error(message),{weeklySafe:true,status});};
const hash=v=>createHash('sha256').update(v).digest('hex');
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
export const seasonEvidenceHash=({key,milestone,title,body,article})=>hash(canonical({key,milestone,title,body,article}));
const fields=(v,allowed)=>{if(!v||Object.keys(v).some(k=>!allowed.includes(k)))fail('season-invalid-request');};
const id=v=>typeof v==='string'&&/^[a-z0-9-]{1,120}$/.test(v);
const current=q=>one(q,'SELECT id,set_id,set_name,start_date::text,end_date::text FROM draft_run_seasons WHERE end_date IS NULL');
const config=q=>one(q,'SELECT results_enabled_from::text FROM patreon_season_config WHERE singleton');
const ready=async q=>yes((await one(q,"SELECT to_regclass('public.patreon_season_config') IS NOT NULL AND to_regclass('public.patreon_season_runs') IS NOT NULL AS ready"))?.ready);
const nativeReady=async q=>yes((await one(q,"SELECT to_regclass('public.patreon_season_runs') IS NOT NULL AND to_regprocedure('pack1_patreon_season_native_confirm(text,jsonb)') IS NOT NULL AS native_ready"))?.native_ready);
const guideReady=async q=>yes((await one(q,"SELECT to_regprocedure('public.pack1_patreon_guide_native_confirm(text)') IS NOT NULL AND to_regprocedure('public.pack1_patreon_native_guide_enabled(date)') IS NOT NULL AS guide_ready"))?.guide_ready);
const guideEnabled=async(q,milestone)=>!!milestone&&await guideReady(q)&&yes((await one(q,'SELECT pack1_patreon_native_guide_enabled($1::date) AS enabled',[milestone]))?.enabled);
const receipt=(q,key)=>one(q,'SELECT post_key,kind,season_id,milestone::text,evidence_sha256,title,body,state,image_sha256,image_width,image_height,snapshot_ticket_sha256,admitted_at,public_url,published_at FROM patreon_season_runs WHERE post_key=$1',[validSeasonKey(key)]);
const draft=(q,seasonId)=>one(q,'SELECT season_id,milestone::text,plan_revision,evidence_sha256,title,body,article,state,approved_at FROM patreon_midseason_drafts WHERE season_id=$1',[seasonId]);
const planRow=(q,seasonId)=>one(q,'SELECT season_id,next_set_id,next_start::text,reviewed_on::text,snapshot,revision,color_count,source_attempted_at FROM patreon_midseason_plans WHERE season_id=$1',[seasonId]);
const pending=r=>r&&['handoff','queued','review'].includes(r.state)&&r.admitted_at;
const postReceipt=r=>({post_key:r.post_key,title:r.title,body:r.body,state:r.state,width:Number(r.image_width),height:Number(r.image_height)});
// A plan row now binds the immutable approval and receipt, not a forecast.
// Keep any existing frozen draft and its revision untouched.
async function automaticPlan(query,s,gate){
 const revision=hash(canonical({policy:'fixed-25-days-v1',seasonId:s.id,milestone:gate.milestone}));
 await query("INSERT INTO patreon_midseason_plans(season_id,reviewed_on,revision) SELECT s.id,$2::date,$3 FROM draft_run_seasons s WHERE s.id=$1 AND s.end_date IS NULL ON CONFLICT(season_id) DO NOTHING",[s.id,gate.milestone,revision]);
 return planRow(query,s.id);
}

// Only the already-reviewed, checked-in guide snapshot on Pack One is fetched
// by default. Previously reviewed stored snapshots remain optional.
// No raw 17Lands player/game files, arbitrary URLs, redirects or scraping.
export async function loadReviewedGuide(setId,{fetchImpl=fetch}={}){
 if(!id(setId))return null;
 try{
  const r=await fetchImpl('https://packone.pro/sets/guides/data/'+setId+'.json',{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
  if(!r.ok||Number(r.headers.get('content-length')||0)>150000)return null;
  const s=await r.text();if(s.length>150000)return null;
  return JSON.parse(s);
 }catch{return null;}
}
function checkedDraft(d){
 if(!d)return null;
 const a=object(d.article),key='pack-one-season:guide:'+d.season_id;
 const actual=seasonEvidenceHash({key,milestone:d.milestone,title:d.title,body:d.body,article:a});
 if(actual!==d.evidence_sha256||a?.kind!=='midseason-guide')fail('season-draft-invalid',409);
 validateSeasonPrepared({post_key:key,title:d.title,body:d.body,article:a,ticket:'fixture-validation',evidence_sha256:actual});
 return {...d,article:a,key};
}
export async function seasonAdminAction(body,{query,clock=()=>new Date()}){
 if(!await ready(query))return {status:'schema-unavailable'};
 const s=await current(query);
 switch(body.action){
  case 'season-admin-status': {
   fields(body,['action']);
   const cfg=await config(query),d=s?checkedDraft(await draft(query,s.id)):null;
   const latest=(await query('SELECT post_key,kind,season_id,state,last_status,public_url FROM patreon_season_runs ORDER BY claimed_at DESC LIMIT 5')).rows;
   return {status:'available',resultsEnabledFrom:cfg?.results_enabled_from||null,current:s,
    guideDueOn:s?midseasonDate(s):null,draft:d?{seasonId:d.season_id,hash:d.evidence_sha256,title:d.title,body:d.body,article:d.article,state:d.state}:null,latest};
  }
  case 'season-admin-results': {
   fields(body,['action','enabled','templateAndTriggerVerified']);
   if(typeof body.enabled!=='boolean'||body.enabled&&body.templateAndTriggerVerified!==true)fail('season-verification-required');
   if(body.enabled)await query("UPDATE patreon_season_config SET results_enabled_from=coalesce(results_enabled_from,(clock_timestamp() AT TIME ZONE 'America/Los_Angeles')::date) WHERE singleton");
   else await query('UPDATE patreon_season_config SET results_enabled_from=NULL WHERE singleton');
   return {status:body.enabled?'results-enabled':'results-disabled'};
  }
  case 'season-admin-approve':
  case 'season-admin-reject': {
   fields(body,['action','seasonId','hash']);
   if(!s||s.id!==body.seasonId||!WEEKLY_HASH.test(body.hash||''))fail('season-draft-invalid');
   const d=checkedDraft(await draft(query,s.id));
   if(!d||d.state!=='draft'||d.evidence_sha256!==body.hash)fail('season-draft-changed',409);
   const approve=body.action==='season-admin-approve';
   const saved=await one(query,"UPDATE patreon_midseason_drafts d SET state=$3,approved_at=CASE WHEN $3='approved' THEN clock_timestamp() ELSE NULL END WHERE d.season_id=$1 AND d.evidence_sha256=$2 AND d.state='draft' AND EXISTS(SELECT 1 FROM draft_run_seasons s JOIN patreon_midseason_plans p ON p.season_id=s.id WHERE s.id=d.season_id AND s.end_date IS NULL AND p.revision=d.plan_revision) RETURNING d.season_id",[s.id,body.hash,approve?'approved':'rejected']);
   if(!saved)fail('season-draft-changed',409);
   return {status:approve?'guide-approved':'guide-rejected'};
  }
  default:fail('season-invalid-request');
 }
}
async function getApprovedOrDraft({query,now,loadGuide,collectGuide}){
 const s=await current(query);
 if(!s)return {status:'outside-window'};
 let p=await planRow(query,s.id);
 const d=checkedDraft(await draft(query,s.id));
 if(d){
  if(!p||d.plan_revision!==p.revision||d.state==='rejected')return {status:'outside-window'};
  if(d.state==='draft')return {status:'guide-draft-awaiting-approval'};
  return {snapshot:{key:d.key,title:d.title,body:d.body,article:d.article,placements:[],
   gate:{seasonId:s.id,kind:'midseason-guide',milestone:d.milestone},evidence:d.evidence_sha256}};
 }
 const gate=midseasonDue(s,now);
 if(!gate)return {status:'outside-window'};
 if(!p)p=await automaticPlan(query,s,gate);
 if(!p)return {status:'outside-window'};
 // Use existing Pack One data. A reviewed first-party win-rate snapshot is
 // optional context; no external data request or new credentials. Missing,
 // stale or mismatched snapshots must not block the corpus-based guide.
 let guide=p.snapshot?object(p.snapshot):null;
 const usable=g=>!!guideGameOutcomes(g,gate);
 if(!usable(guide)){
  const published=await loadGuide(s.set_id);
  guide=usable(published)?published:null;
 }
 // Freeze the selected aggregate evidence and require exact owner approval.
 const snapshot=await collectGuide(query,{now,guide});
 if(!snapshot)return {status:'guide-evidence-unavailable'};
 const evidence=seasonEvidenceHash({...snapshot,milestone:gate.milestone});
 const frozen=await one(query,"INSERT INTO patreon_midseason_drafts(season_id,milestone,plan_revision,evidence_sha256,title,body,article) SELECT $1,$2::date,$3,$4,$5,$6,$7::jsonb FROM patreon_midseason_plans p JOIN draft_run_seasons s ON s.id=p.season_id WHERE p.season_id=$1 AND p.revision=$3 AND s.end_date IS NULL ON CONFLICT(season_id) DO NOTHING RETURNING season_id",[s.id,gate.milestone,p.revision,evidence,snapshot.title,snapshot.body,JSON.stringify(snapshot.article)]);
 if(!frozen&&!await draft(query,s.id))return {status:'outside-window'};
 return {status:'guide-draft-awaiting-approval'};
}
export async function seasonDeviceAction(body,{query,clock=()=>new Date(),find,tokenHash,seal,open,metadata,collectResults=collectSeasonResults,collectGuide=collectMidseasonGuide,loadGuide=loadReviewedGuide,draftMode=false}){
 if(!await ready(query))return {status:'schema-unavailable',pending:[]};
 if(typeof body.action==='string'&&body.action.startsWith('season-guide-native-'))return nativeSeasonDeviceAction({...body,action:body.action.replace('season-guide-native-','season-native-')},{query,clock,find,tokenHash,seal,open,collectResults,collectGuide,loadGuide,guide:true,draftMode});
 if(typeof body.action==='string'&&body.action.startsWith('season-native-'))return nativeSeasonDeviceAction(body,{query,clock,find,tokenHash,seal,open,collectResults,draftMode});
 const now=clock();
 const nativeCutover=await nativeReady(query);
 const ticket=()=>{
  const d=open(body.ticket,{tokenHash,now,expectedVersion:2});
  validSeasonKey(d.postKey);
  if(!id(d.seasonId)||!['season-results','midseason-guide'].includes(d.kind)||!WEEKLY_HASH.test(d.evidence||'')||!d.title||!d.body||d.placements.length>2000)fail('invalid-snapshot',409);
  return d;
 };
 const bound=async d=>{
  const r=await receipt(query,d.postKey);
  if(!r||r.image_sha256===null||nativeCutover&&r.kind==='season-results'||r.snapshot_ticket_sha256!==hash(body.ticket)||r.image_sha256!==body.image_sha256||r.evidence_sha256!==d.evidence)fail('claim-mismatch',409);
  return r;
 };
 switch(body.action){
  case 'season-status': {
   fields(body,['action']);
   const rows=(await query("SELECT post_key,title,body,state,image_width,image_height FROM patreon_season_runs WHERE state IN ('handoff','queued','review') AND admitted_at IS NOT NULL"+(nativeCutover?" AND transport='legacy'":"")+" ORDER BY claimed_at LIMIT 20")).rows;
   return {status:'available',pending:rows.map(postReceipt)};
  }
  case 'season-prepare': {
   fields(body,['action']);
   const cfg=await config(query);
   let snapshot=null;
   const gate=cfg?.results_enabled_from?await readSeasonResultsDue(query,now,{enabledFrom:cfg.results_enabled_from}):null;
   if(!nativeCutover&&gate&&!await receipt(query,gate.key)){
    await assertNamedPublicationTime(query,now);
    snapshot=await collectResults(query,{now,enabledFrom:cfg.results_enabled_from});
   }
   if(!snapshot){
    const result=await getApprovedOrDraft({query,now,loadGuide,collectGuide});
    if(!result.snapshot)return result;
    snapshot=result.snapshot;
   }
   if(snapshot.gate.kind==='midseason-guide'&&await guideEnabled(query,snapshot.gate.milestone))return {status:'outside-window'};
   const existing=await receipt(query,snapshot.key);
   if(existing)return {status:existing.state==='verified'?'already-verified':'receipt-exists'};
   await assertNamedPublicationTime(query,now);
   if(await find(snapshot.title))return {status:'unexpected-public-post'};
   const evidence=snapshot.evidence||seasonEvidenceHash({...snapshot,milestone:snapshot.gate.milestone});
   const placements=uniquePlacements(snapshot.placements);
   const d={version:2,tokenHash,expires:now.getTime()+20*60*1000,postKey:snapshot.key,seasonId:snapshot.gate.seasonId,kind:snapshot.gate.kind,milestone:snapshot.gate.milestone,evidence,title:snapshot.title,body:snapshot.body,placements};
   return validateSeasonPrepared({status:'prepared',post_key:snapshot.key,title:d.title,body:d.body,article:snapshot.article,evidence_sha256:evidence,ticket:seal(d)});
  }
  case 'season-claim': {
   fields(body,['action','ticket','image_sha256','width','height']);
   const d=ticket(),image=metadata(body);
   if(nativeCutover&&d.kind==='season-results'||d.kind==='midseason-guide'&&await guideEnabled(query,d.milestone))fail('season-native-required',409);
   await assertNamedPublicationTime(query,now);
   if(await receipt(query,d.postKey))return {status:'receipt-exists'};
   if(await find(d.title))return {status:'unexpected-public-post'};
   const r=await one(query,"INSERT INTO patreon_season_runs(post_key,kind,season_id,milestone,evidence_sha256,title,body,state,image_sha256,image_width,image_height,snapshot_ticket_sha256) VALUES($1,$2,$3,$4::date,$5,$6,$7,'claimed',$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING post_key",[d.postKey,d.kind,d.seasonId,d.milestone,d.evidence,d.title,d.body,image.hash,image.width,image.height,hash(body.ticket)]);
   return {status:r?'claimed':'receipt-exists'};
  }
  case 'season-admit': {
   fields(body,['action','ticket','image_sha256']);
   const d=ticket(),r=await bound(d);
   if(r.state!=='claimed'||d.kind==='midseason-guide'&&await guideEnabled(query,d.milestone))fail('claim-mismatch',409);
   if(await find(r.title))return {status:'unexpected-public-post'};
   const result=await one(query,'SELECT pack1_patreon_season_admit($1,$2::jsonb) ok',[d.postKey,JSON.stringify(d.placements)]);
   return {status:yes(result?.ok)?'admitted':'identity-changed'};
  }
  case 'season-queued':
  case 'season-review': {
   fields(body,['action','ticket','image_sha256']);
   const d=ticket();await bound(d);
   if(body.action==='season-queued')await query("UPDATE patreon_season_runs SET state='queued',last_status='queued' WHERE post_key=$1 AND state='handoff' AND snapshot_ticket_sha256=$2",[d.postKey,hash(body.ticket)]);
   else await query("UPDATE patreon_season_runs SET state='review',last_status='review-required' WHERE post_key=$1 AND state<>'verified' AND snapshot_ticket_sha256=$2",[d.postKey,hash(body.ticket)]);
   return {status:body.action==='season-queued'?'queued-awaiting-verification':'review-required'};
  }
  case 'season-find': {
   fields(body,['action','post_key']);
   const r=await receipt(query,body.post_key);
   if(!pending(r)||r.image_sha256===null)fail('receipt-not-pending',409);
   const found=await find(r.title);
   return {found:found?{title:r.title,...validPublication(found,r,clock())}:null};
  }
  case 'season-finish': {
   fields(body,['action','post_key','url','publishedAt','visualVerified']);
   const r=await receipt(query,body.post_key);
   if(r?.state==='verified')return {status:'already-verified'};
   if(!pending(r)||r.image_sha256===null||body.visualVerified!==true)fail('receipt-not-verified',409);
   const found=validPublication(await find(r.title),r,clock());
   if(found.url!==body.url||found.publishedAt!==body.publishedAt)fail('receipt-not-verified',409);
   const done=await one(query,'SELECT pack1_patreon_season_finish($1,$2,$3::timestamptz) ok',[r.post_key,found.url,found.publishedAt]);
   if(!yes(done?.ok))fail('receipt-not-verified',409);
   return {status:'verified'};
  }
  default:fail('season-invalid-request');
 }
}


// Native results share the original unique season receipt and pending-name
// table. No parallel receipt store, composite fallback or historical resend.
const nativeColumns='post_key,kind,season_id,milestone::text,title,state,last_status,evidence_sha256,snapshot_ticket_sha256,admitted_at,public_url,published_at,native_body_sha256,native_manifest_sha256,native_text_manifest,native_media_manifest';
const nativeReceipt=(q,key)=>one(q,"SELECT "+nativeColumns+" FROM patreon_season_runs WHERE post_key=$1 AND transport='native'",[validSeasonKey(key)]);
const nativeRead=r=>({post_key:r.post_key,title:r.title,state:r.state,last_status:r.last_status,body_sha256:r.native_body_sha256,manifest_sha256:r.native_manifest_sha256,text_manifest:object(r.native_text_manifest),media_manifest:object(r.native_media_manifest)});
async function nativeSeasonGate(query,now){
 const cfg=await config(query);
 return cfg?.results_enabled_from?readSeasonResultsDue(query,now,{enabledFrom:cfg.results_enabled_from}):null;
}
async function assertNativeSeasonGate(query,now,d){
 const gate=await nativeSeasonGate(query,now);
 if(!gate||gate.key!==d.postKey||gate.seasonId!==d.seasonId||gate.milestone!==d.milestone||seasonTitle('season-results',gate.name)!==d.title)fail('season-outside-window',409);
 await assertNamedPublicationTime(query,now);
}
async function nativeSeasonDeviceAction(body,{query,clock,find,tokenHash,seal,open,collectResults,collectGuide,loadGuide,guide=false,draftMode=false}){
 if(!await nativeReady(query)||guide&&!await guideReady(query))return {status:'schema-unavailable',pending:[]};
 const kind=guide?'midseason-guide':'season-results';
 const keyType=guide?'guide':'results';
 const assertGate=async(now,d)=>{
  if(!guide)return assertNativeSeasonGate(query,now,d);
  const active=await current(query),frozen=active?checkedDraft(await draft(query,active.id)):null,plan=active?await planRow(query,active.id):null;
  if(!active||active.id!==d.seasonId||!frozen||frozen.state!=='approved'||!plan||frozen.plan_revision!==plan.revision||frozen.key!==d.postKey||frozen.milestone!==d.milestone||frozen.evidence_sha256!==d.evidence||frozen.title!==d.title||frozen.body!==d.body||!await guideEnabled(query,d.milestone)||d.placements.length!==0)fail('season-outside-window',409);
  await assertNamedPublicationTime(query,now);
 };
 const now=clock();
 const ticket=()=>{
  const d=open(body.ticket,{tokenHash,now,expectedVersion:guide?6:5});
  if(validSeasonKey(d.postKey)!=='pack-one-season:'+keyType+':'+d.seasonId||!id(d.seasonId)||
     !WEEKLY_HASH.test(d.evidence||'')||!Array.isArray(d.text_manifest)||d.text_manifest.length>4000||
     d.body_sha256!==nativeHash(d.text_manifest)||!d.title||!d.body)fail('invalid-snapshot',409);
  return d;
 };
 const bound=async()=>{
  const d=ticket(),r=await nativeReceipt(query,d.postKey);
  if(!r||r.kind!==kind||r.snapshot_ticket_sha256!==hash(body.ticket)||r.evidence_sha256!==d.evidence||
     r.native_body_sha256!==d.body_sha256||r.native_manifest_sha256!==body.manifest_sha256)fail('claim-mismatch',409);
  return {d,r};
 };
 switch(body.action){
  case 'season-native-status':{
   fields(body,['action']);
   const rows=(await query("SELECT "+nativeColumns+" FROM patreon_season_runs WHERE transport='native' AND state IN ('handoff','queued','review') AND admitted_at IS NOT NULL AND kind=$1 ORDER BY claimed_at LIMIT 20",[kind])).rows;
   return {status:'available',pending:rows.map(nativeRead)};
  }
  case 'season-native-prepare':{
   fields(body,['action']);
   if(guide){
    const active=await current(query);
    if(!active)return {status:'outside-window'};
    const prior=await draft(query,active.id);
    if(!await guideEnabled(query,prior?.milestone||midseasonDate(active)))return {status:'outside-window'};
    const result=await getApprovedOrDraft({query,now,loadGuide,collectGuide});
    if(!result.snapshot)return result;
    const snapshot=result.snapshot,g=snapshot.gate;
    const existing=await receipt(query,snapshot.key);
    if(existing)return {status:existing.state==='verified'?'already-verified':'receipt-exists'};
    await assertNamedPublicationTime(query,now);
    if(await find(snapshot.title))return {status:'unexpected-public-post'};
    if(snapshot.placements.length!==0||snapshot.article?.kind!=='midseason-guide')fail('season-invalid-prepared',409);
    const {editorial}=buildNativeGuidePresentation(snapshot.article);
    const text_manifest=additionalNativeTextManifest(editorial,{kind,seasonName:snapshot.article.seasonName,flexibleSlots:draftMode}),body_sha256=nativeHash(text_manifest);
    if(editorial.title!==snapshot.title)fail('season-invalid-prepared',409);
    const d={version:6,tokenHash,expires:now.getTime()+20*60*1000,postKey:snapshot.key,seasonId:g.seasonId,milestone:g.milestone,evidence:snapshot.evidence,title:snapshot.title,body:snapshot.body,placements:[],text_manifest,body_sha256};
    await assertGate(now,d);
    return {status:'prepared',post_key:d.postKey,title:d.title,body:d.body,article:snapshot.article,evidence_sha256:d.evidence,body_sha256,ticket:seal(d)};
   }
   const gate=await nativeSeasonGate(query,now);
   if(!gate)return {status:'outside-window'};
   const existing=await receipt(query,gate.key);
   if(existing)return {status:existing.state==='verified'?'already-verified':'receipt-exists'};
   await assertNamedPublicationTime(query,now);
   const cfg=await config(query),snapshot=await collectResults(query,{now,enabledFrom:cfg.results_enabled_from});
   if(!snapshot)return {status:'outside-window'};
   if(snapshot.key!==gate.key||snapshot.gate?.seasonId!==gate.seasonId||snapshot.gate?.milestone!==gate.milestone||
      snapshot.article?.kind!=='season-results'||snapshot.article.start!==gate.start||snapshot.article.end!==gate.end||snapshot.article.seasonName!==gate.name||
      snapshot.article.nextSetName!==gate.nextSetName)fail('season-invalid-prepared',409);
   const editorial=buildSeasonResultsEditorial(snapshot.article);
   if(editorial.title!==snapshot.title)fail('season-invalid-prepared',409);
   if(await find(editorial.title))return {status:'unexpected-public-post'};
   const text_manifest=nativeSeasonTextManifest(editorial,gate.name,{flexibleSlots:draftMode}),body_sha256=nativeHash(text_manifest);
   const evidence=seasonEvidenceHash({...snapshot,milestone:gate.milestone});
   const d={version:5,tokenHash,expires:now.getTime()+20*60*1000,postKey:gate.key,seasonId:gate.seasonId,milestone:gate.milestone,evidence,title:editorial.title,body:snapshot.body,placements:uniquePlacements(snapshot.placements),text_manifest,body_sha256};
   return {status:'prepared',post_key:gate.key,title:d.title,body:d.body,article:snapshot.article,evidence_sha256:evidence,body_sha256,ticket:seal(d)};
  }
  case 'season-native-claim':{
   fields(body,['action','ticket','body_sha256','manifest_sha256','media_manifest']);
   const d=ticket();
   if(body.body_sha256!==d.body_sha256)fail('native-body-mismatch',409);
   const media=validateNativeMedia(body.media_manifest,d.text_manifest);
   if(body.manifest_sha256!==nativeHash(media))fail('native-manifest-mismatch',409);
   await assertGate(now,d);
   if(await receipt(query,d.postKey))return {status:'receipt-exists'};
   if(await find(d.title))return {status:'unexpected-public-post'};
   const r=await one(query,"INSERT INTO patreon_season_runs(post_key,kind,season_id,milestone,evidence_sha256,title,body,state,transport,native_body_sha256,native_manifest_sha256,native_text_manifest,native_media_manifest,snapshot_ticket_sha256) VALUES($1,$12,$2,$3::date,$4,$5,$6,'claimed','native',$7,$8,$9::jsonb,$10::jsonb,$11) ON CONFLICT DO NOTHING RETURNING post_key",[d.postKey,d.seasonId,d.milestone,d.evidence,d.title,d.body,d.body_sha256,body.manifest_sha256,JSON.stringify(d.text_manifest),JSON.stringify(media),hash(body.ticket),kind]);
   return {status:r?'claimed':'receipt-exists'};
  }
  case 'season-native-admit':{
   fields(body,['action','ticket','manifest_sha256']);
   const {d,r}=await bound();
   if(r.state!=='claimed')fail('claim-mismatch',409);
   await assertGate(now,d);
   if(await find(r.title))return {status:'unexpected-public-post'};
   const admitted=await one(query,'SELECT pack1_patreon_season_admit($1,$2::jsonb) ok',[d.postKey,JSON.stringify(d.placements)]);
   return {status:yes(admitted?.ok)?'admitted':'identity-changed'};
  }
  case 'season-native-confirm':{
   fields(body,['action','ticket','manifest_sha256']);
   const {d,r}=await bound();
   if(r.state!=='handoff')fail('claim-mismatch',409);
   await assertGate(now,d);
   const confirmed=guide?await one(query,'SELECT pack1_patreon_guide_native_confirm($1) ok',[d.postKey]):await one(query,'SELECT pack1_patreon_season_native_confirm($1,$2::jsonb) ok',[d.postKey,JSON.stringify(d.placements)]);
   return {status:yes(confirmed?.ok)?'publish-confirmed':'identity-changed'};
  }
  case 'season-native-queued':
  case 'season-native-review':{
   const review=body.action==='season-native-review';
   fields(body,review?['action','ticket','manifest_sha256','failure_stage']:['action','ticket','manifest_sha256']);
   const {d,r}=await bound();
   if(!review){
    if(r.state==='queued'||r.state==='verified')return {status:'queued-awaiting-verification'};
    const queued=await one(query,"UPDATE patreon_season_runs SET state='queued',last_status='queued' WHERE post_key=$1 AND transport='native' AND state='handoff' AND last_status='publish-confirmed' AND snapshot_ticket_sha256=$2 RETURNING state",[d.postKey,hash(body.ticket)]);
    if(!queued)fail('native-publish-confirmation-required',409);
   }else{
    if(body.failure_stage!==undefined&&!NATIVE_REVIEW_STAGES.includes(body.failure_stage))fail('season-invalid-request');
    await query("UPDATE patreon_season_runs SET state='review',last_status=CASE WHEN last_status IN ('publish-confirmed','queued') THEN 'review-after-confirm-' ELSE 'review-before-confirm-' END||$3 WHERE post_key=$1 AND transport='native' AND state IN ('claimed','handoff','queued') AND snapshot_ticket_sha256=$2",[d.postKey,hash(body.ticket),nativeReviewStage(body.failure_stage)]);
   }
   return {status:review?'review-required':'queued-awaiting-verification'};
  }
  case 'season-native-find':{
   fields(body,['action','post_key']);
   const r=await nativeReceipt(query,body.post_key);
   if(!pending(r)||r.kind!==kind)fail('receipt-not-pending',409);
   const found=await find(r.title);
   return {found:found?{title:r.title,...validPublication(found,r,clock())}:null};
  }
  case 'season-native-finish':{
   fields(body,['action','post_key','url','publishedAt','body_sha256','manifest_sha256','visualVerified']);
   const r=await nativeReceipt(query,body.post_key);
   if(r?.state==='verified')return {status:'already-verified'};
   if(!pending(r)||r.kind!==kind||body.visualVerified!==true||r.native_body_sha256!==body.body_sha256||r.native_manifest_sha256!==body.manifest_sha256||!checkNativePackage(nativeRead(r)))fail('receipt-not-verified',409);
   const found=validPublication(await find(r.title),r,clock());
   if(found.url!==body.url||found.publishedAt!==body.publishedAt)fail('receipt-not-verified',409);
   const done=await one(query,'SELECT pack1_patreon_season_finish($1,$2,$3::timestamptz) ok',[r.post_key,found.url,found.publishedAt]);
   if(!yes(done?.ok))fail('receipt-not-verified',409);
   return {status:'verified'};
  }
  default:fail('season-invalid-request');
 }
}
