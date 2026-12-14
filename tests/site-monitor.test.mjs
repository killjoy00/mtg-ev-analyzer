import test from 'node:test';
import assert from 'node:assert/strict';
import {contentHash,sha256,MANIFEST_PATH} from '../worker/site-integrity.mjs';
import {runSiteMonitor,linkedFiles,importedFiles,classifyFetchError,pacificMinutes,SITE_MONITOR_STATE_KEY,SITE_MONITOR_BROWSER_DISPATCH_KEY,DAILY_ENVIRONMENTS} from '../worker/site-monitor.mjs';

const SITE={
  'index.html':'<!doctype html><html><title>Pack One</title><link rel="stylesheet" href="/pack1.css?v=3"><link rel="modulepreload" href="bootstrap.mjs?v=76"><script type="module" src="startup.mjs?v=6"></script><a href="/practice/">Practice</a></html>',
  'startup.mjs':"try{await import('./bootstrap.mjs?v=76');}catch(e){throw e;}",
  'bootstrap.mjs':"import {track} from './growth.mjs';\nimport copy from './results-copy.json' with {type:'json'};\nexport const ready=track&&copy;",
  'growth.mjs':'export const track=1;',
  'results-copy.json':'{"a":1}',
  'pack1.css':'body{margin:0}',
  'about/index.html':'<html>About</html>',
};
const TYPES={html:'text/html; charset=utf-8',mjs:'text/javascript; charset=utf-8',json:'application/json; charset=utf-8',css:'text/css; charset=utf-8'};

function manifestFor(site) {
  const files=Object.entries(site).map(([path,body])=>({path,size:Buffer.byteLength(body),sha256:sha256(body)}))
    .sort((a,b)=>a.path<b.path?-1:1);
  return JSON.stringify({version:1,content_sha256:contentHash(files),files});
}

// A fake production: website, API, GitHub run history and Resend.
function production({site=SITE,manifest=manifestFor(SITE),served={},api=200,error=null,browser={conclusion:'success',ageMs:5*60000},pendingBrowser=false,dispatchStatus=204,now}={}) {
  const requests=[],emails=[],dispatches=[];
  const fetcher=async(input,options={})=>{
    const url=new URL(input),method=options.method||'GET';
    requests.push({method,host:url.hostname,path:url.pathname});
    if(url.hostname==='api.resend.com') {
      const body=JSON.parse(options.body);emails.push({...body,key:options.headers['Idempotency-Key']});
      return new Response('{}',{status:production.emailStatus||200});
    }
    if(url.hostname==='api.github.com'&&url.pathname.endsWith('/dispatches')) {
      dispatches.push({auth:options.headers.authorization,body:JSON.parse(options.body)});
      return new Response(null,{status:dispatchStatus});
    }
    if(url.hostname==='api.github.com')return Response.json({workflow_runs:[
      ...(pendingBrowser?[{status:'in_progress',conclusion:null,updated_at:new Date(now).toISOString()}]:[]),
      ...(browser?[{status:'completed',conclusion:browser.conclusion,updated_at:new Date(now-browser.ageMs).toISOString(),html_url:'https://github.com/run/1'}]:[]),
    ]});
    if(url.hostname==='api.packone.pro')return api===200?Response.json({ok:true}):new Response('down',{status:api});
    if(error)throw Object.assign(new TypeError('fetch failed'),{cause:{code:error}});
    let path=url.pathname.slice(1)||'index.html';
    if(path.endsWith('/'))path+='index.html';
    if(path===MANIFEST_PATH)return manifest===null?new Response('Not found',{status:404,headers:{'content-type':'text/html'}}):new Response(manifest,{headers:{'content-type':'application/json'}});
    if(served.status)return new Response('',{status:served.status,headers:{'content-type':'text/html'}});
    const body=path in (served.bodies||{})?served.bodies[path]:site[path];
    if(body===undefined)return new Response('Not found',{status:404,headers:{'content-type':'text/html'}});
    return new Response(body,{headers:{'content-type':TYPES[path.split('.').pop()]||'application/octet-stream'}});
  };
  return {fetcher,requests,emails,dispatches};
}

function database({schedules=DAILY_ENVIRONMENTS}={}) {
  const settings=new Map();
  const query=async(sql,params)=>{
    if(sql.includes('FROM draft_run_schedules'))return {rows:schedules.map(environment=>({environment}))};
    if(sql.startsWith('SELECT value FROM settings'))return {rows:settings.has(params[0])?[{value:settings.get(params[0])}]:[]};
    if(sql.startsWith('INSERT INTO settings')&&sql.includes('DO NOTHING')) {
      if(settings.has(params[0]))return {rows:[]};
      settings.set(params[0],params[1]);return {rows:[{value:params[1]}]};
    }
    if(sql.startsWith('INSERT INTO settings')){settings.set(params[0],params[1]);return {rows:[]};}
    if(sql.startsWith('UPDATE settings')) {
      if(settings.get(params[0])!==params[1])return {rows:[]};
      settings.set(params[0],params[2]);return {rows:[{value:params[2]}]};
    }
    throw Error('Unexpected SQL: '+sql);
  };
  return {query,settings,state:()=>JSON.parse(settings.get(SITE_MONITOR_STATE_KEY)||'null')};
}

const NOON_PACIFIC=Date.parse('2026-12-14T20:00:00Z');
const env={PACK1_ACCOUNT_DELETE_RESEND_API_KEY:'re_test'};
const run=(db,prod,now=NOON_PACIFIC)=>runSiteMonitor({query:db.query,fetcher:prod.fetcher,now,clock:()=>now,env,wait:async()=>{}});
const EMPTY_JS={bodies:{'bootstrap.mjs':''}};

test('the homepage module graph is discovered from HTML and imports',()=>{
  assert.deepEqual(linkedFiles(SITE['index.html']).sort(),['bootstrap.mjs','pack1.css','startup.mjs']);
  assert.deepEqual(importedFiles(SITE['bootstrap.mjs'],'https://packone.pro/bootstrap.mjs').sort(),['growth.mjs','results-copy.json']);
  assert.deepEqual(importedFiles(SITE['startup.mjs'],'https://packone.pro/startup.mjs'),['bootstrap.mjs']);
  assert.deepEqual(importedFiles("import x from 'https://cdn.example/x.mjs';",'https://packone.pro/a.mjs'),[]);
});

test('a healthy site passes, checks every critical file byte for byte, and only reads',async()=>{
  const db=database(),prod=production({now:NOON_PACIFIC});
  const result=await run(db,prod);
  assert.equal(result.ok,true);
  assert.equal(result.status,'healthy');
  assert.equal(result.website.manifest,true);
  assert.equal(result.website.files_checked,5);
  assert.deepEqual(prod.emails,[]);
  assert.ok(prod.requests.every(request=>request.method==='GET'));
  assert.ok(prod.requests.every(request=>['packone.pro','api.packone.pro','api.github.com'].includes(request.host)));
  assert.equal(db.state().manifest_seen,true);
});

test('empty JavaScript with a healthy API is detected, alerted once, and recovery is confirmed',async()=>{
  const db=database(),broken=production({served:EMPTY_JS,now:NOON_PACIFIC});
  const first=await run(db,broken);
  assert.equal(first.ok,false);
  assert.equal(first.category,'static_resource');
  assert.deepEqual(first.failures.map(failure=>failure.check+':'+failure.detail),['bootstrap.mjs:empty_body']);
  assert.equal(first.status,'suspect');
  assert.deepEqual(broken.emails,[],'one failed check is not yet an incident');

  const second=await run(db,broken,NOON_PACIFIC+5*60000);
  assert.equal(second.status,'incident');
  assert.equal(broken.emails.length,1);
  assert.match(broken.emails[0].subject,/Website incident: Website files are missing, empty or not the deployed version/);
  assert.match(broken.emails[0].text,/website-only incident/);
  assert.match(broken.emails[0].text,/bootstrap\.mjs \(empty_body\)/);
  assert.match(broken.emails[0].text,/republish/);
  assert.deepEqual(broken.emails[0].to,['admin@packone.pro']);

  await run(db,broken,NOON_PACIFIC+10*60000);
  assert.equal(broken.emails.length,1,'a continuing incident is not re-alerted every check');

  const healthy=production({now:NOON_PACIFIC});
  const firstPass=await run(db,healthy,NOON_PACIFIC+15*60000);
  assert.equal(firstPass.status,'incident','one clean check does not end the incident');
  assert.deepEqual(healthy.emails,[]);
  const secondPass=await run(db,healthy,NOON_PACIFIC+20*60000);
  assert.equal(secondPass.status,'healthy');
  assert.equal(healthy.emails.length,1);
  assert.equal(healthy.emails[0].subject,'[Pack One] Website recovered');
  assert.equal(db.state().status,'healthy');
});

test('a single transient failure clears without an alert',async()=>{
  const db=database();
  await run(db,production({served:EMPTY_JS,now:NOON_PACIFIC}));
  const prod=production({now:NOON_PACIFIC});
  const result=await run(db,prod,NOON_PACIFIC+5*60000);
  assert.equal(result.status,'healthy');
  assert.deepEqual(prod.emails,[]);
});

test('each failure is reported under its own category',async()=>{
  const cases=[
    [{error:'ENOTFOUND'},'dns'],
    [{error:'ERR_TLS_CERT_ALTNAME_INVALID'},'tls'],
    [{error:'ECONNREFUSED'},'connection'],
    [{served:{status:503}},'hosting'],
    [{served:{bodies:{'growth.mjs':'export const track=2;'}}},'static_resource'],
    [{served:{bodies:{'index.html':''}}},'static_resource'],
    [{api:502},'backend_api'],
    [{browser:{conclusion:'failure',ageMs:10*60000}},'js_init'],
  ];
  for(const [options,category] of cases) {
    const result=await run(database(),production({...options,now:NOON_PACIFIC}));
    assert.equal(result.ok,false,category);
    assert.equal(result.category,category,JSON.stringify(options));
  }
  // A stale browser result is not itself an incident.
  assert.equal((await run(database(),production({browser:{conclusion:'failure',ageMs:3*3600000},now:NOON_PACIFIC}))).ok,true);
});

test('missing Dailies are an incident only after the generation window',async()=>{
  const partial=['latest','mixed'];
  const late=await run(database({schedules:partial}),production({now:NOON_PACIFIC}));
  assert.equal(late.category,'daily_content');
  assert.match(late.failures[0].detail,/2026-12-14 missing powered-cube/);
  const justAfterMidnight=Date.parse('2026-12-15T08:20:00Z'); // 00:20 Pacific
  assert.equal(pacificMinutes(justAfterMidnight),20);
  assert.equal((await run(database({schedules:[]}),production({now:justAfterMidnight}),justAfterMidnight)).ok,true);
});

test('before the first manifest is published the monitor still checks files; afterwards the manifest is required',async()=>{
  const db=database();
  const before=await run(db,production({manifest:null,now:NOON_PACIFIC}));
  assert.equal(before.ok,true);
  assert.equal(before.website.manifest,false);
  assert.equal((await run(db,production({manifest:null,served:EMPTY_JS,now:NOON_PACIFIC}))).category,'static_resource');

  const armed=database();
  await run(armed,production({now:NOON_PACIFIC}));
  const missing=await run(armed,production({manifest:null,now:NOON_PACIFIC}));
  assert.equal(missing.ok,false);
  assert.equal(missing.failures[0].check,MANIFEST_PATH);
});

test('an unsent incident email is retried on the next check',async()=>{
  const db=database(),broken=production({served:EMPTY_JS,now:NOON_PACIFIC});
  await run(db,broken);
  production.emailStatus=500;
  try {
    const failed=await run(db,broken,NOON_PACIFIC+5*60000);
    assert.equal(failed.emailed,null);
    assert.match(failed.email_error,/email failed/);
    assert.equal(db.state().status,'suspect');
  } finally {production.emailStatus=200;}
  const retried=await run(db,broken,NOON_PACIFIC+10*60000);
  assert.equal(retried.emailed,'incident');
  assert.equal(db.state().status,'incident');
});

test('network errors are classified for the operator',()=>{
  assert.equal(classifyFetchError({cause:{code:'ENOTFOUND'}}),'dns');
  assert.equal(classifyFetchError({cause:{code:'EAI_AGAIN'}}),'dns');
  assert.equal(classifyFetchError({cause:{code:'CERT_HAS_EXPIRED'}}),'tls');
  assert.equal(classifyFetchError({name:'TimeoutError'}),'connection');
});

const TOKEN_ENV={...env,PACK1_LAUNCH_WATCHER_GITHUB_TOKEN:'github_pat_'+'x'.repeat(30)};
const runWith=(db,prod,now,environment=TOKEN_ENV)=>runSiteMonitor({query:db.query,fetcher:prod.fetcher,now,clock:()=>now,env:environment,wait:async()=>{}});

test('an old browser result starts a new browser check, at most once per interval',async()=>{
  const db=database(),prod=production({now:NOON_PACIFIC,browser:{conclusion:'success',ageMs:20*60000}});
  const first=await runWith(db,prod,NOON_PACIFIC);
  assert.equal(first.ok,true);
  assert.equal(first.browser_dispatch,'dispatched');
  assert.equal(prod.dispatches.length,1);
  assert.deepEqual(prod.dispatches[0].body,{ref:'main'});
  assert.match(prod.dispatches[0].auth,/^Bearer github_pat_/);
  // An overlapping or early call does not start a second run.
  const early=await runWith(db,prod,NOON_PACIFIC+5*60000);
  assert.equal(early.browser_dispatch,'rate_limited');
  assert.equal(prod.dispatches.length,1);
  // The next fifteen-minute check may start one again.
  const later=await runWith(db,prod,NOON_PACIFIC+15*60000);
  assert.equal(later.browser_dispatch,'dispatched');
  assert.equal(prod.dispatches.length,2);
  assert.ok(JSON.parse(db.settings.get(SITE_MONITOR_BROWSER_DISPATCH_KEY)).last_dispatch_at);
});

test('a recent, running or unreadable browser check is never replaced',async()=>{
  for(const [options,expected] of [
    [{browser:{conclusion:'success',ageMs:5*60000}},'not_due'],
    [{browser:{conclusion:'success',ageMs:30*60000},pendingBrowser:true},'pending'],
  ]) {
    const db=database(),prod=production({now:NOON_PACIFIC,...options});
    const result=await runWith(db,prod,NOON_PACIFIC);
    assert.equal(result.browser_dispatch,expected);
    assert.equal(prod.dispatches.length,0);
  }
  const db=database(),prod=production({now:NOON_PACIFIC,browser:null});
  assert.equal((await runWith(db,prod,NOON_PACIFIC)).browser_dispatch,'dispatched');
  const unconfigured=production({now:NOON_PACIFIC,browser:{conclusion:'success',ageMs:30*60000}});
  assert.equal((await runWith(database(),unconfigured,NOON_PACIFIC,env)).browser_dispatch,'unconfigured');
  assert.equal(unconfigured.dispatches.length,0);
});

test('a refused browser dispatch never fails or alerts the monitor',async()=>{
  const db=database(),prod=production({now:NOON_PACIFIC,browser:{conclusion:'success',ageMs:30*60000},dispatchStatus:403});
  const result=await runWith(db,prod,NOON_PACIFIC);
  assert.equal(result.ok,true);
  assert.equal(result.status,'healthy');
  assert.equal(result.browser_dispatch,'dispatch_http_403');
  assert.deepEqual(prod.emails,[]);
});

test('a failed browser check still counts while a newer one is running',async()=>{
  const db=database(),prod=production({now:NOON_PACIFIC,browser:{conclusion:'failure',ageMs:14*60000},pendingBrowser:true});
  const result=await runWith(db,prod,NOON_PACIFIC);
  assert.equal(result.ok,false);
  assert.ok(result.failures.some(failure=>failure.category==='js_init'));
  assert.equal(result.browser_dispatch,'pending');
});
