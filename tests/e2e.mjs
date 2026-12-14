import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
const browser=await chromium.launch(process.env.CI?{headless:true,channel:'chrome'}:{headless:true});
await mkdir('artifacts',{recursive:true});
const page=await browser.newPage();
const errors=[],requests=[];let releaseProfile;
page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>requests.push(r.url()));
const day='2026-09-18';let completed=[],claimed=false;
await page.addInitScript(()=>{const OriginalDate=Date;window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:['2026-09-18T16:00:00Z']));}};});
await page.route('**/*.neon.tech/**',async route=>{
 const path=new URL(route.request().url()).pathname;
 let body={ok:true};
 if(path==='/v1/session')body={token:'home-test'};
 if(path==='/v1/daily-status'){
  if(releaseProfile===undefined)await new Promise(resolve=>releaseProfile=resolve);
  body={day,latest_daily_set_name:'Fixture Latest Set',player:{claimed},daily_history:completed.map(set_id=>({date:day,mode:'draft_run',set_id,score:93}))};
 }
 await route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
});
try{
 await page.setViewportSize({width:390,height:844});
 await page.goto(process.env.PACK1_E2E_URL||'http://127.0.0.1:4173',{waitUntil:'domcontentloaded'});
 const socialMetadata=await page.evaluate(()=>({
  ogImage:document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')||null,
  twitterCard:document.head.querySelector('meta[name="twitter:card"]')?.getAttribute('content')||null,
  canonical:document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')||null,
 }));
 assert.equal(socialMetadata.ogImage,'https://packone.pro/social-preview-v6.png','homepage uses the shallow branded preview');
 assert.equal(socialMetadata.twitterCard,'summary','homepage requests the compact Twitter card class');
 assert.equal(socialMetadata.canonical,'https://packone.pro/','canonical stays inside parsed <head>');
 await page.locator('.daily-home-game a').first().waitFor();
 assert.equal(await page.getByRole('link',{name:/^Play Daily (Draft Run|Powered Cube|Latest Set)$/}).count(),3,'Play links do not wait for profile');
 assert.ok(!requests.some(u=>/\/(app\.js|social\.mjs|home-today\.mjs|data\/catalog\.json|shards\/)/.test(u)),'Home excludes the legacy replay dependency tree');
 await page.waitForFunction(()=>Boolean(document.querySelector('#account-nav')));
 while(!releaseProfile)await new Promise(r=>setTimeout(r,10));releaseProfile();
 for(const sets of [[],['mixed'],['powered-cube'],['mixed','powered-cube'],['mixed','powered-cube','latest']]){
  completed=sets;claimed=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(n=>document.querySelector('[data-daily-home]')?.dataset.completed===String(n),sets.length);
  assert.equal(await page.locator('.daily-home-game.is-complete').count(),sets.length);
  assert.equal(await page.locator('.daily-home-progress').count(),0,'The Daily home shows no completion count');
  assert.equal(await page.getByRole('link',{name:/^View result for Daily /}).count(),sets.length);
  assert.equal(await page.locator('.daily-home-practice').count(),sets.length===3?1:0);
  assert.equal(await page.locator('.daily-home-regular,.daily-home-custom').count(),0,'Daily home must not duplicate Practice or Elite surfaces');
  if(sets.length===1){
   const titles=await page.locator('.daily-home-game h2').allTextContents();
   assert.deepEqual(titles,['Draft Run','Latest Set','Powered Cube'],'Daily card positions stay stable while completion hydrates');
   const completedEnvironment=sets[0];
   // The total stays at one when completion moves from mixed to powered-cube.
   // Wait for the specific environment before asserting or taking screenshots.
   await page.waitForFunction(environment=>[...document.querySelectorAll('.daily-home-game')]
    .some(card=>card.dataset.environment===environment&&card.classList.contains('is-complete')),completedEnvironment);
   const home=await page.evaluate(()=>({completed:document.querySelector('[data-daily-home]')?.dataset.completed,
    cards:[...document.querySelectorAll('.daily-home-game')].map(card=>[card.dataset.environment,card.className])}));
   assert.ok(home.cards.some(([environment,className])=>environment===completedEnvironment&&className.split(/\s+/).includes('is-complete')),
    'Completed Daily card lost its state: '+JSON.stringify(home));
  }
  for(const width of [320,390,768,1440]){
   await page.setViewportSize({width,height:900});
   const metrics=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth,nav:[...document.querySelectorAll('.top-actions .top-nav-button')].filter(el=>el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden').map(el=>({label:el.textContent.trim(),left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right,height:el.getBoundingClientRect().height}))}));
   assert.ok(metrics.scroll<=metrics.client+1,`No overflow at ${width}: ${JSON.stringify(metrics)}`);
   assert.ok(metrics.nav.some(item=>item.label==='Elite'),'Elite remains visible');
   for(const item of metrics.nav)assert.ok(item.left>=-1&&item.right<=width+1&&item.height>=44,`Visible nav stays within viewport at ${width}: ${JSON.stringify(item)}`);
  }
  await page.setViewportSize({width:390,height:844});
  if(sets.length===0){
   assert.equal(await page.getByText('Picks from Arena Cube drafts.',{exact:true}).count(),1);
   assert.equal(await page.getByText('Fixture Latest Set',{exact:true}).count(),1);
   assert.equal(await page.locator('.daily-home-game .daily-home-action a').count(),3);
   const buttons=await page.locator('.daily-home-game .daily-home-action a').evaluateAll(nodes=>nodes.map(n=>({width:n.getBoundingClientRect().width,bottom:n.getBoundingClientRect().bottom})));
   assert.ok(buttons.every(b=>Math.abs(b.width-buttons[0].width)<2),'Play actions align on phone');
   assert.ok(buttons.every(b=>b.bottom<=844),'all three Daily actions visible on standard phone');
  }
  await page.screenshot({path:`artifacts/home-${sets.join('-')||'unplayed'}-mobile.png`,fullPage:true});
 }
 // Exercise guest appearance in the actual home and practice navigation.
 await page.emulateMedia({colorScheme:'dark'});
 const toggle=page.locator('.site-footer button.appearance-footer-toggle');
 assert.equal(await page.locator('html').getAttribute('data-appearance'),'light');
 assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
 assert.equal(await page.locator('.topbar [data-appearance-toggle]').count(),0);
 assert.equal(await page.locator('.site-footer [data-appearance-preference]').count(),0);
 await toggle.waitFor({state:'visible'});
 assert.equal(await toggle.getAttribute('aria-label'),'Switch to dark mode');
 assert.equal(await toggle.locator('svg').count(),1);
 await toggle.click();
 assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
 assert.equal(await toggle.getAttribute('aria-label'),'Switch to light mode');
 assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(16, 23, 31)');
 await toggle.click();
 assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
 assert.equal(await toggle.getAttribute('aria-label'),'Switch to dark mode');
 await page.emulateMedia({colorScheme:'light'});
 await toggle.click();
 for(const width of [320,390,1440]){
  await page.setViewportSize({width,height:900});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
  if(width!==320)await page.screenshot({path:`artifacts/appearance-home-dark-${width}.png`,fullPage:true});
 }
 await page.goto(new URL('/practice/',page.url()).href,{waitUntil:'domcontentloaded'});
 assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
 assert.equal(await page.locator('.topbar [data-appearance-toggle]').count(),0);
 for(const width of [390,1440]){
  await page.setViewportSize({width,height:900});
  await page.locator('.practice-card').first().waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
  await page.screenshot({path:`artifacts/appearance-practice-dark-${width}.png`,fullPage:true});
 }
 await page.reload({waitUntil:'domcontentloaded'});
 assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
 await page.locator('.site-footer button.appearance-footer-toggle').click();
 assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
 assert.deepEqual(errors,[]);
 // A transient import failure recovers in a new document. Persistent failure
 // stops at an accessible, manual reload without submitting a pick.
 for(const scenario of ['transient','stale','persistent','callback','storage','entry']) {
  const probe=await browser.newPage({viewport:{width:320,height:700}});
  let documents=0,attempts=0;
  if(scenario==='storage')await probe.addInitScript(()=>Object.defineProperty(window,'sessionStorage',{get(){throw Error('unavailable');}}));
  probe.on('request',r=>{if(r.isNavigationRequest()&&r.frame()===probe.mainFrame())documents++;});
  await probe.route('**/*.neon.tech/**',r=>r.fulfill({json:{ok:true,token:'home-test',daily_history:[]}}));
  const file=scenario==='entry'?'startup':scenario==='stale'?'growth-api':scenario==='callback'?'growth':scenario==='persistent'?'draft-run-product':'daily-home';
  await probe.route('**/'+file+'.mjs*',async route=>{
   attempts++;
   if(scenario==='stale'&&attempts===1){
    const response=await route.fetch();
    return route.fulfill({response,body:(await response.text()).replace('export async function saveResultsPreferences','async function saveResultsPreferences')});
   }
   if(attempts===1||scenario==='persistent')return route.abort();
   return route.continue();
  });
  const url=new URL(scenario==='persistent'?'/?game=draft-run&daily=1':scenario==='callback'?'/?auth=test':'/',page.url());
  await probe.goto(url.href,{waitUntil:'commit'});
  if(['transient','stale'].includes(scenario)) {
   await probe.locator('[data-daily-home]').waitFor();
   assert.equal(documents,2,scenario);
  } else {
   if(scenario!=='entry')await probe.locator('#startup-status[role=alert]').waitFor();
   await probe.getByRole('link',{name:'Reload page'}).waitFor();
   assert.equal(documents,scenario==='persistent'?2:1,scenario);
   assert.equal(probe.url(),url.href);
  }
  await probe.close();
 }
 console.log('Core home passed: immediate play, stable completion hydration, Daily-first signed-in state, factual Daily copy, responsive layout, isolated startup.');
}finally{await browser.close();}
