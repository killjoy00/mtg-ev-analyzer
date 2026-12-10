import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pickDue,runUnifiedTick,runDraftUnifiedTick} from '../scripts/pack-one-patreon-publisher.mjs';

const wed=new Date('2026-11-25T15:10:00Z'),thu=new Date('2026-11-26T15:10:00Z');
test('only the Wednesday and Thursday Chicago pick window is due, including DST',()=>{
 for(const now of [wed,thu,new Date('2026-07-08T14:00:00Z')])assert.equal(pickDue(now),true);
 for(const now of [new Date('2026-11-25T14:59:59Z'),new Date('2026-11-24T20:00:00Z'),new Date('2026-11-27T20:00:00Z'),new Date('2026-07-08T13:59:59Z')])assert.equal(pickDue(now),false);
});
test('all connected series share a single authenticated serial dispatcher and one bridge',async()=>{
 const calls=[];
 const call=async action=>{calls.push(action);return {pending:[]};};
 const bridge=async action=>{calls.push(action);return {status:'public-confirmed'};};
 const lane=name=>async deps=>{
  assert.equal(deps.call,call);assert.equal(deps.bridge,bridge);
  calls.push(name+'-begin');await Promise.resolve();calls.push(name+'-end');
  if(name==='recap')throw Error('private exception');
  return {status:'already-verified'};
 };
 const r=await runUnifiedTick({call,bridge,now:wed,recap:lane('recap'),season:lane('season'),lab:lane('lab'),pick:async()=>({status:'legacy-transport',transport:'legacy'})});
 assert.deepEqual(calls,['status','pick-tick','recap-begin','recap-end','season-begin','season-end','lab-begin','lab-end']);
 assert.deepEqual(r,{recap:'failed-closed',pick:'public-confirmed',season:'already-verified',lab:'already-verified'});
 assert.ok(!JSON.stringify(r).includes('private exception'));
});
test('revoked pairing stops all lanes, and unconnected modules never post',async()=>{
 const never=()=>assert.fail('must not publish');
 await assert.rejects(()=>runUnifiedTick({call:async()=>{throw Error('revoked');},bridge:never,now:wed,recap:never,season:never,lab:never}),/revoked/);
 const r=await runUnifiedTick({call:async()=>({pending:[]}),bridge:never,now:new Date('2026-11-30T18:00:00Z'),recap:async()=>({status:'outside-window'}),season:null,lab:null,pick:async()=>({status:'outside-window'})});
 assert.deepEqual(r,{recap:'outside-window',pick:'outside-window',season:'not-connected',lab:'not-connected'});
});
test('one packaged desktop entry, one shared lock and legacy auto-start retirement',()=>{
 const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
 const setup=read('scripts/patreon-desktop/weekly_setup.py');
 assert.match(setup,/legacy_lock = lock_legacy_instance\(\)/);
 assert.match(setup,/disable_legacy_automatic\(\)/);
 assert.match(setup,/winreg\.DeleteValue\(key, 'PackOnePatreon'\)/);
 assert.match(setup,/scripts\/pack-one-patreon-publisher\.mjs/);
 assert.match(read('scripts/package-weekly-windows.mjs'),/const entry='scripts\/pack-one-patreon-publisher\.mjs'/);
 assert.doesNotMatch(read('.github/workflows/patreon-desktop.yml'),/gh release create/);
});

test('desktop distinguishes creator connection from auto-posting status and disables concurrent actions',()=>{
 const setup=readFileSync(new URL('../scripts/patreon-desktop/weekly_setup.py',import.meta.url),'utf8');
 const main=readFileSync(new URL('../scripts/pack-one-patreon-publisher.mjs',import.meta.url),'utf8');
 assert.match(setup,/NATIVE_CONNECTION_MESSAGES/);
 assert.match(setup,/editor_status = tk.StringVar/);
 assert.match(setup,/button.configure\(state='disabled' if value else 'normal'\)/);
 assert.match(setup,/set_busy\(False\)/);
 for(const code of ['native-editor-browser-closed','native-editor-creator-page-unrecognized','native-editor-creator-mismatch','native-editor-login-timeout']){assert.ok(setup.includes(code));assert.ok(main.includes(code));}
});

test('native Pick transport never falls back to the bridge after a failure or missing feed',async()=>{
 for(const result of [{status:'waiting-feed'},{status:'review-required'},{status:'schema-unavailable'},{status:'queued-awaiting-verification'},null]){
  let bridgeCalls=0;
  const r=await runUnifiedTick({call:async()=>({pending:[]}),bridge:async()=>{bridgeCalls++;},now:wed,recap:null,season:null,lab:null,pick:async()=>{if(!result)throw Error('fixture');return result;}});
  assert.equal(bridgeCalls,0);
  assert.equal(r.pick,result?.status||'failed-closed');
 }
});

test('Windows draft dispatcher cannot reach the legacy bridge or any publication lane before activation',async()=>{
 const never=()=>assert.fail('disabled mode must not touch creator content');
 const held=await runDraftUnifiedTick({call:async action=>{assert.equal(action,'draft-policy');return {status:'draft-disabled'};},recap:never,pick:never,season:never,guide:never});
 assert.equal(held.recap,'native-disabled');
 const calls=[];
 const call=async(action)=>{calls.push(action);return action==='draft-policy'?{status:'draft-only',presentation_version:1}:action==='status'?{pending:[]}:action==='draft-overview'?{status:'draft-overview',lanes:{},email:'email-sent'}:{status:'notifications-checked'};};
 const lane=name=>async({draftOnly,remotePresentation,call:api})=>{assert.equal(draftOnly,true);assert.equal(remotePresentation,true);assert.equal(api,call);calls.push(name);return {status:'draft-ready'};};
 const result=await runDraftUnifiedTick({call,recap:lane('weekly'),pick:lane('pick'),season:lane('season'),guide:lane('guide')});
 assert.deepEqual(calls,['draft-policy','status','weekly','pick','season','guide','draft-public-readback','draft-notify','draft-overview']);
 assert.deepEqual(result,{recap:'draft-ready',pick:'draft-ready',season:'draft-ready',guide:'draft-ready',email:'email-sent'});
});

test('dashboard retains saved drafts across restart and distinguishes owner publication',async()=>{
 const call=async action=>action==='draft-policy'?{status:'draft-only',presentation_version:1}:action==='status'?{pending:[]}:
  action==='draft-overview'?{status:'draft-overview',lanes:{weekly:'draft-ready','pick-of-week':'owner-published','season-results':'draft-incomplete'},email:'email-pending'}:{status:'ok'};
 const lane=status=>async()=>({status});
 const result=await runDraftUnifiedTick({call,recap:lane('receipt-exists'),pick:lane('already-verified'),season:lane('outside-window'),guide:lane('review-inline-upload')});
 assert.deepEqual(result,{recap:'draft-ready',pick:'owner-published',season:'draft-incomplete',guide:'review-inline-upload',email:'email-pending'});
});

test('a draft-enabled but incompatible backend cannot start any article lane',async()=>{
 const never=()=>assert.fail('no creator or publication action');
 for(const mode of [{status:'draft-only'},{status:'draft-only',presentation_version:2}]){
  const result=await runDraftUnifiedTick({call:async action=>{assert.equal(action,'draft-policy');return mode;},recap:never,pick:never,season:never,guide:never});
  assert.equal(result.recap,'presentation-unavailable');assert.equal(result.pick,'presentation-unavailable');assert.equal(result.email,'email-unavailable');
 }
});
