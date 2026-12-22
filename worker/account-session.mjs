import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';

export const ACCOUNT_COOKIE='__Host-pack1_account';
export const CSRF_COOKIE='__Secure-pack1_csrf';
export const PLAYER_COOKIE='__Host-pack1_player';
// Sessions slide: a session used at least once every 60 days stays signed in,
// up to 365 days after the credential was first authenticated. Renewal extends
// the existing row in place, so the token, its CSRF proof and every installed
// native build keep working without rotation. A revoked or expired session is
// never renewed.
export const ACCOUNT_SESSION_IDLE_DAYS=60;
export const ACCOUNT_SESSION_MAX_DAYS=365;
export const ACCOUNT_SESSION_SECONDS=ACCOUNT_SESSION_IDLE_DAYS*24*60*60;
// Write at most about once a day per session, however often it is used.
const RENEW_AFTER_DAYS=1;
const IDLE=`interval '${ACCOUNT_SESSION_IDLE_DAYS} days'`;
const MAX=`interval '${ACCOUNT_SESSION_MAX_DAYS} days'`;
const RENEW_BELOW=`interval '${ACCOUNT_SESSION_IDLE_DAYS-RENEW_AFTER_DAYS} days'`;
// Only sessions issued with an ordinary lifetime slide. Smoke tests and canaries
// insert deliberately short-lived sessions (one or two hours, some for Admin);
// using one must not stretch it to 60 days.
const RENEWABLE_LIFETIME=`interval '7 days'`;
// One statement reads the session and, only when renewal is due, extends it.
// The CASE keeps the deletion guard (which takes the account's advisory lock)
// off ordinary requests. Under concurrency PostgreSQL re-checks the UPDATE's
// conditions on the locked row, so simultaneous requests write once.
const sessionLookup=columns=>`WITH found AS MATERIALIZED (
      SELECT ${columns.map(c=>'s.'+c).join(',')},s.expires_at current_expires_at,u.id user_id,u.email,u.name
      FROM account_sessions s JOIN neon_auth."user" u ON u.id=s.auth_user_id
      WHERE s.session_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now()
      LIMIT 1
    ), renewed AS (
      UPDATE account_sessions r SET expires_at=least(now()+${IDLE},r.created_at+${MAX})
      FROM found f
      WHERE r.session_hash=f.session_hash AND r.revoked_at IS NULL AND r.expires_at>now()
        AND CASE WHEN r.expires_at<least(now()+${RENEW_BELOW},r.created_at+${MAX})
            AND r.expires_at>=r.created_at+${RENEWABLE_LIFETIME}
          THEN pack1_identity_attachment_allowed(r.auth_user_id) ELSE false END
      RETURNING r.expires_at
    )
    SELECT ${columns.map(c=>'f.'+c).join(',')},f.user_id,f.email,f.name,
      coalesce((SELECT expires_at FROM renewed),f.current_expires_at) expires_at,
      EXISTS(SELECT 1 FROM renewed) renewed
    FROM found f`;
// Production reads rows as raw text, where a boolean arrives as 't' or 'f'
// (and 'f' is truthy). Normalize at the source so callers get a real boolean.
const sqlTrue=value=>value===true||value==='t'||value==='true';
const SAFE_METHODS=new Set(['GET','HEAD','OPTIONS']);

export const digest=value=>createHash('sha256').update(String(value||'')).digest('hex');

function cookieValue(request,name) {
  const raw=String(request.headers.get('cookie')||'');
  for(const part of raw.split(';')) {
    const index=part.indexOf('=');
    if(index<0)continue;
    if(part.slice(0,index).trim()===name) {
      // A malformed percent-escape is untrusted input, not a server error.
      try { return decodeURIComponent(part.slice(index+1).trim()); }
      catch { return null; }
    }
  }
  return null;
}

function validOpaque(value) {
  return /^[A-Za-z0-9_-]{43}$/.test(String(value||''));
}

function sameDigest(a,b) {
  if(!/^[a-f0-9]{64}$/.test(a||'')||!/^[a-f0-9]{64}$/.test(b||''))return false;
  return timingSafeEqual(Buffer.from(a),Buffer.from(b));
}

export function accountCookie(request) {
  const value=cookieValue(request,ACCOUNT_COOKIE);
  return validOpaque(value)?value:null;
}

export function playerCookie(request) {
  const value=cookieValue(request,PLAYER_COOKIE);
  return /^p1_[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/i.test(String(value||''))?value:null;
}

export function csrfCookie(request) {
  const value=cookieValue(request,CSRF_COOKIE);
  return validOpaque(value)?value:null;
}

export function mobileAccountToken(request) {
  const value=String(request.headers.get('x-pack1-mobile-account')||'');
  return validOpaque(value)?value:null;
}

export function requireTrustedOrigin(request,allowed) {
  if(!(allowed instanceof Set)||allowed.size===0)throw Object.assign(Error('Trusted origin policy unavailable.'),{status:503});
  const origin=request.headers.get('origin');
  if(!origin||!allowed.has(origin))throw Object.assign(Error('Origin not allowed.'),{status:403});
  return origin;
}

export async function accountSession(request,query,{required=true,allowLegacy=true,csrf=true}={}) {
  const opaque=accountCookie(request);
  if(opaque) {
    const hash=digest(opaque);
    const result=await query(sessionLookup(['session_hash','csrf_hash']),[hash]);
    const account=result.rows[0];
    if(account) {
      if(csrf&&!SAFE_METHODS.has(request.method)) {
        const supplied=String(request.headers.get('x-pack1-csrf')||'');
        const valid=validOpaque(supplied);
        if(!valid||!sameDigest(digest(supplied),account.csrf_hash)) {
          // Reasons are server-only diagnostics. Never log or return the proof.
          const reason=!supplied?'missing':!valid?'invalid':'mismatch';
          throw Object.assign(Error('Account request could not be verified.'),{status:403,accountCsrfReason:reason});
        }
      }
      return {...account,renewed:sqlTrue(account.renewed),source:'cookie'};
    }
    // A cookie that matches no row carries no information. It is HttpOnly, so a
    // browser holding a revoked or expired one cannot clear it, and treating it
    // as a hard failure locked guest-capable surfaces, sign-out and the legacy
    // migration below. Fall through and let the caller's own rules decide.
  }
  const mobileRaw=String(request.headers.get('x-pack1-mobile-account')||'');
  if(mobileRaw) {
    const mobile=mobileAccountToken(request);
    if(!mobile)throw Object.assign(Error('Account session expired.'),{status:401,accountSessionReason:'mobile_invalid'});
    const result=await query(sessionLookup(['session_hash']),[digest(mobile)]);
    const account=result.rows[0];
    if(!account)throw Object.assign(Error('Account session expired.'),{status:401,accountSessionReason:'mobile_expired'});
    return {...account,renewed:sqlTrue(account.renewed),source:'mobile'};
  }

  if(allowLegacy) {
    const token=String(request.headers.get('x-pack1-auth-session')||'').slice(0,512);
    if(token) {
      const result=await query(`SELECT s.token,s."expiresAt" expires_at,u.id user_id,u.email,u.name
        FROM neon_auth.session s JOIN neon_auth."user" u ON u.id=s."userId"
        WHERE s.token=$1 AND s."expiresAt">now() LIMIT 1`,[token]);
      if(result.rows[0])return {...result.rows[0],source:'legacy'};
      throw Object.assign(Error('Account session expired.'),{status:401,accountSessionReason:'legacy_expired'});
    }
  }
  // The reason is for server-side logs only; the response stays the same.
  if(required)throw Object.assign(Error(opaque?'Account session expired.':'Account session required.'),{status:401,accountSessionReason:opaque?'stale_cookie':'missing'});
  return null;
}

export async function issueAccountSession(query,auth,{replaceHash=null}={}) {
  if(!auth?.user_id)throw Error('Cannot issue account session without a user.');
  const token=randomBytes(32).toString('base64url');
  const csrf=randomBytes(32).toString('base64url');
  const result=await query(`WITH allowed AS MATERIALIZED (
      SELECT 1 WHERE pack1_identity_attachment_allowed($2::uuid)
    ), prior AS (
      -- A rotation continues the replaced credential: it keeps the original
      -- authentication time, so rotating can never reset the 365-day limit.
      SELECT created_at FROM account_sessions
      WHERE $4::text IS NOT NULL AND session_hash=$4 AND auth_user_id=$2::uuid
        AND revoked_at IS NULL AND expires_at>now()
    ), revoked AS (
      UPDATE account_sessions SET revoked_at=COALESCE(revoked_at,now())
      WHERE $4::text IS NOT NULL AND session_hash=$4 AND revoked_at IS NULL
        AND EXISTS(SELECT 1 FROM allowed)
    ), inserted AS (
      INSERT INTO account_sessions(session_hash,auth_user_id,csrf_hash,created_at,expires_at)
      SELECT $1,$2::uuid,$3,a.at,least(now()+${IDLE},a.at+${MAX})
      FROM allowed CROSS JOIN (SELECT coalesce((SELECT created_at FROM prior),now()) at) a
      RETURNING expires_at
    ) SELECT expires_at FROM inserted`,[digest(token),auth.user_id,digest(csrf),replaceHash]);
  if(!result.rows[0]?.expires_at)
    throw Object.assign(Error('This account is being deleted.'),{status:409,code:'ACCOUNT_DELETING'});
  return {token,csrf,expiresAt:result.rows[0].expires_at};
}

export async function revokeAllAccountSessions(query,authUserId) {
  const id=String(authUserId||'');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
    throw Object.assign(Error('Unambiguous Auth user identity required.'),{status:500});
  const result=await query(
    'UPDATE account_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE auth_user_id=$1::uuid AND revoked_at IS NULL',
    [id],
  );
  return {authUserId:id,revoked:Number(result?.rowCount||0)};
}

export async function revokeAccountSession(query,account) {
  if(!account)return;
  if(['cookie','mobile'].includes(account.source)&&account.session_hash)
    await query('UPDATE account_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE session_hash=$1',[account.session_hash]);
  if(account.source==='legacy'&&account.token)
    await query('DELETE FROM neon_auth.session WHERE token=$1',[account.token]);
}

export async function consumeNeonSession(query,token) {
  if(token)await query('DELETE FROM neon_auth.session WHERE token=$1',[token]);
}

// Keep a browser's cookies alive for exactly as long as its server session.
// The CSRF cookie is scoped to packone.pro, so the browser sends it here too:
// a matching value is re-sent unchanged. A missing or mismatched one is
// replaced with a fresh proof, swapped only if the stored proof is still the
// one this request saw, so two tabs repairing at once cannot leave the cookie
// and the database disagreeing. SameSite=Strict keeps cross-site pages from
// reaching this path, and HttpOnly/CORS keep them from reading the result.
export async function browserSessionRefresh(request,query,account) {
  if(account?.source!=='cookie'||!account.session_hash||!account.csrf_hash)return null;
  const token=accountCookie(request);
  if(!token||!sameDigest(digest(token),account.session_hash))return null;
  const maxAge=Math.floor((new Date(account.expires_at).getTime()-Date.now())/1000);
  if(!(maxAge>0))return null;
  const current=csrfCookie(request);
  if(current&&sameDigest(digest(current),account.csrf_hash))return {token,csrf:current,maxAge,csrfReissued:null};
  const csrf=randomBytes(32).toString('base64url');
  const swapped=await query(`UPDATE account_sessions SET csrf_hash=$3
    WHERE session_hash=$1 AND csrf_hash=$2 AND revoked_at IS NULL AND expires_at>now()
    RETURNING session_hash`,[account.session_hash,account.csrf_hash,digest(csrf)]);
  const reason=current?'mismatch':'missing';
  return swapped.rows?.length?{token,csrf,maxAge,csrfReissued:reason}:{token,csrf:null,maxAge,csrfReissued:null};
}

export function withRefreshedAccountCookies(response,refresh) {
  if(!refresh)return response;
  const lines=[`${ACCOUNT_COOKIE}=${encodeURIComponent(refresh.token)}; Path=/; Max-Age=${refresh.maxAge}; Secure; HttpOnly; SameSite=Strict`];
  if(refresh.csrf)lines.push(`${CSRF_COOKIE}=${encodeURIComponent(refresh.csrf)}; Path=/; Domain=packone.pro; Max-Age=${refresh.maxAge}; Secure; SameSite=Strict`);
  return withCookies(response,lines);
}

function cookieLines(session) {
  const maxAge=ACCOUNT_SESSION_SECONDS;
  return [
    `${ACCOUNT_COOKIE}=${encodeURIComponent(session.token)}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Strict`,
    `${CSRF_COOKIE}=${encodeURIComponent(session.csrf)}; Path=/; Domain=packone.pro; Max-Age=${maxAge}; Secure; SameSite=Strict`,
  ];
}

// This runtime serializes only the LAST Set-Cookie entry when a response
// carries several, however they were written - verified against the deployed
// functions: three appended cookies arrive as one, and the Response
// constructor's array form behaves the same. The only shape that survives is a
// single header whose value joins the cookies, which edge/gateway.mjs splits
// back into separate Set-Cookie headers for the browser. Two consequences:
// cookies here must use Max-Age and never Expires, whose value contains the
// comma the gateway splits on; and browsers must reach these functions through
// the gateway, which the first-party configuration already requires.
export const COOKIE_SEPARATOR=', ';

export function withCookies(response,lines) {
  const headers=new Headers(response.headers);
  const carried=headers.get('set-cookie');
  headers.set('set-cookie',[...(carried?[carried]:[]),...lines].join(COOKIE_SEPARATOR));
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}

export function withAccountCookies(response,session) {
  return withCookies(response,cookieLines(session));
}

export function withPlayerCookie(response,token,maxAge=365*24*60*60) {
  return withCookies(response,[`${PLAYER_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Strict`]);
}

export function clearPlayerCookie(response) {
  return withCookies(response,[`${PLAYER_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`]);
}

export function clearAccountCookies(response) {
  return withCookies(response,[
    `${ACCOUNT_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`,
    `${CSRF_COOKIE}=; Path=/; Domain=packone.pro; Max-Age=0; Secure; SameSite=Strict`,
  ]);
}
