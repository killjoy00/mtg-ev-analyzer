// Synthetic-only real Chromium acceptance. No live artwork or player data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {captureSeasonEditorial,captureNativeSeasonResults,seasonEditorialHtml} from '../scripts/pack-one-season-render.mjs';
import {buildSeasonResultsEditorial,SEASON_THANK_YOU} from '../scripts/pack-one-weekly-editorial.mjs';
import {nativeSeasonPackage,checkNativePackage,LATEST_DAILY_LINK} from '../weekly-native-contract.mjs';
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
  assert.match(await p.locator('main').innerText(),/Most Dailies Completed/);
  assert.match(await p.locator('main').innerText(),/every-Daily club/);
  assert.ok((await p.locator('main').innerText()).includes(SEASON_THANK_YOU));
  assert.doesNotMatch(await p.locator('main').innerText(),/Counts cover eligible ranked first attempts|Lowest average among days with at least 25 eligible completions/);
  assert.doesNotMatch(await p.locator('main').innerText(),/Full participation is recognition|not a ranking or a requirement to win/i);
  assert.equal(await p.locator('.edition-next-set h2').innerText(),'Next Fixture Set is live!');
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
 assert.equal(rendered.blocks.filter(b=>b.type==='rank'&&b.rank===1).length,6);
 assert.equal(rendered.blocks.filter(b=>b.type==='rank').length,15);
 assert.match(rendered.html,/Most Perfect Dailies/);
 assert.match(rendered.html,/Most Dailies Completed/);
 assert.match(rendered.html,/Top Five in All Three/);
 assert.match(rendered.html,/every-Daily club/);
 assert.equal(rendered.blocks[2].text,SEASON_THANK_YOU);
 assert.ok(rendered.blocks.some(b=>b.text===SEASON_THANK_YOU));
 assert.doesNotMatch(rendered.html,/Counts cover eligible ranked first attempts|Lowest average among days with at least 25 eligible completions/);
 assert.match(rendered.html,/Toughest Dailies/);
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
