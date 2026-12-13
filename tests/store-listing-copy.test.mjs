import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {copy,requestSpec,validate,applyApple,applyPlay} from '../.github/scripts/apply-store-listing-copy.mjs';

test('approved copy, keyword and footer contract',()=>{
  validate();
  assert.equal(copy.apple.version,'1.8');
  assert.equal(copy.apple.keywords,'booster,pick,trophy,cube,leaderboard,practice,puzzle,training,pack1,pack 1,p1p1,card,strategy');
  assert.equal(copy.googlePlay.shortDescription,'Make your picks from real trophy drafts. Three free Dailies. No account needed.');
  assert.equal(copy.apple.promotionalText,"Three free Dailies every day. Make your picks from real trophy drafts, compare scores and explore the trophy drafters' decks.");
  assert.doesNotMatch(copy.apple.description,/Scryfall|Fan Content permitted|Privacy Policy:/);
  assert.doesNotMatch(copy.googlePlay.fullDescription,/Scryfall|Fan Content permitted|EULA/);
  const {playProductionVersionCode:_code,...commonRequest}=requestSpec;
  const appleRequest={...commonRequest,platform:'apple',appleVersion:copy.apple.version};
  validate(appleRequest);
  assert.throws(()=>validate({...appleRequest,appleVersion:'1.5'}));
  assert.throws(()=>validate({...appleRequest,platform:'both'}));
  assert.throws(()=>validate({...appleRequest,platform:'google-play'}));
  assert.throws(()=>validate({...appleRequest,platform:'google-play',appleVersion:null}));
  validate({...appleRequest,platform:'google-play',appleVersion:null,playProductionVersionCode:'101463'});
});
function appleMock({state='PREPARE_FOR_SUBMISSION',privacy=true}={}){
  const calls=[],v={versionString:'1.8',platform:'IOS',appVersionState:state};
  let attrs={description:'old',keywords:'old',promotionalText:'old',whatsNew:'unchanged',marketingUrl:'https://packone.pro/',supportUrl:'https://packone.pro/contact/'};
  const asc=async(path,{method='GET',body}={})=>{
    calls.push({path,method,body});
    if(path.startsWith('/v1/apps/6814318676?'))return {data:{attributes:{bundleId:'pro.packone.app'}}};
    if(path.includes('/appStoreVersions?'))return {data:[{id:'v',attributes:v}]};
    if(path.includes('/appInfos?'))return {data:[{id:'i',attributes:{appStoreState:'PREPARE_FOR_SUBMISSION'}}]};
    if(path.includes('/appInfoLocalizations?'))return {data:[{attributes:{locale:'en-US',name:copy.apple.name,subtitle:copy.apple.subtitle,privacyPolicyUrl:privacy?'https://packone.pro/privacy/':null}}]};
    if(path.includes('/appStoreVersionLocalizations?'))return {data:[{id:'l',attributes:{locale:'en-US'}}]};
    if(path==='/v1/appStoreVersions/v')return {data:{attributes:v}};
    if(path==='/v1/appStoreVersionLocalizations/l'){
      if(method==='PATCH')attrs={...attrs,...body.data.attributes};
      return {data:{attributes:{...attrs}}};
    }
    throw Error('Unexpected endpoint');
  };
  return {asc,calls};
}
test('Apple patches exactly three versioned text fields and is idempotent',async()=>{
  const {asc,calls}=appleMock();
  const r=await applyApple(asc,'1.8');
  assert.equal(r.verified,true);assert.equal(r.submitted,false);
  const patches=calls.filter(x=>x.method!=='GET');
  assert.equal(patches.length,1);
  assert.equal(patches[0].path,'/v1/appStoreVersionLocalizations/l');
  assert.deepEqual(Object.keys(patches[0].body.data.attributes).sort(),['description','keywords','promotionalText']);
  assert.equal((await applyApple(asc,'1.8')).changed,false);
  assert.equal(calls.filter(x=>x.method!=='GET').length,1);
});
test('Apple refuses noneditable version, wrong version and unverified privacy URL',async()=>{
  for(const [version,opts] of [['1.8',{state:'WAITING_FOR_REVIEW'}],['1.5',{}],['1.8',{privacy:false}]]){
    const {asc,calls}=appleMock(opts);
    await assert.rejects(applyApple(asc,version));
    assert.ok(calls.every(x=>x.method==='GET'));
  }
});
function playMock({review=false,published=true,productionCode='101463'}={}){
  const calls=[];let current={language:'en-US',title:copy.googlePlay.title,shortDescription:'old',fullDescription:'old',video:'https://example.invalid/video'},pending;
  const play=async(path,{method='GET',body}={})=>{
    calls.push({path,method,body});
    if(path==='/tracks/production/releases')return {releases:[{track:'production',releaseLifecycleState:published?'RELEASE_LIFECYCLE_STATE_PUBLISHED':'RELEASE_LIFECYCLE_STATE_IN_REVIEW',activeArtifacts:[{versionCode:productionCode}]}]};
    if(path==='/edits'&&method==='POST'){pending={...current};return {id:'e'};}
    if(path==='/edits/e/listings/en-US'){if(method==='PUT')pending={...body};return {...pending};}
    if(path==='/edits/e:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW'){
      if(review)throw Error('In review');
      current={...pending};return {};
    }
    if(path==='/edits/e'&&method==='DELETE')return {};
    throw Error('Unexpected endpoint');
  };
  return {play,calls};
}
test('Play listing-only edit uses review-preserving commit and preserves video',async()=>{
  const {play,calls}=playMock();
  assert.equal((await applyPlay(play,'101463')).verified,true);
  assert.equal(calls.filter(x=>x.path.includes(':commit')).length,1);
  assert.equal(calls.find(x=>x.method==='PUT').body.video,'https://example.invalid/video');
  assert.ok(calls.every(x=>(!x.path.includes('/tracks')||x.method==='GET')&&!x.path.includes('/images')));
});
test('Play never retries with a review-canceling commit',async()=>{
  const {play,calls}=playMock({review:true});
  await assert.rejects(applyPlay(play,'101463'),/In review/);
  assert.equal(calls.filter(x=>x.path.includes(':commit')).length,1);
  assert.equal(calls.at(-1).method,'DELETE');
});
test('Play refuses to open an edit unless the exact production release is published',async()=>{
  for(const options of [{published:false},{productionCode:'101445'}]){
    const {play,calls}=playMock(options);
    await assert.rejects(applyPlay(play,'101463'));
    assert.deepEqual(calls.map(x=>[x.method,x.path]),[['GET','/tracks/production/releases']]);
  }
});
test('protected main-only single-provider trigger',()=>{
  const workflow=readFileSync('.github/workflows/store-listing-copy.yml','utf8');
  assert.match(workflow,/environment: pack-one-mobile-release/);
  assert.match(workflow,/refs\/heads\/main/);
  assert.match(workflow,/store-listing-copy-request\.json/);
  assert.match(workflow,/steps\.scope\.outputs\.platform == 'apple'/);
  assert.match(workflow,/steps\.scope\.outputs\.platform == 'google-play'/);
  assert.doesNotMatch(workflow,/workflow_dispatch:|pull_request:/);
});
