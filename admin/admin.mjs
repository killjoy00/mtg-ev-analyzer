import {preferredPeriod,rememberPeriod,calibrationMarkup} from './analytics-reports.mjs?v=1';
import {renderPatreonPublishing} from './patreon-publishing.mjs?v=20261211-admin-redesign';
import {renderPlayers} from './players.mjs?v=20261214-flashback';
import {renderGrowth} from './growth.mjs?v=20261214-flashback';
import {renderPublishing} from './publishing.mjs?v=20261211-analytics';
import {renderOverview,adminArea,ADMIN_AREAS} from './overview.mjs?v=20261214-flashback';
import {renderCorpus} from './corpus.mjs?v=20261214-flashback';
import {renderUsers} from './users.mjs?v=20261207-custom-practice';
import {renderAdminTeam} from './team.mjs?v=20261122-copy';
import {renderSponsorships} from './sponsorships.mjs?v=20261214-flashback';
import {renderCampaignLinks} from './campaign-links.mjs?v=20261122-copy';
import {renderPlayerReports} from './player-reports.mjs?v=20261122-copy';
import {renderFlashbackAdmin} from './flashback.mjs?v=20261214-corpus';
import {ADMIN_API_VERSION} from '../admin-api-contract.mjs';
import {accountCsrfToken,firstPartyAuthEnabled,getAuthSession,storedAccountToken,signOutAccount} from '../growth-api.mjs';
import {sanitizeAdminDestination} from './admin-return.mjs';
import {missingViewCoverageText} from './insights-coverage.mjs';
const root=document.querySelector('#admin');
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const fmt=x=>x==null?'N/A':Number(x).toLocaleString(undefined,{maximumFractionDigits:1});
const pct=x=>x==null?'N/A':`${fmt(x)}%`;
const draftBase=window.PACK1_API.draftRunUrl;
const growthBase=window.PACK1_API.growthUrl;
let report,params=new URLSearchParams(location.search),deferredLoad=0,adminContractVerified=false,adminRelease=null,switching=false;
params.delete('area');params.delete('days');
// Keep the first Insights load bounded to recent activity. Longer date ranges
// remain available through the visible date filters and deep links.
function defaultInsightsRange() {
  if(adminArea(location.search)!=='insights'||params.has('from')||params.has('to'))return;
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{
    timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit',
  }).formatToParts(new Date()).filter(part=>['year','month','day'].includes(part.type)).map(part=>[part.type,part.value]));
  const to=`${parts.year}-${parts.month}-${parts.day}`;
  const date=new Date(to+'T12:00:00Z');
  date.setUTCDate(date.getUTCDate()-6);
  const preferred=preferredPeriod(7);if(preferred!==7)date.setUTCDate(date.getUTCDate()-(preferred-7));
  params.set('from',date.toISOString().slice(0,10));
  params.set('to',to);
}
defaultInsightsRange();
const INVITE_STORAGE='pack1-pending-admin-invite-v2';
const INVITE_TTL_MS=15*60*1000;
function pendingInvitation(){
  try{const saved=JSON.parse(sessionStorage.getItem(INVITE_STORAGE)||'null');
    if(saved&&Date.now()>=saved.at&&Date.now()-saved.at<INVITE_TTL_MS&&/^[A-Za-z0-9_-]{43}$/.test(saved.token))return saved.token;
  }catch{}
  sessionStorage.removeItem(INVITE_STORAGE);return null;
}
const invitationHash=new URLSearchParams(location.hash.slice(1));
if(invitationHash.has('invite')){
  const token=invitationHash.get('invite');
  if(/^[A-Za-z0-9_-]{43}$/.test(token))sessionStorage.setItem(INVITE_STORAGE,JSON.stringify({token,at:Date.now()}));
  history.replaceState({},'',location.pathname+location.search);
}
const areaNavigation=document.querySelector('#admin-area-nav');
const primaryNavigation=document.querySelector('#admin-primary-nav');
function setAuthorized(authorized,role='admin',sponsorships=false){
  areaNavigation.hidden=!authorized;
  primaryNavigation.hidden=!authorized;
  const area=adminArea(location.search);
  document.querySelector('#admin-overview-link').hidden=!authorized||area==='overview';
  document.querySelector('#admin-section-label').textContent=authorized?(ADMIN_AREAS[area]||'Admin home'):'';
  if(authorized) {
    const items=[['overview','Overview'],['players','Players & Retention'],['growth','Marketing & Growth'],
      ['insights','Puzzle Performance'],['publishing','Publishing'],
      ['corpus','Sets & Data'],...(role==='owner'&&sponsorships?[['sponsorships','Sponsorships']]:[]),...(role==='owner'?[['team','Settings']]:[])];
    primaryNavigation.innerHTML=items.map(([key,name])=>
      '<a href="'+(key==='overview'?'./':'?area='+key)+'"'+((area===key||(key==='publishing'&&['patreon','creator-challenges'].includes(area))||(key==='growth'&&area==='campaign-links')||(key==='corpus'&&area==='flashback'))?' aria-current="page"':'')+'>'+esc(name)+'</a>'
    ).join('');
  } else primaryNavigation.replaceChildren();
}
async function requestAt(base,path,body,method=body?'POST':'GET') {
  const headers={'content-type':'application/json'};
  if(firstPartyAuthEnabled()){const csrf=accountCsrfToken();if(!['GET','HEAD'].includes(method)&&csrf)headers['x-pack1-csrf']=csrf;}
  else headers['x-pack1-auth-session']=storedAccountToken()||'';
  try {
    const r=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),credentials:firstPartyAuthEnabled()?'include':'omit',cache:'no-store',signal:AbortSignal.timeout(45000)});
    const d=await r.json();if(!r.ok)throw Object.assign(Error(d.error||'Report unavailable.'),{status:r.status,code:d.code||null,data:d});return d;
  } catch(error){if(error?.name==='TimeoutError'||error?.name==='AbortError')throw Object.assign(Error('This admin request exceeded the 45-second load limit.'),{status:0,code:'admin_timeout'});throw error;}
}
const request=(path,body,method)=>requestAt(draftBase,path,body,method);
const growthRequest=(path,body,method)=>requestAt(growthBase,path,body,method);
async function verifyAdminContract() {
  if(adminContractVerified)return;
  let response,data;
  try {
    response=await fetch(draftBase+'/health?quick=1',{credentials:firstPartyAuthEnabled()?'include':'omit',cache:'no-store',signal:AbortSignal.timeout(15000)});
    data=await response.json();
  } catch(error) {
    if(error?.name==='TimeoutError'||error?.name==='AbortError')throw Object.assign(Error('The admin API compatibility check timed out. Refresh and try again.'),{status:0,code:'admin_contract_timeout'});
    throw error;
  }
  const backendVersion=Number(data?.admin_api_version),gatewayVersion=Number(response.headers.get('x-pack1-admin-api-version'));
  const gatewayMatches=!firstPartyAuthEnabled()||gatewayVersion===ADMIN_API_VERSION;
  if(!response.ok||backendVersion!==ADMIN_API_VERSION||!gatewayMatches)throw Object.assign(
    Error('Pack One administration is updating. The admin page, gateway, and backend are on different releases; refresh after deployment completes.'),
    {status:503,code:'admin_release_mismatch',data:{required:ADMIN_API_VERSION,backend:backendVersion||null,gateway:gatewayVersion||null}}
  );
  adminContractVerified=true;
  adminRelease={frontendVersion:ADMIN_API_VERSION,backendVersion,gatewayVersion,releaseCommit:data?.release_commit||null};
}
// The admin shell only needs the account cookie. Do not block it on the
// unrelated guest-player session and legacy migration calls in getAuthSession().
async function adminAccountSession() {
  if(!firstPartyAuthEnabled())return getAuthSession();
  try {
    const response=await fetch(growthBase+'/v1/account/session',{
      credentials:'include',cache:'no-store',signal:AbortSignal.timeout(12000),
    });
    const data=await response.json().catch(()=>({}));
    if(response.status===401||response.status===403)return null;
    if(!response.ok)throw Object.assign(Error(data.error||'Could not verify your Pack One account.'),{
      status:response.status,code:data.code||null,
    });
    return data?.user?data:null;
  } catch(error) {
    if(error?.name==='TimeoutError'||error?.name==='AbortError')
      throw Object.assign(Error('The account check took too long. Please retry.'),{status:0,code:'admin_session_timeout'});
    throw error;
  }
}
function showLoading(title,detail='') {
  root.innerHTML=`<section class="admin-loading" role="status"><h1>${esc(title)}</h1>${detail?`<p class="muted">${esc(detail)}</p>`:''}</section>`;
}
const reportQuery=f=>new URLSearchParams({from:f.start,to:f.end,environment:f.environment,type:f.type,set:f.set,version:f.version,difficulty:f.band,difficulty_version:f.difficulty_version||'all',pick:f.pick}).toString();
function signInHref(){
  const destination=sanitizeAdminDestination(location.pathname+location.search,location.origin)||'/admin/';
  return '/?account=signin&admin_return='+encodeURIComponent(destination);
}
function login(message='') {
  setAuthorized(false);
  root.innerHTML=`<section class="login"><h1>Pack One administration</h1><p>Sign in using your existing Pack One account. Administrator access is checked after sign-in.</p><p><a class="admin-primary-link" href="${esc(signInHref())}">Sign in with Pack One</a></p>${message?`<p class="error" role="alert">${esc(message)}</p>`:''}<a href="/">Back to Pack One</a></section>`;
}
function denied(account,message='This account does not have administrator access.'){

  setAuthorized(false);
  root.innerHTML=`<section class="login"><h1>Administrator access required</h1><p>${esc(message)}</p><p class="muted">Signed in as ${esc(account?.email||'your current account')}.</p><button id="admin-switch" type="button">Switch account</button> <a href="/">Back to Pack One</a></section>`;
  document.querySelector('#admin-switch').onclick=()=>void switchAccount();
}
function unavailable(error,authorized=false){
  if(!authorized)setAuthorized(false);
  const message=error?.message||'Administration is temporarily unavailable.';
  root.innerHTML=`<section class="login"><h1>Administration unavailable</h1><p class="error" role="alert">${esc(message)}</p><button type="button" id="retry">Retry</button> <a href="/">Back to Pack One</a></section>`;
  document.querySelector('#retry').onclick=()=>void load();
}
async function switchAccount(){
  if(switching)return;
  switching=true;++deferredLoad;adminContractVerified=false;setAuthorized(false);
  root.innerHTML='<section class="login"><h1>Signing out…</h1></section>';
  try {await signOutAccount();login();}
  catch {root.innerHTML='<section class="login"><h1>Could not sign out</h1><p role="alert">Please try again.</p><button type="button" id="admin-retry-signout">Retry sign-out</button> <a href="/">Back to Pack One</a></section>';document.querySelector('#admin-retry-signout').onclick=()=>void switchAccount();}
  finally{switching=false;}
}
function showInvitationPrompt(user,token,loadId){
  // Merely opening the URL, signing in or reloading never redeems a token.
  // This gate is intentionally before /v1/admin/access, so non-Admins can consent.
  setAuthorized(false);
  root.innerHTML=`<section class="login">
    <h1>Administrator invitation</h1>
    <p>Accepting gives this Pack One account administrator access. Only accept an invitation intended for you.</p>
    <p>Signed in as <strong id="admin-invite-account">${esc(user?.email||'Unknown account')}</strong>.</p>
    <p class="muted">The invited email must match your verified account email.</p>
    <div class="actions">
      <button type="button" id="accept-admin-invite">Accept admin invitation</button>
      <button type="button" class="secondary" id="cancel-admin-invite">Cancel</button>
      <button type="button" class="secondary" id="switch-admin-invite">Switch account</button>
    </div>
    <p id="admin-invite-status" role="status" aria-live="polite"></p>
  </section>`;
  const accept=root.querySelector('#accept-admin-invite');
  const cancel=root.querySelector('#cancel-admin-invite');
  const switchButton=root.querySelector('#switch-admin-invite');
  const status=root.querySelector('#admin-invite-status');
  const buttons=[accept,cancel,switchButton];
  accept.onclick=async()=>{
    if(loadId!==deferredLoad||accept.disabled)return;
    buttons.forEach(button=>button.disabled=true);
    status.textContent='Accepting invitation…';
    try{
      await request('/v1/admin/invitations/accept',{token});
      if(loadId!==deferredLoad)return;
      sessionStorage.removeItem(INVITE_STORAGE);
      await load();
    }catch(error){
      if(loadId!==deferredLoad)return;
      // Keep a mismatched-email or transiently failed invitation usable
      // after an account switch; an invalid/used token can no longer work.
      if(error?.code==='ADMIN_INVITATION_INVALID'||error?.code==='ALREADY_ADMIN')
        sessionStorage.removeItem(INVITE_STORAGE);
      status.textContent=error?.message||'Invitation could not be accepted.';
      buttons.forEach(button=>button.disabled=false);
    }
  };
  cancel.onclick=()=>{
    if(loadId!==deferredLoad)return;
    sessionStorage.removeItem(INVITE_STORAGE);
    location.assign('/');
  };
  switchButton.onclick=()=>{if(loadId===deferredLoad)void switchAccount();};
}
function options(values,current){return values.map(([v,label])=>`<option value="${esc(v)}" ${v===current?'selected':''}>${esc(label)}</option>`).join('');}
// Show the same four support ranges even when a narrow filter has no answers
// in a range. Historical below-floor/unrated observations remain visible too.
const TROPHY_SUPPORT_BRACKETS=['20–39','40–59','60–79','80–100'];
function supportBracketRows(rows){
  if(!rows.length)return [];
  const byLabel=new Map(rows.map(row=>[row.label,row]));
  const missing=label=>({label,answers:0,exposures:0,rerolls:0,likely_abandoned:0,mature_exposures:0,timed_answers:0});
  return [
    ...rows.filter(row=>row.label==='Below 20'),
    ...TROPHY_SUPPORT_BRACKETS.map(label=>byLabel.get(label)||missing(label)),
    ...rows.filter(row=>row.label!=='Below 20'&&!TROPHY_SUPPORT_BRACKETS.includes(row.label)).sort((a,b)=>a.label.localeCompare(b.label)),
  ];
}
const difficultyVersionName=v=>({'player-practice-v1':'Player-calibrated Practice','gameplay-risk-v1':'Earlier V7 ratings','support-ratio-v1':'Support-ratio ratings',legacy:'Legacy ratings'})[v]||'Unknown rating';
function difficultyBreakdown(rows){
 const bands=['easy','medium','hard','unrated'];
 return [...rows].sort((a,b)=>String(a.difficulty_version||'').localeCompare(String(b.difficulty_version||''))||bands.indexOf(a.label)-bands.indexOf(b.label))
  .map(r=>({...r,label:r.difficulty_version?difficultyVersionName(r.difficulty_version)+' / '+r.label:r.label}));
}
function table(rows,label) {
  return `<div class="scroll"><table><thead><tr><th>${label}</th><th>Answers</th><th>Trophy match</th><th>Avg. grade</th><th>Avg. alternative</th><th>Median time</th><th>Rerolls / views</th><th>Likely left / mature views</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(r.label)}${Number(r.answers)<30?' · early':''}</td><td>${fmt(r.answers)}</td><td>${pct(r.trophy_match_pct)}<div class="bar"><i style="width:${Math.max(0,Math.min(100,Number(r.trophy_match_pct)||0))}%"></i></div></td><td>${fmt(r.average_score)}</td><td>${fmt(r.average_partial_credit)}</td><td>${r.median_seconds==null?'N/A':fmt(r.median_seconds)+'s'} <small>n=${fmt(r.timed_answers)}</small></td><td>${fmt(r.rerolls)} / ${fmt(r.exposures)}</td><td>${fmt(r.likely_abandoned)} / ${fmt(r.mature_exposures)}</td></tr>`).join('')||'<tr><td colspan="8">No player observations in this range yet.</td></tr>'}</tbody></table></div>`;
}
function habitTable(rows) {
  const rate=(value,n,d,immature)=>`${pct(value)}<br><small>${fmt(n)} / ${fmt(d)} mature · ${fmt(immature)} immature</small>`;
  return `<div class="scroll"><table><thead><tr><th>First touch</th><th>Campaign</th><th>First-Daily people</th><th>Next-day return</th><th>7-day return</th><th>3-in-7</th><th>Ever 3-in-7</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(r.source)}</td><td>${esc(r.campaign)}</td><td>${fmt(r.cohort_people)}</td><td>${rate(r.next_day_rate,r.next_day_returned,r.next_day_mature,r.next_day_immature)}</td><td>${rate(r.seven_day_rate,r.seven_day_returned,r.seven_day_mature,r.seven_day_immature)}</td><td>${rate(r.three_in_seven_rate,r.three_in_seven_reached,r.three_in_seven_mature,r.three_in_seven_immature)}</td><td>${pct(r.ever_three_in_seven_rate)}<br><small>${fmt(r.ever_three_in_seven_people)} / ${fmt(r.cohort_people)} observed</small></td></tr>`).join('')||'<tr><td colspan="7">No first-Daily cohorts in this range yet.</td></tr>'}</tbody></table></div>`;
}
function healthTable(rows) {
  return `<div class="scroll"><table><thead><tr><th>Date</th><th>People at 3+ Daily days in trailing 7</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(r.day)}</td><td>${fmt(r.people)}</td></tr>`).join('')||'<tr><td colspan="2">No Daily health dates in this range.</td></tr>'}</tbody></table></div>`;
}
function reviewMarkup(rows){return rows.map(r=>`<details class="review" data-puzzle="${esc(r.puzzle_id)}"><summary>${esc(r.set_id.toUpperCase())} · P1P${r.pick_number} · ${fmt(r.answers)} answers · ${pct(r.trophy_match_pct)} trophy matches${r.model_disagreement===true||r.model_disagreement==='t'?' · model disagreement':''}</summary><div class="detail"></div></details>`).join('')||'<p>No decisions have five qualifying answers yet.</p>';}
function bindReviewDetails(container,queryString){
  container.querySelectorAll('[data-puzzle]').forEach(el=>el.ontoggle=async()=>{if(!el.open||el.dataset.loaded)return;const target=el.querySelector('.detail');target.textContent='Loading decision…';try{const suffix=queryString?'?'+queryString:'';const data=await request(`/v1/admin/decisions/${el.dataset.puzzle}${suffix}`),p=data.puzzle;target.innerHTML=`<p>Earlier picks: ${esc(p.prior_picks.map(c=>c.name).join(', ')||'None')}</p><div class="decision-cards">${p.candidates.map(card=>{const count=data.choices.find(c=>c.selected_id===card.id);return `<article>${/^https:\/\//.test(card.image_url||'')?`<img src="${esc(card.image_url)}" alt="${esc(card.name)}" loading="lazy">`:''}<p><strong>${esc(card.name)}</strong>${card.id===p.historical_pick_id?' · Trophy pick':''}<br>${fmt(count?.answers||0)} choices · Model support ${pct(100*card.model_probability)}<br>Average awarded: ${fmt(count?.average_score)}</p></article>`;}).join('')}</div>`;el.dataset.loaded='1';}catch(err){target.textContent=err.message;}});
}

function qualityWatchMarkup(items){
  if(!items.length)return '<p class="muted">No decisions currently meet the review thresholds.</p>';
  return '<p class="subpage-help">These are suggestions to investigate, not automatic removals. The report uses recent player choices and complaints.</p>'+
  items.map(r=>'<details class="review" data-puzzle="'+esc(r.puzzle_id)+'"><summary>'+esc(String(r.set_id||'').toUpperCase())+' · P1P'+fmt(r.pick_number)+' · '+fmt(r.answers)+' answers · '+pct(r.trophy_match_pct)+' trophy match · '+[r.unexpected_choices?'Unexpected choices':'',r.high_abandonment?'High abandonment':'',r.repeated_reports?'Repeated reports':''].filter(Boolean).join(' / ')+'</summary><p>Model-implied trophy credit: '+fmt(r.implied_points)+' · Viewed: '+fmt(r.views)+' · Likely left: '+fmt(r.likely_left)+' / '+fmt(r.mature_views)+' mature · Independent reporters: '+fmt(r.reporters)+' · Open broken reports: '+fmt(r.broken_reports)+'</p><div class="detail"></div></details>').join('');
}
async function loadQualityWatch(loadId,queryString){
  const target=document.querySelector('#quality-watch');if(!target)return;
  try{const data=await request('/v1/admin/insights/quality-watch');if(loadId!==deferredLoad)return;
    target.innerHTML=qualityWatchMarkup(data.rows||[]);bindReviewDetails(target,queryString);
  }catch(error){if(loadId===deferredLoad)target.innerHTML='<p class="error" role="alert">'+esc(error.message||'Quality watchlist unavailable.')+'</p>';}
}
async function loadDeferredSections(loadId,queryString){
  const suffix=queryString?'?'+queryString:'';
  const quality=loadQualityWatch(loadId,queryString);
  // Older deployments defer reviews. An empty array is already a complete result.
  const reviews=(Array.isArray(report.reviews)?Promise.resolve(report):request('/v1/admin/measurements/reviews'+suffix)).then(data=>{
    if(loadId!==deferredLoad)return;
    const reviewTarget=document.querySelector('#reviews');
    if(reviewTarget){reviewTarget.innerHTML=reviewMarkup(data.reviews||[]);bindReviewDetails(reviewTarget,queryString);}
  }).catch(error=>{
    if(loadId!==deferredLoad)return;
    const reviewTarget=document.querySelector('#reviews');
    if(reviewTarget)reviewTarget.innerHTML=`<p class="error" role="alert">${esc(error?.message||'Review candidates are temporarily unavailable.')}</p>`;
  });
  await Promise.allSettled([reviews,quality]);
}
function render() {
  const s=report.summary,c=report.coverage,f=report.filters;
  root.innerHTML=`<section class="admin-insights"><header class="subpage-heading"><h1>Puzzle Performance</h1><p class="admin-quick-links"><a href="?area=reports" id="admin-reports-link">Review player feedback</a></p><p class="subpage-meta">Current corpus ${esc(report.corpus_version||'unknown')} · First encounters · QA excluded · Historical corpus measurements retained but excluded · Updated ${esc(new Date(report.generated_at).toLocaleString())}</p></header>
    <section class="subpage-section" aria-labelledby="insights-filter-heading"><h2 id="insights-filter-heading">Filters</h2><p class="subpage-help">Change the dates or other filters to explore earlier games. Date ranges use Pacific days.</p>
    <form id="filters" class="filters"><label>From<input type="date" name="from" value="${f.start}" required></label><label>Through<input type="date" name="to" value="${f.end}" required></label><label>Environment<select name="environment" aria-label="Environment">${options([['all','All'],['mixed','Regular'],['powered-cube','Powered Cube'],['latest','Latest Set']],f.environment)}</select></label><details class="insights-extra-filters" ${[f.type,f.set,f.band,f.pick,f.version,f.difficulty_version].some(v=>v&&v!=='all')?'open':''}><summary>More filters</summary><div class="filters"><label>Run type<select name="type" aria-label="Run type">${options([['all','All'],['daily','Daily'],['practice','Practice'],['challenge','Challenge']],f.type)}</select></label><label>Set<select name="set" aria-label="Set">${options([['all','All'],...report.sets.map(x=>[x,x==='powered-cube'?'Powered Cube':x.toUpperCase()])],f.set)}</select></label><label>Difficulty<select name="difficulty" aria-label="Difficulty">${options([['all','All'],['easy','Easy'],['medium','Medium'],['hard','Hard']],f.band)}</select></label><label>Difficulty rating<select name="difficulty_version" aria-label="Difficulty rating">${options([['all','All versions (no band filter)'],['player-practice-v1','Player-calibrated Practice'],['gameplay-risk-v1','Earlier V7 ratings'],['support-ratio-v1','Support-ratio ratings'],['legacy','Legacy ratings']],f.difficulty_version||'all')}</select></label><label>Draft pick<select name="pick" aria-label="Draft pick">${options([['all','All'],...Array.from({length:12},(_,i)=>[String(i+1),'P1P'+(i+1)])],f.pick)}</select></label><label>Selection version<select name="version" aria-label="Selection version">${options([['all','All'],...Array.from(new Set(report.groups.filter(r=>r.dimension==='version').map(r=>r.label.split(' / ')[0]))).map(x=>[x,x]),...(f.version!=='all'&&!report.groups.some(r=>r.dimension==='version'&&r.label.startsWith(f.version+' / '))?[[f.version,f.version]]:[])],f.version)}</select></label></div></details><button>Refresh</button><button type="button" class="secondary" id="csv">Export CSV</button></form></section>
    <section class="subpage-section" aria-labelledby="insights-summary-heading"><h2 id="insights-summary-heading">Performance</h2><p class="subpage-help">First answers on the current set of puzzles. Matching the trophy drafter means agreement, not necessarily the best pick.</p>
    <div class="cards">${[['First answers',fmt(s.answers)],['Matched trophy drafter',pct(s.trophy_match_pct)],['Average grade',fmt(s.average_score)],['Typical time to pick',s.median_seconds==null?'N/A':fmt(s.median_seconds)+'s'],['Players',fmt(s.players)],['Completed / observed runs',`${fmt(s.completed_runs)} / ${fmt(s.runs)}`],['Rerolls / viewed choices',`${fmt(s.rerolls)} / ${fmt(s.exposures)}`],['Stopped mid-run (estimate)',fmt(s.likely_abandoned)]].map(([label,value])=>`<div class="card"><span>${label}</span><strong>${value}</strong></div>`).join('')}</div><p class="subpage-help">Likely abandonment means an unfinished choice with at least 24 hours of inactivity; players who return leave that count. Timing includes only picks with validated foreground time (web and supported native app versions); older native picks and ambiguous reloads are excluded.</p></section>
    <section class="subpage-section" aria-labelledby="insights-breakdowns-heading"><h2 id="insights-breakdowns-heading">Decision breakdowns</h2><p class="subpage-help">Compare answers by difficulty, set or draft pick. Difficulty ratings are grouped by version. Small groups are less reliable.</p><div class="insights-breakdowns">
    ${[['environment_difficulty','By format and difficulty'],['environment','By format'],['difficulty','By difficulty'],['pick','By draft pick'],['round','By game position'],['set','By set'],['source_event','By source event'],['trophy_support','How strongly the model supports the trophy pick'],['version','By scoring and selection version']].map(([dimension,title])=>`<details class="insights-breakdown" ${(['difficulty','pick'].includes(dimension)||dimension==='environment_difficulty'&&report.groups.some(r=>r.dimension==='environment_difficulty'))?'open':''}><summary>${title}</summary>${dimension==='trophy_support'?'<p class="subpage-help">Brackets show the trophy card’s model-implied credit (rounded 95 × trophy support / top-card support), not the points earned by players. Current puzzles must have at least 20 implied points to be served; the maximum implied value is 95. Below-floor or unrated historical decisions appear separately if present.</p>':''}${table(dimension==='trophy_support'?supportBracketRows(report.groups.filter(r=>r.dimension===dimension)):dimension==='difficulty'?difficultyBreakdown(report.groups.filter(r=>r.dimension===dimension)):report.groups.filter(r=>r.dimension===dimension).map(r=>dimension==='environment'||dimension==='environment_difficulty'?{...r,label:r.label.replace(/^mixed(?= |$)/,'Regular').replace(/^powered-cube(?= |$)/,'Powered Cube').replace(/^latest(?= |$)/,'Latest Set')+(dimension==='environment_difficulty'&&r.difficulty_version?' · '+difficultyVersionName(r.difficulty_version):'')}:r).sort((a,b)=>a.label.localeCompare(b.label,undefined,{numeric:true})),dimension==='trophy_support'?'Implied points':'Group')}</details>`).join('')}</div></section>
    <section class="subpage-section" aria-labelledby="insights-calibration-heading"><h2 id="insights-calibration-heading">Predicted vs measured difficulty</h2>${calibrationMarkup(report.calibration)}</section>
    <section class="subpage-section" aria-labelledby="insights-quality-heading"><h2 id="insights-quality-heading">Puzzle quality watchlist</h2><div id="quality-watch"><p class="muted">Checking puzzle quality signals…</p></div></section>
    <section class="subpage-section" aria-labelledby="insights-reviews-heading"><h2 id="insights-reviews-heading">Individual decisions</h2>
    <details class="insights-note-details"><summary>Alternative-credit distribution</summary><p>${[['0–24',s.partial_0_24],['25–49',s.partial_25_49],['50–74',s.partial_50_74],['75–95',s.partial_75_95]].map(([label,n])=>`${label} points: <strong>${fmt(n)}</strong>`).join(' · ')}</p>
    </details><p class="subpage-help insights-review-intro">Picks with at least five answers. Model disagreements appear first, followed by the most-played picks.</p><div id="reviews"><p class="muted">Loading decisions to review…</p></div><p id="status" role="status"></p></section></section>`;
  document.querySelector('#filters').onsubmit=async e=>{e.preventDefault();params=new URLSearchParams(new FormData(e.currentTarget));const days=(Date.parse(params.get('to'))-Date.parse(params.get('from')))/86400000+1;rememberPeriod(days,{updateUrl:false});const url=new URL(location.href);url.search='?area=insights&'+params.toString();history.replaceState(history.state,'',url.pathname+url.search);await refreshReport();};
  document.querySelector('#csv').onclick=()=>{
    const rows=report.groups,keys=rows.length?Object.keys(rows[0]):['dimension','label','answers'];
    const cell=v=>'"'+String(v??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"';
    const blob=new Blob([[keys,...rows.map(r=>keys.map(k=>r[k]))].map(row=>row.map(cell).join(',')).join('\r\n')],{type:'text/csv'});
    const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`pack-one-decisions-${f.start}-${f.end}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };
}
// Report refresh does not reset the authorized shell or remove filters while a
// previous report request is in flight. In particular, a second refresh must
// be possible before the first response returns.
async function refreshReport() {
  const loadId=++deferredLoad;
  try {
    const queryString=params.toString();
    const nextReport=await request('/v1/admin/measurements?'+(queryString?queryString+'&':'')+'calibration=1&section=insights');
    if(loadId!==deferredLoad)return;
    report=nextReport;render();void loadDeferredSections(loadId,reportQuery(report.filters));
  } catch(error) {
    if(loadId!==deferredLoad)return;
    if(error?.status===401||error?.status===403){await load();return;}
    const status=document.querySelector('#status');
    if(status)status.textContent=error?.message||'Report temporarily unavailable.';
  }
}

async function load() {
  const loadId=++deferredLoad;
  setAuthorized(false);
  showLoading('Checking administrator access…','Confirming your Pack One session.');
  let session=null,authorized=false;
  try {
    session=await adminAccountSession();
    if(loadId!==deferredLoad)return;
    if(!session?.user){login(pendingInvitation()?'Sign in to review your administrator invitation.':'Your session may have expired. Sign in to continue.');return;}
    showLoading('Checking administrator access…','Confirming the site and admin API are compatible.');
    await verifyAdminContract();
    if(loadId!==deferredLoad)return;
    const invitation=pendingInvitation();
    if(invitation){
      showInvitationPrompt(session.user,invitation,loadId);
      return;
    }
    showLoading('Checking administrator access…','Verifying administrator permissions.');
    const access=await request('/v1/admin/access');
    if(loadId!==deferredLoad)return;
    authorized=true;
    setAuthorized(true,access.role,access.sponsorships===true);
    const authorizedRequest=async (...args)=>{const data=await request(...args);if(loadId!==deferredLoad)throw Error('Administrator account changed.');return data;};
    const authorizedGrowthRequest=async (...args)=>{const data=await growthRequest(...args);if(loadId!==deferredLoad)throw Error('Administrator account changed.');return data;};
    const area=adminArea(location.search);
    showLoading(area==='insights'?'Loading Insights…':`Loading ${ADMIN_AREAS[area]||'administration'}…`,
      area==='insights'?'Administrator access confirmed. Loading decision metrics; additional breakdowns load after the summary.':'Administrator access confirmed. Fetching section data.');
    if(area==='overview'){await renderOverview(root,authorizedRequest,{role:access.role,isCurrent:()=>loadId===deferredLoad,onRefresh:()=>void load(),onAccessError:error=>{if(loadId!==deferredLoad)return;++deferredLoad;if(error?.status===401)login('Your session expired. Sign in again to continue.');else if(error?.status===403)denied(session?.user);},serviceRelease:adminRelease,sponsorships:access.sponsorships===true});return;}
    if(area==='patreon'){if(access.role!=='owner'){denied(session?.user);return;}await renderPatreonPublishing(root,{ownerRequest:authorizedGrowthRequest});return;}
    if(area==='players'){await renderPlayers(root,authorizedRequest);return;}
    if(area==='growth'){await renderGrowth(root,authorizedRequest,{sponsorships:access.role==='owner'&&access.sponsorships===true});return;}
    if(area==='publishing'){await renderPublishing(root,authorizedRequest,authorizedGrowthRequest,{owner:access.role==='owner'});return;}
    if(area==='reports'){await renderPlayerReports(root,authorizedRequest);return;}
    if(area==='corpus'){await renderCorpus(root,authorizedRequest);return;}
    if(area==='flashback'){await renderFlashbackAdmin(root,authorizedRequest);return;}
    if(area==='users'){await renderUsers(root,authorizedRequest,authorizedGrowthRequest,access.role);return;}
    if(area==='sponsorships'){if(access.role!=='owner'){denied(session?.user);return;}if(access.sponsorships!==true){root.textContent='Sponsorship management is not enabled.';return;}await renderSponsorships(root,authorizedRequest,{isCurrent:()=>loadId===deferredLoad});return;}
    if(area==='team'){if(access.role!=='owner'){denied(session?.user);return;}await renderAdminTeam(root,authorizedRequest);return;}
    if(area==='campaign-links'||area==='creator-challenges'){await renderCampaignLinks(root,authorizedGrowthRequest,authorizedRequest,{mode:area==='creator-challenges'?'creator':'campaign'});return;}
    const queryString=params.toString();
    const nextReport=await authorizedRequest('/v1/admin/measurements?'+(queryString?queryString+'&':'')+'calibration=1&section=insights');
    if(loadId!==deferredLoad)return;
    report=nextReport;render();void loadDeferredSections(loadId,reportQuery(report.filters));
  } catch(error) {
    if(loadId!==deferredLoad)return;
    if(error?.status===401){login('Your session expired. Sign in again to continue.');return;}
    if(error?.status===403){denied(session?.user);return;}
    unavailable(error,authorized);
  }
}
document.querySelector('#admin-signout').onclick=()=>void switchAccount();
document.addEventListener('pack1:admin-signout',()=>void switchAccount());
window.addEventListener('packone-account-changed',()=>{if(!switching)void load();});
await load();
