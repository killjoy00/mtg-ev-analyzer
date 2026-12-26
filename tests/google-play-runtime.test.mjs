import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,verify,createPublicKey} from 'node:crypto';
import {createGooglePlayRuntime,createGooglePlayAccessTokenSource} from '../worker/google-play-runtime-config.mjs';
import {readGooglePlayNotification} from '../worker/google-play-rtdn.mjs';
import {handleGooglePlaySubscriptions,googlePlayMobileStatus,runGooglePlayMaintenance} from '../worker/google-play-routes.mjs';
import {accountCapabilities} from '../worker/capabilities.mjs';
import {readJson} from '../worker/request-json.mjs';
import {googlePlayTokenFingerprint} from '../worker/google-play-subscriptions.mjs';
import {gateway,routeFamily} from '../edge/gateway.mjs';

const account='00000000-0000-4000-8000-000000000001',player='00000000-0000-4000-8000-000000000002';
const binding='pa01'+'a'.repeat(32),token='synthetic-runtime-token',fp=googlePlayTokenFingerprint(token);
const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const key={...pair.publicKey.export({format:'jwk'}),kid:'fixture-key',alg:'RS256',use:'sig'};
const notificationIdentity={audience:'https://fixture.invalid/play',email:'fixture-push@fixture-project.iam.gserviceaccount.com',
  subject:'123456789012345678901',subscription:'projects/fixture-project/subscriptions/play'};
const now=Date.parse('2026-11-30T12:00:00Z');
const env={PACK1_GOOGLE_PLAY_VERIFY_ACTIVE:'1',PACK1_GOOGLE_PLAY_CHECKOUT_ACTIVE:'1',
  PACK1_GOOGLE_PLAY_MAINTENANCE_ACTIVE:'1',PACK1_GOOGLE_PLAY_RTDN_ACTIVE:'1',
  PACK1_GOOGLE_PLAY_TOKEN_KEYS:JSON.stringify({old:Buffer.alloc(32,1).toString('base64url'),new:Buffer.alloc(32,2).toString('base64url')}),
  PACK1_GOOGLE_PLAY_TOKEN_ACTIVE_KEY:'new',PACK1_GOOGLE_PLAY_RTDN_AUDIENCE:notificationIdentity.audience,
  PACK1_GOOGLE_PLAY_RTDN_EMAIL:notificationIdentity.email,PACK1_GOOGLE_PLAY_RTDN_SUBJECT:notificationIdentity.subject,
  PACK1_GOOGLE_PLAY_RTDN_SUBSCRIPTION:notificationIdentity.subscription};
const injected={getAccessToken:async()=>'fixture-access'};
test('checkout is fail-closed without all independent runtime configuration and old keys stay readable',()=>{
  assert.equal(createGooglePlayRuntime({},injected).ready,false);
  assert.equal(createGooglePlayRuntime({...env,PACK1_GOOGLE_PLAY_TOKEN_ACTIVE_KEY:'missing'},injected).ready,false);
  assert.equal(createGooglePlayRuntime({...env,PACK1_GOOGLE_PLAY_MAINTENANCE_ACTIVE:'0'},injected).checkout,false);
  assert.equal(createGooglePlayRuntime({...env,PACK1_GOOGLE_PLAY_RTDN_SUBJECT:'bad'},injected).checkout,false);
  const runtime=createGooglePlayRuntime(env,injected);
  assert.equal(runtime.ready,true);assert.equal(runtime.checkout,true);
  assert.equal(runtime.historicalRecovery,false);
  assert.equal(createGooglePlayRuntime({...env,PACK1_GOOGLE_PLAY_HISTORICAL_RECOVERY_ACTIVE:'1'},injected).historicalRecovery,true);
  assert.deepEqual(runtime.keyForId('old'),Buffer.alloc(32,1));
  assert.deepEqual(runtime.tokenEncryption,{keyId:'new',key:Buffer.alloc(32,2)});
});
test('credential exchange signs the fixed Google audience and scope and coalesces cache refreshes',async()=>{
  let calls=0,clock=now;
  const get=createGooglePlayAccessTokenSource({serviceAccount:{client_email:'fixture@fixture-project.iam.gserviceaccount.com',
    private_key_id:'f'.repeat(40),private_key:pair.privateKey.export({type:'pkcs8',format:'pem'})},now:()=>clock,
    fetchImpl:async(url,opts)=>{
      calls++;assert.equal(url,'https://oauth2.googleapis.com/token');assert.equal(opts.redirect,'error');
      const fields=new URLSearchParams(opts.body),parts=fields.get('assertion').split('.');
      const claims=JSON.parse(Buffer.from(parts[1],'base64url'));
      assert.equal(claims.aud,url);assert.equal(claims.scope,'https://www.googleapis.com/auth/androidpublisher');
      assert.equal(claims.exp-claims.iat,300);assert.equal(claims.sub,undefined);
      assert.equal(verify('RSA-SHA256',Buffer.from(parts.slice(0,2).join('.')),createPublicKey({key,format:'jwk'}),Buffer.from(parts[2],'base64url')),true);
      return Response.json({access_token:'synthetic-access-'+calls,token_type:'Bearer',expires_in:3600});
    }});
  assert.deepEqual(await Promise.all([get(),get()]),['synthetic-access-1','synthetic-access-1']);
  assert.equal(await get(),'synthetic-access-1');assert.equal(calls,1);
  clock+=3600000;assert.equal(await get(),'synthetic-access-2');
});
function pushRequest({claims={},payload={packageName:'pro.packone.app',subscriptionNotification:{purchaseToken:token,notificationType:12}},
  subscription=notificationIdentity.subscription,invalidSignature=false,extraHeaders={}}={}){
  const c={iss:'https://accounts.google.com',aud:notificationIdentity.audience,email:notificationIdentity.email,
    email_verified:true,sub:notificationIdentity.subject,iat:now/1000-30,exp:now/1000+300,...claims};
  const a=Buffer.from(JSON.stringify({alg:'RS256',kid:key.kid})).toString('base64url');
  const b=Buffer.from(JSON.stringify(c)).toString('base64url');
  const signature=invalidSignature?Buffer.alloc(256):sign('RSA-SHA256',Buffer.from(a+'.'+b),pair.privateKey);
  return new Request('https://fixture.invalid/v1/google-play-subscriptions/notifications',{method:'POST',headers:{'content-type':'application/json',
    authorization:'Bearer '+a+'.'+b+'.'+signature.toString('base64url'),...extraHeaders},
    body:JSON.stringify({subscription,message:{messageId:'fixture-1',data:Buffer.from(JSON.stringify(payload)).toString('base64')}})});
}
test('RTDN verifies Google signature, issuer, audience, service identity and exact subscription before accepting token hint',async()=>{
  const opts={getKeys:async()=>[key],now:()=>now/1000};
  assert.deepEqual(await readGooglePlayNotification(pushRequest(),notificationIdentity,opts),{ignored:false,purchaseToken:token});
  for(const input of [{claims:{aud:'wrong'}},{claims:{iss:'wrong'}},{claims:{email_verified:false}},
    {claims:{sub:'wrong'}},{claims:{exp:now/1000-1}},{invalidSignature:true},{extraHeaders:{cookie:'fixture'}}]){
    await assert.rejects(readGooglePlayNotification(pushRequest(input),notificationIdentity,opts),{code:'PLAY_RTDN_AUTH'});
  }
  await assert.rejects(readGooglePlayNotification(pushRequest({subscription:'projects/other/subscriptions/play'}),notificationIdentity,opts),{code:'PLAY_RTDN_AUTH'});
  assert.deepEqual(await readGooglePlayNotification(pushRequest({payload:{packageName:'other',subscriptionNotification:{purchaseToken:token}}}),notificationIdentity,opts),{ignored:true,reason:'wrong_package'});
  assert.deepEqual(await readGooglePlayNotification(pushRequest({payload:{packageName:'pro.packone.app',testNotification:{version:'1.0'}}}),notificationIdentity,opts),{ignored:true,reason:'unsupported_kind'});
});
const id={auth:{user_id:account},owner:player};
const json=(value,status=200)=>Response.json(value,{status});
const nativeHeaders={'x-pack1-mobile-account':'a'.repeat(43),'content-type':'application/json'};
const nativeRequest=(action,body,headers=nativeHeaders)=>new Request('https://fixture.invalid/v1/google-play-subscriptions/mobile/'+action,
  {method:action==='status'?'GET':'POST',headers,...(body===undefined?{}:{body:JSON.stringify(body)})});
function statusQuery({caps=[],row=null,queued=false}={}){
  return async(sql,params)=>{
    // Grants belong to the signed-in account. A wrong or missing id finds none.
    if(sql.includes('SELECT DISTINCT capability')&&params[0]!==account)return {rows:[]};
    if(sql.includes('SELECT DISTINCT capability'))return {rows:caps.map(capability=>({capability}))};
    if(sql.includes('pack1_issue_google_play_account_ref'))return {rows:[{ref:binding}]};
    if(sql.includes('SELECT status,expires_at'))return {rows:row?[row]:[]};
    if(sql.includes('AS pending'))return {rows:[{pending:queued?'t':'f'}]};
    assert.fail('Unexpected status SQL');
  };
}
test('status suppresses duplicate billing for all Elite sources and pending/held/unresolved purchases',async()=>{
  const runtime={ready:true,checkout:true};
  assert.equal((await googlePlayMobileStatus(statusQuery(),id,runtime)).checkout_allowed,true);
  for(const opts of [{caps:['custom_corpus','unlimited_cube_practice']},{queued:true},
    {row:{status:'on_hold',eligible:'f'}},{row:{status:'pending',eligible:'f'}},{row:{status:'paused',eligible:'f'}}]){
    const result=await googlePlayMobileStatus(statusQuery(opts),id,runtime);
    assert.equal(result.checkout_allowed,false);
    assert.ok(!JSON.stringify(result).includes(token));
  }
  const result=await googlePlayMobileStatus(statusQuery(),id,{ready:false});
  assert.equal(result.configured,false);assert.equal(result.account_binding,null);
});
test('a linked Play subscription that grants Elite reports as active',async()=>{
  const caps=['custom_corpus','unlimited_cube_practice'],row={status:'active',eligible:'t',acknowledged:'t'};
  const result=await googlePlayMobileStatus(statusQuery({caps,row}),id,{ready:true,checkout:true});
  assert.equal(result.subscription.active,true);
  assert.equal(result.checkout_allowed,false);
  assert.ok(caps.every(cap=>result.account_capabilities.includes(cap)));
});
test('capability lookups refuse a session object instead of reporting a free account',async()=>{
  await assert.rejects(accountCapabilities({user_id:account},statusQuery()),/auth_user_id/);
});
test('verify rejects browser credentials, client-supplied provider data and disabled runtime',async()=>{
  let identities=0;
  const deps={query:statusQuery(),json,readJson,mobileAccountIdentity:async()=>{identities++;return id;},
    runtime:{ready:true},limitPlayer:async()=>{}};
  await assert.rejects(handleGooglePlaySubscriptions(nativeRequest('verify',{purchaseToken:token},{...nativeHeaders,cookie:'fixture'}),deps),{status:401});
  assert.equal(identities,0);
  await assert.rejects(handleGooglePlaySubscriptions(nativeRequest('verify',{purchaseToken:token,expiry:'future'}),deps),{code:'PLAY_TOKEN_INVALID'});
  await assert.rejects(handleGooglePlaySubscriptions(nativeRequest('verify',{purchaseToken:token}),{...deps,runtime:{ready:false}}),{status:503});
});
test('authenticated RTDN known token durably queues a fresh read without changing grants or exposing token',async()=>{
  let queued=0;
  const query=async(sql,params)=>{
    assert.deepEqual(params,[fp]);
    if(sql.includes('SELECT auth_user_id,terminal_at'))return {rows:[{auth_user_id:account,terminal_at:null,superseded_by:null}]};
    assert.match(sql,/pack1_queue_known_google_play_refresh/);queued++;return {rows:[{queued:'t'}]};
  };
  const r=await handleGooglePlaySubscriptions(pushRequest(),{query,json,readJson,
    runtime:{ready:true,rtdn:true,notificationIdentity,client:{getSubscription:()=>assert.fail('No inline read for known token')}},
    parseNotification:()=>Promise.resolve({ignored:false,purchaseToken:token})});
  assert.equal(r.status,204);assert.equal(queued,1);
});
test('maintenance does not run or query without the explicit feature flags',async()=>{
  assert.deepEqual(await runGooglePlayMaintenance({query:()=>assert.fail('No disabled queries'),runtime:{ready:false}}),{configured:false,ok:false});
});
const gatewayEnv=()=>({MODE:'production',NEON_BRANCH_ID:'br-orange-feather-ayps8kep',QUOTA_KEY:'1'.repeat(64),
  NETWORK_QUOTA:{idFromName:n=>n,get:()=>({fetch:async()=>new Response(null,{status:204})})}});
test('gateway routes native Play only with paired tokens; notification bearer has an isolated exact route',async()=>{
  const base='https://api.packone.pro/growth/v1/google-play-subscriptions';
  const calls=[];
  const upstream=async(url,options)=>{calls.push({url,headers:options.headers,body:options.body});return Response.json({ok:true});};
  const headers={'cf-connecting-ip':'192.0.2.10','x-pack1-mobile-session':'p1_'+player+'.'+'a'.repeat(43),'x-pack1-mobile-account':'b'.repeat(43)};
  assert.equal((await gateway(new Request(base+'/mobile/status',{headers:{'cf-connecting-ip':'192.0.2.10'}}),gatewayEnv(),upstream)).status,401);
  assert.equal(calls.length,0);
  assert.equal((await gateway(new Request(base+'/mobile/status',{headers:{...headers,cookie:'__Host-pack1_player=fixture'}}),gatewayEnv(),upstream)).status,200);
  assert.equal(calls[0].headers.has('cookie'),false);assert.equal(calls[0].headers.get('x-pack1-mobile-account'),headers['x-pack1-mobile-account']);
  const notify=new Request(base+'/notifications',{method:'POST',headers:{'content-type':'application/json','cf-connecting-ip':'192.0.2.10',authorization:'Bearer fixture.signed.jwt'},body:'{}'});
  assert.equal((await gateway(notify,gatewayEnv(),upstream)).status,200);
  assert.equal(calls[1].headers.get('authorization'),'Bearer fixture.signed.jwt');
  assert.equal(calls[1].headers.has('x-pack1-mobile-account'),false);
  assert.equal(routeFamily('/growth/v1/google-play-subscriptions/notifications'),'google_play_subscription_notification');
  assert.equal((await gateway(new Request(base+'/mobile/status?extra=1',{headers}),gatewayEnv(),upstream)).status,404);
  assert.equal(calls.length,2);
});

test('authenticated malformed and unsupported RTDN are acknowledged without DB or provider effects; bad identity is not',async()=>{
  const opts={getKeys:async()=>[key],now:()=>now/1000};
  const deps={query:()=>assert.fail('No DB effects'),json,readJson,
    runtime:{ready:true,rtdn:true,notificationIdentity,client:{getSubscription:()=>assert.fail('No provider effects')}},
    parseNotification:(request,identity)=>readGooglePlayNotification(request,identity,opts)};
  const make=async body=>{
    const request=pushRequest();
    return new Request(request.url,{method:'POST',headers:request.headers,body});
  };
  const envelope=data=>JSON.stringify({subscription:notificationIdentity.subscription,message:{messageId:'fixture',data}});
  for(const request of [
    pushRequest({payload:{packageName:'pro.packone.app',pendingRefundReviewNotification:{purchaseToken:token}}}),
    pushRequest({payload:{packageName:'pro.packone.app',futureNotification:{}}}),
    pushRequest({payload:{packageName:'other',subscriptionNotification:{purchaseToken:token}}}),
    await make(envelope('!bad!')),await make('{'),await make('{}'),
  ]){
    assert.equal((await handleGooglePlaySubscriptions(request,deps)).status,204);
  }
  await assert.rejects(handleGooglePlaySubscriptions(pushRequest({invalidSignature:true}),deps),{status:401});
  await assert.rejects(handleGooglePlaySubscriptions(pushRequest({subscription:'projects/wrong/subscriptions/wrong'}),deps),{status:401});
  await assert.rejects(handleGooglePlaySubscriptions(pushRequest(),{...deps,query:async()=>{throw Error('DB unavailable');}}),{status:503});
});
