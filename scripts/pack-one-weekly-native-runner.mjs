// Shared private native recap and season-results publisher. Other lanes keep
// using the existing PostyBirb bridge. No names, raw article or media logged.
import {captureWeeklyEditorial} from './pack-one-weekly-render.mjs';
import {buildWeeklyEditorial,buildSeasonResultsEditorial} from './pack-one-weekly-editorial.mjs';
import {captureNativeSeasonResults} from './pack-one-season-render.mjs';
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
async function runNativeArticleTick({call,capture,openEditor=openNativeCreator,publish=publishNativeInEditor,verify=verifyNativePublic,season=false}){
 const request=(action,params={})=>call((season?'season-native-':'native-')+action,params);
 const identity=receipt=>season?{post_key:validSeasonKey(receipt.post_key)}:{week_end:receipt.week_end};
 const history=await request('status');
 if(!Array.isArray(history.pending)||history.pending.length>20)throw Error('native-status-invalid');
 if(history.status==='schema-unavailable')return {status:'schema-unavailable'};
 let previous=null;
 for(const receipt of history.pending){
  try{const status=await reconcile(request,receipt,verify,identity(receipt));if(!previous?.startsWith('review-'))previous=status;}
  catch{previous=receipt.state==='review'?nativeReviewStatus(receipt.last_status):'review-required';}
 }
 const prepared=await request('prepare');
 if(prepared.status!=='prepared'){
  if(!['outside-window','native-disabled','receipt-exists','already-verified','review-required','schema-unavailable','unexpected-public-post'].includes(prepared.status))throw Error('native-prepare-invalid');
  return {status:previous||prepared.status};
 }
 if(season){
  validateSeasonPrepared(prepared);
  if(prepared.article.kind!=='season-results')throw Error('season-native-prepare-invalid');
 }else if(prepared.title!==nativeTitle(prepared.week_end)||prepared.article?.end!==prepared.week_end||typeof prepared.ticket!=='string')throw Error('native-prepare-invalid');
 let session;
 try{session=await openEditor();}
 catch{return {status:'editor-login-required'};}
 try{
  const editorial=season?buildSeasonResultsEditorial(prepared.article):buildWeeklyEditorial(prepared.article);
  const rendered=await capture(prepared.article);
  if(JSON.stringify(rendered.blocks)!==JSON.stringify(editorial.blocks)||rendered.title!==editorial.title||
   JSON.stringify(rendered.media.map(m=>({id:m.id,alt:m.alt})))!==JSON.stringify(editorial.media))throw Error('native-render-content-mismatch');
  const pack=season?nativeSeasonPackage(editorial,rendered.media,prepared.article.seasonName):nativePackage(editorial,rendered.media,prepared.week_end);
  if(pack.body_sha256!==prepared.body_sha256)throw Error('native-render-body-mismatch');
  const params={ticket:prepared.ticket,manifest_sha256:pack.manifest_sha256};
  const claim=await request('claim',{...params,body_sha256:pack.body_sha256,media_manifest:pack.media_manifest});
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
   const submitted=await publish({session,editorial,media:rendered.media,pack,onSubmit:async()=>{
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
   await request('review',{...params,failure_stage}).catch(()=>{});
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
