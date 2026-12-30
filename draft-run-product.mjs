import {draftRunLength} from './draft-run-format.mjs';
import { accountCsrfToken, ensurePackSession, firstPartyAuthEnabled, hasAccountSession, loadDailyStatus, storedAccountToken } from './growth-api.mjs';
import * as accountApi from './growth-api.mjs';
import { dailySetRunIds, dailySetShareRuns, dailySetShareText, dailyShareUrl, draftRunShareText, shareDailySet, shareDraftRunCard, shareDate } from './share-cards.mjs?v=1';
import {openCardViewer,faceIndicatorMarkup} from './card-viewer.mjs?v=2';
import { trackEvent } from './retention-events.mjs';
import {decisionClock} from './decision-clock.mjs';
import { sortPackByRarity } from './replay-data.mjs';
import { escapeHtml as esc } from './html.mjs';
import {achievementMark} from './achievement-icons.mjs';
import {renderCustomPractice} from './custom-practice.mjs?v=6';
import { compactDraftRunFeedback, consensusFeedback, dailyPeerStatsText, trophyDrafterDetails, trophyDrafterFacts, trophyRevealSentence } from './draft-run-feedback.mjs?v=2';
import {revealCardChoices,modelSupportLabel} from './draft-run-reveal.mjs?v=3';
import {openTrophyDeck} from './trophy-deck-dialog.mjs?v=4';
import { dailyResetCue, gameDateKey, nextGameDateBoundary } from './game-date.mjs';
import {completedAllDailies,nextUnfinishedDaily} from './today-status.mjs';
import {sharedRunAppPath,sharedRunInvitationId} from './shared-run-links.mjs';
import {dismissSetRefresher,installSetGuides,setRefresherButton} from './set-guides.mjs?v=3';

const base = () => String(window.PACK1_API?.draftRunUrl||'').replace(/\/$/,'');
const webClientBuild=()=>new URL(import.meta.url).searchParams.get('v')||null;
const reportSentText='Thanks for letting me know.';
let run=null,selection=null,review=null,pendingReveal=null,busy=false,dailyValidationConfirmation=null,sharedDay=null;
// Today's three finished Dailies in share order, once the result on screen
// completes the set, and whether the share panel shares the set or this run.
let dailySet=null,dailySetRunId=null,shareScope='run',sharing=false,sharePanelStale=false;
// Save a UI cursor only; the server must still authorize and return the run.
function revealResumeKey(){return 'packone.pending-reveal.v1.'+run.id;}
function savePendingReveal(index) {
  pendingReveal=index;
  try {
    if(index==null)localStorage.removeItem(revealResumeKey());
    else localStorage.setItem(revealResumeKey(),JSON.stringify({count:run.answers.length,round:index,puzzleId:run.answers[index]?.puzzle?.puzzle_id}));
  } catch { /* Storage can be unavailable; completed rounds remain reviewable. */ }
}
function restorePendingReveal() {
  try {
    const saved=JSON.parse(localStorage.getItem(revealResumeKey())||'null');
    if(saved&&saved.count===run.answers.length&&Number.isInteger(saved.round)&&saved.round>=0&&
       saved.puzzleId&&run.answers[saved.round]?.puzzle?.puzzle_id===saved.puzzleId)return saved.round;
  } catch { /* Ignore invalid presentation state. */ }
  return null;
}
function revealNextLabel(){
  if(pendingReveal!=null&&review!==pendingReveal)return 'Back to reveal';
  return run.complete?'See result':pendingReveal==null?'Back to pick':'Next pick';
}
let pickAttempt=null;
const reportedDecisions=new Set();
const dailyPeerCache=new Map();
const trophyDeckCache=new Map();
const clock=decisionClock();let viewPromise=Promise.resolve(),viewKey=null;
document.addEventListener('visibilitychange',()=>{if(document.hidden)clock.pause();else if(run?.current&&review==null&&!busy)recordView(true);});
function recordView(touch=false) {
  if(document.hidden)return;
  const key=`${run.id}:${run.revision}`,viewId=clock.show(key);
  if(viewKey!==key||touch){viewKey=key;viewPromise=api(`/v1/runs/${run.id}/view`,{revision:run.revision,puzzleId:run.current.puzzle_id,viewId}).catch(()=>null);}
}
let environment=['powered-cube','latest','flashback'].includes(new URLSearchParams(location.search).get('set'))?new URLSearchParams(location.search).get('set'):'mixed';
const runLength=()=>draftRunLength(run);
const cube=()=> (run?.environment||environment)==='powered-cube';
// The Flashback Draft is a Daily only, never shared as a card or sponsored.
const flashback=()=> (run?.environment||environment)==='flashback';
const title=()=>cube()?'Powered Cube Run':environment==='latest'?'Latest Set Run':flashback()?'Flashback Draft':'Draft Run';
const gameUrl=(params='')=>`?game=draft-run${environment!=='mixed'?'&set='+environment:''}${params?'&'+params:''}`;
// Old month and all-time links now open the season board.
const canonicalBoardPeriod=value=>value==='month'||value==='all'?'season':value;
const boardUrl=(target,period='daily')=>`?game=draft-run${target!=='mixed'?'&set='+target:''}&board=${target==='flashback'?'flashback':period==='flashback'?'daily':canonicalBoardPeriod(period)}`;
const seasonDate=value=>{const date=new Date(String(value||'')+'T12:00:00Z');return Number.isNaN(date.getTime())?String(value||''):date.toLocaleDateString(undefined,{month:'short',day:'numeric'});};
let catalogNames = new Map();
const setName=id=>catalogNames.get(id) || (id==='powered-cube'?'Powered Cube':id.toUpperCase());
async function loadSetNames() {
  try {
    const response=await fetch('./data/set-display-names.json',{signal:AbortSignal.timeout(3000)});
    if(response.ok) catalogNames=new Map(Object.entries((await response.json()).names));
  } catch {} // Set codes remain a usable fallback when the catalog is unavailable.
}
const app=()=>document.querySelector('#app');
function styles() {
  installSetGuides();
  if(document.querySelector('[data-draft-run-style]')) return;
  const link=document.createElement('link');link.rel='stylesheet';link.href='./draft-run.css?v=33';link.dataset.draftRunStyle='1';document.head.appendChild(link);
}
async function api(path,body,auth=true) {
  const method=body===undefined?'GET':'POST',headers={'content-type':'application/json'};
  if(firstPartyAuthEnabled()) {
    if(auth)await ensurePackSession();
    const csrf=accountCsrfToken();if(method==='POST'&&csrf)headers['x-pack1-csrf']=csrf;
  } else if(auth) {
    headers.authorization=`Bearer ${await ensurePackSession()}`;
    const token=storedAccountToken();if(token)headers['x-pack1-auth-session']=token;
  }
  const r=await fetch(base()+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),credentials:firstPartyAuthEnabled()?'include':'omit',signal:AbortSignal.timeout(30000)});
  const data=await r.json();if(!r.ok) throw Object.assign(new Error(data.error||'Couldn’t reach the game. Try again.'),{status:r.status,capability:data.capability});return data;
}
async function publicApi(path) {
  const r=await fetch(base()+path,{method:'GET',headers:{accept:'application/json'},credentials:'omit',signal:AbortSignal.timeout(30000)});
  const data=await r.json();if(!r.ok)throw Object.assign(new Error(data.error||'Couldn’t reach the game. Try again.'),{status:r.status});return data;
}
// While a pick's reveal is on screen, the next pack is already known
// (run.current). Fetch its images then, so Next shows the pack immediately
// and the decision clock does not count image download time.
const prefetchedImages=new Set();
function prefetchPackImages(p) {
  for(const card of p?.candidates||[]) {
    const url=/^https:\/\//.test(card.image_url||'')?card.image_url:'';
    if(!url||prefetchedImages.has(url))continue;
    prefetchedImages.add(url);
    const img=new Image();img.decoding='async';img.src=url;
  }
}
function image(card,extra='') {
  const url=/^https:\/\//.test(card.image_url||'')?card.image_url:'';
  return url?`<img src="${esc(url)}" alt="${esc(card.name)}" decoding="async" ${extra}>`:`<span class="run-card-fallback">${esc(card.name)}</span>`;
}
// Recap rows show the card you took, plus the trophy pick when it differs.
// The names are in the row's text, so the thumbnails are hidden from screen readers.
function reviewCards(a) {
  const byId=new Map((a.puzzle?.candidates||[]).map(card=>[card.id,card]));
  const mine=byId.get(a.selectedId),trophy=a.historicalMatch?null:byId.get(a.historicalId)||null;
  const thumb=(card,kind)=>card?`<span class="${kind}">${image(card,'loading="lazy"')}</span>`:'';
  return {trophy,cards:`<span class="run-review-cards" aria-hidden="true">${thumb(mine,a.historicalMatch?'is-match':'is-mine')}${thumb(trophy,'is-trophy')}</span>`};
}
function steps() {
  return `<ol class="run-steps" aria-label="Run progress">${Array.from({length:runLength()},(_,i)=>{
    const answer=run.answers[i],current=i===run.answers.length,active=review===i;
    return `<li class="${answer?'done':current?'current':''}" ${current&&review==null?'aria-current="step"':''}>${answer?`<button type="button" data-review-round="${i}" aria-label="Review round ${i+1}, ${answer.score} points" aria-pressed="${active}"><span>${i+1}</span><small>${answer.score} pts</small></button>`:`<span aria-label="Round ${i+1}">${i+1}</span>`}</li>`;
  }).join('')}</ol>`;
}
// The strip keeps its own tinted band so earlier picks never read as part of
// the pack. --pool-count lets the cards shrink to fit one line (draft-run.css).
function pool(p) {
  const previous=p.prior_picks||[];
  const head=detail=>`<div class="run-pool-head"><h2>Earlier picks</h2>${detail}</div>`;
  if(!previous.length) return `<section class="run-pool is-empty" aria-label="Original drafter’s earlier picks">${head('<p class="run-pool-empty">No earlier picks yet.</p>')}</section>`;
  return `<section class="run-pool" aria-label="Original drafter’s earlier picks">${head(`<small>${previous.length} card${previous.length===1?'':'s'} · in pick order</small>`)}<div class="run-pool-cards" style="--pool-count:${previous.length}">${previous.map((c,i)=>`<button type="button" data-zoom-prior="${i}" aria-label="View previous pick ${i+1}: ${esc(c.name)}">${image(c)}<span>${i+1}. ${esc(c.name)} ${faceIndicatorMarkup(c)}</span></button>`).join('')}</div></section>`;
}
function revealComparison(p,answer) {
  const byId=new Map((p.candidates||[]).map(card=>[card.id,card]));
  const choices=revealCardChoices(answer);
  const creatorName=run?.comparison?.kind==='creator'?run.comparison.name:null;
  const figures=choices.map(choice=>{
    const card=byId.get(choice.id);if(!card)return '';
    const ranked=answer.ranking?.find(item=>item.id===card.id);
    const score=ranked?.score??(card.id===answer.historicalId?100:card.id===answer.selectedId?answer.score:null);
    const mine=card.id===answer.selectedId,trophy=card.id===answer.historicalId;
    const label=choice.label+(creatorName&&card.id===answer.creatorId?` · ${creatorName}’s pick`:'');
    return `<figure class="run-choice-card ${mine?'is-mine':''} ${trophy?'is-trophy':''} ${mine&&trophy?'is-match':''}" data-choice-id="${esc(card.id)}"><div class="run-choice-label">${esc(label)}</div><button type="button" class="run-choice-image" data-zoom="${esc(card.id)}" aria-label="Enlarge ${esc(card.name)}">${image(card)}</button><figcaption>${esc(card.name)}</figcaption><dl class="run-choice-stats"><div class="run-choice-points"><dt>Score</dt><dd>${score==null?'N/A':Number(score)}<small>/100</small></dd></div><div class="run-choice-support"><dt>Model rating</dt><dd>${esc(modelSupportLabel(ranked?.support,answer.consensusSupport))}</dd></div><div class="run-choice-peer" data-peer-col hidden><dt>Players’ picks</dt><dd data-peer-card="${esc(card.id)}" hidden></dd></div></dl></figure>`;
  }).join('');
  const creator=creatorName&&answer.creatorId&&!choices.some(c=>c.id===answer.creatorId)?byId.get(answer.creatorId):null;
  return `<div class="run-reveal-choices">${figures}</div>${creator?`<p class="run-creator-pick">${esc(creatorName)} picked <button type="button" class="text-button" data-zoom="${esc(creator.id)}">${esc(creator.name)}</button>.</p>`:''}`;
}
function revealAnalysis(p,answer) {
  return `<section class="run-analysis" aria-labelledby="run-analysis-title"><h2 id="run-analysis-title">Why this score?</h2><div class="run-analysis-body">${revealComparison(p,answer)}${consensusFeedback(answer,trophyDrafterDetails(answer))}</div></section>`;
}
function reportDecisionMarkup(answer) {
  const sent=reportedDecisions.has(answer.puzzle.puzzle_id);
  return `<div class="run-decision-report"><button type="button" class="run-report-prompt" data-report-decision aria-haspopup="dialog"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 21V3m0 1c5-4 10 4 15 0v10c-5 4-10-4-15 0"/></svg><span>Does something look wrong? <u>Let me know.</u></span><span aria-hidden="true">→</span></button><span id="run-report-status" role="status">${sent?esc(reportSentText):''}</span></div>`;
}
function compactResultLabel(answer,sentence='') {
  return `${answer.score} out of 100. ${trophyRevealSentence(answer)}${sentence?` ${sentence}`:''}`;
}
async function revealDailyPeers(round,answer) {
  if(!run?.day||!Number.isInteger(round)||!answer)return;
  const id=run.id,key=`${id}:${round}`;
  const show=stats=>{
    if(!stats?.available||run?.id!==id||review!==round||
        run?.answers?.[round]?.puzzle?.puzzle_id!==answer.puzzle?.puzzle_id)return;
    const node=document.querySelector('#run-peer-stats');
    if(!node)return;
    node.textContent=dailyPeerStatsText(answer,stats);
    node.hidden=false;
    // Same threshold as the line above: the server sends per-card shares only
    // with an available summary. Cards nobody picked show 0%.
    const shares=stats.card_pick_pct;
    if(shares&&typeof shares==='object') {
      document.querySelectorAll('[data-peer-card]').forEach(cell=>{
        const pct=Number(shares[cell.dataset.peerCard]);
        cell.textContent=`${Number.isFinite(pct)?pct:0}%`;cell.hidden=false;
      });
      document.querySelectorAll('[data-peer-col]').forEach(item=>{item.hidden=false;});
    }
  };
  if(dailyPeerCache.has(key)){show(dailyPeerCache.get(key));return;}
  try {
    const result=await api(`/v1/runs/${encodeURIComponent(id)}/stats?round=${round}`);
    if(result.available)dailyPeerCache.set(key,result);
    show(result);
  } catch { /* Reveals must work even if peer statistics are unavailable. */ }
}
function cardGrid(p,answer=null) {
  const candidates=sortPackByRarity(p.candidates);
  return `<div class="run-cards">${candidates.map(c=>`<article class="run-card ${selection===c.id?'selected':''} ${answer?.historicalId===c.id?'trophy-pick':''}"><button class="run-card-select" type="button" data-pick="${esc(c.id)}" aria-label="Pick ${esc(c.name)}" aria-pressed="${selection===c.id}" ${answer?'disabled':''}>${image(c)}</button><div class="run-card-caption"><span class="run-card-name">${esc(c.name)} ${faceIndicatorMarkup(c)}</span><button class="run-zoom" type="button" data-zoom="${esc(c.id)}" aria-label="Enlarge ${esc(c.name)}"><span class="run-zoom-glyph" aria-hidden="true"></span></button></div>${answer&&(answer.historicalId===c.id||answer.selectedId===c.id)?`<span class="run-card-outcome">${answer.historicalId===c.id?'Trophy pick':'Your pick'}</span>`:''}</article>`).join('')}</div>`;
}
function rankingStateMarkup(value=run) {
  if(!value?.day||value.day!==gameDateKey())return '';
  if(value.leaderboard_eligible)return `<p class="run-ranking-state" role="status">Ranked as ${esc(value.ranked_name||'your account')}</p>`;
  if(['username_taken','username_required','name_not_allowed'].includes(value.ranking_identity?.reason)) {
    const reason=value.ranking_identity?.reason;
    const fix=reason==='name_not_allowed'
      ? 'That display name is not allowed. Choose another to join Daily leaderboards.'
      : reason==='username_taken'
        ? 'Choose a different display name. That one is already taken.'
        : 'Choose a display name to join Daily leaderboards.';
    return value.complete
      ? `<p class="run-ranking-state" role="alert"><strong>You’re not on the leaderboard yet.</strong> ${fix} You can add this score afterward.</p>`
      : `<p class="run-ranking-state" role="alert"><strong>You’re not on the leaderboard yet.</strong> ${fix} You can add the completed score afterward.</p>`;
  }
  if(hasAccountSession()) {
    if(value.complete&&value.environment==='flashback')return '<p class="run-ranking-state" role="status"><strong>Signed in.</strong> Add this score to the Flashback leaderboard when you’re ready.</p>';
    return value.complete
      ? '<p class="run-ranking-state" role="status"><strong>Signed in.</strong> Add this score to today’s leaderboard when you’re ready.</p>'
      : '<p class="run-ranking-state is-quiet" role="status"><strong>Signed in.</strong> Your run is saved.</p>';
  }
  // This browser was signed in before, so say so: the score can still join the
  // leaderboard after signing in again (the existing Daily validation path).
  if(accountApi.wasSignedIn?.()) {
    return value.complete
      ? '<p class="run-ranking-state" role="status"><strong>You’re signed out.</strong> Sign in to add this score to the leaderboard.</p>'
      : '<p class="run-ranking-state" role="status"><strong>You’re signed out.</strong> Sign in when you finish to add this score to the leaderboard.</p>';
  }
  return value.complete
    ? '<p class="run-ranking-state" role="status">Playing as guest. Sign in to add this score to the leaderboard.</p>'
    : '<p class="run-ranking-state is-quiet" role="status">Playing as guest.</p>';
}
// One compact block: set and pick on the first line, mode and ranking on the
// second, round progress last. The step bar already shows the round.
function runHeading(p) {
  const date=run.day?shareDate(run.day):'';
  const mode=run.day?`Daily ${title()}${date?` · ${date}`:''}`:`${title()} · Practice`,short=run.day?`Daily${date?` · ${date}`:''}`:'Practice';
  return `<header class="run-heading"><div class="run-title"><h1>${esc(setName(p.set_id))}</h1><span class="run-pick">Pack 1 · Pick ${p.pick_number}</span></div><a class="text-button run-leave" href="./">Leave run</a><div class="run-meta"><p class="eyebrow"><span class="run-mode-full">${esc(mode)}</span><span class="run-mode-short">${esc(short)}</span></p>${rankingStateMarkup(run)}</div>${setRefresherButton(p.set_id)}${steps()}</header>`;
}
function nextNote() {
  if(run.complete)return 'Run complete';
  const left=runLength()-run.answers.length;
  return `${left} of ${runLength()} picks left`;
}
function render({land=false}={}) {
  dismissSetRefresher();
  const answer=review==null?null:run.answers[review];
  if(answer||run.complete){clock.clear();viewKey=null;}
  if(run.complete&&!answer) {renderResult();if(land)window.scrollTo({top:0,behavior:'instant'});return;}
  const p=answer?.puzzle||run.current;
  if(answer&&!run.complete)prefetchPackImages(run.current);
  const compactSentence=answer?compactDraftRunFeedback(answer):'';
  document.body.classList.add('is-game');
  app().innerHTML=`<section class="draft-run-page">${runHeading(p)}
    ${sharedDayNotice(answer)}
    ${run.comparison?run.comparison.kind==='creator'?`<aside class="run-friend"><strong>BEAT THE CREATOR</strong> · ${esc(run.comparison.name)} scored <strong>${run.comparison.score}</strong>. You’re playing the same ${runLength()} picks.</aside>`:`<aside class="run-friend">${esc(run.comparison.name)} scored <strong>${run.comparison.score}</strong>. ${run.comparison.exact?`You’re playing the same ${runLength()} packs.`:'You’re playing different packs from your friend, so this run counts as practice.'}</aside>`:''}
    ${answer?'':pool(p)}
    ${answer?`<section class="run-feedback ${answer.historicalMatch?'is-match':'is-miss'}"><strong class="run-feedback-score">${answer.score}<small>/100</small></strong><div class="run-feedback-copy"><h2 id="run-feedback-result" tabindex="-1" aria-label="${esc(compactResultLabel(answer,compactSentence))}">${esc(trophyRevealSentence(answer))}</h2><div id="run-peer-stats" class="run-peer-stats" role="status" hidden></div></div></section>${revealAnalysis(p,answer)}`:
    ''}
    ${answer?`<details class="run-pack-review"><summary>Review the pack</summary>${pool(p)}${cardGrid(p,answer)}</details>`:`<div class="run-pack-head"><h2>Choose one</h2><p>${p.candidates.length} cards in this pack</p></div>${cardGrid(p)}`}
    ${answer?`${reportDecisionMarkup(answer)}<div class="run-next-dock"><span class="run-next-note">${nextNote()}</span><button class="button primary" id="run-next">${revealNextLabel()}</button></div>`:''}
    ${answer?'':`<div class="run-lock${run.day||run.comparison?.exact?' is-awaiting':''}"><div class="run-lock-choice"><span id="run-selection-label">Choose a card</span><button class="button primary" id="run-lock" disabled>Lock pick</button></div>${run.day||run.comparison?.exact?'':`<div class="run-tools"><div>${cube()||run.custom_set_ids?.length?'':`<button class="button secondary" data-reroll="set" ${!run.rerolls.set||run.set_reroll_allowed===false?'disabled':''}>New set · ${run.rerolls.set}</button>`}<button class="button secondary" data-reroll="pack" ${!run.rerolls.pack?'disabled':''}>New pack · ${run.rerolls.pack}</button></div></div>`}</div>`}
    <p class="run-error" id="run-error" role="alert"></p></section>`;
  bind(p,answer);
  if(!answer&&selection){
    const lock=document.querySelector('.run-lock');
    lock.classList.remove('is-awaiting');
    document.querySelector('#run-selection-label').textContent=p.candidates.find(c=>c.id===selection)?.name||'Choose a card';
    const button=document.querySelector('#run-lock');
    button.disabled=busy;
    if(pickAttempt?.key===pickKey()&&pickAttempt.failed){
      const uncertain=pickAttempt.uncertain;
      button.textContent=uncertain?'Check again':'Try again';
      const error=document.querySelector('#run-error');
      lock.prepend(error);
      error.textContent=uncertain?'We couldn’t confirm your pick. Check again.':'Your pick wasn’t saved. Try again.';
      if(uncertain)app().querySelectorAll('[data-pick],[data-reroll],[data-review-round]').forEach(b=>b.disabled=true);
    }
  }
  placeRun(land);
  if(answer) {document.querySelector('#run-feedback-result')?.focus({preventScroll:true});void revealDailyPeers(review,answer);}
  else recordView();
}
// Every view after the first opens at the run header, with the site menu just
// above it. Wider screens then size the pack so all of it fits above the lock
// bar when it can, never below a readable card width.
const PACK_MAX_CARD=200,LOCK_RESERVE=72;
function runTop() {
  const page=app().querySelector('.draft-run-page');
  return page?Math.max(0,Math.round(page.getBoundingClientRect().top+scrollY-8)):0;
}
function fitPack(top) {
  const page=app().querySelector('.draft-run-page'),grid=page?.querySelector(':scope>.run-cards');
  if(!grid)return;
  page.style.removeProperty('--pack-columns');
  if(innerWidth<=600)return;
  const width=grid.clientWidth,gap=Number.parseFloat(getComputedStyle(grid).columnGap)||12,floor=innerWidth>1100?150:120;
  const limit=innerHeight+top-LOCK_RESERVE;
  for(let cols=Math.max(3,Math.ceil((width+gap)/(PACK_MAX_CARD+gap)));cols<=10;cols++) {
    if((width-(cols-1)*gap)/cols<floor)break;
    page.style.setProperty('--pack-columns',cols);
    if(grid.getBoundingClientRect().bottom+scrollY<=limit)return;
  }
}
function placeRun(land) {
  const top=land?runTop():0;
  fitPack(top);
  if(land)window.scrollTo({top,behavior:'instant'});
}
let fitFrame=0;
window.addEventListener('resize',()=>{
  cancelAnimationFrame(fitFrame);
  fitFrame=requestAnimationFrame(()=>{if(run&&review==null&&!run.complete)fitPack(Math.min(scrollY,runTop()));});
});
// A result-share link always opens the recipient's current Daily. When the
// friend's score came from an earlier Daily, say so before the first pick.
function sharedDayNotice(answer) {
  if(answer||!run.day||!sharedDay||sharedDay>=run.day||run.answers.length)return '';
  return `<aside class="run-friend" data-shared-day-notice>Your friend’s score was from the ${esc(shareDate(sharedDay))} Daily. Today’s picks are different, so your scores won’t be directly comparable.</aside>`;
}
function openDecisionReport(answer) {
  const round=review;
  if(!Number.isInteger(round)||!run?.answers?.[round])return;
  const dialog=document.createElement('dialog');
  dialog.className='run-report-dialog';
  dialog.innerHTML=`<form method="dialog" class="run-report-form"><h2>Does something look wrong?</h2><p>Tell me what you noticed.</p><fieldset>
    <label><input type="radio" name="reason" value="draft_context" required> The draft context looks wrong</label>
    <label><input type="radio" name="reason" value="card_or_image"> The card or image looks wrong</label>
    <label><input type="radio" name="reason" value="score_recommendation"> The pick or score looks wrong</label>
    <label><input type="radio" name="reason" value="uninteresting"> This isn’t an interesting pick</label>
    <label><input type="radio" name="reason" value="broken"> Something isn’t working</label>
    <label><input type="radio" name="reason" value="other"> Other</label>
  </fieldset><label class="run-report-comment">Anything else?<textarea name="comment" maxlength="500" rows="3"></textarea></label>
  <p class="run-report-error" role="alert"></p><div class="run-report-actions"><button type="submit" class="button primary">Send report</button><button type="button" class="button secondary" data-report-cancel>Cancel</button></div></form>`;
  document.body.append(dialog);
  const form=dialog.querySelector('form'),submit=form.querySelector('[type="submit"]'),error=form.querySelector('.run-report-error');
  dialog.querySelector('[data-report-cancel]').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>dialog.remove());
  form.onsubmit=async event=>{
    event.preventDefault();
    if(submit.disabled)return;
    const data=new FormData(form),reason=String(data.get('reason')||''),comment=String(data.get('comment')||'').trim();
    if(!reason){error.textContent='Choose what seems wrong.';return;}
    submit.disabled=true;error.textContent='';
    try {
      await api(`/v1/runs/${run.id}/report`,{
        round,puzzleId:answer.puzzle.puzzle_id,reason,comment:comment||null,
        client:{platform:'web',version:null,build:webClientBuild()},
      });
      reportedDecisions.add(answer.puzzle.puzzle_id);
      dialog.close();
      const status=document.querySelector('#run-report-status');
      if(status)status.textContent=reportSentText;
    } catch(e) {
      error.textContent=e.message||'Couldn’t send the report. Try again.';
      submit.disabled=false;
    }
  };
  dialog.showModal();
}
function zoom(card) { return openCardViewer(card); }
// The earlier-picks strip scrolls horizontally with no visible cue, so the
// cards past the right edge read as clipped rather than scrollable. Mark it
// only when it actually overflows.
let poolObserver=null;
function markPoolOverflow() {
  poolObserver?.disconnect();poolObserver=null;
  const strip=app().querySelector('.run-pool-cards');
  if(!strip) return;
  const update=()=>strip.classList.toggle('is-scrollable',strip.scrollWidth>strip.clientWidth+1);
  update();
  strip.addEventListener('scroll',()=>strip.classList.toggle('is-scrolled-end',strip.scrollLeft+strip.clientWidth>=strip.scrollWidth-1),{passive:true});
  if(typeof ResizeObserver==='function') {poolObserver=new ResizeObserver(update);poolObserver.observe(strip);}
}
// The mobile dock can grow with rerolls, wrapped names, retries and safe areas.
// Reserve its actual height so the entire last row can scroll above it.
function reserveLockSpace(lock) {
  const bar=lock.getBoundingClientRect();
  lock.parentElement.style.setProperty('--lock-height',bar.height+'px');
  return bar;
}
let lockObserver=null;
function bind(p,answer) {
  markPoolOverflow();
  lockObserver?.disconnect();
  const lock=app().querySelector('.run-lock');
  if(lock&&typeof ResizeObserver==='function'){
    lockObserver=new ResizeObserver(()=>reserveLockSpace(lock));
    lockObserver.observe(lock,{box:'border-box'});
  }
  app().querySelectorAll('[data-review-round]').forEach(b=>b.onclick=()=>{
    const index=Number(b.dataset.reviewRound);
    if(busy||pickAttempt?.uncertain||!run.answers[index])return;
    review=index;selection=null;render({land:true});
  });
  app().querySelectorAll('[data-zoom]').forEach(b=>b.onclick=()=>zoom(p.candidates.find(c=>c.id===b.dataset.zoom)));
  app().querySelectorAll('[data-zoom-prior]').forEach(b=>b.onclick=()=>zoom(p.prior_picks[Number(b.dataset.zoomPrior)]));
  if(answer) {
    // Next pick sits where Lock pick was. A brief hold stops the second click
    // of a double-click on Lock from skipping straight past the reveal.
    const next=document.querySelector('#run-next');
    next.disabled=true;setTimeout(()=>{next.disabled=false;},350);
    next.onclick=()=>{
      if(pendingReveal!=null&&review!==pendingReveal){review=pendingReveal;render({land:true});return;}
      if(pendingReveal!=null)savePendingReveal(null);
      review=null;selection=null;render({land:true});
    };
    const report=app().querySelector('[data-report-decision]');if(report)report.onclick=()=>openDecisionReport(answer);
    const deck=app().querySelector('[data-trophy-deck]');
    if(deck)deck.onclick=()=>{
      const id=run.id,round=review,key=`${id}:${round}`;
      openTrophyDeck(async()=>{
        if(!trophyDeckCache.has(key))trophyDeckCache.set(key,await api(`/v1/runs/${id}/deck?round=${round}`));
        return trophyDeckCache.get(key);
      },{record:trophyDrafterFacts(answer)?.record,trophyName:answer.historicalName,priorNames:(answer.puzzle.prior_picks||[]).map(card=>card.name)});
    };
    return;
  }
  app().querySelectorAll('[data-pick]').forEach(b=>b.onclick=()=>{
    if(busy||pickAttempt?.uncertain)return;
    if(selection!==b.dataset.pick){
      document.querySelector('#run-error').textContent='';
      document.querySelector('#run-lock').textContent='Lock pick';
    }
    selection=b.dataset.pick;
    app().querySelectorAll('[data-pick]').forEach(c=>{c.setAttribute('aria-pressed',String(c.dataset.pick===selection));c.closest('.run-card').classList.toggle('selected',c.dataset.pick===selection);});
    document.querySelector('#run-selection-label').textContent=p.candidates.find(c=>c.id===selection).name;document.querySelector('#run-lock').disabled=false;
    const firstChoice=lock.classList.contains('is-awaiting');
    lock.classList.remove('is-awaiting');
    if(firstChoice||innerWidth<=600){
      const bar=reserveLockSpace(lock),card=b.closest('.run-card').getBoundingClientRect();
      if(card.bottom>bar.top)window.scrollBy({top:card.bottom-bar.top+8,behavior:'smooth'});
    }
  });
  app().querySelectorAll('[data-reroll]').forEach(b=>b.onclick=()=>mutate('reroll',{type:b.dataset.reroll}));
  document.querySelector('#run-lock').onclick=()=>mutate('pick',{cardId:selection});
}
// Sent only for ad visitors, and only when the backend confirms a player's
// first Daily. A refresh or retry repeats the same reference.
function reportFirstDaily(){
  const reference=run?.complete&&run.first_daily_conversion;
  let fromAd=false;try{fromAd=localStorage.getItem('pack1-ad-arrival-v1')!=null;}catch{ /* Storage is optional. */ }
  if(reference&&fromAd)void import('./arrival-conversion.mjs').then(({reportFirstDaily:report})=>report(reference)).catch(()=>{});
}
function pickKey(){return JSON.stringify([run.id,run.revision,run.answers.length,run.current?.puzzle_id]);}
function delivered(attempt,outcome){
  trackEvent('pick_delivery',{context:attempt.context,outcome});
}
async function mutate(action,body) {
  if(busy||!run.current||review!=null)return;
  const closed=()=>run.day&&run.day!==gameDateKey();
  const expired='This Daily has closed. Return to Dailies to play today’s picks.';
  if(closed()){document.querySelector('#run-error').textContent=expired;return;}
  const previous=run,key=pickKey(),round=run.answers.length;
  if(action==='pick'){
    if(!body.cardId)return;
    if(pickAttempt?.key!==key)pickAttempt={key,context:crypto.randomUUID().replaceAll('-','')};
    if(!pickAttempt.uncertain)pickAttempt.card=body.cardId;
  }else if(pickAttempt?.uncertain)return;
  const attempt=action==='pick'?pickAttempt:null;
  busy=true;
  clock.pause();const measurement=clock.sample();
  app().querySelectorAll('button:not(.run-zoom)').forEach(b=>b.disabled=true);
  let updated,message='',committed=false;
  try {
    if(!attempt?.uncertain){
      await Promise.race([viewPromise,new Promise(resolve=>setTimeout(resolve,1500))]);
      if(previous!==run||key!==pickKey())return;
      if(closed())message=expired;
      else try {
        updated=await api(`/v1/runs/${previous.id}/${action}`,{...body,...measurement,revision:previous.revision,round,puzzleId:previous.current.puzzle_id});
        committed=true;
      } catch(e) {
        message=e.message;
        if(attempt&&!attempt.failed){attempt.failed=true;delivered(attempt,'failed');}
      }
    }
    if(!committed&&!closed()){
      // A lost acknowledgement and an unsaved pick require different actions.
      // Check again is read-only, including after repeated failed reads.
      try {
        const saved=await api(`/v1/runs/${previous.id}`);
        if(saved.id===previous.id&&saved.revision>=previous.revision&&Array.isArray(saved.answers))updated=saved;
      } catch { /* Keep this choice until the server confirms its status. */ }
    }
    if(previous!==run||key!==pickKey())return;
    if(updated)run=updated;
    if(attempt){
      const answer=updated?.answers[round];
      committed=answer?.puzzle?.puzzle_id===previous.current.puzzle_id&&answer?.selectedId===attempt.card;
      if(committed)delivered(attempt,attempt.failed?'recovered':'saved');
      else if(!updated||key===pickKey()){
        attempt.uncertain=!updated;
        selection=attempt.card;
        message=closed()?expired:'';
      }else message='Your run changed elsewhere. Your latest picks are here.';
    }
    if(committed||key!==pickKey()){
      pickAttempt=null;
      review=attempt&&committed?round:null;
      savePendingReveal(review);selection=null;
      if(committed)message='';
    }
    if(committed&&action==='reroll')trackEvent('draft_run_rerolled',{type:body.type,round:round+1,daily:Boolean(run.day)});
  } finally {busy=false;}
  render({land:committed||previous.revision!==run.revision});
  if(message&&document.querySelector('#run-error'))document.querySelector('#run-error').textContent=message;
  reportFirstDaily();
  if(committed&&run.complete)document.dispatchEvent(new CustomEvent('pack1:result-completed',{detail:{id:`draft-run:${run.id}`,score:run.score,mode:'draft_run',set_id:run.environment,daily:Boolean(run.day)}}));
}
// Hidden until renderDailyResultCue confirms today's three Dailies are done.
function dailySetCompleteMarkup() {
  if(!run.day||run.day!==gameDateKey()||!run.complete||run.leaderboard_eligible||hasAccountSession()||flashback())return '';
  return `<aside class="run-daily-set-complete" data-daily-set-complete aria-labelledby="run-daily-set-complete-title" hidden>
    <span class="run-daily-set-complete-icon" aria-hidden="true"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="8"/><path d="m6.5 10.2 2.3 2.3 4.7-4.9"/></svg></span>
    <div><p class="eyebrow">Finished all 3 free dailies</p><h2 id="run-daily-set-complete-title">Keep practicing</h2><p>Sign in to play unlimited regular Draft Runs, save scores and join the leaderboard.</p></div>
    <button class="button primary" type="button">Sign in for unlimited runs</button>
  </aside>`;
}
// Sharing sits right under the score, compact enough on a phone that the
// next-Daily button stays on screen. No card names, so nothing is spoiled.
// After the third Daily of the day the same panel shares all three in one
// message; a text button switches back to sharing only this Daily.
function dailySharePanelMarkup() {
  const set=Boolean(dailySet)&&shareScope==='day';
  return `<section class="run-share-panel" data-share-scope="${set?'day':'run'}" aria-labelledby="run-share-title"><div class="run-share-copy"><h2 id="run-share-title">${set?(run.day===gameDateKey()?'Share today’s Dailies':'Share the completed Dailies'):'Share your result'}</h2><p>${set?'Share all three scores without spoiling the cards.':'Share your score without spoiling the cards. Friends can play a Daily for free.'}</p></div>
    <div class="run-share-actions"><button class="button primary" id="run-share" type="button">${set?'Share all 3':'Share result'}</button><button class="button secondary" id="run-copy-result" type="button">${set?'Copy all 3':'Copy result'}</button></div>
    ${dailySet?`<button class="text-button run-share-scope" id="run-share-scope" type="button">${set?'Share just this Daily':'Share all 3 Dailies'}</button>`:''}
    <div id="run-share-status" role="status"></div></section>`;
}
function bindSharePanel() {
  // Custom Practice runs can't be shared, so their result has no share buttons.
  const shareButton=document.querySelector('#run-share'),copyButton=document.querySelector('#run-copy-result');
  if(shareButton)shareButton.onclick=()=>shareResult();
  if(copyButton)copyButton.onclick=()=>shareResult({copy:true});
  const scope=document.querySelector('#run-share-scope');
  if(scope)scope.onclick=()=>{shareScope=shareScope==='day'?'run':'day';refreshSharePanel();document.querySelector('#run-share-scope')?.focus();};
}
// keepStatus carries a confirmation from a share that already happened.
function refreshSharePanel({keepStatus=false}={}) {
  const panel=document.querySelector('.run-share-panel');
  if(!panel)return;
  const previous=keepStatus?[...(panel.querySelector('#run-share-status')?.childNodes||[])]:[];
  panel.outerHTML=dailySharePanelMarkup();
  if(previous.length)document.querySelector('#run-share-status')?.append(...previous);
  bindSharePanel();
}
// Loads the other two Dailies only when today's status shows all three are
// finished. Any missing or failed read leaves the single-Daily share in place.
async function loadDailySet(resultId,status) {
  if(dailySetRunId===resultId&&dailySet)return;
  const current={...run,environment:run.environment||environment};
  const ids=dailySetRunIds(status?.daily_history,current);
  if(!ids)return;
  let others;
  try {others=await Promise.all(ids.map(id=>api(`/v1/runs/${encodeURIComponent(id)}`)));}
  catch {return;}
  if(run?.id!==resultId||!document.querySelector('.run-share-panel'))return;
  const set=dailySetShareRuns([current,...others]);
  if(!set)return;
  dailySet=set;dailySetRunId=resultId;shareScope='day';
  // Never swap the panel under a share that is already open.
  if(sharing)sharePanelStale=true;else refreshSharePanel({keepStatus:true});
}
function resultRepeatAction() {
  if(run.day||run.comparison?.kind==='creator')return {href:'./',label:'Back to Dailies'};
  if(run.practice_filters)return {href:'?game=draft-run&custom=1',label:'Change Filters for Another Run'};
  if(run.custom_set_ids?.length)return {href:'?game=draft-run&custom=1',label:'Choose Sets for Another Run'};
  return {href:gameUrl(),label:`Start Another ${title()}`};
}
// Update only time-sensitive elements. Leave the original review, share
// payload and focus intact, and never start a new run in the background.
let resultTimer;
function syncResultClock() {
  clearTimeout(resultTimer);
  const page=document.querySelector('.run-result-page');
  const root=page?.querySelector('[data-result-clock]');
  if(!run?.day||root?.dataset.resultId!=='draft-run:'+run.id)return;
  const now=new Date();
  let cue=root.querySelector('.post-game-daily-cue');
  if(run.day!==gameDateKey(now)){
    if(!cue){
      cue=document.createElement('p');
      cue.className='post-game-daily-cue';
      root.append(cue);
    }
    cue.textContent='This Daily has closed. Your result is still here to review.';
    page.querySelectorAll('[data-daily-set-complete]').forEach(node=>node.hidden=true);
    page.querySelectorAll('[data-daily-validation-confirmation],.run-ranking-state,[data-all-dailies]').forEach(node=>node.remove());
    if(!run.leaderboard_eligible)page.querySelector('#run-career')?.remove();
    if(!run.standing?.final)page.querySelector('.run-standing')?.remove();
    const action=page.querySelector('[data-next-daily-action]');
    action.href=gameUrl('daily=1');
    action.textContent='Play today’s Daily';
    const heading=page.querySelector('[data-share-scope="day"] #run-share-title');
    if(heading)heading.textContent='Share the completed Dailies';
    return;
  }
  if(cue)cue.textContent=dailyResetCue(now)+(cue.dataset.streak||'');
  const remaining=nextGameDateBoundary(now)-now;
  resultTimer=setTimeout(syncResultClock,remaining%60000||60000);
}
window.addEventListener('pageshow',syncResultClock);
window.addEventListener('focus',syncResultClock);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)syncResultClock();});

async function renderDailyResultCue(resultId) {
  if(!run?.day)return;
  const root=document.querySelector('[data-result-clock]');
  if(!root)return;
  syncResultClock();
  if(run.day!==gameDateKey())return;
  const status=await loadDailyStatus().catch(()=>null);
  if(!root.isConnected||run?.id!==resultId||!run.day)return;
  if(run.day!==gameDateKey()){syncResultClock();return;}
  const streak=Number(status?.daily_streak||0);
  const cue=document.createElement('p');
  cue.className='post-game-daily-cue';
  cue.dataset.streak=streak>=2&&status?.day===run.day?` · ${streak}-day streak`:'';
  root.append(cue);
  syncResultClock();
  // Only an authoritative, current-day history can turn the fallback home link
  // into a direct next Daily. Failed or delayed status leaves navigation safe.
  const next=nextUnfinishedDaily(status,{completedDay:run.day,completedEnvironment:run.environment});
  if(next) {
    const page=root.closest('.run-result-page');
    const primary=page?.querySelector('[data-next-daily-action]');
    if(primary) {
      primary.href=next.href;
      primary.textContent=next.label;
      page.querySelector('[data-all-dailies]')?.removeAttribute('hidden');
    }
  }
  // A guest sees the sign-in handoff only once today's authoritative history
  // shows all three Dailies, and never after the Pacific reset.
  const setComplete=root.closest('.run-result-page')?.querySelector('[data-daily-set-complete]');
  const allDone=completedAllDailies(status,{completedDay:run.day,completedEnvironment:run.environment});
  if(setComplete&&!hasAccountSession()&&allDone) {
    setComplete.hidden=false;
  }
  if(allDone)void loadDailySet(resultId,status);
}
function renderResult() {
  document.body.classList.remove('is-game');
  poolObserver?.disconnect();poolObserver=null;
  const matches=run.answers.filter(a=>a.historicalMatch).length;
  const repeat=resultRepeatAction();
  const creator=run.comparison?.kind==='creator'?run.comparison:null;
  const creatorOutcome=creator?.outcome;
  const creatorHeadline=creatorOutcome==='win'?`You beat ${creator.name}`:creatorOutcome==='tie'?`You tied ${creator.name}`:creatorOutcome==='loss'?`${creator.name} got you this time`:null;
  if(dailySetRunId!==run.id){dailySet=null;dailySetRunId=null;shareScope='run';}
  app().innerHTML=`<section class="run-result-page"><p class="eyebrow">${creator?'BEAT THE CREATOR · ':run.day?'Daily ':''}${title()} complete</p><h1>${creatorHeadline?esc(creatorHeadline):'How you did'}</h1><div class="run-final-score"><strong>${run.score}</strong><span>/100<br>${creator?`${Number(creator.creator_matches??0)}/${runLength()} creator picks matched · ${Number(creator.trophy_matches??matches)}/${runLength()} trophy picks matched`:`You matched ${matches} of ${runLength()} trophy picks`}</span></div>
    ${creator?`<p class="run-friend">You: <strong>${run.score}</strong> · ${esc(creator.name)}: <strong>${creator.score}</strong></p>`:''}
    ${run.day?`<aside class="post-game-progress" data-result-clock data-result-id="draft-run:${run.id}"></aside>`:''}
    <aside id="post-game-progress" class="post-game-progress" data-result-id="draft-run:${run.id}"></aside>
    ${run.standing?`<p class="run-standing">#${run.standing.rank} of ${run.standing.total} ${run.standing.final?esc(shareDate(run.day)):'today'}${run.standing.percentile?` · Top ${run.standing.percentile}%`:''}. ${run.standing.final?'Final result.':'The board closes at midnight Pacific.'}</p>`:''}
    ${dailyValidationConfirmation?`<div class="run-validation-success" role="status" data-daily-validation-confirmation><strong>${flashback()?'Score added to the Flashback leaderboard':"Score added to today's leaderboard"}</strong>${dailyValidationConfirmation.standing?`<span>#${dailyValidationConfirmation.standing.rank} of ${dailyValidationConfirmation.standing.total}${dailyValidationConfirmation.standing.percentile?` · Top ${dailyValidationConfirmation.standing.percentile}%`:''}</span>`:''}<a class="text-button" href="${boardUrl(run.environment)}">View leaderboard</a></div>`:''}
    ${run.day&&!flashback()?dailySharePanelMarkup():''}
    ${rankingStateMarkup(run)}
    ${run.day&&!run.leaderboard_eligible&&hasAccountSession()?`<button class="button secondary" id="run-career">${['username_taken','username_required','name_not_allowed'].includes(run.ranking_identity?.reason)?'Choose display name to add score':'Add score to leaderboard'}</button>`:''}
    ${dailySetCompleteMarkup()}
    ${run.comparison&&run.comparison.kind!=='creator'?`<p class="run-friend">${run.comparison.exact?`You: ${run.score} · ${esc(run.comparison.name)}: ${run.comparison.score}`:'You and your friend played different packs, so the scores aren’t directly comparable.'}</p>`:''}
    ${creator?.creator_post_run_note?`<blockquote class="run-friend"><strong>${esc(creator.name)} after the run:</strong> “${esc(creator.creator_post_run_note)}”</blockquote>`:''}
    <div class="run-result-actions"><a class="button primary" data-next-daily-action href="${repeat.href}">${repeat.label}</a>${run.day||run.practice_filters?'':'<button class="button secondary" id="run-share">Challenge a friend</button><button class="button secondary" id="run-copy-result" type="button">Copy result</button>'}<a class="button secondary" href="${boardUrl(run.environment)}">Leaderboard</a>${run.day&&!run.leaderboard_eligible&&hasAccountSession()?'':`<button class="button secondary" id="run-career">${run.day&&!run.leaderboard_eligible?(['username_taken','username_required','name_not_allowed'].includes(run.ranking_identity?.reason)?'Choose display name to add score':hasAccountSession()?'Add score to leaderboard':'Sign in to add score'):'View your stats'}</button>`}</div>
    ${run.day?'<p data-all-dailies hidden><a class="text-button" href="./">All Dailies</a></p>':''}
    ${run.day&&!flashback()&&!run.comparison&&!run.creator_challenge_id&&!creator?`<div class="sponsor-result" data-sponsor-run="${esc(run.id)}" data-sponsor-slot="daily_result:${esc(run.environment)}" hidden></div>`:''}
    <h2>Your ${runLength()} picks</h2><ol class="run-review-list">${run.answers.map((a,i)=>{const {cards,trophy}=reviewCards(a);return `<li><button data-review="${i}"><span>${i+1}</span>${cards}<div><strong><span data-set-name="${esc(a.puzzle.set_id)}">${esc(setName(a.puzzle.set_id))}</span> · Pick ${a.pickNumber}</strong><small>${esc(a.selectedName)}${a.historicalMatch?' · Trophy match':trophy?` · Trophy pick: ${esc(trophy.name)}`:''}</small></div><b>${a.score}</b></button></li>`;}).join('')}</ol>
    <p class="run-note">Your final score is the average of your ${runLength()} picks. Match the trophy drafter for 100 points. Other picks earn up to 95 points, depending on how strongly the model supports them relative to its top pick.</p>${run.day?'':'<div id="run-share-status" role="status"></div>'}<p id="run-error" role="alert"></p></section>`;
  app().querySelectorAll('[data-review]').forEach(b=>b.onclick=()=>{review=Number(b.dataset.review);render({land:true});});
  bindSharePanel();
  async function addScore(source) {
    const id=run.id;
    const growth=await import('./growth.mjs?v=51');
    if(run?.id!==id||run.day!==gameDateKey()){syncResultClock();return;}
    return growth.renderAccount({validateDailyRunId:id,source});
  }
  document.querySelector('#run-career').onclick=()=>run.day&&!run.leaderboard_eligible
    ?addScore('daily_result'):document.querySelector('#account-nav')?.click();
  const setCompleteSignIn=document.querySelector('[data-daily-set-complete] button');
  if(setCompleteSignIn)setCompleteSignIn.onclick=()=>addScore('daily_set_complete');
  if(run.day)void renderDailyResultCue(run.id);
  document.dispatchEvent(new CustomEvent('pack1:result-visible',{detail:{id:`draft-run:${run.id}`,score:run.score,mode:'draft_run',set_id:run.environment,daily:Boolean(run.day)}}));
}
export async function returnToValidatedDaily(runId,{standing=null,confirmed=true}={}) {
  styles();
  await loadSetNames();
  if(!confirmed||!run||run.id!==runId||!run.complete)run=await api(`/v1/runs/${runId}`);
  if(!run?.day||!run?.complete)throw new Error('Couldn’t load your Daily result.');
  environment=run.environment||environment;
  selection=null;review=null;savePendingReveal(null);
  if(confirmed)run.leaderboard_eligible=true;
  run.standing=confirmed?(standing||null):(run.standing||null);
  dailyValidationConfirmation=confirmed?{standing:standing||null}:null;
  renderResult();
  window.scrollTo({top:0,behavior:'instant'});
}

async function shareResult({copy=false}={}) {
  const buttons=[...document.querySelectorAll('#run-share,#run-copy-result')];
  buttons.forEach(button=>{button.disabled=true;});
  sharing=true;
  const status=document.querySelector('#run-share-status');
  status.replaceChildren();
  try {
    const share=run.day?null:await api(`/v1/runs/${run.id}/share`,{});
    if(share?.creator&&!share.url)throw new Error('Couldn’t check this share link. Try sharing again.');
    if(!run.day&&!share?.creator) {
      if(!/^[a-f0-9]{24}$/.test(String(share?.id||'')))throw new Error('Couldn’t check this share link. Try sharing again.');
      try {
        const verified=await publicApi('/v1/shared-runs/'+encodeURIComponent(share.id));
        if(verified?.id!==share.id)throw new Error('Share identity mismatch.');
      } catch {
        throw new Error('Couldn’t check this share link. Try sharing again.');
      }
    }
    // The whole day shares the regular Daily's link; recipients open their own.
    const daySet=run.day&&shareScope==='day'&&dailySetRunId===run.id?dailySet:null;
    const originSet=run.environment||environment;
    const shareContext=run.day?{
      context:daySet?'daily_set':'daily_result',set:originSet,
      destination_set:daySet?'mixed':originSet,share_scope:daySet?'all_three':'single',
    }:{};
    const url=daySet
      ? dailyShareUrl({day:run.day,environment:'mixed'},location.origin)
      : run.day
      ? dailyShareUrl({...run,environment:run.environment||environment},location.origin)
      : share?.creator&&share.url
        ? new URL(share.url,location.origin).toString()
        : new URL(sharedRunAppPath(share.id),location.origin).toString();
    trackEvent('share_click',{surface:'draft_run_result',method:copy?'copy_button':'native',...shareContext});
    const payload=`${daySet?dailySetShareText(daySet):draftRunShareText(run)}\n${url}`;
    const showCopyFallback=()=>{
      status.textContent='Couldn’t copy your result. Copy it below.';
      const field=document.createElement('textarea');
      field.className='run-copy-fallback';
      field.readOnly=true;
      field.rows=6;
      field.value=payload;
      field.setAttribute('aria-label',daySet?'All three results with colored squares and link':'Complete result with colored squares and link');
      status.append(field);
      field.focus();
      field.select();
    };
    if(copy) {
      try {
        if(!navigator.clipboard?.writeText)throw new Error('Clipboard unavailable');
        await navigator.clipboard.writeText(payload);
        status.textContent=daySet?'Copied all three scores, squares, and the link. Paste it wherever you want to share.':'Copied your score, squares, and link. Paste it wherever you want to share.';
        document.dispatchEvent(new CustomEvent('pack1:share-completed',{detail:{method:'copy_button',context:daySet?'daily_set_result':'draft_run_result',challenge:false}}));
        trackEvent(run.day?'daily_result_shared':'shared_run_shared',{mode:'draft_run',method:'copy_button',...shareContext});
      } catch {
        showCopyFallback();
      }
      return;
    }
    const result=daySet?await shareDailySet(daySet,url):await shareDraftRunCard(run,url);
    if(result.failed) showCopyFallback();
    else if(!result.cancelled) {status.textContent=result.method==='copy_fallback'?(daySet?'All three results and the link copied.':'Result and run link copied.'):'';trackEvent(run.day?'daily_result_shared':'shared_run_shared',{mode:'draft_run',method:result.method,...shareContext});}
  } catch(e) {status.textContent=e.message;}
  finally {
    buttons.forEach(button=>{button.disabled=false;});
    sharing=false;
    if(sharePanelStale){sharePanelStale=false;refreshSharePanel({keepStatus:true});}
  }
}
async function showBoard(period='daily') {
  period=canonicalBoardPeriod(period);
  app().innerHTML='<section class="message-card"><h1>Loading leaderboard…</h1></section>';
  const [data,access]=await Promise.all([
    api(`/v1/leaderboard?period=${encodeURIComponent(period)}&environment=${environment}`,undefined,false),
    loadDailyStatus().catch(()=>null),
  ]);
  period=canonicalBoardPeriod(data.period||period);
  document.body.classList.remove('is-game');
  const claimed=Boolean(access?.player?.claimed),capabilities=access?.capabilities||[];
  const customPractice=claimed&&capabilities.includes('custom_corpus');
  const cubePractice=claimed&&capabilities.includes('unlimited_cube_practice');
  const eventBoard=environment==='flashback';
  const event=data.flashback;
  const practiceAction=eventBoard?'':environment==='latest'
    ? (customPractice?'<a class="button secondary" href="?game=draft-run&custom=1">Choose sets for practice</a>':'<a class="button secondary" href="?game=draft-run">Practice</a>')
    : cube()
      ? (cubePractice?`<a class="button secondary" href="${gameUrl()}">Practice</a>`:'<a class="button secondary" href="?game=draft-run">Practice</a>')
      : `<a class="button secondary" href="${gameUrl()}">Practice</a>`;
  const seasonContext=period==='season'&&data.season
    ? `<p class="run-board-season">${esc(data.season.name)} Season · ${esc(seasonDate(data.season.start_date))}–${data.season.end_date?esc(seasonDate(data.season.end_date)):'present'}</p>`
    : '';
  const seasonRating=period==='season'&&Boolean(data.scoring);
  const empty=eventBoard&&!event
    ? '<p class="run-empty">There’s no Flashback Draft today.</p>'
    : period==='season'&&!data.season
    ? '<p class="run-empty">Season standings aren\'t available yet.</p>'
    : `<p class="run-empty">No scores yet.</p>`;
  const description=eventBoard
    ? event?`<p class="run-board-season">${esc(seasonDate(event.start))} – ${esc(seasonDate(event.end))} · Pacific time</p>
      <p>Your best three Daily scores during this Flashback count toward your ranking. If you’ve played fewer than three, the missing scores count as zero.</p>`:''
    : `<nav class="run-board-periods" aria-label="Leaderboard period">${[['daily','Today'],['week','This week'],['season','This season']].map(([id,name])=>`<a class="${period===id?'active':''}" href="${gameUrl('board='+id)}">${name}</a>`).join('')}</nav>${seasonContext}<p>${seasonRating?'Every Daily score counts toward your season rating. The more Dailies you play, the smaller the deduction from your average. Skipping a day doesn’t lower your rating.':period==='daily'?'First attempts only. Everyone gets the same packs.':period==='week'?'Your best three Daily scores this week count toward your ranking. If you’ve played fewer than three, the missing scores count as zero.':`Average of your best ${data.best_of||10} Daily scores this season. If you’ve played fewer than ${data.best_of||10}, the missing scores count as zero.`}</p>`;
  app().innerHTML=`<section class="run-board"><p class="eyebrow">Leaderboards</p><h1>${eventBoard?esc(event?.title||'Flashback Draft'):environment==='latest'?'Latest Set':cube()?'Cube':'Draft Run'}</h1><div data-sponsor-slot="leaderboard" class="sponsor-board" hidden></div><nav class="run-board-games" aria-label="Leaderboard game"><a class="${environment==='mixed'?'active':''}" href="${boardUrl('mixed',period)}">Draft Run</a><a class="${environment==='latest'?'active':''}" href="${boardUrl('latest',period)}">Latest Set</a><a class="${cube()?'active':''}" href="${boardUrl('powered-cube',period)}">Cube</a>${event||eventBoard?`<a class="${eventBoard?'active':''}" href="${boardUrl('flashback')}">Flashback</a>`:''}</nav>
    ${description}
    ${data.rows.length?`<ol>${data.rows.map(r=>`<li><b>${r.rank}</b><span><span class="run-board-player">${r.profile_key?`<a href="?profile=${esc(r.profile_key)}">${esc(r.display_name)}</a>`:`<span>${esc(r.display_name)}</span>`}${achievementMark(r.showcase_achievement,{compact:true})}</span>${seasonRating?`<small class="run-board-average">Avg ${Number(r.average_score).toFixed(1)}</small>`:''}</span><small>${r.days} ${r.days===1?'day':'days'}</small><strong>${seasonRating?`<small>Rating</small>${Number(r.rating).toFixed(1)}`:r.score}</strong></li>`).join('')}</ol>`:empty}${eventBoard&&!event?'':`<div class="run-board-actions"><a class="button primary" href="${gameUrl('daily=1')}">Play today’s ${title()}</a>${practiceAction}</div>`}</section>`;
  trackEvent('leaderboard_view',{mode:'draft_run',set_id:environment,period,season_id:data.season?.id,season_set_id:data.season?.set_id});
}
async function launch(options={}) {
  app().innerHTML='<section class="message-card"><h1>Loading packs…</h1></section>';
  const entrySource=!options.id&&options.daily===true&&window.PACK1_ENTRY_SOURCE==='result_share'?'result_share':null;
  run=options.id?await api(`/v1/runs/${options.id}`):await api('/v1/runs',{daily:options.daily===true,challenge:options.challenge,creatorChallenge:options.creatorChallenge,environment,setIds:options.setIds,...(options.filters?{filters:options.filters}:{}),...(entrySource?{source:entrySource}:{})});
  if(entrySource)delete window.PACK1_ENTRY_SOURCE;
  sharedDay=entrySource&&/^\d{4}-\d{2}-\d{2}$/.test(String(window.PACK1_SHARED_DAY||''))?window.PACK1_SHARED_DAY:null;
  delete window.PACK1_SHARED_DAY;
  if(sharedDay&&run.day&&sharedDay<run.day)trackEvent('daily_share_notice',{kind:'earlier_day',set:run.environment});
  environment=run.environment||environment;
  const url=new URL(location.href);if(environment!=='mixed')url.searchParams.set('set',environment);else url.searchParams.delete('set');url.searchParams.delete('challenge');url.searchParams.delete('shared');url.searchParams.delete('creator');url.searchParams.delete('custom');url.searchParams.set('run',run.id);history.replaceState({},'',url);
  pickAttempt=null;selection=null;pendingReveal=restorePendingReveal();review=pendingReveal;render();reportFirstDaily();
}
// Raw exception text ("Failed to fetch") is developer output, not an
// explanation. Say what happened, and offer the action that actually retries
// the thing that failed.
function failureMessage(error) {
  const raw=String(error?.message||'');
  if(/fetch|network|load failed|connection/i.test(raw)) return 'Couldn’t reach Pack One’s servers. This is usually a brief hiccup or a dropped connection.';
  if(/^5\d\d|server|unavailable|temporarily/i.test(raw)) return 'Pack One’s servers are busy right now. Give it a moment and try again.';
  return 'Something went wrong loading this page.';
}

function renderLoadFailure(error,isBoard) {
  if(error.capability||error.status===401){
    const premium=['custom_corpus','unlimited_cube_practice'].includes(error.capability);
    const signedIn=hasAccountSession();
    const friendSignIn=!signedIn&&sharedRunInvitationId(location.href);
    app().innerHTML=`<section class="message-card"><h1>${premium?'Elite practice':signedIn?'Practice access':'Keep drafting with a free account'}</h1><p>${esc(error.message)}</p>${premium?'<p>Elite membership includes custom sets and unlimited Cube practice.</p>':''}<div class="button-row">${premium&&!friendSignIn?'<button class="button primary" id="practice-membership">'+(signedIn?'Become Elite':'Sign in to become Elite')+'</button>':''}${friendSignIn||!premium&&!signedIn?'<button class="button primary" id="practice-account">'+(friendSignIn?'Sign in to play this run':'Sign in or create an account')+'</button>':''}<a class="button secondary" href="./">Back to Dailies</a></div></section>`;
    document.querySelector('#practice-membership')?.addEventListener('click',async()=>{(await import('./growth.mjs?v=51')).beginEliteUpgrade({source:'practice_gate'});});
    document.querySelector('#practice-account')?.addEventListener('click',async()=>{(await import('./growth.mjs?v=51')).renderAccount({sharedRunId:sharedRunInvitationId(location.href),source:'practice_gate'});});return;
  }
  const params=new URLSearchParams(location.search);
  if(!params.has('run')&&(params.has('shared')||params.has('challenge'))&&[400,404,410].includes(error.status)) {
    const invalid=error.status===400;
    app().innerHTML=`<section class="message-card"><h1>${invalid?'This challenge link is invalid.':'This challenge is no longer available.'}</h1><p>${invalid?'Check that you copied the full link, or ask your friend to send it again.':'Ask your friend for a new challenge link. You can still play today’s Daily Runs.'}</p><a class="button primary" href="./">Back to Dailies</a></section>`;
    return;
  }
  console.warn('Draft Run page failed to load',error?.message);
  const retry=`<button class="button primary" type="button" data-run-retry="1">Try again</button>`;
  const secondary=isBoard
    ? `<a class="button secondary" href="${gameUrl('daily=1')}">Play today’s ${title()}</a>`
    : `<a class="button secondary" href="${gameUrl()}">Start a fresh run</a>`;
  app().innerHTML=`<section class="message-card"><h1>${isBoard?'Couldn’t load the leaderboard.':'Couldn’t start that run.'}</h1><p>${esc(failureMessage(error))}</p><div class="button-row">${retry}${secondary}</div><p><a class="text-button" href="./">Back home</a></p></section>`;
  app().querySelector('[data-run-retry]').onclick=()=>location.reload();
}

export async function installDraftRunPage() {
  styles();void loadSetNames().then(()=>{if(run&&app().querySelector('.draft-run-page'))render();for(const name of app().querySelectorAll('.run-review-list [data-set-name]'))name.textContent=setName(name.dataset.setName);});document.querySelector('#brand-home').onclick=()=>location.href='./';
  document.querySelector('#daily-nav').onclick=()=>location.href=gameUrl('daily=1');
  const leaderboardNav=document.querySelector('#leaderboard-nav');
  if(leaderboardNav)leaderboardNav.onclick=()=>location.href=flashback()?boardUrl('flashback'):gameUrl('board=daily');
  const params=new URLSearchParams(location.search);
  try {
    if(params.has('board')) {const period=environment==='flashback'?'flashback':canonicalBoardPeriod(params.get('board'));if(period!==params.get('board')){const url=new URL(location.href);url.searchParams.set('board',period);history.replaceState({},'',url);}await showBoard(period);return;}
    if(params.has('custom')&&!params.has('run')){await customPractice();return;}
    if(params.has('creator')&&!params.has('run')) {
      const info=await api('/v1/creator-challenges/'+encodeURIComponent(params.get('creator')),undefined,false);
      environment=info.environment||'mixed';
      const sourceContext=info.source_type==='daily'&&info.source_day
        ? `Originally played as the ${esc(new Date(info.source_day+'T12:00:00Z').toLocaleDateString(undefined,{month:'long',day:'numeric',year:'numeric'}))} ${esc(title())} Daily.`
        : '';
      app().innerHTML=`<section class="run-invite"><p class="eyebrow">BEAT THE CREATOR</p><h1>${esc(info.headline||('Can you beat '+info.creator_name+'?'))}</h1><p>${esc(info.creator_name)} scored <strong>${Number(info.score)}/100</strong> on these ${Number(info.run_length)} picks from trophy drafts.</p><p>You’ll see the same packs and earlier picks.</p>${sourceContext?`<p>${sourceContext}</p>`:''}<button class="button primary" id="accept-run-challenge">Play ${esc(info.creator_name)}’s Run</button><p>Playing this won't use up your Daily attempt or put a score on its leaderboard.</p><p id="run-error" role="alert"></p></section>`;
      trackEvent('challenge_open',{mode:'draft_run',kind:'creator',creator_challenge_id:info.id,source_type:info.source_type});
      document.querySelector('#accept-run-challenge').onclick=async()=>{try{trackEvent('challenge_start',{mode:'draft_run',kind:'creator',creator_challenge_id:info.id});await launch({creatorChallenge:info.id});}catch(e){console.warn('Creator challenge failed to start',e?.message);renderLoadFailure(e,false);}};
    } else if((params.has('shared')||params.has('challenge'))&&!params.has('run')) {
      const info=await api('/v1/shared-runs/'+encodeURIComponent(params.get('shared')||params.get('challenge')),undefined,false);
      environment=info.environment||'mixed';
      app().innerHTML=`<section class="run-invite"><p class="eyebrow">A friend’s ${title()}</p><h1>Can you beat their score?</h1><p>${esc(info.name)} sent you ${draftRunLength(info)} picks from trophy drafts. You’ll see the same packs and earlier picks.</p><button class="button primary" id="accept-run-challenge">Play this run</button><p>This shared run is free to play. No account or Elite membership required.</p>${info.scores?.length?`<ul class="run-shared-scores">${info.scores.map(s=>`<li>${esc(s.name)} <strong>${Number(s.score)}/100</strong></li>`).join('')}</ul>`:''}<p id="run-error" role="alert"></p></section>`;
      trackEvent('challenge_open',{mode:'draft_run',kind:'stored'});
      document.querySelector('#accept-run-challenge').onclick=async()=>{try{trackEvent('challenge_start',{mode:'draft_run'});await launch({challenge:info.id});}catch(e){console.warn('Draft Run challenge failed to start',e?.message);renderLoadFailure(e,false);}};
    } else await launch({id:params.get('run'),daily:params.has('daily')});
  } catch(e) {renderLoadFailure(e,params.has('board'));}
}

async function customPractice() {
  const {sets,filters_ready}=await api('/v1/practice-sets');
  renderCustomPractice(app(),{sets,filtersReady:filters_ready!==false,api,start:async({setIds,filters})=>{environment='mixed';try{await launch({setIds,filters});}catch(e){if([400,409,503].includes(e?.status))throw e;renderLoadFailure(e,false);}}});
}
