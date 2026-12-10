// Shared private native recap and season-results publisher. Other lanes keep
// using the existing PostyBirb bridge. No names, raw article or media logged.
import {captureRemotePresentation} from './pack-one-remote-render.mjs';
import {PRESENTATION_VERSION,validatePresentation,nativePresentationPackage} from '../patreon-presentation-contract.mjs';
import {captureWeeklyEditorial} from './pack-one-weekly-render.mjs';
import {buildWeeklyEditorial,buildSeasonResultsEditorial} from './pack-one-weekly-editorial.mjs';
import {captureNativeSeasonResults} from './pack-one-season-render.mjs';
import {captureNativeGuide,captureNativePick} from './pack-one-native-additional-render.mjs';
import {additionalNativeHtml,additionalNativePackage,buildNativePickEditorial,buildNativeGuidePresentation,checkNativePickFeed} from '../patreon-native-additional-contract.mjs';
import {access} from 'node:fs/promises';
import {join} from 'node:path';
import {validSeasonKey,validateSeasonPrepared} from '../weekly-patreon-contract.mjs';
import {nativePackage,nativeSeasonPackage,checkNativePackage,nativeTitle,nativeReviewStage,nativeReviewStatus} from '../weekly-native-contract.mjs';
import {openNativeCreator,publishNativeInEditor,verifyNativePublic,nativeNavigationDiagnosticCode} from './pack-one-weekly-native-editor.mjs';

async function reconcile(request,receipt,verify,identity){
 if(!checkNativePackage(receipt))throw Error('native-receipt-invalid');
 const {found}=await request('find',identity);
 if(!found)return receipt.state==='review'?nativeReviewStatus(receipt.last_status):'queued-awaiting-verification';
 if(await verify({...receipt,url:found.url})!==true)throw Error('native-public-not-verified');
 const result=await request('finish',{...identity,url:found.url,publishedAt:found.publishedAt,
  body_sha256:receipt.body_sha256,manifest_sha256:receipt.manifest_sha256,visualVerified:true});
 if(!['verified','already-verified'].includes(result.status))throw Error('native-public-not-verified');
 return result.status;
}
async function runNativeArticleTick({call,capture,openEditor=openNativeCreator,publish=publishNativeInEditor,verify=verifyNativePublic,season=false,additional=null,draftOnly=false,remotePresentation=false,remoteCapture=captureRemotePresentation}){
 const kind=additional?.kind||(season?'season-results':'weekly');
 const request=(action,params={})=>call((draftOnly?'draft-write-':'')+(additional?.prefix||(season?'season-native-':'native-'))+action,params);
 const identity=additional?.identity||(receipt=>season?{post_key:validSeasonKey(receipt.post_key)}:{week_end:receipt.week_end});
 const history=await request('status');
 if(!Array.isArray(history.pending)||history.pending.length>20)throw Error('native-status-invalid');
 if(history.status==='schema-unavailable')return {status:'schema-unavailable'};
 let previous=null;
 // Registered drafts use the separate exact-ID public readback. Never
 // interpret a saved or owner-edited draft as a failed automatic post.
 // Historical unregistered receipts stay reserved; no automatic catch-up.
 for(const receipt of draftOnly?[]:history.pending){
  try{const status=await reconcile(request,receipt,verify,identity(receipt));if(!previous?.startsWith('review-'))previous=status;}
  catch{previous=receipt.state==='review'?nativeReviewStatus(receipt.last_status):'review-required';}
 }
 if(additional?.kind==='pick-of-week'){
  if(!['native','legacy','outside-window'].includes(history.transport))throw Error('native-pick-transport-invalid');
  if(history.transport==='legacy')return draftOnly?{status:'review-required'}:{status:previous||'legacy-transport',transport:'legacy'};
  if(history.transport==='outside-window')return {status:previous||'outside-window'};
 }
 let prepared;
 try{prepared=await request('prepare',remotePresentation?{presentation_version:PRESENTATION_VERSION}:{});}
 catch(error){if(remotePresentation&&error?.message==='presentation-update-required')return {status:'presentation-unavailable'};throw error;}
 if(prepared.status!=='prepared'){
  if(!['outside-window','native-disabled','receipt-exists','already-verified','review-required','schema-unavailable','unexpected-public-post','waiting-feed','public-confirmed','guide-draft-awaiting-approval','guide-evidence-unavailable'].includes(prepared.status))throw Error('native-prepare-invalid');
  return {status:previous||prepared.status};
 }
 if(additional){
  additional.validate(prepared);
  if(additional.preflight&&await additional.preflight(prepared)!==true)return {status:'review-required'};
 }else if(season){
  validateSeasonPrepared(prepared);
  if(prepared.article.kind!=='season-results')throw Error('season-native-prepare-invalid');
 }else if(prepared.title!==nativeTitle(prepared.week_end)||prepared.article?.end!==prepared.week_end||typeof prepared.ticket!=='string')throw Error('native-prepare-invalid');
 let remote=null;
 if(remotePresentation){
  if(!draftOnly)throw Error('presentation-draft-only');
  try{remote=validatePresentation(prepared.presentation,{kind,article:prepared.article,title:prepared.title,bodySha:prepared.body_sha256});}
  catch{return {status:'presentation-unavailable'};}
 }
 let session;
 try{session=await openEditor();}
 catch{return {status:'editor-login-required'};}
 try{
  const editorial=remote?remote.editorial:additional?additional.build(prepared.article):season?buildSeasonResultsEditorial(prepared.article):buildWeeklyEditorial(prepared.article);
  let rendered;
  try{rendered=remote?await remoteCapture(prepared,{kind,loadCover:additional?.loadCover}):await capture(prepared.article);}
  catch(error){if(remote)return {status:'presentation-unavailable'};throw error;}
  if(JSON.stringify(rendered.blocks)!==JSON.stringify(editorial.blocks)||rendered.title!==editorial.title||
   JSON.stringify(rendered.media.map(m=>({id:m.id,alt:m.alt})))!==JSON.stringify(editorial.media))throw Error('native-render-content-mismatch');
  const pack=remote?nativePresentationPackage(kind,editorial,prepared.article,rendered.media):additional?additionalNativePackage(editorial,rendered.media,{kind:additional.kind,seasonName:prepared.article.seasonName}):season?nativeSeasonPackage(editorial,rendered.media,prepared.article.seasonName):nativePackage(editorial,rendered.media,prepared.week_end);
  if(pack.body_sha256!==prepared.body_sha256)throw Error('native-render-body-mismatch');
  const params={ticket:prepared.ticket,manifest_sha256:pack.manifest_sha256};
  const claim=await request('claim',{...params,body_sha256:pack.body_sha256,media_manifest:pack.media_manifest,...(remote?{presentation_sha256:remote.sha256}:{})});
  if(['receipt-exists','unexpected-public-post'].includes(claim.status))return {status:claim.status};
  if(claim.status!=='claimed')throw Error('native-claim-invalid');
  let stage='admission';
  try{
   // The native creator draft is hosted by Patreon; admit before transferring
   // any names outside the private desktop, then confirm again at Publish.
   const admission=await request('admit',params);
   if(admission.status!=='admitted')throw Error('native-admission-refused');
   let confirmed=false;
   stage='editor';
   if(draftOnly){
    let registered=null;
    const saved=await publish({session,editorial,media:rendered.media,pack,...(additional?{renderHtml:additionalNativeHtml}:{}),draftOnly:true,onDraftOpened:async draftId=>{
     if(registered||!/^\d{1,20}$/.test(draftId))throw Error('draft-registration-invalid');
     const registration=await call('draft-register',{...params,kind,draftId});
     if(registration.status!=='draft-registered')throw Error('draft-registration-failed');
     registered=draftId;
    }});
    if(!registered||saved?.draftSaved!==true||saved.draftId!==registered)throw Error('draft-save-unverified');
    stage='receipt';
    const ready=await call('draft-ready',{...params,kind,draftId:registered,savedVerified:true});
    if(ready.status!=='draft-ready')throw Error('draft-ready-refused');
    return {status:'draft-ready'};
   }
   const submitted=await publish({session,editorial,media:rendered.media,pack,...(additional?{renderHtml:additionalNativeHtml}:{}),onSubmit:async()=>{
    stage='confirmation';
    if(confirmed)throw Error('native-confirm-already-used');
    const result=await request('confirm',params);
    if(result.status!=='publish-confirmed')throw Error('native-confirm-refused');
    confirmed=true;
    stage='publish';
   }});
   if(!confirmed||submitted?.submitted!==true)throw Error('native-submit-unconfirmed');
   stage='receipt';
   await request('queued',params);
   // A later scheduled tick reconciles only. An uncertain response cannot
   // regenerate or submit another draft.
   return {status:'queued-awaiting-verification'};
  }catch(error){
   const failure_stage=nativeReviewStage(error?.nativeReviewStage||stage);
   // A lost response to draft-ready may mean the durable ready receipt already
   // exists. Do not invalidate the admitted receipt or prevent its email retry.
   if(!(draftOnly&&stage==='receipt'))await request('review',{...params,failure_stage}).catch(()=>{});
   return {status:'review-'+failure_stage};
  }
 }finally{await session.close();}
}

export function runPairedNativeTick({capture=captureWeeklyEditorial,...options}){
 return runNativeArticleTick({...options,capture,season:false});
}
export function runPairedNativeSeasonTick({capture=captureNativeSeasonResults,...options}){
 return runNativeArticleTick({...options,capture,season:true});
}

export function runPairedNativeGuideTick({capture=captureNativeGuide,...options}){
 return runNativeArticleTick({...options,capture,additional:{
  kind:'midseason-guide',prefix:'season-guide-native-',identity:r=>({post_key:validSeasonKey(r.post_key)}),
  validate:p=>{validateSeasonPrepared(p);if(p.article.kind!=='midseason-guide')throw Error('native-guide-invalid-prepared');},
  build:a=>buildNativeGuidePresentation(a).editorial
 }});
}
export async function noLegacyPickAttempt(prepared,{env=process.env,checkAccess=access}={}){
 const f=checkNativePickFeed(prepared.article);
 if(!env.LOCALAPPDATA)throw Error('native-pick-local-state-unavailable');
 const file=join(env.LOCALAPPDATA,'PackOnePatreon',f.publication_day+'.json');
 try{await checkAccess(file);return false;}
 catch(e){if(e.code==='ENOENT')return true;throw Error('native-pick-local-state-unavailable');}
}
export async function fetchFrozenPickCover(feed,{fetchImpl=fetch}={}){
 const f=checkNativePickFeed(feed);
 const response=await fetchImpl('https://raw.githubusercontent.com/killjoy00/mtg-ev-analyzer/packone-patreon-feed/'+f.image_path,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000)});
 if(!response.ok||Number(response.headers.get('content-length')||0)>12_000_000)throw Error('native-pick-cover-unavailable');
 const reader=response.body?.getReader();
 if(!reader)throw Error('native-pick-cover-unavailable');
 let total=0;const chunks=[];
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>12_000_000)throw Error('native-pick-cover-too-large');chunks.push(Buffer.from(value));}
 }finally{await reader.cancel().catch(()=>{});}
 return Buffer.concat(chunks);
}
export function runPairedNativePickTick({capture=null,loadCover=fetchFrozenPickCover,preflight=noLegacyPickAttempt,...options}){
 return runNativeArticleTick({...options,capture:capture||(async f=>captureNativePick(f,await loadCover(f))),additional:{
  kind:'pick-of-week',prefix:'pick-native-',identity:r=>({publication_day:r.publication_day}),
  validate:p=>{const f=checkNativePickFeed(p.article);if(p.title!==f.title||p.publication_day!==f.publication_day||typeof p.ticket!=='string')throw Error('native-pick-invalid-prepared');},
  build:buildNativePickEditorial,preflight,loadCover
 }});
}

/** Owner-invoked disposable draft only. No weekly API, production content,
 * admission, or publish confirmation can be reached by this function. */
export async function runNativeEditorDiagnostic({env=process.env,capture=captureWeeklyEditorial,openEditor=openNativeCreator,publish=publishNativeInEditor}={}){
 const formats=['mixed','powered-cube','latest'];
 const board=environment=>({environment,rows:[{rank:1,name:'Synthetic test A',score:98.1,average_score:90,days:5},{rank:2,name:'Synthetic test B',score:95,average_score:88,days:4}]});
 const article={start:'2020-01-06',end:'2020-01-12',weekly:formats.map(board),seasonName:'Synthetic test format',seasonBoards:formats.map(board),perfectDailies:[],hardest:null,easiest:null};
 let session;
 try{
  session=await openEditor({env});
  const editorial=buildWeeklyEditorial(article),rendered=await capture(article),pack=nativePackage(editorial,rendered.media,article.end);
  const result=await publish({session,editorial,media:rendered.media,pack,diagnostic:true});
  return result?.diagnosticVerified===true?'native-diagnostic-verified':'review-unknown';
 }catch(error){
  return nativeNavigationDiagnosticCode(error?.nativeDiagnosticCode)||'review-'+nativeReviewStage(error?.nativeReviewStage||'unknown');
 }finally{if(session)await session.close().catch(()=>{});}
}
