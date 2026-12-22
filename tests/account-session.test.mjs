import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ACCOUNT_SESSION_IDLE_DAYS,ACCOUNT_SESSION_MAX_DAYS,ACCOUNT_SESSION_SECONDS,COOKIE_SEPARATOR,accountCookie as readAccountCookie,accountSession,browserSessionRefresh,csrfCookie,playerCookie,clearAccountCookies,clearPlayerCookie,digest,issueAccountSession,withAccountCookies,withPlayerCookie,withRefreshedAccountCookies} from '../worker/account-session.mjs';

const opaque=x=>x.repeat(43).slice(0,43);
const LIVE=opaque('a'),STALE=opaque('b'),CSRF=opaque('c');

// Only the live session exists. A revoked or expired cookie simply matches no
// row, which is the state a browser cannot clear for itself.
function fakeQuery({legacy=null}={}) {
  return async(sql,params)=>{
    if(sql.includes('FROM account_sessions'))
      return {rows:params[0]===digest(LIVE)?[{
        session_hash:digest(LIVE),csrf_hash:digest(CSRF),expires_at:'2099-01-01T00:00:00Z',
        user_id:'11111111-1111-4111-8111-111111111111',email:'qa@example.invalid',name:'QA',
      }]:[]};
    if(sql.includes('FROM neon_auth.session'))
      return {rows:legacy&&params[0]===legacy?[{
        token:legacy,expires_at:'2099-01-01T00:00:00Z',
        user_id:'22222222-2222-4222-8222-222222222222',email:'legacy@example.invalid',name:'Legacy',
      }]:[]};
    throw Error('Unexpected SQL: '+sql);
  };
}
const request=(cookie,{method='GET',headers={}}={})=>
  new Request('https://packone.pro/v1/account/session',{method,headers:{...(cookie?{cookie}:{}),...headers}});
const accountCookie=value=>'__Host-pack1_account='+value;

test('ordinary growth bootstrap observes account state without relinking',()=>{
  const source=readFileSync(new URL('../growth.mjs',import.meta.url),'utf8');
  const start=source.indexOf('export async function installGrowthLayer()');
  const end=source.indexOf('\n}',start);
  assert.ok(start>=0&&end>start,'installGrowthLayer exists');
  const body=source.slice(start,end+2);
  assert.doesNotMatch(body,/\blinkAccount\s*\(/,'ordinary page bootstrap must not call link-browser');
});

test('ordinary growth bootstrap preserves unavailable as a third account state',()=>{
  const source=readFileSync(new URL('../growth.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(source,/getAuthSession\(\)\.catch\(\(\)=>null\)/,'auth infrastructure failures must not be collapsed into signed out');
  assert.match(source,/currentAccountState='unavailable'/);
  assert.match(source,/export async function refreshAccountSession\(\)/);
});

test('malformed percent-encoded cookies are ignored instead of causing 500s',async()=>{
  const invalid='%E0%A4%A';
  assert.equal(readAccountCookie(request(accountCookie(invalid))),null);
  assert.equal(playerCookie(request('__Host-pack1_player='+invalid)),null);
  assert.equal(csrfCookie(request('__Secure-pack1_csrf='+invalid)),null);
  assert.equal(await accountSession(request(accountCookie(invalid)),fakeQuery(),{required:false}),null);
  await assert.rejects(accountSession(request(accountCookie(invalid)),fakeQuery()),
    error=>error.status===401);
  // Malformed cookies must not prevent a still-valid legacy session.
  const fallback=await accountSession(
    request(accountCookie(invalid),{headers:{'x-pack1-auth-session':'legacy-token'}}),
    fakeQuery({legacy:'legacy-token'}),
  );
  assert.equal(fallback.source,'legacy');
});

test('a live first-party cookie resolves to its account',async()=>{
  const session=await accountSession(request(accountCookie(LIVE)),fakeQuery());
  assert.equal(session.source,'cookie');
  assert.equal(session.email,'qa@example.invalid');
});

test('an optional caller reads a revoked cookie as no account instead of 401',async()=>{
  // Regression: accountIdentity asks for an optional session so guests keep
  // playing. Throwing here 401'd every gameplay surface for anyone holding a
  // rotated or expired HttpOnly cookie, with no way to clear it from the page.
  assert.equal(await accountSession(request(accountCookie(STALE)),fakeQuery(),{required:false}),null);
});

test('a required caller still rejects a revoked cookie',async()=>{
  await assert.rejects(
    accountSession(request(accountCookie(STALE)),fakeQuery()),
    error=>error.status===401&&/expired/i.test(error.message),
  );
});

test('a revoked cookie falls through to a still-valid legacy header',async()=>{
  const session=await accountSession(
    request(accountCookie(STALE),{headers:{'x-pack1-auth-session':'legacy-token'}}),
    fakeQuery({legacy:'legacy-token'}),
  );
  assert.equal(session.source,'legacy');
  assert.equal(session.email,'legacy@example.invalid');
});

test('sign-out style optional reads never bypass CSRF on a live session',async()=>{
  await assert.rejects(
    accountSession(request(accountCookie(LIVE),{method:'POST'}),fakeQuery(),{required:false}),
    error=>error.status===403,
  );
  const session=await accountSession(
    request(accountCookie(LIVE),{method:'POST',headers:{'x-pack1-csrf':CSRF}}),
    fakeQuery(),{required:false},
  );
  assert.equal(session.source,'cookie');
});

test('CSRF rejects missing, malformed and mismatched proofs without changing the public error',async()=>{
  for(const [supplied,reason] of [[null,'missing'],['invalid','invalid'],[opaque('d'),'mismatch']]) {
    const headers=supplied==null?{}:{'x-pack1-csrf':supplied};
    await assert.rejects(
      accountSession(request(accountCookie(LIVE),{method:'POST',headers}),fakeQuery()),
      error=>error.status===403&&error.message==='Account request could not be verified.'&&error.accountCsrfReason===reason,
    );
  }
  const account=await accountSession(request(accountCookie(LIVE),{method:'POST',headers:{'x-pack1-csrf':CSRF}}),fakeQuery());
  assert.equal(account.source,'cookie','a matching proof must still authorize writes');
});

test('no credential at all stays 401 for required callers and null for optional ones',async()=>{
  await assert.rejects(accountSession(request(null),fakeQuery()),error=>error.status===401);
  assert.equal(await accountSession(request(null),fakeQuery(),{required:false}),null);
});

test('every account-session 401 names a log-only reason',async()=>{
  const reason=async(...args)=>{try{await accountSession(...args);}catch(error){assert.equal(error.status,401);return error.accountSessionReason;}assert.fail('expected a 401');};
  assert.equal(await reason(request(null),fakeQuery()),'missing');
  assert.equal(await reason(request(accountCookie(STALE)),fakeQuery()),'stale_cookie');
  assert.equal(await reason(request(null,{headers:{'x-pack1-mobile-account':'short'}}),fakeQuery()),'mobile_invalid');
  assert.equal(await reason(request(null,{headers:{'x-pack1-mobile-account':STALE}}),fakeQuery()),'mobile_expired');
  assert.equal(await reason(request(null,{headers:{'x-pack1-auth-session':'unknown-token'}}),fakeQuery()),'legacy_expired');
});

// Verified against the deployed Neon runtime with a throwaway probe function:
// three appended Set-Cookie entries arrive at the client as one, and so does
// the Response constructor's array form. Only a single joined header survives,
// which the edge gateway splits apart again. These tests hold the worker to
// that one shape - Node would happily ship several headers and hide the loss.
const body=()=>new Response('{}',{headers:{'content-type':'application/json'}});
const shipped=response=>{
  const lines=response.headers.getSetCookie();
  assert.equal(lines.length,1,'the runtime only ever ships one Set-Cookie header');
  return lines[0].split(COOKIE_SEPARATOR).map(line=>line.split('=')[0]);
};

test('sign-out ships every clear-cookie in the one header the runtime emits',()=>{
  // Stacked the other way round this shipped only the player clear, leaving the
  // revoked HttpOnly account session on a browser that cannot drop it itself.
  assert.deepEqual(shipped(clearPlayerCookie(clearAccountCookies(body()))),
    ['__Host-pack1_account','__Secure-pack1_csrf','__Host-pack1_player']);
});

test('account linking ships the player cookie alongside the rotated session',()=>{
  // The player cookie is written first and the rotated account session second,
  // so this was the one lost: the browser stayed on its pre-link player,
  // account_links stopped matching, and every account surface 401'd.
  assert.deepEqual(shipped(withAccountCookies(withPlayerCookie(body(),'p1_token'),{token:'rotated',csrf:'csrf'})),
    ['__Host-pack1_player','__Host-pack1_account','__Secure-pack1_csrf']);
});

test('a single wrapper still carries both account cookies',()=>{
  assert.deepEqual(shipped(withAccountCookies(body(),{token:'a',csrf:'b'})),
    ['__Host-pack1_account','__Secure-pack1_csrf']);
});

test('account cookies never use Expires, whose comma is the gateway split boundary',()=>{
  const all=[clearPlayerCookie(clearAccountCookies(body())),
    withAccountCookies(withPlayerCookie(body(),'p1_token'),{token:'a',csrf:'b'})];
  for(const response of all)
    assert.doesNotMatch(response.headers.get('set-cookie'),/expires=/i);
});

test('a joined header survives the Headers copy every wrapper makes',()=>{
  const response=clearPlayerCookie(clearAccountCookies(body()));
  const copied=new Response(null,{headers:new Headers(response.headers)});
  assert.equal(copied.headers.get('set-cookie'),response.headers.get('set-cookie'));
});

// Sliding renewal (#auth-persistence). The real SQL runs on PostgreSQL in
// tests/account-session-renewal-postgres.mjs; these hold the contract here.
test('account sessions slide: 60 days without use, 365 days after sign-in',async()=>{
  assert.equal(ACCOUNT_SESSION_IDLE_DAYS,60);
  assert.equal(ACCOUNT_SESSION_MAX_DAYS,365);
  assert.equal(ACCOUNT_SESSION_SECONDS,60*24*60*60);
  assert.match(withAccountCookies(body(),{token:'a',csrf:'b'}).headers.get('set-cookie'),/Max-Age=5184000/);
  let sql='';
  await accountSession(request(accountCookie(LIVE)),async text=>{sql=text;return {rows:[]};},{required:false});
  assert.match(sql,/UPDATE account_sessions r SET expires_at=least\(now\(\)\+interval '60 days',r\.created_at\+interval '365 days'\)/);
  assert.match(sql,/r\.revoked_at IS NULL AND r\.expires_at>now\(\)/,'revoked or expired sessions are never renewed');
  assert.match(sql,/CASE WHEN r\.expires_at<least\(now\(\)\+interval '59 days',r\.created_at\+interval '365 days'\)\s+AND r\.expires_at>=r\.created_at\+interval '7 days'\s+THEN pack1_identity_attachment_allowed\(r\.auth_user_id\) ELSE false END/,
    'renewal is throttled, and the deletion guard runs only when renewal is due');
  assert.doesNotMatch(sql,/SET\s+(r\.)?(session_hash|csrf_hash)\s*=/,'renewal never rotates the token or its CSRF proof');
});

test('rotation keeps the original sign-in time so it cannot reset the 365-day limit',async()=>{
  let sql='',params=[];
  await issueAccountSession(async(text,values)=>{sql=text;params=values;return {rows:[{expires_at:'2099-01-01T00:00:00Z'}]};},
    {user_id:'11111111-1111-4111-8111-111111111111'},{replaceHash:digest(LIVE)});
  assert.match(sql,/prior AS \([\s\S]*SELECT created_at FROM account_sessions[\s\S]*session_hash=\$4 AND auth_user_id=\$2::uuid/);
  assert.match(sql,/least\(now\(\)\+interval '60 days',a\.at\+interval '365 days'\)/);
  assert.equal(params[3],digest(LIVE));
});

const liveAccount={source:'cookie',session_hash:digest(LIVE),csrf_hash:digest(CSRF),expires_at:new Date(Date.now()+30*86400000).toISOString()};
const noSQL=async()=>{throw Error('no SQL expected');};

test('a page load re-sends a matching CSRF cookie unchanged, expiring with the session',async()=>{
  const refresh=await browserSessionRefresh(request(accountCookie(LIVE)+'; __Secure-pack1_csrf='+CSRF),noSQL,liveAccount);
  assert.equal(refresh.token,LIVE);
  assert.equal(refresh.csrf,CSRF);
  assert.equal(refresh.csrfReissued,null);
  assert.ok(Math.abs(refresh.maxAge-30*86400)<5);
  const header=withRefreshedAccountCookies(body(),refresh).headers.get('set-cookie');
  assert.deepEqual(shipped(withRefreshedAccountCookies(body(),refresh)),['__Host-pack1_account','__Secure-pack1_csrf']);
  assert.match(header,/__Host-pack1_account=[^;]+; Path=\/; Max-Age=\d+; Secure; HttpOnly; SameSite=Strict/);
  assert.match(header,/__Secure-pack1_csrf=[^;]+; Path=\/; Domain=packone\.pro; Max-Age=\d+; Secure; SameSite=Strict/);
});

test('a missing CSRF cookie is replaced only if the stored proof is unchanged',async()=>{
  let params=null;
  const swapped=await browserSessionRefresh(request(accountCookie(LIVE)),async(sql,values)=>{
    assert.match(sql,/UPDATE account_sessions SET csrf_hash=\$3\s+WHERE session_hash=\$1 AND csrf_hash=\$2 AND revoked_at IS NULL AND expires_at>now\(\)/);
    params=values;return {rows:[{session_hash:values[0]}]};
  },liveAccount);
  assert.equal(swapped.csrfReissued,'missing');
  assert.deepEqual(params.slice(0,2),[digest(LIVE),digest(CSRF)]);
  assert.equal(params[2],digest(swapped.csrf));
  // Another tab won the swap: keep the account cookie, never ship a stale proof.
  const lost=await browserSessionRefresh(request(accountCookie(LIVE)),async()=>({rows:[]}),liveAccount);
  assert.equal(lost.csrf,null);
  assert.deepEqual(shipped(withRefreshedAccountCookies(body(),lost)),['__Host-pack1_account']);
});

test('cookie refresh never applies to native, legacy, foreign or expired sessions',async()=>{
  assert.equal(await browserSessionRefresh(request(accountCookie(LIVE)),noSQL,{...liveAccount,source:'mobile'}),null);
  assert.equal(await browserSessionRefresh(request(accountCookie(LIVE)),noSQL,{...liveAccount,source:'legacy'}),null);
  assert.equal(await browserSessionRefresh(request(accountCookie(STALE)),noSQL,liveAccount),null);
  assert.equal(await browserSessionRefresh(request(accountCookie(LIVE)),noSQL,{...liveAccount,expires_at:new Date(Date.now()-1000).toISOString()}),null);
  assert.equal(await browserSessionRefresh(request(accountCookie(LIVE)),noSQL,null),null);
});

test('the browser session read refreshes cookies and never fails because of it',()=>{
  const source=readFileSync(new URL('../worker/growth-function.js',import.meta.url),'utf8');
  const start=source.indexOf('async function handleAccount(request)');
  const body=source.slice(start,source.indexOf('\n}',start));
  assert.match(body,/try \{refresh=await browserSessionRefresh\(request,query,auth\);\}\s*catch/);
  assert.match(body,/return withRefreshedAccountCookies\(response,refresh\);/);
});

test('renewed is a real boolean when production returns raw text rows',async()=>{
  // The growth function reads with Neon-Raw-Text-Output, so EXISTS arrives as
  // 't' or 'f'. A truthy 'f' logged a renewal on every request.
  const text=renewed=>async()=>({rows:[{session_hash:digest(LIVE),csrf_hash:digest(CSRF),expires_at:'2099-01-01 00:00:00+00',
    user_id:'11111111-1111-4111-8111-111111111111',email:'qa@example.invalid',name:'QA',renewed}]});
  for(const [raw,expected] of [['f',false],['t',true],[false,false],[true,true],[undefined,false]]) {
    assert.equal((await accountSession(request(accountCookie(LIVE)),text(raw))).renewed,expected,'cookie '+raw);
    assert.equal((await accountSession(request(null,{headers:{'x-pack1-mobile-account':LIVE}}),text(raw))).renewed,expected,'mobile '+raw);
  }
});
