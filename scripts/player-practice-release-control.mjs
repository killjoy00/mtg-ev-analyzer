// #2018 release-control primitives; no production mutation or deployment here.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const stateFile='.github/player-practice-difficulty.json';
export const PLAYER_PRACTICE_RELEASE_MODES=Object.freeze(['off','on','drain']);
const validMode=mode=>PLAYER_PRACTICE_RELEASE_MODES.includes(mode);
const productionHealth='https://br-orange-feather-ayps8kep-draftrunapi.compute.c-5.us-east-2.aws.neon.tech/health?quick=1';
export function playerPracticeReleaseSettings(value){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid Practice difficulty settings');
 const keys=Object.keys(value).sort().join(',');
 if(value.mode==='off'&&keys==='mode')return 'off';
 if(['on','drain'].includes(value.mode)&&keys==='mode,owner_approval'&&typeof value.owner_approval==='string'&&value.owner_approval.trim()&&value.owner_approval.length<=300&&!/[\r\n]/.test(value.owner_approval))return value.mode;
 throw Error('Practice difficulty activation requires reviewed owner approval');
}
export function readPlayerPracticeRelease(root='.'){
 return playerPracticeReleaseSettings(JSON.parse(fs.readFileSync(path.join(root,stateFile),'utf8')));
}
export function reviewedPlayerPracticeRequest(request,mode){
 if(!validMode(mode)||!request||typeof request!=='object'||Array.isArray(request))throw Error('Invalid Practice difficulty release request');
 if(!Object.hasOwn(request,'player_practice_difficulty'))return null;
 const explicit=request.player_practice_difficulty;
 if(!validMode(explicit)||explicit!==mode)throw Error('Practice difficulty request and persistent mode disagree');
 return explicit;
}
export function authorizePlayerPracticeTransition(health,desired,explicit,{protectedRelease=false}={}){
 if(!validMode(desired)||(explicit!==null&&explicit!==desired)||health?.ok!==true||health.service!=='draft-run'||!/^[a-f0-9]{40}$/.test(health.release_commit||''))
  throw Error('Cannot verify current Practice difficulty release mode');
 const marker=health.player_practice_difficulty_mode,enabled=health.player_practice_difficulty_enabled;
 const actual=marker===undefined&&enabled===undefined?'off':marker;
 if(!validMode(actual)||(marker!==undefined&&enabled!==(actual==='on')))throw Error('Unverifiable Practice difficulty runtime');
 if(actual===desired)return;
 // Owner decision (2026-12-07): a protected explicit off request may retire
 // calibrated assignments immediately; unfinished reroll rights are not a gate.
 if(actual==='off'&&desired==='drain')throw Error('Cannot drain an inactive Practice rating system');
 if(!protectedRelease||explicit!==desired)throw Error('Practice difficulty mode changes require an explicit protected release request');
}
export function assertPlayerPracticeRuntime(health,mode,commit){
 if(!validMode(mode)||health?.ok!==true||health.service!=='draft-run'||!/^[a-f0-9]{40}$/.test(health.release_commit||'')||health.release_commit!==commit||health.player_practice_difficulty_enabled!==(mode==='on')||health.player_practice_difficulty_mode!==mode)
  throw Error('Practice difficulty runtime mode or revision mismatch');
}
export function playerPracticeMaintenanceEnabled(mode,{target,event,authorizedPreparation=false}={}){
 if(!validMode(mode)||!['development','production'].includes(target)||!['schedule','workflow_run','workflow_dispatch','protected_release'].includes(event))
  throw Error('Invalid Practice difficulty maintenance context');
 if(event==='protected_release')return mode!=='off'&&authorizedPreparation===true;
 if(target==='development')return event==='workflow_dispatch'&&authorizedPreparation===true;
 // No override for dormant scheduled/manual production maintenance.
 return mode!=='off';
}
// Only an explicit reviewed on request expands the protected release budget.
export function practiceReleaseTimeoutMinutes(request,mode){
 return reviewedPlayerPracticeRequest(request,mode)==='on'?120:35;
}
export function expectedPlayerPracticeMode(args){
 const values=args.filter(v=>v.startsWith('--expect-player-practice-difficulty='));
 if(!values.length)return null;
 const mode=values[0].split('=')[1];
 if(values.length!==1||!validMode(mode)||values[0]!=='--expect-player-practice-difficulty='+mode)throw Error('Invalid Practice difficulty expectation');
 return mode;
}
// Do not let newly committed desired mode on trigger scheduled writes
// while the protected first activation has not actually deployed.
export async function productionPracticeMaintenanceReady(mode,fetcher=fetch){
 if(!validMode(mode))throw Error('Invalid Practice maintenance mode');
 if(mode==='off')return false;
 const response=await fetcher(productionHealth,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)});
 if(!response.ok)throw Error('Production Practice health unavailable');
 const health=await response.json();
 const marker=health?.player_practice_difficulty_mode,enabled=health?.player_practice_difficulty_enabled;
 const actual=marker===undefined&&enabled===undefined?'off':marker;
 // Reuse the existing strict health checks without authorizing a transition.
 authorizePlayerPracticeTransition(health,actual,null);
 return actual===mode;
}
export async function verifyProductionPlayerPracticeTransition(mode,explicit,protectedRelease,fetcher=fetch){
 const response=await fetcher(productionHealth,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)});
 if(!response.ok)throw Error('Production Practice health unavailable');
 authorizePlayerPracticeTransition(await response.json(),mode,explicit,{protectedRelease});
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  const mode=readPlayerPracticeRelease(),action=process.argv[2];
  if(action==='mode')console.log(mode);
  else if(action==='release-timeout')console.log(practiceReleaseTimeoutMinutes(JSON.parse(fs.readFileSync('.github/secure-auth-release-request.json','utf8')),mode));
  else if(action==='maintenance-ready')console.log(await productionPracticeMaintenanceReady(mode)?'true':'false');
  else if(action==='guard-protected'){
   const request=JSON.parse(fs.readFileSync('.github/secure-auth-release-request.json','utf8'));
   await verifyProductionPlayerPracticeTransition(mode,reviewedPlayerPracticeRequest(request,mode),true);
  }else if(action==='guard-manual'){
   if(process.argv[3]!==mode)throw Error('Pinned Practice mode disagrees with main');
   await verifyProductionPlayerPracticeTransition(mode,null,false);
  }else if(action==='maintenance-enabled'){
   const [target,event,approved]=process.argv.slice(3);
   console.log(playerPracticeMaintenanceEnabled(mode,{target,event,authorizedPreparation:approved==='1'})?'true':'false');
  }else throw Error('Invalid Practice difficulty release control action');
 }catch{
  console.error('Practice difficulty release control refused invalid or missing settings.');
  process.exitCode=1;
 }
}
