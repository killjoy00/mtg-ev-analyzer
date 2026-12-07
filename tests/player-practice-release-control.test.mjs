import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {playerPracticeReleaseSettings,readPlayerPracticeRelease,reviewedPlayerPracticeRequest,authorizePlayerPracticeTransition,assertPlayerPracticeRuntime,playerPracticeMaintenanceEnabled} from '../scripts/player-practice-release-control.mjs';
const commit='a'.repeat(40),legacy={ok:true,service:'draft-run',release_commit:commit};
const health=active=>({...legacy,player_practice_difficulty_enabled:active});
test('persistent setting is explicitly dormant; malformed or missing settings fail closed',()=>{
 assert.equal(readPlayerPracticeRelease(),'off');
 assert.equal(playerPracticeReleaseSettings({mode:'on',owner_approval:'Approved isolated fixture'}),'on');
 for(const value of [null,[],{}, {mode:'on'},{mode:'on',owner_approval:' '},{mode:'off',owner_approval:'old'},{mode:'on',owner_approval:'test\ninvalid'}])
  assert.throws(()=>playerPracticeReleaseSettings(value));
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'player-practice-release-'));
 try{assert.throws(()=>readPlayerPracticeRelease(root));}finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('unrelated protected release can deploy dormant code on a healthy legacy runtime',()=>{
 assert.equal(reviewedPlayerPracticeRequest({operation:'deploy-secure-auth'},'off'),null);
 authorizePlayerPracticeTransition(legacy,'off',null,{protectedRelease:true});
 assert.throws(()=>authorizePlayerPracticeTransition(legacy,'on',null,{protectedRelease:true}));
 assert.throws(()=>authorizePlayerPracticeTransition({...legacy,release_commit:'unknown'},'off',null,{protectedRelease:true}));
 assert.throws(()=>authorizePlayerPracticeTransition({...legacy,player_practice_difficulty_enabled:null},'off',null,{protectedRelease:true}));
 assert.throws(()=>reviewedPlayerPracticeRequest({player_practice_difficulty:null},'off'));
 assert.throws(()=>reviewedPlayerPracticeRequest({player_practice_difficulty:'on'},'off'));
});
test('preserve authorized active mode; transitions require explicit protected request',()=>{
 authorizePlayerPracticeTransition(health(true),'on',null,{protectedRelease:true});
 authorizePlayerPracticeTransition(health(false),'off',null);
 for(const [from,to] of [[false,'on'],[true,'off']]){
  assert.throws(()=>authorizePlayerPracticeTransition(health(from),to,null,{protectedRelease:true}));
  assert.throws(()=>authorizePlayerPracticeTransition(health(from),to,to));
  authorizePlayerPracticeTransition(health(from),to,to,{protectedRelease:true});
 }
 authorizePlayerPracticeTransition(legacy,'on','on',{protectedRelease:true});
 assertPlayerPracticeRuntime(health(true),'on',commit);
 assert.throws(()=>assertPlayerPracticeRuntime(legacy,'off',commit));
 assert.throws(()=>assertPlayerPracticeRuntime(health(false),'on',commit));
});
test('dormant production maintenance cannot start even by ordinary dispatch',()=>{
 for(const event of ['schedule','workflow_run','workflow_dispatch','protected_release']){
  assert.equal(playerPracticeMaintenanceEnabled('off',{target:'production',event,authorizedPreparation:true}),false);
  assert.equal(playerPracticeMaintenanceEnabled('on',{target:'production',event,authorizedPreparation:true}),true);
 }
 assert.equal(playerPracticeMaintenanceEnabled('on',{target:'production',event:'protected_release'}),false);
 assert.equal(playerPracticeMaintenanceEnabled('off',{target:'development',event:'workflow_dispatch',authorizedPreparation:true}),true);
 assert.throws(()=>playerPracticeMaintenanceEnabled('invalid',{target:'production',event:'schedule'}));
});
