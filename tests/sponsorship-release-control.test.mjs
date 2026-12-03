import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {sponsorshipReleaseSettings,readSponsorshipRelease,expectedSponsorshipDelivery,expectedSponsorshipWebReady} from '../scripts/sponsorship-release-control.mjs';

const ready={webReady:true,nativeReady:true};
const notReady={webReady:false,nativeReady:false};
const live={mode:'all-platforms',owner_approval:'Owner-approved isolated fixture',web_release:'web fixture',ios_release:'iOS fixture',android_release:'Android fixture'};

test('off mode remains off even when all reviewed clients are staged',()=>{
  assert.deepEqual(sponsorshipReleaseSettings({mode:'off'},notReady),{delivery:'0',webReady:'0'});
  assert.deepEqual(sponsorshipReleaseSettings({mode:'off'},ready),{delivery:'0',webReady:'1'});
  assert.throws(()=>sponsorshipReleaseSettings({mode:'off',extra:true},ready));
  assert.throws(()=>sponsorshipReleaseSettings({},ready));
});
test('live mode requires explicit three-platform release evidence and both ready clients',()=>{
  assert.deepEqual(sponsorshipReleaseSettings(live,ready),{delivery:'1',webReady:'1'});
  for(const input of [null,{mode:'on'},{mode:'all-platforms'},{...live,owner_approval:''},{...live,ios_release:' '},{...live,android_release:null},{...live,web_release:'bad\ninput'},{...live,extra:'unexpected'}])
    assert.throws(()=>sponsorshipReleaseSettings(input,ready));
  for(const flags of [notReady,{webReady:true,nativeReady:false},{webReady:false,nativeReady:true},{}])
    assert.throws(()=>sponsorshipReleaseSettings(live,flags));
});
test('checked-in release setting is valid; client readiness is separate',()=>{
  const current=JSON.parse(fs.readFileSync('.github/sponsorship-delivery.json','utf8'));
  assert.equal(readSponsorshipRelease().delivery,current.mode==='all-platforms'?'1':'0');
  const workflow=fs.readFileSync('.github/workflows/secure-auth-release.yml','utf8');
  assert.equal(workflow.split('PACK1_SPONSORSHIP_DELIVERY_ENABLED=$SPONSORSHIP_DELIVERY').length-1,2);
  assert.ok(workflow.includes('.github/sponsorship-delivery.json'));
  assert.ok(workflow.includes('--expect-sponsorship-delivery="$SPONSORSHIP_DELIVERY"'));
  assert.ok(workflow.includes('--expect-sponsorship-web-ready="$SPONSORSHIP_WEB_READY"'));
});
test('release smoke supports on/off and rejects invalid or conflicting expectations',()=>{
  assert.equal(expectedSponsorshipDelivery([]),null);
  assert.equal(expectedSponsorshipDelivery(['--expect-sponsorship-delivery=1']),true);
  assert.equal(expectedSponsorshipDelivery(['--expect-sponsorship-delivery=0']),false);
  assert.equal(expectedSponsorshipDelivery(['--expect-dormant-sponsorships']),false);
  assert.equal(expectedSponsorshipWebReady(['--expect-sponsorship-web-ready=1']),true);
  for(const args of [['--expect-sponsorship-delivery=on'],['--expect-dormant-sponsorships','--expect-sponsorship-delivery=1']])
    assert.throws(()=>expectedSponsorshipDelivery(args));
  assert.throws(()=>expectedSponsorshipWebReady([]));
});
