// Synthetic-only real Chromium acceptance. No live artwork or player data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {captureSeasonEditorial,captureNativeSeasonResults,seasonEditorialHtml} from '../scripts/pack-one-season-render.mjs';
import {buildSeasonResultsEditorial,SEASON_THANK_YOU} from '../scripts/pack-one-weekly-editorial.mjs';
import {nativeSeasonPackage,checkNativePackage,LATEST_DAILY_LINK} from '../weekly-native-contract.mjs';
import {captureNativeGuide,captureNativePick} from '../scripts/pack-one-native-additional-render.mjs';
import {buildNativePickEditorial,buildNativeGuidePresentation,pickEditionHash,additionalNativePackage} from '../patreon-native-additional-contract.mjs';
import {PATREON_POLICY} from '../patreon-policy.mjs';
import {nativeHash} from '../weekly-native-contract.mjs';
import {loadWeeklyBrand,jpegDimensions} from '../scripts/pack-one-weekly-render.mjs';
import {seasonArticle,guideArticle,corpusGuideArticle} from './fixtures/pack-one-season-articles.mjs';
const art='<svg xmlns="http://www.w3.org/2000/svg" width="250" height="350"><rect width="250" height="350" fill="#dce6ed"/><rect x="10" y="60" width="230" height="160" fill="#94b5ce"/></svg>';
const synthetic={async launch(opts){const b=await chromium.launch(opts);return {close:()=>b.close(),async newPage(opts){const p=await b.newPage(opts);const route=p.route.bind(p);p.route=(pattern,handler)=>route(pattern,r=>r.request().url().startsWith('https://cards.scryfall.io/')?r.fulfill({contentType:'image/svg+xml',body:art}):handler(r));return p;}};}};
test('both actual mobile composites include the complete branded content and fit the private transport',async()=>{
 for(const a of [seasonArticle,guideArticle,corpusGuideArticle]){
  const image=await captureSeasonEditorial(a,{chromiumImpl:synthetic,jpeg:true});
  assert.deepEqual(jpegDimensions(image.jpeg),{width:image.width,height:image.height});
  assert.equal(image.width,960);assert.ok(image.height>960&&image.height<30000&&image.jpeg.length<12000000);
  assert.ok(image.panels['weekly-footer']);
 }
 const brand=await loadWeeklyBrand(),b=await synthetic.launch({headless:true});
 try{
  const p=await b.newPage({viewport:{width:480,height:1000}});
  await p.route('**/*',r=>r.abort());await p.setContent(seasonEditorialHtml(seasonArticle,brand));
  assert.equal(await p.locator('.weekly-winner').count(),6);
  for(const env of ['mixed','powered-cube','latest']){
   const panel=p.locator('#season-'+env);
   assert.equal(await panel.locator('tbody tr').count(),5);
   assert.equal(await panel.locator('p').count(),0);
   assert.doesNotMatch(await panel.innerText(),/finished first|share first place/);
  }
  assert.match(await p.locator('main').innerText(),/Perfect Attendance/);
  assert.match(await p.locator('main').innerText(),/completed all 90 Dailies/);
  assert.ok((await p.locator('main').innerText()).includes(SEASON_THANK_YOU));
  assert.doesNotMatch(await p.locator('main').innerText(),/Counts cover eligible ranked first attempts|Lowest average among days with at least 25 eligible completions/);
  assert.doesNotMatch(await p.locator('main').innerText(),/Full participation is recognition|not a ranking or a requirement to win/i);
  assert.equal(await p.locator('.edition-next-set h2').innerText(),'Next Fixture Set is live! Start playing the new season today.');
  assert.equal(await p.locator('.edition-next-set p').innerText(),"Play today's Next Fixture Set Daily.");
  assert.equal(await p.locator('.edition-next-set a').getAttribute('href'),LATEST_DAILY_LINK);
  assert.equal(await p.locator('.edition-next-set + .weekly-footer').count(),1);
  assert.equal(await p.locator('.weekly-badges img').count(),2);
  assert.equal(await p.locator('.weekly-footer .weekly-web').innerText(),'Play Pack One · packone.pro');
  assert.equal(await p.locator('a[href="https://apps.apple.com/app/id6814318676"]').count(),1);
  assert.equal(await p.locator('a[href="https://play.google.com/store/apps/details?id=pro.packone.app"]').count(),1);
  await p.setContent(seasonEditorialHtml(guideArticle,brand));
  assert.equal(await p.locator('.edition-next-set').count(),0);
  assert.equal(await p.locator('.weekly-pack').count(),2);
  assert.match(await p.locator('main').innerText(),/Observed Draft Results/);
  await p.setContent(seasonEditorialHtml(corpusGuideArticle,brand));
  assert.equal(await p.locator('.weekly-pack').count(),2);
  assert.match(await p.locator('main').innerText(),/What went into the trophy decks/);
  assert.doesNotMatch(await p.locator('main').innerText(),/Observed Draft Results/);
 }finally{await b.close();}
});


test('native season finale contains actual text, all tied awards, four separately rendered branded PNGs and approved store links',async()=>{
 const rendered=await captureNativeSeasonResults(seasonArticle,{chromiumImpl:synthetic});
 const editorial=buildSeasonResultsEditorial(seasonArticle);
 assert.deepEqual(rendered.blocks,editorial.blocks);
 assert.equal(rendered.title,'Pack One Season Results & Awards | Fixture Set');
 assert.deepEqual(rendered.media.map(m=>m.id),['season-mixed','season-powered-cube','season-latest','weekly-footer']);
 for(const m of rendered.media){
  assert.ok(Buffer.isBuffer(m.png)&&m.png.length>100&&m.width<=2000&&m.height<=5000);
  assert.equal(m.png.readUInt32BE(16),m.width);assert.equal(m.png.readUInt32BE(20),m.height);
 }
 assert.equal(checkNativePackage(nativeSeasonPackage(editorial,rendered.media,seasonArticle.seasonName)),true);
 assert.equal(rendered.blocks.filter(b=>b.type==='rank').length,0);
 assert.equal(rendered.blocks.filter(b=>b.type==='p'&&b.bold===true).length,6);
 assert.match(rendered.html,/<strong>9,100 completed Dailies<\/strong>/);
 assert.match(rendered.html,/<strong>40,100 trophy picks matched<\/strong>/);
 assert.match(rendered.html,/Most Perfect Dailies/);
 assert.match(rendered.html,/Perfect Attendance/);
 assert.match(rendered.html,/Top Five in All Three/);
 assert.match(rendered.html,/completed all 90 Dailies/);
 assert.equal(rendered.blocks[2].text,SEASON_THANK_YOU);
 assert.ok(rendered.blocks.some(b=>b.text===SEASON_THANK_YOU));
 assert.doesNotMatch(rendered.html,/Counts cover eligible ranked first attempts|Lowest average among days with at least 25 eligible completions/);
 assert.doesNotMatch(rendered.html,/Toughest Dailies|Most Dailies Completed|Sample Player E/);
 assert.match(rendered.html,/Next Fixture Set is live!/);
 assert.match(rendered.html,/https:\/\/apps\.apple\.com\/app\/id6814318676/);
 assert.match(rendered.html,/https:\/\/play\.google\.com\/store\/apps\/details\?id=pro\.packone\.app/);
 assert.doesNotMatch(rendered.html,/<img|<table|<iframe/);
 assert.equal(rendered.blocks.filter(b=>b.type==='link').length,4);
 assert.deepEqual(rendered.blocks.find(b=>b.href===LATEST_DAILY_LINK),{type:'link',text:"Play today's Next Fixture Set Daily.",href:'https://packone.pro/?game=draft-run&set=latest&daily=1'});
 assert.match(rendered.html,/href="https:\/\/packone\.pro\/\?game=draft-run&amp;set=latest&amp;daily=1"/);
 const invalid={...editorial,blocks:editorial.blocks.map(b=>b.href===LATEST_DAILY_LINK?{...b,href:'https://example.invalid/'}:b)};
 assert.throws(()=>nativeSeasonPackage(invalid,rendered.media,seasonArticle.seasonName),/native-link/);
 assert.equal(rendered.jpeg,undefined,'never render or deliver a season composite');
});

test('real Chromium renders separate native guide charts and examples; no giant composite',async()=>{
 for(const a of [guideArticle,corpusGuideArticle]){
  const r=await captureNativeGuide(a,{chromiumImpl:synthetic});
  assert.equal(r.media.length,a.outcomes?5:4);
  assert.equal(r.media.filter(x=>x.id.startsWith('guide-example-')).length,2);
  assert.equal(r.media.at(-1).id,'weekly-footer');
  assert.ok(r.media.every(m=>m.png.length>100&&m.width>=100&&m.height<=5000));
  const {editorial}=buildNativeGuidePresentation(a);
  assert.deepEqual(r.blocks,editorial.blocks);
  assert.deepEqual(r.media.map(({id,alt})=>({id,alt})),editorial.media);
  assert.equal(checkNativePackage(additionalNativePackage(editorial,r.media,{kind:'midseason-guide',seasonName:a.seasonName})),true);
  assert.throws(()=>additionalNativePackage(editorial,[...r.media].reverse(),{kind:'midseason-guide',seasonName:a.seasonName}),/native-media-invalid/);
  assert.equal(r.jpeg,undefined);
 }
});
test('frozen Pick JPEG is hash-checked and converted without changing its image dimensions',async()=>{
 const browser=await chromium.launch({headless:true});
 let jpg;
 try{
  const page=await browser.newPage({viewport:{width:1200,height:780}});
  await page.setContent('<div style="width:1200px;height:780px;background:linear-gradient(135deg,#fff,#1e4d7a);font-size:80px">Synthetic Pick fixture</div>');
  jpg=await page.locator('div').screenshot({type:'jpeg',quality:85});
 }finally{await browser.close();}
 const day='2026-12-16',f={version:2,kind:'pick-of-week',publication_day:day,week_start:'2026-12-07',week_end:'2026-12-13',feature_day:'2026-12-12',campaign_id:PATREON_POLICY.campaignId,title:'Pack One Pick of the Week',body:'Fixture Set · P1P3 · 2026-12-12\n\nPlay today’s Daily: https://packone.pro/',public:true,image_path:day+'/featured-cover.jpg',image_sha256:nativeHash(jpg),publication_key:'pick-of-week:'+day};
 f.edition_sha256=pickEditionHash(f);
 const r=await captureNativePick(f,jpg);
 assert.deepEqual(r.blocks,buildNativePickEditorial(f).blocks);
 assert.equal(r.media.length,1);
 assert.deepEqual({width:r.media[0].width,height:r.media[0].height},jpegDimensions(jpg));
 await assert.rejects(()=>captureNativePick(f,Buffer.from('corrupt')),/cover-mismatch/);
});

import {buildRemotePresentation} from '../scripts/pack-one-remote-presentation.mjs';
import {captureRemotePresentation} from '../scripts/pack-one-remote-render.mjs';
import {presentationTextManifest} from '../patreon-presentation-contract.mjs';
test('server-produced season and both guide layouts render all individual PNG slots through the isolated client',async()=>{
 for(const article of [seasonArticle,guideArticle,corpusGuideArticle]){
  const kind=article.kind,presentation=buildRemotePresentation(kind,article,{revision:'a'.repeat(40)});
  const body_sha256=nativeHash(presentationTextManifest(kind,presentation.editorial,article));
  const rendered=await captureRemotePresentation({article,title:presentation.editorial.title,body_sha256,presentation},{kind,chromiumImpl:synthetic});
  assert.deepEqual(rendered.blocks,presentation.editorial.blocks);
  assert.deepEqual(rendered.media.map(({id,alt})=>({id,alt})),presentation.editorial.media);
  assert.ok(rendered.media.every(m=>m.png.length>100&&m.width>=100&&m.height<=5000));
  // Same installed renderer, different remote editorial order, new graphic and styling.
  const {sha256,...payload}=structuredClone(presentation);payload.revision='b'.repeat(40);
  const blocks=payload.editorial.blocks;
  const footer=blocks.findIndex(b=>b.type==='image'&&b.id==='weekly-footer');
  blocks.splice(footer,0,{type:'h3',text:'Reviewed editorial note'},{type:'p',text:'New centrally authored section.'},{type:'image',id:'panel-editorial-note',alt:'Synthetic editorial note'});
  payload.editorial.media=blocks.filter(b=>b.type==='image').map(({id,alt})=>({id,alt}));
  payload.document=payload.document.replace('</body>','<section id="panel-editorial-note" style="width:360px;height:120px;background:#d8e6f4;color:#123">Synthetic new graphic</section></body>');
  const revised={...payload,sha256:nativeHash(payload)};
  const changed=await captureRemotePresentation({article,title:revised.editorial.title,body_sha256:nativeHash(presentationTextManifest(kind,revised.editorial,article)),presentation:revised},{kind,chromiumImpl:synthetic});
  assert.deepEqual(changed.blocks,revised.editorial.blocks);
  assert.equal(changed.media.length,rendered.media.length+1);
  assert.equal(changed.media.at(-2).id,'panel-editorial-note');
  // Fractional CSS positions can expand the screenshot bounds by one CSS
  // pixel at deviceScaleFactor 2. Require the intended geometry within that
  // rasterization tolerance, and verify the actual PNG header exactly.
  const added=changed.media.at(-2);
  assert.ok(Math.abs(added.width-720)<=2);
  assert.ok(Math.abs(added.height-240)<=2);
  assert.equal(added.png.readUInt32BE(16),added.width);
  assert.equal(added.png.readUInt32BE(20),added.height);
 }
});
