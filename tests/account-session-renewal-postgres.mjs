// Sliding account-session renewal on the guarded disposable local PostgreSQL
// fixture, with the real migrations and the real deletion guard. Time is
// simulated by moving each fixture session's own timestamps, never the clock.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixturePool} from './support/postgres-fixture.mjs';
import {accountSession,browserSessionRefresh,digest,issueAccountSession,revokeAllAccountSessions,withRefreshedAccountCookies} from '../worker/account-session.mjs';

const pool=fixturePool();
const query=(text,values=[])=>pool.query(text,values);
const DAY=86400000;
const users=[];
async function makeUser() {
  const id=randomUUID();
  users.push(id);
  await query('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,true)',[id,'Renewal fixture',id+'@example.invalid']);
  return {user_id:id};
}
const row=async token=>(await query('SELECT created_at,expires_at,revoked_at,csrf_hash FROM account_sessions WHERE session_hash=$1',[digest(token)])).rows[0];
// Age a session: created `created` days ago, expiring `expires` days from now.
const age=(token,created,expires)=>query(
  `UPDATE account_sessions SET created_at=now()-make_interval(secs=>$2::float8*86400),expires_at=now()+make_interval(secs=>$3::float8*86400)
   WHERE session_hash=$1`,[digest(token),created,expires]);
const browser=(token,{csrf=null,method='GET',header=null}={})=>new Request('https://api.packone.pro/v1/account/session',{method,headers:{
  cookie:['__Host-pack1_account='+token,csrf&&'__Secure-pack1_csrf='+csrf].filter(Boolean).join('; '),
  ...(header?{'x-pack1-csrf':header}:{}),
}});
const native=token=>new Request('https://api.packone.pro/v1/mobile/account/session',{headers:{'x-pack1-mobile-account':token}});
const near=(actual,expected,label,ms=60000)=>assert.ok(Math.abs(new Date(actual).getTime()-expected)<ms,
  `${label}: ${new Date(actual).toISOString()} is not near ${new Date(expected).toISOString()}`);

try {
  const auth=await makeUser();

  // A new session gets the 60-day inactivity window.
  const s=await issueAccountSession(query,auth);
  near(s.expiresAt,Date.now()+60*DAY,'issued window');

  // A due session renews in place: same token, same CSRF proof, new expiry.
  await age(s.token,50,10);
  let a=await accountSession(browser(s.token),query);
  assert.equal(a.renewed,true);
  near(a.expires_at,Date.now()+60*DAY,'renewed expiry');
  near((await row(s.token)).expires_at,Date.now()+60*DAY,'stored expiry');
  assert.equal((await row(s.token)).csrf_hash,digest(s.csrf),'renewal never rotates the CSRF proof');

  // Renewal is written at most about once a day.
  a=await accountSession(browser(s.token),query);
  assert.equal(a.renewed,false);

  // Simulated daily use for 400 days stops exactly at the 365-day limit.
  // Each step lets one day pass for this session, then uses it once.
  await age(s.token,0,60);
  let lastValid=0;
  for(let day=1;day<=400;day++) {
    await query("UPDATE account_sessions SET created_at=created_at-interval '1 day',expires_at=expires_at-interval '1 day' WHERE session_hash=$1",[digest(s.token)]);
    const live=await accountSession(browser(s.token),query,{required:false});
    if(!live)break;
    lastValid=day;
  }
  assert.ok(lastValid>=364&&lastValid<=365,'daily use stays signed in until the 365-day limit, last valid day '+lastValid);

  // Native tokens renew through the same path, so installed apps need no release.
  const n=await issueAccountSession(query,auth);
  await age(n.token,40,20);
  a=await accountSession(native(n.token),query);
  assert.equal(a.source,'mobile');
  assert.equal(a.renewed,true);
  near(a.expires_at,Date.now()+60*DAY,'native renewal');

  // 61 days without use: expired, and never brought back.
  const idle=await issueAccountSession(query,auth);
  await age(idle.token,61,-1);
  const idleExpiry=(await row(idle.token)).expires_at.getTime();
  assert.equal(await accountSession(browser(idle.token),query,{required:false}),null);
  await assert.rejects(accountSession(native(idle.token),query),error=>error.status===401&&error.accountSessionReason==='mobile_expired');
  assert.equal((await row(idle.token)).expires_at.getTime(),idleExpiry,'expired sessions are never extended');

  // A revoked session is never extended.
  const revoked=await issueAccountSession(query,auth);
  await age(revoked.token,50,10);
  await query('UPDATE account_sessions SET revoked_at=now() WHERE session_hash=$1',[digest(revoked.token)]);
  assert.equal(await accountSession(browser(revoked.token),query,{required:false}),null);
  near((await row(revoked.token)).expires_at,Date.now()+10*DAY,'revoked expiry unchanged');

  // Concurrent requests on a due session all succeed and write once.
  const busy=await issueAccountSession(query,auth);
  await age(busy.token,50,10);
  const results=await Promise.all(Array.from({length:20},()=>accountSession(browser(busy.token),query)));
  assert.ok(results.every(result=>result.user_id===auth.user_id));
  assert.equal(results.filter(result=>result.renewed).length,1);

  // Rotation (a browser link change) keeps the original sign-in time, so it can
  // never reset the 365-day limit.
  await age(busy.token,364,0.5);
  const originalAuth=(await row(busy.token)).created_at.getTime();
  const rotated=await issueAccountSession(query,auth,{replaceHash:digest(busy.token)});
  assert.ok((await row(busy.token)).revoked_at);
  assert.equal((await row(rotated.token)).created_at.getTime(),originalAuth);
  near(rotated.expiresAt,originalAuth+365*DAY,'rotation stays within the original limit');

  // A pending account deletion is never extended.
  const deleting=await makeUser();
  const d=await issueAccountSession(query,deleting);
  await age(d.token,50,10);
  await query("INSERT INTO account_deletion_operations(auth_user_id,state) VALUES($1::uuid,'pending')",[deleting.user_id]);
  a=await accountSession(browser(d.token),query);
  assert.equal(a.renewed,false);
  near((await row(d.token)).expires_at,Date.now()+10*DAY,'deleting account expiry unchanged');
  await query('DELETE FROM account_deletion_operations WHERE auth_user_id=$1::uuid',[deleting.user_id]);

  // Deliberately short-lived fixture sessions (smoke tests, canaries, Admin
  // fixtures) are never stretched by use: they still end on time.
  const fixture=await issueAccountSession(query,auth);
  await query(`UPDATE account_sessions SET created_at=now()-interval '30 minutes',expires_at=now()+interval '90 minutes'
    WHERE session_hash=$1`,[digest(fixture.token)]);
  a=await accountSession(browser(fixture.token),query);
  assert.equal(a.renewed,false);
  near((await row(fixture.token)).expires_at,Date.now()+90*60000,'short-lived fixture expiry unchanged');
  // A pre-change seven-day session still renews.
  const legacy=await issueAccountSession(query,auth);
  await query(`UPDATE account_sessions SET created_at=now()-interval '6 days',expires_at=now()+interval '1 day'
    WHERE session_hash=$1`,[digest(legacy.token)]);
  a=await accountSession(native(legacy.token),query);
  assert.equal(a.renewed,true);
  near(a.expires_at,Date.now()+60*DAY,'seven-day session renewed');

  // Browser cookies: a matching CSRF cookie is re-sent unchanged, with both
  // cookies expiring exactly with the server session.
  const w=await issueAccountSession(query,auth);
  a=await accountSession(browser(w.token,{csrf:w.csrf}),query);
  let refresh=await browserSessionRefresh(browser(w.token,{csrf:w.csrf}),query,a);
  assert.equal(refresh.csrf,w.csrf);
  assert.equal(refresh.csrfReissued,null);
  assert.ok(Math.abs(refresh.maxAge-60*86400)<120);
  const header=withRefreshedAccountCookies(new Response('{}'),refresh).headers.get('set-cookie');
  assert.match(header,new RegExp(`__Host-pack1_account=${w.token}; Path=/; Max-Age=${refresh.maxAge}; Secure; HttpOnly; SameSite=Strict`));
  assert.match(header,new RegExp(`__Secure-pack1_csrf=${w.csrf}; Path=/; Domain=packone.pro; Max-Age=${refresh.maxAge}; Secure; SameSite=Strict`));
  assert.doesNotMatch(header,/Expires=/,'the gateway splits joined cookies on commas');

  // A missing CSRF cookie is repaired once, even when two tabs race.
  const stale=await accountSession(browser(w.token),query);
  const tabs=await Promise.all([0,1].map(()=>browserSessionRefresh(browser(w.token),query,stale)));
  const winners=tabs.filter(tab=>tab.csrf);
  assert.equal(winners.length,1,'exactly one tab receives the new proof');
  assert.equal(winners[0].csrfReissued,'missing');
  assert.ok(tabs.every(tab=>tab.token===w.token&&tab.maxAge>0),'both tabs keep the account cookie');
  assert.equal((await row(w.token)).csrf_hash,digest(winners[0].csrf));
  // The repaired proof is accepted by a protected write; the old one is not.
  await accountSession(browser(w.token,{method:'POST',header:winners[0].csrf}),query);
  await assert.rejects(accountSession(browser(w.token,{method:'POST',header:w.csrf}),query),error=>error.status===403);

  // A mismatched CSRF cookie is replaced too.
  a=await accountSession(browser(w.token),query);
  refresh=await browserSessionRefresh(browser(w.token,{csrf:w.csrf}),query,a);
  assert.equal(refresh.csrfReissued,'mismatch');

  // Refresh never applies to another session's token, a native session or a
  // revoked one.
  assert.equal(await browserSessionRefresh(browser(s.token),query,a),null);
  assert.equal(await browserSessionRefresh(native(n.token),query,await accountSession(native(n.token),query)),null);

  // Password change and deletion still revoke every session, renewed or not.
  const revokedAll=await revokeAllAccountSessions(query,auth.user_id);
  assert.ok(revokedAll.revoked>=3);
  assert.equal(await accountSession(browser(w.token),query,{required:false}),null);
  await assert.rejects(accountSession(native(n.token),query),error=>error.status===401);

  console.log('Account-session renewal verified on PostgreSQL.');
} finally {
  if(users.length) {
    await query('DELETE FROM account_sessions WHERE auth_user_id=ANY($1::uuid[])',[users]);
    await query('DELETE FROM neon_auth."user" WHERE id=ANY($1::uuid[])',[users]);
  }
  await pool.end();
}
