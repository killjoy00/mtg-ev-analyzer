import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {normalizeSettings,assertDevelopmentInvariants,client,restore,restoreWhenReady,DEVELOPMENT_BRANCH,PRODUCTION_BRANCH} from '../scripts/development-auth-settings.mjs';

const webhook={enabled:false,webhook_url:'https://hook.example/webhook',enabled_events:['send.magic_link'],timeout_seconds:5};
const development={domains:['https://a.example','https://preview.example'],allowLocalhost:true,webhook};

function fakeNeon(state) {
  const calls=[];
  const fetcher=async(url,{method,body})=>{
    const path=new URL(url).pathname.split('/auth')[1];
    const data=body?JSON.parse(body):null;
    calls.push([method,path]);
    if(method==='GET'&&path==='/domains')return json({domains:state.domains.map(domain=>({domain,auth_provider:'better_auth'}))});
    if(method==='GET'&&path==='/allow_localhost')return json({allow_localhost:state.allowLocalhost});
    if(method==='GET'&&path==='/webhooks')return json(state.webhook);
    if(method==='POST'&&path==='/domains'){state.domains.push(data.domain);return json({},201);}
    if(method==='DELETE'&&path==='/domains'){state.domains=state.domains.filter(d=>!data.domains.some(x=>x.domain===d));return json({});}
    if(method==='PATCH'&&path==='/allow_localhost'){state.allowLocalhost=data.allow_localhost;return json(data);}
    if(method==='PUT'&&path==='/webhooks'){state.webhook=data;return json(data);}
    return json({},404);
  };
  return {calls,fetcher,state};
}
const json=(value,status=200)=>new Response(JSON.stringify(value),{status});

test('normalization sorts domains and events and rejects malformed responses',()=>{
  const value=normalizeSettings({domains:[{domain:'https://b'},'https://a','https://a'],allowLocalhost:true,
    webhook:{enabled:0,webhook_url:'u',enabled_events:['y','x'],timeout_seconds:'5'}});
  assert.deepEqual(value,{domains:['https://a','https://b'],allowLocalhost:true,webhook:{enabled:false,webhook_url:'u',enabled_events:['x','y'],timeout_seconds:5}});
  assert.throws(()=>normalizeSettings({domains:[{}],allowLocalhost:true}),/trusted-domain/);
  assert.throws(()=>normalizeSettings({domains:[],allowLocalhost:'yes'}),/allow_localhost/);
});

test('a production-like development snapshot is refused',()=>{
  assert.doesNotThrow(()=>assertDevelopmentInvariants(development));
  assert.throws(()=>assertDevelopmentInvariants({...development,webhook:{...webhook,enabled:true}}),/webhook is enabled/);
  assert.throws(()=>assertDevelopmentInvariants({...development,allowLocalhost:false}),/localhost disabled/);
});

test('the script can only address the development branch',()=>{
  assert.throws(()=>client({branch:PRODUCTION_BRANCH,apiKey:'k',fetcher:fakeNeon({}).fetcher}),/Only the development branch/);
  assert.throws(()=>client({branch:DEVELOPMENT_BRANCH,apiKey:''}),/NEON_API_KEY/);
});

test('restore undoes a reset that copied production settings, then verifies',async()=>{
  const neon=fakeNeon({domains:['https://a.example','https://prod-only.example'],allowLocalhost:false,webhook:{...webhook,enabled:true}});
  const api=client({apiKey:'k',fetcher:neon.fetcher});
  const after=await restore(api,development);
  assert.deepEqual(after,normalizeSettings(development));
  assert.deepEqual(neon.state.domains.sort(),development.domains);
  assert.equal(neon.state.allowLocalhost,true);
  assert.equal(neon.state.webhook.enabled,false);
  for(const call of [['DELETE','/domains'],['POST','/domains'],['PATCH','/allow_localhost'],['PUT','/webhooks']])
    assert.ok(neon.calls.some(c=>c[0]===call[0]&&c[1]===call[1]),call.join(' '));
});

test('Auth recovery outlasts a delayed startup and resumes safely after a partial write',async()=>{
  const neon=fakeNeon({...structuredClone(development),allowLocalhost:false,webhook:{...webhook,enabled:true}});
  const waits=[];
  let partial=false;
  const fetcher=async(url,options)=>{
    if(waits.length<7)return json({},422);
    if(options.method==='PATCH'&&!partial){partial=true;return json({},503);}
    return neon.fetcher(url,options);
  };
  const after=await restoreWhenReady(client({apiKey:'k',fetcher}),development,ms=>waits.push(ms));
  assert.deepEqual(after,normalizeSettings(development));
  assert.deepEqual(waits,Array(8).fill(10000));
  assert.deepEqual(neon.calls.filter(([method])=>method!=='GET'),[['PUT','/webhooks'],['PATCH','/allow_localhost']]);
});

test('Auth recovery stops on persistent unavailability and immediately on a denied request',async()=>{
  for(const [status,expected] of [[422,30],[403,0]]){
    let waits=0;
    const api=client({apiKey:'k',fetcher:async()=>json({},status)});
    await assert.rejects(restoreWhenReady(api,development,()=>{waits++;}),new RegExp('HTTP '+status));
    assert.equal(waits,expected);
  }
});

test('restore writes nothing when development already matches',async()=>{
  const neon=fakeNeon(structuredClone(development));
  await restore(client({apiKey:'k',fetcher:neon.fetcher}),development);
  assert.ok(neon.calls.every(([method])=>method==='GET'));
});

test('restore fails if Neon does not reach the requested settings',async()=>{
  const neon=fakeNeon({domains:[],allowLocalhost:false,webhook});
  const stuck=async(url,options)=>options.method==='PATCH'?json({allow_localhost:false}):neon.fetcher(url,options);
  await assert.rejects(()=>restore(client({apiKey:'k',fetcher:stuck}),{...development,domains:[]}),/did not return/);
});

const flow=fs.readFileSync('.github/workflows/reset-development.yml','utf8');
test('only a fresh confirmed main dispatch may reset, with both release locks held',()=>{
  assert.match(flow,/^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(flow,/\n  (push|pull_request|schedule):|actions: write|gh workflow run/);
  assert.match(flow,/github.ref == 'refs\/heads\/main' && github.run_attempt == 1/);
  assert.match(flow,/environment: pack-one-mobile-release/);
  assert.match(flow,/test "\$CONFIRM" = "reset development"/);
  assert.match(flow,/if: inputs.confirm == 'reset development'/);
  for(const group of ['packone-corpus-mutation','pack1-secure-auth-release'])
    assert.match(flow,new RegExp('group: '+group+'\\n +cancel-in-progress: false'));
  const order=['Resolve the revision production runs','Build all pinned functions','development-runtime.mjs prepare',
    'Snapshot development Auth settings','- name: Reset development from production','Restore development Auth settings',
    'development-runtime.mjs deploy','secure-auth-release-smoke.mjs','tests/release-functions-smoke.mjs',
    'development-runtime.mjs verify','development-auth-settings.mjs verify'].map(name=>flow.indexOf(name));
  assert.ok(order.every(i=>i>0),'every step is present');
  assert.deepEqual([...order].sort((a,b)=>a-b),order);
  assert.match(flow,/branches reset "\$DEVELOPMENT_BRANCH" --parent/);
  assert.equal(flow.match(/branches reset "\$DEVELOPMENT_BRANCH"/g).length,1);
  assert.ok(flow.includes('--parent --preserve-under-name "qa-before-$GITHUB_RUN_ID"'));
  assert.ok(flow.indexOf('branches set-expiration "$backup"')>order.at(-1));
  assert.ok(flow.includes("if: success() && steps.reset.outcome == 'success'"));
  assert.match(flow,/always\(\).*steps.reset.outcome == 'failure'/);
  assert.match(flow,/git merge-base --is-ancestor "\$\{commits\[0\]\}" origin\/main/);
  assert.match(flow,/--expect-deletion-email=false/);
  assert.match(flow,/--expect-launch-recovery=false/);
  assert.match(flow,/--daily /);
});
test('disable inherited recovery before other repairs and reject missing settings',async()=>{
  const neon=fakeNeon({...development,allowLocalhost:false,webhook:{...webhook,enabled:true}});
  await restore(client({apiKey:'k',fetcher:neon.fetcher}),development);
  assert.equal(neon.calls.find(c=>c[0]!=='GET')[1],'/webhooks');
  neon.state.webhook={};
  await assert.rejects(client({apiKey:'k',fetcher:neon.fetcher}).read(),/Incomplete/);
});
import {spawnSync} from 'node:child_process';
import {createHmac} from 'node:crypto';
import {checkBranches,developmentConfig,deployArgs,modes,verifyHealth} from '../scripts/development-runtime.mjs';
const fake={
  PACK1_RATE_LIMIT_SECRET:'x'.repeat(32),PACK1_DELETION_ADMIN_EMAIL:'qa@example.invalid',PACK1_DELETION_ADMIN_PASSWORD:'p'.repeat(16),
  APPLE_TEAM_ID:'TESTTEAM01',APPLE_SIGN_IN_KEY_ID:'TESTSIGN01',APPLE_SIGN_IN_KEY_P8:'BEGIN PRIVATE KEY',APPLE_TOKEN_ENCRYPTION_KEY_V1:'a'.repeat(64),
  PACK1_REMINDER_EMAIL_APPROVED:'1',PACK1_REMINDER_PUSH_APPROVED:'0',PACK1_REMINDER_TOKEN_KEY:'',
  PACK1_REMINDER_RESEND_API_KEY:'re_example',PACK1_REMINDER_RESEND_WEBHOOK_SECRET:'whsec_example',
  PACK1_ACCOUNT_DELETE_RESEND_API_KEY:'re_other',PACK1_EXPO_PUSH_ACCESS_TOKEN:'',
};
const settings=modes();
test('a protected branch, wrong parent or any dependent branch stops preparation',()=>{
  const parent={id:PRODUCTION_BRANCH,default:true},child={id:DEVELOPMENT_BRANCH,parent_id:parent.id};
  checkBranches([parent,child]);
  for(const rows of [[parent],[parent,{...child,protected:true}],[parent,{...child,parent_id:child.id}],[parent,child,{parent_id:child.id}]])
    assert.throws(()=>checkBranches(rows));
});
test('development flags and credentials match the protected release for every service',()=>{
  const source=fs.readFileSync('.github/workflows/secure-auth-release.yml','utf8');
  // Exercise the argument-building loop offline without the CLI or real credentials.
  const loop=source.split('- name: Deploy exact revision to development')[1].split('while IFS=: read -r slug entry; do')[1].split('"$neon" functions deploy')[0];
  assert.ok(loop.startsWith('\n            extra='));
  for(const key of Object.keys(fake))assert.ok(flow.includes(key+': '),key);
  for(const env of [fake,{...fake,PACK1_REMINDER_RESEND_API_KEY:'',PACK1_REMINDER_PUSH_APPROVED:'1',PACK1_REMINDER_TOKEN_KEY:'b'.repeat(64)},
    {...fake,PACK1_REMINDER_EMAIL_APPROVED:'0',PACK1_REMINDER_RESEND_API_KEY:'',PACK1_REMINDER_RESEND_WEBHOOK_SECRET:''}]){
    const config=developmentConfig(env,settings);
    for(const slug of ['draftrunapi','pack1growth','pack1api']){
      const result=spawnSync('bash',['-eu','-c',loop+'\nprintf "%s\\0" "${extra[@]}"'],{encoding:'utf8',env:{...env,slug,connection:'test',
        PACK1_ATTRIBUTION_SECRET:createHmac('sha256',env.PACK1_RATE_LIMIT_SECRET).update('pack-one:platform-attribution:v1').digest('hex'),
        PLAYER_DAILY_SELECTION:settings.daily,PLAYER_DAILY_CONTENT:settings.content,PLAYER_PRACTICE_DIFFICULTY:settings.practice,SPONSORSHIP_DELIVERY:settings.sponsors}});
      assert.equal(result.status,0,result.stderr);
      const args=deployArgs(slug,'bundles',config,'test');
      assert.equal(args[args.indexOf('--branch')+1],DEVELOPMENT_BRANCH);
      assert.deepEqual(args.filter((_,i)=>args[i-1]==='--env').sort(),result.stdout.split('\0').filter((_,i)=>i%2===1).sort());
    }
  }
  assert.throws(()=>deployArgs('unknown','folder',{},'test'));
});
test('incomplete credentials or ambiguous reminder approvals fail before reset',()=>{
  for(const changes of [{APPLE_SIGN_IN_KEY_ID:''},{PACK1_RATE_LIMIT_SECRET:''},{PACK1_REMINDER_PUSH_APPROVED:'yes'},
    {PACK1_REMINDER_PUSH_APPROVED:'1'},{PACK1_REMINDER_RESEND_WEBHOOK_SECRET:''}])
    assert.throws(()=>developmentConfig({...fake,...changes},settings));
});
test('a correct commit cannot conceal a lost setting or production-only delivery',()=>{
  const config=developmentConfig(fake,settings),commit='a'.repeat(40),base={ok:true,release_commit:commit};
  const health={pack1api:base,draftrunapi:{...base,sponsorship_admin_enabled:true,sponsorship_delivery_enabled:settings.sponsors!=='0',
    sponsorship_delivery_mode:settings.sponsors==='1'?'all-platforms':settings.sponsors==='web-only'?'web-only':'off',
    player_daily_selection_enabled:settings.daily==='on',player_daily_content_enabled:settings.content==='on',player_practice_difficulty_mode:settings.practice},
    pack1growth:{...base,account_deletion_enabled:true,verification_sweep_enabled:true,apple_sign_in_configured:true,
      reminder_delivery_ready:true,reminder_push_ready:false,reminder_email_active:true,reminder_push_active:false,
      results_email_ready:false,results_email_enabled:false,deletion_email_configured:false,launch_watcher_recovery_configured:false,
      campaign_link_publish_configured:false,google_play_maintenance_configured:false}};
  verifyHealth(health,commit,settings,config);
  for(const [slug,fields] of Object.entries(health))for(const [name,value] of Object.entries(fields)){
    assert.throws(()=>verifyHealth({...health,[slug]:{...fields,[name]:!value}},commit,settings,config));
  }
});
