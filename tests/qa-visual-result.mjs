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
const corpus=fs.readdirSync('tests/fixtures/draft-run').filter(f=>f.endsWith('.gz')).flatMap(f=>JSON.parse(gunzipSync(fs.readFileSync('tests/fixtures/draft-run/'+f)))).filter(interestingDraftRunPuzzle);
const environment=process.env.PACK1_TEST_ENVIRONMENT||'mixed',cube=environment==='powered-cube';
const selectionVersion=process.env.PACK1_TEST_SELECTION_VERSION||'eight-pick-v4';
const daily=process.env.PACK1_TEST_DAILY==='1';
const fixtureDay='2026-10-07';
const metadata=[...new Set(corpus.map(p=>p.set_id))].map(set_id=>({set_id,set_name:set_id.toUpperCase(),status:'Live',regular_run:regularRunSet(set_id),release_date:policy.release_dates[set_id]||null}));
const fixtureCorpus=environment==='latest'?corpus.filter(p=>p.set_id===latestSetPlan(metadata,fixtureDay)[0]):corpus;
let shareCalls=0,sharedReadCalls=0,failSharedRead=false,eliteAccess=false,seasonAvailable=true,verificationRequests=[],otherGoogleRequests=[],adMembership=0,runStarts=[];
let puzzles=selectDraftRun(fixtureCorpus,'browser-contract',environment,{selectionVersion,daily,day:fixtureDay,metadata}),answers=[],revision=0,rerolls=cube?{set:0,pack:2}:{set:1,pack:1};
const sources=puzzles.map(p=>p.source_draft_hash),errors=[],events=[],views=[];
const id='11111111-1111-4111-8111-111111111111',shareId='1234567890abcdef12345678';
const snapshot=()=>({id,environment,leaderboard_eligible:daily,ranked_name:daily?'QA ranked player':null,run_length:puzzles.length,set_reroll_allowed:!daily,day:daily?'2026-10-07':null,revision,round:answers.length+1,answers,rerolls,complete:answers.length===puzzles.length,score:answers.length===puzzles.length?Math.round(answers.reduce((n,a)=>n+a.score,0)/puzzles.length):null,current:answers.length===puzzles.length?null:publicDraftRunPuzzle(puzzles[answers.length]),standing:answers.length===puzzles.length?{rank:1,total:20,percentile:5,final:false}:null});
const browser=await chromium.launch({headless:true});
const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:2});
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
await page.addInitScript(()=>{Object.defineProperty(navigator,'share',{configurable:true,value:async value=>{window.__runShare=value;}});Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>false});Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{if(window.__denyClipboard)throw new Error('Clipboard permission denied');window.__runCopied=value;}}});});
// Stub Google before the first navigation. The homepage carries the AdSense
// verification snippet; left unstubbed, the real script runs there and keeps
// requesting pagead2/doubleclick URLs, so whichever of those land after the
// gameplay checks start would be misattributed to gameplay.
await page.route('https://pagead2.googlesyndication.com/**',route=>{verificationRequests.push(route.request().url());return route.fulfill({contentType:'text/javascript',body:''});});
for(const host of ['googleads.g.doubleclick.net','tpc.googlesyndication.com','fundingchoicesmessages.google.com'])await page.route('https://'+host+'/**',route=>{otherGoogleRequests.push(route.request().url());return route.abort();});
await page.route('**/*-pack1growth.compute.c-5.us-east-2.aws.neon.tech/**',async route=>{
  const path=new URL(route.request().url()).pathname;let body={ok:true};
  if(path==='/v1/session')body={token:'test-token'};
  if(path==='/v1/patreon/status'){adMembership++;body={ads_allowed:true};}
  if(path==='/v1/events'){events.push(...(route.request().postDataJSON().events||[]));}
  if(path==='/v1/profile/me')body={player:{display_name:'Test Guest',claimed:false},summary:{games:0},achievements:[]};
  await route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
});
await page.route('**/*-draftrunapi.compute.c-5.us-east-2.aws.neon.tech/**',async route=>{
  const requestUrl=new URL(route.request().url()),path=requestUrl.pathname;let body;
  if(path==='/v1/runs'&&route.request().method()==='POST'){runStarts.push(route.request().postDataJSON());body=snapshot();}
  else if(path.endsWith('/share')){shareCalls++;body={id:shareId};}
  else if(path.endsWith('/stats')){const round=Number(requestUrl.searchParams.get('round')),a=answers[round];body=daily&&a&&round>0?{available:true,players:12,matching_pick_pct:50,trophy_pick_pct:a.historicalMatch?50:25,card_pick_pct:{[a.selectedId]:50,...(a.historicalMatch?{}:{[a.historicalId]:25})}}:{available:false};}
  else if(path.endsWith('/view')){const req=route.request().postDataJSON();assert.equal(req.revision,revision);assert.equal(req.puzzleId,puzzles[answers.length].puzzle_id);views.push(req);body={ok:true};}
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
    const req=route.request().postDataJSON(),p=puzzles[answers.length];assert.equal(req.revision,revision);assert.equal(req.puzzleId,p.puzzle_id);
    assert.equal(req.viewId,views.at(-1).viewId);assert.ok(Number.isInteger(req.activeMs)&&req.activeMs>=0);
    // Like the worker, overlay the source ledger's verified loss count.
    const grade=gradeDraftRunPick(withSourceDraftRecord(p,answers.length%3),req.cardId),evidence=rateDraftRunPuzzle(p),calibrated=calibratedSupports(p.candidates,supportSharpening(p.corpus_version));
    grade.modelTargetDisagreement=evidence.modelTargetDisagreement;
    answers.push({...grade,puzzle:publicDraftRunPuzzle(p),ranking:[...p.candidates].sort((a,b)=>b.model_probability-a.model_probability).map(c=>({id:c.id,name:c.name,support:calibrated.get(c.id),score:gradeDraftRunPick(p,c.id).score}))});revision++;body=snapshot();
  }else if(path==='/v1/daily-status')body=eliteAccess?{day:fixtureDay,daily_history:[],player:{claimed:true},capabilities:['account','custom_corpus','unlimited_cube_practice'],daily_streak:daily?3:0}:{day:fixtureDay,daily_history:[],player:{claimed:false},capabilities:[],daily_streak:daily?3:0};
  else if(path==='/v1/leaderboard'){
    const requested=requestUrl.searchParams.get('period')||'daily',period=requested==='month'||requested==='all'?'season':requested;
    body={rows:period==='season'&&seasonAvailable?[{rank:1,display_name:'Synthetic Player',score:77.96,rating:77.9607858308,average_score:100,days:1}]:[],scoring:period==='season'?{version:'conservative-season-v1'}:null,period,season:period==='season'&&seasonAvailable?{id:'hob',set_id:'hob',name:'The Hobbit',set_release_date:'2026-08-14',start_date:'2026-09-10',end_date:null,established_by_day:'2026-09-19'}:null};
  }
  else body=snapshot();
  await route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
});
async function noOverflow(){const r=await page.evaluate(()=>({w:document.documentElement.clientWidth,s:document.documentElement.scrollWidth}));assert.ok(r.s<=r.w+1,`overflow ${r.s}>${r.w}`);}
const dest='artifacts/visual-preview';fs.mkdirSync(dest,{recursive:true});
const creative=(slot)=>({placement:slot,campaign_id:id,view_id:'22222222-2222-4222-8222-222222222222',expires_at:new Date(Date.parse(fixtureDay+'T18:00:00Z')+240000).toISOString(),sponsor:'Fixture Guild',disclosure:'Presented by Fixture Guild',message:'',cta:'Visit Fixture Guild',destination:'https://example.invalid/',logo_path:'/assets/sponsors/fixture-logo.png'});
const slot='daily_result:'+environment;
await page.route('**/sponsorship-config.js',route=>route.fulfill({contentType:'text/javascript',body:'window.PACKONE_SPONSORSHIPS={enabled:true};'}));
await page.route(url=>url.pathname.endsWith('/v1/sponsorships')||url.pathname.endsWith('/v1/sponsorships/event'),route=>route.fulfill({json:route.request().method()==='POST'?{ok:true}:{enabled:true,creatives:{[slot]:creative(slot)}}}));
try{
 await page.goto(base);await page.locator('[data-daily-home]').waitFor();
 await page.locator('[data-environment="'+environment+'"] a').click();
 await page.locator('.run-cards').waitFor({timeout:30000});
 for(let n=0;n<puzzles.length;n++){
  const p=puzzles[n], selected=n===0?p.candidates.filter(c=>c.id!==p.historical_pick_id).sort((a,b)=>gradeDraftRunPick(p,b.id).score-gradeDraftRunPick(p,a.id).score)[0].id:p.historical_pick_id;
  await page.locator('[data-pick="'+selected+'"]').click();await page.locator('#run-lock').click();
  await page.locator('#run-next').waitFor();
  await page.locator('#run-next').click();
 }
 await page.locator('.run-result-page').waitFor();
 await page.locator('.sponsor-result .direct-sponsor').waitFor({timeout:20000});
 await page.waitForFunction(()=>[...document.querySelectorAll('.sponsor-result img')].every(i=>i.complete&&i.naturalWidth>0));
 await page.evaluate(()=>document.fonts.ready);
 const about=page.locator('.sponsor-result .direct-sponsor-about');
 const info=about.locator('summary');
 assert.equal(await info.getAttribute('aria-label'),'About or report this sponsorship');
 await info.focus();await page.keyboard.press('Enter');
 const report=about.getByRole('link',{name:'Report inappropriate ad'});
 await report.waitFor();assert.match(await report.getAttribute('href'),/^mailto:/);
 assert.match(await about.innerText(),/not your picks/);
 await info.focus();await page.keyboard.press('Enter');
 assert.equal(await about.getAttribute('open'),null);
 await page.evaluate(()=>document.activeElement?.blur());
 const assertInfoPlacement=async()=>{const a=await info.boundingBox(),c=await page.locator('.sponsor-result .direct-sponsor').boundingBox(),d=await page.locator('.sponsor-result .direct-sponsor-disclosure').boundingBox();assert.ok(a&&c&&d&&a.x>=c.x&&a.x+a.width<=c.x+c.width+1&&a.y>=c.y&&a.y+a.height<=c.y+c.height+1&&d.x+d.width<=a.x+1,'information target stays within card and does not cover disclosure');};
 await page.setViewportSize({width:1440,height:1050});await noOverflow();await assertInfoPlacement();
 await page.screenshot({path:dest+'/'+environment+'-result.png',fullPage:true,animations:'disabled'});
 if(environment==='mixed'){
  await page.setViewportSize({width:390,height:844});await noOverflow();await assertInfoPlacement();
  await page.screenshot({path:dest+'/mobile-daily-result.png',fullPage:true,animations:'disabled'});
 }
 console.log('Rendered real result '+environment+' using fixture sets '+puzzles.map(p=>p.set_id).join(','));
}finally{await browser.close();}
