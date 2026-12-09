// Persistent reviewed selection mode; scheduled precompute follows this mode.
// Only the protected release can change the effective production mode.
// No URLs, branch IDs, commands, credentials or arbitrary env names in state.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export const PLAYER_DAILY_RELEASE_MODES=Object.freeze(['off','on']);
const stateFile='.github/player-daily-selection.json';
const contentStateFile='.github/player-daily-content.json';
const productionHealth='https://br-orange-feather-ayps8kep-draftrunapi.compute.c-5.us-east-2.aws.neon.tech/health?quick=1';

export function playerDailyReleaseSettings(value){
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid player Daily release settings.');
  const keys=Object.keys(value).sort().join(',');
  if(value.mode==='off'&&keys==='mode')return 'off';
  if(value.mode==='on'&&keys==='mode,owner_approval'&&
     typeof value.owner_approval==='string'&&value.owner_approval.trim().length>0&&
     value.owner_approval.length<=300&&!/[\r\n]/.test(value.owner_approval))return 'on';
  throw Error('Player Daily activation requires an explicit reviewed owner approval.');
}
export function readPlayerDailyRelease(root='.'){
  return playerDailyReleaseSettings(JSON.parse(fs.readFileSync(path.join(root,stateFile),'utf8')));
}
export function readPlayerDailyContentRelease(root='.'){
  return playerDailyReleaseSettings(JSON.parse(fs.readFileSync(path.join(root,contentStateFile),'utf8')));
}
export function reviewedPlayerDailyRequest(request,mode){
  if(!PLAYER_DAILY_RELEASE_MODES.includes(mode))throw Error('Invalid player Daily release mode.');
  const explicit=Object.hasOwn(request,'player_daily_selection')?request.player_daily_selection:null;
  if(explicit!==null&&explicit!==mode)throw Error('Player Daily request and persistent mode disagree.');
  return explicit;
}
export function reviewedPlayerDailyContentRequest(request,mode,selection){
  const explicit=reviewedPlayerDailyRequest(
    Object.hasOwn(request,'player_daily_content')?{player_daily_selection:request.player_daily_content}:{},mode);
  if(mode==='on'&&selection!=='on')throw Error('Player Daily content requires the player selector.');
  return explicit;
}
export function expectedPlayerDailySelection(args,flag='--expect-player-daily-selection='){
  const values=args.filter(x=>x.startsWith(flag)).map(x=>x.slice(flag.length));
  if(!values.length)return null;
  if(values.length!==1||!PLAYER_DAILY_RELEASE_MODES.includes(values[0]))
    throw Error('Invalid player Daily selection expectation.');
  return values[0]==='on';
}
export function expectedPlayerDailyContent(args){
  return expectedPlayerDailySelection(args,'--expect-player-daily-content=');
}
export function assertPlayerDailyRuntime(health,expected,commit){
  if(typeof expected!=='boolean'||health?.ok!==true||health.service!=='draft-run'||
     (commit!==undefined&&health.release_commit!==commit)||
     health.player_daily_selection_enabled!==expected)
    throw Error('Player Daily effective runtime mode or revision does not match the reviewed release.');
}
export function authorizePlayerDailyTransition(health,desired,explicit,{protectedRelease=false}={}){
  if(!PLAYER_DAILY_RELEASE_MODES.includes(desired)||
     health?.ok!==true||health.service!=='draft-run')throw Error('Cannot verify current player Daily release mode.');
  const actual=health.player_daily_selection_enabled;
  if(typeof actual!=='boolean'){
    // A healthy legacy runtime with a pinned revision may be replaced in
    // one protected release. An explicit matching request is required.
    if(actual===undefined&&/^[a-f0-9]{40}$/.test(health.release_commit||'')&&protectedRelease&&explicit===desired)return;
    throw Error('Player Daily legacy runtime requires an explicit protected release request.');
  }
  if(actual===(desired==='on'))return;
  if(!protectedRelease||explicit!==desired)throw Error('Player Daily mode changes require an explicit protected release request.');
}
export function authorizePlayerDailyContentTransition(health,desired,explicit,options){
  const actual=health?.player_daily_content_enabled;
  // Builds predating the content selector have no marker and serve the existing selector.
  const legacy=actual===undefined&&/^[a-f0-9]{40}$/.test(health?.release_commit||'');
  authorizePlayerDailyTransition({...health,player_daily_selection_enabled:legacy?false:actual},desired,explicit,options);
}
export function playerDailyPrecomputeEnabled(mode,{target,event,override=''}={}){
  if(!PLAYER_DAILY_RELEASE_MODES.includes(mode)||!['development','production'].includes(target)||
     !['schedule','workflow_run','workflow_dispatch'].includes(event))throw Error('Player Daily invalid precompute context.');
  if(target==='development')return event==='workflow_dispatch';
  // The override only permits an explicitly dispatched dormant preparation.
  return mode==='on'||(event==='workflow_dispatch'&&override==='1');
}
export async function verifyProductionPlayerDailyTransition(desired,explicit,protectedRelease,fetcher=fetch,content){
  let response;
  try{response=await fetcher(productionHealth,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)});}
  catch{throw Error('Unable to verify production player Daily runtime.');}
  if(!response.ok)throw Error('Unable to verify production player Daily runtime.');
  const health=await response.json();
  authorizePlayerDailyTransition(health,desired,explicit,{protectedRelease});
  if(content)authorizePlayerDailyContentTransition(health,content.mode,content.explicit,{protectedRelease});
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const mode=readPlayerDailyRelease();
    const action=process.argv[2];
    if(action==='mode')console.log(mode);
    else if(action==='content-mode'){
      const content=readPlayerDailyContentRelease();
      reviewedPlayerDailyContentRequest({},content,mode);
      console.log(content);
    }
    else if(action==='precompute-enabled'){
      const [target,event,override]=process.argv.slice(3);
      console.log(playerDailyPrecomputeEnabled(mode,{target,event,override})?'true':'false');
    }else if(action==='guard-protected'){
      const request=JSON.parse(fs.readFileSync('.github/secure-auth-release-request.json','utf8'));
      const content=readPlayerDailyContentRelease();
      await verifyProductionPlayerDailyTransition(mode,reviewedPlayerDailyRequest(request,mode),true,fetch,
        {mode:content,explicit:reviewedPlayerDailyContentRequest(request,content,mode)});
    }else if(action==='guard-manual'){
      const expected=process.argv[3];
      if(mode!==expected)throw Error('Pinned release and current main player Daily modes disagree.');
      // Older pinned commits use their original script. New commits preserve
      // the effective content mode as well as the base selector.
      const content=readPlayerDailyContentRelease();
      reviewedPlayerDailyContentRequest({},content,mode);
      if(content!==process.argv[4])throw Error('Pinned release and current main player Daily content modes disagree.');
      await verifyProductionPlayerDailyTransition(mode,null,false,fetch,{mode:content,explicit:null});
    }else throw Error('Invalid player Daily release control action.');
  }catch(error){
    // Never emit remote payloads, credentials or release request content.
    console.error('Player Daily release control refused the operation: '+(error.message?.startsWith('Player Daily')||error.message?.startsWith('Install and verify')||error.message?.startsWith('Pinned release')?error.message:'invalid or unverifiable release settings.'));
    process.exitCode=1;
  }
}
