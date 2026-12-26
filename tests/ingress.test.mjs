import test from 'node:test';
import assert from 'node:assert/strict';
import {guardIngress} from '../worker/ingress-auth.mjs';
import legacy from '../worker/index.js';
import growth from '../worker/growth-function.js';
import draft from '../worker/draft-run-function.mjs';
import {gateway,gatewaySampleRate,ipNetwork,routeFamily} from '../edge/gateway.mjs';
import {parseRequest,checkBranch,inheritedFunctionSlugs,commandFailure,verifyPreviewDatabase,prepareBoundPreviewBundle} from '../scripts/edge-control.mjs';
import {connectionMatches,boundPreviewOrigin,PREVIEW_DATABASE_HEADER} from '../edge/preview-database-binding.mjs';
import {closedOrigin} from '../edge/closed-origin.mjs';
import {freshDeployment,deployPreviewFunction} from '../scripts/edge-neon-deploy.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ADMIN_API_VERSION} from '../admin-api-contract.mjs';
const key='a'.repeat(64);
const env={MODE:'preview',NEON_BRANCH_ID:'br-isolated-preview',ORIGIN_SECRET:key,PREVIEW_KEY:'b'.repeat(64),QUOTA_KEY:'c'.repeat(64),
  NETWORK_QUOTA:{idFromName(name){assert.match(name,/^[a-f0-9]{64}$/);return name;},get(){return {fetch:async()=>new Response(null,{status:204})};}}};
const req=(path='/growth/v1/session',options={})=>new Request('https://api-preview.packone.pro'+path,{method:'POST',body:'{}',...options,headers:{'content-type':'application/json','x-pack1-preview-key':env.PREVIEW_KEY,'cf-connecting-ip':'192.0.2.1',...options.headers}});

test('a malformed player cookie is ignored instead of failing every request',async()=>{
  const seen=[];
  for(const path of ['/growth/v1/player/session','/draft/v1/runs']) {
    const result=await gateway(req(path,{headers:{cookie:'__Host-pack1_player=%E0%A4%A'}}),env,async url=>{seen.push(String(url));return Response.json({ok:true});});
    assert.equal(result.status,200,path);
  }
  // An unreadable cookie is not a returning player.
  assert.ok(!seen[0].includes('player-session-refresh'));
});
test('preview retains successes and production retains rare slow events with truthful weights',()=>{
  assert.equal(gatewaySampleRate('preview',200),1);
  assert.equal(gatewaySampleRate('preview',503),1);
  assert.equal(gatewaySampleRate('production',200),.1);
  assert.equal(gatewaySampleRate('production',503),1);
  assert.equal(gatewaySampleRate('production',200,{duration_ms:5001}),1);
  assert.equal(gatewaySampleRate('production',200,{quota_ms:1001}),1);
});
test('gateway auth classification trusts only the origin marker on an auth route and never relays it',async()=>{
 const saved=console.log,logs=[];console.log=line=>{try{logs.push(JSON.parse(line));}catch{}};
 try {
  for(const [path,originMarker,expected] of [
   ['/growth/v1/mobile/account/signin','player_auth','player_auth'],
   ['/growth/v1/mobile/account/signin',null,null],
   ['/draft/v1/runs','player_auth',null],
  ]) {
   const result=await gateway(req(path,{headers:{'x-pack1-rate-limit-class':'player_auth'}}),env,async(_url,options)=>{
    assert.equal(options.headers.get('x-pack1-rate-limit-class'),null);
    return Response.json({error:'Limited'},{status:429,headers:originMarker?{'x-pack1-rate-limit-class':originMarker}:{}});
   });
   assert.equal(result.status,429);assert.equal(result.headers.get('x-pack1-rate-limit-class'),null);
   assert.equal(logs.at(-1).rate_limit_class,expected);
  }
 }finally{console.log=saved;}
});

test('all three real handlers block direct URLs before health, preflight or database work',async()=>{
  const prior={required:process.env.PACK1_REQUIRE_INGRESS,secret:process.env.PACK1_INGRESS_SECRET};
  try {
    process.env.PACK1_REQUIRE_INGRESS='1';process.env.PACK1_INGRESS_SECRET=key;
    for(const service of [legacy,growth,draft]) {
      for(const path of ['/health?quick=1','/v1/trophy-import','/v1/admin/report','/v1/session']) {
        for(const method of ['GET','OPTIONS'])assert.equal((await service.fetch(new Request('https://origin.test'+path,{method,headers:{'cf-connecting-ip':'127.0.0.1','x-forwarded-for':'127.0.0.1','x-pack1-ingress-secret':'wrong'}}))).status,403);
      }
      assert.equal((await service.fetch(new Request('https://origin.test/health?quick=1',{headers:{'x-pack1-ingress-secret':key}}))).status,200);
    }
  } finally {
    for(const [name,value] of [['PACK1_REQUIRE_INGRESS',prior.required],['PACK1_INGRESS_SECRET',prior.secret]])if(value===undefined)delete process.env[name];else process.env[name]=value;
  }
  assert.equal(guardIngress(req(),{}),null);
  for(const config of [{PACK1_REQUIRE_INGRESS:'0'},{PACK1_REQUIRE_INGRESS:'1'},{PACK1_INGRESS_SECRET:key}])assert.equal(guardIngress(req(),config).status,503);
});

test('gateway constructs a fixed upstream and strips caller-controlled infrastructure headers',async()=>{
  let calls=0;
  const result=await gateway(req('/growth/v1/session',{headers:{'x-pack1-ingress-secret':'forged','x-forwarded-for':'forged','cookie':'secret','authorization':'Bearer player','origin':'https://packone.pro'}}),env,async(url,options)=>{
    calls++;assert.equal(url,'https://br-isolated-preview-pack1growth.compute.c-5.us-east-2.aws.neon.tech/v1/session');
    assert.equal(options.redirect,'manual');assert.equal(options.headers.get('x-pack1-ingress-secret'),key);
    assert.equal(options.headers.get('authorization'),'Bearer player');
    for(const h of ['cookie','x-forwarded-for','cf-connecting-ip','x-pack1-preview-key'])assert.equal(options.headers.get(h),null);
    assert.equal(options.body,'{}');
    return Response.json({ok:true},{headers:{'set-cookie':'upstream=bad','x-pack1-ingress-secret':key}});
  });
  assert.equal(calls,1);assert.equal(result.status,200);assert.equal(result.headers.get('set-cookie'),null);
  assert.equal(result.headers.get('x-pack1-ingress-secret'),null);assert.equal(result.headers.get('cache-control'),'no-store');
  assert.equal(result.headers.get('access-control-allow-origin'),'https://packone.pro');
  assert.equal(result.headers.get('x-pack1-admin-api-version'),String(ADMIN_API_VERSION));
  assert.match(result.headers.get('access-control-expose-headers')||'',/X-Pack1-Admin-Api-Version/i);
});
test('start timing is relayed only from the protected draft origin in private preview',async()=>{
  const timing=JSON.stringify({v:1,total_ms:80,phases:{selection:60},selector:{}});
  const preview=await gateway(req('/draft/v1/runs',{headers:{'x-pack1-start-timing':'caller-spoof'}}),env,async(_url,options)=>{
    assert.equal(options.headers.get('x-pack1-start-timing'),null);
    return Response.json({ok:true},{headers:{'x-pack1-start-timing':timing}});
  });
  assert.equal(preview.status,200);
  assert.equal(preview.headers.get('x-pack1-start-timing'),timing);
  assert.ok(JSON.parse(preview.headers.get('x-pack1-gateway-timing')).upstream_ms>=0);
  const other=await gateway(req('/growth/v1/session'),env,async()=>Response.json({ok:true},{headers:{'x-pack1-start-timing':timing}}));
  assert.equal(other.headers.get('x-pack1-start-timing'),null);
  const production={...env,MODE:'production',NEON_BRANCH_ID:'br-orange-feather-ayps8kep'};
  const prod=await gateway(new Request('https://api.packone.pro/draft/v1/runs',{method:'POST',headers:{'cf-connecting-ip':'192.0.2.1','content-type':'application/json'},body:'{}'}),production,async()=>Response.json({ok:true},{headers:{'x-pack1-start-timing':timing}}));
  assert.equal(prod.headers.get('x-pack1-start-timing'),null);
  assert.equal(prod.headers.get('x-pack1-gateway-timing'),null);
});
test('successful preview Daily-status GET exposes measured gateway timing without production or other-route changes',async()=>{
 const request=req('/draft/v1/daily-status',{method:'GET',body:undefined,headers:{'x-pack1-gateway-timing':'caller-spoof'}});
 let calls=0;
 const preview=await gateway(request,env,async(_url,options)=>{
   calls++;
   assert.equal(options.method,'GET');
   assert.equal(options.headers.get('x-pack1-gateway-timing'),null,'untrusted caller timing must not reach origin');
   return Response.json({ok:true},{headers:{'x-pack1-gateway-timing':'{"private":"origin-spoof"}'}});
 });
 assert.equal(calls,1);assert.equal(preview.status,200);
 const timing=JSON.parse(preview.headers.get('x-pack1-gateway-timing'));
 assert.deepEqual(Object.keys(timing).sort(),['duration_ms','quota_ms','upstream_ms'].sort());
 for(const value of Object.values(timing))assert.ok(Number.isFinite(value)&&value>=0);
 assert.deepEqual(await preview.json(),{ok:true});
 assert.doesNotMatch(JSON.stringify(timing),/private|spoof|cookie|token/i);

 const other=await gateway(req('/draft/v1/leaderboard',{method:'GET',body:undefined}),env,
   async()=>Response.json({ok:true}));
 assert.equal(other.headers.get('x-pack1-gateway-timing'),null,'unrelated successful GETs remain unchanged');

 const missing=await gateway(req('/draft/v1/daily-status',{method:'GET',body:undefined}),env,
   async()=>Response.json({error:'not_found'},{status:404}));
 assert.equal(missing.status,404);
 assert.equal(missing.headers.get('x-pack1-gateway-timing'),null,'non-5xx failed GETs do not get success timing');

 const production={...env,MODE:'production',NEON_BRANCH_ID:'br-orange-feather-ayps8kep'};
 const prodRequest=new Request('https://api.packone.pro/draft/v1/daily-status',
   {method:'GET',headers:{'cf-connecting-ip':'192.0.2.1'}});
 const prod=await gateway(prodRequest,production,async()=>Response.json({ok:true}));
 assert.equal(prod.status,200);
 assert.equal(prod.headers.get('x-pack1-gateway-timing'),null,'production must not expose preview timing');
});

for(const action of ['reroll','view'])test(action+' timing is restricted to the protected preview path',async()=>{
  const timingHeader=`x-pack1-${action}-timing`;
  const timing=JSON.stringify({v:1,total_ms:200,phases:{selection:180},selector:{}});
  const run='00000000-0000-4000-8000-000000000000';
  const preview=await gateway(req(`/draft/v1/runs/${run}/${action}`,{headers:{[timingHeader]:'caller-spoof'}}),env,async(_url,options)=>{
    assert.equal(options.headers.get(timingHeader),null);
    return Response.json({ok:true},{headers:{[timingHeader]:timing}});
  });
  assert.equal(preview.headers.get(timingHeader),timing);
  assert.ok(JSON.parse(preview.headers.get('x-pack1-gateway-timing')).upstream_ms>=0);
  const other=await gateway(req(`/draft/v1/runs/${run}/pick`),env,async()=>Response.json({ok:true},{headers:{[timingHeader]:timing}}));
  assert.equal(other.headers.get(timingHeader),null);
  const production={...env,MODE:'production',NEON_BRANCH_ID:'br-orange-feather-ayps8kep'};
  const prod=await gateway(new Request(`https://api.packone.pro/draft/v1/runs/${run}/${action}`,{method:'POST',headers:{'cf-connecting-ip':'192.0.2.1','content-type':'application/json'},body:'{}'}),production,async()=>Response.json({ok:true},{headers:{[timingHeader]:timing}}));
  assert.equal(prod.headers.get(timingHeader),null);
  assert.equal(prod.headers.get('x-pack1-gateway-timing'),null);
});

test('production gateway turns Pack One cookies into upstream identity and relays only Pack One cookies',async()=>{
  const prod={MODE:'production',NEON_BRANCH_ID:'br-orange-feather-ayps8kep',QUOTA_KEY:'d'.repeat(64),
    NETWORK_QUOTA:{idFromName:name=>name,get:()=>({fetch:async()=>new Response(null,{status:204})})}};
  const player='p1_00000000-0000-4000-8000-000000000000.'+'x'.repeat(43);
  const account='a'.repeat(43),csrf='b'.repeat(43);
  const request=new Request('https://api.packone.pro/growth/v1/account/link-browser',{
    method:'POST',body:'{}',headers:{
      'content-type':'application/json','cf-connecting-ip':'192.0.2.2','origin':'https://packone.pro',
      cookie:`noise=drop; __Host-pack1_player=${player}; __Host-pack1_account=${account}; __Secure-pack1_csrf=${csrf}`,
      'x-pack1-csrf':csrf,'authorization':'Bearer caller-must-not-win',
    },
  });
  const result=await gateway(request,prod,async(url,options)=>{
    assert.equal(url,'https://br-orange-feather-ayps8kep-pack1growth.compute.c-5.us-east-2.aws.neon.tech/v1/account/link-browser');
    assert.equal(options.headers.get('authorization'),'Bearer '+player);
    assert.equal(options.headers.get('x-pack1-csrf'),csrf);
    assert.doesNotMatch(options.headers.get('cookie'),/noise/);
    assert.match(options.headers.get('cookie'),/__Host-pack1_account=/);
    const headers=new Headers();
    headers.append('set-cookie','__Host-pack1_account='+'c'.repeat(43)+'; Path=/; Secure; HttpOnly; SameSite=Strict');
    headers.append('set-cookie','unrelated=bad; Path=/');
    headers.set('location','https://packone.pro/?auth=google');
    return new Response(null,{status:302,headers});
  });
  assert.equal(result.status,302);
  assert.equal(result.headers.get('location'),'https://packone.pro/?auth=google');
  assert.equal(result.headers.get('access-control-allow-credentials'),'true');
  const set=result.headers.getSetCookie?.()||[result.headers.get('set-cookie')].filter(Boolean);
  assert.ok(set.some(row=>row.startsWith('__Host-pack1_account=')));
  assert.ok(!set.some(row=>row.startsWith('unrelated=')));
  const badBranch=await gateway(new Request('https://api.packone.pro/growth/v1/account/session',{headers:{'cf-connecting-ip':'192.0.2.2'}}),{...prod,NEON_BRANCH_ID:'br-twilight-hill-ayffyd2b'},()=>{throw Error('no');});
  assert.equal(badBranch.status,503);
});


test('campaign publication route is production-only and preserves admin browser proof',async()=>{
  const prod={MODE:'production',NEON_BRANCH_ID:'br-orange-feather-ayps8kep',QUOTA_KEY:'d'.repeat(64),
    NETWORK_QUOTA:{idFromName:name=>name,get:()=>({fetch:async()=>new Response(null,{status:204})})}};
  const account='a'.repeat(43),csrf='b'.repeat(43);
  let forwarded=0;
  const result=await gateway(new Request('https://api.packone.pro/growth/v1/admin/campaign-links/publish',{
    method:'POST',body:'{}',headers:{
      'content-type':'application/json','cf-connecting-ip':'192.0.2.55','origin':'https://packone.pro',
      cookie:`__Host-pack1_account=${account}; __Secure-pack1_csrf=${csrf}`,'x-pack1-csrf':csrf,
    },
  }),prod,async(url,options)=>{
    forwarded++;
    assert.equal(url,'https://br-orange-feather-ayps8kep-pack1growth.compute.c-5.us-east-2.aws.neon.tech/v1/admin/campaign-links/publish');
    assert.match(options.headers.get('cookie'),/__Host-pack1_account=/);
    assert.equal(options.headers.get('x-pack1-csrf'),csrf);
    return Response.json({ok:true});
  });
  assert.equal(result.status,200);
  assert.equal(forwarded,1);
  assert.equal(routeFamily('/growth/v1/admin/campaign-links/publish'),'admin_campaign_publish');
  assert.equal((await gateway(req('/growth/v1/admin/campaign-links/publish'),env,()=>{throw Error('Must not forward');})).status,404);
});

test('gateway rejects disallowed paths, origins, hosts, missing identity and partial config without forwarding',async()=>{
  const noFetch=()=>{throw Error('Must not forward');};
  for(const path of ['/draft/v1/trophy-import','/draft/v1/admin/report','/draft/health','/growth/https://other.test','/growth/v1/%73ession'])
    assert.equal((await gateway(req(path),env,noFetch)).status,404);
  assert.equal((await gateway(req('/growth/v1/session',{headers:{origin:'https://evil.test'}}),env,noFetch)).status,403);
  assert.equal((await gateway(req('/growth/v1/session',{headers:{'x-pack1-preview-key':'wrong'}}),env,noFetch)).status,403);
  assert.equal((await gateway(req('/growth/v1/session',{headers:{'cf-connecting-ip':'','x-forwarded-for':'192.0.2.1'}}),env,noFetch)).status,503);
  assert.equal((await gateway(req(),{...env,ORIGIN_SECRET:''},noFetch)).status,503);
  assert.equal((await gateway(req(),{...env,NEON_BRANCH_ID:'br-orange-feather-ayps8kep'},noFetch)).status,503);
  assert.equal((await gateway(new Request('https://other.test/growth/v1/session'),env,noFetch)).status,404);
  const redir=await gateway(req(),env,async()=>new Response(null,{status:302,headers:{location:'https://evil.test'}}));
  assert.equal(redir.status,502);assert.equal(redir.headers.get('location'),null);
});

test('quota failure, oversized bodies and invalid preflights fail before upstream',async()=>{
  const noFetch=()=>{throw Error('Must not forward');};
  const blocked={...env,NETWORK_QUOTA:{idFromName:x=>x,get:()=>({fetch:async()=>Response.json({error:'Too many requests.'},{status:429,headers:{'retry-after':'60'}})})}};
  const r=await gateway(req(),blocked,noFetch);assert.equal(r.status,429);assert.equal(r.headers.get('retry-after'),'60');
  assert.equal((await gateway(req('/growth/v1/session',{body:'x'.repeat(131073)}),env,noFetch)).status,413);
  for(const [headers,status] of [[{'origin':'https://packone.pro','access-control-request-method':'POST','access-control-request-headers':'content-type,x-pack1-preview-key'},204],
    [{'origin':'https://packone.pro','access-control-request-method':'POST','access-control-request-headers':'x-pack1-ingress-secret'},403]])
    assert.equal((await gateway(req('/growth/v1/session',{method:'OPTIONS',body:undefined,headers}),env,noFetch)).status,status);
});

test('gateway and worker recovery origin/route policy stay aligned',async()=>{
  const prod={MODE:'production',NEON_BRANCH_ID:'br-orange-feather-ayps8kep',QUOTA_KEY:'d'.repeat(64),
    NETWORK_QUOTA:{idFromName:name=>name,get:()=>({fetch:async()=>new Response(null,{status:204})})}};
  for(const origin of ['https://packone.pro','https://api.packone.pro','https://magic.planitnow.us']) {
    for(const path of ['/growth/v1/account/request-password-reset','/growth/v1/account/reset-password']) {
      let forwarded=false;
      const result=await gateway(new Request('https://api.packone.pro'+path,{
        method:'POST',body:'{}',headers:{'content-type':'application/json','cf-connecting-ip':'192.0.2.41',origin},
      }),prod,async()=>{forwarded=true;return Response.json({ok:true});});
      assert.equal(result.status,200);assert.equal(forwarded,true);
      assert.equal(result.headers.get('access-control-allow-origin'),origin);
    }
  }
  let forwarded=false;
  const denied=await gateway(new Request('https://api.packone.pro/growth/v1/account/request-password-reset',{
    method:'POST',body:'{}',headers:{'content-type':'application/json','cf-connecting-ip':'192.0.2.42',origin:'http://localhost:4173'},
  }),prod,async()=>{forwarded=true;return Response.json({ok:true});});
  assert.equal(denied.status,403);assert.equal(forwarded,false);
});

test('strict session quota applies only to new player-session creation',async()=>{
  const kinds=[];
  const prod={MODE:'production',NEON_BRANCH_ID:'br-orange-feather-ayps8kep',QUOTA_KEY:'e'.repeat(64),
    NETWORK_QUOTA:{idFromName:name=>name,get:()=>({fetch:async request=>{kinds.push(new URL(request.url).pathname);return new Response(null,{status:204});}})}};
  const paths=[];
  const upstream=async url=>{paths.push(new URL(url).pathname);return Response.json({ok:true});};
  const headers={'cf-connecting-ip':'192.0.2.44','origin':'https://packone.pro'};
  await gateway(new Request('https://api.packone.pro/growth/v1/account/session',{headers}),prod,upstream);
  await gateway(new Request('https://api.packone.pro/growth/v1/player/session',{method:'POST',headers:{...headers,'content-type':'application/json'},body:'{}'}),prod,upstream);
  const player='p1_00000000-0000-4000-8000-000000000000.'+'x'.repeat(43);
  await gateway(new Request('https://api.packone.pro/growth/v1/player/session',{method:'POST',headers:{...headers,'content-type':'application/json',cookie:'__Host-pack1_player='+player},body:'{}'}),prod,upstream);
  assert.deepEqual(kinds,['/request','/session','/request']);
  assert.deepEqual(paths,['/v1/account/session','/v1/player/session','/internal/player-session-refresh']);
});

test('invalid cookies must pass the session quota before the origin can create a player',async()=>{
  for(const cookie of ['invalid','p1_00000000-0000-4000-8000-000000000000.'+'x'.repeat(43)]) {
    for(const allowed of [true,false]) {
      const kinds=[],paths=[];
      const quotaEnv={...env,NETWORK_QUOTA:{idFromName:x=>x,get:()=>({fetch:async request=>{
        const kind=new URL(request.url).pathname;kinds.push(kind);
        if(kind==='/session-only'&&!allowed)return Response.json({code:'network_rate_limited',scopes:['session']},{status:429,headers:{'retry-after':'600'}});
        return new Response(null,{status:204});
      }})}};
      const result=await gateway(req('/growth/v1/player/session',{headers:{origin:'https://packone.pro',cookie:'__Host-pack1_player='+cookie,
        'x-pack1-session-state':'valid'}}),quotaEnv,async(url,options)=>{
        paths.push(new URL(url).pathname);
        assert.equal(options.headers.get('x-pack1-session-state'),null,'client cannot forge origin proof');
        if(paths.length===1) {
          assert.equal(options.headers.get('authorization'),'Bearer '+cookie);
          return new Response(null,{status:401,headers:{'x-pack1-session-state':'missing'}});
        }
        assert.equal(options.headers.get('authorization'),null);
        assert.equal(kinds.at(-1),'/session-only','quota precedes creation');
        return Response.json({ok:true},{status:201,headers:{'set-cookie':'__Host-pack1_player=replacement; Path=/; Secure; HttpOnly'}});
      });
      assert.deepEqual(kinds,['/request','/session-only']);
      assert.deepEqual(paths,allowed?['/internal/player-session-refresh','/v1/player/session']:['/internal/player-session-refresh']);
      assert.equal(result.status,allowed?201:429);
      assert.equal(result.headers.get('x-pack1-session-state'),null);
      if(!allowed){assert.deepEqual((await result.json()).scopes,['session']);assert.equal(result.headers.get('retry-after'),'600');}
    }
  }
});

test('an unavailable or incompatible refresh endpoint never falls back to identity creation',async()=>{
  for(const status of [401,403,404,429,500,503]) {
    const kinds=[],paths=[];
    const quotaEnv={...env,NETWORK_QUOTA:{idFromName:x=>x,get:()=>({fetch:async request=>{kinds.push(new URL(request.url).pathname);return new Response(null,{status:204});}})}};
    const result=await gateway(req('/growth/v1/player/session',{headers:{cookie:'__Host-pack1_player=invalid'}}),quotaEnv,async url=>{
      paths.push(new URL(url).pathname);return new Response(null,{status});
    });
    assert.equal(result.status,status);
    assert.deepEqual(kinds,['/request']);assert.deepEqual(paths,['/internal/player-session-refresh']);
  }
  let calls=0;
  assert.equal((await gateway(req('/growth/v1/player/session',{headers:{cookie:'__Host-pack1_player=invalid'}}),env,async()=>{calls++;throw Error('timeout');})).status,503);
  assert.equal(calls,1);
});

test('internal refresh cannot create an identity or be reached through the public gateway',async()=>{
  const original=globalThis.fetch;
  try {
    globalThis.fetch=async()=>{throw Error('Read-only invalid-token refresh must not touch the database');};
    for(const token of ['', 'invalid']) {
      const result=await growth.fetch(new Request('https://origin.test/internal/player-session-refresh',{
        method:'POST',headers:{origin:'https://packone.pro',authorization:'Bearer '+token,'content-type':'application/json'},body:'{}',
      }));
      assert.equal(result.status,401);assert.equal(result.headers.get('x-pack1-session-state'),'missing');
      assert.equal(result.headers.get('set-cookie'),null);
    }
  } finally {globalThis.fetch=original;}
  assert.equal((await gateway(req('/growth/internal/player-session-refresh'),env,()=>{throw Error('Must not forward');})).status,404);
});

test('the gateway splits the one joined Set-Cookie a Neon function can emit',async()=>{
  // Neon functions serialize only the last Set-Cookie when several are set, so
  // the worker joins them into one header. Splitting it back apart is the only
  // thing that gets more than one cookie to the browser.
  const prod={MODE:'production',NEON_BRANCH_ID:'br-orange-feather-ayps8kep',QUOTA_KEY:'d'.repeat(64),
    NETWORK_QUOTA:{idFromName:name=>name,get:()=>({fetch:async()=>new Response(null,{status:204})})}};
  const account='__Host-pack1_account='+'a'.repeat(43)+'; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict';
  const csrf='__Secure-pack1_csrf='+'b'.repeat(43)+'; Path=/; Domain=packone.pro; Max-Age=0; Secure; SameSite=Strict';
  const player='__Host-pack1_player=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict';
  const result=await gateway(
    new Request('https://api.packone.pro/growth/v1/account/signout',{method:'POST',
      headers:{'content-type':'application/json',origin:'https://packone.pro','cf-connecting-ip':'192.0.2.77'},body:'{}'}),
    prod,
    async()=>Response.json({ok:true},{headers:{'set-cookie':[account,csrf,player].join(', ')}}),
  );
  const set=result.headers.getSetCookie?.()||[result.headers.get('set-cookie')].filter(Boolean);
  assert.deepEqual(set.map(row=>row.split('=')[0]),
    ['__Host-pack1_account','__Secure-pack1_csrf','__Host-pack1_player']);
  for(const row of set)assert.match(row,/Max-Age=0/,'each cookie keeps its own attributes');
});

test('the gateway restores the parent domain the runtime strips from the CSRF cookie',async()=>{
  // The worker writes Domain=packone.pro and the Neon runtime removes it,
  // because that host does not own the domain. Host-only, the page on
  // packone.pro cannot read the token and every account write is refused.
  const prod={MODE:'production',NEON_BRANCH_ID:'br-orange-feather-ayps8kep',QUOTA_KEY:'d'.repeat(64),
    NETWORK_QUOTA:{idFromName:name=>name,get:()=>({fetch:async()=>new Response(null,{status:204})})}};
  const account='__Host-pack1_account='+'a'.repeat(43)+'; Path=/; Max-Age=604800; Secure; HttpOnly; SameSite=Strict';
  const csrf='__Secure-pack1_csrf='+'b'.repeat(43)+'; Path=/; Max-Age=604800; Secure; SameSite=Strict';
  const result=await gateway(
    new Request('https://api.packone.pro/growth/v1/account/migrate',{method:'POST',
      headers:{'content-type':'application/json',origin:'https://packone.pro','cf-connecting-ip':'192.0.2.79'},body:'{}'}),
    prod,
    async()=>Response.json({ok:true},{headers:{'set-cookie':[account,csrf].join(', ')}}),
  );
  const set=result.headers.getSetCookie?.()||[result.headers.get('set-cookie')].filter(Boolean);
  const relayedCsrf=set.find(row=>row.startsWith('__Secure-pack1_csrf='));
  assert.match(relayedCsrf,/; Domain=packone\.pro/,'the page must be able to read the CSRF token');
  assert.match(relayedCsrf,/Path=\/;/,'Path is preserved alongside the restored Domain');
  assert.match(relayedCsrf,/Max-Age=604800/);
  // A __Host- cookie is invalid with a Domain, so it must be left alone.
  const relayedAccount=set.find(row=>row.startsWith('__Host-pack1_account='));
  assert.doesNotMatch(relayedAccount,/Domain=/i,'__Host- cookies stay host-only');
});

test('a CSRF cookie that already carries a domain is relayed unchanged',async()=>{
  const prod={MODE:'production',NEON_BRANCH_ID:'br-orange-feather-ayps8kep',QUOTA_KEY:'d'.repeat(64),
    NETWORK_QUOTA:{idFromName:name=>name,get:()=>({fetch:async()=>new Response(null,{status:204})})}};
  const csrf='__Secure-pack1_csrf=x; Path=/; Domain=packone.pro; Max-Age=0; Secure; SameSite=Strict';
  const result=await gateway(
    new Request('https://api.packone.pro/growth/v1/account/signout',{method:'POST',
      headers:{'content-type':'application/json',origin:'https://packone.pro','cf-connecting-ip':'192.0.2.80'},body:'{}'}),
    prod,
    async()=>Response.json({ok:true},{headers:{'set-cookie':csrf}}),
  );
  const set=result.headers.getSetCookie?.()||[result.headers.get('set-cookie')].filter(Boolean);
  assert.deepEqual(set,[csrf]);
});

test('splitting a lone upstream cookie is a no-op and still drops foreign ones',async()=>{
  const prod={MODE:'production',NEON_BRANCH_ID:'br-orange-feather-ayps8kep',QUOTA_KEY:'d'.repeat(64),
    NETWORK_QUOTA:{idFromName:name=>name,get:()=>({fetch:async()=>new Response(null,{status:204})})}};
  const one='__Host-pack1_player=p1_x; Path=/; Max-Age=60; Secure; HttpOnly; SameSite=Strict';
  const result=await gateway(
    new Request('https://api.packone.pro/growth/v1/player/session',{method:'POST',
      headers:{'content-type':'application/json',origin:'https://packone.pro','cf-connecting-ip':'192.0.2.78'},body:'{}'}),
    prod,
    async()=>{const headers=new Headers({'content-type':'application/json'});
      headers.append('set-cookie',one);headers.append('set-cookie','tracker=bad; Path=/');
      return new Response('{}',{headers});},
  );
  const set=result.headers.getSetCookie?.()||[result.headers.get('set-cookie')].filter(Boolean);
  assert.deepEqual(set,[one]);
});

test('IPv6 privacy addresses share a /64 quota without merging distinct networks',()=>{
  assert.equal(ipNetwork('2001:db8:1:2::1'),ipNetwork('2001:0db8:0001:0002:1234::9'));
  assert.notEqual(ipNetwork('2001:db8:1:2::1'),ipNetwork('2001:db8:1:3::1'));
  assert.equal(ipNetwork('192.0.2.1'),'192.0.2.1');assert.throws(()=>ipNetwork('forged,192.0.2.1'));
});

test('operations reject arbitrary commands and existing branch targets',()=>{
  for(const operation of ['idle','check-access','deploy-preview','disable-preview','probe-auth-webhook','stage-auth-webhook-probe','run-auth-webhook-probe','cleanup-auth-webhook-probe','probe-email-verification'])assert.equal(parseRequest({operation,reason:'reviewed test'}),operation);
  for(const value of [{operation:'deploy-production',reason:'x'},{operation:'deploy-preview',reason:'x',command:'anything'},{operation:'deploy-preview',reason:''},null])assert.throws(()=>parseRequest(value));
  for(const branch of ['br-orange-feather-ayps8kep','br-twilight-hill-ayffyd2b','main','../../production'])assert.throws(()=>checkBranch(branch));
  checkBranch('br-new-isolated-preview');
});

test('inherited function isolation requires a newly created isolated branch and valid complete inventory',()=>{
  const list=[{slug:'pack1api'},{slug:'historical-helper'}];
  assert.deepEqual(inheritedFunctionSlugs(list,'br-new-preview','true'),['pack1api','historical-helper']);
  assert.deepEqual(inheritedFunctionSlugs({functions:[]},'br-new-preview','true'),[]);
  for(const branch of ['br-orange-feather-ayps8kep','br-twilight-hill-ayffyd2b'])assert.throws(()=>inheritedFunctionSlugs(list,branch,'true'));
  for(const created of ['false',undefined,true])assert.throws(()=>inheritedFunctionSlugs(list,'br-new-preview',created));
  for(const invalid of [null,{},[{slug:'--help'}],[{slug:'../other'}],[{slug:'same'},{slug:'same'}]])assert.throws(()=>inheritedFunctionSlugs(invalid,'br-new-preview','true'));
});

test('closed inherited endpoints deny every method and credential without running historical code',async()=>{
  const commit='a'.repeat(40),handler=closedOrigin(commit);
  assert.throws(()=>closedOrigin('invalid'));
  for(const method of ['GET','POST','OPTIONS','DELETE']) {
    const response=handler.fetch(new Request('https://example.test/admin',{method,headers:{authorization:'Bearer forged','x-pack1-ingress-secret':'a'.repeat(64)}}));
    assert.equal(response.status,403);assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal((await response.json()).release_commit,commit);
  }
});

test('command diagnostics reveal only fixed stages, categories and numeric statuses',()=>{
  const secret='credential-that-must-never-be-logged';
  const message=commandFailure('neon',['functions','list'],{status:1,stderr:`Request failed with status code 403 Authorization: Bearer ${secret}\n::error::injected`});
  assert.match(message,/functions list; exit 1/);assert.match(message,/HTTP 403/);
  assert.ok(!message.includes(secret));assert.ok(!message.includes('::error::'));assert.ok(!message.includes('\n'));
  assert.match(commandFailure('wrangler',['secret','bulk'],{status:1,stderr:'Unknown argument '+secret}),/secret installation; exit 1; category unsupported argument/);
  assert.match(commandFailure('neon',['functions','deploy'],{stderr:secret}),/unclassified/);
});

test('deployment readiness accepts a fresh child version 1 and rejects inherited or failed versions',()=>{
  const now=Date.now();
  const fn=(id,time,status='completed')=>({current_deployment:{id,created_at:new Date(time).toISOString(),status},active_deployment:{id}});
  assert.equal(freshDeployment(fn(1,now),now),true);
  assert.equal(freshDeployment(fn(62,now-86400000),now),false);
  assert.equal(freshDeployment(fn(1,now,'building'),now),false);
  assert.throws(()=>freshDeployment(fn(1,now,'failed'),now));
  assert.equal(freshDeployment({current_deployment:{id:1,status:'completed',created_at:'invalid'}},now),false);
});

test('direct deployment uploads a source ZIP once and verifies fresh metadata without exposing errors',async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'edge-deploy-'));
  try {
    fs.writeFileSync(path.join(directory,'index.mjs'),'export default {fetch(){return new Response("closed",{status:403})}};');
    const requests=[];
    await deployPreviewFunction({branch:'br-new-preview',slug:'closed',directory,apiKey:'test-credential',fetcher:async(url,options)=>{
      requests.push({url,method:options.method||'GET'});
      if(options.method==='POST') {
        assert.equal(options.headers.authorization,'Bearer test-credential');
        const bytes=new Uint8Array(await options.body.get('zip').arrayBuffer());assert.deepEqual([...bytes.slice(0,2)],[80,75]);
        assert.equal(options.body.get('runtime'),'nodejs24');return new Response('{}',{status:201});
      }
      return Response.json({function:{current_deployment:{id:1,created_at:new Date().toISOString(),status:'completed'},active_deployment:{id:1}}});
    }});
    assert.deepEqual(requests.map(r=>r.method),['POST','GET']);
    let attempts=0;
    await assert.rejects(deployPreviewFunction({branch:'br-new-preview',slug:'closed',directory,apiKey:'secret',fetcher:async()=>{attempts++;return new Response('secret provider body',{status:403});}}),/^Error: Neon control deployment HTTP 403\.$/);
    assert.equal(attempts,1);
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
});

test('preview DB pin accepts only the exact verified endpoint, role and pack1 database',async()=>{
  const host='ep-isolated.c-5.us-east-2.aws.neon.tech';
  const connection='postgresql://pack1_owner:fixture@'+host+'/pack1?sslmode=require';
  const branch='br-new-preview',now=Date.now();
  const fetcher=async url=>Response.json(url.endsWith('/endpoints')?{endpoints:[{branch_id:branch,type:'read_write',host}]}:
    {branch:{id:branch,parent_id:'br-orange-feather-ayps8kep',expires_at:new Date(now+60000).toISOString()}});
  const args={branch,created:'true',connection,apiKey:'fixture',fetcher,now:()=>now};
  assert.deepEqual(await verifyPreviewDatabase(args),{host});
  for(const wrong of [connection.replace(host,'ep-parent.c-5.us-east-2.aws.neon.tech'),connection.replace('/pack1?','/neondb?'),connection.replace('pack1_owner','other'),connection+'&options=endpoint%3Dparent']){
    await assert.rejects(()=>verifyPreviewDatabase({...args,connection:wrong}),/Neon control/);
  }
  await assert.rejects(()=>verifyPreviewDatabase({...args,branch:'br-orange-feather-ayps8kep'}),/isolated preview branch/);
  await assert.rejects(()=>verifyPreviewDatabase({...args,created:'false'}),/fresh preview/);
  assert.equal(connectionMatches(connection,host),true);
  assert.equal(connectionMatches(connection+'&sslmode=disable',host),false);
});

test('preview origin does not import or call app when runtime binding is wrong',async()=>{
  const host='ep-isolated.c-5.us-east-2.aws.neon.tech';
  const good='postgresql://pack1_owner:fixture@'+host+'/pack1?sslmode=require';
  const env={DATABASE_URL:good.replace(host,'ep-parent.c-5.us-east-2.aws.neon.tech')};
  let imports=0,calls=0;
  const app=boundPreviewOrigin({host,env,load:async()=>{imports++;return {default:{async fetch(r){calls++;return Response.json({ok:true},{status:r.headers.has('x-pack1-ingress-secret')?200:403});}}};}});
  const health=new Request('https://preview.example/health?quick=1',{headers:{'x-pack1-ingress-secret':'fixture'}});
  assert.equal((await app.fetch(health)).status,503);
  assert.equal(imports,0);assert.equal(calls,0);
  env.DATABASE_URL=good;
  const unauthed=await app.fetch(new Request('https://preview.example/health?quick=1'));
  assert.equal(unauthed.status,403);assert.equal(unauthed.headers.get(PREVIEW_DATABASE_HEADER),null);
  const verified=await app.fetch(health);
  assert.equal(verified.status,200);assert.equal(verified.headers.get(PREVIEW_DATABASE_HEADER),'1');
  assert.equal(imports,1);assert.equal(calls,2);
  env.DATABASE_URL=good.replace('/pack1?','/neondb?');
  assert.equal((await app.fetch(health)).status,503);assert.equal(calls,2);
});

test('preview-only wrapper preserves original built bundle bytes and binds both deployment workflows',()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'pack1-preview-pin-'));
  try{
    const source=path.join(temp,'source'),destination=path.join(temp,'destination'),host='ep-isolated.c-5.us-east-2.aws.neon.tech';
    fs.mkdirSync(source);fs.writeFileSync(path.join(source,'index.mjs'),'export default {fetch(){return new Response("fixture")}};');
    prepareBoundPreviewBundle({source,destination,host});
    assert.deepEqual(fs.readFileSync(path.join(destination,'app.mjs')),fs.readFileSync(path.join(source,'index.mjs')));
    const entry=fs.readFileSync(path.join(destination,'index.mjs'),'utf8');
    assert.ok(entry.includes(JSON.stringify(host)));assert.ok(entry.includes("import('./app.mjs')"));
    for(const [file,step] of [['.github/workflows/edge-preview.yml','Deploy protected origins and private gateway'],['.github/workflows/launch-distributed-preview.yml','Deploy isolated Functions and private gateway'],['.github/workflows/launch-load.yml','Deploy isolated Functions and private gateway']]){
      const block=fs.readFileSync(file,'utf8').split('- name: '+step)[1]?.split('run: node scripts/edge-control.mjs deploy')[0];
      assert.ok(block?.includes('DATABASE_URL: ${{ steps.neon.outputs.db_url }}'));
    }
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
});


test('both isolated capacity workflows retain the disposable-only atomic Lab replay',()=>{
  for(const file of ['.github/workflows/launch-load.yml','.github/workflows/launch-distributed-preview.yml']){
    const block=fs.readFileSync(file,'utf8').split('- name: Prepare isolated schema and exact revision')[1]?.split('- name: Prepare accounts, entitlements, score history and query plans')[0];
    assert.ok(block?.includes('Fresh isolated branch required'));
    assert.ok(block.includes('if [[ "$migration" == migrations/0085_pack_one_lab.sql ]]; then'));
    assert.ok(block.includes('--single-transaction'));
    assert.ok(block.includes('-f scripts/ci-lab-replay-prelude.sql -f "$migration"'));
    assert.ok(block.indexOf('Fresh isolated branch required')<block.indexOf('--single-transaction'));
    assert.ok(block.indexOf('-f scripts/ci-lab-replay-prelude.sql')<block.indexOf('node scripts/verify-neon-schema.mjs'));
  }
});
