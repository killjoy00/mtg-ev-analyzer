import {assertSecurePlan} from './support/release-plan.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL='postgres://user:pass@ep-fixture.example/neondb';
process.env.PACK1_RATE_LIMIT_SECRET='r'.repeat(64);
process.env.PACK1_DELETION_ADMIN_EMAIL='auth-admin@example.invalid';
process.env.PACK1_DELETION_ADMIN_PASSWORD='A'.repeat(32);

const {accountRuntimeConfig,PROD_AUTH_BASE,QA_AUTH_BASE,PROD_RESET_DESTINATION,QA_RESET_DESTINATION}=await import('../worker/account-config.mjs');
const {requireTrustedOrigin,revokeAllAccountSessions}=await import('../worker/account-session.mjs');
const {signinLimitIdentity}=await import('../worker/account-credential-limits.mjs');
const {default:growth,normalizedRecoveryEmail,recoveryRateKey}=await import('../worker/growth-function.js');

const authId='11111111-1111-4111-8111-111111111111';
const serviceAuthId='22222222-2222-4222-8222-222222222222';
const origin='https://packone.pro';
const request=(path,body={},headers={})=>new Request('https://packone.pro'+path,{
  method:'POST',
  headers:{origin,'content-type':'application/json',...headers},
  body:JSON.stringify(body),
});

function dbResponse(fields=[],rows=[],rowCount=0) {
  return Response.json({fields:fields.map(name=>({name})),rows,rowCount});
}

function installFetch({providerStatus=200,verificationStatus=200,providerRetryAfter=null,attempts=1,recovery='valid'}={}) {
  const calls=[];
  globalThis.fetch=async(url,options={})=>{
    const target=String(url),body=options.body?JSON.parse(options.body):null;
    if(target.startsWith('https://api.example/sql')) {
      const sql=body.query;
      calls.push({kind:'db',sql,params:body.params});
      if(sql.includes('DELETE FROM account_recovery_rate_limits'))return dbResponse([],[],1);
      if(sql.includes('INSERT INTO account_recovery_rate_limits'))return dbResponse(['attempts','expires_at'],[[String(attempts),'2099-01-01T00:00:00Z']],1);
      if(sql.includes('FROM neon_auth.verification')) {
        if(recovery==='missing')return dbResponse(['auth_user_id','expires_at'],[],0);
        if(recovery==='expired')return dbResponse(['auth_user_id','expires_at'],[[authId,'2000-01-01T00:00:00Z']],1);
        return dbResponse(['auth_user_id','expires_at'],[[authId,'2099-01-01T00:00:00Z']],1);
      }
      if(sql.startsWith('UPDATE apple_auth_identities SET synthetic_password=false'))return dbResponse([],[],0);
      if(sql.includes('SELECT 1 FROM account_links WHERE auth_user_id=$1::uuid LIMIT 1'))return dbResponse([],[],0);
      if(sql.includes('UPDATE account_sessions SET revoked_at'))return dbResponse([],[],2);
      if(sql.startsWith('SELECT email FROM neon_auth."user"'))return dbResponse(['email'],[['Owner@Example.com']],1);
      if(sql.startsWith('DELETE FROM account_credential_rate_limits'))return dbResponse([],[],1);
      throw Error('Unexpected SQL: '+sql);
    }
    if(target.startsWith(PROD_AUTH_BASE)) {
      calls.push({kind:'provider',url:target,body,headers:new Headers(options.headers||{})});
      if(target.endsWith('/sign-in/email'))return new Response(JSON.stringify({user:{id:serviceAuthId}}),{
        status:200,
        headers:{'content-type':'application/json','set-cookie':'better-auth.session_token=fixture; Path=/; HttpOnly'},
      });
      if(target.endsWith('/admin/update-user'))
        return verificationStatus===200?Response.json({status:true}):Response.json({message:'verification update failed'},{status:verificationStatus});
      if(target.endsWith('/sign-out'))return Response.json({status:true});
      return providerStatus===200
        ? Response.json({status:true})
        : Response.json({message:'provider rejected'},{status:providerStatus,headers:providerRetryAfter?{'retry-after':String(providerRetryAfter)}:{}});
    }
    throw Error('Unexpected fetch '+target);
  };
  return calls;
}

test('trusted Auth environments and reset destinations are fixed server configuration',()=>{
  const prod=accountRuntimeConfig({});
  assert.equal(prod.authBase,PROD_AUTH_BASE);
  assert.equal(prod.resetDestination,PROD_RESET_DESTINATION);
  assert.deepEqual([...prod.allowedOrigins],['https://packone.pro','https://api.packone.pro','https://magic.planitnow.us']);
  const qa=accountRuntimeConfig({PACK1_AUTH_ENV:'qa',PACK1_ALLOW_LOCALHOST:'1'});
  assert.equal(qa.authBase,QA_AUTH_BASE);
  assert.equal(qa.resetDestination,QA_RESET_DESTINATION);
  assert.ok(qa.allowedOrigins.has('http://localhost:4173'));
  assert.ok(qa.allowedOrigins.has('http://127.0.0.1:4173'));
  assert.throws(()=>accountRuntimeConfig({PACK1_AUTH_ENV:'qa'}),/requires explicit localhost/);
});

test('origin enforcement has no silent default and production preserves all three origins',()=>{
  assert.throws(()=>requireTrustedOrigin(new Request('https://x.test',{headers:{origin}})),e=>e.status===503);
  const allowed=accountRuntimeConfig({}).allowedOrigins;
  for(const value of ['https://packone.pro','https://api.packone.pro','https://magic.planitnow.us'])
    assert.equal(requireTrustedOrigin(new Request('https://x.test',{headers:{origin:value}}),allowed),value);
  assert.throws(()=>requireTrustedOrigin(new Request('https://x.test',{headers:{origin:'http://localhost:4173'}}),allowed),e=>e.status===403);
});

test('email limiter identity is normalized HMAC, stable, secret-specific, and not a raw or plain SHA email key',async()=>{
  const crypto=await import('node:crypto');
  assert.equal(normalizedRecoveryEmail('  QA.User@Example.COM '),'qa.user@example.com');
  const email='qa.user@example.com';
  process.env.PACK1_RATE_LIMIT_SECRET='a'.repeat(64);
  const first=recoveryRateKey(email),again=recoveryRateKey(email);
  process.env.PACK1_RATE_LIMIT_SECRET='b'.repeat(64);
  const second=recoveryRateKey(email);
  assert.match(first,/^[a-f0-9]{64}$/);assert.equal(first,again);assert.notEqual(first,second);
  assert.notEqual(first,email);
  assert.notEqual(first,crypto.createHash('sha256').update(email).digest('hex'));
  process.env.PACK1_RATE_LIMIT_SECRET='r'.repeat(64);
});

test('verification resend ignores browser callback input, is enumeration-safe, and uses a separate HMAC limiter namespace',async()=>{
  const email='verify@example.com';
  const okCalls=installFetch({providerStatus:200});
  const ok=await growth.fetch(request('/v1/account/send-verification-email?callbackURL=https%3A%2F%2Fevil.test',{
    email,callbackURL:'https://evil.test/',
  }));
  const okBody=await ok.json();
  assert.equal(ok.status,200);
  const provider=okCalls.find(x=>x.kind==='provider');
  assert.ok(provider.url.endsWith('/send-verification-email'));
  assert.deepEqual(provider.body,{email,callbackURL:'https://packone.pro/?auth=verify'});
  const limiter=okCalls.find(x=>x.kind==='db'&&x.sql.includes('INSERT INTO account_recovery_rate_limits'));
  assert.match(limiter.params[0],/^[a-f0-9]{64}$/);
  assert.notEqual(limiter.params[0],recoveryRateKey(email));
  assert.ok(!JSON.stringify(okCalls).includes('evil.test'));

  const unknownCalls=installFetch({providerStatus:404});
  const unknown=await growth.fetch(request('/v1/account/send-verification-email',{email:'unknown@example.com'}));
  assert.equal(unknown.status,200);
  assert.deepEqual(await unknown.json(),okBody);
  assert.ok(unknownCalls.some(x=>x.kind==='provider'));
});

test('verification resend rate limit blocks provider delivery and exposes cooldown metadata',async()=>{
  const calls=installFetch({attempts:6});
  const response=await growth.fetch(request('/v1/account/send-verification-email',{email:'verify@example.com'}));
  const body=await response.json();
  assert.equal(response.status,429);
  assert.equal(body.code,'VERIFICATION_COOLDOWN');
  assert.ok(Number(body.retryAfter)>=1);
  assert.ok(Number(response.headers.get('retry-after'))>=1);
  assert.equal(calls.some(x=>x.kind==='provider'),false);
});

test('verification resend preserves provider cooldown instead of reporting a false success',async()=>{
  const calls=installFetch({providerStatus:429,providerRetryAfter:90});
  const response=await growth.fetch(request('/v1/account/send-verification-email',{email:'verify@example.com'}));
  const body=await response.json();
  assert.equal(response.status,429);
  assert.equal(body.code,'VERIFICATION_COOLDOWN');
  assert.equal(body.retryAfter,90);
  assert.equal(response.headers.get('retry-after'),'90');
  assert.ok(calls.some(x=>x.kind==='provider'&&x.url.endsWith('/send-verification-email')));
});

test('reset request ignores hostile redirect inputs and sends only the exact server destination',async()=>{
  const calls=installFetch();
  const response=await growth.fetch(request('/v1/account/request-password-reset?redirectTo=https%3A%2F%2Fevil.test%2F',{
    email:' Victim@Example.com ',redirectTo:'https://evil.test/',
  },{
    referer:'https://evil.test/reset',
    'x-forwarded-host':'evil.test',
    'x-forwarded-proto':'https',
  }));
  assert.equal(response.status,200);
  const provider=calls.find(x=>x.kind==='provider');
  assert.ok(provider);
  assert.equal(provider.body.email,'victim@example.com');
  assert.equal(provider.body.redirectTo,PROD_RESET_DESTINATION);
  assert.equal(provider.headers.get('origin'),'https://packone.pro');
  assert.ok(!JSON.stringify(provider).includes('evil.test'));
});

test('malicious Origin is rejected before database or provider work',async()=>{
  const calls=installFetch();
  const response=await growth.fetch(request('/v1/account/request-password-reset',{email:'qa@example.com'},{origin:'https://evil.test'}));
  assert.equal(response.status,403);
  assert.equal(calls.length,0);
});

test('known and unknown/provider-rejected reset requests are enumeration-safe',async()=>{
  const okCalls=installFetch({providerStatus:200});
  const ok=await growth.fetch(request('/v1/account/request-password-reset',{email:'known@example.com'}));
  const okBody=await ok.json();
  assert.equal(ok.status,200);assert.ok(okCalls.some(x=>x.kind==='provider'));

  const unknownCalls=installFetch({providerStatus:404});
  const unknown=await growth.fetch(request('/v1/account/request-password-reset',{email:'unknown@example.com'}));
  const unknownBody=await unknown.json();
  assert.equal(unknown.status,200);assert.ok(unknownCalls.some(x=>x.kind==='provider'));
  assert.deepEqual(unknownBody,okBody);
});

test('missing limiter secret fails closed before database or provider invocation',async()=>{
  const calls=installFetch();
  delete process.env.PACK1_RATE_LIMIT_SECRET;
  const response=await growth.fetch(request('/v1/account/request-password-reset',{email:'qa@example.com'}));
  assert.equal(response.status,503);
  assert.equal(calls.length,0);
  process.env.PACK1_RATE_LIMIT_SECRET='r'.repeat(64);
});

test('rate-limit threshold blocks provider and limiter records carry only HMAC identity',async()=>{
  const calls=installFetch({attempts:6});
  const response=await growth.fetch(request('/v1/account/request-password-reset',{email:'qa@example.com'}));
  assert.equal(response.status,429);
  assert.equal(calls.some(x=>x.kind==='provider'),false);
  const write=calls.find(x=>x.kind==='db'&&x.sql.includes('INSERT INTO account_recovery_rate_limits'));
  assert.match(write.params[0],/^[a-f0-9]{64}$/);
  assert.ok(!write.params.includes('qa@example.com'));
  assert.ok(calls.some(x=>x.kind==='db'&&x.sql.includes('DELETE FROM account_recovery_rate_limits')));
});

test('shared account-session revocation is idempotent and requires an unambiguous Auth UUID',async()=>{
  const seen=[];
  const query=async(sql,params)=>{seen.push({sql,params});return {rowCount:2,rows:[]};};
  assert.deepEqual(await revokeAllAccountSessions(query,authId),{authUserId:authId,revoked:2});
  assert.equal(seen[0].params[0],authId);
  assert.match(seen[0].sql,/auth_user_id=\$1::uuid/);
  assert.equal((await revokeAllAccountSessions(async()=>({rowCount:0,rows:[]}),authId)).revoked,0);
  await assert.rejects(revokeAllAccountSessions(query,'legacy-token'),/Unambiguous Auth user identity/);
});

test('successful reset verifies the exact Auth user and revokes Pack One sessions only after provider success',async()=>{
  const calls=installFetch();
  const response=await growth.fetch(request('/v1/account/reset-password',{token:'T'.repeat(32),newPassword:'New-password-123!'}));
  assert.equal(response.status,200);
  const providerIndex=calls.findIndex(x=>x.kind==='provider'&&x.url.endsWith('/reset-password'));
  const verifyIndex=calls.findIndex(x=>x.kind==='provider'&&x.url.endsWith('/admin/update-user'));
  const revokeIndex=calls.findIndex(x=>x.kind==='db'&&x.sql.includes('UPDATE account_sessions SET revoked_at'));
  assert.ok(providerIndex>=0&&verifyIndex>providerIndex&&revokeIndex>verifyIndex);
  assert.deepEqual(calls[verifyIndex].body,{userId:authId,data:{emailVerified:true}});
  // Failures against the old password must not lock the new one out, on any network.
  const cleared=calls.find(x=>x.kind==='db'&&x.sql.startsWith('DELETE FROM account_credential_rate_limits'));
  assert.deepEqual(cleared.params,[signinLimitIdentity(request('/'),'owner@example.com').authUserId,'current_password']);
  assert.doesNotMatch(cleared.sql,/network_hash/);
  const cookies=response.headers.get('set-cookie')||'';
  assert.match(cookies,/__Host-pack1_account=;.*Max-Age=0/);
});

test('verification finalization failure still revokes sessions after the password was changed',async()=>{
  const calls=installFetch({verificationStatus:503});
  const response=await growth.fetch(request('/v1/account/reset-password',{token:'T'.repeat(32),newPassword:'New-password-123!'}));
  const body=await response.json();
  assert.equal(response.status,503);
  assert.equal(body.code,'VERIFICATION_FINALIZE');
  assert.match(body.error,/password was changed/i);
  assert.ok(calls.some(x=>x.kind==='provider'&&x.url.endsWith('/admin/update-user')));
  assert.ok(calls.some(x=>x.kind==='db'&&x.sql.includes('UPDATE account_sessions SET revoked_at')));
});

test('failed, expired, invalid or policy-rejected resets never revoke valid sessions',async()=>{
  for(const setup of [
    {providerStatus:400,recovery:'valid',password:'New-password-123!',code:'INVALID_RESET'},
    {providerStatus:200,recovery:'expired',password:'New-password-123!',code:'EXPIRED_RESET'},
    {providerStatus:200,recovery:'missing',password:'New-password-123!',code:'INVALID_RESET'},
    {providerStatus:200,recovery:'valid',password:'short',code:'PASSWORD_POLICY'},
  ]) {
    const calls=installFetch(setup);
    const response=await growth.fetch(request('/v1/account/reset-password',{token:'T'.repeat(32),newPassword:setup.password}));
    const body=await response.json();
    assert.equal(response.status,400);
    assert.equal(body.code,setup.code);
    assert.equal(calls.some(x=>x.kind==='db'&&x.sql.includes('UPDATE account_sessions SET revoked_at')),false);
    assert.equal(calls.some(x=>x.kind==='provider'&&x.url.endsWith('/admin/update-user')),false);
  }
});

test('reset page is non-indexable, token-safe, and absent from the sitemap',async()=>{
  const fs=await import('node:fs');
  const html=fs.readFileSync(new URL('../reset-password/index.html',import.meta.url),'utf8');
  const script=fs.readFileSync(new URL('../reset-password/reset-password.mjs',import.meta.url),'utf8');
  const sitemap=fs.readFileSync(new URL('../sitemap.xml',import.meta.url),'utf8');
  assert.match(html,/name="robots" content="noindex,nofollow"/);
  assert.match(html,/name="referrer" content="no-referrer"/);
  assert.match(script,/fragmentParams\.get\('token'\)\|\|params\.get\('token'\)/);
  assert.match(script,/history\.replaceState\(\{\},'',location\.pathname\)/);
  for(const forbidden of ['localStorage','sessionStorage','console.','trackEvent','analytics'])assert.ok(!script.includes(forbidden));
  assert.ok(!sitemap.includes('/reset-password/'));
});

test('deployment workflows fail closed on and inject the dedicated recovery limiter secret',async()=>{
  const fs=await import('node:fs');
  for(const file of ['../.github/workflows/deploy-functions.yml','../.github/workflows/secure-auth-release.yml']) {
    const source=fs.readFileSync(new URL(file,import.meta.url),'utf8');
    assert.match(source,/PACK1_RATE_LIMIT_SECRET: \$\{\{ secrets\.PACK1_RATE_LIMIT_SECRET \}\}/);
    assert.match(source,/PACK1_RATE_LIMIT_SECRET is missing or too short/);
    assert.match(source,/--env "PACK1_RATE_LIMIT_SECRET=\$PACK1_RATE_LIMIT_SECRET"/);
  }
});


test('secure auth release applies account recovery schema in both development and production',async()=>{
  const fs=await import('node:fs');
  const source=fs.readFileSync(new URL('../.github/workflows/secure-auth-release.yml',import.meta.url),'utf8');
  assertSecurePlan(source,'0029_account_recovery.sql');
});
