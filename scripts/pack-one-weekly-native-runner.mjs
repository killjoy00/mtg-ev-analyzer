// Private native recap lane for the ONE desktop publisher. Other lanes keep
// using the existing PostyBirb bridge. No names, raw article or media logged.
import {captureWeeklyEditorial} from './pack-one-weekly-render.mjs';
import {buildWeeklyEditorial} from './pack-one-weekly-editorial.mjs';
import {nativePackage,checkNativePackage,nativeTitle,nativeReviewStage,nativeReviewStatus} from '../weekly-native-contract.mjs';
import {openNativeCreator,publishNativeInEditor,verifyNativePublic,nativeNavigationDiagnosticCode} from './pack-one-weekly-native-editor.mjs';

async function reconcile(call,receipt,verify){
 if(!checkNativePackage(receipt))throw Error('native-receipt-invalid');
 const {found}=await call('native-find',{week_end:receipt.week_end});
 if(!found)return receipt.state==='review'?nativeReviewStatus(receipt.last_status):'queued-awaiting-verification';
 if(await verify({...receipt,url:found.url})!==true)throw Error('native-public-not-verified');
 const result=await call('native-finish',{week_end:receipt.week_end,url:found.url,publishedAt:found.publishedAt,
  body_sha256:receipt.body_sha256,manifest_sha256:receipt.manifest_sha256,visualVerified:true});
 if(!['verified','already-verified'].includes(result.status))throw Error('native-public-not-verified');
 return result.status;
}
export async function runPairedNativeTick({call,capture=captureWeeklyEditorial,openEditor=openNativeCreator,
 publish=publishNativeInEditor,verify=verifyNativePublic}){
 const history=await call('native-status');
 if(!Array.isArray(history.pending)||history.pending.length>20)throw Error('native-status-invalid');
 if(history.status==='schema-unavailable')return {status:'schema-unavailable'};
 let previous=null;
 for(const receipt of history.pending){
  try{const status=await reconcile(call,receipt,verify);if(!previous?.startsWith('review-'))previous=status;}
  catch{previous=receipt.state==='review'?nativeReviewStatus(receipt.last_status):'review-required';}
 }
 const prepared=await call('native-prepare');
 if(prepared.status!=='prepared'){
  if(!['outside-window','native-disabled','receipt-exists','already-verified','review-required','schema-unavailable'].includes(prepared.status))throw Error('native-prepare-invalid');
  return {status:previous||prepared.status};
 }
 if(prepared.title!==nativeTitle(prepared.week_end)||prepared.article?.end!==prepared.week_end||typeof prepared.ticket!=='string')throw Error('native-prepare-invalid');
 let session;
 try{session=await openEditor();}
 catch{return {status:'editor-login-required'};}
 try{
  const editorial=buildWeeklyEditorial(prepared.article);
  const rendered=await capture(prepared.article);
  if(JSON.stringify(rendered.blocks)!==JSON.stringify(editorial.blocks)||rendered.title!==editorial.title||
   JSON.stringify(rendered.media.map(m=>({id:m.id,alt:m.alt})))!==JSON.stringify(editorial.media))throw Error('native-render-content-mismatch');
  const pack=nativePackage(editorial,rendered.media,prepared.week_end);
  if(pack.body_sha256!==prepared.body_sha256)throw Error('native-render-body-mismatch');
  const params={ticket:prepared.ticket,manifest_sha256:pack.manifest_sha256};
  const claim=await call('native-claim',{...params,body_sha256:pack.body_sha256,media_manifest:pack.media_manifest});
  if(claim.status==='receipt-exists')return {status:'receipt-exists'};
  if(claim.status!=='claimed')throw Error('native-claim-invalid');
  let stage='admission';
  try{
   // The native creator draft is hosted by Patreon; admit before transferring
   // any names outside the private desktop, then confirm again at Publish.
   const admission=await call('native-admit',params);
   if(admission.status!=='admitted')throw Error('native-admission-refused');
   let confirmed=false;
   stage='editor';
   const submitted=await publish({session,editorial,media:rendered.media,pack,onSubmit:async()=>{
    stage='confirmation';
    if(confirmed)throw Error('native-confirm-already-used');
    const result=await call('native-confirm',params);
    if(result.status!=='publish-confirmed')throw Error('native-confirm-refused');
    confirmed=true;
    stage='publish';
   }});
   if(!confirmed||submitted?.submitted!==true)throw Error('native-submit-unconfirmed');
   stage='receipt';
   await call('native-queued',params);
   // A later scheduled tick reconciles only. An uncertain response cannot
   // regenerate or submit another draft.
   return {status:'queued-awaiting-verification'};
  }catch(error){
   const failure_stage=nativeReviewStage(error?.nativeReviewStage||stage);
   await call('native-review',{...params,failure_stage}).catch(()=>{});
   return {status:'review-'+failure_stage};
  }
 }finally{await session.close();}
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
  const result=await publish({session,editorial,media:rendered.media,pack,diagnostic:true,diagnosticEnv:env});
  return result?.diagnosticVerified===true?'native-diagnostic-verified':'review-unknown';
 }catch(error){
  return nativeNavigationDiagnosticCode(error?.nativeDiagnosticCode)||'review-'+nativeReviewStage(error?.nativeReviewStage||'unknown');
 }finally{if(session)await session.close().catch(()=>{});}
}
