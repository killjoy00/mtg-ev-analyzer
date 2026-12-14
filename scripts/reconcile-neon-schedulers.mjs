import {pathToFileURL} from 'node:url';

export const NEON_PROJECT_ID='patient-shadow-91417882';
export const PRODUCTION_BRANCH='br-orange-feather-ayps8kep';
export const NEON_SCHEDULERS=Object.freeze([
  Object.freeze({
    name:'pack1-daily-prebuild',
    function_slug:'draftrunapi',
    function_path:'/internal/daily-generation',
    schedule:Object.freeze({cron:'7 6,7 * * *'}),
  }),
  Object.freeze({
    name:'pack1-daily-prebuild-retry',
    function_slug:'draftrunapi',
    function_path:'/internal/daily-generation',
    schedule:Object.freeze({cron:'37 6,7 * * *'}),
  }),
  Object.freeze({
    name:'pack1-daily-primary',
    function_slug:'draftrunapi',
    function_path:'/internal/daily-generation',
    schedule:Object.freeze({cron:'7 7,8 * * *'}),
  }),
  Object.freeze({
    name:'pack1-daily-retry',
    function_slug:'draftrunapi',
    function_path:'/internal/daily-generation',
    schedule:Object.freeze({cron:'37 7,8 * * *'}),
  }),
  Object.freeze({
    name:'pack1-account-deletion-maintenance',
    function_slug:'pack1growth',
    function_path:'/internal/account-deletion-maintenance',
    schedule:Object.freeze({cron:'9,19,29,39,49,59 * * * *'}),
  }),
  Object.freeze({
    name:'pack1-daily-social-dispatch',
    function_slug:'pack1growth',
    function_path:'/internal/daily-social-dispatch',
    schedule:Object.freeze({cron:'10,20,40 14,15 * * *'}),
  }),
  Object.freeze({
    name:'pack1-daily-reminders',
    function_slug:'pack1growth',
    function_path:'/internal/daily-reminders',
    schedule:Object.freeze({cron:'5 23 * * *'}),
  }),
  Object.freeze({
    name:'pack1-results-email',
    function_slug:'pack1growth',
    function_path:'/internal/results-email',
    schedule:Object.freeze({cron:'*/10 * * * *'}),
  }),
  // Independent website monitor (worker/site-monitor.mjs), every fifteen minutes
  // (owner cost/latency choice, December 14, 2026: alerts after about 30 minutes).
  Object.freeze({
    name:'pack1-site-monitor',
    function_slug:'pack1growth',
    function_path:'/internal/site-monitor',
    schedule:Object.freeze({cron:'1,16,31,46 * * * *'}),
  }),
]);

// Billing is a separate opt-in inventory. A core scheduler rollout or
// rollback must never change billing, and a billing rollout must not stop
// Daily, email or deletion maintenance.
export const GOOGLE_PLAY_SCHEDULERS=Object.freeze([
  Object.freeze({name:'pack1-google-play-fast',function_slug:'pack1growth',
    function_path:'/internal/google-play-maintenance',schedule:Object.freeze({cron:'* * * * *'})}),
  Object.freeze({name:'pack1-google-play-discovery',function_slug:'pack1growth',
    function_path:'/internal/google-play-maintenance',schedule:Object.freeze({cron:'2,7,12,17,22,27,32,37,42,47,52,57 * * * *'})}),
]);

const API='https://console.neon.tech/api/v2';

async function neon(path,{method='GET',body,apiKey=process.env.NEON_API_KEY,fetcher=fetch}={}) {
  if(!/^\S{20,}$/.test(String(apiKey||'')))throw Error('NEON_API_KEY is missing or malformed.');
  const response=await fetcher(API+path,{
    method,
    headers:{authorization:`Bearer ${apiKey}`,accept:'application/json',...(body?{'content-type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined,
    redirect:'error',
    signal:AbortSignal.timeout(30000),
  });
  const data=response.status===204?null:await response.json().catch(()=>null);
  if(!response.ok)throw Error(`Neon trigger control failed (${response.status}).`);
  return data;
}

export async function reconcileNeonSchedulers({enabled,scope='core',apiKey,fetcher=fetch,projectId=NEON_PROJECT_ID,branchId=PRODUCTION_BRANCH}={}) {
  if(typeof enabled!=='boolean')throw Error('enabled must be boolean.');
  if(!['core','google-play'].includes(scope))throw Error('Unknown scheduler scope.');
  const specs=scope==='google-play'?GOOGLE_PLAY_SCHEDULERS:NEON_SCHEDULERS;
  const base=`/projects/${projectId}/branches/${branchId}/triggers`;
  const listed=await neon(base,{apiKey,fetcher});
  const triggers=Array.isArray(listed?.triggers)?listed.triggers:[];
  const byName=new Map(triggers.map(trigger=>[trigger.name,trigger]));

  // Validate the whole named inventory before mutating anything. Production
  // must own these definitions; never localize an inherited scheduler silently.
  for(const spec of specs) {
    const existing=byName.get(spec.name);
    if(existing?.type&&existing.type!=='schedule')throw Error(`Trigger ${spec.name} has unexpected type.`);
    if(existing?.inherited)throw Error(`Trigger ${spec.name} is inherited; production must own scheduler definitions.`);
  }

  const bodyFor=(spec,state)=>({
    type:'schedule',
    function_slug:spec.function_slug,
    name:spec.name,
    function_path:spec.function_path,
    schedule:{cron:spec.schedule.cron},
    enabled:state,
  });
  const exact=(trigger,spec,state)=>trigger
    &&trigger.name===spec.name
    &&trigger.function_slug===spec.function_slug
    &&trigger.function_path===spec.function_path
    &&trigger.schedule?.cron===spec.schedule.cron
    &&trigger.enabled===state;

  // Phase 1: every definition exists in its exact reviewed form but is disabled.
  // This means a failed setup cannot accidentally start only part of the suite.
  const prepared=[];
  for(const spec of specs) {
    const existing=byName.get(spec.name);
    const body=bodyFor(spec,false);
    const response=existing
      ?await neon(`${base}/${encodeURIComponent(existing.trigger_id)}`,{method:'PATCH',body,apiKey,fetcher})
      :await neon(base,{method:'POST',body,apiKey,fetcher});
    const trigger=response?.trigger;
    if(!exact(trigger,spec,false)||!trigger.trigger_id)throw Error(`Trigger ${spec.name} did not prepare exactly.`);
    prepared.push({spec,trigger});
  }

  if(!enabled)return {
    project_id:projectId,
    branch_id:branchId,
    enabled:false,
    results:prepared.map(({trigger})=>({name:trigger.name,trigger_id:trigger.trigger_id,enabled:false,next_run_at:trigger.next_run_at||null})),
  };

  // Phase 2: enable only after all reviewed definitions are safe. If any enable
  // fails, make a bounded best-effort pass to return every prepared trigger to
  // disabled before surfacing the original error.
  const active=[];
  try {
    for(const row of prepared) {
      const response=await neon(`${base}/${encodeURIComponent(row.trigger.trigger_id)}`,{
        method:'PATCH',body:bodyFor(row.spec,true),apiKey,fetcher,
      });
      const trigger=response?.trigger;
      if(!exact(trigger,row.spec,true))throw Error(`Trigger ${row.spec.name} did not enable exactly.`);
      active.push(trigger);
    }
  } catch(error) {
    for(const row of prepared) {
      try {
        await neon(`${base}/${encodeURIComponent(row.trigger.trigger_id)}`,{
          method:'PATCH',body:bodyFor(row.spec,false),apiKey,fetcher,
        });
      } catch {}
    }
    throw error;
  }

  return {
    project_id:projectId,
    branch_id:branchId,
    enabled:true,
    results:active.map(trigger=>({name:trigger.name,trigger_id:trigger.trigger_id,enabled:true,next_run_at:trigger.next_run_at||null})),
  };
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) {
  const action=process.argv[2],scope=process.argv[3]||'core';
  if(!['enable','disable'].includes(action||'')||!['core','google-play'].includes(scope)||process.argv.length>4)
    throw Error('Usage: reconcile-neon-schedulers.mjs enable|disable [core|google-play]');
  console.log(JSON.stringify(await reconcileNeonSchedulers({enabled:action==='enable',scope}),null,2));
}
