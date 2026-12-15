const TOKEN_KEY = 'pack1-api-session-v1';
const AUTH_TOKEN_KEY = 'pack1-auth-session-v1';
export const ACCOUNT_SIGNAL_KEY = 'pack1-account-signal-v1';
const NAME_KEY = 'pack1-player-name-v1';
const CSRF_COOKIE = '__Secure-pack1_csrf';
const GOOGLE_RETURN = 'https://packone.pro/?auth=google';
const ACCOUNT_RETURN = 'https://packone.pro/';
let sessionPromise = null, migrationPromise = null, identityRetired = false;
let accountSignalCounter = 0;

function baseUrl() { return String(window.PACK1_API?.growthUrl || window.PACK1_API?.url || '').replace(/\/$/, ''); }
function draftUrl() { return String(window.PACK1_API?.draftRunUrl || '').replace(/\/$/, ''); }
function authBase() { return String(window.PACK1_API?.authBase || '').replace(/\/$/, ''); }
export function firstPartyAuthEnabled() { return window.PACK1_API?.firstParty === true; }
function loadPackToken() { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } }
function loadAuthToken() { try { return localStorage.getItem(AUTH_TOKEN_KEY); } catch { return null; } }
function displayName() { try { return localStorage.getItem(NAME_KEY) || 'Pack Player'; } catch { return 'Pack Player'; } }
function cookie(name) {
  if(typeof document==='undefined')return null;
  for(const part of String(document.cookie||'').split(';')) {
    const index=part.indexOf('=');
    if(index>=0&&part.slice(0,index).trim()===name) {
      try { return decodeURIComponent(part.slice(index+1).trim()); }
      catch { return null; }
    }
  }
  return null;
}
export function accountCsrfToken() { return firstPartyAuthEnabled()?cookie(CSRF_COOKIE):null; }
export function hasAccountSession() { return firstPartyAuthEnabled()?Boolean(accountCsrfToken()):Boolean(loadAuthToken()); }
// Compatibility helper for callers that only need a signed-in hint. In the
// first-party path this never exposes an account credential.
export const storedAccountToken = () => firstPartyAuthEnabled()?(hasAccountSession()?'first-party':''):loadAuthToken();
function accountSignalNonce() {
  accountSignalCounter += 1;
  const random=globalThis.crypto?.randomUUID?.()||Math.random().toString(36).slice(2);
  return `${Date.now().toString(36)}-${accountSignalCounter.toString(36)}-${random}`;
}
export function signalAccountChange({storage=globalThis.localStorage,target=globalThis}={}) {
  const payload=JSON.stringify({nonce:accountSignalNonce()});
  try { storage?.setItem?.(ACCOUNT_SIGNAL_KEY,payload); } catch {}
  try { if(typeof Event==='function')target?.dispatchEvent?.(new Event('packone-account-changed')); } catch {}
  return payload;
}
// A plain flag, with no identity in it, that this browser has been signed in.
// It lets a guest screen say "You're signed out" instead of implying the player
// never had an account. Explicit sign-out and account deletion clear it.
const SIGNED_IN_BEFORE_KEY='pack1-signed-in-before-v1';
export function rememberSignedIn({storage=globalThis.localStorage}={}) {try{storage?.setItem?.(SIGNED_IN_BEFORE_KEY,'1');}catch{}}
export function forgetSignedIn({storage=globalThis.localStorage}={}) {try{storage?.removeItem?.(SIGNED_IN_BEFORE_KEY);}catch{}}
export function wasSignedIn({storage=globalThis.localStorage}={}) {try{return storage?.getItem?.(SIGNED_IN_BEFORE_KEY)==='1';}catch{return false;}}
function clearLegacyAuth() {
  try { localStorage.removeItem(AUTH_TOKEN_KEY); } catch {}
  signalAccountChange();
}
export function savePackToken(token) { try { localStorage.setItem(TOKEN_KEY, token); } catch {} return token; }
export function packApiConfigured() { return /^https:\/\//.test(baseUrl()); }

function csrfHeaders(method,headers) {
  if(firstPartyAuthEnabled()&&!['GET','HEAD','OPTIONS'].includes(method)) {
    const csrf=accountCsrfToken();
    if(csrf)headers.set('x-pack1-csrf',csrf);
  }
  return headers;
}

async function raw(path,{method='GET',body,headers=new Headers(),credentials=firstPartyAuthEnabled()?'include':'omit',keepalive=false}={}) {
  const response=await fetch(`${baseUrl()}${path}`,{
    method,
    headers:csrfHeaders(method,new Headers(headers)),
    body:body===undefined?undefined:JSON.stringify(body),
    credentials,
    keepalive,
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok) {
    const retryHeader=response.headers.get('retry-after');
    const parsedRetry=Number(retryHeader);
    throw Object.assign(new Error(data.error||data.message||`Pack 1 API failed (${response.status}).`),{
      status:response.status,
      code:data.code||null,
      retryAfter:Number(data.retryAfter)>0?Math.ceil(Number(data.retryAfter)):(Number.isFinite(parsedRetry)&&parsedRetry>0?Math.ceil(parsedRetry):null),
    });
  }
  return data;
}

async function migrateLegacyPlayer() {
  const legacy=loadPackToken();
  if(!legacy||!firstPartyAuthEnabled())return false;
  try {
    await raw('/v1/player/migrate',{method:'POST',body:{},headers:new Headers({'content-type':'application/json','x-pack1-player-session':legacy})});
    try { localStorage.removeItem(TOKEN_KEY); } catch {}
    return true;
  } catch(error) {
    // Only a 401 proves the stored guest token is unusable, so only then is it
    // safe to drop. Anything else is environmental and must not reject: this
    // runs ahead of every authenticated call, and throwing here would fail the
    // whole client instead of letting the player-session call report the fault.
    if(error?.status===401) { try { localStorage.removeItem(TOKEN_KEY); } catch {} }
    return false;
  }
}

async function ensureBrowserPlayerSession() {
  await migrateLegacyPlayer();
  return raw('/v1/player/session',{method:'POST',body:{displayName:displayName()},headers:new Headers({'content-type':'application/json'})});
}

export async function ensurePackSession() {
  if(identityRetired)throw Object.assign(new Error('This browser identity was retired by account deletion.'),{status:410,code:'ACCOUNT_DELETED'});
  if(firstPartyAuthEnabled()) {
    if(sessionPromise)return sessionPromise;
    // An error can hide a committed creation whose response/cookie was lost.
    // Background consumers share that failure for this page. A gateway quota
    // denial proves no backend creation ran and can be attempted later. The
    // explicit Try again reload and proven events-401 recovery remain available.
    sessionPromise=ensureBrowserPlayerSession().catch(error=>{
      if(error?.status===429&&error?.code==='network_rate_limited')sessionPromise=null;
      throw error;
    });
    return sessionPromise;
  }
  const existing=loadPackToken();
  if(existing)return existing;
  if(sessionPromise)return sessionPromise;
  sessionPromise=createLegacyPackSession().finally(()=>{sessionPromise=null;});
  return sessionPromise;
}

async function createLegacyPackSession() {
  if(!packApiConfigured())throw new Error('Pack 1 API unavailable.');
  const response=await fetch(`${baseUrl()}/v1/session`,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({displayName:displayName()}),
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.token)throw new Error(data.error||'Could not create Pack 1 guest session.');
  return savePackToken(data.token);
}

async function migrateLegacyAccount() {
  if(!firstPartyAuthEnabled())return false;
  const legacy=loadAuthToken();
  if(!legacy)return false;
  await ensurePackSession();
  try {
    await raw('/v1/account/migrate',{method:'POST',body:{},headers:new Headers({'content-type':'application/json','x-pack1-auth-session':legacy})});
    clearLegacyAuth();
    return true;
  } catch(error) {
    if(error?.status===401||error?.status===403) {
      clearLegacyAuth();
      return false;
    }
    throw error;
  }
}

async function ensureMigrations() {
  if(!firstPartyAuthEnabled())return;
  if(migrationPromise)return migrationPromise;
  migrationPromise=(async()=>{await ensurePackSession();await migrateLegacyAccount();})().finally(()=>{migrationPromise=null;});
  return migrationPromise;
}

async function api(path,{method='GET',body,auth=true,authSession=null}={}) {
  if(!packApiConfigured())throw new Error('Pack 1 API unavailable.');
  if(firstPartyAuthEnabled()) {
    if(auth)await ensurePackSession();
    const headers=new Headers({'content-type':'application/json'});
    return raw(path,{method,body,headers,keepalive:path==='/v1/events'});
  }
  const headers=new Headers({'content-type':'application/json'});
  if(auth)headers.set('authorization',`Bearer ${await ensurePackSession()}`);
  if(authSession)headers.set('x-pack1-auth-session',authSession);
  const response=await fetch(`${baseUrl()}${path}`,{method,headers,body:body===undefined?undefined:JSON.stringify(body),keepalive:path==='/v1/events'});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw Object.assign(new Error(data.error||`Pack 1 API failed (${response.status}).`),{status:response.status,code:data.code||null});
  return data;
}

// A 401 on events means the cached player session is no longer valid (cookie
// lost or identity retired). Re-establish it and resend the same batch once per
// page, so a recoverable 401 does not drop analytics. Once per page bounds the
// extra player-session calls from clients that never keep the cookie.
let eventSessionRecoveryUsed=false;
export async function sendEvents(events) {
  if(!packApiConfigured())return null;
  try{return await api('/v1/events',{method:'POST',body:{events},auth:true});}
  catch(error) {
    if(error?.status!==401||eventSessionRecoveryUsed||identityRetired)return null;
    eventSessionRecoveryUsed=true;
    sessionPromise=null;
    if(!firstPartyAuthEnabled()){try{localStorage.removeItem(TOKEN_KEY);}catch{}}
    try{return await api('/v1/events',{method:'POST',body:{events},auth:true});}catch{return null;}
  }
}
export async function loadRemoteStats() {
  if(!packApiConfigured())return null;
  try{return await api('/v1/stats',{auth:true});}catch{return null;}
}
export async function loadAccountDailyDates() {
  if(!packApiConfigured())return [];
  if(firstPartyAuthEnabled()) {
    try {await ensureMigrations();const data=await api('/v1/account/daily-dates',{auth:false});return Array.isArray(data.dates)?data.dates:[];} catch{return [];}
  }
  const authSession=loadAuthToken();
  if(!authSession)return [];
  try {const data=await api('/v1/account/daily-dates',{auth:false,authSession});return Array.isArray(data.dates)?data.dates:[];}catch{return [];}
}
export async function linkAccount(authSessionToken=loadAuthToken(),{validateDailyRunId=null}={}) {
  if(firstPartyAuthEnabled()) {
    await ensureMigrations();
    const data=await api('/v1/account/link-browser',{method:'POST',body:{...(validateDailyRunId?{validateDailyRunId}:{})},auth:true});
    return data;
  }
  if(!authSessionToken)throw new Error('Account session required.');
  const data=await api('/v1/account/link',{method:'POST',body:{...(validateDailyRunId?{validateDailyRunId}:{})},auth:true,authSession:authSessionToken});
  if(data.token)savePackToken(data.token);
  return data;
}

export async function loadDailyStatus() {
  const base=draftUrl();
  if(firstPartyAuthEnabled()) {
    await ensureMigrations();
    const response=await fetch(`${base}/v1/daily-status`,{credentials:'include',signal:AbortSignal.timeout(15000)});
    if(response.status===404)return loadMyProfile();
    const data=await response.json();
    if(!response.ok)throw Error(data.error||'Daily progress is unavailable.');
    return data;
  }
  const token=await ensurePackSession(),auth=loadAuthToken();
  const response=await fetch(`${base}/v1/daily-status`,{headers:{authorization:`Bearer ${token}`,...(auth?{'x-pack1-auth-session':auth}:{})},signal:AbortSignal.timeout(15000)});
  if(response.status===404)return loadMyProfile();
  const data=await response.json();
  if(!response.ok)throw Error(data.error||'Daily progress is unavailable.');
  return data;
}

export async function loadMyProfile(){return api('/v1/profile/me',{auth:true});}
export async function loadMyPastRankings({period='season',before=null}={}) {
  const firstParty=firstPartyAuthEnabled();
  const authSession=firstParty?null:loadAuthToken();
  if(firstParty)await ensureMigrations();
  else if(!authSession)throw new Error('Sign in to view past rankings.');
  const params=new URLSearchParams({period});
  if(before)params.set('before',before);
  return api('/v1/profile/rankings?'+params.toString(),{auth:true,authSession});
}
export async function loadMyInsights({environment='mixed',period='all',page=1}={}) {
  const query=new URLSearchParams({environment,period});
  if(page!==1)query.set('page',String(page));
  return api('/v1/profile/insights?'+query.toString(),{auth:true});
}
export async function loadPublicProfile(profileKey){return api(`/v1/profile/${encodeURIComponent(profileKey)}`,{auth:false});}
export async function updateProfile({displayName,profilePublic,favoriteSetId,showcaseAchievement,acceptPublicIdentityTerms}={}) {
  const body={};
  if(displayName!==undefined)body.displayName=String(displayName??'');
  if(typeof profilePublic==='boolean')body.profilePublic=profilePublic;
  if(favoriteSetId!==undefined)body.favoriteSetId=favoriteSetId;
  if(showcaseAchievement!==undefined)body.showcaseAchievement=showcaseAchievement;
  if(acceptPublicIdentityTerms===true)body.acceptPublicIdentityTerms=true;
  if(firstPartyAuthEnabled())await ensureMigrations();
  else if(!loadAuthToken())throw new Error('Sign in to change account settings.');
  const data=await api('/v1/profile',{method:'PATCH',body,auth:true,authSession:firstPartyAuthEnabled()?null:loadAuthToken()});
  if(data?.player?.display_name){try{localStorage.setItem(NAME_KEY,data.player.display_name);}catch{}}
  return data;
}
export async function reportPublicProfile(profileKey,{reason='other',details=''}={}) {
  if(!/^[a-f0-9]{16}$/.test(String(profileKey||'')))throw new Error('Invalid public profile.');
  if(firstPartyAuthEnabled())await ensureMigrations();
  else if(!loadAuthToken())throw new Error('Sign in to report a public profile.');
  return api(`/v1/profile/${encodeURIComponent(profileKey)}/report`,{
    method:'POST',body:{reason,details},auth:true,authSession:firstPartyAuthEnabled()?null:loadAuthToken(),
  });
}
export async function blockPublicProfile(profileKey) {
  if(!/^[a-f0-9]{16}$/.test(String(profileKey||'')))throw new Error('Invalid public profile.');
  if(firstPartyAuthEnabled())await ensureMigrations();
  else if(!loadAuthToken())throw new Error('Sign in to block a public profile.');
  return api(`/v1/profile/${encodeURIComponent(profileKey)}/block`,{
    method:'POST',body:{},auth:true,authSession:firstPartyAuthEnabled()?null:loadAuthToken(),
  });
}
export async function loadProfileHistory({profileKey=null,cursor=null,limit=25}={}) {
  const params=new URLSearchParams({limit:String(limit)});
  if(cursor)params.set('cursor',String(cursor));
  const path=profileKey?`/v1/profile/${encodeURIComponent(profileKey)}/history?${params}`:`/v1/profile/history?${params}`;
  return api(path,{auth:!profileKey});
}
export async function lookupPublicProfiles(names) {
  const unique=[...new Set((names||[]).map(name=>String(name||'').trim()).filter(Boolean))].slice(0,100);
  if(!unique.length||!packApiConfigured())return {};
  try {const data=await api('/v1/profile-lookup',{method:'POST',body:{names:unique},auth:false});return data?.profiles&&typeof data.profiles==='object'?data.profiles:{};}catch{return {};}
}

export function accountAuthCompleted(data,{firstParty=firstPartyAuthEnabled()}={}) {
  if(data?.verificationRequired===true)return false;
  return firstParty?Boolean(data?.session):Boolean(data?.token);
}

export async function authRequest(path,{method='GET',body}={}) {
  if(firstPartyAuthEnabled()) {
    const mapped=path==='/sign-up/email'?'/v1/account/signup':path==='/sign-in/email'?'/v1/account/signin':null;
    if(!mapped)throw new Error('Unsupported account request.');
    return api(mapped,{method,body,auth:false});
  }
  const base=authBase();if(!/^https:\/\//.test(base))throw new Error('Account provider is not configured.');
  const response=await fetch(`${base}${path}`,{
    method,headers:body===undefined?{}:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.message||data.error||`Account request failed (${response.status}).`);
  return data;
}

export async function loadDailyReminders() {
  await ensureMigrations();
  return api('/v1/account/reminders',{auth:false});
}
export async function saveDailyReminders(settings) {
  await ensureMigrations();
  return api('/v1/account/reminders',{method:'PATCH',body:settings,auth:false});
}
export async function getAuthSession() {
  if(firstPartyAuthEnabled()) {
    try {
      await ensureMigrations();
      const data=await api('/v1/account/session',{auth:false});
      return data?.user?data:null;
    } catch(error) {
      // Only a 401 means this browser has no account session. A 403 or any
      // other failure leaves the sign-in in place and reads as unavailable.
      if(error?.status===401)return null;
      throw error;
    }
  }
  const token=loadAuthToken();
  if(!token||!packApiConfigured())return null;
  try {
    const data=await api('/v1/account/session',{auth:false,authSession:token});
    return data?.user?data:null;
  } catch(error) {
    if(error?.status===401||error?.status===403){clearLegacyAuth();return null;}
    throw error;
  }
}
export async function loadPatreonStatus() {
  if(firstPartyAuthEnabled()) {
    try {await ensureMigrations();return await api('/v1/patreon/status',{auth:false});}
    catch(error){if(error?.status===401)return {configured:false,connected:false,capabilities:[]};throw error;}
  }
  const authSession=loadAuthToken();
  if(!authSession)return {configured:false,connected:false,capabilities:[]};
  return api('/v1/patreon/status',{auth:false,authSession});
}
export async function connectPatreon() {
  if(firstPartyAuthEnabled()){await ensureMigrations();return api('/v1/patreon/connect',{method:'POST',body:{},auth:false});}
  const authSession=loadAuthToken();if(!authSession)throw new Error('Sign in before connecting Patreon.');
  return api('/v1/patreon/connect',{method:'POST',body:{},auth:false,authSession});
}
export async function disconnectPatreon() {
  let data;
  if(firstPartyAuthEnabled()){await ensureMigrations();data=await api('/v1/patreon/disconnect',{method:'POST',body:{},auth:false});}
  else {
    const authSession=loadAuthToken();if(!authSession)throw new Error('Sign in before disconnecting Patreon.');
    data=await api('/v1/patreon/disconnect',{method:'POST',body:{},auth:false,authSession});
  }
  signalAccountChange();
  return data;
}

export async function signUpAccount({name,email,password}) {
  const firstParty=firstPartyAuthEnabled();
  const body=firstParty
    ? {email,password}
    : {name:String(name||'Pack One Player'),email,password};
  const data=await authRequest('/sign-up/email',{method:'POST',body});
  if(firstParty)signalAccountChange();
  else if(data?.token){try{localStorage.setItem(AUTH_TOKEN_KEY,data.token);}catch{}signalAccountChange();}
  return data;
}
export async function signInAccount({email,password}) {
  const firstParty=firstPartyAuthEnabled();
  const data=await authRequest('/sign-in/email',{method:'POST',body:{email,password,rememberMe:true}});
  if(firstParty)signalAccountChange();
  else if(data?.token){try{localStorage.setItem(AUTH_TOKEN_KEY,data.token);}catch{}signalAccountChange();}
  return data;
}

export async function requestVerificationEmail(email) {
  return api('/v1/account/send-verification-email',{method:'POST',body:{email:String(email||'')},auth:false});
}

export async function requestPasswordReset(email) {
  return api('/v1/account/request-password-reset',{method:'POST',body:{email:String(email||'')},auth:false});
}

export async function resetPassword({token,newPassword}) {
  return api('/v1/account/reset-password',{method:'POST',body:{token:String(token||''),newPassword:String(newPassword||'')},auth:false});
}

export async function changeAccountPassword({currentPassword,newPassword}) {
  if(!firstPartyAuthEnabled())throw new Error('Password management requires the secure account session.');
  await ensureMigrations();
  const data=await api('/v1/account/password-change',{
    method:'POST',
    body:{currentPassword:String(currentPassword||''),newPassword:String(newPassword||'')},
    auth:false,
  });
  clearLegacyAuth();
  return data;
}
export async function startAppleDeletionVerification() {
  if(!firstPartyAuthEnabled())throw new Error('Account deletion requires the secure account session.');
  await ensureMigrations();
  const data=await api('/v1/account/delete/apple/start',{
    method:'POST',
    body:{confirm:true},
    auth:false,
  });
  let target=null;
  try {target=new URL(String(data?.url||''));} catch {}
  if(!target||target.protocol!=='https:'||target.hostname!=='appleid.apple.com')
    throw new Error('Apple verification is temporarily unavailable.');
  location.assign(target.toString());
}

export async function completeAppleDeletion() {
  if(!firstPartyAuthEnabled())throw new Error('Account deletion requires the secure account session.');
  const handoff=new URL(location.href).searchParams.get('appleDeleteHandoff');
  if(!handoff)throw new Error('Apple verification did not return a deletion proof.');
  await ensureMigrations();
  const data=await api('/v1/account/delete/apple/finish',{
    method:'POST',
    body:{confirm:true,handoffToken:handoff},
    auth:false,
  });
  identityRetired=true;
  sessionPromise=null;
  migrationPromise=null;
  clearLegacyAuth();
  try {
    for(const key of [TOKEN_KEY,NAME_KEY,'pack1-game-history-v2','pack1-daily-history-v1'])localStorage.removeItem(key);
  } catch {}
  return data;
}

export async function startAccountDeletionVerification() {
  if(!firstPartyAuthEnabled())throw new Error('Account deletion requires the secure account session.');
  await ensureMigrations();
  try {
    return await api('/v1/account/delete/verification/start',{
      method:'POST',
      body:{confirm:true},
      auth:false,
    });
  } catch(error) {
    const status=Number(error?.status||0);
    if(!status||(([403,404].includes(status))&&!error?.code)) {
      throw Object.assign(new Error('Account deletion verification is temporarily unavailable. Please try again.'),{
        status:503,code:'DELETION_VERIFICATION_UNAVAILABLE',
      });
    }
    throw error;
  }
}
export async function deleteAccount({currentPassword,code}={}) {
  if(!firstPartyAuthEnabled())throw new Error('Account deletion requires the secure account session.');
  await ensureMigrations();
  const body={confirm:true};
  if(currentPassword!==undefined)body.currentPassword=String(currentPassword||'');
  if(code!==undefined)body.code=String(code||'');
  const data=await api('/v1/account/delete',{
    method:'POST',
    body,
    auth:false,
  });
  // The deletion tombstone is committed before this response. From this point
  // onward this document must never recreate a player/account identity (for
  // example from analytics flushes during navigation).
  identityRetired=true;
  sessionPromise=null;
  migrationPromise=null;
  clearLegacyAuth();
  try {
    for(const key of [TOKEN_KEY,NAME_KEY,'pack1-game-history-v2','pack1-daily-history-v1'])localStorage.removeItem(key);
  } catch {}
  sessionPromise=null;
  return data;
}

export async function startAppleSignIn() {
  if(!firstPartyAuthEnabled())throw new Error('Sign in with Apple is not available on this release yet.');
  await ensurePackSession();
  const data=await raw('/v1/account/apple/start',{
    method:'POST',
    body:{},
    headers:new Headers({'content-type':'application/json'}),
  });
  let target=null;
  try {target=new URL(String(data?.url||''));} catch {}
  if(!target||target.protocol!=='https:'||target.hostname!=='appleid.apple.com')
    throw new Error('Sign in with Apple is temporarily unavailable.');
  location.assign(target.toString());
}

export async function completeAppleSignIn() {
  if(!firstPartyAuthEnabled())throw new Error('Sign in with Apple is not available on this release yet.');
  const handoff=new URL(location.href).searchParams.get('appleHandoff');
  if(!handoff)throw new Error('Apple sign in did not return a Pack One handoff.');
  await ensurePackSession();
  const data=await raw('/v1/account/apple/finish',{
    method:'POST',
    body:{handoffToken:handoff},
    headers:new Headers({'content-type':'application/json'}),
  });
  clearLegacyAuth();
  return data;
}

export async function startGoogleSignIn() {
  if(!firstPartyAuthEnabled())throw new Error('Google sign in is not available on this release yet.');
  await ensurePackSession();
  const provider=authBase();if(!/^https:\/\//.test(provider))throw new Error('Google sign in is temporarily unavailable.');
  const response=await fetch(`${provider}/sign-in/social`,{
    method:'POST',
    headers:{'content-type':'application/json'},
    credentials:'include',
    body:JSON.stringify({
      provider:'google',
      callbackURL:GOOGLE_RETURN,
      newUserCallbackURL:GOOGLE_RETURN,
      errorCallbackURL:ACCOUNT_RETURN+'?auth=google-error',
      disableRedirect:true,
    }),
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.message||data.error||'Google sign in is temporarily unavailable.');
  let target=null;
  try {target=new URL(String(data?.url||''));} catch {}
  if(!target||target.protocol!=='https:')throw new Error('Google sign in is temporarily unavailable.');
  location.assign(target.toString());
}

export async function completeEmailVerification() {
  if(!firstPartyAuthEnabled())return getAuthSession();
  await ensurePackSession();
  const provider=authBase();
  if(!/^https:\/\//.test(provider))throw new Error('Email verification is temporarily unavailable.');
  const verifier=new URL(location.href).searchParams.get('neon_auth_session_verifier');
  const suffix=verifier?'?neon_auth_session_verifier='+encodeURIComponent(verifier):'';
  const sessionResponse=await fetch(provider+'/get-session'+suffix,{
    credentials:'include',
    headers:{accept:'application/json'},
  });
  const data=await sessionResponse.json().catch(()=>({}));
  if(sessionResponse.status===401||sessionResponse.status===403||!data?.session?.token||!data?.user)return null;
  if(!sessionResponse.ok)throw new Error(data.message||data.error||'Email verification could not establish your account session.');
  await raw('/v1/account/migrate',{
    method:'POST',
    body:{},
    headers:new Headers({'content-type':'application/json','x-pack1-auth-session':data.session.token}),
  });
  clearLegacyAuth();
  return {user:data.user,session:data.session};
}

export async function completeGoogleSignIn() {
  if(!firstPartyAuthEnabled())throw new Error('Google sign in is not available on this release yet.');
  const verifier=new URL(location.href).searchParams.get('neon_auth_session_verifier');
  if(!verifier)throw new Error('Google sign in did not return a session verifier.');
  await ensurePackSession();
  const provider=authBase();if(!/^https:\/\//.test(provider))throw new Error('Google sign in is temporarily unavailable.');
  const sessionResponse=await fetch(`${provider}/get-session?neon_auth_session_verifier=${encodeURIComponent(verifier)}`,{
    credentials:'include',
    headers:{accept:'application/json'},
  });
  const data=await sessionResponse.json().catch(()=>({}));
  if(!sessionResponse.ok||!data?.session?.token||!data?.user)
    throw new Error(data.message||data.error||'Google sign in could not be finalized.');
  await raw('/v1/account/migrate',{
    method:'POST',
    body:{},
    headers:new Headers({'content-type':'application/json','x-pack1-auth-session':data.session.token}),
  });
  clearLegacyAuth();
  return {user:data.user,session:data.session};
}
export async function signOutAccount() {
  // Finish any migration already underway, but do not create a new player or
  // initiate another account migration just to sign out.
  if(firstPartyAuthEnabled()) {
    if(migrationPromise)await migrationPromise.catch(()=>{});
    if(sessionPromise)await sessionPromise.catch(()=>{});
    const result=await api('/v1/account/signout',{method:'POST',body:{},auth:false});
    if(result?.ok!==true)throw Error('Could not confirm sign-out. Try again.');
  } else {
    const token=loadAuthToken();
    if(token) {
      const result=await api('/v1/account/signout',{method:'POST',body:{},auth:false,authSession:token});
      if(result?.ok!==true)throw Error('Could not confirm sign-out. Try again.');
    }
  }
  // Publish the identity change only after storage and the cached session have
  // been cleared. A failed request must not appear to be a successful logout.
  try {
    for(const key of [AUTH_TOKEN_KEY,TOKEN_KEY,NAME_KEY,SIGNED_IN_BEFORE_KEY,'pack1-game-history-v2','pack1-daily-history-v1'])localStorage.removeItem(key);
  } catch {}
  sessionPromise=null;
  signalAccountChange();
  return {ok:true};
}

export async function loadResultsPreferences(){await ensureMigrations();return api('/v1/account/results',{auth:false});}
export async function saveResultsPreferences(settings){await ensureMigrations();return api('/v1/account/results',{method:'PATCH',body:settings,auth:false});}
