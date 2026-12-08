import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {playerPracticeReleaseSettings,readPlayerPracticeRelease,reviewedPlayerPracticeRequest,authorizePlayerPracticeTransition,assertPlayerPracticeRuntime,playerPracticeMaintenanceEnabled,practiceReleaseTimeoutMinutes,productionPracticeMaintenanceReady} from '../scripts/player-practice-release-control.mjs';
const commit='a'.repeat(40),legacy={ok:true,service:'draft-run',release_commit:commit};
const health=mode=>({...legacy,player_practice_difficulty_enabled:mode==='on',player_practice_difficulty_mode:mode});
test('persistent setting matches its reviewed file; malformed or missing settings fail closed',()=>{
 assert.equal(readPlayerPracticeRelease(),playerPracticeReleaseSettings(JSON.parse(fs.readFileSync('.github/player-practice-difficulty.json','utf8'))));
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
 authorizePlayerPracticeTransition(health('on'),'on',null,{protectedRelease:true});
 authorizePlayerPracticeTransition(health('off'),'off',null);
 for(const [from,to] of [['off','on'],['on','drain'],['drain','on'],['on','off'],['drain','off']]){
  assert.throws(()=>authorizePlayerPracticeTransition(health(from),to,null,{protectedRelease:true}));
  assert.throws(()=>authorizePlayerPracticeTransition(health(from),to,to));
  authorizePlayerPracticeTransition(health(from),to,to,{protectedRelease:true});
 }
 authorizePlayerPracticeTransition(legacy,'on','on',{protectedRelease:true});
 assertPlayerPracticeRuntime(health('on'),'on',commit);
 assertPlayerPracticeRuntime(health('drain'),'drain',commit);
 assert.throws(()=>assertPlayerPracticeRuntime(legacy,'off',commit));
 assert.throws(()=>assertPlayerPracticeRuntime(health('off'),'on',commit));
 authorizePlayerPracticeTransition(health('on'),'off','off',{protectedRelease:true});
 authorizePlayerPracticeTransition(health('drain'),'off','off',{protectedRelease:true});
 assert.throws(()=>authorizePlayerPracticeTransition(health('off'),'drain','drain',{protectedRelease:true}));
 assert.equal(playerPracticeReleaseSettings({mode:'drain',owner_approval:'Approved drain fixture'}),'drain');
});
test('dormant production maintenance cannot start even by ordinary dispatch',()=>{
 for(const event of ['schedule','workflow_run','workflow_dispatch','protected_release']){
  assert.equal(playerPracticeMaintenanceEnabled('off',{target:'production',event,authorizedPreparation:true}),false);
  assert.equal(playerPracticeMaintenanceEnabled('on',{target:'production',event,authorizedPreparation:true}),true);
  assert.equal(playerPracticeMaintenanceEnabled('drain',{target:'production',event,authorizedPreparation:true}),true);
 }
 assert.equal(playerPracticeMaintenanceEnabled('on',{target:'production',event:'protected_release'}),false);
 assert.equal(playerPracticeMaintenanceEnabled('off',{target:'development',event:'workflow_dispatch',authorizedPreparation:true}),true);
 assert.throws(()=>playerPracticeMaintenanceEnabled('invalid',{target:'production',event:'schedule'}));
});

test('active hotfix schema gate requires both reviewed migrations and enabled guards, never prediction readiness',async()=>{
 const {verifyPlayerPracticeSchema}=await import('../scripts/verify-player-practice-schema.mjs');
 const {createHash}=await import('node:crypto');
 const rows=['0101_player_practice_predictions.sql','0102_player_practice_measurement_receipts.sql'].map(name=>({name,state:'applied',sha256:createHash('sha256').update(fs.readFileSync('migrations/'+name)).digest('hex')}));
 let calls=0;
 assert.equal(await verifyPlayerPracticeSchema(async sql=>{
  assert.doesNotMatch(sql,/completed_at|row_count|SELECT .*trophy.*score|INSERT |UPDATE |DELETE /i);
  return {rows:++calls===1?rows:[{ok:'t'}]};
 }),true);
 assert.equal(calls,2);
 await assert.rejects(verifyPlayerPracticeSchema(async()=>({rows:rows.slice(0,1)})),/ledger incomplete/);
 calls=0;await assert.rejects(verifyPlayerPracticeSchema(async()=>({rows:++calls===1?rows:[{ok:false}]})),/prerequisites/);
});

test('only a reviewed explicit activation expands the release deadline',()=>{
 assert.equal(practiceReleaseTimeoutMinutes({},'off'),35);
 assert.equal(practiceReleaseTimeoutMinutes({},'on'),35);
 assert.equal(practiceReleaseTimeoutMinutes({player_practice_difficulty:'off'},'off'),35);
 assert.equal(practiceReleaseTimeoutMinutes({player_practice_difficulty:'drain'},'drain'),35);
 assert.equal(practiceReleaseTimeoutMinutes({player_practice_difficulty:'on'},'on'),120);
 assert.throws(()=>practiceReleaseTimeoutMinutes({player_practice_difficulty:'on'},'off'));
 const workflow=fs.readFileSync('.github/workflows/secure-auth-release.yml','utf8');
 assert.ok(workflow.includes('timeout-minutes: ${{ fromJSON(needs.budget.outputs.minutes) }}'));
 assert.equal((workflow.match(/timeout --kill-after=30s 39m node scripts\/packone-materialize-player-practice\.mjs --prepare/g)||[]).length,2);
});

test('periodic production preparation waits for a deployed matching mode',async()=>{
 const response=value=>async()=>({ok:true,json:async()=>value});
 assert.equal(await productionPracticeMaintenanceReady('off',async()=>assert.fail('Dormant must not probe')),false);
 assert.equal(await productionPracticeMaintenanceReady('on',response(legacy)),false);
 assert.equal(await productionPracticeMaintenanceReady('on',response(health('off'))),false);
 assert.equal(await productionPracticeMaintenanceReady('on',response(health('on'))),true);
 assert.equal(await productionPracticeMaintenanceReady('drain',response(health('on'))),false);
 await assert.rejects(productionPracticeMaintenanceReady('on',response({...health('on'),release_commit:'bad'})));
});
