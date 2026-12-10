import test from 'node:test';
import assert from 'node:assert/strict';
import {buildNativePickEditorial,buildNativeGuidePresentation,additionalNativeTextManifest,additionalNativePackage,additionalNativeHtml,checkNativePickFeed,pickEditionHash,pickWindow} from '../patreon-native-additional-contract.mjs';
import {nativePickEdition,frozenPickTransport,NATIVE_PICK_FROM} from '../patreon-native-pick-policy.mjs';
import {runPairedNativeGuideTick,runPairedNativePickTick,noLegacyPickAttempt} from '../scripts/pack-one-weekly-native-runner.mjs';
import {nativePickDeviceAction} from '../worker/native-pick-publisher.mjs';
import {guideArticle,corpusGuideArticle,fixtureSnapshot} from './fixtures/pack-one-season-articles.mjs';
import {PATREON_POLICY} from '../patreon-policy.mjs';
import {nativeHash} from '../weekly-native-contract.mjs';
import {normalizeEditionText} from '../patreon-post-read.mjs';
const now=new Date('2026-12-16T15:10:00Z');
function feedFor(day='2026-12-16'){
 const gate=pickWindow(new Date(day+'T15:10:00Z'));
 const f={version:2,kind:'pick-of-week',...gate,feature_day:gate.week_end,campaign_id:PATREON_POLICY.campaignId,title:'Pack One Pick of the Week',body:'Fixture Set · P1P3 · '+gate.week_end+'\n\nPrior picks: Fixture A, Fixture B.\n\nHere’s what 50 Pack One players picked:\n\n60% chose Fixture A (30 players)\n40% chose Fixture B (20 players)\n\nThe original trophy drafter took Fixture B.\n\nWhat would you take, and why?\n\nPlay today’s Daily: https://packone.pro/',public:true,image_path:day+'/featured-cover.jpg',image_sha256:'a'.repeat(64),publication_key:'pick-of-week:'+day,checked_at:day+'T15:00:00Z',read_check:'native-only',verified_public_url:null};
 return {...f,edition_sha256:pickEditionHash(f)};
}
const fixtureMedia=editorial=>editorial.media.map((m,i)=>({...m,png:Buffer.alloc(1000,i+1),width:960,height:480}));
test('immutable Wednesday key and exact caption survive identical date-free titles and Thursday recovery',()=>{
 const f=feedFor(),next=feedFor('2026-12-23');
 const a=buildNativePickEditorial(f);
 assert.equal(a.title,next.title);assert.notEqual(f.edition_sha256,next.edition_sha256);
 assert.equal(normalizeEditionText(additionalNativeHtml(a)),normalizeEditionText(f.body));
 assert.deepEqual(a.media.map(x=>x.id),['weekly-pick-cover']);
 assert.deepEqual(pickWindow(new Date('2026-12-17T15:10:00Z')),pickWindow(now));
 assert.equal(pickWindow(new Date('2026-12-18T15:10:00Z')),null);
 assert.equal(checkNativePickFeed(f,{gate:pickWindow(now),now}),f);
 assert.throws(()=>checkNativePickFeed({...f,body:f.body+' drift'}),/invalid-feed/);
 assert.throws(()=>checkNativePickFeed(f,{now:new Date('2026-12-16T16:00:00Z')}),/stale-feed/);
 assert.equal(NATIVE_PICK_FROM,'2026-12-16');assert.equal(nativePickEdition(f.publication_day),true);assert.equal(nativePickEdition('2026-12-09'),false);
 assert.equal(frozenPickTransport({},f.publication_day,'2026-12-16'),'native-only');
 assert.throws(()=>frozenPickTransport({...f,read_check:'ok'},f.publication_day,'2026-12-16'),/existing-legacy-edition/);
 assert.throws(()=>frozenPickTransport(f,f.publication_day,null),/cutover-rollback/);
});
test('both approved guide variants preserve text, source links and two real draft panels without a composite',()=>{
 for(const article of [guideArticle,corpusGuideArticle]){
  const {editorial,panels}=buildNativeGuidePresentation(article);
  assert.equal(editorial.title,'Pack One Midseason Set Guide | Fixture Set');
  assert.equal(editorial.blocks[0].text,article.decisions.insight.title);
  assert.equal(panels.filter(x=>x.id.startsWith('guide-example-')).length,2);
  assert.ok(panels.filter(x=>x.id.startsWith('guide-example-')).every(x=>x.html.includes('Trophy pick')&&x.html.includes('Model preference')));
  const html=additionalNativeHtml(editorial);
  assert.match(html,/What to do in your next draft/);
  assert.match(html,/17Lands/);
  assert.equal(html.includes('Observed Draft Results'),!!article.outcomes);
  assert.equal(html.includes('What went into the trophy decks?'),!article.outcomes);
  assert.doesNotMatch(html,/<img|<table|<iframe/);
  const pack=additionalNativePackage(editorial,fixtureMedia(editorial),{kind:'midseason-guide',seasonName:article.seasonName});
  assert.equal(pack.media_manifest.length,article.outcomes?5:4);
  const bad={...editorial,blocks:editorial.blocks.map(b=>b.type==='link'?{...b,href:'https://example.invalid/'}:b)};
  assert.throws(()=>additionalNativeTextManifest(bad,{kind:'midseason-guide',seasonName:article.seasonName}),/native-additional-link/);
 }
});
test('shared native runner claims and admits both new formats before a single confirmation; uncertainty never resends',async()=>{
 for(const kind of ['pick-of-week','midseason-guide']){
  const pick=kind==='pick-of-week',article=pick?feedFor():corpusGuideArticle;
  const editorial=pick?buildNativePickEditorial(article):buildNativeGuidePresentation(article).editorial,media=fixtureMedia(editorial);
  const pack=additionalNativePackage(editorial,media,{kind,seasonName:article.seasonName});
  const snap=pick?{}:fixtureSnapshot(article),identity=pick?{publication_day:article.publication_day}:{post_key:snap.key};
  const prepared={status:'prepared',...identity,article,title:editorial.title,body:snap.body,evidence_sha256:'c'.repeat(64),body_sha256:pack.body_sha256,ticket:'fixture'};
  let claimed=false;
  const events=[];
  const call=async action=>{
   const a=action.split('-').at(-1);events.push(a);
   if(a==='status')return {status:'available',transport:'native',pending:[]};
   if(a==='prepare')return claimed?{status:'receipt-exists'}:prepared;
   if(a==='claim'){claimed=true;return {status:'claimed'};}
   if(a==='admit')return {status:'admitted'};
   if(a==='confirm')return {status:'publish-confirmed'};
   if(a==='review')return {status:'review-required'};
   throw Error('unexpected '+action);
  };
  const run=pick?runPairedNativePickTick:runPairedNativeGuideTick;
  const opts={call,capture:async()=>({...editorial,media}),preflight:async()=>true,openEditor:async()=>({close:async()=>{}}),publish:async({onSubmit,renderHtml})=>{
   events.push('draft');assert.equal(renderHtml(editorial),additionalNativeHtml(editorial));await onSubmit();events.push('publish');throw Error('ambiguous');
  }};
  assert.equal((await run(opts)).status,'review-publish');
  assert.equal((await run(opts)).status,'receipt-exists');
  assert.deepEqual(events,['status','prepare','claim','admit','draft','confirm','publish','review','status','prepare']);
 }
});
test('a same-day legacy Pick journal blocks native creation, even if the feed has changed',async()=>{
 const prepared={article:feedFor()};
 assert.equal(await noLegacyPickAttempt(prepared,{env:{LOCALAPPDATA:'fixture'},checkAccess:async()=>{}}),false);
 assert.equal(await noLegacyPickAttempt(prepared,{env:{LOCALAPPDATA:'fixture'},checkAccess:async()=>{throw Object.assign(Error('not found'),{code:'ENOENT'});}}),true);
 await assert.rejects(()=>noLegacyPickAttempt(prepared,{env:{LOCALAPPDATA:'fixture'},checkAccess:async()=>{throw Error('unknown');}}),/local-state-unavailable/);
});
test('Pick backend stays dormant without a cutover and refuses an active legacy transport',async()=>{
 const query=async sql=>({rows:sql.includes('AS pick_ready')?[{pick_ready:true}]:[]});
 const opts={query,clock:()=>now,find:async()=>null,loadFeed:async()=>feedFor(),cutover:()=>false};
 assert.equal((await nativePickDeviceAction({action:'pick-native-status'},opts)).transport,'legacy');
 assert.equal((await nativePickDeviceAction({action:'pick-native-prepare'},opts)).status,'outside-window');
 await assert.rejects(()=>nativePickDeviceAction({action:'pick-native-prepare'},{...opts,cutover:()=>true,loadFeed:async()=>({...feedFor(),read_check:'ok'})}),/transport-conflict/);
 const p=await nativePickDeviceAction({action:'pick-native-prepare'},{...opts,cutover:()=>true,tokenHash:'fixture',seal:d=>JSON.stringify(d)});
 assert.equal(p.status,'prepared');assert.equal(p.publication_day,'2026-12-16');
 assert.equal(p.body_sha256,nativeHash(additionalNativeTextManifest(buildNativePickEditorial(feedFor()),{kind:'pick-of-week'})));
});
