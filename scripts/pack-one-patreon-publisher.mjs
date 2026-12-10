// The ONE supported desktop entry point for all Pack One Patreon articles.
// Existing series keep independent durable receipts, but every PostyBirb
// operation uses a single pairing, shared pinned bridge, and serial tick.
// No arbitrary remote scripts, executable download, or unapproved posting.
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import * as paired from './pack-one-weekly-private-runner.mjs';
import {runPairedNativeTick,runPairedNativeSeasonTick,runPairedNativeGuideTick,runPairedNativePickTick,runNativeEditorDiagnostic} from './pack-one-weekly-native-runner.mjs';
import {openNativeCreator} from './pack-one-weekly-native-editor.mjs';
import {NATIVE_REVIEW_STAGES} from '../weekly-native-contract.mjs';

const STATUSES=new Set([
 'outside-window','waiting-feed','public-confirmed','already-verified','verified',
 'receipt-exists','queued-awaiting-verification','review-required','unexpected-public-post',
 ...NATIVE_REVIEW_STAGES.map(stage=>'review-'+stage),
 'failed-closed','not-connected','schema-unavailable','guide-draft-awaiting-approval',
 'guide-evidence-unavailable','lab-disabled','lab-awaiting-approval','season-check-failed','lab-check-failed','native-disabled','editor-login-required'
]);
export function pickDue(now=new Date()){
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',weekday:'short',hour:'2-digit',hourCycle:'h23'}).formatToParts(now).map(p=>[p.type,p.value]));
 return ['Wed','Thu'].includes(parts.weekday)&&Number(parts.hour)>=9;
}
// No composite fallback for results. A new client must first reach the
// native season endpoint; an old/unmigrated backend stops this lane. The
// existing legacy season bridge remains available for the approved guide
// and historical receipt reconciliation only after server cutover.
export async function runSeasonLane({call,bridge,native=runPairedNativeSeasonTick,guide=runPairedNativeGuideTick,legacy=paired.runPairedSeasonTick}){
 const result=await native({call,bridge});
 if(result.status==='schema-unavailable')return result;
 let guideResult,other;
 try{guideResult=await guide({call,bridge});}catch{guideResult={status:'season-check-failed'};}
 // Legacy still reconciles historical receipts, and only prepares guides
 // whose milestone has not crossed the separately reviewed cutover fence.
 try{other=await legacy({call,bridge});}catch{other={status:'season-check-failed'};}
 if(result.status!=='outside-window')return result;
 if(!['outside-window','schema-unavailable'].includes(guideResult.status))return guideResult;
 return other;
}
export async function runUnifiedTick({call,bridge,now=new Date(),
 recap=runPairedNativeTick,season=runSeasonLane,lab=paired.runPairedLabTick,pick=runPairedNativePickTick}){
 // The existing status call authenticates the current owner pairing. A
 // revoked or unavailable pairing stops every automatic publication lane.
 const history=await call('status');
 if(!Array.isArray(history.pending)||history.pending.length>20)throw Error('publisher-pairing-unavailable');
 const result={recap:'not-connected',pick:'outside-window',season:'not-connected',lab:'not-connected'};
 const run=async(key,fn)=>{
  try {
   const value=await fn();
   result[key]=STATUSES.has(value?.status)?value.status:'failed-closed';
  }catch{result[key]='failed-closed';}
 };
 // Native Pick reconciles outstanding receipts even outside the window.
 // Only an explicit server-side legacy transport decision permits the
 // old local bridge. Errors and native-mode waiting never fall back.
 if(typeof pick==='function')await run('pick',async()=>{
  const r=await pick({call,bridge});
  if(r.transport==='legacy'&&pickDue(now))return bridge('pick-tick',{});
  return r;
 });
 // These calls MUST remain sequential, never Promise.all. Each content lane
 // owns admission, exact-version approval, claim, and public reconciliation.
 // A failed lane cannot block independent due articles after authentication.
 for(const [key,tick] of [['recap',recap],['season',season],['lab',lab]]){
  if(typeof tick==='function')await run(key,()=>tick({call,bridge}));
 }
 return result;
}
// Actual Windows entry is draft-only. Legacy dispatch is retained solely for
// compatibility regression tests and old receipt reconciliation, never called
// from publisherMain. The old shell recognizes receipt-exists, not draft-ready.
export async function runDraftUnifiedTick({call,recap=runPairedNativeTick,pick=runPairedNativePickTick,season=runPairedNativeSeasonTick,guide=runPairedNativeGuideTick}){
 const mode=await call('draft-policy');
 if(mode.status!=='draft-only')return {recap:'native-disabled',pick:'native-disabled',season:'native-disabled',lab:'lab-disabled'};
 const history=await call('status');
 if(!Array.isArray(history.pending)||history.pending.length>20)throw Error('publisher-pairing-unavailable');
 const result={recap:'outside-window',pick:'outside-window',season:'outside-window',lab:'lab-disabled'};
 const run=async tick=>{
  try{
   const r=await tick({call,draftOnly:true});
   // The unchanged compact-update GUI has a fixed allowlist. The ready
   // receipt and notification are reported precisely in owner Admin.
   if(r.status==='draft-ready'||r.status==='queued-awaiting-verification')return 'receipt-exists';
   return STATUSES.has(r.status)?r.status:'failed-closed';
  }catch{return 'failed-closed';}
 };
 result.recap=await run(recap);result.pick=await run(pick);
 const finale=await run(season),midseason=await run(guide);
 result.season=finale==='outside-window'?midseason:finale;
 // No provider write is necessary to retry the private notification.
 try{await call('draft-notify');}catch{}
 return result;
}
export async function publisherMain({env=process.env,once=false,check=false,connectNative=false,diagnostic=false}={}){
 const call=paired.createWeeklyApi({env});
 if(diagnostic){
  // Explicit local action only; refuse if production recaps are still enabled.
  const history=await call('native-status');
  if(history.status!=='native-disabled'){console.log('pack-one-publisher:native-diagnostic-pause-required');return;}
  console.log('pack-one-publisher:'+await runNativeEditorDiagnostic({env}));
  return;
 }
 if(connectNative){
  const safe=new Set(['native-editor-browser-closed','native-editor-browser-unavailable','native-editor-creator-page-unrecognized','native-editor-creator-mismatch','native-editor-login-timeout','native-editor-login-required']);
  try{
   const history=await call('status');
   if(!Array.isArray(history.pending))throw Error('publisher-pairing-unavailable');
   const session=await openNativeCreator({env,connect:true});
   await session.close();
   console.log('pack-one-publisher:native-editor-connected');
  }catch(error){
   console.log('pack-one-publisher:'+(safe.has(error.message)?error.message:'native-editor-check-failed'));
  }
  return;
 }
 if(check){
  const result=await call('check');
  if(result.status!=='connections-verified')throw Error('publisher-connection-unavailable');
  const mode=await call('draft-policy');
  if(mode.status!=='draft-only')throw Error('draft-only-not-enabled');
  const session=await openNativeCreator({env,connect:true});
  await session.close();
  console.log('pack-one-publisher:connections-verified');
  return;
 }
 do{
  try{
   const result=await runDraftUnifiedTick({call});
   console.log('pack-one-publisher:'+JSON.stringify(result));
  }catch{
   console.error('pack-one-publisher:failed-closed');
   if(once)process.exitCode=1;
  }
  if(!once)await sleep(60_000);
 }while(!once);
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
 publisherMain({once:process.argv.includes('--once'),check:process.argv.includes('--check-config'),connectNative:process.argv.includes('--connect-native-editor'),diagnostic:process.argv.includes('--test-native-editor')}).catch(()=>{
  console.error('pack-one-publisher:configuration-unavailable');process.exitCode=1;
 });
}
