import {emailPreferencesMarkup,resultsSettingsMarkup,resultsPublicationsMarkup,bindResultsSettings} from './results-settings.mjs?v=5';
import { escapeHtml as esc } from './html.mjs';
import {achievementMark} from './achievement-icons.mjs';
import {
  loadMyProfile,
  getAuthSession,
  loadPatreonStatus,
  connectPatreon,
  changeAccountPassword,
  deleteAccount,
  startAccountDeletionVerification,
  startAppleDeletionVerification,
  disconnectPatreon,
  signOutAccount,
  loadProfileHistory,
  loadPublicProfile,
  lookupPublicProfiles,
  reportPublicProfile,
  blockPublicProfile,
  updateProfile,
} from './growth-api.mjs';
import { onAppRender } from './render-lifecycle.mjs';
import { trackEvent } from './retention-events.mjs';
import { nextMilestones } from './progression.mjs?v=20';
import { PATREON_POLICY } from './patreon-policy.mjs';
import { eliteSource } from './membership-source.mjs';
import { renderAccount, renderDeletionState } from './growth.mjs?v=51';
import {dailyReminderSettingsMarkup,bindDailyReminderSettings} from './daily-reminder-settings.mjs?v=5';
import {
  bestPercentile,
  liveEnvironmentProgress,
  formatChallengeRecord,
  challengeOutcomeLabel,
  modeName,
  recentForm,
  unlockedAchievements,
} from './profile-core.mjs';
import {
  shareAchievementCard,
  shareProfileCard,
  shareResultCard,
} from './share-cards.mjs?v=1';
import {bindMyPackOneTabs,currentSeasonMarkup,environmentName,historyModeName,myPackOneMarkup,openMyPackSettings,readableDate,resetMyPackOneTab} from './my-pack-one.mjs?v=24';

export {openMyPackSettings};

let profileRendering = false;
let navInstalled = false;
let routeRendered = false;
const PROFILE_SAFETY_KEY='pack1-profile-safety-intent-v1';


function track(name, props = {}) {
  trackEvent(name,props);
}

function ensureProfileStyles() {
  if (document.querySelector('link[data-pack1-profile-css]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./profile.css?v=25', import.meta.url).href;
  link.dataset.pack1ProfileCss = '1';
  document.head.appendChild(link);
}

async function loadLiveCatalog() {
  const base = String(window.PACK1_API?.draftRunUrl || '').replace(/\/$/, '');
  if (!base) return null;
  try {
    const response = await fetch(`${base}/v1/set-catalog`, {
      cache:'no-store', credentials:'omit', signal:AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch { return null; }
}

function catalogNames(catalog) {
  return new Map((catalog?.sets || []).map(entry => [
    String(entry.set_id || '').toLowerCase(),
    String(entry.set_name || entry.set_id || '').trim(),
  ]));
}

function sparkline(values, { invert = false, empty = 'Play more games to build this chart.' } = {}) {
  const nums = values.map(Number).filter(Number.isFinite);
  if (nums.length < 2) return `<p class="profile-empty">${esc(empty)}</p>`;
  const width = 440;
  const height = 118;
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = Math.max(1, max - min);
  const points = nums.map((value, index) => {
    const x = 10 + (index / Math.max(1, nums.length - 1)) * (width - 20);
    let y = 10 + ((value - min) / span) * (height - 20);
    if (!invert) y = height - y;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  return `<svg class="profile-sparkline" viewBox="0 0 ${width} ${height}" role="img" aria-label="Performance trend"><polyline points="${points}" /></svg>`;
}

function environmentCard(entry, favoriteId) {
  const classes = ['environment-progress-card', entry.played ? 'played' : 'unplayed'];
  if (entry.id === favoriteId) classes.push('favorite');
  if (entry.isCube) classes.push('cube');
  const coverageHref=`/sets/#${encodeURIComponent(entry.id)}`;
  return `<article class="${classes.join(' ')}" data-environment-id="${esc(entry.id)}">
    <div><span>${entry.isCube ? 'Special' : entry.played ? 'Played' : 'Unplayed'}</span>${entry.id === favoriteId ? '<b>Favorite</b>' : ''}</div>
    <h3>${esc(entry.name)}</h3>
    ${entry.played
      ? `<p><strong>${entry.games}</strong> games · <strong>${entry.averageScore.toFixed(1)}</strong> avg · <strong>${entry.bestScore}</strong> best</p>`
      : '<p>Ready for your first game.</p>'}
    <a class="text-button" href="${coverageHref}">View set details</a>
  </article>`;
}

function modeCards(profile) {
  const rows = profile.by_mode || [];
  const wanted = ['draft_run'];
  return wanted.map((mode) => {
    const row = rows.find((item) => item.mode === mode) || { games: 0, average_score: 0, best_score: 0 };
    return `<article class="profile-mode-card"><span>${modeName(mode)}</span><strong>${row.games?Number(row.average_score || 0).toFixed(1):'N/A'}</strong><small>${Number(row.games || 0)} games${row.games?` · ${Number(row.best_score || 0)} best`:''}</small></article>`;
  }).join('');
}

function achievementCard(achievement, { own = false, showcaseId = null } = {}) {
  const progress = Math.max(0, Math.min(100, (Number(achievement.current || 0) / Math.max(1, Number(achievement.target || 1))) * 100));
  return `<article class="achievement-card ${achievement.unlocked ? 'unlocked' : 'locked'} ${achievement.id === showcaseId ? 'showcase' : ''}" data-achievement-id="${esc(achievement.id)}">
    <div class="achievement-top"><span>${achievement.unlocked ? 'Unlocked' : 'In progress'}</span>${achievement.id === showcaseId ? '<b>Showcased</b>' : ''}</div>
    <div class="achievement-card-title">${achievementMark(achievement.id,{decorative:true,locked:!achievement.unlocked})}<h3>${esc(achievement.label)}</h3></div>
    <p>${esc(achievement.description)}</p>
    <div class="achievement-progress"><i style="width:${progress.toFixed(1)}%"></i></div>
    <small>${esc(achievement.progress_text || '')}</small>
    ${achievement.unlocked ? `<div class="achievement-actions">${own ? `<button type="button" class="text-button" data-showcase-achievement="${esc(achievement.id)}">Showcase</button>` : ''}<button type="button" class="text-button" data-share-achievement="${esc(achievement.id)}">Share</button></div>` : ''}
  </article>`;
}

function historyRow(row, names) {
  const setName = environmentName(names,row.set_id);
  const date = readableDate(row.played_at);
  return `<li data-history-cursor="${esc(row.cursor || '')}"><div><strong>${esc(setName)}</strong><span>${esc([row.custom_practice?'Custom Practice':historyModeName(row.set_id,row.mode),row.is_daily?'Daily':'',date,row.outcome?challengeOutcomeLabel(row.outcome):''].filter(Boolean).join(' · '))}</span></div><b>${Number(row.score || 0)}</b></li>`;
}

function dailyRow(row, names, index) {
  const setName = environmentName(names,row.set_id);
  const pct = Number(row.percentile);
  return `<li><div><strong>${esc([setName,historyModeName(row.set_id,row.mode)].filter(Boolean).join(' · '))}</strong><span>${esc(row.date || '')}${row.final===false?' · Still open':''}</span></div><b>${Number(row.score || 0)}</b><em>${pct ? `Top ${pct}%${row.final===false?' so far':''} · #${Number(row.rank || 0)} of ${Number(row.total || 0)}` : `${Number(row.total || 0)} ranked players`}</em><button type="button" class="text-button" data-share-daily="${index}">Share</button></li>`;
}

function deletionBillingWarning(patreon) {
  return `<p class="profile-deletion-billing-warning"><strong>Deleting your Pack One account does not cancel subscriptions.</strong> Manage or cancel subscriptions through <a href="https://play.google.com/store/account/subscriptions" target="_blank" rel="noopener noreferrer">Google Play</a>, Apple, or Patreon. Need help? <a href="mailto:admin@packone.pro">Contact support</a>.${patreon?.connected?` <a href="${esc(PATREON_POLICY.supportUrl)}" target="_blank" rel="noopener noreferrer">Open Patreon membership</a>.`:''}</p>`;
}

function deletionControlMarkup(account,patreon) {
  const deletion=account?.deletion||{};
  const billing=deletionBillingWarning(patreon);
  const legacyPassword=deletion.method===undefined&&deletion.available===true&&!deletion.googleOnly;
  if(deletion.method==='apple') {
    return `<form class="account-form" id="account-delete-apple">
      <label class="profile-toggle"><input required type="checkbox" name="confirm"><span><strong>I understand this permanently deletes my account and does not cancel subscriptions.</strong></span></label>
      <p>Pack One will ask you to verify with Apple again. No deletion email is required.</p>
      ${billing}
      <button class="button secondary" type="submit">Verify with Apple and delete account</button>
      <span class="profile-settings-status" aria-live="polite"></span>
    </form>`;
  }
  if(deletion.method==='email') {
    return `<form class="account-form" id="account-delete-email">
      <label class="profile-toggle"><input required type="checkbox" name="confirm"><span><strong>I understand this permanently deletes my account and does not cancel subscriptions.</strong></span></label>
      <button class="button secondary" type="button" id="account-delete-send">Send deletion code</button>
      <div id="account-delete-code-step" hidden>
        <p>Enter the 8-digit code sent to the verified email associated with this account. It expires in about 10 minutes.</p>
        <label>Deletion code<input required type="text" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{8}" minlength="8" maxlength="8"></label>
        ${billing}
        <button class="button secondary" type="submit">Verify and delete account</button>
        <button class="text-button" type="button" id="account-delete-resend">Send a new code</button>
      </div>
      <span class="profile-settings-status" aria-live="polite"></span>
    </form>`;
  }
  if(deletion.method==='password'||legacyPassword) {
    return `<form class="account-form" id="account-delete">
      <label>Current password<input required type="password" name="currentPassword" maxlength="256" autocomplete="current-password"></label>
      <label class="profile-toggle"><input required type="checkbox" name="confirm"><span><strong>I understand this permanently deletes my account and does not cancel subscriptions.</strong></span></label>
      ${billing}
      <button class="button secondary" type="submit">Delete account</button>
      <span class="profile-settings-status" aria-live="polite"></span>
    </form>`;
  }
  if(deletion.googleOnly) {
    return `${billing}<p><strong>Deletion for Google-only accounts isn't available yet.</strong><br><span>Email <a href="mailto:admin@packone.pro">admin@packone.pro</a> and we'll help.</span></p>
      <button class="button secondary" type="button" disabled>Delete account</button>`;
  }
  return `${billing}<p><strong>Account deletion is temporarily unavailable.</strong></p><button class="button secondary" type="button" disabled>Delete account</button>`;
}
function settingsMarkup(profile, progress, account, patreon) {
  if (!profile.player.claimed) {
    return `<aside class="profile-claim" id="profile-account"><div><span>Playing as a guest</span><strong>Sign in to save your picks and scores across devices.</strong></div><button type="button" class="text-button" id="profile-claim-account">Sign in</button></aside>`;
  }
  const unlocked = unlockedAchievements(profile);
  const identityHidden=profile.player.public_identity_hidden===true;
  const nameReason=profile.player.display_name_reason||profile.ranking_identity?.reason||null;
  const nameAttention=nameReason==='name_not_allowed'
    ? 'That display name is not allowed. Choose another to join Daily leaderboards.'
    : nameReason==='username_taken'
      ? 'Choose a different display name. That one is already taken.'
      : nameReason==='username_required'
        ? 'Choose a display name to join Daily leaderboards.'
        : '';
  // Elite from the iOS app's Apple subscription (or a manual grant) is a separate
  // source; that member must not be told to join or upgrade on Patreon.
  const source=eliteSource(patreon);
  const nonPatreonElite=source==='apple'||source==='google-play'||source==='other';
  const elite=Boolean(source);
  const patreonAdFree=patreon?.patreon_ad_free??patreon?.ad_free;
  const supportUrl=esc(patreon?.support_url||PATREON_POLICY.supportUrl);
  const membershipUrl=elite?supportUrl:'/elite/?from=account_membership';
  const initial=esc((String(profile.player.display_name||account?.user?.email||'P').trim()[0]||'P').toUpperCase());
  return `<section class="profile-settings profile-account account-settings" id="profile-account" aria-labelledby="profile-account-title">
    <header class="profile-account-session">
      <span class="account-avatar" aria-hidden="true">${initial}</span>
      <div class="account-identity"><strong class="account-name">${esc(profile.player.display_name||'Pack One player')}</strong><p class="profile-account-session-copy"><span id="profile-account-title"${account?.user?.email?' class="visually-hidden"':''}>${account?.user?'Signed in':account?.unavailable?'Account unavailable':'Signed out'}</span>${account?.unavailable?' · Account status is temporarily unavailable. Your career is still here.':account?.user?.email?`<span class="account-email">${esc(account.user.email)}</span>`:' · Your saved profile and preferences.'}</p></div>
      ${account?.unavailable?'<button type="button" class="button secondary" id="account-status-retry">Retry account</button>':account?.user?'<button type="button" class="button secondary" id="account-signout">Sign out</button>':'<button type="button" class="button secondary" id="profile-claim-account">Sign in</button>'}
    </header>
    <p id="account-signout-status" class="profile-settings-status" role="alert" hidden></p>
    ${account?.user?`<nav class="settings-overview" aria-label="Settings">
      <ul>
        ${[
          ['profile','Profile','Personalize your Pack One experience'],
          ['membership','Membership',source?'Elite':patreon?.configured!==true?'Status unavailable':patreon?.connected?'Patreon connected':'Free'],
          ['emails','Email &amp; privacy preferences','Communications and visibility'],
          ['security','Account &amp; security','Manage your account'],
        ].map(([key,title,detail])=>`<li><button type="button" class="settings-overview-row" data-settings-open="${key}" aria-controls="settings-panel-${key}"><span><strong>${title}</strong><small>${detail}</small></span><span class="settings-chevron" aria-hidden="true">›</span></button></li>`).join('')}
      </ul>
    </nav>`:''}
    <div class="settings-panel" id="settings-panel-profile" data-settings-panel="profile" ${account?.user?'hidden':''}>${account?.user?'<button type="button" class="settings-back" data-settings-back>‹ Back to settings</button>':''}
    ${account?.user?`<section class="settings-row profile-settings-group profile-settings-profile" aria-labelledby="profile-visibility-title">
      <div class="settings-row-label"><h3 id="profile-visibility-title">Profile</h3></div>
      <div class="settings-row-body"><form id="profile-settings-form">
        <label class="profile-leaderboard-name" id="profile-display-name"><span>Display name</span><input class="select" type="text" name="displayName" minlength="2" maxlength="24" autocomplete="nickname" value="${esc(profile.player.display_name)}" required ${identityHidden?'disabled':''} aria-describedby="profile-display-name-help profile-display-name-error"><small id="profile-display-name-help">${identityHidden?'This display name is hidden by moderation.':'Shown on Daily leaderboards and your public profile.'}</small><small class="profile-field-error" id="profile-display-name-error" role="alert">${esc(identityHidden?`Display name hidden. ${profile.player.public_identity_hidden_reason||'Contact Pack One support if you believe this is a mistake.'}`:nameAttention)}</small></label>
        ${!identityHidden?`<p class="profile-identity-rules"><small>Display names and public profiles follow the <a href="/terms/#public-identity-rules" target="_blank" rel="noopener">Pack One Public Identity rules</a>.</small></p>`:''}
        <h4 class="profile-customize-heading">Customize your profile</h4>
        ${progress ? `<label><span>Favorite set or format</span><select class="select" name="favoriteSetId"><option value="">No favorite selected</option>${progress.environments.map((entry) => `<option value="${esc(entry.id)}" ${entry.id === profile.player.favorite_set_id ? 'selected' : ''}>${esc(entry.name)}</option>`).join('')}</select></label>` : '<p class="profile-empty">Couldn’t load your favorite set or format. Try again.</p>'}
        <label><span>Showcase achievement</span><select class="select" name="showcaseAchievement"><option value="">No showcase selected</option>${unlocked.map((item) => `<option value="${esc(item.id)}" ${item.id === profile.player.showcase_achievement ? 'selected' : ''}>${esc(item.label)}</option>`).join('')}</select></label>
        <div class="profile-settings-actions"><button class="button primary" type="submit">Save profile</button><span class="profile-settings-status profile-save-status" id="profile-save-status" aria-live="polite"></span></div>
      </form></div>
    </section>`:`<p class="profile-empty">${account?.unavailable?'Couldn’t load your profile settings. Try again.':'Sign in to edit your profile settings.'}</p>`}
    </div>
    <div class="settings-panel" id="settings-panel-membership" data-settings-panel="membership" ${account?.user?'hidden':''}>${account?.user?'<button type="button" class="settings-back" data-settings-back>‹ Back to settings</button>':''}
    ${account?.user?`<section class="settings-row profile-membership profile-settings-membership profile-settings-group" aria-labelledby="patreon-membership-title">
      <div class="settings-row-label"><h3 id="patreon-membership-title">Membership</h3><p class="profile-settings-intro">Your Elite benefits.</p></div>
      <div class="settings-row-body"><div class="membership-status">
        ${source==='apple'
          ? `<p><strong>Elite active</strong><br><span>Powered Cube practice and custom-set practice are unlocked through your Apple App Store subscription.</span></p><p>Ad-free browsing is included. Manage or cancel the subscription in your Apple subscription settings.</p>`
          : source==='google-play'
          ? `<p><strong>Elite active</strong><br><span>Your membership is billed through Google Play.</span></p><p><a href="https://play.google.com/store/account/subscriptions" target="_blank" rel="noopener noreferrer">Manage Google Play subscription</a></p>`
          : source==='other'
          ? `<p><strong>Elite active</strong><br><span>You can practice Powered Cube and choose your sets.</span></p>`
          : patreon?.configured!==true
          ? `<p><strong>Membership status unavailable.</strong><br><span>Pack One can’t verify Patreon right now. Your current access is unchanged.</span></p>`
          : elite
            ? `<p><strong>Elite active</strong><br><span>You can practice Powered Cube and choose your sets.</span></p>${patreonAdFree?'<p>Ad-free browsing is included while your membership is connected.</p>':''}`
            : patreon?.connected
              ? `<p><strong>Patreon connected</strong><br><span>Elite unlocks Powered Cube practice and custom-set practice. If you just upgraded on Patreon, check your membership here.</span></p>${patreonAdFree?'<p>Your current paid membership includes ad-free browsing.</p>':''}`
              : `<p><strong>Unlock Elite practice.</strong><br><span>Join on Patreon, then connect your Patreon account here so Pack One can activate the benefits.</span></p>`}
      </div>
      ${new URLSearchParams(location.search).has('patreon')?`<p role="status">${esc(({connected:'Patreon connected.',expired:'The connection expired. Please try again.',unavailable:'Patreon linking is not available yet.',conflict:'This Patreon account is already connected to another Pack One account.','identity-mismatch':'This Pack One account is already connected to a different Patreon account. Disconnect Patreon before switching accounts.',error:'Couldn’t connect Patreon. Try again.'})[new URLSearchParams(location.search).get('patreon')]||'Patreon connection returned.')}</p>`:''}
      <div class="profile-membership-actions">
        ${nonPatreonElite?'':`<a class="button secondary" href="${membershipUrl}"${elite?' rel="noopener noreferrer"':''}>${patreon?.configured!==true?'Learn about Elite':elite?'Open Patreon':patreon?.connected?'Upgrade to Elite':'Become Elite'}</a>`}
        ${patreon?.configured===true&&!(nonPatreonElite&&!patreon?.connected)?`<button type="button" class="button secondary" id="patreon-connect">${patreon?.connected?'Refresh Patreon access':'Already a member? Connect Patreon'}</button>`:''}
        ${patreon?.connected?'<button type="button" class="button secondary destructive" id="patreon-disconnect">Disconnect Patreon</button><small class="profile-membership-note">Disconnecting Patreon from Pack One does not cancel Patreon billing.</small>':''}
        <span id="patreon-status" aria-live="polite"></span>
      </div></div>
    </section>`:''}
    </div>
    <div class="settings-panel" id="settings-panel-security" data-settings-panel="security" ${account?.user?'hidden':''}>${account?.user?'<button type="button" class="settings-back" data-settings-back>‹ Back to settings</button>':''}
    ${account?.user?`<section class="settings-row profile-credentials profile-settings-group" aria-labelledby="credential-settings-title">
      <div class="settings-row-label"><h3 id="credential-settings-title">Account &amp; security</h3><p class="profile-settings-intro">How you sign in to Pack One.</p></div>
      <div class="settings-row-body">
        ${account?.credentials?.password
          ? `<div class="settings-inline"><p><strong>Password</strong><br><span>Changing your password signs you out on every device.</span></p><button class="button secondary" type="button" id="account-password-toggle" aria-expanded="false" aria-controls="account-password-change">Change password</button></div>
             <form class="account-form" id="account-password-change" hidden>
               <label>Current password<input required type="password" name="currentPassword" maxlength="256" autocomplete="current-password"></label>
               <label>New password<input required type="password" name="newPassword" minlength="8" maxlength="128" autocomplete="new-password"></label>
               <label>Confirm new password<input required type="password" name="confirmPassword" minlength="8" maxlength="128" autocomplete="new-password"></label>
               <div class="profile-settings-actions"><button class="button primary" type="submit">Change password</button><button class="text-button" type="button" id="account-password-cancel">Cancel</button></div>
               <span class="profile-settings-status" aria-live="polite"></span>
             </form>`
          : `<p><strong>Password</strong><br><span>${account?.credentials?.apple?'This account signs in with Apple and does not have a Pack One password to change.':account?.credentials?.google?'This account signs in with Google and does not have a Pack One password to change.':'This account does not have a password to change.'}</span></p>`}
      </div>
    </section>`:''}
    ${account?.user?`<section class="settings-row profile-credentials profile-danger profile-settings-group" aria-labelledby="delete-account-title">
      <div class="settings-row-label"><h3 class="profile-delete-title" id="delete-account-title">Delete account</h3><p class="profile-settings-intro">Permanently deletes your Pack One account and profile and signs you out everywhere. This cannot be undone.</p></div>
      <div class="settings-row-body">${deletionControlMarkup(account,patreon)}</div>
    </section>`:''}
    </div>
    <div class="settings-panel" id="settings-panel-emails" data-settings-panel="emails" ${account?.user?'hidden':''}>${account?.user?'<button type="button" class="settings-back" data-settings-back>‹ Back to settings</button>':''}
    ${emailPreferencesMarkup(dailyReminderSettingsMarkup({signedIn:Boolean(account?.user)})+(account?.user?resultsSettingsMarkup():''))}
    ${account?.user?`<section class="profile-privacy-preferences" aria-labelledby="privacy-preferences-heading"><h2 id="privacy-preferences-heading">Privacy preferences</h2>
      <section class="settings-row profile-settings-group" aria-labelledby="public-profile-heading"><div class="settings-row-label"><h3 id="public-profile-heading">Profile visibility</h3></div><div class="settings-row-body"><form id="profile-visibility-form">
        <label class="profile-toggle"><input type="checkbox" role="switch" name="profilePublic" ${profile.player.profile_public ? 'checked' : ''} ${identityHidden?'disabled':''}><span><strong>Public profile</strong> <small>Let players view your Pack One record from leaderboards and shared links.</small></span></label>
        ${!identityHidden?`<p class="profile-visibility-rules"><small>Public profiles follow the <a href="/terms/#public-identity-rules" target="_blank" rel="noopener">Pack One Public Identity rules</a>.</small></p><div class="profile-settings-actions"><button type="submit" class="button primary">Save privacy preference</button><span id="profile-visibility-status" class="profile-settings-status" role="status" aria-live="polite"></span></div>`:''}
      </form></div></section>`:''}
    ${account?.user?resultsPublicationsMarkup():''}
    ${account?.user?'<p class="profile-settings-intro settings-panel-fallback" data-results-fallback>Loading published results preferences…</p></section>':''}
    </div>
  </section>`;
}
function profileMarkup(profile, liveCatalog, { own = false, publicKey = null, account = null, patreon = null } = {}) {
  if (own && profile.player.claimed) return myPackOneMarkup(profile,liveCatalog,{account,patreon,settingsMarkup});
  const names = catalogNames(liveCatalog);
  const progress = liveEnvironmentProgress(liveCatalog, profile.by_set || []);
  const summary = profile.summary || {};
  if(own&&!profile.player.claimed&&Number(summary.games||0)===0) {
    return `<section class="player-profile-page growth-page first-run-profile" data-profile-key="${esc(profile.player.profile_key||'')}">
      <header class="profile-hero"><div><p class="eyebrow">My Pack One</p><h1>Welcome to My Pack One.</h1><p>Play a Daily to start tracking your scores.</p></div></header>
      <section class="profile-welcome"><h2>Start with today’s Daily.</h2><p>Make eight picks, get feedback, and begin your Pack One record.</p><a class="button primary" href="?game=draft-run&daily=1">Play Daily</a></section>
      <aside class="profile-claim" id="profile-account"><div><span>Save your progress</span><strong>Keep this record across devices.</strong><p>Create a free account or sign in when you’re ready. Your guest progress stays here until you claim it.</p></div><button type="button" class="button secondary" id="profile-claim-account">Sign in or create account</button></aside>
    </section>`;
  }
  const favorite = progress?.environments.find((entry) => entry.id === profile.player.favorite_set_id);
  const showcased = (profile.achievements || []).find((item) => item.id === profile.player.showcase_achievement && item.unlocked);
  const bestPct = bestPercentile(profile);
  const form = recentForm(profile);
  const showLeaderboardName = own && Boolean(profile.player.claimed);
  const next = nextMilestones(profile,2);
  const bestRows = progress ? (profile.best_environments || []).filter(row=>progress.ids.has(row.set_id)).slice(0, 5) : [];
  const daily = (profile.daily_history || []).slice(0, 12);
  const recent = (profile.recent || []).slice(0, 20);
  const publicUrl = profile.player.profile_public && profile.player.profile_key ? `${location.origin}${location.pathname}?profile=${encodeURIComponent(profile.player.profile_key)}` : '';
  const heroActions = own && !profile.player.claimed
    ? '<button type="button" class="button primary" id="profile-claim-account">Sign In</button><button type="button" class="button secondary" id="profile-home">Dailies</button>'
    : `<button type="button" class="button primary" id="profile-share">${profile.player.profile_public ? 'Share profile' : 'Share my record'}</button>${own ? '<a class="button secondary" href="#profile-account">Account settings</a><button type="button" class="button secondary" id="profile-home">Dailies</button>' : '<a class="button secondary" href="./">Play Pack One</a>'}`;

  return `<section class="player-profile-page growth-page" data-profile-key="${esc(publicKey || profile.player.profile_key || '')}">
    <header class="profile-hero">
      <div><p class="eyebrow">${own ? 'My Pack One' : 'Player Profile'}</p><h1 class="profile-player-name">${esc(profile.player.display_name)}${showcased?achievementMark(showcased.id):''}</h1></div>
      <div class="profile-hero-actions">
        ${heroActions}
      </div>
    </header>

    <div class="profile-scoreboard">
      <div><span>Games</span><strong>${Number(summary.games || 0)}</strong></div>
      <div><span>Average</span><strong>${Number(summary.games||0)>0?Number(summary.average_score||0).toFixed(1):'Not yet'}</strong></div>
      <div><span>Best</span><strong>${Number(summary.games||0)>0?Number(summary.best_score||0):'Not yet'}</strong></div>
      <div><span>Daily streak</span><strong>${Number(summary.current_streak || 0)}</strong></div>
      <div class="profile-shared-challenge-stat" title="Results from playing other people’s shared runs."><span>Shared challenges played</span><strong>${esc(formatChallengeRecord(summary))}</strong></div>
      <div><span>Sets</span><strong>${progress ? `${progress.played}/${progress.total}` : 'Unavailable'}</strong></div>
    </div>

    ${currentSeasonMarkup(profile,{surface:'public'})}
    ${Number(summary.games||0)===0?'<section class="profile-welcome"><h2>Play your first Daily</h2><p>Your scores will appear here.</p><a class="button primary" href="?game=draft-run&daily=1">Play Daily Draft Run</a></section>':''}
    ${own&&next.length?`<section class="profile-next"><h2>Within reach</h2>${next.map(a=>`<div><strong>${esc(a.label)}</strong><span>${esc(a.progress_text)}</span><p>${esc(a.description)}</p><progress value="${Number(a.current)}" max="${Number(a.target)}" aria-label="${esc(a.label)} progress"></progress></div>`).join('')}</section>`:''}

    ${showLeaderboardName || favorite || showcased || bestPct ? `<div class="profile-identity-strip">
      ${showLeaderboardName ? `<div><span>Display name</span><strong>${esc(profile.player.display_name)}</strong></div>` : ''}
      ${favorite ? `<div><span>Favorite set or format</span><strong>${esc(favorite.name)}</strong></div>` : ''}
      ${showcased ? `<div><span>Showcase</span><strong class="profile-showcase-label">${achievementMark(showcased.id,{decorative:true,compact:true})}${esc(showcased.label)}</strong></div>` : ''}
      ${bestPct ? `<div><span>Best Daily finish</span><strong>Top ${bestPct}%</strong></div>` : ''}
      ${form != null ? `<div><span>Last 10 average</span><strong>${form.toFixed(1)}</strong></div>` : ''}
    </div>` : ''}

    ${own ? settingsMarkup(profile, progress, account, patreon) : `<section class="profile-settings" aria-labelledby="profile-safety-title"><h2 id="profile-safety-title">Profile safety</h2><p>Report a display name or public profile that violates the Pack One rules, or block it from this account.</p><label><span>Report reason</span><select class="select" id="profile-report-reason"><option value="offensive_name">Offensive name</option><option value="harassment">Harassment</option><option value="impersonation">Impersonation</option><option value="spam">Spam</option><option value="other">Other</option></select></label><div class="profile-settings-actions"><button type="button" class="button secondary" id="profile-report">Report profile</button><button type="button" class="button secondary" id="profile-block">Block profile</button><span class="profile-settings-status" id="profile-safety-status" aria-live="polite"></span></div></section>`}
    ${publicUrl ? `<p class="profile-public-url">Public profile: <button type="button" class="text-button" id="profile-copy-link">Copy link</button></p>` : ''}

    <section class="profile-section archive-progress-section">
      <div class="profile-section-heading"><div><p class="eyebrow">Archive progress</p><h2>${progress ? `${progress.played}/${progress.total} sets played` : 'Couldn’t load the sets'}</h2></div>${progress ? `<strong>${Math.round((progress.played / progress.total) * 100)}%</strong>` : ''}</div>
      ${progress ? `<div class="archive-progress-track"><i style="width:${(progress.played / progress.total) * 100}%"></i></div><details class="profile-disclosure" data-profile-section="archive"><summary>Explore sets</summary><div class="environment-progress-grid">${progress.environments.map(entry => environmentCard(entry, profile.player.favorite_set_id)).join('')}</div></details>` : '<p class="profile-empty">Refresh to see the current sets.</p>'}
    </section>

    <section class="profile-grid-two">
      <div class="profile-section"><p class="eyebrow">Best sets</p><h2>Sets where you’ve scored best</h2>${bestRows.length ? `<ol class="best-environment-list">${bestRows.map((row, index) => `<li><b>#${index + 1}</b><div><strong>${esc(environmentName(names,row.set_id))}</strong><span>${Number(row.games || 0)} games</span></div><em>${Number(row.average_score || 0).toFixed(1)} avg</em></li>`).join('')}</ol>` : '<p class="profile-empty">Play at least three games in a set for it to show up here.</p>'}</div>
      <div class="profile-section"><p class="eyebrow">Draft Run</p><h2>Your run record</h2><div class="profile-mode-grid">${modeCards(profile)}</div>${profile.cube ? `<div class="cube-profile-callout"><span>Powered Cube</span><strong>${Number(profile.cube.average_score || 0).toFixed(1)} avg</strong><small>${Number(profile.cube.games || 0)} runs · ${Number(profile.cube.best_score || 0)} best</small></div>` : ''}</div>
    </section>

    <section class="profile-grid-two">
      <div class="profile-section"><p class="eyebrow">Recent form</p><h2>Your score trend</h2>${sparkline((profile.trend || []).map((row) => row.score), { empty: 'Complete two games to start a score trend.' })}</div>
      <div class="profile-section"><p class="eyebrow">Ranked history</p><h2>Daily percentile trend</h2>${sparkline((profile.daily_history || []).filter((row) => row.percentile).slice(0, 30).reverse().map((row) => 101 - Number(row.percentile)), { empty: 'A Daily leaderboard needs at least 10 players before percentile is shown.' })}<small class="profile-chart-note">Higher on the line is a stronger final percentile.</small></div>
    </section>

    <section class="profile-section achievements-section"><div class="profile-section-heading"><div><p class="eyebrow">Progression</p><h2>Achievements</h2></div><strong>${unlockedAchievements(profile).length}/${(profile.achievements || []).length}</strong></div><details class="profile-disclosure" data-profile-section="achievements"><summary>View earned achievements and milestones</summary><div class="achievement-grid">${[...(profile.achievements || [])].sort((a,b)=>Number(b.unlocked)-Number(a.unlocked)).map((item) => achievementCard(item, { own:own&&profile.player.claimed, showcaseId: profile.player.showcase_achievement })).join('')}</div></details></section>

    <section class="profile-grid-two">
      <div class="profile-section"><p class="eyebrow">Daily history</p><h2>Your finishes</h2><p class="profile-chart-note">Open boards are provisional. Final percentiles include everyone tied at your score.</p>${daily.length ? `<ol class="profile-daily-list">${daily.map((row, index) => dailyRow(row, names, index)).join('')}</ol>` : '<p class="profile-empty">No Daily leaderboard finishes yet.</p>'}</div>
      <div class="profile-section"><p class="eyebrow">Game history</p><h2>Recent games</h2>${recent.length ? `<ol class="profile-history-list" id="profile-history-list">${recent.map((row) => historyRow(row, names)).join('')}</ol><button type="button" class="button secondary" id="profile-load-more" ${recent.length < 20 ? 'hidden' : ''}>Load more</button>` : '<p class="profile-empty">No scored games yet.</p>'}</div>
    </section>
  </section>`;
}

async function bindProfile(profile, catalog, { own = false, publicKey = null } = {}) {
  const progress = liveEnvironmentProgress(catalog, profile.by_set || []);
  const names = catalogNames(catalog);
  const profileKey = publicKey || profile.player.profile_key || null;

  document.querySelector('#profile-home')?.addEventListener('click', () => { window.location.href = './'; });
  document.querySelector('#account-status-retry')?.addEventListener('click',()=>void renderMyProfile());
  void bindDailyReminderSettings();
  void bindResultsSettings();
  document.querySelector('#account-signout')?.addEventListener('click',async e=>{
    const button=e.currentTarget,status=document.querySelector('#account-signout-status');
    button.disabled=true;if(status){status.hidden=true;status.textContent='';}
    try {await signOutAccount();}
    catch {if(status){status.textContent='Could not sign out. Please try again.';status.hidden=false;}button.disabled=false;return;}
    track('auth_sign_out');await renderAccount();
  });
  const passwordToggle=document.querySelector('#account-password-toggle'),passwordForm=document.querySelector('#account-password-change');
  const showPasswordForm=open=>{
    if(!passwordToggle||!passwordForm)return;
    passwordForm.hidden=!open;passwordToggle.hidden=open;passwordToggle.setAttribute('aria-expanded',String(open));
    if(open)passwordForm.querySelector('input')?.focus();else{passwordForm.reset();passwordToggle.focus();}
  };
  passwordToggle?.addEventListener('click',()=>showPasswordForm(true));
  document.querySelector('#account-password-cancel')?.addEventListener('click',()=>showPasswordForm(false));
  document.querySelector('#account-password-change')?.addEventListener('submit',async e=>{
    e.preventDefault();
    const form=e.currentTarget,button=form.querySelector('button[type="submit"]'),status=form.querySelector('.profile-settings-status');
    const data=Object.fromEntries(new FormData(form));
    status.textContent='';
    if(data.newPassword!==data.confirmPassword){status.textContent='New passwords do not match.';return;}
    button.disabled=true;
    try {
      await changeAccountPassword({currentPassword:data.currentPassword,newPassword:data.newPassword});
      status.textContent='Password changed. You have been signed out.';
      track('account_password_changed');
      await renderAccount({notice:'Password changed. You have been signed out everywhere.'});
    } catch(error) {
      status.textContent=error?.message||'Couldn’t change your password. Try again.';
      button.disabled=false;
    } finally {
      form.reset();
    }
  });
  document.querySelector('#account-delete-apple')?.addEventListener('submit',async e=>{
    e.preventDefault();
    const form=e.currentTarget,button=form.querySelector('button[type="submit"]'),status=form.querySelector('.profile-settings-status');
    const data=Object.fromEntries(new FormData(form));
    if(data.confirm!=='on'){status.textContent='Confirm that deletion is permanent and does not cancel subscriptions.';return;}
    button.disabled=true;status.textContent='Opening Apple verification…';
    try {
      track('account_delete_apple_verification_started');
      await startAppleDeletionVerification();
    } catch(error) {
      status.textContent=error?.message||'Apple verification could not be started.';
      button.disabled=false;
    }
  });
  document.querySelector('#account-delete')?.addEventListener('submit',async e=>{
    e.preventDefault();
    const form=e.currentTarget,button=form.querySelector('button[type="submit"]'),status=form.querySelector('.profile-settings-status');
    const data=Object.fromEntries(new FormData(form));
    if(data.confirm!=='on'){status.textContent='Confirm that deletion is permanent and does not cancel subscriptions.';return;}
    button.disabled=true;status.textContent='Deleting account…';
    try {
      const result=await deleteAccount({currentPassword:data.currentPassword});
      const next=result?.deletion==='complete'?'deleted':'deleting';
      history.replaceState({},'',`/?account=${next}`);
      renderDeletionState(next);
    } catch(error) {
      status.textContent=error?.message||'Account could not be deleted.';
      button.disabled=false;
    } finally {
      form.reset();
    }
  });
  const emailDeleteForm=document.querySelector('#account-delete-email');
  if(emailDeleteForm) {
    const status=emailDeleteForm.querySelector('.profile-settings-status');
    const codeStep=emailDeleteForm.querySelector('#account-delete-code-step');
    const codeInput=emailDeleteForm.querySelector('[name="code"]');
    const sendButton=emailDeleteForm.querySelector('#account-delete-send');
    const resendButton=emailDeleteForm.querySelector('#account-delete-resend');
    const sendCode=async button=>{
      if(!emailDeleteForm.querySelector('[name="confirm"]')?.checked) {
        status.textContent='Confirm that deletion is permanent and does not cancel subscriptions.';
        return;
      }
      button.disabled=true;
      status.textContent='Sending deletion code…';
      try {
        await startAccountDeletionVerification();
        codeInput.value='';
        codeStep.hidden=false;
        sendButton.hidden=true;
        status.textContent='Deletion code sent. It expires in about 10 minutes.';
        codeInput.focus();
      } catch(error) {
        status.textContent=error?.message||'Deletion code could not be sent.';
      } finally {
        button.disabled=false;
      }
    };
    sendButton?.addEventListener('click',()=>void sendCode(sendButton));
    resendButton?.addEventListener('click',()=>void sendCode(resendButton));
    emailDeleteForm.addEventListener('submit',async e=>{
      e.preventDefault();
      if(!emailDeleteForm.querySelector('[name="confirm"]')?.checked) {
        status.textContent='Confirm that deletion is permanent and does not cancel subscriptions.';
        return;
      }
      const button=emailDeleteForm.querySelector('button[type="submit"]');
      const code=String(codeInput.value||'').trim();
      if(!/^[0-9]{8}$/.test(code)) {
        status.textContent='Enter the 8-digit deletion code.';
        return;
      }
      button.disabled=true;
      if(resendButton)resendButton.disabled=true;
      status.textContent='Verifying code and deleting account…';
      try {
        const result=await deleteAccount({code});
        const next=result?.deletion==='complete'?'deleted':'deleting';
        history.replaceState({},'',`/?account=${next}`);
        renderDeletionState(next);
      } catch(error) {
        status.textContent=error?.message||'Account could not be deleted.';
        button.disabled=false;
        if(resendButton)resendButton.disabled=false;
      }
    });
  }
  document.querySelector('#patreon-connect')?.addEventListener('click',async e=>{
    const button=e.currentTarget,status=document.querySelector('#patreon-status');button.disabled=true;if(status)status.textContent='Opening Patreon…';
    try{const result=await connectPatreon();if(!result?.url)throw Error('Patreon did not return a connection URL.');track('patreon_connect_started');location.href=result.url;}
    catch(error){button.disabled=false;if(status)status.textContent=error.message;}
  });
  document.querySelector('#patreon-disconnect')?.addEventListener('click',async e=>{
    const button=e.currentTarget,status=document.querySelector('#patreon-status');button.disabled=true;if(status)status.textContent='Disconnecting…';
    try{await disconnectPatreon();track('patreon_disconnected');await renderMyProfile();}
    catch(error){button.disabled=false;if(status)status.textContent=error.message;}
  });
  document.querySelectorAll('[data-profile-section]').forEach(d=>d.addEventListener('toggle',()=>{if(d.open)track(d.dataset.profileSection==='achievements'?'achievement_viewed':'archive_viewed',{source:'profile'});}));
  document.querySelector('#profile-claim-account')?.addEventListener('click', () => void renderAccount());
  document.querySelector('#profile-copy-link')?.addEventListener('click', async (event) => {
    const url = `${location.origin}${location.pathname}?profile=${encodeURIComponent(profile.player.profile_key)}`;
    try { await navigator.clipboard.writeText(url); event.currentTarget.textContent = 'Copied'; } catch {}
  });
  document.querySelector('#profile-share')?.addEventListener('click', async (event) => {
    await performShare(event.currentTarget,()=>{if(!progress)throw Error('Couldn’t load the sets');return shareProfileCard({...profile,best_environments:(profile.best_environments||[]).filter(row=>progress.ids.has(row.set_id))}, progress, names);},'profile_share',{public:profile.player.profile_public,environments:progress?.played});
  });
  document.querySelector('#profile-report')?.addEventListener('click',async()=>{
    const status=document.querySelector('#profile-safety-status');
    const reason=document.querySelector('#profile-report-reason')?.value||'other';
    const session=await getAuthSession().catch(()=>null);
    if(!session?.user) {
      try {sessionStorage.setItem(PROFILE_SAFETY_KEY,JSON.stringify({profileKey,action:'report',reason}));} catch {}
      await renderAccount({source:'profile_safety'});
      return;
    }
    try { await reportPublicProfile(profileKey,{reason}); if(status)status.textContent='Report sent to Pack One.'; }
    catch(error) { if(status)status.textContent=error?.message||'Couldn’t send this report. Try again.'; }
  });
  document.querySelector('#profile-block')?.addEventListener('click',async()=>{
    const status=document.querySelector('#profile-safety-status');
    const session=await getAuthSession().catch(()=>null);
    if(!session?.user) {
      try {sessionStorage.setItem(PROFILE_SAFETY_KEY,JSON.stringify({profileKey,action:'block'}));} catch {}
      await renderAccount({source:'profile_safety'});
      return;
    }
    if(!window.confirm('Block this public profile? You will no longer be able to open it while signed in.'))return;
    try { await blockPublicProfile(profileKey); if(status)status.textContent='Profile blocked.'; window.location.href='./'; }
    catch(error) { if(status)status.textContent=error?.message||'Couldn’t block this profile. Try again.'; }
  });
  async function performShare(button,makeCard,name,props) {
    const original=button.textContent;button.disabled=true;button.textContent='Making card…';
    let status=document.querySelector('#profile-share-status');
    if(!status){status=document.createElement('p');status.id='profile-share-status';status.setAttribute('role','status');button.parentElement.after(status);}
    status.textContent='';
    try {
      const result=await makeCard();
      if(result?.failed) {
        status.textContent='Copy this link: ';const a=document.createElement('a');
        a.href=profile.player.profile_public?`${location.origin}${location.pathname}?profile=${encodeURIComponent(profile.player.profile_key)}`:`${location.origin}${location.pathname}`;
        a.textContent=a.href;status.append(a);
      } else if(!result?.cancelled) {track(name,{...props,method:result?.method});status.textContent=result?.method==='copy_fallback'?'Link copied.':'';}
    } catch {status.textContent='Couldn’t make the share card. Please try again.';}
    finally {button.disabled=false;button.textContent=original;}
  }

  document.querySelector('#profile-visibility-form')?.addEventListener('submit',async event=>{
    event.preventDefault();
    const form=event.currentTarget,box=form.querySelector('[name="profilePublic"]'),button=form.querySelector('button[type="submit"]'),status=form.querySelector('#profile-visibility-status');
    if(!box||box.disabled||!button||button.disabled)return;
    const profilePublic=box.checked;
    box.disabled=button.disabled=true;
    status.textContent='Saving…';
    try{
      const updated=await updateProfile({profilePublic,acceptPublicIdentityTerms:true});
      track('profile_settings_saved',{public:updated.player?.profile_public||false});
      await renderProfile(updated,{own:true});
      const saved=document.querySelector('#profile-visibility-status')||status;
      saved.textContent='Privacy preference saved.';
    }catch(error){
      status.textContent=error?.message||'Couldn’t save your privacy preference. Try again.';
    }finally{box.disabled=button.disabled=false;}
  });

  document.querySelector('#profile-settings-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const status = document.querySelector('#profile-save-status');
    const fieldError = form.querySelector('#profile-display-name-error');
    const button = form.querySelector('button[type="submit"]');
    const data = new FormData(form);
    if(fieldError)fieldError.textContent='';
    if(status){status.className='profile-settings-status profile-save-status is-saving';status.textContent='Saving profile…';}
    if(button)button.disabled=true;
    try {
      const updated = await updateProfile({
        displayName: data.get('displayName') || '',
        ...(data.has('favoriteSetId') ? {favoriteSetId: data.get('favoriteSetId') || null} : {}),
        showcaseAchievement: data.get('showcaseAchievement') || null,
        acceptPublicIdentityTerms: true,
      });
      track('profile_settings_saved', { public: updated.player?.profile_public || false });
      document.dispatchEvent(new CustomEvent('pack1:profile-updated',{detail:{usernameOwned:updated.player?.username_owned===true}}));
      if(updated.player?.display_name){try{localStorage.setItem('pack1-player-name-v1',updated.player.display_name);}catch{}}
      try {await renderProfile(updated,{own:true});} catch {}
      const savedStatus=document.querySelector('#profile-save-status')||status;
      if(savedStatus){savedStatus.className='profile-settings-status profile-save-status is-success';savedStatus.textContent='Profile saved.';}
    } catch (error) {
      const nameError=error?.code==='USERNAME_NOT_ALLOWED'
        ? 'That display name is not allowed.'
        : error?.code==='USERNAME_TAKEN'
          ? 'That display name is already taken.'
          : null;
      if(nameError&&fieldError)fieldError.textContent=nameError;
      if(status){
        status.className='profile-settings-status profile-save-status is-error';
        status.textContent=nameError
          ? 'Profile not saved. Fix the display name and try again.'
          : (error?.message||'Couldn’t save your profile. Try again.')+' Your edits are still here.';
      }
    } finally {
      if(button)button.disabled=false;
    }
  });

  document.querySelectorAll('[data-showcase-achievement]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled=true;
    const id = button.dataset.showcaseAchievement;
    try {
      const updated = await updateProfile({ showcaseAchievement: id });
      track('achievement_showcase', { achievement: id });
      await renderProfile(updated, { own: true });
    } catch(error) {
      button.textContent='Try showcasing again';
      const row=button.closest('.my-achievement-actions')||button.parentElement;
      row.querySelector('[data-showcase-error]')?.remove();
      const alert=document.createElement('p');
      alert.className='form-error';
      alert.dataset.showcaseError='';
      alert.setAttribute('role','alert');
      alert.textContent=error?.message||'Couldn’t change your showcase. Try again.';
      row.append(alert);
    }
    finally {button.disabled=false;}
  }));
  document.querySelectorAll('[data-share-achievement]').forEach((button) => button.addEventListener('click', async () => {
    const achievement = (profile.achievements || []).find((item) => item.id === button.dataset.shareAchievement);
    if (!achievement?.unlocked) return;
    await performShare(button,()=>shareAchievementCard(profile, achievement),'achievement_share',{achievement:achievement.id});
  }));
  document.querySelectorAll('[data-share-daily]').forEach((button) => button.addEventListener('click', async () => {
    const row = (profile.daily_history || [])[Number(button.dataset.shareDaily)];
    if (!row) return;
    await performShare(button,()=>shareResultCard(profile, row, environmentName(names,row.set_id)),'daily_result_share',{set:row.set_id,mode:row.mode,percentile:row.percentile||undefined});
  }));

  const loadMore = document.querySelector('#profile-load-more');
  if (loadMore) {
    let cursor = (profile.recent || []).slice(0, 20).at(-1)?.cursor || null;
    loadMore.addEventListener('click', async () => {
      if (!cursor) { loadMore.hidden = true; return; }
      loadMore.disabled = true;
      loadMore.textContent = 'Loading…';
      try {
        const page = await loadProfileHistory({ profileKey: own ? null : profileKey, cursor, limit: 25 });
        const list = document.querySelector('#profile-history-list');
        list?.insertAdjacentHTML('beforeend', (page.rows || []).map((row) => historyRow(row, names)).join(''));
        cursor = page.next_cursor || null;
        loadMore.hidden = !cursor;
        track('profile_history_more', { public: !own });
      } catch (error) {
        loadMore.textContent = error.message;
      } finally {
        loadMore.disabled = false;
        if (!loadMore.hidden) loadMore.textContent = 'Load more';
      }
    });
  }
}

async function renderProfile(profile, { own = false, publicKey = null } = {}) {
  if (profileRendering) return;
  profileRendering = true;
  try {
    document.body.classList.remove('is-game');
    ensureProfileStyles();
    const [liveCatalog,account,patreon] = await Promise.all([
      loadLiveCatalog(),
      own?getAuthSession().catch(()=>({unavailable:true})):null,
      own?loadPatreonStatus().catch(()=>null):null,
    ]);
    const app = document.querySelector('#app');
    if (!app) return;
    app.innerHTML = profileMarkup(profile, liveCatalog, { own, publicKey, account, patreon });
    window.PACK1_LAST_PROFILE = profile;
    await bindProfile(profile, liveCatalog, { own, publicKey });
    if (own && profile.player.claimed) bindMyPackOneTabs();
    track('profile_view', { own, public: profile.player?.profile_public || false });
    window.scrollTo?.({ top: 0, behavior: 'smooth' });
  } finally {
    profileRendering = false;
  }
}

export async function renderMyProfile() {
  resetMyPackOneTab();
  ensureProfileStyles();
  const app = document.querySelector('#app');
  if (app) app.innerHTML = '<section class="message-card"><p class="eyebrow">Account</p><h1>Loading your stats…</h1></section>';
  try {
    const profile = await loadMyProfile();
    await renderProfile(profile, { own: true });
  } catch (error) {
    if (app) app.innerHTML = `<section class="message-card"><p class="eyebrow">Account</p><h1>Couldn’t load your stats.</h1><p>${esc(error.message)}</p><button class="button primary" id="profile-retry">Try again</button></section>`;
    document.querySelector('#profile-retry')?.addEventListener('click', () => void renderMyProfile());
  }
}

export async function renderPublicProfile(profileKey) {
  ensureProfileStyles();
  const app = document.querySelector('#app');
  if (app) app.innerHTML = '<section class="message-card"><p class="eyebrow">Player Profile</p><h1>Loading Pack One career…</h1></section>';
  try {
    const profile = await loadPublicProfile(profileKey);
    await renderProfile(profile, { own: false, publicKey: profileKey });
  } catch (error) {
    if (app) app.innerHTML = `<section class="message-card"><p class="eyebrow">Player Profile</p><h1>This profile isn’t public.</h1><p>${esc(error.message)}</p><a class="button primary" href="./">Play Pack One</a></section>`;
  }
}

function enhanceNav() {
  const top = document.querySelector('.top-actions');
  if (!top || top.querySelector('#account-nav')) return;
  const button = document.createElement('button');
  button.className = 'top-nav-button';
  button.id = 'account-nav';
  button.type = 'button';
  button.textContent = 'Sign in';
  button.addEventListener('click', () => { track('account_view'); void renderAccount(); });
  top.append(button);
  getAuthSession().then(session=>{if(document.body.contains(button))button.textContent=session?.user?'My Pack One':'Sign in';}).catch(()=>{});
}

async function enhanceLeaderboardProfiles() {
  const table = document.querySelector('.leaderboard-table');
  if (!table || table.dataset.profileLookup) return;
  table.dataset.profileLookup = 'loading';
  const cells = [...table.querySelectorAll('tbody tr td:nth-child(2) strong')];
  const names = cells.map((node) => node.textContent?.trim()).filter(Boolean);
  const profiles = await lookupPublicProfiles(names);
  for (const strong of cells) {
    if (strong.closest('.player-profile-link')) continue;
    const name = strong.textContent?.trim() || '';
    const match = profiles[name.toLowerCase()];
    if (!match?.profile_key) continue;
    const anchor = document.createElement('a');
    anchor.className = 'player-profile-link';
    anchor.href = `./?profile=${encodeURIComponent(match.profile_key)}`;
    anchor.title = `Open ${name}'s Pack One profile`;
    strong.replaceWith(anchor);
    anchor.appendChild(strong);
    if(match.showcase_achievement)anchor.insertAdjacentHTML('beforeend',achievementMark(match.showcase_achievement,{compact:true}));
  }
  table.dataset.profileLookup = 'done';
}

function enhance() {
  enhanceNav();
  void enhanceLeaderboardProfiles();
}

export function installProfileProductLayer() {
  if (navInstalled) return;
  navInstalled = true;
  ensureProfileStyles();
  enhance();
  onAppRender(enhance);

  const params = new URLSearchParams(location.search);
  const profileKey = params.get('profile');
  if (!routeRendered && !params.has('challenge') && /^[a-f0-9]{16}$/.test(profileKey || '')) {
    routeRendered = true;
    queueMicrotask(() => void renderPublicProfile(profileKey));
  }
}
