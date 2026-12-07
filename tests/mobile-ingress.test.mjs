import test from 'node:test';
import assert from 'node:assert/strict';
import {gateway} from '../edge/gateway.mjs';
import {requestAttribution} from '../worker/platform-attribution.mjs';

const token='p1_123e4567-e89b-12d3-a456-426614174000.'+'A'.repeat(43);
const account='B'.repeat(43);
const env=()=>({
  MODE:'production',
  NEON_BRANCH_ID:'br-orange-feather-ayps8kep',
  QUOTA_KEY:'e'.repeat(64),
  NETWORK_QUOTA:{idFromName:name=>name,get:()=>({fetch:async()=>new Response(null,{status:204})})},
});
const headers=extra=>({'cf-connecting-ip':'192.0.2.44',...extra});

test('native guest bridge rejects malformed tokens before upstream',async()=>{
  const request=new Request('https://api.packone.pro/draft/v1/runs',{method:'POST',headers:headers({'content-type':'application/json','x-pack1-mobile-session':'bad'}),body:'{}'});
  const response=await gateway(request,env(),async()=>{throw Error('must not reach upstream')});
  assert.equal(response.status,401);
});

test('native guest bridge cannot reach account routes',async()=>{
  const request=new Request('https://api.packone.pro/growth/v1/account/session',{headers:headers({'x-pack1-mobile-session':token})});
  const response=await gateway(request,env(),async()=>{throw Error('must not reach upstream')});
  assert.equal(response.status,403);
});

test('native guest bridge maps signed player token only on Draft Run player routes',async()=>{
  let authorization=null;
  const request=new Request('https://api.packone.pro/draft/v1/runs',{method:'POST',headers:headers({'content-type':'application/json','x-pack1-mobile-session':token}),body:'{}'});
  const response=await gateway(request,env(),async(_url,options)=>{
    authorization=new Headers(options.headers).get('authorization');
    return Response.json({ok:true});
  });
  assert.equal(response.status,200);
  assert.equal(authorization,'Bearer '+token);
});


test('native account bridge requires shaped account tokens and exact mobile routes',async()=>{
  const noFetch=async()=>{throw Error('must not reach upstream')};
  const malformed=new Request('https://api.packone.pro/draft/v1/runs',{
    method:'POST',
    headers:headers({'content-type':'application/json','x-pack1-mobile-session':token,'x-pack1-mobile-account':'bad'}),
    body:'{}',
  });
  assert.equal((await gateway(malformed,env(),noFetch)).status,401);

  const browserRoute=new Request('https://api.packone.pro/growth/v1/account/session',{
    headers:headers({'x-pack1-mobile-session':token,'x-pack1-mobile-account':account}),
  });
  assert.equal((await gateway(browserRoute,env(),noFetch)).status,403);

  let forwarded=null;
  const mobileRoute=new Request('https://api.packone.pro/growth/v1/mobile/account/session',{
    headers:headers({'x-pack1-mobile-session':token,'x-pack1-mobile-account':account}),
  });
  const response=await gateway(mobileRoute,env(),async(url,options)=>{
    forwarded={url,authorization:new Headers(options.headers).get('authorization'),account:new Headers(options.headers).get('x-pack1-mobile-account')};
    return Response.json({ok:true});
  });
  assert.equal(response.status,200);
  assert.match(forwarded.url,/pack1growth.*\/v1\/mobile\/account\/session$/);
  assert.equal(forwarded.authorization,'Bearer '+token);
  assert.equal(forwarded.account,account);
});

test('native player surfaces are limited to linked mobile profile aliases',async()=>{
  let forwarded=null;
  const mobileProfile=new Request('https://api.packone.pro/growth/v1/mobile/profile/me',{
    headers:headers({'x-pack1-mobile-session':token,'x-pack1-mobile-account':account}),
  });
  const response=await gateway(mobileProfile,env(),async(url,options)=>{
    forwarded={
      url,
      authorization:new Headers(options.headers).get('authorization'),
      account:new Headers(options.headers).get('x-pack1-mobile-account'),
    };
    return Response.json({ok:true});
  });
  assert.equal(response.status,200);
  assert.match(forwarded.url,/pack1growth.*\/v1\/mobile\/profile\/me$/);
  assert.equal(forwarded.authorization,'Bearer '+token);
  assert.equal(forwarded.account,account);

  const browserProfile=new Request('https://api.packone.pro/growth/v1/profile/me',{
    headers:headers({'x-pack1-mobile-session':token,'x-pack1-mobile-account':account}),
  });
  const blocked=await gateway(browserProfile,env(),async()=>{throw Error('must not reach upstream')});
  assert.equal(blocked.status,403);
});

test('native public profile aliases are readable without exposing browser profile routes',async()=>{
  const profileKey='0123456789abcdef';
  for(const accountHeader of [null,account]) {
    let forwarded=null;
    const request=new Request('https://api.packone.pro/growth/v1/mobile/profile/'+profileKey,{
      headers:headers({
        'x-pack1-mobile-session':token,
        ...(accountHeader?{'x-pack1-mobile-account':accountHeader}:{}),
      }),
    });
    const response=await gateway(request,env(),async(url,options)=>{
      forwarded={url,authorization:new Headers(options.headers).get('authorization')};
      return Response.json({player:{profile_key:profileKey}});
    });
    assert.equal(response.status,200);
    assert.ok(forwarded.url.endsWith('/v1/mobile/profile/'+profileKey));
    assert.equal(forwarded.authorization,'Bearer '+token);
  }

  const blocked=new Request('https://api.packone.pro/growth/v1/profile/'+profileKey,{
    headers:headers({'x-pack1-mobile-session':token}),
  });
  assert.equal((await gateway(blocked,env(),async()=>{throw Error('must not reach upstream')})).status,403);
});

test('native account parity routes stay inside the mobile bridge',async()=>{
  for(const path of [
    '/growth/v1/mobile/account/request-password-reset',
    '/growth/v1/mobile/account/send-verification-email',
    '/growth/v1/mobile/account/reset-password',
  ]) {
    let forwarded=null;
    const request=new Request('https://api.packone.pro'+path,{
      method:'POST',
      headers:headers({'content-type':'application/json','x-pack1-mobile-session':token}),
      body:JSON.stringify(path.endsWith('/reset-password')
        ? {token:'r'.repeat(32),newPassword:'new-password'}
        : {email:'qa@example.invalid'}),
    });
    const response=await gateway(request,env(),async(url,options)=>{
      forwarded={url,player:new Headers(options.headers).get('authorization')};
      return Response.json({ok:true});
    });
    assert.equal(response.status,200,path);
    assert.ok(forwarded.url.includes('/v1/mobile/account/'));
    assert.equal(forwarded.player,'Bearer '+token);
  }

  for(const [path,method,body] of [
    ['/growth/v1/mobile/profile','PATCH',{displayName:'Native Player'}],
    ['/growth/v1/mobile/account/link','POST',{validateDailyRunId:'123e4567-e89b-12d3-a456-426614174000'}],
    ['/growth/v1/mobile/account/password-change','POST',{currentPassword:'old-password',newPassword:'new-password'}],
  ]) {
    let forwarded=null;
    const request=new Request('https://api.packone.pro'+path,{
      method,
      headers:headers({
        'content-type':'application/json',
        'x-pack1-mobile-session':token,
        'x-pack1-mobile-account':account,
      }),
      body:JSON.stringify(body),
    });
    const response=await gateway(request,env(),async(url,options)=>{
      forwarded={url,player:new Headers(options.headers).get('authorization'),account:new Headers(options.headers).get('x-pack1-mobile-account')};
      return Response.json({ok:true});
    });
    assert.equal(response.status,200,path);
    assert.equal(forwarded.player,'Bearer '+token);
    assert.equal(forwarded.account,account);
  }

  const browserProfile=new Request('https://api.packone.pro/growth/v1/profile',{
    method:'PATCH',
    headers:headers({
      'content-type':'application/json',
      'x-pack1-mobile-session':token,
      'x-pack1-mobile-account':account,
    }),
    body:JSON.stringify({displayName:'Nope'}),
  });
  assert.equal((await gateway(browserProfile,env(),async()=>{throw Error('must not reach upstream')})).status,403);
});

test('native shared-run bridge accepts only modern 24-character shares',async()=>{
  const shareId='a'.repeat(24);
  for(const accountHeader of [null,account]) {
    let forwarded=null;
    const request=new Request('https://api.packone.pro/draft/v1/shared-runs/'+shareId,{
      headers:headers({
        'x-pack1-mobile-session':token,
        ...(accountHeader?{'x-pack1-mobile-account':accountHeader}:{}),
      }),
    });
    const response=await gateway(request,env(),async(url,options)=>{
      const h=new Headers(options.headers);
      forwarded={url,player:h.get('authorization'),account:h.get('x-pack1-mobile-account')};
      return Response.json({id:shareId,name:'A friend',score:88,environment:'mixed',run_length:8,scores:[]});
    });
    assert.equal(response.status,200);
    assert.ok(forwarded.url.endsWith('/v1/shared-runs/'+shareId));
    assert.equal(forwarded.player,'Bearer '+token);
    assert.equal(forwarded.account,accountHeader);
  }

  const legacy='b'.repeat(12);
  const blocked=new Request('https://api.packone.pro/draft/v1/challenges/'+legacy,{
    headers:headers({'x-pack1-mobile-session':token}),
  });
  assert.equal(
    (await gateway(blocked,env(),async()=>{throw Error('must not reach upstream')})).status,
    404,
    'legacy 12-character challenge IDs belong to the legacy service, not Draft Run',
  );
});

test('practice idempotency is only forwarded to Draft Run creation',async()=>{
  const key='practice_'+('k'.repeat(32));
  let forwarded=null;
  const start=new Request('https://api.packone.pro/draft/v1/runs',{
    method:'POST',
    headers:headers({
      'content-type':'application/json',
      'x-pack1-mobile-session':token,
      'x-pack1-mobile-account':account,
      'x-idempotency-key':key,
    }),
    body:'{}',
  });
  const response=await gateway(start,env(),async(_url,options)=>{
    forwarded=new Headers(options.headers).get('x-idempotency-key');
    return Response.json({ok:true});
  });
  assert.equal(response.status,200);
  assert.equal(forwarded,key);

  const invalid=new Request('https://api.packone.pro/draft/v1/runs',{
    method:'POST',
    headers:headers({
      'content-type':'application/json',
      'x-pack1-mobile-session':token,
      'x-pack1-mobile-account':account,
      'x-idempotency-key':'bad key',
    }),
    body:'{}',
  });
  assert.equal((await gateway(invalid,env(),async()=>{throw Error('must not reach upstream')})).status,400);

  const wrongRoute=new Request('https://api.packone.pro/draft/v1/capabilities',{
    headers:headers({
      'x-pack1-mobile-session':token,
      'x-pack1-mobile-account':account,
      'x-idempotency-key':key,
    }),
  });
  assert.equal((await gateway(wrongRoute,env(),async()=>{throw Error('must not reach upstream')})).status,403);
});

test('native Google callback only permits the Pack One account deep link',async()=>{
  const callback=new Request('https://api.packone.pro/growth/v1/mobile/account/google/callback?flow='+'f'.repeat(43),{
    headers:headers({}),
  });
  const accepted=await gateway(callback,env(),async()=>new Response(null,{
    status:302,
    headers:{location:'packone://account?googleHandoff='+'h'.repeat(43)},
  }));
  assert.equal(accepted.status,302);
  assert.equal(accepted.headers.get('location'),'packone://account?googleHandoff='+'h'.repeat(43));

  const rejected=await gateway(callback,env(),async()=>new Response(null,{
    status:302,
    headers:{location:'packone://evil?googleHandoff='+'h'.repeat(43)},
  }));
  assert.equal(rejected.status,502);
  assert.equal(rejected.headers.get('location'),null);
});


test('Apple form callback is forwarded without JSON coercion and may return the account deep link',async()=>{
  const payload=new URLSearchParams({
    state:'s'.repeat(43),
    code:'apple-code',
    id_token:'apple-id-token',
  }).toString();
  let seen=null;
  const callback=new Request('https://api.packone.pro/growth/v1/account/apple/callback',{
    method:'POST',
    headers:headers({'content-type':'application/x-www-form-urlencoded',origin:'https://appleid.apple.com'}),
    body:payload,
  });
  const accepted=await gateway(callback,env(),async(url,options)=>{
    seen={
      url,
      body:options.body,
      contentType:new Headers(options.headers).get('content-type'),
    };
    return new Response(null,{
      status:302,
      headers:{location:'packone://account?appleHandoff='+'h'.repeat(43)},
    });
  });
  assert.equal(accepted.status,302);
  assert.equal(accepted.headers.get('location'),'packone://account?appleHandoff='+'h'.repeat(43));
  assert.match(seen.url,/pack1growth.*\/v1\/account\/apple\/callback$/);
  assert.equal(seen.body,payload);
  assert.equal(seen.contentType,'application/x-www-form-urlencoded');
});


test('mobile Apple deletion re-auth routes require and forward both mobile identities',async()=>{
  for(const path of [
    '/growth/v1/mobile/account/delete/apple/start',
    '/growth/v1/mobile/account/delete/apple/finish',
  ]) {
    let forwarded=null;
    const request=new Request('https://api.packone.pro'+path,{
      method:'POST',
      headers:headers({
        'content-type':'application/json',
        'x-pack1-mobile-session':token,
        'x-pack1-mobile-account':account,
      }),
      body:JSON.stringify(path.endsWith('/start')
        ? {confirm:true}
        : {confirm:true,handoffToken:'h'.repeat(43)}),
    });
    const response=await gateway(request,env(),async(url,options)=>{
      forwarded={
        url,
        player:new Headers(options.headers).get('authorization'),
        account:new Headers(options.headers).get('x-pack1-mobile-account'),
      };
      return Response.json({ok:true});
    });
    assert.equal(response.status,200,path);
    assert.match(forwarded.url,/pack1growth.*\/v1\/mobile\/account\/delete\/apple\/(?:start|finish)$/);
    assert.equal(forwarded.player,'Bearer '+token);
    assert.equal(forwarded.account,account);
  }
});


test('native leaderboard and public-identity actions match the gateway credential contract',async()=>{
  const profileKey='0123456789abcdef';
  const cases=[
    {
      path:'/draft/v1/leaderboard?period=daily&environment=mixed',
      method:'GET',
      headers:{'x-pack1-mobile-session':token},
      body:undefined,
    },
    {
      path:'/growth/v1/mobile/profile/'+profileKey+'/report',
      method:'POST',
      headers:{'content-type':'application/json','x-pack1-mobile-session':token,'x-pack1-mobile-account':account},
      body:JSON.stringify({reason:'other'}),
    },
    {
      path:'/growth/v1/mobile/profile/'+profileKey+'/block',
      method:'POST',
      headers:{'content-type':'application/json','x-pack1-mobile-session':token,'x-pack1-mobile-account':account},
      body:'{}',
    },
    {
      path:'/growth/v1/mobile/profile/'+profileKey+'/block',
      method:'DELETE',
      headers:{'x-pack1-mobile-session':token,'x-pack1-mobile-account':account},
      body:undefined,
    },
  ];
  for(const item of cases) {
    let forwarded=null;
    const response=await gateway(new Request('https://api.packone.pro'+item.path,{
      method:item.method,
      headers:headers(item.headers),
      ...(item.body===undefined?{}:{body:item.body}),
    }),env(),async(url,options)=>{
      const h=new Headers(options.headers);
      forwarded={url,authorization:h.get('authorization'),account:h.get('x-pack1-mobile-account')};
      return Response.json({ok:true});
    });
    assert.equal(response.status,200,item.path);
    assert.equal(forwarded.authorization,'Bearer '+token,item.path);
    if(item.headers['x-pack1-mobile-account'])assert.equal(forwarded.account,account,item.path);
  }
});

test('profile block DELETE preflight advertises the method the gateway permits',async()=>{
  const profileKey='0123456789abcdef';
  const response=await gateway(new Request('https://api.packone.pro/growth/v1/profile/'+profileKey+'/block',{
    method:'OPTIONS',
    headers:headers({
      origin:'https://packone.pro',
      'access-control-request-method':'DELETE',
      'access-control-request-headers':'content-type',
    }),
  }),env(),async()=>{throw Error('preflight must not reach upstream')});
  assert.equal(response.status,204);
  assert.match(response.headers.get('access-control-allow-methods')||'',/(?:^|,)DELETE(?:,|$)/);
});

test('native analytics allows exact paired or guest POST events without browser cookie identity',async()=>{
  const payload={events:[{name:'membership_offer_viewed',props:{context:'ios'}},{name:'daily_share_arrival',props:{context:'ios',source:'result_share'}}]};
  for(const accountToken of [undefined,account]) {
    let forwarded;
    const response=await gateway(new Request('https://api.packone.pro/growth/v1/events',{
      method:'POST',headers:headers({
        'content-type':'application/json','x-pack1-mobile-session':token,
        ...(accountToken?{'x-pack1-mobile-account':accountToken}:{}),
        cookie:'__Host-pack1_player='+token+'; __Host-pack1_account='+'C'.repeat(43),
      }),
      body:JSON.stringify(payload),
    }),env(),async(url,options)=>{
      forwarded={url,headers:new Headers(options.headers),body:JSON.parse(options.body)};
      return Response.json({ok:true});
    });
    assert.equal(response.status,200);
    assert.match(forwarded.url,/pack1growth.*\/v1\/events$/);
    assert.equal(forwarded.headers.get('authorization'),'Bearer '+token);
    assert.equal(forwarded.headers.get('x-pack1-mobile-account'),accountToken||null);
    assert.equal(forwarded.headers.get('cookie'),null,'never mix native event identity with browser cookies');
    assert.deepEqual(forwarded.body,payload);
  }
  const noFetch=async()=>{throw Error('must not reach upstream')};
  for(const item of [
    {method:'GET',path:'/growth/v1/events',player:token,account,status:404},
    {method:'POST',path:'/growth/v1/events',player:token,account:'malformed',status:401},
    {method:'POST',path:'/growth/v1/events',account,status:401},
    {method:'POST',path:'/growth/v1/profile-lookup',player:token,account,status:403},
  ]) {
    const r=await gateway(new Request('https://api.packone.pro'+item.path,{
      method:item.method,headers:headers({
        ...(item.player?{'x-pack1-mobile-session':item.player}:{}),
        ...(item.account?{'x-pack1-mobile-account':item.account}:{}),
        ...(item.method==='POST'?{'content-type':'application/json'}:{}),
      }),...(item.method==='POST'?{body:JSON.stringify(payload)}:{}),
    }),env(),noFetch);
    assert.equal(r.status,item.status,item.method+' '+item.path);
  }
});

test('gateway derives attribution from selected player transport and strips forged internal platform headers',async()=>{
  const secret='a'.repeat(64);
  const cases=[
    [{cookie:'__Host-pack1_player='+token,origin:'https://packone.pro','x-pack1-client-platform':'ios'},'web'],
    [{'x-pack1-mobile-session':token,'x-pack1-client-platform':'ios'},'ios'],
    [{'x-pack1-mobile-session':token,'x-pack1-client-platform':'android'},'android'],
    [{'x-pack1-mobile-session':token},'native_unknown'],
    [{'x-pack1-mobile-session':token,'x-pack1-client-platform':'desktop'},'native_unknown'],
    [{'x-pack1-mobile-session':token,origin:'https://packone.pro','x-pack1-client-platform':'ios'},'unknown'],
    [{cookie:'__Host-pack1_player='+token,'x-pack1-mobile-session':token,'x-pack1-client-platform':'android'},'web'],
    [{'x-pack1-client-platform':'ios'},'unknown'],
  ];
  for(const [extra,expected] of cases) {
    const request=new Request('https://api.packone.pro/draft/v1/runs',{method:'POST',body:'{}',
      headers:headers({'content-type':'application/json','x-pack1-attribution-platform':'android',...extra})});
    const response=await gateway(request,{...env(),ORIGIN_SECRET:secret},async(_url,options)=>{
      const h=new Headers(options.headers);
      assert.equal(h.get('x-pack1-attribution-platform'),expected);
      assert.equal(h.get('x-pack1-client-platform'),null);
      return Response.json({ok:true});
    });
    assert.equal(response.status,200,expected);
    assert.equal(response.headers.get('x-pack1-attribution-platform'),null);
  }
});

test('membership-event ingress uses native event identity precedence and bounds the OS',async()=>{
  for(const [extra,expected] of [
    [{cookie:'__Host-pack1_player='+token,origin:'https://packone.pro'},'web'],
    [{cookie:'__Host-pack1_player='+token,'x-pack1-mobile-session':token,'x-pack1-client-platform':'ios'},'ios'],
    [{'x-pack1-mobile-session':token},'native_unknown'],
  ]){
    const r=await gateway(new Request('https://api.packone.pro/growth/v1/events',{method:'POST',body:JSON.stringify({name:'membership_offer_viewed'}),
      headers:headers({'content-type':'application/json','x-pack1-attribution-platform':'android',...extra})}),{...env(),ORIGIN_SECRET:'a'.repeat(64)},async(_url,init)=>{
      assert.equal(new Headers(init.headers).get('x-pack1-attribution-platform'),expected);
      return Response.json({ok:true});
    });
    assert.equal(r.status,200);
  }
});

test('production gateway proves platform without closing existing direct origin access',async()=>{
  const proof='a'.repeat(64), productionEnv={...env(),PACK1_ATTRIBUTION_SECRET:proof};
  const cases=[
    {path:'/draft/v1/runs',credential:{origin:'https://packone.pro',cookie:'__Host-pack1_player='+token},platform:'web',nativeTransport:false},
    {path:'/draft/v1/runs',credential:{'x-pack1-mobile-session':token},platform:'unknown',nativeTransport:true},
    {path:'/draft/v1/runs',credential:{'x-pack1-mobile-session':token,'x-pack1-client-platform':'android'},platform:'android',nativeTransport:true},
    {path:'/growth/v1/events',credential:{'x-pack1-mobile-session':token,'x-pack1-client-platform':'ios'},platform:'ios',nativeTransport:true},
  ];
  for(const {path,credential,platform,nativeTransport} of cases){
    const incoming=new Request('https://api.packone.pro'+path,{method:'POST',headers:headers({
      'content-type':'application/json','x-pack1-attribution-proof':'b'.repeat(64),
      'x-pack1-attribution-platform':'android',...credential,
    }),body:'{}'});
    const response=await gateway(incoming,productionEnv,async(url,options)=>{
      const upstream=new Request(url,options);
      assert.equal(upstream.headers.get('x-pack1-attribution-proof'),proof);
      assert.equal(upstream.headers.get('x-pack1-ingress-secret'),null);
      assert.deepEqual(requestAttribution(upstream,productionEnv),{platform,nativeTransport});
      return Response.json({ok:true});
    });
    assert.equal(response.status,200);
    assert.equal(response.headers.get('x-pack1-attribution-proof'),null);
  }
});

test('Custom Practice count and search reach Draft Run from web and native',async()=>{
  const routes=[
    {method:'POST',path:'/draft/v1/practice-filters/count',body:'{"setIds":["hob"],"filters":{"difficulty":["hard"]}}'},
    {method:'GET',path:'/draft/v1/practice-filters/values?kind=card&environment=mixed&setIds=hob&q=gand'},
  ];
  const credentials=[
    {origin:'https://packone.pro',cookie:'__Host-pack1_player='+token},
    {'x-pack1-mobile-session':token},
    {'x-pack1-mobile-session':token,'x-pack1-mobile-account':account},
  ];
  for(const route of routes)for(const credential of credentials) {
    let forwarded=null;
    const request=new Request('https://api.packone.pro'+route.path,{method:route.method,
      headers:headers({...(route.body?{'content-type':'application/json'}:{}),...credential}),...(route.body?{body:route.body}:{})});
    const response=await gateway(request,env(),async url=>{forwarded=url;return Response.json({ok:true});});
    assert.equal(response.status,200,route.path);
    assert.equal(new URL(forwarded).pathname+new URL(forwarded).search,route.path.replace('/draft',''));
  }
  // Only the documented method is open on each route.
  for(const [method,path] of [['GET','/draft/v1/practice-filters/count'],['POST','/draft/v1/practice-filters/values']]) {
    const response=await gateway(new Request('https://api.packone.pro'+path,{method,headers:headers({'content-type':'application/json'}),...(method==='POST'?{body:'{}'}:{})}),env(),async()=>{throw new Error('must not reach upstream');});
    assert.equal(response.status,404);
  }
});
