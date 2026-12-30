import assert from 'node:assert/strict';
import {chromium} from 'playwright';

// The real site code on the production hostname, with every request fulfilled
// locally. No request here can reach Google or the production API.
const base=process.env.PACK1_E2E_URL||'http://127.0.0.1:4173';
const site='https://packone.pro',click='TEST_click_id_12345',reference='c'.repeat(32);
const id='33333333-3333-4333-8333-333333333333',day='2026-10-07';
const answers=Array.from({length:8},(_,i)=>({puzzle:{set_id:'mkm',puzzle_id:'p'+i},pickNumber:1,selectedName:'Card '+i,historicalMatch:true,score:100}));
const googleStub='window.__tagLoads=(window.__tagLoads||0)+1;const push=dataLayer.push.bind(dataLayer),run=a=>{if(a[0]==="event")a[2]?.event_callback?.();};dataLayer.forEach(run);dataLayer.push=(...items)=>{const n=push(...items);items.forEach(run);return n;};';
const browser=await chromium.launch({headless:true});

async function visitor({firstDaily=reference,optOut=false,blockTag=false}={}) {
  const context=await browser.newContext(),state={tag:[],modules:0,errors:[]};
  if(optOut)await context.addInitScript(()=>Object.defineProperty(navigator,'globalPrivacyControl',{value:true}));
  const page=await context.newPage();
  await page.clock.setFixedTime(new Date(day+'T18:00:00Z'));
  page.on('pageerror',error=>state.errors.push(error.message));
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    const reply=body=>route.fulfill({contentType:'application/json',headers:{'access-control-allow-origin':site,'access-control-allow-credentials':'true','access-control-allow-headers':'*'},body:JSON.stringify(body)});
    if(url.origin===site||url.origin===base){
      if(url.pathname==='/arrival-conversion.mjs')state.modules++;
      const response=await route.fetch({url:base+url.pathname+url.search});
      return route.fulfill({response});
    }
    if(url.hostname==='www.googletagmanager.com'){state.tag.push(url.href);return blockTag?route.abort():route.fulfill({contentType:'text/javascript',body:googleStub});}
    if(url.pathname.endsWith('/v1/runs/'+id))return reply({id,environment:'mixed',day,leaderboard_eligible:false,ranked_name:null,ranking_identity:{eligible:false,reason:'account_required'},run_length:8,set_reroll_allowed:false,revision:8,round:9,answers,rerolls:{set:0,pack:0},complete:true,score:100,current:null,standing:null,...(firstDaily?{first_daily_conversion:firstDaily}:{})});
    if(url.pathname.endsWith('/v1/daily-status'))return reply({day,daily_history:[],player:{claimed:false},capabilities:[],daily_streak:0,ranking_identity:{eligible:false,reason:'account_required'}});
    if(url.pathname.endsWith('/v1/session'))return reply({token:'test-token',playerId:id});
    if(/\/v1\//.test(url.pathname))return reply({});
    return route.abort();
  });
  const calls=()=>page.evaluate(()=>(window.dataLayer||[]).map(args=>JSON.parse(JSON.stringify(Array.from(args)))));
  return {context,page,state,calls,
    home:async query=>{await page.goto(site+'/'+query);await page.locator('[data-daily-home]').waitFor();await page.waitForTimeout(300);},
    result:async()=>{await page.goto(site+'/?game=draft-run&daily=1&run='+id);await page.locator('.run-result-page').waitFor();await page.waitForTimeout(300);}};
}
const conversions=list=>list.filter(args=>args[0]==='event'&&args[1]==='conversion');

try {
  const organic=await visitor();
  await organic.home('?utm_source=reddit');await organic.result();
  assert.deepEqual([organic.state.tag.length,organic.state.modules],[0,0],'Other visitors never load the Google tag or this module');
  assert.deepEqual(await organic.calls(),[]);

  const ad=await visitor();
  await ad.home('?gclid='+click+'&utm_source=google&utm_medium=cpc&utm_campaign=x');
  assert.deepEqual(ad.state.tag,['https://www.googletagmanager.com/gtag/js?id=AW-18520723542']);
  const setup=await ad.calls();
  assert.deepEqual(setup.map(args=>args[0]),['consent','consent','set','set','js','config'],'Consent is set before anything else');
  assert.equal(setup[0][2].ad_personalization,'denied');assert.equal(setup[1][2].ad_storage,'denied');assert.ok(setup[1][2].region.includes('DE'));
  assert.equal(setup[3][1].page_location,site+'/?gclid='+click);assert.equal(setup[5][2].allow_enhanced_conversions,false);
  assert.equal(conversions(setup).length,0,'Landing is not a conversion');
  await ad.result();
  const finished=await ad.calls(),sent=conversions(finished);
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0][2],{send_to:'AW-18520723542/ByZ6CP_N99cdENagr_9E',transaction_id:reference},'Only the action and one-way reference are sent');
  assert.ok(!JSON.stringify(finished).includes(id),'No run or player identifier reaches the Google tag');
  await ad.result();
  assert.equal(conversions(await ad.calls()).length,0,'Refreshing the result does not report again');

  const returning=await visitor({firstDaily:null});
  await returning.home('?gclid='+click);await returning.result();
  assert.equal(conversions(await returning.calls()).length,0,'Existing players do not convert');

  const optedOut=await visitor({optOut:true});
  await optedOut.home('?gclid='+click);await optedOut.result();
  assert.equal(optedOut.state.tag.length,0,'Global Privacy Control is honored');

  const blocked=await visitor({blockTag:true});
  await blocked.home('?gclid='+click);await blocked.result();
  assert.ok(blocked.state.tag.length>0,'A blocked tag still shows the result');
  assert.equal(await blocked.page.evaluate(()=>localStorage.getItem('pack1-ad-conversion-v1')),null,'An unsent conversion can be retried');

  const account=await visitor();
  await account.page.goto(site+'/?account=1&gclid='+click);await account.page.waitForTimeout(500);
  assert.equal(account.state.tag.length,0,'Account pages never load the Google tag');
  for(const {state} of [organic,ad,returning,optedOut,blocked,account])assert.deepEqual(state.errors,[]);
  console.log('Ad arrival and first Daily conversion browser contract passed.');
} finally {await browser.close();}
