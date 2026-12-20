import {expectedPlayerDailySelection,expectedPlayerDailyContent,assertPlayerDailyRuntime} from '../scripts/player-daily-release-control.mjs';
import {expectedPlayerPracticeMode,assertPlayerPracticeRuntime} from '../scripts/player-practice-release-control.mjs';
import {expectedSponsorshipMode,expectedSponsorshipDelivery,expectedSponsorshipWebReady} from '../scripts/sponsorship-release-control.mjs';
import {verifyResultsLaunch} from '../scripts/verify-results-launch.mjs';
import assert from 'node:assert/strict';
import {PROD_AUTH_BASE} from '../worker/account-config.mjs';
import {ADMIN_API_VERSION} from '../admin-api-contract.mjs';
const commit=process.argv[2];
assert.match(commit||'',/^[a-f0-9]{40}$/);
const base='https://api.packone.pro';
async function call(path,options={}) {
  const response=await fetch(base+path,{redirect:'manual',signal:AbortSignal.timeout(30000),...options});
  const data=await response.json().catch(()=>({}));
  assert.equal(response.status,options.expected||200,path+': '+response.status+' '+JSON.stringify(data));
  assert.equal(response.headers.get('cache-control'),'no-store');
  return {response,data};
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function exactRelease(service) {
  let last=null,error=null;
  for(let attempt=0;attempt<15;attempt++) {
    try {
      const {data}=await call('/'+service+'/health?quick=1');
      last=data.release_commit||null;error=null;
      if(last===commit)return;
    } catch(cause) {error=cause;}
    if(attempt<14)await sleep(2000);
  }
  if(error)throw error;
  assert.equal(last,commit,service+' exact release');
}
for(const service of ['legacy','growth','draft'])await exactRelease(service);
const expectedPlayerDaily=expectedPlayerDailySelection(process.argv);
const expectedContent=expectedPlayerDailyContent(process.argv);
const expectedPractice=expectedPlayerPracticeMode(process.argv);
if(expectedPlayerDaily!==null){
  const {data}=await call('/draft/health?quick=1');
  assertPlayerDailyRuntime(data,expectedPlayerDaily,commit);
  if(expectedContent!==null)assert.equal(data.player_daily_content_enabled,expectedContent,'Daily content runtime mode');
}
if(expectedPractice!==null){
  const {data}=await call('/draft/health?quick=1');
  assertPlayerPracticeRuntime(data,expectedPractice,commit);
}
// A deployment is not Admin-ready until all three independently released
// surfaces agree: published Pages, gateway and Draft backend. Cloudflare
// Workers can temporarily serve the prior gateway version after the publish
// control returns. Retry *read-only health/asset probes* within the same
// bounded settle window as the exact-release markers; never replay mutations.
const origin='https://packone.pro';
async function awaitAdminVersionAlignment(){
  let observed={backend:null,gateway:null,pages:null},lastError=null;
  for(let attempt=0;attempt<15;attempt++){
    try {
      const {response,data}=await call('/draft/health?quick=1',{
        headers:{origin},cache:'no-store',signal:AbortSignal.timeout(10000),
      });
      const published=await fetch(origin+'/admin-api-contract.mjs',{
        cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(10000),
      });
      assert.equal(published.status,200,'Published Pages Admin contract must be accessible');
      const publishedCode=await published.text();
      observed={
        backend:Number(data.admin_api_version)||null,
        gateway:response.headers.get('x-pack1-admin-api-version'),
        pages:publishedCode.match(/^export const ADMIN_API_VERSION=([0-9]+);\s*$/m)?.[1]||null,
      };
      lastError=null;
      if(observed.backend===ADMIN_API_VERSION&&observed.gateway===String(ADMIN_API_VERSION)
        &&observed.pages===String(ADMIN_API_VERSION)) {
        console.log('Admin Pages/gateway/backend v'+ADMIN_API_VERSION+' aligned after '+(attempt+1)+' read-only probe(s).');
        return;
      }
    }catch(error){lastError=error;}
    if(attempt<14)await sleep(2000);
  }
  if(lastError)throw lastError;
  assert.deepEqual(observed,{
    backend:ADMIN_API_VERSION,gateway:String(ADMIN_API_VERSION),pages:String(ADMIN_API_VERSION),
  },'Admin Pages/gateway/Draft API versions must converge before release acceptance');
}
await awaitAdminVersionAlignment();
const expectedSponsorships=expectedSponsorshipDelivery(process.argv);
if(expectedSponsorships!==null){
  const webReady=expectedSponsorshipWebReady(process.argv);
  assert.ok(!expectedSponsorships||webReady,'live sponsorships require a ready web client');
  const {data:flags}=await call('/draft/health?quick=1');
  assert.equal(flags.release_commit,commit);
  assert.equal(flags.sponsorship_admin_enabled,true);
  assert.equal(flags.sponsorship_delivery_mode,expectedSponsorshipMode(process.argv));
  assert.equal(flags.sponsorship_delivery_enabled,expectedSponsorships);
  if(!expectedSponsorships){
    const {data:delivery}=await call('/draft/v1/sponsorships?surface=home',{headers:{origin}});
    assert.deepEqual(delivery,{enabled:false,creatives:{}},'public issuance disabled without a player lookup');
  }
  // Do not request live sponsor creative or create synthetic production events.
  await call('/draft/v1/admin/sponsorships',{headers:{origin},expected:401});
  const config=await fetch(origin+'/sponsorship-config.js',{cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(10000)});
  assert.equal(config.status,200,'sponsorship configuration published');
  assert.match(await config.text(),webReady?/enabled:\s*true\b/:/enabled:\s*false\b/,'published web client readiness');
  const admin=await fetch(origin+'/admin/sponsorships.mjs',{cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(10000)});
  assert.equal(admin.status,200,'Admin sponsorship module published');
  console.log('Sponsorship release verified: owner management enabled, public delivery '+(expectedSponsorships?'enabled':'disabled')+', protected Admin route and Pages assets verified.');
}
console.log(JSON.stringify({event:'results_privacy_launch_verified',...await verifyResultsLaunch({expectedActive:true})}));
// A version-aligned release can still omit new Admin endpoints from the
// Cloudflare gateway allowlist. A no-session GET must reach the Neon Admin
// guard (401), not die at the gateway as an unrecognized route (404).
for(const path of [
  '/v1/admin/overview/trends',
  '/v1/admin/overview/health',
  '/v1/admin/insights/quality-watch',
  '/v1/admin/campaign-performance',
  '/v1/admin/youtube',
]) {
  const {response}=await call('/draft'+path,{headers:{origin},expected:401});
  assert.equal(response.headers.get('access-control-allow-origin'),origin);
}
console.log('All five read-only Admin dashboard routes reach the protected production backend.');

const mobileLeaderboardToken='p1_00000000-0000-4000-8000-000000000000.'+'A'.repeat(43);
await call('/draft/v1/leaderboard?period=daily&environment=mixed',{
  headers:{'x-pack1-mobile-session':mobileLeaderboardToken},
});
// #2140: a well-shaped but deliberately invalid native player credential must
// reach the upstream owner guard (401), not the gateway route denial (403).
// No production player, account, run or deck data is created or retrieved.
for(const platform of ['ios','android']) {
  for(const linked of [false,true]) {
    const response=await fetch(base+'/draft/v1/runs/00000000-0000-4000-8000-000000000000/deck?round=0',{
      headers:{'x-pack1-mobile-session':mobileLeaderboardToken,'x-pack1-client-platform':platform,
        ...(linked?{'x-pack1-mobile-account':'B'.repeat(43)}:{})},
      redirect:'manual',signal:AbortSignal.timeout(30000),
    });
    assert.equal(response.status,401,platform+' '+(linked?'linked':'guest')+' deck route must reach the owning-run auth guard');
    await response.body?.cancel();
  }
}
console.log('Native trophy deck route admission and unauthenticated rejection verified on both platforms.');
const created=await call('/growth/v1/player/session',{
  method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({displayName:'QA secure auth release'}),expected:201,
});
assert.ok(created.data.playerId);
assert.equal(created.data.token,undefined,'browser session never returns player bearer');
const set=created.response.headers.getSetCookie?.()||[created.response.headers.get('set-cookie')].filter(Boolean);
const playerLine=set.find(row=>row.startsWith('__Host-pack1_player='));
assert.ok(playerLine,'gateway relays the HttpOnly player cookie');
const playerCookie=playerLine.split(';')[0];
const refreshed=await call('/growth/v1/player/session',{
  method:'POST',headers:{origin,'content-type':'application/json',cookie:playerCookie},body:'{}',
});
assert.equal(refreshed.data.playerId,created.data.playerId,'refresh preserves the same player');
assert.equal(refreshed.response.headers.get('set-cookie'),null,'refresh creates no replacement identity');
const daily=await call('/draft/v1/daily-status',{headers:{origin,cookie:playerCookie}});
assert.deepEqual(daily.data.membership,{connected:false});
assert.equal(daily.response.headers.get('access-control-allow-origin'),origin);
assert.equal(daily.response.headers.get('access-control-allow-credentials'),'true');
const neonAuth=PROD_AUTH_BASE;
const googleResponse=await fetch(neonAuth+'/sign-in/social',{
  method:'POST',
  headers:{origin,'content-type':'application/json'},
  body:JSON.stringify({
    provider:'google',
    callbackURL:'https://packone.pro/?auth=google',
    newUserCallbackURL:'https://packone.pro/?auth=google',
    errorCallbackURL:'https://packone.pro/?auth=google-error',
    disableRedirect:true,
  }),
  redirect:'manual',
  signal:AbortSignal.timeout(30000),
});
const google=await googleResponse.json().catch(()=>({}));
assert.equal(googleResponse.status,200,'Neon Auth Google start: '+googleResponse.status+' '+JSON.stringify(google));
assert.equal(googleResponse.headers.get('access-control-allow-origin'),origin);
const target=new URL(google.url);
assert.equal(target.protocol,'https:');
const rejected=await fetch(base+'/growth/v1/player/session',{
  method:'POST',headers:{origin:'https://example.invalid','content-type':'application/json'},body:'{}',redirect:'manual',
  signal:AbortSignal.timeout(30000),
});
assert.equal(rejected.status,403);
console.log('Production Admin v'+ADMIN_API_VERSION+' Pages/gateway/backend contract, first-party gateway, mobile leaderboard, player cookie, credentialed CORS and browser-origin Google OAuth start passed.');
