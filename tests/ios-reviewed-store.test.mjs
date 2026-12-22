import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {run,validateRequest,reviewedStoreRequest} from '../.github/scripts/ios-reviewed-store.mjs';

const request={version:'1.9.2',build:'199999',operation:'submit',reason:'Synthetic exact build for mocked release tests.'};
const file='.github/ios-reviewed-store.json';
test('only the reviewed train and an exact replacement build are accepted',()=>{
  if(existsSync(file))validateRequest(JSON.parse(readFileSync(file,'utf8')));
  for(const patch of [{operation:'auto'},{version:'1.9'},{build:'101557'},{build:199999},{reason:''},{url:'other'}])
    assert.throws(()=>validateRequest({...request,...patch}));
});
function fixture({build=request.build,state='PREPARE_FOR_SUBMISSION',wrong=false,extra=false,active=false,swap=false,draft=false}={}){
  const writes=[];
  const version={id:'version',attributes:{platform:'IOS',versionString:'1.9.2',appVersionState:state,releaseType:'MANUAL'}};
  const detail={id:'detail',attributes:{contactEmail:'fixture',contactPhone:'fixture',notes:'Preserve this'}};
  const loc={id:'local',attributes:{locale:'en-US'}};
  const item={attributes:{state:'READY_FOR_REVIEW'},relationships:{appStoreVersion:{data:{id:'version'}}}};
  let submitted=false,reads=0;
  async function api(path,method='GET',body){
    const route=path.split('?')[0];
    if(method!=='GET'){
      writes.push(body.data.type);
      if(route==='/v1/reviewSubmissions')return {data:{id:'submission',attributes:{state:'READY_FOR_REVIEW'}}};
      if(route==='/v1/appStoreReviewDetails/detail')Object.assign(detail.attributes,body.data.attributes);
      if(route==='/v1/appStoreVersionLocalizations/local')Object.assign(loc.attributes,body.data.attributes);
      if(route==='/v1/reviewSubmissions/submission')submitted=body.data.attributes.submitted;
      return {};
    }
    if(route.endsWith('/build'))return {data:{id:swap&&++reads>=3?'other':'build',attributes:{
      version:wrong?'101557':build,processingState:'VALID',buildAudienceType:'APP_STORE_ELIGIBLE'}}};
    if(route.endsWith('/appStoreVersions'))return {data:[version]};
    if(route.endsWith('/version'))return {data:version};
    if(route.endsWith('/buildBetaDetail'))return {data:{attributes:{internalBuildState:'IN_BETA_TESTING'}}};
    if(route.endsWith('/betaGroups'))return {data:[{id:'group',attributes:{isInternalGroup:true}}]};
    if(route.endsWith('/reviewSubmissions'))return {data:active||draft?[{id:'submission',attributes:{
      platform:'IOS',state:active?'IN_REVIEW':'READY_FOR_REVIEW'}}]:[]};
    if(route.endsWith('/items'))return {data:extra?[item,item]:[item]};
    if(route.endsWith('/appStoreReviewDetail'))return {data:detail};
    if(route.endsWith('/appStoreVersionLocalizations'))return {data:[loc]};
    if(route.endsWith('/submission')&&submitted)return {data:{attributes:{state:'WAITING_FOR_REVIEW'}}};
    if(route==='/v1/apps/6814318676')return {data:{attributes:{bundleId:'pro.packone.app'}}};
    throw Error('Unexpected read');
  }
  return {api,writes,detail};
}
test('new and previously prepared single-item drafts preserve reviewer details and stop after submission',async()=>{
  for(const draft of [false,true]){
    const h=fixture({draft});
    assert.equal((await run(request,h.api)).state,'WAITING_FOR_REVIEW');
    assert.match(h.detail.attributes.notes,/^Preserve this\n\nPack One supports/);
    assert.equal(h.writes.includes('reviewSubmissionItems'),!draft);
    assert.equal(h.writes.at(-1),'reviewSubmissions');
    assert.ok(!h.writes.includes('appStoreVersionReleaseRequests'));
  }
});
test('never submit another build or a mixed submission',async()=>{
  for(const opts of [{wrong:true},{active:true},{draft:true,extra:true},{swap:true,draft:true},{state:'REJECTED'}]){
    const h=fixture(opts);
    await assert.rejects(run(request,h.api));
    assert.ok(!h.writes.includes('reviewSubmissions'));
  }
});
test('release requires approved exact build and a separate request',async()=>{
  const r={...request,operation:'release',territory_digest:'a'.repeat(64)};
  await assert.rejects(run(r,fixture().api));
  const h=fixture({state:'PENDING_DEVELOPER_RELEASE'});
  await run({...r,operation:'status'},h.api);
  assert.deepEqual(h.writes,[]);
  assert.equal((await run(r,h.api)).releaseRequested,true);
  assert.deepEqual(h.writes,['appStoreVersionReleaseRequests']);
});

import {territoryFingerprint} from '../.github/scripts/ios-reviewed-territories.mjs';
test('preserve current storefronts including US and Canada and pin the set for manual release',()=>{
  const all=['USA','CAN',...Array.from({length:173},(_,i)=>'Z'+String.fromCharCode(65+Math.floor(i/26),65+i%26))];
  const selected=all.slice(0,83);
  const submit={...request,build:'101565'};
  const digest=territoryFingerprint(submit,all,selected);
  const release={...submit,operation:'release',territory_digest:digest};
  validateRequest(release);
  assert.equal(territoryFingerprint(release,all,selected.toReversed()),digest);
  assert.throws(()=>validateRequest({...submit,operation:'release'}));
  assert.throws(()=>territoryFingerprint({...submit,operation:'release'},all,selected));
  assert.throws(()=>territoryFingerprint(release,all,[...selected.slice(0,-1),all[83]]));
  for(const bad of [all.slice(1,84),selected.slice(1),[...selected,all[83]],selected.with(3,selected[2])])
    assert.throws(()=>territoryFingerprint(submit,all,bad));
  assert.throws(()=>territoryFingerprint(submit,all.slice(1),selected));
  assert.throws(()=>territoryFingerprint(request,all,selected));
});

test('reviewed iOS status and release leave an approved website campaign running',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ios-store-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const dir of ['.github','mobile/src'])mkdirSync(join(root,dir),{recursive:true});
  const write=(path,data)=>writeFileSync(join(root,path),typeof data==='string'?data:JSON.stringify(data));
  const env={GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'push',GITHUB_REPOSITORY:'killjoy00/mtg-ev-analyzer'};
  const mode='.github/sponsorship-delivery.json';
  const web={mode:'web-only',owner_approval:'Approved fixture',web_release:'Website fixture'};
  const release={...request,build:'101565',operation:'release',territory_digest:'a'.repeat(64)};
  const submit={...request,build:release.build};
  const read=()=>reviewedStoreRequest(env,root);
  write('mobile/store-release.json',{appStoreVersion:release.version});
  write('sponsorship-config.js','globalThis.PACKONE_SPONSORSHIPS=Object.freeze({enabled:true});');
  write('mobile/src/config.ts','const productionSponsorshipsReviewed = true;');
  write(mode,{mode:'off'});
  write(file,submit);
  assert.deepEqual(read(),submit);
  write(mode,web);
  assert.throws(read,/initial submission/);
  write(file,{...release,operation:'status'});
  const h=fixture({state:'PENDING_DEVELOPER_RELEASE',build:release.build});
  assert.equal((await run(read(),h.api)).state,'PENDING_DEVELOPER_RELEASE');
  assert.deepEqual(h.writes,[]);
  write(file,release);
  for(const opts of [{state:'IN_REVIEW'},{state:'PENDING_DEVELOPER_RELEASE',wrong:true}]){
    const blocked=fixture({...opts,build:release.build});
    await assert.rejects(run(read(),blocked.api));
    assert.deepEqual(blocked.writes,[]);
  }
  assert.equal((await run(read(),h.api)).releaseRequested,true);
  assert.deepEqual(h.writes,['appStoreVersionReleaseRequests']);
  assert.deepEqual(JSON.parse(readFileSync(join(root,mode),'utf8')),web);
  for(const patch of [{GITHUB_REF:'refs/heads/other'},{GITHUB_EVENT_NAME:'pull_request'},{GITHUB_REPOSITORY:'other/repo'}])
    assert.throws(()=>reviewedStoreRequest({...env,...patch},root),/main branch/);
  for(const bad of [{...web,owner_approval:''},{mode:'unknown'},
    {...web,mode:'all-platforms',ios_release:'iOS fixture',android_release:'Android fixture'}]){
    write(mode,bad);
    assert.throws(read);
  }
  write(mode,{mode:'off'});
  assert.deepEqual(read(),release);
});
