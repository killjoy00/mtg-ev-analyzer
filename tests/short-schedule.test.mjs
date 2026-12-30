import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dispatchShortSchedule,reserveTick} from '../worker/short-schedule.mjs';
import {scheduledAccess,consumeTick} from '../scripts/short-campaign/schedule.mjs';
import {candidates} from '../scripts/short-campaign/queue.mjs';
import {changeShorts} from '../worker/short-campaigns.mjs';
import {scheduleStatus,mountShorts} from '../admin/short-campaigns.mjs';
import {runQueue} from '../scripts/short-campaign/run.mjs';

const now=Date.parse('2041-01-01T12:00:00Z'),tick=new Date(now).toISOString();
const env={GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_JOB:'process',
  GITHUB_RUN_ATTEMPT:'1',SHORTS_SCHEDULER_TICK:tick};
const request=(invocation='demo')=>new Request('https://example.invalid/internal/short-dispatch',
  {method:'POST',headers:invocation?{'x-neon-trigger-invocation-id':invocation}:{}});
const body={version:1,invocation_id:'demo',trigger:{type:'schedule',name:'pack1-short-dispatch',id:'fixture'},data:{scheduled_at:tick}};
const base={now,env:{PACK1_LAUNCH_WATCHER_GITHUB_TOKEN:'github_pat_'+'x'.repeat(30)},
  readJson:async()=>body,query:assert.fail,fetcher:assert.fail};

test('the private scheduler accepts only its own fresh invocation',async()=>{
  for(const id of ['', 'other'])await assert.rejects(dispatchShortSchedule(request(id),base),{status:403});
  await assert.rejects(dispatchShortSchedule(request(),{...base,readJson:async()=>({...body,
    trigger:{...body.trigger,name:'pack1-daily-social-dispatch'}})}),{status:403});
  for(const offset of [-60000,300000])assert.equal((await dispatchShortSchedule(request(),{...base,now:now+offset})).action,'stale');
  assert.equal((await dispatchShortSchedule(request(),{...base,query:async()=>({rows:[]})})).action,'idle');
});

test('only the mode and a timestamp leave the server, even for several campaigns',async()=>{
  for(const mode of ['check','run']){
    let count=0;
    const query=async(sql,args)=>{
      assert.equal(sql,reserveTick);assert.deepEqual(args,[tick]);
      return {rows:[{mode,name:'private'},{mode:'check'}]};
    };
    await dispatchShortSchedule(request(),{...base,query,fetcher:async(url,options)=>{
      assert.ok(url.endsWith('/actions/workflows/short-campaigns.yml/dispatches'));
      assert.equal(options.redirect,'error');
      assert.deepEqual(JSON.parse(options.body),{ref:'main',inputs:{scheduler_tick:tick,run:String(mode==='run')}});
      count++;return new Response(null,{status:204});
    }});
    assert.equal(count,1);
    await assert.rejects(dispatchShortSchedule(request(),{...base,query,fetcher:async()=>new Response('untrusted',{status:403})}),
      {message:'Could not start scheduled processing.'});
  }
});

test('a workflow input alone cannot grant a send or replay a check',async()=>{
  for(const patch of [{GITHUB_EVENT_NAME:'push'},{GITHUB_REF:'refs/heads/other'},{GITHUB_RUN_ATTEMPT:'2'},
    {GITHUB_JOB:'other'},{SHORTS_SCHEDULER_TICK:'bad'}]){
    await assert.rejects(scheduledAccess({env:{...env,...patch},command:'run',query:assert.fail}));
  }
  const manual=(command,value)=>scheduledAccess({command,env:{SHORTS_RELEASE_ENABLED:value},query:assert.fail});
  assert.equal((await manual('check','true')).live,false);
  assert.equal((await manual('run','')).live,false);
  assert.equal((await manual('run','true')).live,true);
  for(const command of ['check','run']){
    let consumed=false;
    const query=async(sql,params)=>{
      assert.equal(sql,consumeTick);assert.deepEqual(params,[tick,command==='run',false]);
      if(consumed)return {rows:[]};
      consumed=true;return {rows:[{name:'demo'}]};
    };
    assert.deepEqual(await scheduledAccess({command,env,query}),{live:command==='run',names:['demo']});
    await assert.rejects(scheduledAccess({command,env,query}));
  }
  await assert.rejects(scheduledAccess({env:{...env,SHORTS_RELEASE_ENABLED:'false'},command:'run',
    query:async()=>({rows:[{name:'demo'}]})}));
});

test('the scheduler does not change a stopped campaign or send during preflight',async()=>{
  let checks=0;
  const query=async sql=>{
    assert.ok(sql.startsWith('SELECT name,enabled')||sql.startsWith('UPDATE public.pack1_short_campaigns SET checks='));
    return {rows:[{name:'demo',enabled:true}]};
  };
  await runQueue({query,live:false,names:['demo'],load:assert.fail,providers:{youtube:{check:async()=>{checks++;},send:assert.fail}}});
  assert.equal(checks,1);
  assert.match(consumeTick,/WHERE enabled/);
  assert.match(consumeTick,/schedulerWork'=[(]\$2::boolean[)]::text/);
  for(const sql of [candidates,reserveTick]){
    for(const guard of ['p.approved','NOT p.held','p.ai IS NOT NULL','p.due<=now()','resumeFrom','c.paused','c.enabled',"interval '90 minutes'"])
      assert.ok(sql.includes(guard),guard);
  }
});

test('only a previously stopped campaign can resume, with no catch-up',async()=>{
  const action={name:'demo',action:'resumeSchedule'};
  await assert.rejects(changeShorts(assert.fail,action),{status:409});
  await changeShorts(async(sql,args)=>{
    assert.match(sql,/NOT enabled AND checks->>'pausedAt'=\$2/);
    assert.match(sql,/'resumeFrom',now\(\)/);assert.deepEqual(args,['demo',tick]);return {rowCount:1};
  },{...action,pausedAt:tick});
  await assert.rejects(changeShorts(async()=>({rowCount:0}),{...action,pausedAt:tick}),{status:409});
});

test('owner controls distinguish an import, a stop, a waiting schedule and a recent check',async()=>{
  const report={name:'demo',enabled:false,checks:{},created_at:tick,posts:[],paused:[],buckets:{}};
  const root={isConnected:true,querySelector:()=>null},sent=[];
  mountShorts(root,async(_path,action)=>{sent.push(action);return {reports:[report]};},'publishing');
  await new Promise(resolve=>setImmediate(resolve));
  assert.doesNotMatch(root.innerHTML,/Resume future posts/);
  report.checks.pausedAt=tick;
  const click=change=>root.onclick({target:{closest:()=>({dataset:{change},closest:()=>null})}});
  await click('refresh');assert.match(root.innerHTML,/Resume future posts/);
  await click('resumeSchedule');assert.equal(sent.at(-1).pausedAt,tick);
  report.enabled=true;report.checks={};
  assert.match(scheduleStatus(report,now),/Waiting/);
  report.checks.schedulerSeen=tick;
  assert.match(scheduleStatus(report,now),/CST/);
  assert.match(scheduleStatus(report,now+8*3600000),/overdue/);
  report.checks.schedulerBlocked=true;assert.match(scheduleStatus(report,now),/blocked/);
  const workflow=readFileSync('.github/workflows/short-campaigns.yml','utf8');
  assert.ok(workflow.includes("github.event_name == 'push' && 'false'"));
  assert.ok(workflow.includes("github.event_name == 'workflow_dispatch' && inputs.scheduler_tick"));
});
