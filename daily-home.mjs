import {bindResultsInvitation} from './results-settings.mjs?v=5';
import {applyStoreBadges} from './store-badges.mjs?v=1';
import { loadDailyStatus } from './growth-api.mjs';
import { todayStatus, gameDateKey } from './today-status.mjs';
import { dailyResetCue } from './game-date.mjs';

let generation = 0;
let installed = false;
let lastDay;
const games = [
  { key: 'draftRun', number: '01', environment: 'mixed', title: 'Draft Run', description: 'A mix of draft sets.', href: '?game=draft-run&daily=1' },
  { key: 'latest', number: '02', environment: 'latest', title: 'Latest Set', description: '', href: '?game=draft-run&set=latest&daily=1' },
  { key: 'cube', number: '03', environment: 'powered-cube', title: 'Powered Cube', description: 'Picks from Arena Cube drafts.', href: '?game=draft-run&set=powered-cube&daily=1' },
];

// Owner review pending (#1808): the fourth tile appears only on Flashback days.
const FLASHBACK_DESCRIPTION='This week’s Arena Flashback set. Not on leaderboards.';
const escapeText=value=>String(value).replace(/[&<>]/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;'})[c]);

export function dailyHomeMarkup(profile, day = gameDateKey(), state = 'ready') {
  if(profile?.day&&profile.day!==day)state='unavailable';
  const checking=state==='checking',unavailable=state==='unavailable',ready=!checking&&!unavailable;
  const status = todayStatus(profile, day);
  const dailyDate=new Intl.DateTimeFormat('en-US',{month:'long',day:'numeric',timeZone:'UTC'}).format(new Date(day+'T12:00:00Z'));
  const claimed=ready&&Boolean(profile?.player?.claimed);
  const rankingReason=ready?profile?.ranking_identity?.reason:null;
  const displayNameAttention=['username_taken','username_required','name_not_allowed'].includes(rankingReason);
  const dailyStreak=ready?Number(profile?.daily_streak||0):0;
  // Reset and streak are post-completion information, not pre-play prompts.
  const allComplete=ready&&status.completed===3;
  const showHomeStatus=allComplete&&claimed;
  const showProgress=ready&&Array.isArray(profile?.daily_history);
  const verifiedName=ready&&profile?.day===day&&typeof profile.latest_daily_set_name==='string'?profile.latest_daily_set_name.trim():'';
  const latestName=verifiedName.toLowerCase()==='latest set'?'':verifiedName;
  return `<section class="daily-home${showHomeStatus?' has-home-status':showProgress?' has-home-progress':''}" data-daily-home data-home-state="${state}" data-completed="${ready?status.completed:'pending'}">
    <header class="daily-home-heading"><h1>Eight picks. What would you take?</h1><p>Make your picks from real Magic: The Gathering drafts, then see what the trophy drafters took.</p><div class="daily-home-datebar"><time datetime="${day}">${dailyDate} Dailies</time><span data-sponsor-slot="presenting_home" hidden></span></div></header>
    ${showHomeStatus?`<div class="daily-home-status" role="status" aria-label="Daily progress, reset and streak"><span class="daily-home-progress">${status.completed} of 3 complete</span><strong data-daily-reset>${dailyResetCue()}</strong>${dailyStreak>0?`<span class="daily-home-streak">${dailyStreak}-day streak</span>`:''}</div>`:showProgress?`<span class="daily-home-progress daily-home-progress-line" role="status">${status.completed} of 3 complete</span>`:''}
    ${displayNameAttention?`<aside class="daily-home-identity-warning" role="alert"><div><strong>${rankingReason==='name_not_allowed'?'That display name is not allowed. Choose another to join Daily leaderboards.':rankingReason==='username_taken'?'Choose a different display name. That one is already taken.':'Choose a display name to join the leaderboard.'}</strong><p>Your Daily scores need a unique display name to appear on the leaderboard.</p></div><button class="button secondary" type="button" data-home-username>Change display name</button></aside>`:''}
    <div class="daily-home-games">${[...games,...(ready&&status.flashback?[{ key: 'flashback', number: '04', environment: 'flashback', title: status.flashback.title, description: FLASHBACK_DESCRIPTION, href: '?game=draft-run&set=flashback&daily=1' }]:[])].map(game => {
      const result = status[game.key];
      const complete=ready&&result.complete;
      const startHere=ready&&status.completed===0&&game.key==='draftRun'&&!claimed;
      const description=game.environment==='latest'?latestName:game.description;
      const stateClass=complete?'is-complete':ready?'is-unplayed':'is-pending';
      return `<article class="daily-home-game ${stateClass}${startHere ? ' is-start-here' : ''}" data-environment="${game.environment}">
        <span class="daily-home-number" aria-hidden="true">${game.number}</span>
        <div class="daily-home-game-copy">${startHere?'<p class="daily-home-label"><span class="daily-home-start">Start here</span></p>':''}<h2>${escapeText(game.title)}</h2>${complete?`<p class="daily-home-completion">${game.environment==='latest'&&latestName?`${escapeText(latestName)} · `:''}Complete · <strong class="daily-home-score">${result.score}<span>/100</span></strong></p>`:description?`<p>${escapeText(description)}</p>`:''}</div>
        ${game.key==='flashback'?'':`<div class="sponsor-format" data-sponsor-slot="format_home:${game.environment}" hidden></div>`}
        <div class="daily-home-mark" aria-hidden="true"><span class="p1-card p1-card-back"><span>P<sup>1</sup></span></span><span class="p1-card p1-card-mid"><span>P<sup>1</sup></span></span><span class="p1-card p1-card-front"><span>P<sup>1</sup></span></span></div>
        <div class="daily-home-action"><a class="button ${complete ? 'secondary' : 'primary'}" href="${game.href}" aria-label="${complete ? 'View result for' : 'Play'} ${game.key==='flashback'?escapeText(game.title):`Daily ${game.title}`}">${complete ? 'View result' : 'Play'}</a>${startHere?'<small class="daily-home-free">Free · No account required</small>':''}</div>
      </article>`;
    }).join('')}</div>
    ${allComplete ? `<section class="daily-home-practice${claimed?' is-practice-handoff':''}">${claimed
      ? `<div><p class="eyebrow">Dailies complete</p><h2>Practice</h2><p>Play unlimited regular Draft Runs. With <a href="/elite/?from=daily_handoff">Elite</a>, practice Powered Cube or choose your own sets.</p></div><a class="button primary" href="/practice/">Go to Practice</a>`
      : `<p class="eyebrow">Dailies complete</p><h2>Practice</h2><p>A free account lets you play unlimited regular Draft Runs.</p><button class="button primary" data-home-account>Create a free account</button>`}</section>` : ''}
    <aside class="daily-home-store-links" aria-label="Pack One mobile apps" data-store-links>
      <div class="daily-home-store-badges">
        <a data-store-badge="ios" href="https://apps.apple.com/app/id6814318676" target="_blank" rel="noopener noreferrer" aria-label="Download Pack One on the App Store"><img src="/assets/store-badges/app-store-en-black.svg" alt="Download on the App Store" width="156" height="52" loading="lazy"></a>
        <a data-store-badge="android" href="https://play.google.com/store/apps/details?id=pro.packone.app" target="_blank" rel="noopener noreferrer" aria-label="Get Pack One on Google Play"><img class="google-play-badge" src="/assets/store-badges/google-play-en.png" alt="Get it on Google Play" width="186" height="72" loading="lazy"></a>
      </div>
    </aside>
    ${unavailable ? '<div class="daily-home-unavailable" role="status"><span>Couldn’t load your progress. You can still resume your Daily.</span><button class="text-button" type="button" data-home-retry>Retry</button></div>' : ''}
    <aside data-results-ui data-results-invitation hidden></aside>
  </section>`;
}

export function renderDailyHome(profile = null, state = 'ready') {
  if (!document.querySelector('[data-daily-home-style]')) {
    const link = document.createElement('link'); link.rel = 'stylesheet';
    link.href = './daily-home.css?v=21'; link.dataset.dailyHomeStyle = '1'; document.head.append(link);
  }
  lastDay = gameDateKey();
  document.querySelector('#app').innerHTML = dailyHomeMarkup(profile, lastDay, state);
  applyStoreBadges(document.querySelector('#app'),globalThis.navigator);
  void bindResultsInvitation();
  document.querySelector('[data-home-account]')?.addEventListener('click', async () => (await import('./growth.mjs?v=48')).renderAccount());
  document.querySelector('[data-home-username]')?.addEventListener('click', async () => {
    if(!profile?.player?.claimed){await (await import('./growth.mjs?v=48')).renderAccount({notice:'Choose a display name to join Daily leaderboards.'});return;}
    const profiles=await import('./profile-product.mjs?v=35');
    await profiles.renderMyProfile();
    profiles.openMyPackSettings('profile',{focus:false});
    document.querySelector('#profile-account input[name="displayName"]')?.focus();
  });
  document.querySelector('[data-home-retry]')?.addEventListener('click',()=>document.dispatchEvent(new CustomEvent('pack1:daily-home-retry')));
}

export function installDailyHome(identityReady = Promise.resolve()) {
  if (installed) return; installed = true;
  async function refresh() {
    if (!document.querySelector('[data-daily-home]')) return;
    const version = ++generation, day = gameDateKey();
    // Start Daily hydration immediately. getAuthSession() and loadDailyStatus()
    // both share ensureMigrations(), so this overlaps their post-migration reads
    // without racing account/player setup.
    const profilePromise=loadDailyStatus().then(
      profile=>({profile,error:null}),
      error=>({profile:null,error}),
    );
    await identityReady;
    const result=await profilePromise;
    const profile=result.profile,state=result.error?'unavailable':'ready';
    if (version !== generation || day !== gameDateKey() || !document.querySelector('[data-daily-home]')) return;
    renderDailyHome(profile, state);
  }
  document.addEventListener('pack1:result-completed', refresh);
  document.addEventListener('pack1:daily-home-retry', refresh);
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
  setInterval(() => {
    const reset=document.querySelector('[data-daily-reset]');
    if(reset)reset.textContent=dailyResetCue();
    if (lastDay !== gameDateKey()) void refresh();
  }, 60000);
  void refresh();
}
