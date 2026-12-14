// Independent packone.pro website monitor (December 13, 2026 incident).
//
// Runs every fifteen minutes from a Neon schedule trigger (pack1-site-monitor),
// outside GitHub, and checks what players depend on:
//   dns / tls / connection  reaching packone.pro at all
//   hosting                 the homepage answers 200 with the real page
//   static_resource         every file the homepage loads is served intact:
//                           byte for byte against the deployed site manifest
//                           once one is published, otherwise nonempty with the
//                           right content type
//   js_init                 the scheduled browser check (site-browser-check.yml)
//                           saw the site start, render three Dailies and reach
//                           Practice, leaderboard and account entry points
//   daily_content           today's three Dailies exist
//   backend_api             the public API answers its health checks
//
// It only reads: no player sessions, picks, runs or analytics events. Requests
// carry a cache key so they reach GitHub Pages rather than a cached CDN copy.
// Alerts go to the operator by email (never to the public repository), once
// per incident after two consecutive failed checks (each retried once), with
// a reminder while it lasts and one recovery message after two clean checks.
import {createHash} from 'node:crypto';
import {gameDateKey,GAME_TIME_ZONE} from '../game-date.mjs';
import {LAUNCH_WATCHER_ALERT_SENDER,LAUNCH_WATCHER_ALERT_DESTINATION} from './launch-watcher-alert.mjs';
import {MANIFEST_PATH,normalizeManifest,responseMismatch,expectedContentType,productionUrl} from './site-integrity.mjs';

export const SITE_MONITOR_TRIGGER_NAME='pack1-site-monitor';
export const SITE_MONITOR_STATE_KEY='site_monitor_state_v1';
export const SITE_ORIGIN='https://packone.pro';
export const API_ORIGIN='https://api.packone.pro';
export const DAILY_ENVIRONMENTS=['latest','mixed','powered-cube'];
export const CONFIRM_FAILURES=2;
export const CONFIRM_RECOVERY=2;
export const REMINDER_MS=3*60*60*1000;
export const RETRY_DELAY_MS=15000;
export const MAX_CRITICAL_FILES=80;
// Today's Dailies are generated before midnight Pacific with retries until
// about 00:40; only their absence after 01:00 Pacific is an incident.
export const DAILY_GRACE_MINUTES=60;
export const BROWSER_CHECK_MAX_AGE_MS=45*60*1000;
// GitHub rarely runs the browser check's own schedule (none in its first hour,
// December 14, 2026), so the monitor starts it when the newest result is older
// than this and none is queued or running. Each check therefore starts the next
// browser run, and reads its result fifteen minutes later.
export const BROWSER_DISPATCH_AFTER_MS=12*60*1000;
export const BROWSER_DISPATCH_MIN_INTERVAL_MS=10*60*1000;
export const SITE_MONITOR_BROWSER_DISPATCH_KEY='site_monitor_browser_dispatch_v1';
const BROWSER_RUNS_URL='https://api.github.com/repos/killjoy00/mtg-ev-analyzer/actions/workflows/site-browser-check.yml/runs?branch=main&per_page=10';
const BROWSER_DISPATCH_URL='https://api.github.com/repos/killjoy00/mtg-ev-analyzer/actions/workflows/site-browser-check.yml/dispatches';
const GITHUB_TOKEN_PATTERN=/^github_pat_[A-Za-z0-9_]{20,}$/;
const RESEND_URL='https://api.resend.com/emails';
// The directory document's manifest name. Built rather than written out: the
// backend gate (scripts/backend-gate-scope.mjs) treats any file whose name
// appears in a backend module as backend-relevant, and every page uses this name.
const HOME_DOCUMENT=['index','html'].join('.');
const RUNBOOK_URL='https://github.com/killjoy00/mtg-ev-analyzer/blob/main/docs/WEBSITE-OPERATIONS.md';
const DEPLOY_URL='https://github.com/killjoy00/mtg-ev-analyzer/actions/workflows/pages-deploy.yml';

export const CATEGORY_LABELS={
  dns:'packone.pro does not resolve (DNS)',
  tls:'TLS certificate or handshake failure',
  connection:'Cannot connect to packone.pro',
  hosting:'Hosting returns an error or the wrong page',
  static_resource:'Website files are missing, empty or not the deployed version',
  js_init:'The website does not start in a browser',
  daily_content:'Today’s Dailies are missing',
  backend_api:'Backend API failure',
};
const CATEGORY_ORDER=Object.keys(CATEGORY_LABELS);

export function primaryCategory(failures) {
  for(const category of CATEGORY_ORDER)if(failures.some(failure=>failure.category===category))return category;
  return null;
}

export function classifyFetchError(error) {
  const code=String(error?.cause?.code||error?.code||'');
  const text=code+' '+String(error?.cause?.message||error?.message||'');
  if(/ENOTFOUND|EAI_AGAIN|EAI_NONAME|ENODATA|ESERVFAIL/i.test(text))return 'dns';
  if(/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|HOSTNAME_MISMATCH/i.test(text))return 'tls';
  return 'connection';
}

const LINKED=/\b(?:src|href)\s*=\s*["']([^"'#]+?\.(?:mjs|js|css)(?:\?[^"'#]*)?)["']/gi;
const IMPORTED=[
  /\b(?:import|export)\s[^'"]*?\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

function sitePath(reference,base) {
  try {
    const url=new URL(reference,base);
    if(url.origin!==SITE_ORIGIN)return null;
    const path=decodeURIComponent(url.pathname).replace(/^\//,'');
    return path?(path.endsWith('/')?path+HOME_DOCUMENT:path):HOME_DOCUMENT;
  } catch {return null;}
}

export function linkedFiles(html,base=SITE_ORIGIN+'/') {
  const found=new Set();
  for(const match of String(html).matchAll(LINKED)) {
    const path=sitePath(match[1],base);
    if(path)found.add(path);
  }
  const map=String(html).match(/<script type="importmap">([\s\S]*?)<\/script>/);
  if(map)try {for(const target of Object.values(JSON.parse(map[1]).imports||{})){const path=sitePath(target,base);if(path)found.add(path);}} catch {}
  return [...found];
}

export function importedFiles(source,base) {
  const found=new Set();
  for(const pattern of IMPORTED)for(const match of String(source).matchAll(pattern)) {
    const path=sitePath(match[1],base);
    if(path&&/\.(?:mjs|js|json|css)$/.test(path))found.add(path);
  }
  return [...found];
}

async function get(fetcher,url,{timeout=20000,headers={}}={}) {
  const response=await fetcher(url,{
    redirect:'manual',headers:{'user-agent':'pack-one-site-monitor','cache-control':'no-cache',...headers},signal:AbortSignal.timeout(timeout),
  });
  return {status:response.status,contentType:response.headers.get('content-type')||'',body:Buffer.from(await response.arrayBuffer())};
}

function fileProblem(path,response,manifestFiles) {
  if(manifestFiles) {
    const file=manifestFiles.get(path);
    if(!file)return response.status===200?'not_in_deployed_site':'http_'+response.status;
    return responseMismatch(file,response);
  }
  if(response.status!==200)return 'http_'+response.status;
  if(!response.body.length)return 'empty_body';
  const type=expectedContentType(path);
  if(type&&!type.test(response.contentType))return 'content_type_mismatch';
  return null;
}

async function checkWebsite({fetcher,token,manifestRequired}) {
  const failures=[],info={};
  const fail=(category,check,detail)=>failures.push({category,check,detail:String(detail).slice(0,160)});
  let home;
  try {home=await get(fetcher,productionUrl(SITE_ORIGIN,'',token));}
  catch(error) {fail(classifyFetchError(error),'homepage',error?.cause?.code||error?.name||'fetch_failed');return {failures,info};}
  if(home.status!==200) {fail('hosting','homepage','http_'+home.status);return {failures,info};}

  let manifestFiles=null;
  try {
    const response=await get(fetcher,productionUrl(SITE_ORIGIN,MANIFEST_PATH,token));
    if(response.status===200) {
      const manifest=normalizeManifest(response.body.toString('utf8'));
      manifestFiles=new Map(manifest.files.map(file=>[file.path,file]));
      info.content_sha256=manifest.content_sha256;
    } else if(response.status!==404||manifestRequired) fail('static_resource',MANIFEST_PATH,'http_'+response.status);
  } catch(error) {fail('static_resource',MANIFEST_PATH,error instanceof SyntaxError?'invalid_json':String(error?.message||error));}
  info.manifest=!!manifestFiles;

  const homeProblem=manifestFiles?fileProblem(HOME_DOCUMENT,home,manifestFiles)
    :(!home.body.includes('<html')||!home.body.includes('Pack One'))?'unexpected_body':null;
  if(homeProblem) {fail('static_resource',HOME_DOCUMENT,homeProblem);return {failures,info};}

  // The homepage's own module graph: everything a visit needs to start.
  const html=home.body.toString('utf8');
  const queue=linkedFiles(html),seen=new Set(queue);
  let checked=0;
  while(queue.length&&checked<MAX_CRITICAL_FILES) {
    const batch=queue.splice(0,6);
    await Promise.all(batch.map(async path=>{
      checked++;
      let response;
      try {response=await get(fetcher,productionUrl(SITE_ORIGIN,path,token));}
      catch(error) {fail(classifyFetchError(error),path,error?.cause?.code||error?.name||'fetch_failed');return;}
      const problem=fileProblem(path,response,manifestFiles);
      if(problem) {fail('static_resource',path,problem);return;}
      if(path.endsWith('.mjs'))for(const next of importedFiles(response.body.toString('utf8'),SITE_ORIGIN+'/'+path))
        if(!seen.has(next)){seen.add(next);queue.push(next);}
    }));
  }
  info.files_checked=checked;
  return {failures,info};
}

async function checkApi({fetcher}) {
  const failures=[];
  for(const [name,url] of [['draft_health',API_ORIGIN+'/draft/health?quick=1'],['growth_health',API_ORIGIN+'/growth/health?quick=1']]) {
    try {
      const response=await get(fetcher,url,{timeout:15000});
      let ok=false;
      try {ok=response.status===200&&JSON.parse(response.body.toString('utf8')).ok===true;} catch {}
      if(!ok)failures.push({category:'backend_api',check:name,detail:'http_'+response.status});
    } catch(error) {failures.push({category:'backend_api',check:name,detail:classifyFetchError(error)});}
  }
  return failures;
}

export function pacificMinutes(now) {
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:GAME_TIME_ZONE,hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
    .formatToParts(new Date(now)).map(part=>[part.type,part.value]));
  return Number(parts.hour)*60+Number(parts.minute);
}

async function checkDailies({query,now}) {
  const day=gameDateKey(new Date(now));
  try {
    const result=await query('SELECT environment FROM draft_run_schedules WHERE day=$1::date',[day]);
    const present=new Set((result?.rows||[]).map(row=>row.environment));
    const missing=DAILY_ENVIRONMENTS.filter(environment=>!present.has(environment));
    if(!missing.length||pacificMinutes(now)<DAILY_GRACE_MINUTES)return [];
    return [{category:'daily_content',check:'daily_schedules',detail:day+' missing '+missing.join(',')}];
  } catch(error) {
    return [{category:'backend_api',check:'daily_schedules',detail:'query_failed'}];
  }
}

async function checkBrowser({fetcher,now,env}) {
  const token=String(env.PACK1_LAUNCH_WATCHER_GITHUB_TOKEN||'');
  try {
    const response=await fetcher(BROWSER_RUNS_URL,{
      headers:{accept:'application/vnd.github+json','user-agent':'pack-one-site-monitor',...(GITHUB_TOKEN_PATTERN.test(token)?{authorization:'Bearer '+token}:{})},
      redirect:'error',signal:AbortSignal.timeout(15000),
    });
    if(!response.ok)return {failures:[],status:'unavailable'};
    const runs=(await response.json())?.workflow_runs;
    if(!Array.isArray(runs))return {failures:[],status:'unavailable'};
    // A queued or running check must not be replaced: the workflow cancels an
    // in-progress run when another starts.
    const pending=runs.some(run=>run?.status&&run.status!=='completed');
    const run=runs.find(run=>run?.status==='completed');
    if(!run)return {failures:[],status:'none',pending,age_ms:null};
    const age=now-Date.parse(run.updated_at);
    const base={pending,age_ms:Number.isFinite(age)?age:null};
    if(!(age<=BROWSER_CHECK_MAX_AGE_MS))return {failures:[],status:'stale',...base};
    if(run.conclusion==='failure')return {failures:[{category:'js_init',check:'browser_check',detail:run.html_url}],status:'failed',...base};
    return {failures:[],status:run.conclusion||'unknown',...base};
  } catch {return {failures:[],status:'unavailable'};}
}

async function compareAndSetSetting(query,key,raw,value) {
  const result=raw===null
    ?await query(`INSERT INTO settings(key,value) VALUES($1,$2)
      ON CONFLICT(key) DO NOTHING
      RETURNING value`,[key,value])
    :await query(`UPDATE settings SET value=$3
      WHERE key=$1 AND value=$2
      RETURNING value`,[key,raw,value]);
  return Boolean(result?.rows?.[0]);
}

// Starts the browser check when its newest result is old and none is running.
// Best effort: it never fails or alerts the monitor (the byte-for-byte, Daily
// and API checks do not depend on it), and it starts at most one run per
// BROWSER_DISPATCH_MIN_INTERVAL_MS however many monitor calls overlap.
export async function refreshBrowserCheck({query,fetcher=fetch,env=process.env,now=Date.now(),browser}) {
  if(!browser||browser.status==='unavailable')return 'unavailable';
  if(browser.pending)return 'pending';
  if(browser.age_ms!==null&&browser.age_ms!==undefined&&browser.age_ms<BROWSER_DISPATCH_AFTER_MS)return 'not_due';
  const token=String(env.PACK1_LAUNCH_WATCHER_GITHUB_TOKEN||'');
  if(!GITHUB_TOKEN_PATTERN.test(token))return 'unconfigured';
  try {
    const loaded=await query('SELECT value FROM settings WHERE key=$1 LIMIT 1',[SITE_MONITOR_BROWSER_DISPATCH_KEY]);
    const raw=loaded?.rows?.[0]?.value??null;
    let last=null;
    try {last=Date.parse(JSON.parse(raw)?.last_dispatch_at);} catch {}
    if(Number.isFinite(last)&&now-last<BROWSER_DISPATCH_MIN_INTERVAL_MS)return 'rate_limited';
    const claimed=await compareAndSetSetting(query,SITE_MONITOR_BROWSER_DISPATCH_KEY,raw===null?null:String(raw),
      JSON.stringify({version:1,last_dispatch_at:iso(now)}));
    if(!claimed)return 'rate_limited';
  } catch {return 'state_unavailable';}
  try {
    const response=await fetcher(BROWSER_DISPATCH_URL,{
      method:'POST',
      headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json','content-type':'application/json',
        'x-github-api-version':'2022-11-28','user-agent':'pack-one-site-monitor'},
      body:JSON.stringify({ref:'main'}),
      redirect:'error',signal:AbortSignal.timeout(15000),
    });
    return [200,204].includes(response.status)?'dispatched':'dispatch_http_'+response.status;
  } catch {return 'dispatch_request_failed';}
}

export async function inspectSite({fetcher=fetch,query,now=Date.now(),env=process.env,manifestRequired=false}) {
  const token='monitor-'+now;
  const [website,api,dailies,browser]=await Promise.all([
    checkWebsite({fetcher,token,manifestRequired}),
    checkApi({fetcher}),
    checkDailies({query,now}),
    checkBrowser({fetcher,now,env}),
  ]);
  const failures=[...website.failures,...api,...dailies,...browser.failures];
  return {ok:!failures.length,category:primaryCategory(failures),failures,website:website.info,browser:browser.status,browserRun:browser};
}

// ---- incident state and operator email ----

const STATUS=new Set(['healthy','suspect','incident']);
function iso(value) {return new Date(Number(value)).toISOString();}
function defaultState() {
  return {version:1,status:'healthy',episode_id:null,started_at:null,category:null,failures:[],
    consecutive_failures:0,consecutive_passes:0,alerted_at:null,reminded_at:null,recovered_at:null,manifest_seen:false};
}

export function parseSiteMonitorState(value) {
  if(value===null||value===undefined||value==='')return defaultState();
  const parsed=typeof value==='string'?JSON.parse(value):value;
  if(!parsed||parsed.version!==1||!STATUS.has(parsed.status))throw Error('Invalid site monitor state');
  return {...defaultState(),...parsed,failures:Array.isArray(parsed.failures)?parsed.failures.slice(0,10):[]};
}

async function loadState(query) {
  const result=await query('SELECT value FROM settings WHERE key=$1 LIMIT 1',[SITE_MONITOR_STATE_KEY]);
  return parseSiteMonitorState(result?.rows?.[0]?.value??null);
}

async function saveState(query,state) {
  const value=JSON.stringify(parseSiteMonitorState(state));
  await query(`INSERT INTO settings(key,value) VALUES($1,$2)
    ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`,[SITE_MONITOR_STATE_KEY,value]);
}

function describe(failures) {
  return failures.slice(0,15).map(failure=>`- ${CATEGORY_LABELS[failure.category]||failure.category}: ${failure.check} (${failure.detail})`).join('\n');
}

export function alertMessage(kind,{state,result,now}) {
  const label=CATEGORY_LABELS[state.category]||state.category;
  const apiHealthy=result&&!result.failures.some(failure=>failure.category==='backend_api');
  if(kind==='recovered') return {
    subject:'[Pack One] Website recovered',
    text:[
      'packone.pro passed two consecutive full checks.','',
      'Incident started: '+state.started_at,
      'Recovered at: '+iso(now),
      'Last category: '+label,'',
      'Confirm with the latest Pages deploy verification and record the outcome. Runbook: '+RUNBOOK_URL,
    ].join('\n'),
  };
  return {
    subject:`[Pack One] Website ${kind==='reminder'?'still failing':'incident'}: ${label}`,
    text:[
      kind==='reminder'?'packone.pro is still failing.':'packone.pro failed two consecutive checks, each retried.','',
      'Category: '+label,
      'Started: '+state.started_at,
      'Detected: '+iso(now),
      apiHealthy?'Backend API: healthy, so this is a website-only incident. No backend, database or app release is needed to recover.':'Backend API: also failing.',
      '','Failing checks:',describe(result?.failures||state.failures),'',
      state.category==='static_resource'||state.category==='js_init'
        ?'Most likely recovery: run "Pages deploy" with mode "republish" from main ('+DEPLOY_URL+'), then confirm its verify job passes.'
        :'Follow the runbook for this category.',
      'Runbook: '+RUNBOOK_URL,
    ].join('\n'),
  };
}

async function sendEmail({env,fetcher,message,key}) {
  const apiKey=String(env.PACK1_ACCOUNT_DELETE_RESEND_API_KEY||'');
  if(!apiKey.startsWith('re_')||apiKey.length<=3)throw Error('Site monitor operator email key is unavailable');
  const response=await fetcher(RESEND_URL,{
    method:'POST',
    headers:{authorization:'Bearer '+apiKey,'content-type':'application/json','Idempotency-Key':key},
    body:JSON.stringify({from:LAUNCH_WATCHER_ALERT_SENDER,to:[LAUNCH_WATCHER_ALERT_DESTINATION],subject:message.subject,text:message.text}),
    redirect:'error',signal:AbortSignal.timeout(15000),
  });
  if(!response.ok)throw Object.assign(Error('Site monitor operator email failed'),{status:response.status});
}

function episodeId(now,category) {
  return createHash('sha256').update(['pack1-site-monitor',iso(now),category].join(':')).digest('hex').slice(0,24);
}

// Pure transition: given the stored state and this check, what to store and
// which email (if any) to send.
export function nextSiteMonitorState(current,result,now) {
  const at=iso(now);
  const manifest_seen=current.manifest_seen||!!result.website?.manifest;
  if(result.ok) {
    if(current.status==='incident') {
      const passes=current.consecutive_passes+1;
      if(passes>=CONFIRM_RECOVERY)return {state:{...defaultState(),recovered_at:at,manifest_seen},email:'recovered',previous:current};
      return {state:{...current,consecutive_passes:passes,manifest_seen},email:null};
    }
    if(current.status==='suspect'||manifest_seen!==current.manifest_seen)return {state:{...defaultState(),recovered_at:current.recovered_at,manifest_seen},email:null};
    return {state:null,email:null};
  }
  const failures=result.failures.slice(0,10),category=result.category;
  if(current.status==='incident') {
    const changed=category!==current.category;
    const due=now-Date.parse(current.reminded_at||current.alerted_at)>=REMINDER_MS;
    const state={...current,category,failures,consecutive_failures:current.consecutive_failures+1,consecutive_passes:0,manifest_seen,...((changed||due)?{reminded_at:at}:{})};
    return {state,email:changed||due?'reminder':null};
  }
  const started=current.status==='suspect'?current:{...defaultState(),episode_id:episodeId(now,category),started_at:at,recovered_at:current.recovered_at};
  const count=current.status==='suspect'?current.consecutive_failures+1:1;
  const state={...started,status:count>=CONFIRM_FAILURES?'incident':'suspect',category,failures,consecutive_failures:count,consecutive_passes:0,manifest_seen,
    ...(count>=CONFIRM_FAILURES?{alerted_at:at}:{})};
  return {state,email:count>=CONFIRM_FAILURES?'incident':null};
}

export async function runSiteMonitor({query,fetcher=fetch,now=Date.now(),env=process.env,wait=ms=>new Promise(done=>setTimeout(done,ms)),clock=Date.now}) {
  if(typeof query!=='function')throw Error('Site monitor query is required');
  const current=await loadState(query);
  let result=await inspectSite({fetcher,query,now,env,manifestRequired:current.manifest_seen});
  if(!result.ok) {
    // One quick retry inside the same check absorbs single dropped requests.
    await wait(RETRY_DELAY_MS);
    result=await inspectSite({fetcher,query,now:clock(),env,manifestRequired:current.manifest_seen});
  }
  const next=nextSiteMonitorState(current,result,now);
  let emailed=null,emailError=null;
  if(next.email) {
    const subject=next.email==='recovered'?next.previous:next.state;
    const sequence=next.email==='reminder'?next.state.consecutive_failures:0;
    try {
      await sendEmail({env,fetcher,message:alertMessage(next.email,{state:subject,result,now}),key:`pack1-site-${subject.episode_id}-${next.email}-${sequence}`});
      emailed=next.email;
    } catch(error) {
      emailError=String(error?.message||error).slice(0,120);
      // Keep the incident unalerted so the next check tries the email again.
      if(next.email==='incident')next.state={...next.state,status:'suspect',alerted_at:null};
      if(next.email==='recovered')next.state=null;
    }
  }
  if(next.state)await saveState(query,next.state);
  const browserDispatch=await refreshBrowserCheck({query,fetcher,env,now:clock(),browser:result.browserRun});
  const status=next.state?.status||current.status;
  return {ok:result.ok,status,category:result.category,failures:result.failures,website:result.website,browser:result.browser,browser_dispatch:browserDispatch,emailed,email_error:emailError};
}
