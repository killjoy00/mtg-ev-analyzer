import {standardGameResultSql} from './custom-practice-stats.mjs';
import {resultsRoute} from './results-privacy.mjs';
import {weeklyPublisherRoute} from './weekly-publisher.mjs';
import {resultsEmailRoute,resultsDeliveryConfiguration} from './results-email-delivery.mjs';
import { RETIRED_MODES_MESSAGE } from './retired-modes.mjs';
import {observedRoute,tagBackendResponse,observedDatabaseCall} from './backend-diagnostics.mjs';
import {createHmac} from 'node:crypto';
import {reminderRoute,revokeReminderSessionDevices,reminderReadiness,reminderDatabaseReason} from './daily-reminders.mjs';
import {retryRolledBackQuery} from './database-retry.mjs';
import {releaseMetadata} from './release.mjs';
import {guardIngress} from './ingress-auth.mjs';
import {requestAttribution,PRODUCT_PLATFORM_EVENTS} from './platform-attribution.mjs';
import {classifyRejectedOrigin} from './origin-telemetry.mjs';
import {consumePlayerLimit} from './request-limits.mjs';
import {AUTH_LIMIT_CLASS,RATE_LIMIT_CLASS_HEADER} from '../launch-alert-policy.mjs';
import {readJson} from './request-json.mjs';
import {gameDateKey} from '../game-date.mjs';
import {currentSeasonForPlayer,pastRankingsForPlayer} from './draft-run-season.mjs';
import {loadDraftRunInsights,loadDraftRunInsightDecision} from './draft-run-insights.mjs';
import {handlePatreon} from './patreon.mjs';
import {handleAppleSubscriptions} from './apple-subscriptions.mjs';
import {createGooglePlayRuntime} from './google-play-runtime-config.mjs';
import {handleGooglePlaySubscriptions,runGooglePlayMaintenance} from './google-play-routes.mjs';
import {accountSession,browserSessionRefresh,clearAccountCookies,clearPlayerCookie,consumeNeonSession,digest,issueAccountSession,requireTrustedOrigin,revokeAccountSession,revokeAllAccountSessions,withAccountCookies,withPlayerCookie,withRefreshedAccountCookies} from './account-session.mjs';
import {accountRuntimeConfig} from './account-config.mjs';
import {clearCredentialLimit,consumeCredentialLimit,trustedCredentialNetwork} from './account-credential-limits.mjs';
import {consumeDeletionVerification,createDeletionVerification,deletionEmailConfigured,deletionEmailForAuth} from './account-deletion-verification.mjs';
import {beginDeletion,cleanupPackOne,deletedPlayerTombstone,deletionEnabled,deletionRecoveryKey,finishProviderPhase,loadDeletionOperation,maintenanceBatch,markProviderUserEmailVerified,removeProviderUser,stuckDeletion,sweepExpiredVerification,verificationSweepEnabled} from './account-deletion.mjs';
import {verifyDeletionMaintenanceToken} from './account-deletion-auth.mjs';
import {neonTriggerInvocationHeader,verifyNeonScheduleTrigger} from './neon-trigger.mjs';
import {DAILY_SOCIAL_TRIGGER_NAME,dispatchDailySocialFromNeon} from './daily-social-dispatch.mjs';
import {reconcilePatreonWatchdog} from './patreon-reconciliation-watchdog.mjs';
import {reconcilePlayerCacheWatchdog,reconcileFilteredPracticeWatchdog} from './player-cache-watchdog.mjs';
import {inspectLaunchCoverageFreshness} from './launch-watcher-stale.mjs';
import {SITE_MONITOR_TRIGGER_NAME,runSiteMonitor} from './site-monitor.mjs';
import {reconcileLaunchWatcherAlert} from './launch-watcher-alert.mjs';
import {launchWatcherRecoveryConfigured,launchWatcherRecoveryNeedsUrgentAlert,reconcileLaunchWatcherCadence,reconcileLaunchWatcherDispatch} from './launch-watcher-dispatch.mjs';
import {campaignLinkPublishConfigured,handleCampaignLinkPublish} from './campaign-link-publish.mjs';
import {handleCreatorChallengePublication,handleCreatorChallengePurge,requestCreatorPrivacyRetirement} from './creator-challenge-publish.mjs';
import {CREATOR_PRIVACY_WITHDRAWN_SQL} from './creator-challenges.mjs';
import {handleAdminAccountDeletion} from './admin-account-deletion.mjs';
import {handleAdminUsernameChange} from './admin-username-change.mjs';
import {maintainServingReadiness} from './corpus-readiness.mjs';
import {PLACEHOLDER_USERNAME,isPlaceholderUsername,isUsernameConflict,normalizeDisplayName as normalizeName,rethrowUsernameConflict} from './username.mjs';
import {rankingIdentityStatus,requireOwnedPlayerSession} from './account-identity.mjs';
import {PUBLIC_IDENTITY_TERMS_VERSION,assertPublicDisplayNameAllowed,normalizedReportDetails,normalizedReportReason,publicIdentityEligibility,publicIdentityHidden,publicIdentityTermsCurrent} from './public-identity-safety.mjs';
import {handleMobileVersionCheck} from './mobile-version.mjs';
import {APPLE_NATIVE_CLIENT_ID,APPLE_REDIRECT_URI,APPLE_WEB_CLIENT_ID,appleAuthorizeUrl,appleConfigured,markApplePasswordEstablished,resolveAppleAccount,revokeAppleAuthorization,sanitizeAppleFirstName,storeAppleRefreshToken,verifyAppleAuthorization} from './apple-auth.mjs';
const ACCOUNT_CONFIG=accountRuntimeConfig();
const ALLOWED_ORIGINS=ACCOUNT_CONFIG.allowedOrigins;
const TOKEN_PREFIX = 'p1_';
const NEON_AUTH_BASE=ACCOUNT_CONFIG.authBase;
const ACCOUNT_RETURN='https://packone.pro/';
const PASSWORD_ACCOUNT_NAME='Pack One Player';
const MOBILE_GOOGLE_CALLBACK='https://api.packone.pro/growth/v1/mobile/account/google/callback';
const MOBILE_GOOGLE_RETURN='packone://account';
const PROFILE_KEY_RE = /^[a-f0-9]{16}$/;
const DAILY_RUN_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const DELETION_TRIGGER_NAMES=new Set(['pack1-account-deletion-maintenance']);
const SITE_MONITOR_TRIGGER_NAMES=new Set([SITE_MONITOR_TRIGGER_NAME]);
const PLAY_TRIGGER_NAMES=new Set(['pack1-google-play-fast','pack1-google-play-discovery']);
// Initialization is local only: no provider network call until a verified route.
const PLAY_RUNTIME=createGooglePlayRuntime();
const SOCIAL_TRIGGER_NAMES=new Set([DAILY_SOCIAL_TRIGGER_NAME]);
let signingKeyCache = { at: 0, key: null };

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control':'no-store' },
  });
}

function cors(request) {
  const origin = request.headers.get('origin');
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'access-control-allow-headers': 'authorization,content-type,x-pack1-auth-session,x-pack1-csrf',
    'access-control-allow-credentials': 'true',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

function withCors(response, request) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(cors(request))) headers.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function dbUrl() {
  const url = new URL(process.env.DATABASE_URL);
  const parts = url.hostname.split('.');
  parts[0] = 'api';
  return `https://${parts.join('.')}/sql`;
}

async function query(sql, params = []) {
  return retryRolledBackQuery(()=>observedDatabaseCall(async onResponseHeaders=>{
    const response = await fetch(dbUrl(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'Neon-Connection-String': process.env.DATABASE_URL,
        'Neon-Raw-Text-Output': 'true',
        'Neon-Array-Mode': 'true',
      },
      body: JSON.stringify({ query: sql, params: params.map((value) => (value == null ? null : String(value))) }),
    });
    onResponseHeaders(response.status);
    if (!response.ok) throw dbError(response.status, await response.text());
    const data = await response.json();
    const names = (data.fields || []).map((field) => field.name);
    return {
      rows: (data.rows || []).map((row) => Object.fromEntries(row.map((value, index) => [names[index], value]))),
      rowCount: Number(data.rowCount || 0),
    };
  }));
}

// Constraint violations are part of the contract, not just a failure: callers
// translate a username collision into a user-facing conflict, so the Postgres
// error identity has to survive the HTTP hop.
function dbError(status, text) {
  let detail = {};
  try { detail = JSON.parse(text) || {}; } catch {}
  const constraint=detail.constraint||detail.constraint_name||
    String(detail.message||'').match(/\bunique constraint "([A-Za-z_][A-Za-z0-9_$]{0,62})"/)?.[1]||null;
  const reason=reminderDatabaseReason(detail.message)||(['RESULTS_EMAIL_UNVERIFIED','RESULTS_EMAIL_SUPPRESSED','RESULTS_NOTICE_PERIOD'].includes(detail.message)?detail.message:null)||
    (detail.message==='Pick removal history is append-only'?'Pick removal history is append-only':
      typeof detail.message==='string'&&detail.message.startsWith('Latest Set Daily on ')&&detail.message.includes(' references unvalidated regular set ')
        ?'Latest Set Daily references unvalidated regular set.':null);
  // Keep the adapter contract without copying a provider response (which can
  // include SQL parameters) into exception logs. Internal metadata is readable
  // by retry/conflict handlers but omitted from ordinary error inspection.
  return Object.defineProperties(new Error(`Database query failed (${status}).${reason?' '+reason:''}`), {
    pgCode: {value:/^[0-9A-Z]{5}$/.test(String(detail.code||''))?String(detail.code):null,writable:true,configurable:true},
    pgConstraint: {value:constraint?String(constraint):null,writable:true,configurable:true},
  });
}

function bool(value) {
  return value === true || value === 1 || value === '1' || value === 't' || value === 'true';
}

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function base64Url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

async function secret() {
  const result = await query("SELECT value FROM settings WHERE key='player_secret'");
  if (!result.rows[0]?.value) throw new Error('Player token secret unavailable.');
  return result.rows[0].value;
}

async function signingKey() {
  if(signingKeyCache.key&&Date.now()-signingKeyCache.at<60000)return signingKeyCache.key;
  const key=await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(await secret()),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign','verify'],
  );
  signingKeyCache={at:Date.now(),key};return key;
}
async function signature(id) {
  return base64Url(await crypto.subtle.sign('HMAC', await signingKey(), new TextEncoder().encode(id)));
}

async function tokenFor(id) {
  return `${TOKEN_PREFIX}${id}.${await signature(id)}`;
}

async function verifyToken(value) {
  const raw = String(value || '');
  if (!raw.startsWith(TOKEN_PREFIX)) return null;
  const [id, supplied] = raw.slice(TOKEN_PREFIX.length).split('.');
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id || '') || !/^[A-Za-z0-9_-]{43}$/.test(supplied||'')) return null;
  return await crypto.subtle.verify('HMAC',await signingKey(),Buffer.from(supplied,'base64url'),new TextEncoder().encode(id))?id:null;
}

async function player(request, required = true, {accountTransition=false, readOnly=false}={}) {
  const header = request.headers.get('authorization') || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
  let id = await verifyToken(bearer);
  let reason = !bearer ? 'missing' : id ? null : 'invalid';
  if(id&&await deletedPlayerTombstone(query,id)){id=null;reason='retired';}
  // A signed player bearer is a guest credential, not a replacement for an
  // authenticated account. Credential-establishment/link paths deliberately
  // opt out because they separately authenticate and authorize the transition.
  if(id&&!accountTransition){
    try {await requireOwnedPlayerSession(request,query,id,{csrf:!readOnly});}
    catch(error){
      if(!required&&error?.status===401){id=null;reason='account_required';}
      else throw error;
    }
  }
  // The reason is for server-side logs only (#803); the response stays generic.
  if (required && !id) throw Object.assign(new Error('Player session required.'), { status: 401, playerSessionReason: reason });
  return id;
}

// Low-cardinality, PII-free description of a rejected player or account session (#803).
function sessionRejection(event,request,reason) {
  const path=new URL(request.url).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}|[0-9a-f]{16,}/gi,':id').slice(0,80);
  const client=request.headers.has('x-pack1-mobile-account')?'native_account':request.headers.get('origin')?'browser':'no_origin';
  return {event,reason:String(reason||'unknown'),path,client,release_commit:releaseMetadata().release_commit};
}
export const playerSessionRejection=(request,reason)=>sessionRejection('player_session_rejected',request,reason);
export const accountSessionRejection=(request,reason)=>sessionRejection('account_session_rejected',request,reason);

// A browser nickname must never overwrite an owned username: the client replays
// whatever localStorage holds, so an established account would otherwise have
// its public identity replaced by a stale name, or collide with the owner of it.
async function upsertPlayer(id, name) {
  const displayName = normalizeName(name || PLACEHOLDER_USERNAME);
  const result = await query(
    `INSERT INTO players(id,display_name) VALUES($1::uuid,$2)
     ON CONFLICT(id) DO UPDATE SET
       display_name=CASE WHEN players.username_owned THEN players.display_name ELSE EXCLUDED.display_name END,
       updated_at=now()
     RETURNING display_name`,
    [id, displayName],
  );
  return result.rows[0]?.display_name || displayName;
}

// Claiming an account makes the name this browser was already using a real
// identity, but only when nobody owns it yet. A taken name is left unowned so
// linking always succeeds; the player then has to rename to publish a profile.
// Signing in carries the Public Identity rules notice, so no separate
// acceptance step gates the claim; prohibited names never claim, and neither
// does an identity with moderation history (a restore never re-owns the old
// name; the player saves a name explicitly).
async function reserveUsername(playerId) {
  const current=(await query(
    `SELECT display_name,public_identity_hidden_at
     FROM players WHERE id=$1::uuid LIMIT 1`,[playerId],
  )).rows[0];
  if(!current||publicIdentityHidden(current)||isPlaceholderUsername(current.display_name))return false;
  try { assertPublicDisplayNameAllowed(current.display_name); }
  catch { return false; }
  try {
    const updated=await query(
      `UPDATE players p SET username_owned=true,updated_at=now()
       WHERE p.id=$1::uuid
         AND NOT p.username_owned
         AND p.public_identity_hidden_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public_identity_moderation_actions m WHERE m.target_player_id=p.id)
         AND pack1_username_key(p.display_name) <> pack1_username_key($2)
         AND NOT EXISTS (
           SELECT 1 FROM players other
           WHERE other.id <> p.id AND other.username_owned
             AND pack1_username_key(other.display_name)=pack1_username_key(p.display_name)
         )
       RETURNING id`,
      [playerId, PLACEHOLDER_USERNAME],
    );
    return Boolean(updated.rows[0]);
  } catch (error) {
    if (!isUsernameConflict(error)) throw error;
    return false;
  }
}

async function authSession(request,options={}) {
  const auth=await accountSession(request,query,options);
  // At most one line per session per day: renewal is throttled in SQL.
  if(auth?.renewed)console.log(JSON.stringify({event:'account_session_renewed',client:auth.source,release_commit:releaseMetadata().release_commit}));
  return auth;
}

async function neonAuth(path,{method='GET',body}={}) {
  const response=await fetch(NEON_AUTH_BASE+path,{
    method,
    headers:{origin:ACCOUNT_CONFIG.providerOrigin,...(body===undefined?{}:{'content-type':'application/json'})},
    body:body===undefined?undefined:JSON.stringify(body),
    redirect:'manual',
    signal:AbortSignal.timeout(15000),
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok) {
    const retryHeader=response.headers.get('x-retry-after')||response.headers.get('retry-after');
    const parsedRetry=Number(retryHeader);
    throw Object.assign(Error(data.message||data.error||`Account request failed (${response.status}).`),{
      status:response.status,
      providerCode:data.code||null,
      providerRetryAfter:Number.isFinite(parsedRetry)&&parsedRetry>0?Math.ceil(parsedRetry):null,
    });
  }
  return data;
}

function providerCookie(response,fallback='') {
  const raw=String(response.headers.get('set-cookie')||'');
  const first=raw.split(/,(?=\s*[^;,]+=)/)[0]?.split(';')[0]?.trim();
  return first||fallback;
}

async function neonAuthSession(path,{method='POST',body,cookie=''}={}) {
  const response=await fetch(NEON_AUTH_BASE+path,{
    method,
    headers:{
      origin:ACCOUNT_CONFIG.providerOrigin,
      accept:'application/json',
      ...(body===undefined?{}:{'content-type':'application/json'}),
      ...(cookie?{cookie}:{}),
    },
    body:body===undefined?undefined:JSON.stringify(body),
    redirect:'manual',
    signal:AbortSignal.timeout(15000),
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw Object.assign(Error(data.message||data.error||`Account request failed (${response.status}).`),{
    status:response.status,providerCode:data.code||null,providerCookie:providerCookie(response,cookie),
  });
  return {data,cookie:providerCookie(response,cookie)};
}

function authIdentity(data) {
  const token=data?.token||data?.session?.token;
  const user=data?.user;
  if(!token||!user?.id)return null;
  return {token,user,user_id:user.id,email:user.email||null,name:user.name||null};
}

async function establishAccount(data,{replaceHash=null}={}) {
  const auth=authIdentity(data);
  if(!auth)return null;
  const session=await issueAccountSession(query,auth,{replaceHash});
  await consumeNeonSession(query,auth.token);
  return {auth,session};
}

function accountJson(auth,session,status=200) {
  const response=json({user:{id:auth.user_id,email:auth.email,name:auth.name},session:{expiresAt:session.expiresAt}},status);
  return withAccountCookies(response,session);
}

function props(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const output = {};
  const allowed=new Set(['mode','set','destination_set','share_scope','seed','daily','challenge','outcome','score','grade','period','type','round','surface','method','context','kind','own','public','achievement','environments','total','percentile','source','campaign','medium','referrer_host','account','run_id','session_id','target_score','opponent_score','card','affiliate']);
  for (const [key, item] of Object.entries(value).slice(0, 20)) {
    if (!allowed.has(key)) continue;
    if (key==='share_scope'&&!['single','all_three'].includes(item)) continue;
    if (key==='destination_set'&&!['mixed','latest','powered-cube'].includes(item)) continue;
    if (['string', 'number', 'boolean'].includes(typeof item) || item == null) {
      output[key] = typeof item === 'string' ? item.slice(0, 240) : item;
    }
  }
  return output;
}

function previousDateKey(dateKey, days = 1) {
  const date = new Date(`${dateKey}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function computeStreak(dateKeys, todayKey = gameDateKey()) {
  const completed = new Set((dateKeys || []).filter(Boolean));
  if (!completed.size) return 0;
  const start = completed.has(todayKey) ? todayKey : previousDateKey(todayKey);
  if (!completed.has(start)) return 0;
  let streak = 0;
  let cursor = start;
  while (completed.has(cursor)) {
    streak += 1;
    cursor = previousDateKey(cursor);
  }
  return streak;
}

async function liveEnvironmentIds() {
  // This is the lifecycle authority also used by Admin and the serving catalog.
  // Never silently switch back to the static historical replay list.
  const result = await query("SELECT set_id FROM draft_run_environment_policy WHERE status='Live' ORDER BY set_id");
  return new Set(result.rows.map(row => String(row.set_id)));
}

function countAchievement(id, label, description, current, target) {
  const safeCurrent = Math.max(0, num(current));
  const safeTarget = Math.max(1, num(target, 1));
  return {
    id,
    label,
    description,
    unlocked: safeCurrent >= safeTarget,
    current: Math.min(safeCurrent, safeTarget),
    target: safeTarget,
    progress_text: `${Math.min(safeCurrent, safeTarget)}/${safeTarget}`,
  };
}

function flagAchievement(id, label, description, unlocked, progressText = '') {
  return {
    id,
    label,
    description,
    unlocked: Boolean(unlocked),
    current: unlocked ? 1 : 0,
    target: 1,
    progress_text: progressText || (unlocked ? 'Unlocked' : 'Locked'),
  };
}

function buildAchievements({ summary, bySet, byMode, streak, dailyHistory, environmentTotal }) {
  const games = num(summary.games);
  const environmentsPlayed = num(summary.environments_played);
  const bestScore = num(summary.best_score);
  const challengeWins = num(summary.challenge_wins);
  const cube = bySet.find((row) => row.set_id === 'powered-cube');
  const draftRun = byMode.find((row) => row.mode === 'draft_run');
  const finalizedPercentiles = dailyHistory.filter(row=>row.final!==false).map((row) => num(row.percentile, 0)).filter((value) => value > 0);
  const bestPercentile = finalizedPercentiles.length ? Math.min(...finalizedPercentiles) : null;
  const topTenFinishes = finalizedPercentiles.filter((value) => value <= 10).length;
  const specialist = [...bySet].filter((row) => num(row.games) >= 5)
    .sort((a,b)=>num(b.average_score)-num(a.average_score)||num(b.games)-num(a.games))[0] || null;
  const specialistUnlocked = Boolean(specialist && num(specialist.average_score) >= 85);
  const specialistProgress = specialist
    ? `${String(specialist.set_id || '').toUpperCase()} · ${num(specialist.average_score).toFixed(1)} avg over ${num(specialist.games)} appearances`
    : '5 appearances · 85+ average';
  const archiveComplete = environmentTotal > 0
    ? countAchievement('archive_complete', 'Archive Complete', 'Play every environment currently available in Pack One.', environmentsPlayed, environmentTotal)
    : flagAchievement('archive_complete', 'Archive Complete', 'Play every environment currently available in Pack One.', false, 'Catalog temporarily unavailable');

  return [
    countAchievement('first', 'First Pack', 'Complete your first scored Pack One game.', games, 1),
    countAchievement('ten_games', 'Settling In', 'Complete 10 scored games.', games, 10),
    countAchievement('fifty_games', 'Draft Regular', 'Complete 50 scored games.', games, 50),
    countAchievement('hundred_games', 'Century', 'Complete 100 scored games.', games, 100),
    countAchievement('first_run','First Draft Run','Finish all eight decisions in a Draft Run.',num(draftRun?.games),1),
    countAchievement('ten_runs','Ten Runs','Finish ten Draft Runs.',num(draftRun?.games),10),
    flagAchievement('run_specialist','Draft Run Specialist','Average 80+ across at least 20 Draft Runs.',num(draftRun?.games)>=20&&num(draftRun?.average_score)>=80,`${Math.min(num(draftRun?.games),20)}/20 runs · ${num(draftRun?.average_score).toFixed(1)} avg`),
    flagAchievement('set_specialist','Set Specialist','Average 85+ across at least five appearances in one environment.',specialistUnlocked,specialistProgress),
    flagAchievement('perfect', 'Perfect 100', 'Post a 100-point result.', bestScore >= 100, `${bestScore}/100 best`),
    countAchievement('streak3', 'Three in a Row', 'Complete ranked Daily Challenges on three consecutive game days.', streak, 3),
    countAchievement('streak7', 'One-Week Heater', 'Reach a seven-day Daily streak.', streak, 7),
    countAchievement('streak30', 'Daily Ritual', 'Reach a 30-day Daily streak.', streak, 30),
    countAchievement('explorer5', 'Archive Explorer', 'Play five different environments.', environmentsPlayed, 5),
    countAchievement('explorer10', 'Format Traveler', 'Play ten different environments.', environmentsPlayed, 10),
    countAchievement('explorer20', 'Deep Archive', 'Play twenty different environments.', environmentsPlayed, 20),
    archiveComplete,
    countAchievement('cube_first', 'Power Nine', 'Complete a Powered Cube Pack Run.', num(cube?.games), 1),
    countAchievement('cube_ten', 'Cube Regular', 'Complete ten Powered Cube Pack Runs.', num(cube?.games), 10),
    countAchievement('challenge5', 'Five Up', 'Beat the target score in five challenges.', challengeWins, 5),
    countAchievement('challenge25', 'Table Captain', 'Beat the target score in twenty-five challenges.', challengeWins, 25),
    flagAchievement('top25', 'Top Quarter', 'Finish in the top 25% of a Daily leaderboard with at least 10 players.', bestPercentile != null && bestPercentile <= 25, bestPercentile ? `Top ${bestPercentile}% best` : 'No qualifying Daily yet'),
    flagAchievement('top10', 'Top Ten Percent', 'Finish in the top 10% of a Daily leaderboard with at least 10 players.', bestPercentile != null && bestPercentile <= 10, bestPercentile ? `Top ${bestPercentile}% best` : 'No qualifying Daily yet'),
    countAchievement('top10_repeat','Repeat Contender','Finish in the top 10% on three finalized Daily leaderboards with at least 10 players.',topTenFinishes,3),
    flagAchievement('top1', 'One Percent', 'Finish in the top 1% of a Daily leaderboard with at least 10 players.', bestPercentile === 1, bestPercentile ? `Top ${bestPercentile}% best` : 'No qualifying Daily yet'),
  ];
}

async function dailyHistoryFor(playerId) {
  const result = await query(
    `WITH mine AS (
       SELECT challenge_date,set_id,mode,score,grade,created_at
       FROM scores
       WHERE player_id=$1::uuid
     )
     SELECT m.challenge_date::text date,m.set_id,m.mode,m.score,m.grade,m.created_at,
            b.total,b.rank,b.through_ties
     FROM mine m
     CROSS JOIN LATERAL (
       SELECT count(*) total,1+count(*) FILTER(WHERE x.score>m.score) rank,
              count(*) FILTER(WHERE x.score>=m.score) through_ties
       FROM scores x WHERE x.challenge_date=m.challenge_date AND x.set_id=m.set_id AND x.mode=m.mode
     ) b
     ORDER BY m.challenge_date DESC,m.created_at DESC`,
    [playerId],
  );
  return result.rows.map((row) => {
    const total = num(row.total);
    const rank = num(row.rank, 1);
    return {
      date: row.date,
      set_id: row.set_id,
      mode: row.mode,
      score: num(row.score),
      grade: row.grade,
      rank,
      total,
      percentile: total >= 10 ? Math.max(1, Math.ceil((num(row.through_ties) / total) * 100)) : null,
      final: row.date < gameDateKey(),
    };
  });
}

async function profileMetaByPlayer(playerId) {
  const result = await query(
    `SELECT p.display_name,p.profile_key,p.profile_public,p.favorite_set_id,p.showcase_achievement,p.username_owned,
            p.public_identity_terms_version,p.public_identity_terms_accepted_at,p.public_identity_hidden_at,p.public_identity_hidden_reason,
            EXISTS(SELECT 1 FROM account_links a WHERE a.player_id=p.id) claimed
     FROM players p
     WHERE p.id=$1::uuid
     LIMIT 1`,
    [playerId],
  );
  return result.rows[0] || null;
}

async function profileMetaByKey(profileKey,{viewerPlayerId=null,ignoreBlock=false}={}) {
  const result = await query(
    `SELECT p.id::text player_id,p.display_name,p.profile_key,p.profile_public,p.favorite_set_id,p.showcase_achievement
     FROM players p
     WHERE p.profile_key=$1
       AND p.profile_public=true
       AND p.username_owned=true
       AND p.public_identity_hidden_at IS NULL
       AND ($2::uuid IS NULL OR $3::boolean OR NOT EXISTS (
         SELECT 1 FROM public_identity_blocks b WHERE b.blocker_player_id=$2::uuid AND b.target_player_id=p.id
       ))
     LIMIT 1`,
    [profileKey,viewerPlayerId,ignoreBlock],
  );
  return result.rows[0] || null;
}

async function currentSeasonForProfile(playerId) {
  try {
    return await currentSeasonForPlayer(query,playerId);
  } catch(error) {
    console.error(JSON.stringify({
      event:'profile_current_season_unavailable',
      error_code:String(error?.code||error?.pgCode||'SEASON_RESOLUTION_FAILED'),
      status:Number(error?.status||500),
      release_commit:releaseMetadata().release_commit,
    }));
    return null;
  }
}

async function buildProfile(playerId, meta, { own = false } = {}) {
  const [summaryResult, bySetResult, byModeResult, recentResult, dailyHistory, liveIds, streakDates, currentSeason] = await Promise.all([
    query(
      `SELECT count(*) games,round(avg(score),1) average_score,max(score) best_score,
              count(*) FILTER (WHERE outcome='win') challenge_wins,
              count(*) FILTER (WHERE outcome='loss') challenge_losses,
              count(*) FILTER (WHERE outcome='tie') challenge_ties,
              count(*) FILTER (WHERE is_daily) daily_games,
              count(DISTINCT set_id) environments_played
       FROM game_results WHERE player_id=$1::uuid AND ${standardGameResultSql()}`,
      [playerId],
    ),
    query(
      `WITH environment_results AS (
         SELECT g.id,g.played_at,g.is_daily,e.set_id,e.score
         FROM game_results g JOIN LATERAL (
           SELECT e.set_id,e.score FROM game_result_environments e WHERE e.game_result_id=g.id
           UNION ALL SELECT g.set_id,g.score WHERE g.mode<>'draft_run'
         ) e ON true WHERE g.player_id=$1::uuid AND ${standardGameResultSql('g')}
       ) SELECT set_id,count(*) games,round(avg(score),1) average_score,max(score) best_score,
              count(*) FILTER (WHERE is_daily) daily_games,max(played_at) last_played_at
       FROM environment_results
       GROUP BY set_id
       ORDER BY games DESC,set_id`,
      [playerId],
    ),
    query(
      `SELECT CASE WHEN set_id='powered-cube' THEN 'cube' ELSE mode END mode,count(*) games,round(avg(score),1) average_score,max(score) best_score
       FROM game_results
       WHERE player_id=$1::uuid AND ${standardGameResultSql()}
       GROUP BY CASE WHEN set_id='powered-cube' THEN 'cube' ELSE mode END
       ORDER BY mode`,
      [playerId],
    ),
    // Fetch both bounded populations in one request. A long series of Custom
    // Practice runs must not crowd earlier standard results out of the chart.
    query(own?
      `WITH recent AS (
        SELECT id,played_at,set_id,mode,score,grade,is_daily,outcome,${standardGameResultSql()} standard
        FROM game_results WHERE player_id=$1::uuid ORDER BY id DESC LIMIT 30
      ), standard_recent AS (
        SELECT id,played_at,set_id,mode,score,grade,is_daily,outcome,true standard
        FROM game_results WHERE player_id=$1::uuid AND ${standardGameResultSql()} ORDER BY id DESC LIMIT 30
      )
      SELECT id::text cursor,played_at,set_id,mode,score,grade,is_daily,outcome,standard
      FROM (SELECT * FROM recent UNION SELECT * FROM standard_recent) combined_results ORDER BY id DESC`:
      `SELECT id::text cursor,played_at,set_id,mode,score,grade,is_daily,outcome,true standard
       FROM game_results WHERE player_id=$1::uuid AND ${standardGameResultSql()} ORDER BY id DESC LIMIT 30`,
      [playerId],
    ),
    dailyHistoryFor(playerId),
    liveEnvironmentIds(),
    // Use the same completed-day population as /v1/daily-status. A Daily
    // completion counts whether or not its score qualified for the leaderboard;
    // keep older ranked-only dates so established streaks are not lost.
    query(`SELECT day::text date FROM (
      SELECT day FROM draft_run_sessions
        WHERE player_id=$1::uuid AND practice_filters IS NULL AND day IS NOT NULL AND day<=$2::date
          AND jsonb_array_length(answers)=jsonb_array_length(puzzle_ids)
      UNION
      SELECT challenge_date AS day FROM scores
        WHERE player_id=$1::uuid AND challenge_date<=$2::date
    ) completed_days ORDER BY day`,[playerId,gameDateKey()]),
    currentSeasonForProfile(playerId),
  ]);

  const summary = summaryResult.rows[0] || {};
  const bySet = bySetResult.rows.map((row) => ({
    set_id: row.set_id,
    games: num(row.games),
    average_score: num(row.average_score),
    best_score: num(row.best_score),
    daily_games: num(row.daily_games),
    last_played_at: row.last_played_at,
  }));
  const byMode = byModeResult.rows.map((row) => ({
    mode: row.mode,
    games: num(row.games),
    average_score: num(row.average_score),
    best_score: num(row.best_score),
  }));
  const recent = recentResult.rows.slice(0,30).map((row) => ({
    cursor: row.cursor,
    played_at: row.played_at,
    set_id: row.set_id,
    mode: row.mode,
    score: num(row.score),
    grade: row.grade,
    is_daily: bool(row.is_daily),
    outcome: row.outcome || null,
    ...(own?{custom_practice:!bool(row.standard)}:{}),
  }));
  const dates = streakDates.rows.map(row=>row.date);
  const streak = computeStreak(dates);
  let longestStreak=0,chain=0,previous=null;
  for(const date of dates){chain=previous===previousDateKey(date)?chain+1:1;longestStreak=Math.max(longestStreak,chain);previous=date;}
  const visibleBySet = bySet.filter(row => liveIds.has(row.set_id));
  const environmentTotal = liveIds.size;
  const normalizedSummary = {
    games: num(summary.games),
    average_score: num(summary.average_score),
    best_score: num(summary.best_score),
    challenge_wins: num(summary.challenge_wins),
    challenge_losses: num(summary.challenge_losses),
    challenge_ties: num(summary.challenge_ties),
    daily_games: num(summary.daily_games),
    environments_played: visibleBySet.length,
    current_streak: streak,
    best_streak:longestStreak,
  };
  const achievements = buildAchievements({
    summary: normalizedSummary,
    bySet: visibleBySet,
    byMode,
    streak:longestStreak,
    dailyHistory,
    environmentTotal,
  });
  const newlyEarned=achievements.filter(a=>a.unlocked).map(a=>a.id);
  if(newlyEarned.length) await query(`WITH earned AS (
    INSERT INTO player_achievements(player_id,achievement_id) SELECT $1::uuid,value FROM jsonb_array_elements_text($2::jsonb)
    ON CONFLICT DO NOTHING RETURNING achievement_id
  ) INSERT INTO analytics_events(player_id,event_name,event_props)
    SELECT $1::uuid,n.name,jsonb_build_object('achievement',achievement_id) FROM earned
    CROSS JOIN LATERAL (SELECT 'achievement_unlocked' name UNION ALL
      SELECT CASE WHEN achievement_id LIKE 'streak%' THEN 'streak_milestone_reached' ELSE 'archive_milestone_reached' END
      WHERE achievement_id LIKE 'streak%' OR achievement_id LIKE 'explorer%' OR achievement_id='archive_complete') n`,[playerId,JSON.stringify(newlyEarned)]);
  const earned=await query('SELECT achievement_id,earned_at FROM player_achievements WHERE player_id=$1::uuid',[playerId]);
  for(const a of achievements){const saved=earned.rows.find(r=>r.achievement_id===a.id);if(saved){a.unlocked=true;a.earned_at=saved.earned_at;a.current=a.target;a.progress_text='Unlocked';}}
  const bestEnvironments = visibleBySet
    .filter((row) => row.games >= 3)
    .sort((a, b) => b.average_score - a.average_score || b.games - a.games || a.set_id.localeCompare(b.set_id))
    .slice(0, 5);
  const cube = visibleBySet.find((row) => row.set_id === 'powered-cube') || null;
  const finalPercentiles=dailyHistory.filter(r=>r.final&&r.percentile).map(r=>r.percentile);
  const rankingIdentity=own?publicIdentityEligibility({...meta,auth_user_id:bool(meta.claimed)?'linked':null,is_placeholder:isPlaceholderUsername(meta.display_name)}):null;

  return {
    player: {
      display_name: meta.display_name,
      profile_key: meta.profile_key,
      profile_public: bool(meta.profile_public),
      favorite_set_id: liveIds.has(meta.favorite_set_id) ? meta.favorite_set_id : null,
      showcase_achievement: meta.showcase_achievement || null,
      ...(own ? {
        claimed: bool(meta.claimed),
        username_owned: bool(meta.username_owned),
        display_name_reason: rankingIdentity?.eligible?null:rankingIdentity?.reason||null,
        public_identity_terms_version: meta.public_identity_terms_version || null,
        public_identity_terms_current: publicIdentityTermsCurrent(meta),
        public_identity_hidden: publicIdentityHidden(meta),
        public_identity_hidden_reason: meta.public_identity_hidden_reason || null,
      } : {}),
    },
    ...(own?{ranking_identity:{eligible:Boolean(rankingIdentity?.eligible),reason:rankingIdentity?.reason||null}}:{}),
    summary: normalizedSummary,
    environment_total: environmentTotal,
    by_set: visibleBySet,
    by_mode: byMode,
    best_environments: bestEnvironments,
    cube,
    best_final_percentile: finalPercentiles.length?Math.min(...finalPercentiles):null,
    current_season: currentSeason,
    daily_history: dailyHistory.slice(0,120),
    recent,
    trend: recentResult.rows.filter(row=>bool(row.standard)).slice(0,30).reverse().map((row) => ({
      played_at: row.played_at,
      score: num(row.score),
      set_id: row.set_id,
      mode: row.mode,
    })),
    achievements,
  };
}

async function historyPage(playerId, cursor, limit = 25, {own=true}={}) {
  const safeLimit = Math.max(5, Math.min(50, num(limit, 25)));
  const safeCursor = /^\d+$/.test(String(cursor || '')) ? String(cursor) : null;
  const result = safeCursor
    ? await query(
      `SELECT id::text cursor,played_at,set_id,mode,score,grade,is_daily,outcome,${own?standardGameResultSql():'true'} standard
       FROM game_results
       WHERE player_id=$1::uuid AND id<$2::bigint${own?'':' AND '+standardGameResultSql()}
       ORDER BY id DESC LIMIT $3::int`,
      [playerId, safeCursor, safeLimit],
    )
    : await query(
      `SELECT id::text cursor,played_at,set_id,mode,score,grade,is_daily,outcome,${own?standardGameResultSql():'true'} standard
       FROM game_results
       WHERE player_id=$1::uuid${own?'':' AND '+standardGameResultSql()}
       ORDER BY id DESC LIMIT $2::int`,
      [playerId, safeLimit],
    );
  const rows = result.rows.map((row) => ({
    cursor: row.cursor,
    played_at: row.played_at,
    set_id: row.set_id,
    mode: row.mode,
    score: num(row.score),
    grade: row.grade,
    is_daily: bool(row.is_daily),
    outcome: row.outcome || null,
    ...(own?{custom_practice:!bool(row.standard)}:{}),
  }));
  return { rows, next_cursor: rows.length === safeLimit ? rows.at(-1)?.cursor || null : null };
}

async function handleBrowserPlayerSession(request,{existingOnly=false}={}) {
  try {
    requireTrustedOrigin(request,ALLOWED_ORIGINS);
  } catch(error) {
    if(error?.status===403)console.log(JSON.stringify({
      event:'player_session_origin_rejected',
      ...classifyRejectedOrigin(request.headers.get('origin')),
      route_class:existingOnly?'player_session_refresh':'player_session',
      release_commit:releaseMetadata().release_commit,
    }));
    throw error;
  }
  // This is an identity-only read even though the bootstrap uses POST. Do
  // not require CSRF for checking an existing identity; actual writes do.
  const current=await player(request,false,{readOnly:true});
  if(current) {
    const meta=await profileMetaByPlayer(current);
    return json({ok:true,playerId:current,displayName:meta?.display_name||'Pack Player',profileKey:meta?.profile_key||null});
  }
  // The gateway uses this read-only path before exempting a returning browser
  // from the creation quota. An invalid/deleted identity must never create a
  // player here. Older deployments return 404 for the separate internal route,
  // so a gateway/backend version mismatch fails closed.
  if(existingOnly)return Response.json({error:'Player session required.'},{status:401,headers:{
    'cache-control':'no-store','x-pack1-session-state':'missing',
  }});
  const payload=await readJson(request);
  // When the player cookie is missing or belongs to another account but the
  // browser still has a valid account session, restore only that account's
  // authoritative linked player. Never merge another identity implicitly.
  const auth=await authSession(request,{required:false,allowLegacy:false,csrf:false});
  if(auth?.source==='cookie'){
    const linked=await query('SELECT player_id FROM account_links WHERE auth_user_id=$1::uuid',[auth.user_id]);
    const id=linked.rows[0]?.player_id;
    if(id&&!(await deletedPlayerTombstone(query,id))){
      const meta=await profileMetaByPlayer(id);
      if(meta)return withPlayerCookie(json({ok:true,playerId:id,displayName:meta.display_name,profileKey:meta.profile_key||null}),await tokenFor(id));
    }
  }
  const id=crypto.randomUUID(),token=await tokenFor(id);
  const displayName=await upsertPlayer(id,payload.displayName||'Pack Player');
  const meta=await profileMetaByPlayer(id);
  return withPlayerCookie(json({ok:true,playerId:id,displayName,profileKey:meta?.profile_key||null},201),token);
}

async function handlePlayerMigration(request) {
  requireTrustedOrigin(request,ALLOWED_ORIGINS);
  const legacy=String(request.headers.get('x-pack1-player-session')||'');
  const id=await verifyToken(legacy);
  if(!id||await deletedPlayerTombstone(query,id))throw Object.assign(Error('Guest session could not be migrated.'),{status:401});
  // A currently authorized player cookie wins over stray localStorage. A
  // revoked account's cookie is not an established guest identity anymore.
  const current=await player(request,false,{readOnly:true});
  if(current&&current!==id) {
    const established=await profileMetaByPlayer(current);
    if(established)return json({ok:true,playerId:current,displayName:established.display_name,profileKey:established.profile_key||null,migrated:false});
  }
  // An account-owned legacy bearer alone must never seed a player cookie or
  // disclose private identity metadata. Legacy account migration can restore
  // the account's player after independently authenticating the user.
  await requireOwnedPlayerSession(request,query,id,{csrf:false});
  const meta=await profileMetaByPlayer(id);
  if(!meta)throw Object.assign(Error('Guest record could not be migrated.'),{status:401});
  return withPlayerCookie(json({ok:true,playerId:id,displayName:meta.display_name,profileKey:meta.profile_key||null,migrated:true}),legacy);
}

async function handleAccountSignup(request) {
  requireTrustedOrigin(request,ALLOWED_ORIGINS);
  const payload=await readJson(request);
  const data=await neonAuth('/sign-up/email',{method:'POST',body:{
    name:PASSWORD_ACCOUNT_NAME,
    email:String(payload.email||'').trim(),
    password:String(payload.password||''),
    callbackURL:ACCOUNT_RETURN+'?auth=verify',
  }});
  const established=await establishAccount(data);
  if(!established)return json({ok:true,verificationRequired:true,user:data?.user||null},202);
  return accountJson(established.auth,established.session,201);
}

function mapEmailSigninError(error) {
  if(error?.providerCode==='EMAIL_NOT_VERIFIED') {
    return Object.assign(
      Error('Verify your email to finish creating your account. Check your inbox or send a new link.'),
      {status:403,code:'EMAIL_NOT_VERIFIED'},
    );
  }
  return error;
}

async function passwordSignin(payload) {
  try {
    return await neonAuth('/sign-in/email',{method:'POST',body:{
      email:String(payload.email||'').trim(),
      password:String(payload.password||''),
      rememberMe:true,
    }});
  } catch(error) {
    throw mapEmailSigninError(error);
  }
}

async function handleAccountSignin(request) {
  requireTrustedOrigin(request,ALLOWED_ORIGINS);
  const payload=await readJson(request);
  const data=await passwordSignin(payload);
  const established=await establishAccount(data);
  if(!established)throw Object.assign(Error('Sign in did not create an account session.'),{status:502});
  return accountJson(established.auth,established.session);
}

function mobileAccountJson(auth,session,linked,status=200) {
  return json({
    user:{id:auth.user_id,email:auth.email,name:auth.name},
    session:{token:session.token,expiresAt:session.expiresAt},
    linked,
  },status);
}

function mobileLinkRequest(request,accountToken,validateDailyRunId=null) {
  const headers=new Headers({
    'content-type':'application/json',
    authorization:String(request.headers.get('authorization')||''),
    'x-pack1-mobile-account':accountToken,
  });
  return new Request(request.url,{
    method:'POST',
    headers,
    body:JSON.stringify(validateDailyRunId?{validateDailyRunId}:{}),
  });
}

async function finishMobileAccount(request,established,{status=200,validateDailyRunId=null}={}) {
  if(!established?.auth||!established?.session?.token)
    throw Object.assign(Error('Sign in did not create an account session.'),{status:502});
  try {
    const linkedResponse=await handleLink(
      mobileLinkRequest(request,established.session.token,validateDailyRunId),
      {mobile:true},
    );
    const linked=await linkedResponse.json();
    return mobileAccountJson(established.auth,established.session,linked,status);
  } catch(error) {
    await query('UPDATE account_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE session_hash=$1',[
      digest(established.session.token),
    ]).catch(()=>{});
    throw error;
  }
}

async function handleMobileAccountSignup(request) {
  const owner=await player(request,true,{accountTransition:true});
  await consumePlayerLimit(query,owner,'mobile-account-auth',{limit:12,seconds:600});
  const payload=await readJson(request);
  const data=await neonAuth('/sign-up/email',{method:'POST',body:{
    name:PASSWORD_ACCOUNT_NAME,
    email:String(payload.email||'').trim(),
    password:String(payload.password||''),
    callbackURL:ACCOUNT_RETURN+'?auth=verify&native=1',
  }});
  const established=await establishAccount(data);
  if(!established)return json({ok:true,verificationRequired:true,user:data?.user||null},202);
  return finishMobileAccount(request,established,{
    status:201,
    validateDailyRunId:payload.validateDailyRunId==null?null:String(payload.validateDailyRunId),
  });
}

async function handleMobileAccountSignin(request) {
  const owner=await player(request,true,{accountTransition:true});
  await consumePlayerLimit(query,owner,'mobile-account-auth',{limit:12,seconds:600});
  const payload=await readJson(request);
  const data=await passwordSignin(payload);
  const established=await establishAccount(data);
  return finishMobileAccount(request,established,{
    validateDailyRunId:payload.validateDailyRunId==null?null:String(payload.validateDailyRunId),
  });
}

function opaqueMobileToken() {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function mobileGoogleReturn(params={}) {
  const target=new URL(MOBILE_GOOGLE_RETURN);
  for(const [key,value] of Object.entries(params))if(value!=null)target.searchParams.set(key,String(value));
  return new Response(null,{status:302,headers:{
    location:target.toString(),
    'cache-control':'no-store',
    'referrer-policy':'no-referrer',
  }});
}

async function handleMobileGoogleStart(request) {
  const owner=await player(request,true,{accountTransition:true});
  await consumePlayerLimit(query,owner,'mobile-google-auth',{limit:10,seconds:600});
  await query('DELETE FROM mobile_oauth_handoffs WHERE expires_at<=now()');
  const flowToken=opaqueMobileToken();
  const flowHash=digest(flowToken);
  await query(`INSERT INTO mobile_oauth_handoffs(flow_hash,guest_player_id,provider,expires_at)
    VALUES($1,$2::uuid,'google',now()+interval '10 minutes')`,[flowHash,owner]);
  const callback=MOBILE_GOOGLE_CALLBACK+'?flow='+encodeURIComponent(flowToken);
  const errorCallback=callback+'&oauth_error=1';
  try {
    const data=await neonAuth('/sign-in/social',{method:'POST',body:{
      provider:'google',
      callbackURL:callback,
      newUserCallbackURL:callback,
      errorCallbackURL:errorCallback,
      disableRedirect:true,
    }});
    let target=null;
    try {target=new URL(String(data?.url||''));} catch {}
    if(!target||target.protocol!=='https:')
      throw Object.assign(Error('Google sign in is temporarily unavailable.'),{status:502});
    return json({url:target.toString()});
  } catch(error) {
    await query('DELETE FROM mobile_oauth_handoffs WHERE flow_hash=$1 AND authenticated_at IS NULL',[flowHash]).catch(()=>{});
    throw error;
  }
}

async function handleMobileGoogleCallback(request) {
  const url=new URL(request.url);
  const flowToken=String(url.searchParams.get('flow')||'');
  if(!/^[A-Za-z0-9_-]{43}$/.test(flowToken))return mobileGoogleReturn({google:'error'});
  if(url.searchParams.get('oauth_error')==='1'||url.searchParams.has('error')) {
    await query('UPDATE mobile_oauth_handoffs SET consumed_at=COALESCE(consumed_at,now()) WHERE flow_hash=$1',[digest(flowToken)]).catch(()=>{});
    return mobileGoogleReturn({google:'error'});
  }
  const verifier=String(url.searchParams.get('neon_auth_session_verifier')||'');
  if(!/^[A-Za-z0-9._~-]{16,2048}$/.test(verifier))return mobileGoogleReturn({google:'error'});
  let auth=null;
  try {
    const data=await neonAuth('/get-session?neon_auth_session_verifier='+encodeURIComponent(verifier));
    auth=authIdentity(data);
    if(!auth)throw Object.assign(Error('Google sign in did not create a session.'),{status:502});
    const handoffToken=opaqueMobileToken();
    const updated=await query(`UPDATE mobile_oauth_handoffs
      SET handoff_hash=$2,auth_user_id=$3::uuid,authenticated_at=now()
      WHERE flow_hash=$1 AND provider='google' AND consumed_at IS NULL
        AND authenticated_at IS NULL AND expires_at>now()
        AND pack1_identity_attachment_allowed($3::uuid)
      RETURNING guest_player_id`,[digest(flowToken),digest(handoffToken),auth.user_id]);
    if(!updated.rows[0])throw Object.assign(Error('Google sign in handoff expired.'),{status:409});
    return mobileGoogleReturn({googleHandoff:handoffToken});
  } catch(error) {
    console.error('Mobile Google OAuth callback failed',Number(error?.status||500));
    return mobileGoogleReturn({google:'error'});
  } finally {
    if(auth?.token)await consumeNeonSession(query,auth.token).catch(()=>{});
  }
}

async function handleMobileGoogleFinish(request) {
  const owner=await player(request,true,{accountTransition:true});
  await consumePlayerLimit(query,owner,'mobile-google-auth',{limit:10,seconds:600});
  const payload=await readJson(request);
  const handoffToken=String(payload.handoffToken||'');
  if(!/^[A-Za-z0-9_-]{43}$/.test(handoffToken))
    throw Object.assign(Error('Invalid Google sign in handoff.'),{status:400});
  const result=await query(`UPDATE mobile_oauth_handoffs h
    SET consumed_at=now()
    FROM neon_auth."user" u
    WHERE h.handoff_hash=$1 AND h.guest_player_id=$2::uuid AND h.provider='google'
      AND h.authenticated_at IS NOT NULL AND h.consumed_at IS NULL AND h.expires_at>now()
      AND u.id=h.auth_user_id
    RETURNING h.auth_user_id user_id,u.email,u.name`,[digest(handoffToken),owner]);
  const auth=result.rows[0];
  if(!auth)throw Object.assign(Error('This Google sign in handoff expired or was already used.'),{status:409});
  const session=await issueAccountSession(query,auth);
  return finishMobileAccount(request,{auth,session},{
    validateDailyRunId:payload.validateDailyRunId==null?null:String(payload.validateDailyRunId),
  });
}

async function providerServicePrincipalAllowed(serviceId) {
  const linked=await query('SELECT 1 FROM account_links WHERE auth_user_id=$1::uuid LIMIT 1',[serviceId]);
  return linked.rows.length===0;
}

function appleReturn(flowKind,params={},purpose='signin') {
  const target=new URL(flowKind==='mobile'?MOBILE_GOOGLE_RETURN:ACCOUNT_RETURN);
  const failed=params.apple==='error';
  if(flowKind==='web') {
    target.searchParams.set('auth',purpose==='delete'
      ? failed?'apple-delete-error':'apple-delete'
      : failed?'apple-error':'apple');
  } else if(failed) {
    target.searchParams.set(purpose==='delete'?'appleDelete':'apple','error');
  }
  for(const [key,value] of Object.entries(params)) {
    if(key==='apple')continue;
    if(value!=null)target.searchParams.set(key,String(value));
  }
  return new Response(null,{status:302,headers:{
    location:target.toString(),
    'cache-control':'no-store',
    'referrer-policy':'no-referrer',
  }});
}

async function beginAppleFlow(request,{mobile=false}={}) {
  if(!mobile)requireTrustedOrigin(request,ALLOWED_ORIGINS);
  const owner=await player(request,true,{accountTransition:true});
  await consumePlayerLimit(query,owner,mobile?'mobile-apple-auth':'browser-apple-auth',{limit:10,seconds:600});
  await query('DELETE FROM mobile_oauth_handoffs WHERE expires_at<=now()');
  const flowToken=opaqueMobileToken();
  await query(`INSERT INTO mobile_oauth_handoffs(flow_hash,guest_player_id,provider,flow_kind,purpose,expires_at)
    VALUES($1,$2::uuid,'apple',$3,'signin',now()+interval '10 minutes')`,[
    digest(flowToken),owner,mobile?'mobile':'web',
  ]);
  return json({flowToken,url:appleAuthorizeUrl(flowToken)});
}

async function beginAppleDeleteFlow(request,{mobile=false}={}) {
  const auth=await accountMutationAuth(request,{mobile});
  if(!deletionEnabled())
    throw Object.assign(Error('Account deletion is temporarily unavailable.'),{status:503,code:'DELETION_DISABLED'});
  const payload=await readJson(request);
  if(payload.confirm!==true)
    throw Object.assign(Error('Confirm permanent account deletion.'),{status:400,code:'DELETE_CONFIRMATION'});
  const credentials=await credentialState(auth.user_id);
  if(!credentials.apple)
    throw Object.assign(Error('This account is not linked to Sign in with Apple.'),{status:409,code:'APPLE_DELETE_UNAVAILABLE'});
  const owner=await player(request);
  const initLimit=await consumeCredentialLimit(query,{
    authUserId:auth.user_id,purpose:'account_delete_init',
    limit:DELETE_INIT_LIMIT,seconds:DELETE_LIMIT_SECONDS,
  });
  if(initLimit.limited)return credentialThrottle('Too many deletion attempts. Please try again later.',initLimit);
  const network=trustedCredentialNetwork(request);
  const networkLimit=await consumeCredentialLimit(query,{
    authUserId:auth.user_id,purpose:'account_delete_network',networkHash:network,
    limit:DELETE_NETWORK_LIMIT,seconds:DELETE_LIMIT_SECONDS,
  });
  if(networkLimit.limited)return credentialThrottle('Too many deletion attempts. Please try again later.',networkLimit);
  await query('DELETE FROM mobile_oauth_handoffs WHERE expires_at<=now()');
  const flowToken=opaqueMobileToken();
  await query(`INSERT INTO mobile_oauth_handoffs(flow_hash,guest_player_id,provider,flow_kind,purpose,expires_at)
    VALUES($1,$2::uuid,'apple',$3,'delete',now()+interval '10 minutes')`,[
    digest(flowToken),owner,mobile?'mobile':'web',
  ]);
  return json({flowToken,url:appleAuthorizeUrl(flowToken)});
}

async function readAppleCallback(request) {
  const contentType=String(request.headers.get('content-type')||'').toLowerCase();
  if(!contentType.includes('application/x-www-form-urlencoded'))
    throw Object.assign(Error('Apple callback is invalid.'),{status:400,code:'APPLE_CALLBACK'});
  const raw=await request.text();
  if(raw.length>20000)throw Object.assign(Error('Apple callback is invalid.'),{status:413,code:'APPLE_CALLBACK'});
  return new URLSearchParams(raw);
}

async function handleAppleCallback(request) {
  let form,flowToken='',flow=null;
  try {
    form=await readAppleCallback(request);
    flowToken=String(form.get('state')||'');
    if(!/^[A-Za-z0-9_-]{43}$/.test(flowToken))throw Error('state');
    flow=(await query(`SELECT flow_kind,guest_player_id,purpose
      FROM mobile_oauth_handoffs
      WHERE flow_hash=$1 AND provider='apple' AND consumed_at IS NULL
        AND authenticated_at IS NULL AND expires_at>now()
      LIMIT 1`,[digest(flowToken)])).rows[0]||null;
    if(!flow)throw Error('flow');
  } catch {
    return appleReturn('web',{apple:'error'});
  }
  if(form.get('error')) {
    await query('UPDATE mobile_oauth_handoffs SET consumed_at=COALESCE(consumed_at,now()) WHERE flow_hash=$1',[digest(flowToken)]).catch(()=>{});
    return appleReturn(flow.flow_kind,{apple:'error'},flow.purpose);
  }
  let firstName='',lastName='';
  const userRaw=String(form.get('user')||'');
  if(userRaw) {
    try {
      const appleName=JSON.parse(userRaw)?.name||{};
      firstName=sanitizeAppleFirstName(appleName.firstName||'');
      lastName=sanitizeAppleFirstName(appleName.lastName||'');
    } catch {}
  }
  try {
    const handoffToken=opaqueMobileToken();
    if(flow.purpose==='delete') {
      const authorization=await verifyAppleAuthorization({
        identityToken:String(form.get('id_token')||''),
        authorizationCode:String(form.get('code')||''),
        clientId:APPLE_WEB_CLIENT_ID,
        nonce:flowToken,
        redirectUri:APPLE_REDIRECT_URI,
      });
      const identity=(await query('SELECT auth_user_id FROM apple_auth_identities WHERE apple_subject=$1 LIMIT 1',[authorization.subject])).rows[0];
      if(!identity?.auth_user_id)
        throw Object.assign(Error('This Apple authorization is not linked to a Pack One account.'),{status:409,code:'APPLE_DELETE_IDENTITY'});
      await storeAppleRefreshToken(query,{
        subject:authorization.subject,
        clientId:APPLE_WEB_CLIENT_ID,
        refreshToken:authorization.refreshToken,
      });
      const updated=await query(`UPDATE mobile_oauth_handoffs
        SET handoff_hash=$2,auth_user_id=$3::uuid,authenticated_at=now()
        WHERE flow_hash=$1 AND provider='apple' AND purpose='delete' AND consumed_at IS NULL
          AND authenticated_at IS NULL AND expires_at>now()
        RETURNING flow_kind`,[digest(flowToken),digest(handoffToken),identity.auth_user_id]);
      if(!updated.rows[0])throw Object.assign(Error('Apple deletion verification expired.'),{status:409});
      return appleReturn(updated.rows[0].flow_kind,{appleDeleteHandoff:handoffToken},'delete');
    }

    const auth=await resolveAppleAccount(query,{
      identityToken:String(form.get('id_token')||''),
      authorizationCode:String(form.get('code')||''),
      clientId:APPLE_WEB_CLIENT_ID,
      nonce:flowToken,
      redirectUri:APPLE_REDIRECT_URI,
      firstName,
      lastName,
      authBase:NEON_AUTH_BASE,
      validateServicePrincipal:providerServicePrincipalAllowed,
    });
    const updated=await query(`UPDATE mobile_oauth_handoffs
      SET handoff_hash=$2,auth_user_id=$3::uuid,authenticated_at=now()
      WHERE flow_hash=$1 AND provider='apple' AND purpose='signin' AND consumed_at IS NULL
        AND authenticated_at IS NULL AND expires_at>now()
        AND pack1_identity_attachment_allowed($3::uuid)
      RETURNING flow_kind`,[digest(flowToken),digest(handoffToken),auth.user_id]);
    if(!updated.rows[0])throw Object.assign(Error('Apple sign in handoff expired.'),{status:409});
    return appleReturn(updated.rows[0].flow_kind,{appleHandoff:handoffToken},'signin');
  } catch(error) {
    console.error('Apple OAuth callback failed',String(error?.code||''),Number(error?.status||500));
    await query('UPDATE mobile_oauth_handoffs SET consumed_at=COALESCE(consumed_at,now()) WHERE flow_hash=$1',[digest(flowToken)]).catch(()=>{});
    const appleErrorCode=error?.code==='APPLE_EXISTING_ACCOUNT_UNVERIFIED'?error.code:null;
    return appleReturn(flow.flow_kind,{
      apple:'error',
      ...(appleErrorCode?{appleErrorCode}:{}),
    },flow.purpose);
  }
}

async function consumeAppleHandoff(request,{mobile=false}={}) {
  if(!mobile)requireTrustedOrigin(request,ALLOWED_ORIGINS);
  const owner=await player(request,true,{accountTransition:true});
  await consumePlayerLimit(query,owner,mobile?'mobile-apple-auth':'browser-apple-auth',{limit:10,seconds:600});
  const payload=await readJson(request);
  const handoffToken=String(payload.handoffToken||'');
  if(!/^[A-Za-z0-9_-]{43}$/.test(handoffToken))
    throw Object.assign(Error('Invalid Apple sign in handoff.'),{status:400,code:'APPLE_HANDOFF'});
  const result=await query(`UPDATE mobile_oauth_handoffs h
    SET consumed_at=now()
    FROM neon_auth."user" u
    WHERE h.handoff_hash=$1 AND h.guest_player_id=$2::uuid AND h.provider='apple'
      AND h.flow_kind=$3 AND h.purpose='signin' AND h.authenticated_at IS NOT NULL AND h.consumed_at IS NULL AND h.expires_at>now()
      AND u.id=h.auth_user_id
    RETURNING h.auth_user_id user_id,u.email,u.name`,[
    digest(handoffToken),owner,mobile?'mobile':'web',
  ]);
  const auth=result.rows[0];
  if(!auth)throw Object.assign(Error('This Apple sign in handoff expired or was already used.'),{status:409,code:'APPLE_HANDOFF'});
  const session=await issueAccountSession(query,auth);
  if(!mobile)return accountJson(auth,session);
  return finishMobileAccount(request,{auth,session},{
    validateDailyRunId:payload.validateDailyRunId==null?null:String(payload.validateDailyRunId),
  });
}

async function handleMobileAppleNative(request) {
  const owner=await player(request,true,{accountTransition:true});
  await consumePlayerLimit(query,owner,'mobile-apple-auth',{limit:10,seconds:600});
  const payload=await readJson(request);
  const flowToken=String(payload.flowToken||'');
  if(!/^[A-Za-z0-9_-]{43}$/.test(flowToken))
    throw Object.assign(Error('Apple sign in state is invalid.'),{status:400,code:'APPLE_STATE'});
  const flow=(await query(`SELECT guest_player_id
    FROM mobile_oauth_handoffs
    WHERE flow_hash=$1 AND guest_player_id=$2::uuid AND provider='apple' AND flow_kind='mobile'
      AND purpose='signin' AND consumed_at IS NULL AND authenticated_at IS NULL AND expires_at>now()
    LIMIT 1`,[digest(flowToken),owner])).rows[0];
  if(!flow)throw Object.assign(Error('Apple sign in state expired.'),{status:409,code:'APPLE_STATE'});
  const auth=await resolveAppleAccount(query,{
    identityToken:String(payload.identityToken||''),
    authorizationCode:String(payload.authorizationCode||''),
    clientId:APPLE_NATIVE_CLIENT_ID,
    nonce:flowToken,
    firstName:sanitizeAppleFirstName(payload.firstName||''),
    lastName:sanitizeAppleFirstName(payload.lastName||''),
    authBase:NEON_AUTH_BASE,
    validateServicePrincipal:providerServicePrincipalAllowed,
  });
  const consumedMarker=opaqueMobileToken();
  const updated=await query(`UPDATE mobile_oauth_handoffs
    SET handoff_hash=$2,auth_user_id=$3::uuid,authenticated_at=now(),consumed_at=now()
    WHERE flow_hash=$1 AND guest_player_id=$4::uuid AND provider='apple' AND flow_kind='mobile'
      AND purpose='signin' AND consumed_at IS NULL AND authenticated_at IS NULL AND expires_at>now()
      AND pack1_identity_attachment_allowed($3::uuid)
    RETURNING guest_player_id`,[digest(flowToken),digest(consumedMarker),auth.user_id,owner]);
  if(!updated.rows[0])throw Object.assign(Error('Apple sign in state expired.'),{status:409,code:'APPLE_STATE'});
  const session=await issueAccountSession(query,auth);
  return finishMobileAccount(request,{auth,session},{
    validateDailyRunId:payload.validateDailyRunId==null?null:String(payload.validateDailyRunId),
  });
}

const RESET_REQUEST_MESSAGE="If an account exists for that email, we've sent a password reset link.";
const RESET_LIMIT_MAX=5;

function normalizedRecoveryEmail(value) {
  const email=String(value||'').trim().toLowerCase();
  if(email.length<3||email.length>254||!email.includes('@'))throw Object.assign(Error('Enter a valid email address.'),{status:400});
  return email;
}

function recoveryRateKey(email) {
  const secret=String(process.env.PACK1_RATE_LIMIT_SECRET||'');
  if(secret.length<32)throw Object.assign(Error('Password recovery is temporarily unavailable.'),{status:503,code:'RATE_LIMIT_CONFIG'});
  return createHmac('sha256',secret).update(email).digest('hex');
}

async function consumeRecoveryLimit(email) {
  const key=recoveryRateKey(email);
  await query('DELETE FROM account_recovery_rate_limits WHERE expires_at<=now()');
  const result=await query(`INSERT INTO account_recovery_rate_limits(limit_key,attempts,expires_at)
    VALUES($1,1,now()+interval '15 minutes')
    ON CONFLICT(limit_key) DO UPDATE SET
      attempts=CASE WHEN account_recovery_rate_limits.expires_at<=now() THEN 1 ELSE account_recovery_rate_limits.attempts+1 END,
      expires_at=CASE WHEN account_recovery_rate_limits.expires_at<=now() THEN now()+interval '15 minutes' ELSE account_recovery_rate_limits.expires_at END
    RETURNING attempts,expires_at`,[key]);
  return {limited:Number(result.rows[0]?.attempts||0)>RESET_LIMIT_MAX,expiresAt:result.rows[0]?.expires_at,key};
}

async function handlePasswordResetRequest(request,{mobile=false}={}) {
  if(!mobile)requireTrustedOrigin(request,ALLOWED_ORIGINS);
  const payload=await readJson(request);
  const email=normalizedRecoveryEmail(payload.email);
  const limit=await consumeRecoveryLimit(email);
  if(limit.limited)return json({error:'Too many password reset requests. Please try again later.'},429);
  try {
    await neonAuth('/request-password-reset',{method:'POST',body:{
      email,
      redirectTo:ACCOUNT_CONFIG.resetDestination,
    }});
  } catch(error) {
    if(Number(error?.status||500)>=500)throw Object.assign(Error('Password recovery is temporarily unavailable.'),{status:503});
    // Better Auth account/provider-specific 4xx responses are intentionally
    // collapsed to the same public response as a successful request.
  }
  return json({ok:true,message:RESET_REQUEST_MESSAGE});
}

const VERIFICATION_REQUEST_MESSAGE="Request accepted. If that address belongs to an unverified Pack One account, a new verification link will be sent.";

async function consumeVerificationLimit(email) {
  const key=recoveryRateKey('verification:'+email);
  await query('DELETE FROM account_recovery_rate_limits WHERE expires_at<=now()');
  const result=await query(`INSERT INTO account_recovery_rate_limits(limit_key,attempts,expires_at)
    VALUES($1,1,now()+interval '15 minutes')
    ON CONFLICT(limit_key) DO UPDATE SET
      attempts=CASE WHEN account_recovery_rate_limits.expires_at<=now() THEN 1 ELSE account_recovery_rate_limits.attempts+1 END,
      expires_at=CASE WHEN account_recovery_rate_limits.expires_at<=now() THEN now()+interval '15 minutes' ELSE account_recovery_rate_limits.expires_at END
    RETURNING attempts,expires_at`,[key]);
  return {limited:Number(result.rows[0]?.attempts||0)>RESET_LIMIT_MAX,expiresAt:result.rows[0]?.expires_at,key};
}

async function handleVerificationEmailRequest(request,{mobile=false}={}) {
  if(!mobile)requireTrustedOrigin(request,ALLOWED_ORIGINS);
  const payload=await readJson(request);
  const email=normalizedRecoveryEmail(payload.email);
  const limit=await consumeVerificationLimit(email);
  if(limit.limited) {
    const retryAfter=Math.max(1,Math.ceil((new Date(limit.expiresAt).getTime()-Date.now())/1000));
    throw Object.assign(Error('Too many verification email requests. Please wait before requesting another link.'),{
      status:429,code:'VERIFICATION_COOLDOWN',retryAfter,
    });
  }
  try {
    await neonAuth('/send-verification-email',{method:'POST',body:{
      email,
      callbackURL:ACCOUNT_RETURN+'?auth=verify'+(mobile?'&native=1':''),
    }});
  } catch(error) {
    const status=Number(error?.status||500);
    if(status===429) {
      throw Object.assign(Error('Please wait before requesting another verification link.'),{
        status:429,code:'VERIFICATION_COOLDOWN',
        ...(error?.providerRetryAfter?{retryAfter:error.providerRetryAfter}:{}),
      });
    }
    if(status>=500)throw Object.assign(Error('Email verification is temporarily unavailable.'),{status:503,code:'VERIFICATION_PROVIDER_FAILURE'});
    // Other provider/account-specific 4xx responses are intentionally collapsed
    // so this public endpoint does not reveal whether an address has an account.
  }
  return json({ok:true,message:VERIFICATION_REQUEST_MESSAGE});
}

function recoveryToken(value) {
  const token=String(value||'');
  if(!/^[A-Za-z0-9._~-]{16,2048}$/.test(token))throw Object.assign(Error('This password reset link is invalid or expired.'),{status:400,code:'INVALID_RESET'});
  return token;
}

async function recoveryUserForToken(token) {
  const result=await query(`SELECT value auth_user_id,"expiresAt" expires_at FROM neon_auth.verification
    WHERE identifier=$1 LIMIT 1`,['reset-password:'+token]);
  const row=result.rows[0],id=String(row?.auth_user_id||'');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
    throw Object.assign(Error('This password reset link is invalid or has already been used.'),{status:400,code:'INVALID_RESET'});
  if(new Date(row.expires_at).getTime()<=Date.now())
    throw Object.assign(Error('This password reset link has expired.'),{status:400,code:'EXPIRED_RESET'});
  return id;
}

async function handlePasswordReset(request,{mobile=false}={}) {
  if(!mobile)requireTrustedOrigin(request,ALLOWED_ORIGINS);
  const payload=await readJson(request);
  const token=recoveryToken(payload.token);
  const password=String(payload.newPassword||'');
  if(password.length<8||password.length>128)throw Object.assign(Error('Password must be 8-128 characters.'),{status:400,code:'PASSWORD_POLICY'});
  // Resolve only a tentative identity before provider consumption. No Pack One
  // session is touched unless Better Auth subsequently confirms the reset.
  const authUserId=await recoveryUserForToken(token);
  try {
    await neonAuth('/reset-password',{method:'POST',body:{newPassword:password,token}});
  } catch(error) {
    const status=Number(error?.status||500);
    if(status>=500)throw Object.assign(Error('Password recovery is temporarily unavailable.'),{status:503,code:'PROVIDER_FAILURE'});
    throw Object.assign(Error(status===400?'This password reset link is invalid, expired, or already used.':'The new password was not accepted.'),{status:400,code:status===400?'INVALID_RESET':'PASSWORD_POLICY'});
  }
  const verification=await markProviderUserEmailVerified({
    authBase:NEON_AUTH_BASE,
    authUserId,
    validateServicePrincipal:providerServicePrincipalAllowed,
  });
  await markApplePasswordEstablished(query,authUserId);
  await revokeAllAccountSessions(query,authUserId);
  if(verification.kind!=='success')
    throw Object.assign(Error('Your password was changed, but account verification could not be finalized. Request a verification email, then sign in with your new password.'),{
      status:503,
      code:'VERIFICATION_FINALIZE',
    });
  return clearAccountCookies(json({ok:true}));
}

async function handleAccountMigration(request) {
  requireTrustedOrigin(request,ALLOWED_ORIGINS);
  await player(request,true,{accountTransition:true});
  const legacy=await authSession(request,{allowLegacy:true,csrf:false});
  if(legacy.source!=='legacy') {
    const current=legacy.source==='cookie'?legacy:await authSession(request);
    return json({ok:true,user:{id:current.user_id,email:current.email,name:current.name},migrated:false});
  }
  const session=await issueAccountSession(query,legacy);
  await consumeNeonSession(query,legacy.token);
  let response=withAccountCookies(json({ok:true,user:{id:legacy.user_id,email:legacy.email,name:legacy.name},migrated:true}),session);
  // Restore a pre-existing account link when migrating the old browser auth
  // credential. A missing or detached player cookie is not authority to merge
  // unrelated guest data. Explicit account linking still handles claims.
  const linked=await query('SELECT player_id FROM account_links WHERE auth_user_id=$1::uuid',[legacy.user_id]);
  const id=linked.rows[0]?.player_id;
  if(id&&!(await deletedPlayerTombstone(query,id)))response=withPlayerCookie(response,await tokenFor(id));
  return response;
}

async function handleGoogleCallback(request) {
  const url=new URL(request.url);
  const verifier=String(url.searchParams.get('neon_auth_session_verifier')||'');
  if(!/^[A-Za-z0-9._~-]{16,2048}$/.test(verifier))
    return new Response(null,{status:302,headers:{location:ACCOUNT_RETURN+'?auth=google-error','cache-control':'no-store'}});
  try {
    const data=await neonAuth('/get-session?neon_auth_session_verifier='+encodeURIComponent(verifier));
    const established=await establishAccount(data);
    if(!established)throw Error('Google sign in did not create a session.');
    return withAccountCookies(new Response(null,{status:302,headers:{location:ACCOUNT_RETURN+'?auth=google','cache-control':'no-store'}}),established.session);
  } catch(error) {
    console.error('Google OAuth callback failed',Number(error?.status||500));
    return new Response(null,{status:302,headers:{location:ACCOUNT_RETURN+'?auth=google-error','cache-control':'no-store'}});
  }
}

async function handleSession(request) {
  const payload = await readJson(request);
  const id = crypto.randomUUID();
  const token = await tokenFor(id);
  const displayName = await upsertPlayer(id, payload.displayName || 'Pack Player');
  const meta = await profileMetaByPlayer(id);
  return json({ token, playerId: id, displayName, profileKey: meta?.profile_key || null });
}

const SERVER_EVENTS=new Set(['account_claimed','username_ownership_conflict','public_profile_enabled','leaderboard_name_changed','achievement_unlocked','archive_milestone_reached','streak_milestone_reached','game_started','daily_started','game_completed','custom_practice_started','custom_practice_completed','elite_activated','sponsor_placement_checked','sponsor_eligible','sponsor_rendered','sponsor_viewable','sponsor_click']);
const MEMBERSHIP_MEASUREMENT_EVENTS=new Set(['membership_offer_viewed','membership_purchase_clicked','membership_checkout_started',
  'membership_connection_started','membership_connection_succeeded','membership_restore_started','membership_verification_succeeded',
  'membership_purchase_cancelled','membership_purchase_failed']);
async function handleEvents(request) {
  const id = await player(request);
  const payload = await readJson(request);
  const events = (Array.isArray(payload.events) ? payload.events : [payload]).slice(0, 20);
  const clean=[];
  for (const event of events) {
    const name = String(event?.name || '').trim().slice(0, 64);
    if (!/^[a-z0-9_.-]{2,64}$/i.test(name) || SERVER_EVENTS.has(name.toLowerCase())) continue;
    const eventProps=props(event.props);
    // attribution_platform is intentionally NOT in props()'s client allowlist.
    // Only the existing authenticated ingress can stamp this field, only on
    // existing selected product and membership telemetry. Preserve older context separately.
    if(MEMBERSHIP_MEASUREMENT_EVENTS.has(name)||PRODUCT_PLATFORM_EVENTS.includes(name)){
      const stamp=requestAttribution(request);
      eventProps.attribution_platform=stamp.platform==='unknown'&&stamp.nativeTransport?'native_unknown':stamp.platform;
    }
    if(name.toLowerCase()==='leaderboard_view'&&eventProps.mode==='draft_run'&&eventProps.period==='month')eventProps.period='season';
    clean.push({name,props:eventProps});
  }
  if(clean.length)await consumePlayerLimit(query,id,'events',{limit:300,seconds:60,cost:clean.length});
  if(clean.length)await query('INSERT INTO analytics_events(player_id,event_name,event_props) SELECT $1::uuid,e.name,e.props FROM jsonb_to_recordset($2::jsonb) e(name text,props jsonb)',[id,JSON.stringify(clean)]);
  return json({ ok: true, accepted:clean.length });
}

async function handleResult(request) {
  const payload = await readJson(request);
  if(payload.mode==='draft_run') throw Object.assign(new Error('Draft Run results are saved by the game server.'),{status:403});
  return json({error:RETIRED_MODES_MESSAGE,code:'mode_retired'},410);
}

async function handleStats(request) {
  const id = await player(request);
  const [summary, bySet, byMode, recent] = await Promise.all([
    query(
      `SELECT count(*) games,round(avg(score),1) average_score,max(score) best_score,
              count(*) FILTER (WHERE outcome='win') challenge_wins,
              count(*) FILTER (WHERE outcome='loss') challenge_losses,
              count(*) FILTER (WHERE outcome='tie') challenge_ties
       FROM game_results WHERE player_id=$1::uuid AND ${standardGameResultSql()}`,
      [id],
    ),
    query(
      `SELECT set_id,count(*) games,round(avg(score),1) average_score,max(score) best_score
       FROM game_results WHERE player_id=$1::uuid AND ${standardGameResultSql()} GROUP BY set_id ORDER BY games DESC,set_id`,
      [id],
    ),
    query(
      `SELECT mode,count(*) games,round(avg(score),1) average_score,max(score) best_score
       FROM game_results WHERE player_id=$1::uuid AND ${standardGameResultSql()} GROUP BY mode ORDER BY mode`,
      [id],
    ),
    query(
      `SELECT played_at,set_id,mode,score,grade,is_daily,challenge_id,opponent_name,opponent_score,outcome,seed,client_result_id
       FROM game_results WHERE player_id=$1::uuid AND ${standardGameResultSql()} ORDER BY played_at DESC LIMIT 50`,
      [id],
    ),
  ]);
  return json({ summary: summary.rows[0] || {}, bySet: bySet.rows, byMode: byMode.rows, recent: recent.rows });
}

// The explicit validation request may come from the all-three-Dailies sign-in
// handoff in an installed client. Its run ID is the authorization anchor, not
// a limit of one ranked result. Reconcile other fixed, completed first attempts
// for the resolved account and the same Pacific game date in one statement.
async function validateDailyRunScore(runId, playerId, authUserId) {
  const result = await query(
    `WITH identity_allowed AS MATERIALIZED (
      SELECT 1 WHERE pack1_identity_attachment_allowed($3::uuid)
        AND EXISTS (
          SELECT 1 FROM account_links a JOIN players p ON p.id=a.player_id
          WHERE a.auth_user_id=$3::uuid AND a.player_id=$2::uuid
            AND p.username_owned=true AND p.public_identity_hidden_at IS NULL
        )
    ), eligible_runs AS MATERIALIZED (
       SELECT s.*
       FROM draft_run_sessions s
       JOIN draft_run_schedules d ON d.day=s.day AND d.environment=s.environment
         AND d.corpus_version=s.corpus_version AND d.puzzle_ids=s.puzzle_ids
       WHERE s.player_id=$2::uuid AND s.day=$4::date AND s.practice_filters IS NULL
         AND s.environment IN ('mixed','powered-cube','latest')
         AND s.merged_daily_date IS NULL AND s.challenge_id IS NULL
         AND s.creator_challenge_id IS NULL
         AND (s.daily_account_id IS NULL OR s.daily_account_id=$3::uuid)
         AND EXISTS(SELECT 1 FROM identity_allowed)
         AND s.score IS NOT NULL AND s.result_persisted_at IS NOT NULL
         AND jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids)
         AND s.score=(SELECT round(avg((a.value->>'score')::numeric)) FROM jsonb_array_elements(s.answers) a(value))
         AND s.rerolls='{"set":0,"pack":0}'::jsonb
         AND NOT EXISTS (
           SELECT 1 FROM draft_run_sessions other
           WHERE other.daily_account_id=$3::uuid AND other.day=s.day
             AND other.environment=s.environment AND other.id<>s.id
         )
       ORDER BY s.environment
       FOR UPDATE OF s
     ), anchor AS MATERIALIZED (
       SELECT e.id FROM eligible_runs e WHERE e.id=$1::uuid
         AND NOT EXISTS (
           SELECT 1 FROM scores x WHERE x.player_id=e.player_id AND x.challenge_date=e.day
             AND x.set_id=e.environment AND x.mode='draft_run'
             AND (x.details_json->>'run' IS DISTINCT FROM e.id::text OR x.score<>e.score)
         )
     ), candidate AS MATERIALIZED (
       SELECT e.* FROM eligible_runs e
       WHERE EXISTS(SELECT 1 FROM anchor) AND NOT e.leaderboard_eligible
         AND NOT EXISTS (
           SELECT 1 FROM scores x
           WHERE x.player_id=e.player_id AND x.challenge_date=e.day
             AND x.set_id=e.environment AND x.mode='draft_run'
         )
     ), ranked AS (
       INSERT INTO scores(player_id,challenge_date,set_id,mode,score,grade,selections_json,details_json,is_featured)
       SELECT c.player_id,c.day,c.environment,'draft_run',c.score,
              CASE WHEN c.score>=90 THEN 'A' WHEN c.score>=80 THEN 'B' WHEN c.score>=65 THEN 'C' WHEN c.score>=50 THEN 'D' ELSE 'F' END,
              COALESCE((SELECT jsonb_agg(a.value->>'selectedId' ORDER BY a.ordinality)
                        FROM jsonb_array_elements(c.answers) WITH ORDINALITY a(value,ordinality)),'[]'::jsonb),
              jsonb_build_object('run',c.id,'corpus_version',c.corpus_version,'scoring_version',c.scoring_version,
                'selection_version',c.selection_version,'source_components',c.source_components,
                'serving_policy_version',c.serving_policy_version,
                'run_length',jsonb_array_length(c.puzzle_ids),
                'historical_matches',(SELECT count(*) FROM jsonb_array_elements(c.answers) a(value)
                                      WHERE a.value->>'historicalMatch'='true'),
                'validated_after_sign_in',true),
              true
       FROM candidate c
       ON CONFLICT(player_id,challenge_date,set_id,mode) DO NOTHING
       RETURNING player_id,challenge_date,set_id,details_json
     ), promoted AS (
       UPDATE draft_run_sessions s
       SET leaderboard_eligible=true,daily_account_id=$3::uuid,updated_at=now()
       FROM candidate c JOIN ranked r ON r.player_id=c.player_id
         AND r.challenge_date=c.day AND r.set_id=c.environment
         AND r.details_json->>'run'=c.id::text
       WHERE s.id=c.id
       RETURNING s.id
     ), event AS (
       INSERT INTO analytics_events(player_id,event_name,event_props)
       SELECT $2::uuid,'daily_score_validated',jsonb_build_object('run_id',id::text)
       FROM promoted
     )
     SELECT (
       EXISTS(SELECT 1 FROM promoted WHERE id=$1::uuid)
       OR EXISTS(
         SELECT 1 FROM anchor a JOIN eligible_runs e ON e.id=a.id
         JOIN scores x ON x.player_id=e.player_id AND x.challenge_date=e.day
           AND x.set_id=e.environment AND x.mode='draft_run'
           AND x.details_json->>'run'=e.id::text AND x.score=e.score
       )
     ) AS validated`,
    [runId, playerId, authUserId, gameDateKey()],
  );
  return bool(result.rows[0]?.validated);
}

async function handleLink(request,{browser=false,mobile=false}={}) {
  const payload = await readJson(request);
  const validateDailyRunId = payload.validateDailyRunId == null ? null : String(payload.validateDailyRunId);
  if (validateDailyRunId && !DAILY_RUN_ID_RE.test(validateDailyRunId)) {
    throw Object.assign(new Error('Invalid Daily run.'), { status: 400 });
  }
  let current = await player(request,true,{accountTransition:true});
  const auth = await authSession(request,mobile?{required:true,allowLegacy:false,csrf:false}:{});
  if(mobile&&auth.source!=='mobile')throw Object.assign(Error('Native account session required.'),{status:401});
  const old = await query('SELECT player_id FROM account_links WHERE auth_user_id=$1::uuid', [auth.user_id]);
  // An older app may still carry account A's player bearer when signing up
  // as B. Never try to claim A's career for B or fail on the unique link.
  if(!old.rows.length){
    const source=await query('SELECT auth_user_id FROM account_links WHERE player_id=$1::uuid LIMIT 1',[current]);
    if(source.rows.length&&String(source.rows[0].auth_user_id)!==String(auth.user_id)){
      current=crypto.randomUUID();
      await upsertPlayer(current,'Pack Player');
    }
  }
  let id = old.rows[0]?.player_id || current;
  let merged = false;
  let newlyClaimed = false;
  let linkChanged = !old.rows.length;

  if (!old.rows.length) {
    const claimed=await query(
      `WITH allowed AS MATERIALIZED (
          SELECT 1 WHERE pack1_identity_attachment_allowed($1::uuid)
        ), claimed AS (
          INSERT INTO account_links(auth_user_id,player_id)
          SELECT $1::uuid,$2::uuid FROM allowed
          ON CONFLICT(auth_user_id) DO NOTHING RETURNING player_id
        ), event AS (
          INSERT INTO analytics_events(player_id,event_name) SELECT player_id,'account_claimed' FROM claimed
        )
        SELECT player_id FROM claimed`,
      [auth.user_id, current],
    );
    newlyClaimed=claimed.rows.length>0;
    if(!claimed.rows.length) {
      const pending=await query('SELECT 1 FROM account_deletion_operations WHERE auth_user_id=$1::uuid LIMIT 1',[auth.user_id]);
      if(pending.rows.length)throw Object.assign(Error('This account is being deleted.'),{status:409,code:'ACCOUNT_DELETING'});
    }
    const resolved = await query('SELECT player_id FROM account_links WHERE auth_user_id=$1::uuid', [auth.user_id]);
    id = resolved.rows[0]?.player_id || current;
  }
  if (id !== current) {
    // Switching this browser back to the account's player is an association
    // change even when the current player is already linked elsewhere.
    linkChanged = true;
    const currentLink = await query('SELECT auth_user_id FROM account_links WHERE player_id=$1::uuid LIMIT 1', [current]);
    if (!currentLink.rows.length) {
      const mergedResult=await query(`WITH allowed AS MATERIALIZED (
          SELECT 1 WHERE pack1_identity_attachment_allowed($3::uuid)
        )
        SELECT merge_pack1_player($1::uuid,$2::uuid) FROM allowed`,[current,id,auth.user_id]);
      if(!mergedResult.rows.length)throw Object.assign(Error('This account is being deleted.'),{status:409,code:'ACCOUNT_DELETING'});
      merged = true;
    }
  }

  await reserveUsername(id);

  const profile = await profileMetaByPlayer(id);
  const ranking=await rankingIdentityStatus(query,id);
  const usernameOwned=ranking.eligible;
  const rankingReason=ranking.reason;
  if(linkChanged&&!usernameOwned) {
    await query(
      `INSERT INTO analytics_events(player_id,event_name,event_props)
       VALUES($1::uuid,'username_ownership_conflict',jsonb_build_object('reason',$2::text))`,
      [id,rankingReason],
    );
  }
  const validatedDailyScore = validateDailyRunId
    ? await validateDailyRunScore(validateDailyRunId, id, auth.user_id)
    : false;
  const playerToken=await tokenFor(id);
  let response=json({
    ok: true,
    merged,
    newlyClaimed,
    validatedDailyScore,
    playerId: id,
    ...(browser?{}:{token:playerToken}),
    displayName: profile?.display_name || auth.name || 'Pack Player',
    profileKey: profile?.profile_key || null,
    email: auth.email,
    rankingIdentity:{eligible:usernameOwned,reason:rankingReason},
  });
  // No-op links must not rotate player/account cookies. Genuine claims,
  // merges, and browser-player reassociations remain rotation boundaries.
  if(browser&&linkChanged)response=withPlayerCookie(response,playerToken);
  if(auth.source==='cookie'&&linkChanged) {
    const rotated=await issueAccountSession(query,auth,{replaceHash:auth.session_hash});
    response=withAccountCookies(response,rotated);
  }
  return response;
}

async function credentialState(authUserId) {
  const [providers,apple]=await Promise.all([
    query(`SELECT
      bool_or("providerId"='credential' AND password IS NOT NULL) has_password,
      bool_or("providerId"='google') has_google
      FROM neon_auth.account WHERE "userId"=$1::uuid`,[authUserId]),
    query('SELECT synthetic_password FROM apple_auth_identities WHERE auth_user_id=$1::uuid LIMIT 1',[authUserId]),
  ]);
  const appleRow=apple.rows[0]||null;
  return {
    password:bool(providers.rows[0]?.has_password)&&!bool(appleRow?.synthetic_password),
    google:bool(providers.rows[0]?.has_google),
    apple:Boolean(appleRow),
  };
}

async function accountState(auth) {
  const credentials=await credentialState(auth.user_id);
  const enabled=deletionEnabled();
  const emailMethod=enabled&&!credentials.password&&deletionEmailConfigured()&&Boolean(await deletionEmailForAuth(query,auth.user_id));
  return {
    user: { id: auth.user_id, email: auth.email, name: auth.name },
    session: { expiresAt: auth.expires_at },
    credentials,
    deletion:{
      enabled,
      available:enabled&&Boolean(credentials.password||credentials.apple||emailMethod),
      googleOnly:credentials.google&&!credentials.apple&&!credentials.password,
      socialOnly:(credentials.google||credentials.apple)&&!credentials.password,
      method:enabled?(credentials.password?'password':credentials.apple?'apple':emailMethod?'email':null):null,
    },
  };
}

async function mobileAccountIdentity(request) {
  const owner=await player(request);
  const auth=await authSession(request,{required:true,allowLegacy:false,csrf:false});
  if(auth.source!=='mobile')throw Object.assign(Error('Native account session required.'),{status:401});
  const link=await query('SELECT player_id FROM account_links WHERE auth_user_id=$1::uuid LIMIT 1',[auth.user_id]);
  if(link.rows[0]?.player_id!==owner)
    throw Object.assign(Error('Sign in again to continue with your account.'),{status:401});
  return {owner,auth};
}

async function handleAccount(request) {
  const auth = await authSession(request);
  const response=json(await accountState(auth));
  // Every page load re-sends the account cookies, so they expire with the
  // (sliding) server session instead of at their original Max-Age. A refresh
  // failure never turns a verified session into a sign-out.
  let refresh=null;
  try {refresh=await browserSessionRefresh(request,query,auth);}
  catch(error){console.error(JSON.stringify({event:'account_cookie_refresh_failed',status:Number(error?.status||500)}));}
  if(refresh?.csrfReissued)console.log(JSON.stringify(sessionRejection('account_csrf_reissued',request,refresh.csrfReissued)));
  return withRefreshedAccountCookies(response,refresh);
}

async function handleMobileAccount(request) {
  const {auth}=await mobileAccountIdentity(request);
  return json(await accountState(auth));
}

async function handleMobileMyProfile(request) {
  const {owner}=await mobileAccountIdentity(request);
  const meta=await profileMetaByPlayer(owner);
  if(!meta)throw Object.assign(Error('Player profile not found.'),{status:404});
  return json(await buildProfile(owner,meta,{own:true}));
}

async function handleMobileMyHistory(request) {
  const {owner}=await mobileAccountIdentity(request);
  const url=new URL(request.url);
  return json(await historyPage(owner,url.searchParams.get('cursor'),url.searchParams.get('limit')));
}

async function handleMobileSignout(request) {
  // Logout authenticates the account session itself. A stale game-player token
  // must not prevent its owner from revoking notification routing and signing out.
  const auth=await authSession(request,{required:false,allowLegacy:false,csrf:false});
  if(auth&&auth.source!=='mobile')throw Object.assign(Error('Native account session required.'),{status:401});
  if(auth){await revokeReminderSessionDevices(query,auth);await revokeAccountSession(query,auth);}
  return json({ok:true});
}


async function adminAccountIdentity(request,{mutation=false}={}) {
  if(mutation)requireTrustedOrigin(request,ALLOWED_ORIGINS);
  const auth=await authSession(request,{required:true,allowLegacy:true,csrf:true});
  if(!(await query('SELECT 1 FROM pack1_admins WHERE auth_user_id=$1::uuid',[auth.user_id])).rows.length)
    throw Object.assign(Error('This account does not have admin access.'),{status:403});
  return auth;
}

async function accountMutationAuth(request,{mobile=false}={}) {
  if(mobile)return (await mobileAccountIdentity(request)).auth;
  requireTrustedOrigin(request,ALLOWED_ORIGINS);
  return authSession(request,{required:true,allowLegacy:false,csrf:true});
}

const PASSWORD_FAILURE_LIMIT=8;
const PASSWORD_NETWORK_LIMIT=5;
const PASSWORD_LIMIT_SECONDS=15*60;

function credentialThrottle(message,limit) {
  return new Response(JSON.stringify({error:message,code:'RATE_LIMITED'}),{
    status:429,
    headers:{
      'content-type':'application/json; charset=utf-8',
      'cache-control':'no-store',
      'retry-after':String(Math.max(1,limit.retryAfter||1)),
    },
  });
}

async function providerPasswordSession(auth,currentPassword) {
  try {
    const signed=await neonAuthSession('/sign-in/email',{body:{
      email:String(auth.email||''),
      password:currentPassword,
      rememberMe:false,
    }});
    if(String(signed.data?.user?.id||'')!==String(auth.user_id))
      throw Object.assign(Error('Current password was not accepted.'),{status:400,code:'CURRENT_PASSWORD'});
    return signed.cookie;
  } catch(error) {
    if(Number(error?.status||500)>=500)
      throw Object.assign(Error('Password change is temporarily unavailable.'),{status:503,code:'PROVIDER_FAILURE'});
    throw Object.assign(Error('Current password was not accepted.'),{status:400,code:'CURRENT_PASSWORD'});
  }
}

async function closeProviderSession(cookie) {
  if(!cookie)return;
  try {await neonAuthSession('/sign-out',{body:{},cookie});} catch {}
}

async function handlePasswordChange(request,{mobile=false}={}) {
  const auth=await accountMutationAuth(request,{mobile});
  const payload=await readJson(request);
  const currentPassword=String(payload.currentPassword||'');
  const newPassword=String(payload.newPassword||'');
  if(currentPassword.length<1||currentPassword.length>256)
    throw Object.assign(Error('Enter your current password.'),{status:400,code:'CURRENT_PASSWORD'});
  if(newPassword.length<8||newPassword.length>128)
    throw Object.assign(Error('Password must be 8-128 characters.'),{status:400,code:'PASSWORD_POLICY'});
  if(newPassword===currentPassword)
    throw Object.assign(Error('Choose a new password that is different from your current password.'),{status:400,code:'PASSWORD_POLICY'});

  const state=await credentialState(auth.user_id);
  if(!state.password)
    throw Object.assign(Error('This account does not have a password to change.'),{status:409,code:'NO_PASSWORD_CREDENTIAL'});

  // The account-global oracle budget is independent of network configuration.
  // The trusted network dimension is resolved separately and fails closed before
  // any provider call if its authenticated gateway proof is unavailable.
  const accountLimit=await consumeCredentialLimit(query,{
    authUserId:auth.user_id,purpose:'current_password',
    limit:PASSWORD_FAILURE_LIMIT,seconds:PASSWORD_LIMIT_SECONDS,
  });
  if(accountLimit.limited)
    return credentialThrottle('Too many password attempts. Please try again later.',accountLimit);
  const network=trustedCredentialNetwork(request);
  const networkLimit=await consumeCredentialLimit(query,{
    authUserId:auth.user_id,purpose:'password_change_network',networkHash:network,
    limit:PASSWORD_NETWORK_LIMIT,seconds:PASSWORD_LIMIT_SECONDS,
  });
  if(networkLimit.limited)
    return credentialThrottle('Too many password attempts. Please try again later.',networkLimit);

  let providerSession='';
  try {
    providerSession=await providerPasswordSession(auth,currentPassword);
    // The provider sign-in above is the current-password verification boundary.
    // Clear the shared failure budget as soon as that verification succeeds so
    // valid users are not penalized for a later new-password policy rejection.
    // The account-plus-network submission bucket still ages out naturally.
    await clearCredentialLimit(query,{authUserId:auth.user_id,purpose:'current_password'});
    let changed;
    try {
      changed=await neonAuthSession('/change-password',{cookie:providerSession,body:{
        currentPassword,
        newPassword,
        revokeOtherSessions:true,
      }});
    } catch(error) {
      providerSession=error?.providerCookie||providerSession;
      const status=Number(error?.status||500);
      if(status>=500)
        throw Object.assign(Error('Password change is temporarily unavailable.'),{status:503,code:'PROVIDER_FAILURE'});
      throw Object.assign(Error('The new password was not accepted.'),{status:400,code:'PASSWORD_POLICY'});
    }
    providerSession=changed.cookie||providerSession;
    await revokeAllAccountSessions(query,auth.user_id);
    const response=json({ok:true,signedOut:true});
    return mobile?response:clearAccountCookies(response);
  } finally {
    await closeProviderSession(providerSession);
  }
}


const DELETE_INIT_LIMIT=3;
const DELETE_VERIFY_LIMIT=8;
const DELETE_NETWORK_LIMIT=5;
const DELETE_LIMIT_SECONDS=15*60;

async function recoveryKeyForDeletion(operation,knownEmail=null) {
  let email=knownEmail;
  if(!email) {
    const row=await query('SELECT email FROM neon_auth."user" WHERE id=$1::uuid LIMIT 1',[operation.auth_user_id]);
    email=row.rows[0]?.email||null;
  }
  return deletionRecoveryKey(email);
}

async function resumeDeletionOperation(operation,{knownEmail=null}={}) {
  let current=operation;
  if(['pending','app_cleanup_complete'].includes(current.state)) {
    const recoveryKey=await recoveryKeyForDeletion(current,knownEmail);
    current=await cleanupPackOne(query,current,{recoveryKey});
  }
  if(current.state==='provider_delete_pending') {
    const apple=await revokeAppleAuthorization(query,current.auth_user_id);
    if(apple.kind!=='success') {
      current=await finishProviderPhase(query,current,apple);
      return current;
    }
    const result=await removeProviderUser({
      authBase:NEON_AUTH_BASE,
      authUserId:current.auth_user_id,
      validateServicePrincipal:providerServicePrincipalAllowed,
    });
    current=await finishProviderPhase(query,current,result);
    if(current.state==='operator_review') {
      const age=Math.max(0,Math.floor((Date.now()-new Date(current.created_at).getTime())/1000));
      console.error(JSON.stringify({
        event:'account_deletion_operator_review',
        operation_id:current.operation_id,
        phase:current.state,
        age_seconds:age,
        attempts:Number(current.attempts||0),
        error_code:current.last_error_code||'PROVIDER_FAILURE',
        release_commit:releaseMetadata().release_commit,
      }));
    }
  }
  return current;
}

async function handleAccountDeleteVerificationStart(request,{mobile=false}={}) {
  const auth=await accountMutationAuth(request,{mobile});
  if(!deletionEnabled())
    throw Object.assign(Error('Account deletion is temporarily unavailable.'),{status:503,code:'DELETION_DISABLED'});
  const payload=await readJson(request);
  if(payload.confirm!==true)
    throw Object.assign(Error('Confirm permanent account deletion.'),{status:400,code:'DELETE_CONFIRMATION'});
  const state=await credentialState(auth.user_id);
  if(state.password)
    throw Object.assign(Error('Use your current password to delete this account.'),{status:409,code:'PASSWORD_DELETE_REQUIRED'});
  if(state.apple)
    throw Object.assign(Error('Verify with Apple to delete this account.'),{status:409,code:'APPLE_DELETE_REQUIRED'});
  if(!deletionEmailConfigured())
    throw Object.assign(Error('Account deletion verification is temporarily unavailable.'),{status:503,code:'DELETION_EMAIL_UNAVAILABLE'});
  const email=await deletionEmailForAuth(query,auth.user_id);
  if(!email)
    throw Object.assign(Error('Account deletion requires a verified account email.'),{status:409,code:'DELETION_EMAIL_UNAVAILABLE'});

  const initLimit=await consumeCredentialLimit(query,{
    authUserId:auth.user_id,purpose:'account_delete_init',
    limit:DELETE_INIT_LIMIT,seconds:DELETE_LIMIT_SECONDS,
  });
  if(initLimit.limited)return credentialThrottle('Too many deletion attempts. Please try again later.',initLimit);
  const network=trustedCredentialNetwork(request);
  const networkLimit=await consumeCredentialLimit(query,{
    authUserId:auth.user_id,purpose:'account_delete_network',networkHash:network,
    limit:DELETE_NETWORK_LIMIT,seconds:DELETE_LIMIT_SECONDS,
  });
  if(networkLimit.limited)return credentialThrottle('Too many deletion attempts. Please try again later.',networkLimit);

  const verification=await createDeletionVerification(query,{authUserId:auth.user_id,email});
  return json({ok:true,verification:'sent',expiresInSeconds:verification.expiresInSeconds});
}

async function commitAccountDeletion(auth,{mobile=false}={}) {
  const owner=await query("SELECT 1 FROM pack1_admins WHERE auth_user_id=$1::uuid AND role='owner'",[auth.user_id]);
  if(owner.rows.length)throw Object.assign(Error('The Owner account cannot be deleted until ownership is transferred.'),{status:409,code:'OWNER_PROTECTED'});
  const operation=await beginDeletion(query,{authUserId:auth.user_id});
  if(!operation)throw Object.assign(Error('Account deletion could not be started.'),{status:500,code:'DELETE_START'});
  const final=await resumeDeletionOperation(operation,{knownEmail:auth.email});
  const complete=final?.state==='complete';
  let response=json({
    ok:true,
    deletion:complete?'complete':'accepted',
    operationId:final?.operation_id,
  },complete?200:202);
  if(!mobile)response=clearPlayerCookie(clearAccountCookies(response));
  return response;
}

async function finishAppleDeleteFlow(request,{mobile=false}={}) {
  const auth=await accountMutationAuth(request,{mobile});
  if(!deletionEnabled())
    throw Object.assign(Error('Account deletion is temporarily unavailable.'),{status:503,code:'DELETION_DISABLED'});
  const owner=await player(request);
  trustedCredentialNetwork(request);
  const verifyLimit=await consumeCredentialLimit(query,{
    authUserId:auth.user_id,purpose:'account_delete_verify',
    limit:DELETE_VERIFY_LIMIT,seconds:DELETE_LIMIT_SECONDS,
  });
  if(verifyLimit.limited)return credentialThrottle('Too many verification attempts. Please try again later.',verifyLimit);
  const payload=await readJson(request);
  if(payload.confirm!==true)
    throw Object.assign(Error('Confirm permanent account deletion.'),{status:400,code:'DELETE_CONFIRMATION'});
  const handoffToken=String(payload.handoffToken||'');
  if(!/^[A-Za-z0-9_-]{43}$/.test(handoffToken))
    throw Object.assign(Error('Apple deletion verification is invalid.'),{status:400,code:'APPLE_DELETE_HANDOFF'});
  const consumed=await query(`UPDATE mobile_oauth_handoffs
    SET consumed_at=now()
    WHERE handoff_hash=$1 AND guest_player_id=$2::uuid AND auth_user_id=$3::uuid
      AND provider='apple' AND flow_kind=$4 AND purpose='delete'
      AND authenticated_at IS NOT NULL AND consumed_at IS NULL AND expires_at>now()
    RETURNING auth_user_id`,[
      digest(handoffToken),owner,auth.user_id,mobile?'mobile':'web',
    ]);
  if(!consumed.rows[0])
    throw Object.assign(Error('Apple deletion verification expired or does not match this account.'),{status:409,code:'APPLE_DELETE_HANDOFF'});
  await clearCredentialLimit(query,{authUserId:auth.user_id,purpose:'account_delete_verify'});
  return commitAccountDeletion(auth,{mobile});
}

async function handleAccountDelete(request,{mobile=false}={}) {
  const auth=await accountMutationAuth(request,{mobile});
  if(!deletionEnabled())
    throw Object.assign(Error('Account deletion is temporarily unavailable.'),{status:503,code:'DELETION_DISABLED'});
  const payload=await readJson(request);
  if(payload.confirm!==true)
    throw Object.assign(Error('Confirm permanent account deletion.'),{status:400,code:'DELETE_CONFIRMATION'});
  const state=await credentialState(auth.user_id);

  if(state.password) {
    const currentPassword=String(payload.currentPassword||'');
    if(currentPassword.length<1||currentPassword.length>256)
      throw Object.assign(Error('Enter your current password.'),{status:400,code:'CURRENT_PASSWORD'});

    const initLimit=await consumeCredentialLimit(query,{
      authUserId:auth.user_id,purpose:'account_delete_init',
      limit:DELETE_INIT_LIMIT,seconds:DELETE_LIMIT_SECONDS,
    });
    if(initLimit.limited)return credentialThrottle('Too many deletion attempts. Please try again later.',initLimit);
    const verifyLimit=await consumeCredentialLimit(query,{
      authUserId:auth.user_id,purpose:'account_delete_verify',
      limit:DELETE_VERIFY_LIMIT,seconds:DELETE_LIMIT_SECONDS,
    });
    if(verifyLimit.limited)return credentialThrottle('Too many deletion attempts. Please try again later.',verifyLimit);
    const network=trustedCredentialNetwork(request);
    const networkLimit=await consumeCredentialLimit(query,{
      authUserId:auth.user_id,purpose:'account_delete_network',networkHash:network,
      limit:DELETE_NETWORK_LIMIT,seconds:DELETE_LIMIT_SECONDS,
    });
    if(networkLimit.limited)return credentialThrottle('Too many deletion attempts. Please try again later.',networkLimit);

    let providerSession='';
    try {
      providerSession=await providerPasswordSession(auth,currentPassword);
      try {
        await neonAuthSession('/verify-password',{cookie:providerSession,body:{password:currentPassword}});
      } catch(error) {
        const status=Number(error?.status||500);
        if(status>=500)throw Object.assign(Error('Account deletion is temporarily unavailable.'),{status:503,code:'PROVIDER_FAILURE'});
        throw Object.assign(Error('Current password was not accepted.'),{status:400,code:'CURRENT_PASSWORD'});
      }
      await clearCredentialLimit(query,{authUserId:auth.user_id,purpose:'account_delete_verify'});
    } finally {
      await closeProviderSession(providerSession);
    }
  } else {
    if(state.apple)
      throw Object.assign(Error('Verify with Apple to delete this account.'),{status:409,code:'APPLE_DELETE_REQUIRED'});
    // Passwordless deletion still requires authenticated gateway network proof,
    // but verification submissions spend only the account-scoped verify bucket.
    trustedCredentialNetwork(request);
    const verifyLimit=await consumeCredentialLimit(query,{
      authUserId:auth.user_id,purpose:'account_delete_verify',
      limit:DELETE_VERIFY_LIMIT,seconds:DELETE_LIMIT_SECONDS,
    });
    if(verifyLimit.limited)return credentialThrottle('Too many verification attempts. Please try again later.',verifyLimit);
    const code=String(payload.code||'').trim();
    let verified=false;
    try {
      verified=await consumeDeletionVerification(query,{authUserId:auth.user_id,code});
    } catch(error) {
      if(error?.code==='DELETE_CODE_INVALID')
        throw Object.assign(Error('Deletion code is invalid or expired.'),{status:400,code:'DELETE_CODE_INVALID'});
      throw error;
    }
    if(!verified)
      throw Object.assign(Error('Deletion code is invalid or expired.'),{status:400,code:'DELETE_CODE_INVALID'});
    await clearCredentialLimit(query,{authUserId:auth.user_id,purpose:'account_delete_verify'});
  }

  return commitAccountDeletion(auth,{mobile});
}

function bearer(request) {
  const value=String(request.headers.get('authorization')||'');
  return value.startsWith('Bearer ')?value.slice(7):'';
}

async function deletionMaintenanceSnapshot({advanced=[],creatorPrivacy=[],swept=null,reportOnly=false}={}) {
  const remaining=await maintenanceBatch(query,{limit:50});
  const attention=remaining.filter(row=>stuckDeletion(row)).map(row=>({
    operation_id:row.operation_id,
    state:row.state,
    age_seconds:Math.max(0,Math.floor((Date.now()-new Date(row.created_at).getTime())/1000)),
    attempts:Number(row.attempts||0),
    error_code:row.last_error_code||null,
  }));
  return json({
    ok:attention.length===0,
    deletion_enabled:deletionEnabled(),
    sweep_enabled:verificationSweepEnabled(),
    report_only:reportOnly,
    advanced,
    creator_privacy:creatorPrivacy,
    swept_expired_verifications:swept,
    attention,
  },attention.length?503:200);
}

async function authorizeDeletionMaintenance(request,{allowTrigger=true}={}) {
  if(neonTriggerInvocationHeader(request)) {
    if(!allowTrigger)throw Object.assign(Error('Maintenance identity denied'),{status:403});
    const body=await readJson(request);
    return verifyNeonScheduleTrigger(request,body,{names:DELETION_TRIGGER_NAMES});
  }
  await verifyDeletionMaintenanceToken(bearer(request));
  return null;
}

async function launchWatcherSignal(trigger,response) {
  if(trigger?.name!=='pack1-account-deletion-maintenance')return response;
  const scheduledAt=Date.parse(trigger.scheduledAt);
  let freshness;
  try {
    freshness=await inspectLaunchCoverageFreshness({now:scheduledAt});
  } catch {
    freshness={ok:false,reason:'coverage_check_failed',max_age_minutes:30};
  }

  let recoveryDispatch=null,recoveryDispatchError=null;
  try {
    recoveryDispatch=await reconcileLaunchWatcherDispatch({query,freshness,now:scheduledAt});
    if(recoveryDispatch.action==='failed'||recoveryDispatch.action==='exhausted')console.error(JSON.stringify({
      event:'launch_watcher_recovery_dispatch_failure',
      reason:recoveryDispatch.reason||recoveryDispatch.action,
      attempts:recoveryDispatch.attempts,
      coverage_reason:freshness.reason,
      covered_through:freshness.covered_through||null,
      release_commit:releaseMetadata().release_commit,
    }));
  } catch(error) {
    recoveryDispatchError=String(error?.message||error).slice(0,120);
    console.error(JSON.stringify({
      event:'launch_watcher_recovery_dispatch_failure',
      reason:recoveryDispatchError,
      coverage_reason:freshness.reason,
      covered_through:freshness.covered_through||null,
      release_commit:releaseMetadata().release_commit,
    }));
  }

  const urgentOperatorAlert=launchWatcherRecoveryNeedsUrgentAlert({recoveryDispatch,recoveryDispatchError});
  let operatorAlert=null;
  try {
    operatorAlert=await reconcileLaunchWatcherAlert({query,freshness,now:scheduledAt,urgent:urgentOperatorAlert});
  } catch(error) {
    console.error(JSON.stringify({
      event:'launch_watcher_operator_alert_failure',
      reason:String(error?.message||error).slice(0,120),
      coverage_reason:freshness.reason,
      covered_through:freshness.covered_through||null,
      release_commit:releaseMetadata().release_commit,
    }));
    if(freshness.ok) {
      const snapshot=await response.json();
      return json({
        ...snapshot,ok:false,launch_watcher:freshness,
        launch_watcher_alert:{ok:false,reason:'operator_alert_failed'},
        launch_watcher_recovery:recoveryDispatch||{action:recoveryDispatchError?'failed':'unknown'},
      },503);
    }
  }

  if(freshness.ok) {
    if(operatorAlert?.action==='recovered_silently'||recoveryDispatch?.action==='recovered')console.log(JSON.stringify({
      event:'launch_watcher_recovered',
      covered_through:freshness.covered_through||null,
      age_minutes:Number.isFinite(freshness.age_minutes)?freshness.age_minutes:null,
      operator_alert:operatorAlert?.action||'healthy',
      recovery_dispatch:recoveryDispatch?.action||'healthy',
      release_commit:releaseMetadata().release_commit,
    }));
    if(recoveryDispatchError) {
      const snapshot=await response.json();
      return json({
        ...snapshot,ok:false,launch_watcher:freshness,
        launch_watcher_recovery:{action:'failed',reason:'dispatch_state_failed'},
      },503);
    }
    // Keep coverage advancing before it goes stale (#802). A cadence failure is
    // logged but never fails this call: coverage is still fresh, and the stale
    // path above remains the incident signal if coverage stops advancing.
    let cadence;
    try {
      cadence=await reconcileLaunchWatcherCadence({query,freshness,now:scheduledAt});
    } catch(error) {
      cadence={action:'failed',reason:String(error?.message||error).slice(0,120)};
    }
    if(cadence.action==='dispatched'||cadence.action==='failed')console.log(JSON.stringify({
      event:'launch_watcher_cadence_dispatch',
      action:cadence.action,
      ...(cadence.reason?{reason:cadence.reason}:{}),
      covered_through:freshness.covered_through||null,
      age_minutes:Number.isFinite(freshness.age_minutes)?freshness.age_minutes:null,
      release_commit:releaseMetadata().release_commit,
    }));
    return response;
  }

  console.error(JSON.stringify({
    event:'launch_watcher_stale',
    reason:freshness.reason,
    covered_through:freshness.covered_through||null,
    age_minutes:Number.isFinite(freshness.age_minutes)?freshness.age_minutes:null,
    max_age_minutes:freshness.max_age_minutes,
    operator_alert:operatorAlert?.action||'failed',
    recovery_dispatch:recoveryDispatch?.action||'failed',
    recovery_attempts:recoveryDispatch?.attempts??null,
    release_commit:releaseMetadata().release_commit,
  }));
  const snapshot=await response.json();
  return json({
    ...snapshot,ok:false,launch_watcher:freshness,
    launch_watcher_recovery:recoveryDispatch||{action:'failed',reason:'dispatch_state_failed'},
  },503);
}
// Independent packone.pro monitor (see worker/site-monitor.mjs). Read-only;
// always answers 200 so a website incident never causes trigger retries.
async function handleSiteMonitor(request) {
  if(request.method!=='POST'||!neonTriggerInvocationHeader(request))
    throw Object.assign(Error('Site monitor trigger identity denied'),{status:403});
  const body=await readJson(request);
  verifyNeonScheduleTrigger(request,body,{names:SITE_MONITOR_TRIGGER_NAMES});
  const result=await runSiteMonitor({query});
  const log={event:'site_monitor',ok:result.ok,status:result.status,category:result.category,
    failures:result.failures.slice(0,5).map(failure=>failure.category+':'+failure.check),
    manifest:result.website?.manifest??null,files_checked:result.website?.files_checked??null,browser:result.browser,
    browser_dispatch:result.browser_dispatch,
    emailed:result.emailed,email_error:result.email_error,release_commit:releaseMetadata().release_commit};
  if(result.ok&&!result.email_error)console.log(JSON.stringify(log));else console.error(JSON.stringify(log));
  return json(result);
}
async function handleDailySocialDispatch(request) {
  if(request.method!=='POST'||!neonTriggerInvocationHeader(request))
    throw Object.assign(Error('Daily social trigger identity denied'),{status:403});
  const body=await readJson(request);
  const trigger=verifyNeonScheduleTrigger(request,body,{names:SOCIAL_TRIGGER_NAMES});
  const result=await dispatchDailySocialFromNeon({trigger});
  console.log(JSON.stringify({event:'daily_social_neon_dispatch',action:result.action,day:result.day,
    release_commit:releaseMetadata().release_commit}));
  return json(result);
}

// Reuse the existing authenticated maintenance invocation; manual OIDC
// deletion recovery does not run either watchdog. Run independent checks
// together so a slow or failing Patreon request cannot suppress launch work.
async function scheduledMaintenanceSignals(trigger,response,readiness) {
  if(!trigger)return response;
  const [launch,patreon,playerCache,filteredPractice]=await Promise.all([
    launchWatcherSignal(trigger,response),
    reconcilePatreonWatchdog({trigger,query}).catch(()=>({ok:false,action:'failed',reason:'freshness_check_failed'})),
    // Player Daily/Practice cache recovery (#2018). Never changes this
    // invocation's status: a cache problem must not look like a launch or
    // membership incident, and the Daily keeps its recorded fallback.
    reconcilePlayerCacheWatchdog({trigger,query}).catch(()=>({ok:false,action:'failed',reason:'cache_check_failed'})),
    reconcileFilteredPracticeWatchdog({trigger,readiness,query}).catch(()=>({ok:false,action:'failed',reason:'cache_check_failed'})),
  ]);
  const log={event:'patreon_reconciliation_watchdog',...patreon,
    release_commit:releaseMetadata().release_commit};
  if(patreon.ok===false)console.error(JSON.stringify(log));
  else console.log(JSON.stringify(log));
  const cacheLog=JSON.stringify({event:'player_cache_watchdog',action:playerCache.action,reason:playerCache.reason,
    missing:playerCache.missing,pending:playerCache.pending,attempts:playerCache.attempts,release_commit:releaseMetadata().release_commit});
  if(playerCache.ok===false)console.error(cacheLog);
  else console.log(cacheLog);
  const filteredLog=JSON.stringify({event:'filtered_practice_watchdog',action:filteredPractice.action,reason:filteredPractice.reason,
    missing:filteredPractice.missing,attempts:filteredPractice.attempts,release_commit:releaseMetadata().release_commit});
  if(filteredPractice.ok===false)console.error(filteredLog);
  else if(filteredPractice.reason!=='not_due')console.log(filteredLog);
  const snapshot=await launch.json();
  return json({...snapshot,patreon_reconciliation:patreon,player_cache:{action:playerCache.action,missing:playerCache.missing??null},filtered_practice_cache:{action:filteredPractice.action,missing:filteredPractice.missing??null},...(patreon.ok===false?{ok:false}:{})},
    patreon.ok===false?503:launch.status);
}

async function handleDeletionMaintenance(request) {
  if(request.method!=='POST')throw Object.assign(Error('Not found.'),{status:404});
  const trigger=await authorizeDeletionMaintenance(request);
  const readiness=await maintainServingReadiness(query);
  console.log(JSON.stringify({operation:'corpus-readiness-maintenance',operation_id:readiness.operation_id,state:readiness.state,revision:readiness.current_revision,ready:readiness.ready}));
  const advanced=[],creatorPrivacy=[];
  const privacyRows=await query(`SELECT DISTINCT c.source_owner_player_id::text player_id
    FROM creator_challenges c
    JOIN players p ON p.id=c.source_owner_player_id
    WHERE c.source_owner_player_id IS NOT NULL
      AND ${CREATOR_PRIVACY_WITHDRAWN_SQL}
      AND NOT (
        c.status='retired'
        AND COALESCE(c.publication_detail->>'live_verified','false')='true'
      )
    ORDER BY c.source_owner_player_id::text
    LIMIT 20`);
  for(const row of privacyRows.rows) {
    try {
      const ready=await requestCreatorPrivacyRetirement(query,row.player_id,{reason:'privacy_maintenance',withdrawnOnly:true});
      creatorPrivacy.push({player_id:row.player_id,ready});
    } catch(error) {
      creatorPrivacy.push({player_id:row.player_id,ready:false,error:String(error?.message||error).slice(0,120)});
      console.error(JSON.stringify({
        event:'creator_privacy_retirement_maintenance_failure',
        player_id:row.player_id,
        error:String(error?.message||error).slice(0,120),
        release_commit:releaseMetadata().release_commit,
      }));
    }
  }
  if(deletionEnabled()) {
    for(const operation of await maintenanceBatch(query,{limit:20})) {
      if(operation.state==='operator_review')continue;
      try {
        const next=await resumeDeletionOperation(operation);
        advanced.push({operation_id:next.operation_id,state:next.state});
      } catch(error) {
        await query(`UPDATE account_deletion_operations SET attempts=attempts+1,last_error_code='MAINTENANCE_FAILURE',updated_at=now()
          WHERE operation_id=$1::uuid AND state<>'complete'`,[operation.operation_id]);
        console.error(JSON.stringify({
          event:'account_deletion_maintenance_failure',
          operation_id:operation.operation_id,
          phase:operation.state,
          age_seconds:Math.max(0,Math.floor((Date.now()-new Date(operation.created_at).getTime())/1000)),
          attempts:Number(operation.attempts||0)+1,
          error_code:'MAINTENANCE_FAILURE',
          release_commit:releaseMetadata().release_commit,
        }));
      }
    }
  }
  const swept=verificationSweepEnabled()?await sweepExpiredVerification(query,{limit:200}):null;
  const response=await deletionMaintenanceSnapshot({advanced,creatorPrivacy,swept});
  return scheduledMaintenanceSignals(trigger,json({...await response.json(),corpus_readiness:readiness},response.status),readiness);
}

async function handleDeletionMaintenanceStatus(request) {
  if(request.method!=='POST')throw Object.assign(Error('Not found.'),{status:404});
  await authorizeDeletionMaintenance(request,{allowTrigger:false});
  return deletionMaintenanceSnapshot({reportOnly:true});
}

async function handleSignout(request) {
  // Sign-out must always be able to clear the cookies it set, including when
  // the session behind them is already expired or revoked. A live session is
  // still CSRF-checked, so this stays a deliberate first-party request.
  const auth = await authSession(request,{required:false});
  if(auth){await revokeReminderSessionDevices(query,auth);await revokeAccountSession(query,auth);}
  return clearPlayerCookie(clearAccountCookies(json({ ok: true })));
}

async function handleDates(request) {
  const auth = await authSession(request);
  const link = await query('SELECT player_id FROM account_links WHERE auth_user_id=$1::uuid', [auth.user_id]);
  if (!link.rows[0]?.player_id) return json({ dates: [] });
  const dates = await query(
    'SELECT DISTINCT challenge_date::text date FROM scores WHERE player_id=$1::uuid ORDER BY date DESC LIMIT 366',
    [link.rows[0].player_id],
  );
  return json({ dates: dates.rows.map((row) => row.date) });
}

async function handleMyPastRankings(request,{mobile=false}={}) {
  const owner=await authenticatedProfilePlayer(request,{mobile});
  const params=new URL(request.url).searchParams;
  await consumePlayerLimit(query,owner,'profile-past-rankings',{limit:12,seconds:60});
  return json(await pastRankingsForPlayer(query,owner,{
    period:params.get('period')??'season',before:params.get('before'),
  }));
}

async function handleMyInsights(request,{mobile=false}={}) {
  const owner=await authenticatedProfilePlayer(request,{mobile});
  const url=new URL(request.url);
  return json(await loadDraftRunInsights(query,owner,{
    environment:url.searchParams.get('environment')||'mixed',
    period:url.searchParams.get('period')||'all',
    page:url.searchParams.get('page')||'1',
  }));
}

async function handleMyInsightDecision(request,{mobile=false}={}) {
  const owner=await authenticatedProfilePlayer(request,{mobile});
  const params=new URL(request.url).searchParams;
  return json(await loadDraftRunInsightDecision(query,owner,{
    session_id:params.get('session_id'),round:params.get('round'),puzzle_id:params.get('puzzle_id'),
  }));
}

async function handleMyProfile(request) {
  const id = await player(request);
  const meta = await profileMetaByPlayer(id);
  if (!meta) throw Object.assign(new Error('Player profile unavailable.'), { status: 404 });
  return json(await buildProfile(id, meta, { own: true }));
}

async function optionalViewerPlayer(request) {
  try { return await player(request,false); } catch { return null; }
}

async function authenticatedProfilePlayer(request,{mobile=false}={}) {
  if(mobile)return (await mobileAccountIdentity(request)).owner;
  const owner=await player(request);
  const auth=await authSession(request);
  const link=await query('SELECT player_id FROM account_links WHERE auth_user_id=$1::uuid LIMIT 1',[auth.user_id]);
  if(link.rows[0]?.player_id!==owner)throw Object.assign(new Error('Sign in again to continue with your account.'),{status:401});
  return owner;
}

async function handlePublicProfile(profileKey,request) {
  if (!PROFILE_KEY_RE.test(profileKey)) throw Object.assign(new Error('Invalid profile.'), { status: 400 });
  const viewerPlayerId=await optionalViewerPlayer(request);
  const meta = await profileMetaByKey(profileKey,{viewerPlayerId});
  if (!meta) return json({ error: 'Profile not found or private.' }, 404);
  return json(await buildProfile(meta.player_id, meta, { own: false }));
}

async function handlePublicIdentityReport(request,profileKey,{mobile=false}={}) {
  if(!PROFILE_KEY_RE.test(profileKey))throw Object.assign(new Error('Invalid profile.'),{status:400});
  const reporter=await authenticatedProfilePlayer(request,{mobile});
  const target=await profileMetaByKey(profileKey,{viewerPlayerId:reporter,ignoreBlock:true});
  if(!target)return json({error:'Profile not found or private.'},404);
  if(target.player_id===reporter)throw Object.assign(new Error('You cannot report your own profile.'),{status:400});
  const payload=await readJson(request);
  const reason=normalizedReportReason(payload.reason);
  const details=normalizedReportDetails(payload.details);
  const result=await query(
    `INSERT INTO public_identity_reports(reporter_player_id,target_player_id,reason,details)
     VALUES($1::uuid,$2::uuid,$3,$4)
     ON CONFLICT(reporter_player_id,target_player_id) WHERE status='open'
     DO UPDATE SET reason=excluded.reason,details=excluded.details,updated_at=now()
     RETURNING id::text,created_at`,
    [reporter,target.player_id,reason,details],
  );
  return json({ok:true,report_id:result.rows[0]?.id||null});
}

async function handlePublicIdentityBlock(request,profileKey,{mobile=false}={}) {
  if(!PROFILE_KEY_RE.test(profileKey))throw Object.assign(new Error('Invalid profile.'),{status:400});
  const blocker=await authenticatedProfilePlayer(request,{mobile});
  const target=(await query(
    `SELECT id::text player_id FROM players
     WHERE profile_key=$1 AND username_owned=true
       AND public_identity_hidden_at IS NULL
     LIMIT 1`,[profileKey],
  )).rows[0];
  if(!target)return json({error:'Profile not found or private.'},404);
  if(target.player_id===blocker)throw Object.assign(new Error('You cannot block your own profile.'),{status:400});
  if(request.method==='DELETE') {
    await query('DELETE FROM public_identity_blocks WHERE blocker_player_id=$1::uuid AND target_player_id=$2::uuid',[blocker,target.player_id]);
    return json({ok:true,blocked:false});
  }
  await query(
    `INSERT INTO public_identity_blocks(blocker_player_id,target_player_id)
     VALUES($1::uuid,$2::uuid) ON CONFLICT DO NOTHING`,
    [blocker,target.player_id],
  );
  return json({ok:true,blocked:true});
}

async function handleProfileUpdate(request,{mobile=false}={}) {
  let id,auth;
  if(mobile) {
    const identity=await mobileAccountIdentity(request);
    id=identity.owner;
    auth=identity.auth;
  } else {
    id=await player(request);
  }
  const meta = await profileMetaByPlayer(id);
  if (!meta) throw Object.assign(new Error('Player profile unavailable.'), { status: 404 });
  if (!bool(meta.claimed)) {
    throw Object.assign(new Error('Claim an account before publishing or customizing a profile.'), { status: 403 });
  }
  if(!mobile) {
    auth=await authSession(request);
    const link = await query('SELECT player_id FROM account_links WHERE auth_user_id=$1::uuid LIMIT 1', [auth.user_id]);
    if (link.rows[0]?.player_id !== id) {
      throw Object.assign(new Error('Sign in again to change account settings.'), { status: 403 });
    }
  }
  const payload = await readJson(request);

  const current = await buildProfile(id, meta, { own: true });
  const allowedSets = await liveEnvironmentIds();
  const unlocked = new Set(current.achievements.filter((item) => item.unlocked).map((item) => item.id));

  const displayName = payload.displayName === undefined ? meta.display_name : normalizeName(payload.displayName);
  const profilePublic = typeof payload.profilePublic === 'boolean' ? payload.profilePublic : bool(meta.profile_public);
  const favorite = payload.favoriteSetId === undefined ? meta.favorite_set_id || null : String(payload.favoriteSetId || '').trim().toLowerCase() || null;
  const showcase = payload.showcaseAchievement === undefined ? meta.showcase_achievement || null : String(payload.showcaseAchievement || '').trim().toLowerCase() || null;
  const acceptsTerms=payload.acceptPublicIdentityTerms===true;
  const hidden=publicIdentityHidden(meta);
  const wantsOwned=!isPlaceholderUsername(displayName);
  // Saving a leaderboard name or public profile happens next to the Public
  // Identity rules notice, so the save itself records acceptance; there is no
  // separate checkbox and acceptance never gates ranking.
  const recordsAcceptance=!hidden&&(acceptsTerms||wantsOwned||profilePublic)&&!publicIdentityTermsCurrent(meta);

  if (payload.favoriteSetId !== undefined && favorite && !allowedSets.has(favorite)) throw Object.assign(new Error('Choose a playable environment.'), { status: 400 });
  if (showcase && !unlocked.has(showcase)) throw Object.assign(new Error('Showcase an achievement you have unlocked.'), { status: 400 });
  if(hidden&&(payload.displayName!==undefined||payload.profilePublic===true||acceptsTerms)) {
    throw Object.assign(new Error('This display name is unavailable. Contact Pack One support if you believe this is a mistake.'),{status:403,code:'PUBLIC_IDENTITY_MODERATED'});
  }
  if(profilePublic&&!wantsOwned)throw Object.assign(new Error('Choose a display name before publishing a profile.'),{status:400});
  if(wantsOwned)assertPublicDisplayNameAllowed(displayName);

  try {
    await query(
      `WITH previous AS MATERIALIZED (
         SELECT profile_public,display_name FROM players WHERE id=$1::uuid FOR UPDATE
       ), changed AS (
         UPDATE players
         SET display_name=$2,profile_public=$3::boolean,favorite_set_id=$4,showcase_achievement=$5,
             username_owned=$6::boolean,
             public_identity_terms_version=CASE WHEN $7::boolean THEN $8 ELSE public_identity_terms_version END,
             public_identity_terms_accepted_at=CASE WHEN $7::boolean THEN now() ELSE public_identity_terms_accepted_at END,
             updated_at=now()
         FROM previous WHERE id=$1::uuid
         RETURNING previous.profile_public was_public,previous.display_name old_display_name
       ), events(event_name) AS (
         SELECT 'public_profile_enabled' FROM changed WHERE NOT was_public AND $3::boolean
         UNION ALL
         SELECT 'leaderboard_name_changed' FROM changed WHERE old_display_name IS DISTINCT FROM $2
         UNION ALL
         SELECT 'public_identity_terms_accepted' FROM changed WHERE $7::boolean
       )
       INSERT INTO analytics_events(player_id,event_name) SELECT $1::uuid,event_name FROM events`,
      [id,displayName,profilePublic,favorite,showcase,wantsOwned&&!hidden,recordsAcceptance,PUBLIC_IDENTITY_TERMS_VERSION],
    );
  } catch (error) {
    rethrowUsernameConflict(error);
  }
  if(bool(meta.profile_public)&&!profilePublic) {
    await query(`UPDATE game_results SET opponent_name='A creator'
      WHERE creator_challenge_id IN (
        SELECT id FROM creator_challenges WHERE source_owner_player_id=$1::uuid
      )`,[id]);
    await query(`UPDATE creator_challenges
      SET status='retired',creator_public_name='A creator',creator_handle=NULL,
          headline='Creator challenge unavailable',creator_post_run_note=NULL,
          source_owner_auth_user_id=NULL,
          privacy_removed_at=COALESCE(privacy_removed_at,now()),
          retired_at=COALESCE(retired_at,now()),updated_at=now(),
          publication_operation_ref=NULL,publication_error=NULL,
          publication_detail=CASE
            WHEN published_at IS NULL
            AND status NOT IN ('published','publishing')
            AND NOT (
              publication_detail->>'action'='publish'
              AND (
                publication_detail ? 'workflow'
                OR COALESCE(publication_detail#>>'{dispatch,state}','') IN ('accepted','ambiguous')
              )
            ) THEN
              jsonb_build_object(
                'action','retire','reason','profile_private',
                'live_verified',true,'static_cleanup','not_required'
              )
            ELSE
              jsonb_build_object(
                'action','retire','reason','profile_private',
                'live_verified',false,'static_cleanup','required',
                'dispatch',jsonb_build_object('state','pending','attempts',0)
              )
          END
      WHERE source_owner_player_id=$1::uuid`,[id]);
    await query(`INSERT INTO analytics_events(player_id,event_name,event_props)
      SELECT $1::uuid,'creator_privacy_retirement_pending',jsonb_build_object('reason','profile_private')
      WHERE EXISTS(SELECT 1 FROM creator_challenges WHERE source_owner_player_id=$1::uuid)`,[id]);
  }
  const updatedMeta = await profileMetaByPlayer(id);
  return json(await buildProfile(id, updatedMeta, { own: true }));
}
async function handleMyHistory(request) {
  const id = await player(request);
  const url = new URL(request.url);
  return json(await historyPage(id, url.searchParams.get('cursor'), url.searchParams.get('limit')));
}

async function handlePublicHistory(profileKey, request) {
  if (!PROFILE_KEY_RE.test(profileKey)) throw Object.assign(new Error('Invalid profile.'), { status: 400 });
  const viewerPlayerId=await optionalViewerPlayer(request);
  const meta = await profileMetaByKey(profileKey,{viewerPlayerId});
  if (!meta) return json({ error: 'Profile not found or private.' }, 404);
  const url = new URL(request.url);
  return json(await historyPage(meta.player_id, url.searchParams.get('cursor'), url.searchParams.get('limit'),{own:false}));
}

async function handleProfileLookup(request) {
  const payload = await readJson(request);
  const names = [...new Set((Array.isArray(payload.names) ? payload.names : [])
    .map((value) => String(value || '').trim().slice(0, 24))
    .filter((value) => value.length >= 2))].slice(0, 100);
  if (!names.length) return json({ profiles: {} });
  const result = await query(
    `WITH wanted AS (
       SELECT lower(value) lookup FROM jsonb_array_elements_text($1::jsonb)
     ), matches AS (
       SELECT w.lookup,p.display_name,p.profile_key,p.showcase_achievement,
              count(*) OVER (PARTITION BY w.lookup) match_count
       FROM wanted w
       JOIN players p ON lower(p.display_name)=w.lookup
       WHERE p.profile_public=true
         AND EXISTS(SELECT 1 FROM account_links a WHERE a.player_id=p.id)
         AND p.username_owned=true
         AND p.public_identity_hidden_at IS NULL
     )
     SELECT lookup,display_name,profile_key,showcase_achievement
     FROM matches
     WHERE match_count=1`,
    [JSON.stringify(names)],
  );
  const profiles = {};
  for (const row of result.rows) {
    profiles[row.lookup] = { display_name: row.display_name, profile_key: row.profile_key, showcase_achievement: row.showcase_achievement || null };
  }
  return json({ profiles });
}

async function route(request) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(request) });
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/health') return json({ ok: true, ...releaseMetadata(), service: 'pack1-growth', version: 3, google_play_maintenance_configured:PLAY_RUNTIME.ready&&PLAY_RUNTIME.maintenance, results_email_ready:resultsDeliveryConfiguration().ready, results_email_enabled:resultsDeliveryConfiguration().active, profiles: true, account_deletion_enabled:deletionEnabled(), verification_sweep_enabled:verificationSweepEnabled(), deletion_email_configured:deletionEmailConfigured(), launch_watcher_recovery_configured:launchWatcherRecoveryConfigured(), campaign_link_publish_configured:campaignLinkPublishConfigured(), apple_sign_in_configured:appleConfigured(), reminder_delivery_active:reminderReadiness().emailActive||reminderReadiness().pushActive, reminder_delivery_ready:reminderReadiness().emailReady, reminder_email_active:reminderReadiness().emailActive, reminder_push_active:reminderReadiness().pushActive, reminder_push_ready:reminderReadiness().pushReady });
  if(url.pathname==='/internal/google-play-maintenance'){
    if(request.method!=='POST')return json({error:'Not found.'},404);
    if(!PLAY_RUNTIME.ready||!PLAY_RUNTIME.maintenance)return json({error:'Unavailable.'},503);
    const trigger=verifyNeonScheduleTrigger(request,await readJson(request,8192),{names:PLAY_TRIGGER_NAMES});
    if(!trigger)return json({error:'Maintenance identity denied.'},403);
    const result=await runGooglePlayMaintenance({query,runtime:PLAY_RUNTIME,
      mode:trigger.name==='pack1-google-play-fast'?'fast':'discovery'});
    // Sanitized operational counts only; no provider or account identifiers.
    console.log(JSON.stringify({event:'google_play_maintenance',...result}));
    return json(result,result.ok?200:503);
  }
  if (url.pathname === '/internal/account-deletion-maintenance') return handleDeletionMaintenance(request);
  if (url.pathname === '/internal/daily-social-dispatch') return handleDailySocialDispatch(request);
  if (url.pathname === '/internal/site-monitor') return handleSiteMonitor(request);
  if(url.pathname==='/v1/admin/patreon-weekly'||url.pathname==='/v1/weekly-publisher')
    return weeklyPublisherRoute(request,{query,json,readJson,authAdmin:adminAccountIdentity});
  if (url.pathname === '/internal/results-email'||url.pathname === '/v1/admin/results-campaigns')
    return resultsEmailRoute(request,{query,json,readJson,authAdmin:adminAccountIdentity,trigger:verifyNeonScheduleTrigger});
  if (url.pathname === '/internal/account-deletion-maintenance-status') return handleDeletionMaintenanceStatus(request);
  if (/^\/v1\/(?:mobile\/)?account\/results$/.test(url.pathname)||/^\/v1\/results\/(?:launch|unsubscribe|provider-event)$/.test(url.pathname)||url.pathname==='/v1/admin/results')
    return resultsRoute(request,{query,json,readJson,authBrowser:r=>authSession(r,{required:true,allowLegacy:false,csrf:false}),authMutation:accountMutationAuth,authMobile:mobileAccountIdentity,authAdmin:adminAccountIdentity});
  if (url.pathname === '/internal/daily-reminders' || url.pathname === '/v1/reminders/unsubscribe' || url.pathname === '/v1/reminders/provider-event' || /^\/v1\/(?:mobile\/)?account\/reminders(?:\/devices)?$/.test(url.pathname))
    return reminderRoute(request,{query,json,readJson,authBrowser:(r)=>authSession(r,{required:true,allowLegacy:false,csrf:false}),authMutation:accountMutationAuth,authMobile:mobileAccountIdentity,trigger:verifyNeonScheduleTrigger,pacificDay:gameDateKey()});
  if (request.method === 'GET' && url.pathname === '/v1/account/google/callback') return handleGoogleCallback(request);
  if (request.method === 'GET' && url.pathname === '/v1/mobile/account/google/callback') return handleMobileGoogleCallback(request);
  if (request.method === 'POST' && url.pathname === '/v1/account/apple/callback') return handleAppleCallback(request);
  if (request.method === 'GET' && url.pathname === '/v1/mobile/version') return handleMobileVersionCheck(request,{query,json});
  if (url.pathname.startsWith('/v1/patreon/')) return handlePatreon(request,{query,authSession,json});
  if (url.pathname.startsWith('/v1/apple-subscriptions/')) return handleAppleSubscriptions(request,{query,json,readJson,mobileAccountIdentity});
  if (url.pathname.startsWith('/v1/google-play-subscriptions/')) return handleGooglePlaySubscriptions(request,{query,json,readJson,mobileAccountIdentity,runtime:PLAY_RUNTIME});
  const adminUserDeletionMatch=url.pathname.match(/^\/v1\/admin\/users\/[a-f0-9-]+\/(?:delete|deletion)$/i);
  if(request.method==='PATCH'&&/^\/v1\/admin\/users\/[a-f0-9-]+\/username$/i.test(url.pathname)) {
    const admin=await adminAccountIdentity(request,{mutation:true});
    return json(await handleAdminUsernameChange(request,query,url,{readJson,adminAuthUserId:admin.user_id}));
  }
  if(adminUserDeletionMatch&&['GET','POST'].includes(request.method)) {
    const admin=await adminAccountIdentity(request,{mutation:request.method==='POST'});
    const result=await handleAdminAccountDeletion(request,query,url,{
      readJson,
      adminAuthUserId:admin.user_id,
      deletionEnabled,
      resumeDeletionOperation,
    });
    return json(result.body,result.status);
  }
  if (url.pathname === '/v1/admin/campaign-links/publish') return handleCampaignLinkPublish(request,{query,readJson,allowedOrigins:ALLOWED_ORIGINS});
  if (/^\/v1\/admin\/creator-challenges\/[a-f0-9-]{36}\/publication$/i.test(url.pathname)) return handleCreatorChallengePublication(request,{query,readJson,allowedOrigins:ALLOWED_ORIGINS,today:gameDateKey()});
  if (/^\/v1\/admin\/creator-challenges\/[a-f0-9-]{36}\/purge$/i.test(url.pathname)) return handleCreatorChallengePurge(request,{query,readJson,allowedOrigins:ALLOWED_ORIGINS});
  if (request.method === 'POST' && url.pathname === '/internal/player-session-refresh') return handleBrowserPlayerSession(request,{existingOnly:true});
  if (request.method === 'POST' && url.pathname === '/v1/player/session') return handleBrowserPlayerSession(request);
  if (request.method === 'POST' && url.pathname === '/v1/player/migrate') return handlePlayerMigration(request);
  if (request.method === 'POST' && url.pathname === '/v1/account/signup') return handleAccountSignup(request);
  if (request.method === 'POST' && url.pathname === '/v1/account/signin') return handleAccountSignin(request);
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/signup') return handleMobileAccountSignup(request);
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/signin') return handleMobileAccountSignin(request);
  if (request.method === 'POST' && url.pathname === '/v1/account/apple/start') return beginAppleFlow(request,{mobile:false});
  if (request.method === 'POST' && url.pathname === '/v1/account/apple/finish') return consumeAppleHandoff(request,{mobile:false});
  if (request.method === 'POST' && url.pathname === '/v1/account/delete/apple/start') return beginAppleDeleteFlow(request,{mobile:false});
  if (request.method === 'POST' && url.pathname === '/v1/account/delete/apple/finish') return finishAppleDeleteFlow(request,{mobile:false});
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/apple/start') return beginAppleFlow(request,{mobile:true});
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/apple/finish') return consumeAppleHandoff(request,{mobile:true});
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/delete/apple/start') return beginAppleDeleteFlow(request,{mobile:true});
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/delete/apple/finish') return finishAppleDeleteFlow(request,{mobile:true});
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/apple/native') return handleMobileAppleNative(request);
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/google/start') return handleMobileGoogleStart(request);
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/google/finish') return handleMobileGoogleFinish(request);
  if (request.method === 'POST' && url.pathname === '/v1/account/send-verification-email') return handleVerificationEmailRequest(request);
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/send-verification-email') return handleVerificationEmailRequest(request,{mobile:true});
  if (request.method === 'POST' && url.pathname === '/v1/account/request-password-reset') return handlePasswordResetRequest(request);
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/request-password-reset') return handlePasswordResetRequest(request,{mobile:true});
  if (request.method === 'POST' && url.pathname === '/v1/account/reset-password') return handlePasswordReset(request);
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/reset-password') return handlePasswordReset(request,{mobile:true});
  if (request.method === 'POST' && url.pathname === '/v1/account/password-change') return handlePasswordChange(request);
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/password-change') return handlePasswordChange(request,{mobile:true});
  if (request.method === 'POST' && url.pathname === '/v1/account/delete/verification/start') return handleAccountDeleteVerificationStart(request);
  if (request.method === 'POST' && url.pathname === '/v1/account/delete') return handleAccountDelete(request);
  if (request.method === 'POST' && url.pathname === '/v1/account/migrate') return handleAccountMigration(request);
  if (request.method === 'POST' && url.pathname === '/v1/account/link-browser') return handleLink(request,{browser:true});
  if (request.method === 'POST' && url.pathname === '/v1/session') return handleSession(request);
  if (request.method === 'POST' && url.pathname === '/v1/events') return handleEvents(request);
  if (request.method === 'POST' && url.pathname === '/v1/results') return handleResult(request);
  if (request.method === 'GET' && url.pathname === '/v1/stats') return handleStats(request);
  if (request.method === 'POST' && url.pathname === '/v1/account/link') return handleLink(request);
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/link') return handleLink(request,{mobile:true});
  if (request.method === 'GET' && url.pathname === '/v1/account/session') return handleAccount(request);
  if (request.method === 'POST' && url.pathname === '/v1/account/signout') return handleSignout(request);
  if (request.method === 'GET' && url.pathname === '/v1/mobile/account/session') return handleMobileAccount(request);
  if (request.method === 'GET' && url.pathname === '/v1/mobile/profile/me') return handleMobileMyProfile(request);
  if (request.method === 'GET' && url.pathname === '/v1/mobile/profile/rankings') return handleMyPastRankings(request,{mobile:true});
  if (request.method === 'GET' && url.pathname === '/v1/mobile/profile/insights') return handleMyInsights(request,{mobile:true});
  if (request.method === 'GET' && url.pathname === '/v1/mobile/profile/insights/decision') return handleMyInsightDecision(request,{mobile:true});
  if (request.method === 'GET' && url.pathname === '/v1/mobile/profile/history') return handleMobileMyHistory(request);
  if (request.method === 'PATCH' && url.pathname === '/v1/mobile/profile') return handleProfileUpdate(request,{mobile:true});
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/signout') return handleMobileSignout(request);
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/delete/verification/start') return handleAccountDeleteVerificationStart(request,{mobile:true});
  if (request.method === 'POST' && url.pathname === '/v1/mobile/account/delete') return handleAccountDelete(request,{mobile:true});
  if (request.method === 'GET' && url.pathname === '/v1/account/daily-dates') return handleDates(request);
  if (request.method === 'GET' && url.pathname === '/v1/profile/me') return handleMyProfile(request);
  if (request.method === 'GET' && url.pathname === '/v1/profile/rankings') return handleMyPastRankings(request);
  if (request.method === 'GET' && url.pathname === '/v1/profile/insights') return handleMyInsights(request);
  if (request.method === 'GET' && url.pathname === '/v1/profile/insights/decision') return handleMyInsightDecision(request);
  if (request.method === 'PATCH' && url.pathname === '/v1/profile') return handleProfileUpdate(request);
  if (request.method === 'GET' && url.pathname === '/v1/profile/history') return handleMyHistory(request);
  if (request.method === 'POST' && url.pathname === '/v1/profile-lookup') return handleProfileLookup(request);

  const mobileIdentityAction = url.pathname.match(/^\/v1\/mobile\/profile\/([a-f0-9]{16})\/(report|block)$/);
  if (request.method === 'POST' && mobileIdentityAction?.[2] === 'report') return handlePublicIdentityReport(request,mobileIdentityAction[1],{mobile:true});
  if (['POST','DELETE'].includes(request.method) && mobileIdentityAction?.[2] === 'block') return handlePublicIdentityBlock(request,mobileIdentityAction[1],{mobile:true});
  const identityAction = url.pathname.match(/^\/v1\/profile\/([a-f0-9]{16})\/(report|block)$/);
  if (request.method === 'POST' && identityAction?.[2] === 'report') return handlePublicIdentityReport(request,identityAction[1]);
  if (['POST','DELETE'].includes(request.method) && identityAction?.[2] === 'block') return handlePublicIdentityBlock(request,identityAction[1]);
  const mobileProfileMatch = url.pathname.match(/^\/v1\/mobile\/profile\/([a-f0-9]{16})$/);
  if (request.method === 'GET' && mobileProfileMatch) return handlePublicProfile(mobileProfileMatch[1],request);
  const historyMatch = url.pathname.match(/^\/v1\/profile\/([a-f0-9]{16})\/history$/);
  if (request.method === 'GET' && historyMatch) return handlePublicHistory(historyMatch[1], request);
  const profileMatch = url.pathname.match(/^\/v1\/profile\/([a-f0-9]{16})$/);
  if (request.method === 'GET' && profileMatch) return handlePublicProfile(profileMatch[1],request);
  return json({ error: 'Not found.' }, 404);
}

export default {
  async fetch(request) {
    const internalMaintenance=new Set(['/internal/account-deletion-maintenance','/internal/account-deletion-maintenance-status','/internal/daily-reminders','/internal/daily-social-dispatch','/internal/site-monitor','/internal/results-email','/internal/google-play-maintenance']).has(new URL(request.url).pathname);
    if(!internalMaintenance){const denied=guardIngress(request);if(denied)return denied;}
    try {
      return withCors(await observedRoute(request,'growth',route), request);
    } catch (error) {
      const playPath=new URL(request.url).pathname;
      if(playPath.startsWith('/v1/google-play-subscriptions/')||playPath==='/internal/google-play-maintenance'){
        const status=[400,401,403,404,409,413,415,429,503].includes(Number(error?.status))?Number(error.status):503;
        const code=typeof error?.code==='string'&&/^PLAY_[A-Z_]{1,60}$/.test(error.code)?error.code:'PLAY_UNAVAILABLE';
        console.warn(JSON.stringify({event:'google_play_request_rejected',status,code}));
        const message=code==='PLAY_OWNERSHIP'?'This purchase could not be linked to this Pack One account. Contact support.':
          code==='PLAY_UNSUPPORTED'?'This purchase is not available for Pack One Elite.':
          status===401?'Sign in to your Pack One account.':status===429?'Too many requests. Try again shortly.':
          status===404?'Not found.':status===400?'Google Play did not return a verifiable purchase.':'Google Play subscriptions are temporarily unavailable.';
        const result=json({error:message,code},status);
        if(status===429&&Number(error.retryAfter)>0)result.headers.set('retry-after',String(Math.ceil(error.retryAfter)));
        return withCors(result,request);
      }
      if(new URL(request.url).pathname.includes('/results')) {
        const status=error?.resultsSafe?Number(error.status||400):[401,403].includes(Number(error?.status))?Number(error.status):503;
        return withCors(json({error:error?.resultsSafe?error.message:status===401?'Sign in to manage these choices.':'Results preferences are temporarily unavailable.'},status),request);
      }
      if(new URL(request.url).pathname.includes('reminders')) {
        const status=error?.reminderSafe?Number(error.status||400):[401,403].includes(Number(error?.status))?Number(error.status):503;
        console.error(JSON.stringify({event:'reminder_request_rejected',status,code:error?.reminderSafe?String(error.code||'REMINDER_REQUEST'):'REMINDER_UNAVAILABLE'}));
        return withCors(json({error:error?.reminderSafe?error.message:status===401?'Sign in to manage reminders.':status===403?'Account request could not be verified.':'Reminder settings are temporarily unavailable.',
          ...(error?.reminderSafe&&error.code?{code:error.code}:{})},status),request);
      }
      // Expected guest- and account-session 401s become one structured line
      // naming why, instead of an untyped stack trace per request (#803).
      if(error?.status===401&&error?.playerSessionReason)console.log(JSON.stringify(playerSessionRejection(request,error.playerSessionReason)));
      else if(error?.status===401&&error?.accountSessionReason)console.log(JSON.stringify(accountSessionRejection(request,error.accountSessionReason)));
      else if(error?.status===403&&error?.accountCsrfReason)
        console.log(JSON.stringify(sessionRejection('account_csrf_rejected',request,error.accountCsrfReason)));
      else console.error(error);
      const status=Number(error?.status||500);
      const response=json({
        error: status===500?'Request failed. Please try again.':error.message,
        ...(error?.code?{code:String(error.code)}:{}),
        ...(Number(error?.retryAfter)>0?{retryAfter:Math.ceil(Number(error.retryAfter))}:{}),
        ...(error?.deletionCommitted&&error?.deletion?{
          deletionCommitted:true,
          operationId:error.operationId||error.deletion.operation_id||null,
          deletion:error.deletion,
          ...(error.notification?{notification:error.notification}:{}),
        }:{}),
      },status);
      if(error.retryAfter)response.headers.set('retry-after',String(error.retryAfter));
      // Internal finite classification, never a player id or an input header.
      // The gateway consumes it only on these auth endpoints and strips it.
      if(status===429&&error?.rateLimitScope==='mobile-account-auth'&&request.method==='POST'&&
        /^\/v1\/mobile\/account\/(?:signin|signup)$/.test(new URL(request.url).pathname))
        response.headers.set(RATE_LIMIT_CLASS_HEADER,AUTH_LIMIT_CLASS);
      return withCors(tagBackendResponse(response,error), request);
    }
  },
};

export { query, player, readJson, json, withCors, gameDateKey, normalizedRecoveryEmail, recoveryRateKey, consumeRecoveryLimit };
