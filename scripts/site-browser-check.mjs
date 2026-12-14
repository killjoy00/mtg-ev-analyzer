// Read-only browser check of the public website.
//
// Confirms what a player actually sees, not just HTTP status codes:
//   - the homepage finishes initializing (the "Shuffling a pack" screen goes away)
//   - the three Dailies (mixed, latest, powered-cube) render with Play links
//   - Practice, leaderboard and account entry points work
//   - every same-origin script and stylesheet the pages load is nonempty,
//     returns 200 and has the right content type
//
// It never plays, picks, signs in or records analytics: only GET requests to
// the site and to the public API are allowed. Every other request (player
// session creation, analytics events, ads, third parties) is aborted, so the
// check creates no players, runs, scores or ad impressions.
//
// Usage: node scripts/site-browser-check.mjs [--origin https://packone.pro]
//          [--api-origin https://api.packone.pro | --no-api] [--out artifacts/site-browser-check]
// --no-api blocks the API too (isolated fixtures: no production traffic).
// Exit code 1 with a JSON report naming the failing category.
import {mkdir,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

export const DAILY_ENVIRONMENTS=['latest','mixed','powered-cube'];
const SCRIPT_TYPE=/^(?:text|application)\/javascript\b/i,STYLE_TYPE=/^text\/css\b/i,JSON_TYPE=/^application\/json\b/i;

// Decide whether a request may leave the browser. Only reads are allowed.
export function requestAllowed({method,url},{origin,apiOrigin}) {
  if(method!=='GET')return false;
  const target=new URL(url);
  return target.origin===new URL(origin).origin||Boolean(apiOrigin&&target.origin===new URL(apiOrigin).origin);
}

// Classify a same-origin subresource response. Returns null when it is fine.
export function resourceProblem({resourceType,status,contentType,bytes,path=''}) {
  if(!['script','stylesheet','document'].includes(resourceType))return null;
  if(status!==200&&status!==304)return 'http_'+status;
  if(status===200&&bytes===0)return 'empty_body';
  // JSON module imports (`with {type:'json'}`) load as scripts.
  if(resourceType==='script'&&!(/\.json$/i.test(path)?JSON_TYPE:SCRIPT_TYPE).test(contentType||''))return 'content_type_mismatch';
  if(resourceType==='stylesheet'&&!STYLE_TYPE.test(contentType||''))return 'content_type_mismatch';
  return null;
}

// Precedence when several problems appear: the most specific cause first.
const CATEGORY_ORDER=['hosting','static_resource','js_init','daily_content','navigation','backend_api'];
export function primaryCategory(failures) {
  for(const category of CATEGORY_ORDER)if(failures.some(failure=>failure.category===category))return category;
  return failures.length?failures[0].category:null;
}

export async function runBrowserCheck({chromium,origin='https://packone.pro',apiOrigin='https://api.packone.pro',timeoutMs=30000,screenshotDir=null}) {
  const failures=[],resources=new Map(),pageErrors=[];
  const fail=(category,check,detail)=>failures.push({category,check,...(detail?{detail:String(detail).slice(0,200)}:{})});
  const browser=await chromium.launch({headless:true});
  try {
    const context=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}});
    await context.route('**/*',route=>{
      const request=route.request();
      return requestAllowed({method:request.method(),url:request.url()},{origin,apiOrigin})?route.continue():route.abort('blockedbyclient');
    });
    const page=await context.newPage();
    page.on('pageerror',error=>pageErrors.push(error.message));
    page.on('response',async response=>{
      const request=response.request(),url=new URL(response.url());
      if(url.origin!==new URL(origin).origin)return;
      let bytes=null;
      try {bytes=response.status()===200?(await response.body()).length:0;} catch {bytes=null;}
      const key=url.pathname;
      const problem=bytes===null?null:resourceProblem({resourceType:request.resourceType(),status:response.status(),contentType:response.headers()['content-type'],bytes,path:key});
      if(problem)resources.set(key,problem);
    });

    // Homepage: initialization and the three Dailies.
    let home;
    try {home=await page.goto(origin+'/',{waitUntil:'domcontentloaded',timeout:timeoutMs});}
    catch(error) {fail('hosting','homepage_load',error.message);}
    if(home&&home.status()!==200)fail('hosting','homepage_status','http_'+home.status());
    if(home&&home.status()===200) {
      try {
        await page.waitForFunction(()=>!document.getElementById('startup-status'),null,{timeout:timeoutMs});
      } catch {
        const text=await page.locator('#startup-status').innerText().catch(()=>'');
        fail('js_init','homepage_initialized',text||'startup screen still shown');
      }
      const daily=await page.evaluate(()=>[...document.querySelectorAll('.daily-home-game[data-environment]')].map(card=>({
        environment:card.dataset.environment,
        play:!!card.querySelector('.daily-home-action a[href]'),
      }))).catch(()=>[]);
      const environments=daily.map(card=>card.environment).sort();
      if(JSON.stringify(environments)!==JSON.stringify(DAILY_ENVIRONMENTS))fail('daily_content','three_dailies',environments.join(',')||'none');
      else if(!daily.every(card=>card.play))fail('daily_content','daily_play_links','missing Play link');
      for(const [id,label] of [['practice-nav','practice'],['account-nav','account'],['leaderboard-nav','leaderboard']]) {
        if(!await page.locator('#'+id).count())fail('navigation',label+'_entry_point','missing');
      }
      if(screenshotDir)await page.screenshot({path:screenshotDir+'/home.png',fullPage:true}).catch(()=>{});
    }

    // Leaderboard: the public board must load through the API.
    if(!failures.some(failure=>failure.category==='hosting')) {
      const board=page.waitForRequest(request=>new URL(request.url()).pathname.endsWith('/v1/leaderboard'),{timeout:timeoutMs}).catch(()=>null);
      await page.goto(origin+'/?game=draft-run&board=daily',{waitUntil:'domcontentloaded',timeout:timeoutMs}).catch(error=>fail('hosting','leaderboard_load',error.message));
      const request=await board;
      if(!request)fail('js_init','leaderboard_request','the page never requested the leaderboard');
      else if(apiOrigin) {
        // With no API origin (isolated fixtures) the request is aborted on
        // purpose; requesting it proves the page's leaderboard code ran.
        const response=await request.response().catch(()=>null);
        if(!response)fail('backend_api','leaderboard_api','no response');
        else if(response.status()!==200)fail('backend_api','leaderboard_api','http_'+response.status());
      }

      // Practice: its module must run and leave the "checking" state.
      const practice=await page.goto(origin+'/practice/',{waitUntil:'domcontentloaded',timeout:timeoutMs}).catch(error=>{fail('hosting','practice_load',error.message);return null;});
      if(practice&&practice.status()!==200)fail('hosting','practice_status','http_'+practice.status());
      else if(practice) {
        try {
          await page.waitForFunction(()=>document.querySelector('[data-practice-hub]')?.dataset.accountState!=='checking',null,{timeout:timeoutMs});
        } catch {fail('js_init','practice_initialized','practice hub still checking');}
      }
    }

    for(const [path,problem] of resources)fail('static_resource','resource',path+': '+problem);
    for(const message of pageErrors.slice(0,5))fail('js_init','page_error',message);
  } finally {
    await browser.close();
  }
  return {passed:!failures.length,category:primaryCategory(failures),failures};
}

function argument(args,name,fallback) {
  const index=args.indexOf(name);
  return index<0?fallback:args[index+1];
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href) {
  const args=process.argv.slice(2);
  const origin=argument(args,'--origin','https://packone.pro');
  const apiOrigin=args.includes('--no-api')?null:argument(args,'--api-origin','https://api.packone.pro');
  const out=argument(args,'--out','artifacts/site-browser-check');
  await mkdir(out,{recursive:true});
  const {chromium}=await import('playwright');
  const started=new Date().toISOString();
  const result=await runBrowserCheck({chromium,origin,apiOrigin,screenshotDir:out});
  const report={checked_at:started,origin,...result};
  await writeFile(out+'/report.json',JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report));
  if(!result.passed)process.exitCode=1;
}
