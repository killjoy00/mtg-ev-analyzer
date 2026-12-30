import { installRenderLifecycle } from './render-lifecycle.mjs';
import { signalAccountChange } from './growth-api.mjs';
import { normalizeAcquisitionValue as acquisitionValue } from './campaign-links.mjs';
import { installClientErrorReporting } from './client-errors.mjs';

// Authentication cookies are first-party to packone.pro. Treat the GitHub Pages
// hostname as a publishing mirror, never as a second account origin.
if (location.hostname === 'killjoy00.github.io') {
  location.replace('https://packone.pro' + location.pathname + location.search + location.hash);
} else {

installClientErrorReporting((name,props)=>import('./retention-events.mjs').then(({trackEvent})=>trackEvent(name,props)));

const params = new URLSearchParams(location.search);
// Google's tag is only for visitors who arrived from a Google ad in the last
// week. A blocked or failed import must never affect the game.
function arrivedFromGoogleAd(){
  if(['gclid','gbraid','wbraid'].some(key=>params.has(key)))return true;
  try{return localStorage.getItem('pack1-ad-arrival-v1')!=null;}catch{return false;}
}
if(arrivedFromGoogleAd())void import('./arrival-conversion.mjs').then(({installArrivalMeasurement})=>installArrivalMeasurement()).catch(()=>{});
const resultShare=params.get('ref')==='result_share'&&params.get('game')==='draft-run'&&params.get('daily')==='1';
const utmSource=acquisitionValue(params.get('utm_source'));
const campaign=acquisitionValue(params.get('utm_campaign'));
const medium=acquisitionValue(params.get('utm_medium'));
let referrerHost=null;
if(!utmSource&&!resultShare&&document.referrer) {
  try {
    const referrer=new URL(document.referrer);
    if(referrer.hostname&&referrer.hostname!==location.hostname)referrerHost=referrer.hostname.toLowerCase().replace(/\.$/,'');
  } catch {}
}
const hadAttributionParams=['utm_source','utm_campaign','utm_medium'].some(key=>params.has(key));
for(const key of ['utm_source','utm_campaign','utm_medium'])params.delete(key);
// New result-share links carry the sharer's Daily date so the game can say
// when a friend's score came from an earlier Daily. Old links have none.
const sharedDay=resultShare&&/^\d{4}-\d{2}-\d{2}$/.test(params.get('d')||'')?params.get('d'):null;
if(resultShare) {
  window.PACK1_ENTRY_SOURCE='result_share';
  if(sharedDay)window.PACK1_SHARED_DAY=sharedDay;
  params.delete('ref');
  params.delete('d');
}
if(hadAttributionParams||resultShare)history.replaceState({},'',`${location.pathname}${params.size?'?'+params:''}${location.hash}`);
const {trackEvent:trackArrivalEvent}=await import('./retention-events.mjs');
trackArrivalEvent('acquisition_touch',{
  source:resultShare?'result_share':utmSource||referrerHost||'direct',
  ...(campaign?{campaign}:{}),
  ...(medium?{medium}:{}),
  ...(referrerHost?{referrer_host:referrerHost}:{})
});
if(resultShare)trackArrivalEvent('daily_share_arrival',{source:'result_share',daily:true,kind:sharedDay?'dated':'undated'});
// Previously published legacy links show a retirement notice.
const historicalShare = params.has('challenge') && params.get('game') !== 'draft-run';
if (!historicalShare && (params.has('legacy-board') || params.has('mode') || params.has('seed') || (params.get('set') === 'powered-cube' && params.get('game') !== 'draft-run'))) {
  const cube = params.get('set') === 'powered-cube', legacyBoard = params.has('legacy-board');
  for (const key of ['legacy-board', 'mode', 'seed', 'vs', 'by', 'modes']) params.delete(key);
  params.set('game', 'draft-run');
  if(legacyBoard)params.set('board','daily');else params.set('daily','1');
  if (!cube) params.delete('set');
  history.replaceState({}, '', `${location.pathname}?${params}`);
} else if (params.has('modes')) {
  params.delete('modes');
  history.replaceState({}, '', `${location.pathname}${params.size ? '?' + params : ''}`);
}
installRenderLifecycle();
document.querySelector('#brand-home').onclick = () => location.href = './';
document.querySelector('#daily-nav').onclick = () => location.href = '?game=draft-run&daily=1';

const topActions=document.querySelector('.top-actions');
const howNav=document.querySelector('#how-nav');
const account=document.querySelector('#account-nav');
const dynamicNavIds=['leaderboard-nav'];
function syncPrimaryNavState(state) {
  const signed=state==='signed-in',checking=state==='checking',unavailable=state==='unavailable';
  topActions.dataset.accountState=state;
  topActions.classList.toggle('is-account-checking',checking);
  // The checking shell reserves the signed-in geometry so returning members do
  // not watch Practice / Leaders push the navigation around after auth.
  topActions.classList.toggle('is-signed-nav',signed||checking);
  if(howNav)howNav.hidden=signed||checking;
  for(const id of dynamicNavIds) {
    const link=document.querySelector('#'+id);
    if(!link)continue;
    link.hidden=!(signed||checking);
    if(checking) {
      link.setAttribute('aria-hidden','true');
      link.tabIndex=-1;
    } else {
      link.removeAttribute('aria-hidden');
      link.removeAttribute('tabindex');
    }
  }
  if(account) {
    account.dataset.accountState=state;
    account.toggleAttribute('aria-busy',checking);
    account.textContent=signed?'My Pack One':state==='signed-out'?'Sign in':unavailable?'Retry account':'Account';
    account.title=unavailable?'Account status is temporarily unavailable. Try checking your account again.':'';
  }
}
syncPrimaryNavState('checking');

// Mark the section the reader is in; site-nav.mjs does the same on content pages.
{
  const current=params.has('account')||params.has('profile')||params.has('patreon')?'account-nav'
    :params.has('board')?'leaderboard-nav'
    :params.get('game')==='draft-run'&&params.get('daily')!=='1'?'practice-nav'
    :'daily-nav';
  document.querySelector('#'+current)?.setAttribute('aria-current','page');
}

const deletionState=params.get('account');
if (deletionState==='deleted'||deletionState==='deleting') {
  syncPrimaryNavState('signed-out');
  if(account)account.onclick=()=>location.href='./?account=1';
  const app=document.querySelector('#app');
  if(app) {
    const complete=deletionState==='deleted';
    app.innerHTML=`<section class="account-page growth-page"><header><p class="eyebrow">Account deletion</p><h1>${complete?'Your Pack One account has been deleted.':'Your deletion request has been accepted.'}</h1><p>${complete?'This action cannot be undone.':'You have been signed out. Deletion is still being completed and cannot be cancelled. No further action is required.'}</p></header><div class="account-actions"><a class="button primary" href="./">Return to Pack One</a></div></section>`;
  }
} else if (historicalShare) {
  const { installHistoricalShare } = await import('./historical-share.mjs');
  await installHistoricalShare();
  const growth=await import('./growth.mjs?v=51');
  await growth.installGrowthLayer();
  syncPrimaryNavState(growth.accountState());
  if(account)account.onclick=()=>void growth.renderAccount({source:'nav'});
} else {
  // Paint the real Daily layout immediately, but keep account/progress-specific
  // claims neutral until the cookie-backed session and Daily status resolve.
  const direct = !params.has('profile') && !params.has('account') && !params.has('patreon');
  const [home, growth, game] = await Promise.all([
    direct && params.get('game') !== 'draft-run' ? import('./daily-home.mjs?v=49') : null,
    import('./growth.mjs?v=51'),
    direct && params.get('game') === 'draft-run' && !params.has('auth') ? import('./draft-run-product.mjs?v=65') : null,
  ]);
  home?.renderDailyHome(null,'checking');
  const identityReady = growth.installGrowthLayer();

  if(account)account.onclick = async () => {
    await identityReady;
    if(growth.accountState()==='unavailable') {
      await growth.refreshAccountSession();
      syncPrimaryNavState(growth.accountState());
      return;
    }
    await growth.renderAccount({source:'nav'});
  };
  async function refreshPrimaryNav({recheck=false}={}) {
    if(recheck)await growth.refreshAccountSession();
    else await identityReady;
    syncPrimaryNavState(growth.accountState());
  }
  void refreshPrimaryNav();
  window.addEventListener('packone-account-changed',()=>void refreshPrimaryNav({recheck:true}));
  if (params.has('auth')) {
    await identityReady;
    await growth.resumeAccountAuth(params.get('auth'));
  } else if (params.has('patreon')) {
    await identityReady;
    const patreonResult=params.get('patreon');
    if(patreonResult==='connected')signalAccountChange();
    if(patreonResult==='activate'||growth.hasPatreonActivationIntent()) {
      await growth.renderPatreonActivation({result:patreonResult==='activate'?null:patreonResult,source:patreonResult==='activate'?'welcome_note':'oauth_return'});
    } else {
      const profiles=await import('./profile-product.mjs?v=38');
      profiles.installProfileProductLayer();
      (await import('./profile-polish.mjs?v=7')).installProfilePolish();
      await profiles.renderMyProfile();
    }
    const clean=new URL(location.href);clean.searchParams.delete('patreon');
    history.replaceState({},'',clean.pathname+(clean.searchParams.size?'?'+clean.searchParams:''));
  } else if (home) home.installDailyHome(identityReady);
  else if (params.has('account')) {
    await identityReady;
    if (!['deleted','deleting'].includes(params.get('account'))) {
      await growth.renderAccount({source:'route'});
      // My Pack One opens the matching Settings panel for existing account links.
    }
  } else if (params.has('profile')) {
    await identityReady;
    (await import('./profile-product.mjs?v=38')).installProfileProductLayer();
  } else {
    await identityReady;
    await refreshPrimaryNav();
    await game.installDraftRunPage();
  }
}

}
