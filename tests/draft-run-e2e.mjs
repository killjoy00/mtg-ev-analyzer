import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {chromium} from 'playwright';
import {selectDraftRun,selectDraftRunReroll,interestingDraftRunPuzzle,publicDraftRunPuzzle,gradeDraftRunPick,calibratedSupports,supportSharpening,withSourceDraftRecord} from '../draft-run.mjs';
import {rateDraftRunPuzzle} from '../draft-run-difficulty.mjs';
import {trophyDrafterFacts,trophyDrafterSentences,trophyRevealSentence} from '../draft-run-feedback.mjs';
import {revealCardChoices,modelSupportLabel,scoreRankLabel} from '../draft-run-reveal.mjs';
import policy from '../data/selection-policy.json' with {type:'json'};
import {regularRunSet} from '../draft-run-policy.mjs';
import {latestSetPlan} from '../daily-selection.mjs';
import {hasSetGuide} from '../set-guides.mjs';
import {safeCardImageUrl} from '../card-image-policy.mjs';

const base=process.env.PACK1_E2E_URL||'http://127.0.0.1:4173';
const corpus=fs.readdirSync('corpus/draft-run').filter(f=>f.endsWith('.gz')).flatMap(f=>JSON.parse(gunzipSync(fs.readFileSync('corpus/draft-run/'+f)))).filter(interestingDraftRunPuzzle);
const environment=process.env.PACK1_TEST_ENVIRONMENT||'mixed',cube=environment==='powered-cube';
const selectionVersion=process.env.PACK1_TEST_SELECTION_VERSION||'eight-pick-v4';
const daily=process.env.PACK1_TEST_DAILY==='1';
const fixtureDay='2026-10-07';
const metadata=[...new Set(corpus.map(p=>p.set_id))].map(set_id=>({set_id,set_name:set_id.toUpperCase(),status:'Live',regular_run:regularRunSet(set_id),release_date:policy.release_dates[set_id]||null}));
const fixtureCorpus=environment==='latest'?corpus.filter(p=>p.set_id===latestSetPlan(metadata,fixtureDay)[0]):corpus;
let shareCalls=0,sharedReadCalls=0,failSharedRead=false,eliteAccess=false,seasonAvailable=true,verificationRequests=[],otherGoogleRequests=[],adMembership=0,runStarts=[];
let puzzles=selectDraftRun(fixtureCorpus,'browser-contract',environment,{selectionVersion,daily,day:fixtureDay,metadata}),answers=[],revision=0,rerolls=cube?{set:0,pack:2}:{set:1,pack:1};
const interrupt=daily&&environment==='mixed';
let submissions=0,reads=0;
const lost=route=>route.fulfill({status:503,json:{error:'Interrupted'}});
const sources=puzzles.map(p=>p.source_draft_hash),errors=[],events=[],views=[];
const id='11111111-1111-4111-8111-111111111111',shareId='1234567890abcdef12345678';
const creatorId='55555555-5555-4555-8555-555555555555',creatorUrl='https://packone.pro/creator/fixture-creator/';
let challengeFixture=null;
const snapshot=()=>({id,environment,...(challengeFixture?{comparison:challengeFixture}:{}),leaderboard_eligible:daily,ranked_name:daily?'QA ranked player':null,run_length:puzzles.length,set_reroll_allowed:!daily,day:daily?'2026-10-07':null,revision,round:answers.length+1,answers,rerolls,complete:answers.length===puzzles.length,score:answers.length===puzzles.length?Math.round(answers.reduce((n,a)=>n+a.score,0)/puzzles.length):null,current:answers.length===puzzles.length?null:publicDraftRunPuzzle(puzzles[answers.length]),standing:answers.length===puzzles.length?{rank:1,total:20,percentile:5,final:false}:null});
const browser=await chromium.launch({headless:true});
const page=await browser.newPage({viewport:{width:390,height:844}});
await page.clock.setFixedTime(new Date(fixtureDay+'T18:00:00Z'));
page.on('pageerror',e=>errors.push(e.message));
const imageRequests=new Set();page.on('request',r=>imageRequests.add(r.url()));
// This is a browser gameplay/layout regression, with the API already fully
// intercepted. Do not require a live third-party CDN to deliver every card
// to CI. Preserve the actual corpus URLs and requests; only serve a
// deterministic card-sized image for policy-approved Scryfall image URLs.
// Real artwork availability is a separate check; opt in to the original
// live-image behavior with PACK1_E2E_LIVE_CARD_IMAGES=1.
const fixtureCardArt='<svg xmlns="http://www.w3.org/2000/svg" width="488" height="680" viewBox="0 0 488 680"><rect width="488" height="680" rx="20" fill="#283342"/><rect x="25" y="25" width="438" height="365" rx="8" fill="#8fa8bb"/><rect x="25" y="410" width="438" height="245" rx="8" fill="#dbe4eb"/><path d="M48 455h392M48 500h365M48 545h380" stroke="#788897" stroke-width="8"/></svg>';
if(process.env.PACK1_E2E_LIVE_CARD_IMAGES!=='1'){
  await page.route('https://cards.scryfall.io/**',route=>{
    const req=route.request();
    if(req.method()!=='GET'||req.resourceType()!=='image'||!safeCardImageUrl(req.url()))return route.abort();
    return route.fulfill({contentType:'image/svg+xml',body:fixtureCardArt});
  });
}
await page.addInitScript(()=>{Object.defineProperty(navigator,'share',{configurable:true,value:async value=>{if(window.__shareMode==='cancel')throw new DOMException('Cancelled','AbortError');if(window.__shareMode==='fail')throw new DOMException('Unavailable','NotAllowedError');window.__runShare=value;}});Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>false});Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{if(window.__denyClipboard)throw new Error('Clipboard permission denied');window.__runCopied=value;}}});});
// Stub Google before the first navigation. The homepage carries the AdSense
// verification snippet; left unstubbed, the real script runs there and keeps
// requesting pagead2/doubleclick URLs, so whichever of those land after the
// gameplay checks start would be misattributed to gameplay.
await page.route('https://pagead2.googlesyndication.com/**',route=>{verificationRequests.push(route.request().url());return route.fulfill({contentType:'text/javascript',body:''});});
for(const host of ['googleads.g.doubleclick.net','tpc.googlesyndication.com','fundingchoicesmessages.google.com'])await page.route('https://'+host+'/**',route=>{otherGoogleRequests.push(route.request().url());return route.abort();});
await page.route('**/*-pack1growth.compute.c-5.us-east-2.aws.neon.tech/**',async route=>{
  const path=new URL(route.request().url()).pathname;let body={ok:true};
  if(path==='/v1/session')body={token:'test-token'};
  if(path==='/v1/patreon/status')adMembership++;
  if(path==='/v1/events'){events.push(...(route.request().postDataJSON().events||[]));}
  if(path==='/v1/profile/me')body={player:{display_name:'Test Guest',claimed:false},summary:{games:0},achievements:[]};
  await route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
});
await page.route('**/*-draftrunapi.compute.c-5.us-east-2.aws.neon.tech/**',async route=>{
  const requestUrl=new URL(route.request().url()),path=requestUrl.pathname;let body;
  if(path==='/v1/runs'&&route.request().method()==='POST'){runStarts.push(route.request().postDataJSON());body=snapshot();}
  else if(interrupt&&[1,3].includes(submissions)&&path==='/v1/runs/'+id&&route.request().method()==='GET'){
    if(++reads===1)return lost(route);
    body=snapshot();
  }
  else if(path.endsWith('/share')){shareCalls++;body=challengeFixture?.kind==='creator'?{creator:true,id:creatorId,url:creatorUrl}:{id:shareId};}
  else if(path.endsWith('/stats')){const round=Number(requestUrl.searchParams.get('round')),a=answers[round];body=daily&&a&&round>0?{available:true,players:12,matching_pick_pct:50,trophy_pick_pct:a.historicalMatch?50:25,card_pick_pct:{[a.selectedId]:50,...(a.historicalMatch?{}:{[a.historicalId]:25})}}:{available:false};}
  else if(path.endsWith('/view')){const req=route.request().postDataJSON();assert.equal(req.revision,revision);assert.equal(req.puzzleId,puzzles[answers.length].puzzle_id);views.push(req);body={ok:true};}
  else if(path.includes('/creator-challenges/'))body={id:creatorId,creator_name:'Fixture Creator',score:88,environment,run_length:puzzles.length,source_type:'practice'};
  else if(path.includes('/challenges/')||path.includes('/shared-runs/')){
    if(path.includes('/shared-runs/'))sharedReadCalls++;
    if(path.includes('/shared-runs/')&&failSharedRead)return route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({error:'Shared run not found.'})});
    body={id:shareId,name:'Your friend',score:88,environment,run_length:puzzles.length};
  }
  else if(path.endsWith('/reroll')){
    const req=route.request().postDataJSON(),round=answers.length,old=puzzles[round];
    assert.equal(req.revision,revision);assert.equal(req.round,round);assert.ok(rerolls[req.type]>0);
    puzzles[round]=selectDraftRunReroll(corpus,old,{type:req.type,round,seed:'browser-contract',excludedSources:sources,environment,selectionVersion});sources.push(puzzles[round].source_draft_hash);rerolls[req.type]-=1;revision++;body=snapshot();
  }else if(path.endsWith('/pick')){
    if(interrupt&&++submissions===1)return lost(route);
    const req=route.request().postDataJSON(),p=puzzles[answers.length];assert.equal(req.revision,revision);assert.equal(req.puzzleId,p.puzzle_id);
    assert.equal(req.viewId,views.at(-1).viewId);assert.ok(Number.isInteger(req.activeMs)&&req.activeMs>=0);
    // Like the worker, overlay the source ledger's verified loss count.
    const grade=gradeDraftRunPick(withSourceDraftRecord(p,answers.length%3),req.cardId),evidence=rateDraftRunPuzzle(p),calibrated=calibratedSupports(p.candidates,supportSharpening(p.corpus_version));
    grade.modelTargetDisagreement=evidence.modelTargetDisagreement;
    answers.push({...grade,difficulty:{version:'gameplay-risk-v1',band:'hard',rating:99},puzzle:publicDraftRunPuzzle(p),ranking:[...p.candidates].sort((a,b)=>b.model_probability-a.model_probability).map(c=>({id:c.id,name:c.name,support:calibrated.get(c.id),score:gradeDraftRunPick(p,c.id).score}))});revision++;body=snapshot();
    if(interrupt&&submissions===3)return lost(route);
  }else if(path==='/v1/daily-status')body=eliteAccess?{day:fixtureDay,daily_history:[],player:{claimed:true},capabilities:['account','custom_corpus','unlimited_cube_practice'],daily_streak:daily?3:0}:{day:fixtureDay,daily_history:[],player:{claimed:false},capabilities:[],daily_streak:daily?3:0};
  else if(path==='/v1/leaderboard'){
    const requested=requestUrl.searchParams.get('period')||'daily',period=requested==='month'||requested==='all'?'season':requested;
    body={rows:period==='season'&&seasonAvailable?[{rank:1,display_name:'Synthetic Player',score:77.96,rating:77.9607858308,average_score:100,days:1}]:[],scoring:period==='season'?{version:'conservative-season-v1'}:null,period,season:period==='season'&&seasonAvailable?{id:'hob',set_id:'hob',name:'The Hobbit',set_release_date:'2026-08-14',start_date:'2026-09-10',end_date:null,established_by_day:'2026-09-19'}:null};
  }
  else body=snapshot();
  await route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
});
async function noOverflow(){const r=await page.evaluate(()=>({w:document.documentElement.clientWidth,s:document.documentElement.scrollWidth}));assert.ok(r.s<=r.w+1,`overflow ${r.s}>${r.w}`);}
try{
  if(!daily&&!cube&&!process.env.PACK1_TEST_SELECTION_VERSION){
    const waitForEvent=async(name,start)=>{
      for(let i=0;i<60;i++){const found=events.slice(start).find(event=>event.name===name);if(found)return found;await page.waitForTimeout(50);}
      throw Error('Timed out waiting for '+name);
    };
    let start=events.length;
    await page.goto(base+'/?utm_source=%20Reddit%20&utm_campaign=Launch_One&utm_medium=SOCIAL');
    await page.locator('[data-daily-home]').waitFor();
    const tagged=await waitForEvent('acquisition_touch',start),taggedUrl=new URL(page.url());
    assert.equal(tagged.props.source,'reddit');assert.equal(tagged.props.campaign,'launch_one');assert.equal(tagged.props.medium,'social');
    assert.equal(tagged.props.referrer_host,undefined);
    for(const key of ['utm_source','utm_campaign','utm_medium'])assert.equal(taggedUrl.searchParams.has(key),false,'captured UTM params are removed from the address bar');

    start=events.length;
    await page.goto(base+'/?utm_source=bad.value&utm_campaign=bad%20space&utm_medium=bad!',{referer:'https://News.YCombinator.com/item?id=1'});
    await page.locator('[data-daily-home]').waitFor();
    const fallback=await waitForEvent('acquisition_touch',start),fallbackUrl=new URL(page.url());
    assert.equal(fallback.props.source,'news.ycombinator.com');assert.equal(fallback.props.referrer_host,'news.ycombinator.com');
    assert.equal(fallback.props.campaign,undefined);assert.equal(fallback.props.medium,undefined);
    for(const key of ['utm_source','utm_campaign','utm_medium'])assert.equal(fallbackUrl.searchParams.has(key),false,'invalid UTM params are removed too');

    const dst=await page.evaluate(async()=>{
      const {dailyResetCue,nextGameDateBoundary}=await import('/game-date.mjs');
      const before=new Date('2026-11-01T07:30:00Z'),after=new Date('2026-11-01T09:30:00Z');
      return {before:dailyResetCue(before),after:dailyResetCue(after),boundary:nextGameDateBoundary(before).toISOString()};
    });
    assert.deepEqual(dst,{before:'New Dailies in 24h 30m',after:'New Dailies in 22h 30m',boundary:'2026-11-02T08:00:00.000Z'},'Pacific reset countdown follows the 25-hour fall-back day');
  }

  await page.goto(base);
  await page.locator('[data-daily-home]').waitFor();
  await noOverflow();
  await page.route('**/ad-config.js',route=>route.fulfill({contentType:'text/javascript',body:"window.PACKONE_ADSENSE={enabled:true,client:'ca-pub-fixture',slots:{home:'1543495960',articleTop:'',articleInline:''}};"}));
  // Every homepage request so far has completed (goto waits for load, which
  // includes the async snippet) and the stub runs no code, so later entries
  // come from gameplay documents only.
  const gameplayVerificationStart=verificationRequests.length;
  if(daily)await page.locator(`[data-environment="${environment}"] a`).click();
  else await page.goto(base+'/?game=draft-run'+(environment!=='mixed'?'&set='+environment:''));
  await page.locator('.run-cards').waitFor();
  assert.equal(await page.locator('[data-ad-slot="home"]').count(),1,'game shell retains the dormant static slot');
  assert.equal(await page.locator('[data-ad-slot="home"]:visible').count(),0,'game view never exposes the home ad slot');
  // Daily navigation can load another document. Each browser navigation may
  // request site verification again; none may request an actual advertisement.
  const gameplayVerification=verificationRequests.slice(gameplayVerificationStart);
  assert.ok(gameplayVerification.length>=1,'gameplay loads homepage site verification');
  assert.ok(verificationRequests.every(url=>url==='https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1217971050094766'),
    'only the official verification snippet is requested on the homepage or during gameplay: '+JSON.stringify(verificationRequests));
  assert.deepEqual(otherGoogleRequests,[],'neither the homepage nor gameplay contacts ad-service endpoints');
  assert.equal(await page.locator('ins.adsbygoogle').count(),0,'gameplay never inserts an ad');
  assert.equal(adMembership,0,'gameplay is rejected before membership lookup');
  assert.equal(await page.locator('.run-steps li').count(),puzzles.length);assert.equal(await page.locator('.run-pool').count(),1,'previous-card context always has a top slot');assert.equal(await page.locator('.run-pool-empty').count(),puzzles[0].pick_number===1?1:0);if(puzzles[0].pick_number===1)assert.equal((await page.locator('.run-pool-empty').innerText()).trim(),'No earlier picks yet.');assert.equal(await page.locator('.run-card-score').count(),0);
  assert.doesNotMatch(await page.locator('.run-heading').innerText(),/difficulty/i);
  if(daily)for(const selector of ['.run-mode-full','.run-mode-short']){
    const heading=await page.locator(selector).textContent();
    assert.match(heading,/Oct 7/);
    assert.doesNotMatch(heading,/2026-10-07/);
  }
  const displayNames=JSON.parse(fs.readFileSync('data/set-display-names.json','utf8')).names;
  await page.waitForFunction(name=>document.querySelector('.run-heading')?.textContent.includes(name),displayNames[puzzles[0].set_id]);
  const guideTrigger=page.locator('.run-heading [data-set-refresher]');
  if(hasSetGuide(puzzles[0].set_id)){
  assert.equal(await guideTrigger.getAttribute('data-set-refresher'),puzzles[0].set_id);
  const beforeGuide={revision,answers:answers.length,starts:runStarts.length,views:views.length};
  await page.route('**/sets/guides/data/*.json',route=>route.fulfill({status:503,body:'unavailable'}),{times:1});
  await guideTrigger.click();
  await page.getByRole('button',{name:'Try again',exact:true}).waitFor();
  await page.getByRole('button',{name:'Try again',exact:true}).click();
  await page.locator('.set-guide-dialog .guide-archetype').first().waitFor();
  assert.equal(await page.locator('.set-guide-dialog h2').innerText(),displayNames[puzzles[0].set_id]);
  await page.getByRole('tab',{name:'Results',exact:true}).click();
  await noOverflow();
  await page.keyboard.press('Escape');
  await page.locator('.set-guide-dialog').waitFor({state:'detached'});
  assert.ok(await guideTrigger.evaluate(el=>document.activeElement===el),'closing the guide restores focus');
  assert.deepEqual({revision,answers:answers.length,starts:runStarts.length,views:views.length},beforeGuide,'the guide preserves the current decision and creates no run activity');
  await page.setViewportSize({width:1440,height:1000});
  await guideTrigger.hover();
  await page.locator('.set-refresher-popover').waitFor();
  await page.locator('.set-refresher-popover').getByRole('button',{name:'Open set guide'}).click();
  await page.locator('.set-guide-dialog .guide-archetype').first().waitFor();
  await page.getByRole('button',{name:'Close set guide',exact:true}).click();
  await page.locator('.set-guide-dialog').waitFor({state:'detached'});
  assert.ok(await guideTrigger.evaluate(el=>document.activeElement===el),'popover click returns focus to the original trigger');
  await page.setViewportSize({width:390,height:844});
  }else assert.equal(await guideTrigger.count(),0,'unreviewed sets have no guide trigger');
  assert.equal(await page.locator('#home-editorial').count(),0);
  if(daily){assert.equal(await page.locator('[data-reroll]').count(),0,'No Daily rerolls');assert.equal(await page.locator('.run-ranking-state').innerText(),'Ranked as QA ranked player');}
  if(!daily){
  const originalSet=puzzles[0].set_id;
  if(cube){
    assert.equal(originalSet,'powered-cube');assert.equal(puzzles[0].pick_number,2);
    assert.equal(await page.locator('[data-reroll="set"]').count(),0);
    await page.locator('[data-reroll="pack"]').click();await page.getByRole('button',{name:'New pack · 1',exact:true}).waitFor();
  }else{
    await page.locator('[data-reroll="set"]').click();await page.getByRole('button',{name:'New set · 0',exact:true}).waitFor();
    assert.notEqual(puzzles[0].set_id,originalSet);
  }
  const replacementSet=puzzles[0].set_id;
  if(hasSetGuide(replacementSet))assert.equal(await guideTrigger.getAttribute('data-set-refresher'),replacementSet,'guide follows the rerolled set');
  else assert.equal(await guideTrigger.count(),0);
  await page.locator('[data-reroll="pack"]').click();await page.getByRole('button',{name:'New pack · 0',exact:true}).waitFor();
  assert.equal(puzzles[0].set_id,replacementSet);
  }
  await noOverflow();
  // Bind each actual card image request to the original corpus identity.
  // A placeholder cannot make a wrong card URL or missing image pass.
  for(const card of puzzles[0].candidates){
    const expected=safeCardImageUrl(card.image_url);
    assert.ok(expected,'candidate has a policy-approved card image URL: '+card.name);
    const image=page.locator(`[data-pick="${card.id}"] img`);
    assert.equal(await image.count(),1,'one card image for '+card.name);
    assert.equal(await image.evaluate(el=>el.src),expected,'card image URL matches corpus: '+card.name);
  }
  try{
    await page.waitForFunction(()=>[...document.querySelectorAll('.run-cards img')].every(img=>img.complete&&img.naturalWidth>0),null,{timeout:30000});
  }catch(error){
    const missing=await page.locator('.run-cards img').evaluateAll(images=>images.filter(img=>!img.complete||img.naturalWidth===0).map(img=>({src:img.getAttribute('src'),complete:img.complete,loading:img.loading})));
    console.error('Draft Run card image decode failure:',JSON.stringify(missing));
    throw error;
  }
  // The first frame after render can lay the caption out before the pack
  // settles (name column 0px); measure once the layout holds across frames.
  await page.evaluate(()=>new Promise(resolve=>{let last=null,stable=0,frames=0;const read=()=>{const z=document.querySelector('.run-zoom'),n=document.querySelector('.run-card-name');return z&&n?JSON.stringify([z.getBoundingClientRect(),n.getBoundingClientRect()]):null};const tick=()=>{const now=read();stable=now!==null&&now===last?stable+1:0;last=now;if(stable>=2||++frames>300)resolve();else requestAnimationFrame(tick)};requestAnimationFrame(tick)}));
  const zoomControl=page.locator('.run-zoom').first(),zoomTarget=await zoomControl.boundingBox(),zoomImage=await page.locator('.run-card-select img').first().boundingBox(),cardName=page.locator('.run-card-name').first(),nameTarget=await cardName.boundingBox();assert.ok(zoomTarget&&zoomTarget.height>=43.5&&zoomTarget.width>=43.5,'Enlarge control meets the 44px target');assert.equal((await zoomControl.innerText()).trim(),'','card zoom uses an icon instead of repeated visible text');assert.match(await zoomControl.getAttribute('aria-label'),/^Enlarge /);assert.ok(zoomImage&&zoomTarget.y>=zoomImage.y+zoomImage.height-2,'zoom control sits below the card artwork');assert.ok(nameTarget&&Math.abs((nameTarget.y+nameTarget.height/2)-(zoomTarget.y+zoomTarget.height/2))<12,'zoom control sits beside the card name');assert.ok(Number.parseFloat(await cardName.evaluate(el=>getComputedStyle(el).fontSize))>=13,'card names are slightly larger on mobile');
  if(!daily){const rerollTarget=await page.locator('.run-lock .run-tools .button').first().boundingBox();assert.ok(rerollTarget&&rerollTarget.height>=43.5,'Reroll control meets the 44px target');}
  await page.locator('.run-zoom').first().click();await page.locator('.run-card-dialog').waitFor();await page.getByRole('button',{name:'Close',exact:true}).click();
  // Offscreen images can finish loading before asynchronous decoding paints them.
  await page.evaluate(()=>Promise.all([...document.querySelectorAll('.run-cards img')].map(img=>img.decode())));
  assert.equal(await page.locator('.run-cards').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),3);
  // A sticky bar can pass an "inside viewport" check while floating above
  // the bottom of the pack. Measure the edge and the entire final row.
  async function checkLockDock({lastRow=false}={}){
    const {gap,clearance,hit}=await page.evaluate(()=>{
      const bar=document.querySelector('.run-lock').getBoundingClientRect();
      const button=document.querySelector('#run-lock'),rect=button.getBoundingClientRect();
      return {
        gap:innerHeight-bar.bottom,
        clearance:bar.top-document.querySelector('.run-cards').getBoundingClientRect().bottom,
        hit:document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)===button,
      };
    });
    assert.ok(Math.abs(gap)<=1,`Lock pick must stay at the bottom (gap ${gap}px)`);
    assert.ok(hit,'Lock pick is reachable');
    if(lastRow)assert.ok(clearance>=0,`The dock covers ${-clearance}px of the final row`);
  }
  const scrollToEnd=()=>page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  await scrollToEnd();
  if(daily)assert.equal(await page.locator('.run-lock').isVisible(),false,'without rerolls the lock bar waits for a choice');
  await page.locator('.run-card-select').last().click();
  await page.locator('.run-lock').waitFor();
  await page.waitForFunction(()=>document.querySelector('.run-card.selected').getBoundingClientRect().bottom<=document.querySelector('.run-lock').getBoundingClientRect().top);
  for(const height of [844,710,910,844]){
    await page.setViewportSize({width:390,height});
    await scrollToEnd();
    await checkLockDock({lastRow:true});
  }
  await page.screenshot({path:`artifacts/${selectionVersion==='first-pack-v2'?'legacy-':''}ui-${cube?'cube-run':'draft-run'}-mobile-last-row.png`});
  await page.evaluate(()=>window.scrollTo(0,0));
  await checkLockDock();
  await page.screenshot({path:`artifacts/${selectionVersion==='first-pack-v2'?'legacy-':''}ui-${cube?'cube-run':'draft-run'}-mobile.png`,fullPage:true});
  await page.setViewportSize({width:1440,height:1000});await noOverflow();await page.screenshot({path:`artifacts/${selectionVersion==='first-pack-v2'?'legacy-':''}ui-${cube?'cube-run':'draft-run'}-desktop.png`,fullPage:true});await page.setViewportSize({width:390,height:844});
  // Take both themes from the same real game fixture; never manipulate card art.
  const appearanceSample=environment==='mixed'&&selectionVersion==='eight-pick-v4'&&!daily;
  async function darkScreens(surface){
    if(!appearanceSample)return;
    assert.equal(await page.locator('.topbar [data-appearance-toggle]').count(),0);
    const changeAppearance=value=>page.evaluate(value=>{
      const key='packone-appearance-v1';
      localStorage.setItem(key,value);
      window.dispatchEvent(new StorageEvent('storage',{key,newValue:value}));
    },value);
    await changeAppearance('dark');
    assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
    for(const width of [390,1440]){
      await page.setViewportSize({width,height:width===390?844:1000});await noOverflow();
      await page.screenshot({path:`artifacts/appearance-${surface}-dark-${width}.png`,fullPage:true});
    }
    await page.setViewportSize({width:390,height:844});
    await changeAppearance('light');
    assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
  }
  await darkScreens('active-pick');
  const weakChoice=puzzles[0].candidates.filter(c=>c.id!==puzzles[0].historical_pick_id).sort((a,b)=>gradeDraftRunPick(puzzles[0],a.id).score-gradeDraftRunPick(puzzles[0],b.id).score)[0];
  assert.ok(weakChoice&&gradeDraftRunPick(puzzles[0],weakChoice.id).score<60,'round one fixture provides a weak non-match');
  assert.equal(rateDraftRunPuzzle(puzzles[0]).modelTargetDisagreement,false,'browser weak-state fixture is not the rare target-disagreement case');
  const exerciseStrong=!daily&&!cube&&selectionVersion==='eight-pick-v3';
  const strongRound=exerciseStrong?puzzles.findIndex((p,i)=>i>0&&!rateDraftRunPuzzle(p).modelTargetDisagreement&&p.candidates.some(c=>c.id!==p.historical_pick_id&&gradeDraftRunPick(p,c.id).score>=85)):-1;
  if(exerciseStrong)assert.ok(strongRound>0,'default browser fixture provides a strong supported alternative after round one');
  const strongChoice=strongRound>0?puzzles[strongRound].candidates.filter(c=>c.id!==puzzles[strongRound].historical_pick_id&&gradeDraftRunPick(puzzles[strongRound],c.id).score>=85).sort((a,b)=>gradeDraftRunPick(puzzles[strongRound],b.id).score-gradeDraftRunPick(puzzles[strongRound],a.id).score)[0]:null;
  for(let round=0;round<puzzles.length;round++){
    const p=puzzles[round];if(cube)assert.equal(p.set_id,'powered-cube');assert.equal(await page.locator('.run-pool-cards>button').count(),p.pick_number-1);assert.equal(await page.locator('.run-pool-empty').count(),p.pick_number===1?1:0,'only first-pick states show the empty previous-card box');if(p.pick_number>1){assert.equal(await page.locator('.run-pool-note').count(),0,'redundant prior-pick helper text is gone');assert.match(await page.locator('.run-pool-head h2').innerText(),/^Earlier picks/);assert.notEqual(await page.locator('.run-pool-cards').evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)','previous cards share one off-color strip background');assert.equal(await page.locator('.run-pool-cards>button').first().evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)','individual previous cards stay transparent inside the shared strip');}
    assert.equal(await page.locator('.run-heading .run-pick').innerText(),`Pack 1 · Pick ${p.pick_number}`,'the header names the pick');
    if(daily)for(const selector of ['.run-mode-full','.run-mode-short'])assert.match(await page.locator(selector).textContent(),/Oct 7/);
    const selected=round===0?weakChoice.id:round===strongRound?strongChoice.id:p.historical_pick_id;
    const expectedGrade=gradeDraftRunPick(withSourceDraftRecord(p,round%3),selected);
    await page.locator(`[data-pick="${selected}"]`).click();await page.locator('#run-lock').click();
    if(interrupt&&round===0){
      await page.getByRole('button',{name:'Check again'}).waitFor();
      await checkLockDock();
      assert.equal(await page.locator(`[data-pick="${selected}"]`).getAttribute('aria-pressed'),'true');
      await page.locator('#run-lock').click();
      await page.getByRole('button',{name:'Try again'}).waitFor();
      assert.equal(submissions,1);
      assert.equal(await page.locator(`[data-pick="${selected}"]`).getAttribute('aria-pressed'),'true');
      await page.locator('#run-lock').click();
    }
    await page.locator('#run-next').waitFor();
    if(interrupt&&round===1){
      assert.equal(submissions,3);assert.equal(reads,3);
      for(let i=0;i<50&&events.filter(e=>e.name==='pick_delivery').length<4;i++)await page.waitForTimeout(50);
      const delivery=events.filter(e=>e.name==='pick_delivery').map(e=>e.props);
      assert.deepEqual(delivery.map(e=>e.outcome),['failed','recovered','failed','recovered']);
      assert.equal(delivery[0].context,delivery[1].context);assert.equal(delivery[2].context,delivery[3].context);
      assert.notEqual(delivery[0].context,delivery[2].context);
    }
    if(round<puzzles.length-1) {
      // The reveal already knows the next pack; its images load before Next.
      const nextImages=puzzles[round+1].candidates.map(c=>c.image_url).filter(u=>/^https:\/\//.test(u||''));
      for(const until=Date.now()+3000;nextImages.some(u=>!imageRequests.has(u))&&Date.now()<until;)await new Promise(r=>setTimeout(r,50));
      assert.ok(nextImages.length&&nextImages.every(u=>imageRequests.has(u)),'next pack images are requested while the reveal is shown');
    }
    assert.equal(views.at(-1).puzzleId,p.puzzle_id,'Feedback must not record the next decision as viewed');
    assert.equal(Number.parseInt(await page.locator('.run-feedback-score').innerText(),10),expectedGrade.score,'visible pick score matches gradeDraftRunPick');
    assert.equal(await page.locator('#run-feedback-result').innerText(),trophyRevealSentence(expectedGrade),'visible trophy reveal is a complete sentence for matched and unmatched picks');
    assert.ok((await page.locator('#run-feedback-result').getAttribute('aria-label'))?.includes(trophyRevealSentence(expectedGrade)),'accessible copy matches the pick-only reveal');
    assert.equal(await page.evaluate(()=>document.activeElement?.id),'run-feedback-result','locked result receives deterministic focus');
    assert.equal(await page.locator('.run-pack-review').getAttribute('open'),null,'pack review stays collapsed by default');
    assert.doesNotMatch(await page.locator('.run-feedback').innerText(),/\bdifficulty\b|\bgameplay-risk-v1\b/i,'per-pick rating metadata is internal');
    const expectedChoices=revealCardChoices(answers[round]);
    const shown=page.locator('.run-choice-card');
    assert.equal(await shown.count(),3);
    const trophySupport=modelSupportLabel(answers[round].ranking.find(card=>card.id===p.historical_pick_id)?.support,answers[round].consensusSupport);
    assert.equal(await page.locator('.run-choice-card.is-trophy .run-choice-support dd').innerText(),trophySupport,'trophy support uses saved evidence');
    for(const support of await page.locator('.run-choice-card:not(.is-trophy) .run-choice-support dd').allInnerTexts())assert.match(support,/^(?:<1|\d+)%$|^Unavailable$/,'other picks still show model support');
    assert.equal(await page.locator('.run-score-rank').innerText(),scoreRankLabel(answers[round]));
    assert.equal(await page.locator('.run-scoring-copy a').getAttribute('href'),'/scoring/');
    assert.deepEqual(await shown.evaluateAll(nodes=>nodes.map(node=>node.dataset.choiceId)),expectedChoices.map(c=>c.id));
    assert.deepEqual(await shown.locator('.run-choice-label').allInnerTexts(),expectedChoices.map(c=>c.label));
    assert.equal(new Set(await shown.evaluateAll(nodes=>nodes.map(node=>node.dataset.choiceId))).size,3,'no duplicate role cards');
    if(!expectedGrade.historicalMatch) {
      assert.deepEqual(expectedChoices.slice(0,2).map(c=>c.id),[p.historical_pick_id,selected]);
      const spokenReveal=await page.locator('#run-feedback-result').getAttribute('aria-label');
      assert.ok(spokenReveal?.includes('You picked '),'screen readers still hear which card the player chose');
      assert.ok(spokenReveal?.includes(p.candidates.find(c=>c.id===selected).name),'accessible reveal names the selected card');
    } else assert.doesNotMatch((await page.locator('#run-feedback-result').getAttribute('aria-label'))||'',/You picked /);
    assert.equal(await page.locator('.run-feedback-copy p').count(),0,'do not repeat the pick as a visible paragraph');
    assert.ok(await page.getByRole('button',{name:'Does something look wrong? Let me know.'}).isVisible());
    const revealCardBox=await shown.first().boundingBox();
    assert.ok(revealCardBox&&revealCardBox.width>=80,`reveal card remains visible (${revealCardBox?.width}px)`);
    if(round===0){
      const feedbackBox=await page.locator('.run-feedback').boundingBox();assert.ok(feedbackBox&&feedbackBox.height<280,`compact mobile result stays under 280px (${feedbackBox?.height})`);
      const prefix=`artifacts/${selectionVersion==='first-pack-v2'?'legacy-':''}ui-${cube?'cube-run':'draft-run'}`;
      await page.screenshot({path:`${prefix}-reveal-mobile.png`});
      const mobileNext=await page.locator('#run-next').boundingBox();assert.ok(mobileNext&&mobileNext.y+mobileNext.height<=844,'Next pick is in reach on a phone');
      await page.setViewportSize({width:1440,height:1000});await noOverflow();
      const desktopNext=await page.locator('#run-next').boundingBox();assert.ok(desktopNext&&desktopNext.y>=0&&desktopNext.y+desktopNext.height<=1000,`Next pick floats in view on desktop (${desktopNext?.y})`);
      await page.screenshot({path:`${prefix}-reveal-desktop.png`});
      await page.setViewportSize({width:390,height:844});await noOverflow();
    }
    if(round===0)await darkScreens('reveal');
    const drafterRecord=page.locator('.run-analysis .run-trophy-record p');
    assert.deepEqual(await drafterRecord.allInnerTexts(),trophyDrafterSentences(trophyDrafterFacts(expectedGrade)));
    assert.doesNotMatch(await page.locator('#run-feedback-result').innerText(),/win rate|7–[0-2]|Mythic|Diamond/);
    await page.getByRole('heading',{name:'Why this score?',exact:true}).waitFor();
    assert.equal(await page.locator('.run-consensus-all').getAttribute('open'),null);
    await page.locator('.run-consensus-all>summary').click();
    assert.equal(await page.locator('.run-consensus tbody tr').first().locator('td').first().innerText(),trophySupport,'full comparison uses the same trophy support');
    assert.equal(await page.locator('.run-consensus tbody tr').count(),p.candidates.length);
    assert.match(await page.locator('.run-consensus tbody tr').nth(1).locator('td').first().textContent(),/%/,'other cards retain their model support');
    if(daily&&round>0){
      // Peer shares arrive with the "% of players picked this" line and share its threshold.
      // Round one keeps the existing compact-height budget, measured without peer stats.
      await page.locator('#run-peer-stats:not([hidden])').waitFor();
      assert.equal(await page.locator('#run-peer-stats').innerText(),expectedGrade.historicalMatch
        ? 'You matched the trophy drafter, along with 50% of players. (12 players)'
        : '50% of players picked this · 25% matched the trophy drafter (12 players)');
      await page.locator('.run-consensus thead th[data-peer-col]:not([hidden])').waitFor();
      assert.deepEqual(await page.locator('.run-consensus thead th').allInnerTexts(),['Card','Model rating','Score','Players’ picks'],'player pick rates remain the third data column');
      const share=async id=>(await page.locator(`.run-consensus [data-peer-card="${id}"]`).innerText()).trim();
      assert.equal(await share(selected),'50%');
      if(!expectedGrade.historicalMatch)assert.equal(await share(p.historical_pick_id),'25%');
      const unpicked=p.candidates.find(c=>c.id!==selected&&c.id!==p.historical_pick_id);
      if(unpicked)assert.equal(await share(unpicked.id),'0%','cards nobody picked show 0%');
    }else assert.equal(await page.locator('.run-consensus [data-peer-col]:not([hidden]),.run-consensus [data-peer-card]:not([hidden])').count(),0,'no Chosen column without available peer stats');
    // Card imagery, zoom, score and model support remain; card storefront links do not.
    assert.equal(await page.locator('.run-analysis .run-card-shop, .run-analysis [data-tcgplayer-card]').count(),0);
    if(round===0){
      await page.locator('.run-consensus').scrollIntoViewIfNeeded();
      await page.screenshot({path:`artifacts/${selectionVersion==='first-pack-v2'?'legacy-':''}ui-${cube?'cube-run':'draft-run'}-consensus-mobile.png`});
    }
    if(round===0) {
      await page.locator('.run-pack-review>summary').click();
      assert.equal(await page.locator('.run-pack-review .run-card').count(),p.candidates.length);
      assert.equal(await page.locator('.run-pack-review [data-zoom-prior]').count(),p.prior_picks.length);
      await page.locator('.run-pack-review [data-zoom]').first().click();
      await page.locator('.card-face-dialog').waitFor();await page.keyboard.press('Escape');
      await page.locator('.run-pack-review>summary').click();
    }
    assert.equal(answers.length,round+1);
    assert.equal(await page.locator('.run-card-score').count(),0);
    if(round===0){
      await page.reload();await page.locator('#run-next').waitFor();
      assert.equal(Number.parseInt(await page.locator('.run-feedback-score').innerText(),10),answers[0].score,'reload restores the unadvanced reveal');
      assert.equal(answers.length,1,'reload does not submit another pick');
    }
    if(round===1){
      await page.locator('[data-review-round="0"]').click();
      assert.equal(await page.locator('#run-next').innerText(),'Back to reveal');
      assert.equal(Number.parseInt(await page.locator('.run-feedback-score').innerText(),10),answers[0].score);
      await page.locator('#run-next').click();
      assert.equal(Number.parseInt(await page.locator('.run-feedback-score').innerText(),10),answers[1].score,'review returns to the pending reveal');
      assert.equal(answers.length,2);
    }
    await page.locator('#run-next').click();
    if(round===0){
      await page.locator('[data-review-round="0"]').click();
      assert.equal(await page.locator('#run-next').innerText(),'Back to pick');
      await page.locator('#run-next').click();
      await page.locator('.run-card-select').first().waitFor();
      assert.equal(answers.length,1,'review cannot change a locked answer');
    }
    if(round===0){const thumb=await page.locator('.run-pool-cards img').first().boundingBox(),pack=await page.locator('.run-card-select img').first().boundingBox();assert.ok(Math.abs(thumb.width/pack.width-.85)<.03,`Prior picks are about 85% of pack cards: ${thumb.width}/${pack.width}`);assert.equal(await page.locator('.run-pool-cards>button').count(),cube?2:1);await page.reload();await page.locator('.run-cards').waitFor();assert.equal(answers.length,1);}
  }
  await page.locator('.run-result-page').waitFor();assert.equal(await page.locator('.run-image-share,#run-share-image').count(),0,'sharing is text and link only; the link preview supplies the image');assert.equal(await page.locator('.run-review-list li').count(),puzzles.length);assert.equal(await page.locator('.run-review-list li .run-review-cards[aria-hidden="true"] > span:first-child').count(),puzzles.length,'every recap row shows the card the player took');assert.equal(await page.locator('.run-review-cards > .is-trophy').count(),answers.filter(a=>!a.historicalMatch).length,'recap rows add the trophy pick only when it differs');assert.match(await page.locator('.run-final-score').innerText(),new RegExp(String(snapshot().score))); assert.equal(await page.locator('.run-result-actions .button').count(),daily?3:5);if(daily)assert.equal(await page.locator('.run-share-actions .button').count(),2);assert.ok(await page.getByRole('button',{name:'Copy result',exact:true}).isVisible());assert.equal(await page.locator('#home-editorial').count(),0);assert.ok(await page.getByRole('button',{name:'View your stats',exact:true}).isVisible());assert.equal(await page.locator('.run-result-page .run-note').evaluate(el=>getComputedStyle(el).marginTop),'24px','result footnote retains its spacing');await noOverflow();
  if(daily){
    await page.locator('.post-game-daily-cue').waitFor();
    const cue=(await page.locator('.post-game-daily-cue').innerText()).trim();
    assert.match(cue,/^New Dailies in \d+(?:h(?: \d+m)?|m) · 3-day streak$/,'completed Daily result shows reset countdown and session-based streak');
  }else assert.equal(await page.locator('.post-game-daily-cue').count(),0,'practice results never show the next-Daily cue');
  if(daily) {
    const target=environment==='mixed'
      ? {label:'Play Daily Latest Set',href:'?game=draft-run&set=latest&daily=1'}
      : {label:'Play Daily Draft Run',href:'?game=draft-run&daily=1'};
    await page.locator('[data-all-dailies]:not([hidden])').waitFor();
    assert.equal((await page.locator('[data-next-daily-action]').innerText()).trim(),target.label);
    assert.equal(await page.locator('[data-next-daily-action]').getAttribute('href'),target.href);
    assert.equal(await page.locator('[data-all-dailies] a').getAttribute('href'),'./');
  } else {
    assert.equal((await page.locator('.run-result-actions .button').first().textContent())?.trim(),cube?'Start Another Powered Cube Run':'Start Another Draft Run');
    assert.equal(await page.locator('[data-all-dailies]:not([hidden])').count(),0,'Practice never shows the Daily handoff');
  }assert.match(await page.locator('.run-result-page .run-note').innerText(),/Other picks earn up to 95 points, depending on how strongly the model supports them relative to its top pick\./);
  const actionStyles=await page.locator('.run-result-actions .button').evaluateAll(nodes=>nodes.map(node=>{const style=getComputedStyle(node);return [style.display,style.alignItems,style.justifyContent];}));
  assert.ok(actionStyles.every(([display,align,justify])=>display==='flex'&&align==='center'&&justify==='center'),'Result actions use the same centered layout');
  await page.screenshot({path:`artifacts/${selectionVersion==='first-pack-v2'?'legacy-':''}ui-${cube?'cube-run':'draft-run'}-result-mobile.png`,fullPage:true});
  await darkScreens('results');
  if(daily){
    // Checked on first view, before any share action expands the status area.
    const nextDaily=await page.locator('[data-next-daily-action]').boundingBox();
    assert.ok(nextDaily.y+nextDaily.height<=844,'the next Daily stays on a phone screen without scrolling: '+nextDaily.y);
  }
  await page.locator('#run-share').click();await page.waitForFunction(()=>Boolean(window.__runShare));
  assert.equal((await page.locator('#run-share-status').textContent())?.trim(),'');
  const shared=await page.evaluate(()=>window.__runShare);const expectedSquares=answers.map(a=>a.historicalMatch?'🟩':a.score>=85?'🟦':a.score>=60?'🟨':a.score>=25?'🟧':'⬛').join('');assert.ok(shared.text.includes(expectedSquares),'share text reflects the answers exercised by this browser run');assert.equal(shared.files,undefined);assert.doesNotMatch(shared.url,/profile|token/);
  await page.locator('#run-copy-result').click();
  await page.waitForFunction(()=>Boolean(window.__runCopied));
  assert.equal(await page.evaluate(()=>window.__runCopied),`${shared.text}\n${shared.url}`,'copy includes exactly the summary, colored squares and playable URL');
  assert.match(await page.locator('#run-share-status').innerText(),/Copied your score, squares, and link/);
  if(daily){
    await page.evaluate(()=>{window.__denyClipboard=true;});
    await page.locator('#run-copy-result').click();
    await page.locator('.run-copy-fallback').waitFor();
    assert.equal(await page.locator('.run-copy-fallback').inputValue(),`${shared.text}\n${shared.url}`,'manual fallback preserves the exact result when WebKit rejects clipboard writes');
    assert.match(await page.locator('#run-share-status').innerText(),/Couldn’t copy your result\. Copy it below\./);
    await page.evaluate(()=>{window.__denyClipboard=false;});
  }
  if(daily){
    assert.match(shared.text,/I scored \d+\/100 on the Pack One (Draft Run|Powered Cube|Latest Set) Daily \(Oct 7\)\./);
    assert.match(shared.text,/Try Pack One's Daily\. No account needed:$/);
    // The short route marks the share by its path, so the date is the only parameter.
    const sharedUrl=new URL(shared.url);assert.equal(sharedUrl.pathname,{mixed:'/d/','powered-cube':'/d/c/',latest:'/d/l/'}[environment]);assert.deepEqual([...sharedUrl.searchParams.keys()],['d']);assert.equal(sharedUrl.searchParams.get('d'),fixtureDay);assert.doesNotMatch(shared.url,/challenge=|shared=/);assert.equal(shareCalls,0);
    // The share panel sits above the next-Daily handoff and names no cards.
    const order=await page.evaluate(()=>{const panel=document.querySelector('.run-share-panel'),next=document.querySelector('[data-next-daily-action]');return Boolean(panel.compareDocumentPosition(next)&Node.DOCUMENT_POSITION_FOLLOWING);});
    assert.equal(order,true,'sharing comes first, the next Daily stays one tap below');
    assert.doesNotMatch(await page.locator('.run-share-panel').innerText(),new RegExp(answers.map(a=>a.selectedName).filter(Boolean).map(n=>n.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')||'^$'),'no card names in the share panel');
    await page.setViewportSize({width:1440,height:1000});await noOverflow();
    await page.locator('.run-share-panel').screenshot({path:`artifacts/ui-${environment}-daily-share-panel-desktop.png`});
    await page.setViewportSize({width:390,height:844});await noOverflow();
    assert.equal(await page.locator('#run-challenge').count(),0);
    await page.goto(shared.url);
    await page.waitForFunction(()=>!new URL(location.href).searchParams.has('ref'));
    await page.waitForFunction(()=>Boolean(new URL(location.href).searchParams.get('run')));
    assert.equal(runStarts.at(-1).source,'result_share');
    for(let i=0;i<30&&!events.some(event=>event.name==='daily_share_arrival');i++)await page.waitForTimeout(100);
    const arrivals=events.filter(event=>event.name==='daily_share_arrival');
    assert.equal(arrivals.length,1);assert.equal(arrivals[0].props.source,'result_share');assert.equal(arrivals[0].props.daily,true);assert.equal(arrivals[0].props.kind,'dated');
    assert.equal(new URL(page.url()).searchParams.has('d'),false,'the sharer date is not left in the address bar');
    // A friend's link from an earlier Daily opens today's Daily and says the scores are not comparable.
    const completed=answers;answers=[];
    await page.goto(base+'/share/daily/'+environment+'/?ref=result_share&d=2026-10-06');
    await page.locator('[data-shared-day-notice]').waitFor();
    assert.match(await page.locator('[data-shared-day-notice]').innerText(),/Oct 6 Daily\. Today’s picks are different/);
    assert.equal(runStarts.at(-1).daily,true);assert.equal(runStarts.at(-1).challenge,undefined,'no replay of the friend\'s decisions');
    for(let i=0;i<30&&!events.some(event=>event.name==='daily_share_notice');i++)await page.waitForTimeout(100);
    assert.equal(events.filter(event=>event.name==='daily_share_notice').at(-1)?.props.kind,'earlier_day');
    await noOverflow();
    answers=completed;
    const resultTouches=events.filter(event=>event.name==='acquisition_touch'&&event.props.source==='result_share');
    assert.ok(resultTouches.length>=1,'result_share still records the shared-link first-touch source independently of any sharer attribution');
  }else{
    assert.equal(new URL(shared.url).pathname,'/open/shared/');
    assert.equal(new URL(shared.url).searchParams.get('id'),shareId);
    assert.equal(sharedReadCalls,2,'native share and explicit copy both verify the recipient-facing link');
    await page.evaluate(()=>{window.__runShare=null;});
    failSharedRead=true;
    await page.locator('#run-share').click();
    await page.getByText('Couldn’t check this share link. Try sharing again.',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.__runShare),null,'an unresolvable practice share is never handed to the share sheet');
    assert.equal(sharedReadCalls,3);
    failSharedRead=false;
    await page.goto(shared.url);await page.locator('#accept-run-challenge').waitFor();assert.match(await page.locator('.run-invite').innerText(),/Can you beat their score\?/);await noOverflow();
    assert.match(await page.locator('.run-invite').innerText(),/This shared run is free to play\. No account or Elite membership required\./);
    assert.doesNotMatch(await page.locator('.run-invite').innerText(),/practice access is required/);
    assert.equal(new URL(page.url()).searchParams.get('shared'),shareId,'browser fallback retains the exact invitation');
    await page.screenshot({path:`artifacts/${selectionVersion==='first-pack-v2'?'legacy-':''}ui-${cube?'cube-run':'draft-run'}-invite-mobile.png`,fullPage:true});
    failSharedRead=true;
    await page.reload();
    await page.getByRole('heading',{name:'This challenge is no longer available.',exact:true}).waitFor();
    assert.match(await page.locator('.message-card').innerText(),/Ask your friend for a new challenge link/);
    assert.equal(await page.getByRole('button',{name:'Try again',exact:true}).count(),0,'missing invitations do not offer an endless server retry');
    failSharedRead=false;
    if(!cube&&selectionVersion==='eight-pick-v4'){
      // Reopen a synthetic completed creator challenge and a friend run.
      // All API calls remain intercepted by the existing production guard.
      challengeFixture={kind:'friend',name:'Fixture Friend',score:88,exact:true};
      await page.goto(base+'/?game=draft-run&run='+id);
      await page.locator('.run-result-page').waitFor();
      await page.locator('#run-share').click();
      await page.waitForFunction(()=>Boolean(window.__runShare));
      assert.match(await page.evaluate(()=>window.__runShare.text),/Shared run/);
      assert.doesNotMatch(await page.evaluate(()=>window.__runShare.text),/Practice/);
      challengeFixture={kind:'creator',name:'Fixture Creator',score:88,exact:true,outcome:'loss',creator_matches:0,trophy_matches:0};
      await page.goto(base+'/?game=draft-run&run='+id);
      await page.locator('.run-result-page').waitFor();
      assert.equal(await page.locator('.run-review-list li').count(),puzzles.length);
      // Names can arrive after a finished run is already on screen. The recap
      // must then replace its set codes without another render.
      await page.route('**/data/set-display-names.json',async route=>{await new Promise(done=>setTimeout(done,1200));await route.continue();},{times:1});
      await page.goto(base+'/?game=draft-run&run='+id);
      await page.locator('.run-result-page').waitFor();
      const firstSet=page.locator('.run-review-list [data-set-name]').first(),lateName=JSON.parse(fs.readFileSync('data/set-display-names.json','utf8')).names[puzzles[0].set_id];
      assert.notEqual(await firstSet.textContent(),lateName);
      await page.waitForFunction(name=>document.querySelector('.run-review-list [data-set-name]')?.textContent===name,lateName);
      assert.match(await page.locator('.run-final-score').innerText(),/0\/8 creator picks matched · 0\/8 trophy picks matched/);
      await page.evaluate(()=>{window.__completedShares=0;document.addEventListener('pack1:share-completed',()=>window.__completedShares++);});
      await page.locator('#run-share').click();
      await page.waitForFunction(()=>Boolean(window.__runShare));
      const creatorShare=await page.evaluate(()=>window.__runShare);
      assert.equal(creatorShare.url,creatorUrl);
      assert.match(creatorShare.text,/trying to beat Fixture Creator/);
      assert.match(creatorShare.text,/0\/8 creator picks matched · 0\/8 trophy picks matched/);
      assert.doesNotMatch(creatorShare.text,/Practice/);
      for(const answer of answers)assert.ok(!creatorShare.text.includes(answer.selectedName),'creator sharing reveals no card names');
      const expected=creatorShare.text+'\n'+creatorUrl;
      await page.locator('#run-copy-result').click();
      await page.waitForFunction(()=>Boolean(window.__runCopied));
      assert.equal(await page.evaluate(()=>window.__runCopied),expected);
      await page.evaluate(()=>{window.__shareMode='cancel';window.__runShare=null;window.__runCopied=null;});
      await page.locator('#run-share').click();
      await page.waitForFunction(()=>!document.querySelector('#run-share').disabled);
      assert.equal(await page.evaluate(()=>window.__runShare),null);
      assert.equal(await page.evaluate(()=>window.__runCopied),null);
      assert.equal(await page.evaluate(()=>window.__completedShares),2,'cancelled sheet does not report completion');
      await page.evaluate(()=>{window.__shareMode='fail';});
      await page.locator('#run-share').click();
      await page.waitForFunction(()=>Boolean(window.__runCopied));
      assert.equal(await page.evaluate(()=>window.__runCopied),expected);
      await page.evaluate(()=>{window.__denyClipboard=true;});
      await page.locator('#run-share').click();
      await page.locator('.run-copy-fallback').waitFor();
      assert.equal(await page.locator('.run-copy-fallback').inputValue(),expected);
      await page.locator('#run-copy-result').click();
      await page.locator('.run-copy-fallback').waitFor();
      assert.equal(await page.locator('.run-copy-fallback').inputValue(),expected);
      // The real invitation screen is reached via a local synthetic vanity
      // redirect; never request the production share URL in this fixture.
      await page.route(base+new URL(creatorUrl).pathname,route=>route.fulfill({status:302,headers:{location:base+'/?game=draft-run&creator='+creatorId}}));
      await page.goto(base+new URL(creatorShare.url).pathname);
      await page.locator('#accept-run-challenge').waitFor();
      assert.match(await page.locator('.run-invite').innerText(),/Fixture Creator/);
      assert.equal(new URL(page.url()).searchParams.get('creator'),creatorId);
      challengeFixture=null;
    }
  }
  await page.goto(base+'/?game=draft-run&board=daily'+(cube?'&set=powered-cube':''));await page.locator('.run-board').waitFor();
  assert.equal(await page.locator('.run-board-games a').count(),3);
  assert.equal((await page.locator('.run-board-games a.active').innerText()).trim(),cube?'Cube':'Draft Run');
  assert.equal(await page.locator('.run-board-actions .button').count(),2);
  assert.equal((await page.locator('.run-board-actions .button').nth(1).textContent())?.trim(),'Practice');
  const boardActionStyles=await page.locator('.run-board-actions .button').evaluateAll(nodes=>nodes.map(node=>{const style=getComputedStyle(node);return [style.display,style.alignItems,style.justifyContent];}));
  assert.ok(boardActionStyles.every(([display,align,justify])=>display==='flex'&&align==='center'&&justify==='center'),'Leaderboard actions use the same centered layout');
  assert.equal(await page.getByRole('link',{name:'Top 3 practice',exact:true}).count(),0);
  assert.doesNotMatch(await page.locator('.run-board').innerText(),/Full Pack|Top 3, Full Pack|Cube boards/i);
  await noOverflow();

  await page.goto(base+'/?game=draft-run&board=month'+(cube?'&set=powered-cube':''));await page.locator('.run-board').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('board'),'season','old board=month URLs canonicalize immediately');
  assert.equal((await page.locator('.run-board-periods a.active').innerText()).trim(),'This season');
  assert.equal(await page.getByRole('link',{name:'This month',exact:true}).count(),0);
  assert.match((await page.locator('.run-board-season').innerText()).trim(),/The Hobbit Season · Sep 10–present/);
  assert.match(await page.locator('.run-board').innerText(),/Every Daily score counts toward your season rating\. The more Dailies you play, the smaller the deduction from your average\. Skipping a day doesn’t lower your rating\./);
  assert.match(await page.locator('.run-board li').innerText(),/Avg 100.0/);
  assert.match(await page.locator('.run-board li strong').innerText(),/Rating\s*78.0/);
  assert.match(await page.locator('.run-board li').innerText(),/1 day/);
  for(const link of await page.locator('.run-board-games a').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('href'))))assert.match(link,/board=season/);
  await noOverflow();
  await page.screenshot({path:`artifacts/ui-${cube?'cube':'draft-run'}-season-board-mobile.png`,fullPage:true});
  await page.setViewportSize({width:1440,height:1000});await noOverflow();
  await page.screenshot({path:`artifacts/ui-${cube?'cube':'draft-run'}-season-board-desktop.png`,fullPage:true});
  await page.setViewportSize({width:390,height:844});

  await darkScreens('leaderboard');
  for(const target of ['mixed','powered-cube','latest']){
    const set=target==='mixed'?'':'&set='+target;
    await page.goto(base+'/?game=draft-run&board=season'+set);await page.locator('.run-board').waitFor();
    assert.match((await page.locator('.run-board-season').innerText()).trim(),/The Hobbit Season · Sep 10–present/);
    assert.equal((await page.locator('.run-board-periods a.active').innerText()).trim(),'This season');
    await noOverflow();
  }
  seasonAvailable=false;
  await page.goto(base+'/?game=draft-run&set=latest&board=season');await page.locator('.run-board').waitFor();
  assert.equal(await page.locator('.run-board-season').count(),0);
  assert.match(await page.locator('.run-empty').innerText(),/Season standings aren't available yet/);
  seasonAvailable=true;

  eliteAccess=false;
  await page.goto(base+'/?game=draft-run&set=latest&board=daily');await page.locator('.run-board').waitFor();
  assert.equal(await page.locator('.run-board-actions').getByRole('link',{name:'Practice',exact:true}).getAttribute('href'),'?game=draft-run');
  assert.equal(await page.getByRole('link',{name:'Choose sets for practice',exact:true}).count(),0);
  eliteAccess=true;
  await page.goto(base+'/?game=draft-run&set=latest&board=daily');await page.locator('.run-board').waitFor();
  assert.equal(await page.getByRole('link',{name:'Choose sets for practice',exact:true}).getAttribute('href'),'?game=draft-run&custom=1');

  await page.goto(base+'/?legacy-board=1'+(cube?'&set=powered-cube':''));await page.locator('.run-board').waitFor();
  const retiredBoardUrl=new URL(page.url());assert.equal(retiredBoardUrl.searchParams.get('game'),'draft-run');assert.equal(retiredBoardUrl.searchParams.get('board'),'daily');assert.equal(retiredBoardUrl.searchParams.has('legacy-board'),false);
  assert.deepEqual(errors,[]);
  console.log(environment+' '+puzzles.length+'-round browser regression passed:, rerolls, resume, zoom, desktop/mobile, result, share, recipient and leaderboard.');
}finally{await browser.close();}
