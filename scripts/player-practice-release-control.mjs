// #2018 release-control primitives; no production mutation or deployment here.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const stateFile='.github/player-practice-difficulty.json';
const modes=Object.freeze(['off','on']);
const validMode=mode=>modes.includes(mode);
export function playerPracticeReleaseSettings(value){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid Practice difficulty settings');
 const keys=Object.keys(value).sort().join(',');
 if(value.mode==='off'&&keys==='mode')return 'off';
 if(value.mode==='on'&&keys==='mode,owner_approval'&&typeof value.owner_approval==='string'&&value.owner_approval.trim()&&value.owner_approval.length<=300&&!/[\r\n]/.test(value.owner_approval))return 'on';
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
 const actual=health.player_practice_difficulty_enabled;
 // A healthy pinned legacy runtime is implicitly off. An unrelated release
 // may install dormant code; missing marker never authorizes activation.
 if(actual===undefined&&desired==='off')return;
 if(actual===undefined&&desired==='on'&&protectedRelease&&explicit==='on')return;
 if(typeof actual!=='boolean')throw Error('Unverifiable Practice difficulty runtime');
 if(actual===(desired==='on'))return;
 if(!protectedRelease||explicit!==desired)throw Error('Practice difficulty mode changes require an explicit protected release request');
}
export function assertPlayerPracticeRuntime(health,mode,commit){
 if(!validMode(mode)||health?.ok!==true||health.service!=='draft-run'||!/^[a-f0-9]{40}$/.test(health.release_commit||'')||health.release_commit!==commit||health.player_practice_difficulty_enabled!==(mode==='on'))
  throw Error('Practice difficulty runtime mode or revision mismatch');
}
export function playerPracticeMaintenanceEnabled(mode,{target,event,authorizedPreparation=false}={}){
 if(!validMode(mode)||!['development','production'].includes(target)||!['schedule','workflow_run','workflow_dispatch','protected_release'].includes(event))
  throw Error('Invalid Practice difficulty maintenance context');
 if(event==='protected_release')return mode==='on'&&authorizedPreparation===true;
 if(target==='development')return event==='workflow_dispatch'&&authorizedPreparation===true;
 // No override for dormant scheduled/manual production maintenance.
 return mode==='on';
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  if(process.argv[2]!=='mode')throw Error('Invalid Practice difficulty release control action');
  console.log(readPlayerPracticeRelease());
 }catch{
  console.error('Practice difficulty release control refused invalid or missing settings.');
  process.exitCode=1;
 }
}
