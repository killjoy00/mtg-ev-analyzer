import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {playerDailyReleaseSettings,readPlayerDailyRelease,reviewedPlayerDailyRequest,expectedPlayerDailySelection,assertPlayerDailyRuntime,authorizePlayerDailyTransition,verifyProductionPlayerDailyTransition,playerDailyPrecomputeEnabled} from '../scripts/player-daily-release-control.mjs';
import api from '../worker/draft-run-function.mjs';
import {authorizePlayerDailyContentTransition,expectedPlayerDailyContent,readPlayerDailyContentRelease,reviewedPlayerDailyContentRequest} from '../scripts/player-daily-release-control.mjs';

const commit='a'.repeat(40),health=active=>({ok:true,service:'draft-run',release_commit:commit,player_daily_selection_enabled:active});
const approval={mode:'on',owner_approval:'Public owner approval reference for isolated fixture'};

test('Daily content activation and rollback need explicit protected requests while the base mode is preserved',()=>{
 const original={...health(true)};
 const active={...original,player_daily_content_enabled:true};
 assert.ok(['off','on'].includes(readPlayerDailyContentRelease()));
 assert.equal(reviewedPlayerDailyContentRequest({},'off','on'),null);
 assert.equal(reviewedPlayerDailyContentRequest({player_daily_content:'on'},'on','on'),'on');
 assert.throws(()=>reviewedPlayerDailyContentRequest({player_daily_content:'on'},'off','on'),/disagree/);
 assert.throws(()=>reviewedPlayerDailyContentRequest({player_daily_content:'on'},'on','off'),/requires the player selector/);
 authorizePlayerDailyContentTransition(original,'off',null);
 assert.throws(()=>authorizePlayerDailyContentTransition(original,'on','on'),/explicit protected/);
 assert.throws(()=>authorizePlayerDailyContentTransition(original,'on',null,{protectedRelease:true}),/explicit protected/);
 authorizePlayerDailyContentTransition(original,'on','on',{protectedRelease:true});
 authorizePlayerDailyContentTransition(active,'on',null);
 assert.throws(()=>authorizePlayerDailyContentTransition(active,'off',null,{protectedRelease:true}),/explicit protected/);
 authorizePlayerDailyContentTransition(active,'off','off',{protectedRelease:true});
 assert.equal(expectedPlayerDailyContent(['--expect-player-daily-selection=on','--expect-player-daily-content=off']),false);
 assert.throws(()=>expectedPlayerDailyContent(['--expect-player-daily-content=development']));
});

test('persistent mode is explicitly dormant or approved, with no implicit activation',()=>{
 assert.equal(playerDailyReleaseSettings({mode:'off'}),'off');
 assert.equal(playerDailyReleaseSettings(approval),'on');
 for(const value of [null,{},[],{mode:'on'},{...approval,owner_approval:' '},{...approval,owner_approval:'bad\nvalue'},{...approval,host:'unexpected'},{mode:'off',owner_approval:'stale'},{mode:true}])
  assert.throws(()=>playerDailyReleaseSettings(value));
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'player-daily-release-'));
 try{
  fs.mkdirSync(path.join(root,'.github'));
  const file=path.join(root,'.github/player-daily-selection.json');
  assert.throws(()=>readPlayerDailyRelease(root));
  for(const value of [{mode:'off'},approval,{mode:'off'}]){
   fs.writeFileSync(file,JSON.stringify(value));
   assert.equal(readPlayerDailyRelease(root),value.mode);
   // An unrelated release request has no effect on persistent state.
   assert.equal(reviewedPlayerDailyRequest({operation:'deploy-secure-auth',reason:'unrelated'},readPlayerDailyRelease(root)),null);
   assert.equal(readPlayerDailyRelease(root),value.mode);
  }
 }finally{fs.rmSync(root,{recursive:true,force:true});}
 assert.equal(readPlayerDailyRelease(),playerDailyReleaseSettings(JSON.parse(fs.readFileSync('.github/player-daily-selection.json','utf8'))));
});

test('only explicit protected transitions can activate or roll back production',()=>{
 for(const [old,desired] of [[false,'off'],[true,'on']]){
  authorizePlayerDailyTransition(health(old),desired,null);
  authorizePlayerDailyTransition(health(old),desired,null,{protectedRelease:true});
 }
 for(const [old,desired] of [[false,'on'],[true,'off']]){
  assert.throws(()=>authorizePlayerDailyTransition(health(old),desired,desired),/explicit protected/);
  assert.throws(()=>authorizePlayerDailyTransition(health(old),desired,null,{protectedRelease:true}),/explicit protected/);
  authorizePlayerDailyTransition(health(old),desired,desired,{protectedRelease:true});
 }
 const legacy={ok:true,service:'draft-run',release_commit:commit};
 for(const desired of ['off','on']){
  authorizePlayerDailyTransition(legacy,desired,desired,{protectedRelease:true});
  assert.throws(()=>authorizePlayerDailyTransition(legacy,desired,null,{protectedRelease:true}),/explicit protected/);
  assert.throws(()=>authorizePlayerDailyTransition(legacy,desired,desired),/explicit protected/);
  assert.throws(()=>authorizePlayerDailyTransition(legacy,desired,desired==='on'?'off':'on',{protectedRelease:true}),/explicit protected/);
  assert.throws(()=>authorizePlayerDailyTransition({...legacy,release_commit:'unknown'},desired,desired,{protectedRelease:true}),/explicit protected/);
  assert.throws(()=>authorizePlayerDailyTransition({...legacy,player_daily_selection_enabled:null},desired,desired,{protectedRelease:true}),/explicit protected/);
 }
 assert.throws(()=>authorizePlayerDailyTransition({...health(false),ok:false},'off',null));
 assert.throws(()=>reviewedPlayerDailyRequest({player_daily_selection:'on'},'off'),/disagree/);
 assert.equal(reviewedPlayerDailyRequest({player_daily_selection:'off'},'off'),'off');
});

test('ongoing production refresh follows reviewed mode, override only applies to manual dispatch',()=>{
 for(const event of ['schedule','workflow_run','workflow_dispatch']){
  assert.equal(playerDailyPrecomputeEnabled('on',{target:'production',event}),true);
  assert.equal(playerDailyPrecomputeEnabled('off',{target:'production',event}),false);
  assert.equal(playerDailyPrecomputeEnabled('off',{target:'production',event,override:'1'}),event==='workflow_dispatch');
  assert.equal(playerDailyPrecomputeEnabled('off',{target:'development',event}),event==='workflow_dispatch');
 }
 assert.throws(()=>playerDailyPrecomputeEnabled('invalid',{target:'production',event:'schedule'}));
 assert.throws(()=>playerDailyPrecomputeEnabled('on',{target:'unknown',event:'schedule'}));
 assert.throws(()=>playerDailyPrecomputeEnabled('on',{target:'production',event:'push'}));
});

test('production guard only uses fixed read-only health and fails closed on unavailable runtime',async()=>{
 const calls=[];
 await verifyProductionPlayerDailyTransition('on','on',true,async(url,options)=>{
  calls.push({url,options});return Response.json(health(false));
 });
 assert.equal(calls.length,1);
 assert.match(calls[0].url,/^https:\/\/br-orange-feather-ayps8kep-draftrunapi\.compute\.c-5\.us-east-2\.aws\.neon\.tech\/health\?quick=1$/);
 assert.equal(calls[0].options.method,undefined);
 assert.equal(calls[0].options.redirect,'error');
 await assert.rejects(verifyProductionPlayerDailyTransition('on',null,false,async()=>Response.json(health(false))),/explicit protected/);
 await assert.rejects(verifyProductionPlayerDailyTransition('off','off',true,async()=>new Response('',{status:503})),/Unable to verify/);
});

test('release acceptance checks effective runtime and exact revision, including rollback',async()=>{
 for(const mode of ['off','on']){
  const active=mode==='on';
  assert.equal(expectedPlayerDailySelection(['--expect-player-daily-selection='+mode]),active);
  assertPlayerDailyRuntime(health(active),active,commit);
  assert.throws(()=>assertPlayerDailyRuntime(health(!active),active,commit));
  assert.throws(()=>assertPlayerDailyRuntime({...health(active),release_commit:'b'.repeat(40)},active,commit));
 }
 assert.equal(expectedPlayerDailySelection([]),null);
 for(const args of [['--expect-player-daily-selection=true'],['--expect-player-daily-selection=off','--expect-player-daily-selection=on']])
  assert.throws(()=>expectedPlayerDailySelection(args));
 const original=process.env.PACK1_PLAYER_DAILY_SELECTION;
 try{
  for(const mode of ['off','on','off',undefined]){
   if(mode===undefined)delete process.env.PACK1_PLAYER_DAILY_SELECTION;
   else process.env.PACK1_PLAYER_DAILY_SELECTION=mode;
   const response=await api.fetch(new Request('https://example.invalid/health?quick=1'));
   assert.equal(response.status,200);
   const data=await response.json();
   assertPlayerDailyRuntime(data,mode==='on');
  }
 }finally{if(original===undefined)delete process.env.PACK1_PLAYER_DAILY_SELECTION;else process.env.PACK1_PLAYER_DAILY_SELECTION=original;}
});

test('both deployment paths explicitly install and verify the persistent flag; only reviewed request triggers release',()=>{
 const protectedFlow=fs.readFileSync('.github/workflows/secure-auth-release.yml','utf8');
 const manual=fs.readFileSync('.github/workflows/deploy-functions.yml','utf8');
 const trigger=protectedFlow.split('permissions:')[0];
 assert.doesNotMatch(trigger,/player-daily-selection\.json/,'Dormant integration must not automatically release');
 assert.match(trigger,/secure-auth-release-request\.json/);
 assert.ok(protectedFlow.indexOf('guard-protected')<protectedFlow.indexOf('Apply additive secure-session schema'));
 assert.equal(protectedFlow.split('PACK1_PLAYER_DAILY_SELECTION=$PLAYER_DAILY_SELECTION').length-1,4,'draftrunapi and the pack1growth cache watchdog, development and production');
 assert.equal(protectedFlow.split('--expect-player-daily-selection="$PLAYER_DAILY_SELECTION"').length-1,3);
 assert.match(protectedFlow,/PLAYER_DAILY_SELECTION: \$\{\{ steps\.request\.outputs\.player_daily_selection \}\}/);
 assert.match(manual,/group: pack1-secure-auth-release/);
 assert.ok(manual.indexOf('player_daily_mode=$(node')<manual.indexOf('git checkout --detach'));
 assert.ok(manual.indexOf('guard-manual')<manual.indexOf('Restore serving index visibility'));
 assert.equal(manual.split('PACK1_PLAYER_DAILY_SELECTION=$PLAYER_DAILY_SELECTION').length-1,2,'draftrunapi and the pack1growth cache watchdog');
 for(const flow of [protectedFlow,manual])assert.match(flow,/if \[\[ "\$slug" == pack1growth \]\]; then\n              # The player cache watchdog \(#2018\) follows the same reviewed Daily mode\.\n              extra\+=\(--env "PACK1_PLAYER_DAILY_SELECTION=\$PLAYER_DAILY_SELECTION"\)/);
 assert.equal(manual.split('--expect-player-daily-selection="$PLAYER_DAILY_SELECTION"').length-1,2);
});

test('protected activation verifies caches after each migration and before either enabled deployment',()=>{
 const release=fs.readFileSync('.github/workflows/secure-auth-release.yml','utf8');
 for(const [schema,env,deploy] of [
  ['Apply additive secure-session schema to development','development','Deploy exact revision to development'],
  ['Apply additive secure-account schema to production','production','Deploy the development-tested revision to production']
 ]){
  const start=release.indexOf('Prepare and verify player Daily predictions for '+env);
  const end=release.indexOf(deploy);
  assert.ok(release.indexOf(schema)<start&&start<end);
  const step=release.slice(start,end);
  assert.match(step,/if: steps\.request\.outputs\.player_daily_selection == 'on'/);
  assert.match(step,/PACK1_PLAYER_DAILY_PRECOMPUTE: '1'/);
  assert.ok(step.indexOf('run-player-daily-precompute.sh --refresh')<step.indexOf('run-player-daily-precompute.sh --verify'));
  assert.match(step,/run-player-daily-precompute\.sh --verify/);
 }
 const refresh=fs.readFileSync('.github/workflows/player-daily-precompute.yml','utf8');
 const gate=refresh.slice(refresh.indexOf('  gate:'),refresh.indexOf('  precompute:'));
 assert.match(gate,/precompute-enabled/);
 assert.doesNotMatch(gate,/NEON_API_KEY|DATABASE_URL/);
 assert.match(refresh,/needs\.gate\.outputs\.enabled == 'true'/);
 assert.doesNotMatch(refresh,/vars\.PACK1_PLAYER_DAILY_PRECOMPUTE == '1'/);
});
