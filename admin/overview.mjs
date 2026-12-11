import {gameDateKey} from '../game-date.mjs';

const escape=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const number=value=>value===null||value===undefined||value===''||!Number.isFinite(Number(value))?null:Number(value);
const count=value=>number(value)===null?'Unavailable':number(value).toLocaleString();
const percent=value=>number(value)===null?'Not enough data':`${number(value).toLocaleString(undefined,{maximumFractionDigits:1})}%`;
const yes=value=>value===true||value==='t';
export function dateLabel(value){
  if(typeof value!=='string'||! /^\d{4}-\d{2}-\d{2}$/.test(value))return 'Unavailable';
  const date=new Date(value+'T12:00:00Z');
  return Number.isFinite(date.getTime())?date.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}):'Unavailable';
}

export const ADMIN_AREAS=Object.freeze({
  insights:'Puzzle Performance',reports:'Player Feedback',corpus:'Sets & Data',users:'Users',
  players:'Players & Retention',growth:'Marketing & Growth',publishing:'Publishing',
  'campaign-links':'Campaign Links','creator-challenges':'Creator Challenges',team:'Settings',
  patreon:'Patreon Publishing',sponsorships:'Sponsorships',
});
export function adminArea(search='') {
  const area=new URLSearchParams(search).get('area');
  return Object.hasOwn(ADMIN_AREAS,area)?area:'overview';
}
export function overviewWindow(now=new Date()) {
  const day=gameDateKey(now),start=new Date(day+'T12:00:00Z');
  start.setUTCDate(start.getUTCDate()-29);
  return {day,from:start.toISOString().slice(0,10)};
}
export function cohortRate(rows,prefix) {
  if(!Array.isArray(rows))return {rate:null,returned:null,mature:null};
  let returned=0,mature=0;
  for(const row of rows) {
    const n=number(row[prefix+'_returned']),d=number(row[prefix+'_mature']);
    if(n===null||d===null||n<0||d<0||n>d)return {rate:null,returned:null,mature:null};
    returned+=n;mature+=d;
  }
  return {rate:mature?100*returned/mature:null,returned,mature};
}
export function servingSummary(status) {
  if(status?.ready===true&&status?.current===true)return {text:'Serving verified',kind:'ready'};
  if(status?.current===false)return {text:'Current serving readiness not confirmed',kind:'unknown'};
  if(['failed','retry_wait'].includes(status?.state))return {text:'Serving readiness needs attention',kind:'warning'};
  if(['submitting','queued','warming','verifying'].includes(status?.state))return {text:'Serving verification in progress',kind:'pending'};
  return {text:'Serving readiness not confirmed',kind:'unknown'};
}
const metric=(label,value,href,note='')=>`<a class="overview-metric" href="${href}"><span>${escape(label)}</span><strong>${escape(value)}</strong>${note?`<small>${escape(note)}</small>`:''}</a>`;
const tool=(area,description)=>`<a class="overview-tool" href="?area=${area}" aria-label="${escape(ADMIN_AREAS[area])}"${area==='team'?' id="admin-team-link"':''}><h3>${escape(ADMIN_AREAS[area])}<span aria-hidden="true">&#8594;</span></h3><p>${escape(description)}</p></a>`;
const loading=label=>`<p class="muted" role="status">Loading ${label}...</p>`;


export function trendChange(current,previous){
  if(current==null||previous==null)return 'Unavailable';
  const now=Number(current),before=Number(previous);
  if(!Number.isFinite(now)||!Number.isFinite(before))return 'Unavailable';
  if(before===0)return now===0?'No change':'New activity';
  const delta=100*(now-before)/before;
  return (delta>0?'+':'')+delta.toFixed(1)+'%';
}
const trendRow=(name,key,current,previous,{ratio=false}={})=>{
  const curr=ratio?(Number(current.answers)>0?100*Number(current.trophy_matches)/Number(current.answers):null):number(current[key]);
  const prev=ratio?(Number(previous.answers)>0?100*Number(previous.trophy_matches)/Number(previous.answers):null):number(previous[key]);
  const change=ratio&&curr!=null&&prev!=null?((curr-prev)>=0?'+':'')+(curr-prev).toFixed(1)+' pp':trendChange(curr,prev);
  return '<tr><th>'+escape(name)+'</th><td>'+escape(ratio?percent(curr):count(curr))+'</td><td>'+escape(ratio?percent(prev):count(prev))+'</td><td>'+escape(change)+'</td></tr>';
};
export function trendsMarkup(data){
  const weekly=data?.weekly||[],current=weekly.find(x=>x.label==='current'),previous=weekly.find(x=>x.label==='previous');
  if(!current||!previous)return '<p class="muted">Weekly activity is unavailable.</p>';
  const days=(data.daily||[]).slice().sort((a,b)=>String(a.label).localeCompare(String(b.label)));
  const max=Math.max(1,...days.map(x=>Number(x.daily_players)||0));
  const bars='<div class="overview-trend-bars" role="img" aria-label="Players who completed a Daily, last 14 Pacific dates">'+
    days.map(x=>'<span title="'+escape(dateLabel(x.label))+': '+escape(count(x.daily_players))+' Daily players" style="height:'+Math.max(3,Math.round(100*(Number(x.daily_players)||0)/max))+'%"></span>').join('')+'</div>';
  const labels='<div class="overview-chart-labels"><span>'+escape(dateLabel(days[0]?.label))+'</span><span>'+escape(dateLabel(days.at(-1)?.label))+'</span></div>';
  const diff=trendChange(current.daily_players,previous.daily_players);
  const summary='<div class="overview-metrics">'+
    metric('Daily players · latest day',count(days.at(-1)?.daily_players),'?area=players',dateLabel(days.at(-1)?.label)+' · may be incomplete')+
    metric('Daily players · 7 days',count(current.daily_players),'?area=players',diff+' vs previous week')+
    metric('Completed Dailies · 7 days',count(current.daily_completions),'?area=players',trendChange(current.daily_completions,previous.daily_completions)+' vs previous week')+
    metric('New accounts · 7 days',count(current.new_accounts),'?area=users',trendChange(current.new_accounts,previous.new_accounts)+' vs previous week')+
    '</div>';
  const customRows=[['Runs started','custom_practice_started'],['Runs completed','custom_practice_completed'],['Players','custom_practice_players']];
  const custom='<h3>Custom Practice</h3><details class="admin-method"><summary>Definitions</summary><p>Distinct players per week. Custom Practice is separate from other performance figures. Legacy completions without a completion time use the last saved update.</p></details><div class="scroll"><table><thead><tr><th>Metric</th><th>Latest 7 days</th><th>Previous 7</th><th>Change</th></tr></thead><tbody>'+customRows.map(([name,key])=>trendRow(name,key,current,previous)).join('')+'</tbody></table></div>'+
    (days.length?'<details class="admin-method"><summary>Custom Practice by day</summary><div class="scroll"><table><thead><tr><th>Pacific date</th><th>Runs started</th><th>Runs completed</th><th>Players</th></tr></thead><tbody>'+days.map(day=>'<tr><th>'+escape(dateLabel(day.label))+'</th>'+customRows.map(([,key])=>'<td>'+escape(count(day[key]))+'</td>').join('')+'</tr>').join('')+'</tbody></table></div></details>':'');
  return summary+
    '<details class="admin-method"><summary>Weekly breakdown and definitions</summary>'+bars+labels+
    '<p class="subpage-help">The last seven Pacific dates versus the seven before. Each player counts once per week. A trophy match means agreeing with the trophy drafter, not necessarily making the best pick.</p>'+
    '<div class="scroll"><table><thead><tr><th>Metric</th><th>Latest 7 days</th><th>Previous 7</th><th>Change</th></tr></thead><tbody>'+
    [['Players who viewed a pick','observed_players'],['Completed runs','completed_runs'],['Daily players','daily_players'],['Completed Dailies','daily_completions'],['New accounts','new_accounts']].map(([name,key])=>trendRow(name,key,current,previous)).join('')+
    trendRow('Matched trophy drafter','',current,previous,{ratio:true})+'</tbody></table></div>'+custom+'</details>';
}
export function healthMarkup(data,serviceRelease=null){
 const day=data?.day||'unknown',daily=data?.dailies||[],cache=data?.serving||{},attention=data?.attention||{};
 const check=(name,ok,detail,href)=>'<li><span class="overview-status '+(ok===true?'ready':ok===false?'warning':'unknown')+'">'+escape(ok===true?'Pass':ok===false?'Needs attention':'Unknown')+'</span> <strong>'+escape(name)+'</strong> · '+escape(detail)+(href?' · <a href="'+href+'">Inspect</a>':'')+'</li>';
 const links=daily.map(x=>check('Daily: '+(x.environment==='mixed'?'Regular':x.environment==='latest'?'Latest Set':'Powered Cube'),x.scheduled===true||x.scheduled==='t',x.scheduled?'Eight-pick schedule present':'Schedule missing','/?game=draft-run&daily=1'+(x.environment==='mixed'?'':'&set='+encodeURIComponent(x.environment==='latest'?'latest':'powered-cube'))));
 const bad=Number(attention.urgent_reports||0),failed=Number(attention.failed_publications||0);
 const versions=serviceRelease?
   check('Admin release',serviceRelease.frontendVersion===serviceRelease.backendVersion&&
     (serviceRelease.gatewayVersion===serviceRelease.frontendVersion||serviceRelease.gatewayVersion==null),
     'UI/API contract v'+String(serviceRelease.frontendVersion)+' / v'+String(serviceRelease.backendVersion)+
     ' · backend revision '+String(serviceRelease.releaseCommit||'unavailable').slice(0,12),''):
   '';

 return '<p class="muted">Checks for '+escape(day)+' (Pacific). A successful API response does not mean the site was monitored all day.</p><ul class="overview-health-checks">'+
 check('Admin API',true,'Authorized endpoint responded','')+versions+
 check('Serving cache',cache.cache_current===true||cache.cache_current==='t','Revision '+(cache.revision??'unavailable'),'?area=corpus')+
 links.join('')+
 [check('Creator publications',failed===0,failed+' failed or unverified retirements','?area=creator-challenges'),check('Critical player reports',bad===0,bad+' open broken-puzzle reports','?area=reports')].join('')+'</ul>';
}
const PLATFORM_LABELS=Object.freeze({all:'All platforms',web:'Web',ios:'iOS',android:'Android',native_unknown:'Native, OS unknown',unknown:'Unknown'});
const RUN_SCOPE_LABELS=Object.freeze({daily:'Dailies',practice:'Practice',shared:'Friend challenges',creator:'Creator challenges',all:'All runs'});
const PLATFORM_FORMATS=Object.freeze({all:'All formats',mixed:'Regular',latest:'Latest Set','powered-cube':'Powered Cube',custom:'Custom practice'});
export function platformsMarkup(data,environment='all',platform='all') {
  if(!Array.isArray(data?.rows)||!Array.isArray(data?.adoption)||!Array.isArray(data?.transitions))throw Error('Missing platform summary');
  if(!Object.hasOwn(PLATFORM_FORMATS,environment)||!Object.hasOwn(PLATFORM_LABELS,platform)||!Object.hasOwn(RUN_SCOPE_LABELS,data.scope))throw Error('Invalid platform selection');
  const all=data.rows.find(row=>row.environment===environment&&row.platform==='all');
  const zero={run_starts:0,run_completions:0,observed_resumed_runs:0,completed_start_cohort:0,completing_player_ids:0,completing_linked_or_guest_identities:0,legacy_timed_completions:0,unplaced_completed_starts:0};
  const total=all||zero;
  const keys=Object.keys(PLATFORM_LABELS).filter(key=>platform==='all'||key===platform);
  const rows=keys.map(key=>{
    const r=data.rows.find(row=>row.environment===environment&&row.platform===key)||zero;
    const starts=number(r.run_starts),completed=number(r.completed_start_cohort);
    const rate=starts?percent(100*completed/starts):'—';
    return '<tr><th>'+escape(PLATFORM_LABELS[key])+'</th><td>'+count(starts)+'</td><td>'+count(r.run_completions)+'</td><td>'+count(r.observed_resumed_runs)+'</td><td>'+count(r.active_player_ids??0)+'</td><td>'+count(r.completing_player_ids??0)+'</td><td>'+count(r.completing_linked_or_guest_identities)+'</td><td>'+rate+'</td></tr>';
  });
  const compact=keys.map(key=>{
    const r=data.rows.find(row=>row.environment===environment&&row.platform===key);
    return '<tr><th>'+escape(PLATFORM_LABELS[key])+'</th><td>'+count(r?.active_player_ids)+'</td><td>'+count(r?.completing_player_ids)+'</td><td>'+count(r?.run_completions)+'</td></tr>';
  }).join('');
  const known=data.rows.filter(r=>r.environment===environment&&['web','ios','android'].includes(r.platform)).reduce((n,r)=>n+(number(r.run_completions)||0),0);
  const nativeUnknown=number(data.rows.find(r=>r.environment===environment&&r.platform==='native_unknown')?.run_completions)||0;
  const unknown=number(data.rows.find(r=>r.environment===environment&&r.platform==='unknown')?.run_completions)||0;
  const n=number(total.run_completions);
  const adoption=data.adoption.find(r=>r.environment===environment)||{total_identities:0,web_only_observed:0,native_only_observed:0,web_and_native:0,unknown_only:0,ios_and_android:0,with_unknown:0};
  const platformKeys=Object.keys(PLATFORM_LABELS).filter(key=>key!=='all');
  const transitions=data.transitions.filter(r=>r.environment===environment);
  const matrix=platformKeys.map(start=>'<tr><th>'+escape(PLATFORM_LABELS[start])+'</th>'+platformKeys.map(finish=>'<td>'+count(transitions.find(r=>r.start_platform===start&&r.completion_platform===finish)?.completions??0)+'</td>').join('')+'</tr>').join('');
  const detail='<details class="admin-method"><summary>Cross-platform play and start/finish matrix</summary>'+
    '<p>Completing identities in this format and window: '+count(adoption.total_identities)+'.</p>'+
    '<dl class="overview-facts"><dt>Web only observed</dt><dd>'+count(adoption.web_only_observed)+'</dd><dt>Native only observed</dt><dd>'+count(adoption.native_only_observed)+'</dd><dt>Both web and native</dt><dd>'+count(adoption.web_and_native)+'</dd><dt>Unknown only</dt><dd>'+count(adoption.unknown_only)+'</dd><dt>iOS only observed</dt><dd>'+count(adoption.ios_only_observed??0)+'</dd><dt>Android only observed</dt><dd>'+count(adoption.android_only_observed??0)+'</dd><dt>Both iOS and Android (overlapping)</dt><dd>'+count(adoption.ios_and_android)+'</dd><dt>Any wholly unknown completion (overlapping)</dt><dd>'+count(adoption.with_unknown)+'</dd></dl>'+
    '<p>Existing linked accounts are combined; distinct guest IDs cannot be assumed to be the same person. “Only observed” does not rule out unknown or unlinked activity. These details use the whole selected format, not the platform-row filter.</p>'+
    '<div class="scroll"><table><thead><tr><th>Start ↓ / Finish →</th>'+platformKeys.map(key=>'<th>'+escape(PLATFORM_LABELS[key])+'</th>').join('')+'</tr></thead><tbody>'+matrix+'</tbody></table></div></details>';
  return '<p>'+escape(RUN_SCOPE_LABELS[data.scope])+' · '+escape(PLATFORM_FORMATS[environment])+' · '+escape(dateLabel(data.from))+' – '+escape(dateLabel(data.to))+' (Pacific; latest date may be incomplete)</p>'+
    '<div class="overview-metrics">'+metric('Active player IDs',count(data.rows.find(r=>r.environment===environment&&r.platform===platform)?.active_player_ids),'?area=players','Distinct IDs in selected period')+metric('Completing player IDs',count(data.rows.find(r=>r.environment===environment&&r.platform===platform)?.completing_player_ids),'?area=players','Distinct IDs in selected period')+metric('Completed runs',count(data.rows.find(r=>r.environment===environment&&r.platform===platform)?.run_completions),'?area=players')+'</div>'+
    '<div class="scroll"><table><thead><tr><th>Platform</th><th>Active player IDs</th><th>Completing player IDs</th><th>Completed runs</th></tr></thead><tbody>'+compact+'</tbody></table></div>'+
    '<details class="admin-method"><summary>Starts, completion rates and attribution</summary>'+
    '<div class="scroll"><table><thead><tr><th>Platform</th><th>Starts</th><th>Completions</th><th>Observed resumed runs</th><th>Active player IDs</th><th>Completing player IDs</th><th>Completing identities</th><th>Start-to-finish rate</th></tr></thead><tbody>'+rows.join('')+'</tbody></table></div>'+
    '<p class="subpage-help">Completion attribution: '+(n?percent(100*known/n):'—')+' known OS/web · '+(n?percent(100*nativeUnknown/n):'—')+' native OS unknown ('+count(nativeUnknown)+') · '+(n?percent(100*unknown/n):'—')+' unknown ('+count(unknown)+'). Newly stamped completions: '+count(total.instrumented_completions??0)+'; unstamped historical completions: '+count((total.run_completions??0)-(total.instrumented_completions??0))+'. Newly stamped starts: '+count(total.instrumented_starts??0)+'. Completion rate follows the selected start cohort as of now, even if players finish later or on another platform. All platforms recalculates distinct identities and resumed runs. An observed resume requires a validated decision view after 30 minutes without recorded activity, and only new observations count. Completions are not ad-eligible views or sponsor impressions.</p>'+
    (data.scope==='daily'?'':'<p class="subpage-help">Non-Daily dates use the start or accepted completion date in Pacific time. '+count(total.legacy_timed_completions)+' legacy completions use persistence time; '+count(total.unplaced_completed_starts)+' completed starts have no known finish time.</p>')+'</details>'+detail;
}

// Chart observed values on a zero baseline; leave missing periods unplotted.
export function activityChart(points,{label='Completing player IDs',period='day'}={}){
  const valid=points.map(p=>({date:p.date,value:number(p.value),time:Date.parse(p.date)}))
    .filter(p=>Number.isFinite(p.time)&&p.value!==null&&p.value>=0).sort((a,b)=>a.time-b.time);
  if(!valid.length)return '<p class="muted">No measured periods available.</p>';
  const maximum=Math.max(1,...valid.map(p=>p.value));
  const first=valid[0].time,last=valid.at(-1).time;
  const step=(period==='month'?31:period==='week'?7:1)*86400000;
  const slots=Math.max(1,(last-first)/step+1);
  const plot=660,bar=Math.max(1,Math.min(40,plot/slots*.72));
  const x=p=>30+((p.time-first)/step+.5)*plot/slots;
  return '<svg class="overview-activity-chart" viewBox="0 0 720 150" role="img" aria-label="'+escape(label+' by '+period+'; exact values in the data table')+'">'+
    '<line x1="30" y1="124" x2="690" y2="124" stroke="currentColor" opacity=".35"/>'+
    valid.map(p=>{
      const h=108*p.value/maximum;
      return '<rect class="overview-chart-bar" x="'+(x(p)-bar/2).toFixed(2)+'" y="'+(124-h).toFixed(2)+'" width="'+bar.toFixed(2)+'" height="'+h.toFixed(2)+'"><title>'+escape(dateLabel(p.date)+': '+count(p.value)+' '+label)+'</title></rect>';
    }).join('')+'<text x="30" y="12" fill="currentColor" font-size="12">'+escape(count(maximum))+'</text><text x="30" y="142" fill="currentColor" font-size="12">0</text></svg>'+
    '<div class="overview-chart-labels"><span>'+escape(dateLabel(valid[0].date))+'</span><span>'+escape(dateLabel(valid.at(-1).date))+'</span></div>';
}
export function platformTrendsMarkup(data,environment='all',platform='all',period='week',measure='completing_player_ids'){
  if(!Array.isArray(data?.rows)||!['day','week','month'].includes(period))throw Error('Missing platform trends');
  const found=data.rows.filter(r=>r.period===period&&r.environment===environment&&r.platform===platform).sort((a,b)=>String(a.period_start).localeCompare(String(b.period_start)));
  const measures={completing_player_ids:'Completing player IDs',active_player_ids:'Active player IDs',completions:'Completed runs',starts:'Starts'};
  if(!Object.hasOwn(measures,measure))throw Error('Invalid measure');
  const coverage=data.coverage||{};
  const stamp=value=>value?escape(String(value).slice(0,10)):'No stored observation';
  const product=(data.product_events||[]).filter(r=>r.platform===platform);
  const adoption=data.native_adoption;
  const extra=environment==='all'&&data.scope==='daily'?'<h3>Existing product events (all formats)</h3><p>Independent UX markers, not installs, account creations or purchases; unknown is retained.</p><div class="scroll"><table><thead><tr><th>Event</th><th>Events</th><th>Player IDs</th><th>Newly stamped events</th></tr></thead><tbody>'+product.map(r=>'<tr><th>'+escape(r.event_name)+'</th><td>'+count(r.events)+'</td><td>'+count(r.player_ids)+'</td><td>'+count(r.stamped_events)+'</td></tr>').join('')+'</tbody></table></div>'+(platform==='all'&&adoption?'<h3>Native adoption: matched linked accounts</h3><p>14 completed game days either side of first observed native completion; anchor excluded. Accounts with prior web completion: '+count(adoption.matched_accounts)+'.</p><p>All completions before / after: '+count(adoption.before_total)+' / '+count(adoption.after_total)+'; web: '+count(adoption.before_web)+' / '+count(adoption.after_web)+'; native after: '+count(adoption.after_native)+'; unknown: '+count(adoption.before_unknown)+' / '+count(adoption.after_unknown)+'. Observational, not causal; no inferred identity links.</p>':''):'';
  return activityChart(found.map(r=>({date:r.period_start,value:r[measure]})),{label:measures[measure],period})+
    '<details class="admin-method"><summary>Trend data and attribution details</summary><p>First stored start stamp: '+stamp(coverage.first_start_stamp)+' · first completion stamp: '+stamp(coverage.first_completion_stamp)+' · first resume: '+stamp(coverage.first_resume_stamp)+'</p>'+
    '<div class="scroll"><table><thead><tr><th>Period start</th><th>Starts</th><th>Completions</th><th>Active player IDs</th><th>Completing player IDs</th><th>Returning Daily identities</th><th>Completions / active ID</th></tr></thead><tbody>'+
    found.map(r=>'<tr><th>'+escape(dateLabel(r.period_start))+'</th><td>'+count(r.starts)+'</td><td>'+count(r.completions)+'</td><td>'+count(r.active_player_ids)+'</td><td>'+count(r.completing_player_ids)+'</td><td>'+count(r.returning_daily_identities)+'</td><td>'+(Number(r.active_player_ids)>0?(Number(r.completions)/Number(r.active_player_ids)).toFixed(2):'—')+'</td></tr>').join('')+'</tbody></table></div>'+
    (found.length?'':'<p>No observed run activity for this selection.</p>')+
    '<p class="subpage-help">Pacific periods clipped to the selected dates. Only periods with recorded activity appear; active IDs are deduplicated within each period, not site visitors. Returning means a completed Daily before the covered period. First stored stamps are evidence of instrumentation, not deployment dates.</p>'+extra+'</details>';
}
export function sponsorInventoryMarkup(data,environment='all',platform='all') {
  if(!Array.isArray(data?.rows)||data.internal_only!==true)throw Error('Missing inventory');
  const table=(stage,format=environment)=>{
    const rows=data.rows.filter(r=>r.stage===stage&&r.environment===format&&(platform==='all'||r.platform===platform));
    if(!rows.length)return '<p>No placement checks observed for this selection.</p>';
    return '<div class="scroll"><table><thead><tr><th>Platform</th><th>Checked player-day/placement buckets</th><th>Player IDs</th><th>Membership eligible</th><th>Eligible player IDs</th><th>Ad-free</th><th>Blocked</th><th>Unknown eligibility</th></tr></thead><tbody>'+
      Object.keys(PLATFORM_LABELS).filter(key=>platform==='all'||key===platform).map(key=>{
        const r=rows.find(row=>row.platform===key)||{};
        return '<tr><th>'+escape(PLATFORM_LABELS[key])+'</th>'+['opportunities','player_ids','membership_eligible','eligible_player_ids','ad_free','blocked','unknown'].map(k=>'<td>'+count(r[k]??0)+'</td>').join('')+'</tr>';
      }).join('')+'</tbody></table></div>';
  };
  const resultRows=data.rows.filter(r=>r.stage==='result'&&r.environment===environment);
  const eligible=key=>Number(resultRows.find(r=>r.platform===key)?.membership_eligible||0);
  const web=eligible('web'),native=eligible('ios')+eligible('android')+eligible('native_unknown'),unknown=eligible('unknown'),total=eligible('all');
  return '<p>Internal planning only · '+escape(data.from)+' to '+escape(data.to)+'</p>'+
    '<p>Observed eligible result-placement checks for this format: web <strong>'+count(web)+'</strong>; native <strong>'+count(native)+'</strong>; unknown platform <strong>'+count(unknown)+'</strong> (total '+count(total)+'). Native share of known checked inventory: '+(web+native?percent(100*native/(web+native)):'—')+'. These are not all completed Dailies.</p>'+
    (environment==='all'?'<h3>Daily home banner checks</h3>'+table('home_banner','all'):'')+
    '<h3>Format home placement checks</h3>'+table('format_home')+
    '<h3>Daily results opportunities</h3>'+table('result')+
    '<p class="subpage-help">Eligibility is measured only when the existing direct sponsorship placement is checked. No extra membership lookup during a game. Repeat checks are deduplicated by player, Pacific day, placement and platform; mixed eligibility is blocked. When direct sponsorship delivery is off or a client never requests a placement, no check is recorded. Other ad providers are not measured here. No historical or missing-state estimate. Rendered ads, viewability and clicks are in the campaign report.</p>'+
    '<p>'+escape(data.planning?.available?'Sitewide 30-day observed eligible result-placement checks: '+count(data.planning.eligible_result_placement_checks):'Sponsor-shareable estimate withheld: '+(data.planning?.reason||'Insufficient coverage.'))+'</p>';
}

export function overviewMarkup({role='admin',now=new Date(),sponsorships=false}={}) {
  const {day,from}=overviewWindow(now);
  return '<section class="admin-overview" id="admin-overview">'+
    '<header class="overview-heading"><div><h1>Overview</h1></div><button type="button" class="secondary" id="overview-refresh">Refresh overview</button></header>'+
    '<section aria-labelledby="overview-trends-heading" class="overview-panel"><h2 id="overview-trends-heading">Player activity</h2><div id="overview-trends">'+loading('player trends')+'</div></section>'+
    '<section aria-labelledby="overview-platforms-heading" class="overview-panel"><h2 id="overview-platforms-heading">Activity by period</h2><div class="filters admin-report-filters"><label>Run type <select id="overview-platform-scope"><option value="daily">Dailies</option><option value="practice">Practice</option><option value="shared">Friend challenges</option><option value="creator">Creator challenges</option><option value="all">All runs</option></select></label> <label>Window <select id="overview-platform-days"><option value="7">7 days</option><option value="14">14 days</option><option value="30" selected>30 days</option><option value="90">90 days</option><option value="custom">Custom range</option></select></label> <span id="overview-platform-custom" hidden><label>From <input type="date" id="overview-platform-from" max="'+escape(day)+'" value="'+escape(from)+'"></label> <label>To <input type="date" id="overview-platform-to" max="'+escape(day)+'" value="'+escape(day)+'"></label></span> <label>Format <select id="overview-platform-format"><option value="all">All formats</option><option value="mixed">Regular</option><option value="latest">Latest Set</option><option value="powered-cube">Powered Cube</option><option value="custom">Custom practice</option></select></label> <label>Platform <select id="overview-platform-filter"><option value="all">All platforms</option><option value="web">Web</option><option value="ios">iOS</option><option value="android">Android</option><option value="native_unknown">Native, OS unknown</option><option value="unknown">Unknown</option></select></label></div><div id="overview-platforms">'+loading('platform activity')+'</div><section class="overview-chart-section" id="overview-platform-trend-details"><h3>Player trends</h3><div class="filters admin-report-filters"><label>Period <select id="overview-platform-period"><option value="day" selected>Daily</option><option value="week">Weekly</option><option value="month">Monthly</option></select></label><label>Metric <select id="overview-platform-measure"><option value="completing_player_ids">Completing player IDs</option><option value="active_player_ids">Active player IDs</option><option value="completions">Completed runs</option><option value="starts">Starts</option></select></label></div><div id="overview-platform-trends">Loading player trends…</div></section></section>'+
    '<section aria-labelledby="overview-retention-heading" class="overview-priority"><div class="overview-section-heading"><h2 id="overview-retention-heading">Retention</h2><span class="overview-date-note">First Daily completed: '+escape(dateLabel(from))+' – '+escape(dateLabel(day))+'</span></div><div id="overview-retention">'+loading('return rates')+'</div><p><a href="?area=players">View retention</a></p></section>'+
    '<section class="overview-panel"><details class="admin-method" id="overview-sponsor-details"><summary>Sponsorship inventory (internal)</summary><label>Format <select id="overview-sponsor-format"><option value="all">All Dailies</option><option value="mixed">Regular</option><option value="latest">Latest Set</option><option value="powered-cube">Powered Cube</option></select></label> <label>Platform <select id="overview-sponsor-platform"><option value="all">All platforms</option><option value="web">Web</option><option value="ios">iOS</option><option value="android">Android</option><option value="native_unknown">Native, OS unknown</option><option value="unknown">Unknown</option></select></label><div id="overview-sponsor-report">Open to load the last 30 complete Pacific days.</div></details></section>'+
    '<section aria-labelledby="overview-campaigns-heading" class="overview-panel"><div class="overview-section-heading"><h2 id="overview-campaigns-heading">Acquisition</h2><a href="?area=growth">Marketing &amp; Growth</a></div><div id="overview-campaigns">'+loading('campaign results')+'</div></section>'+
    '<details class="overview-more" id="overview-operations-details"><summary>Operations and technical details</summary>'+
    '<section class="overview-panel" aria-labelledby="overview-attention-heading"><h2 id="overview-attention-heading">Operational status</h2><div class="overview-attention-grid">'+
      '<article class="overview-panel"><h3>Player reports</h3><div id="overview-reports">'+loading('reports')+'</div><a href="?area=reports" id="admin-reports-link">Review reports</a></article>'+
      '<article class="overview-panel"><h3>Game data</h3><div id="overview-operations">'+loading('set status')+'</div><a href="?area=corpus">Open Sets &amp; Data</a></article>'+
      '<article class="overview-panel"><h3>Publishing</h3><div id="overview-creators">'+loading('publication status')+'</div><a href="?area=publishing">Open Publishing</a></article>'+
    '</div></section>'+
      '<section aria-labelledby="overview-health-heading" class="overview-panel"><h2 id="overview-health-heading">Site health</h2><div id="overview-health">'+loading('site checks')+'</div></section>'+
      '<section aria-labelledby="overview-today-heading" class="overview-panel"><h2 id="overview-today-heading">Current game-date activity</h2><time datetime="'+day+'">'+escape(dateLabel(day))+' · Pacific</time><div id="overview-activity">'+loading('today activity')+'</div></section>'+
      '<section aria-labelledby="overview-accounts-heading" class="overview-panel"><h2 id="overview-accounts-heading">Account totals</h2><div id="overview-accounts">'+loading('accounts')+'</div><a href="?area=users">Open Users</a></section>'+
      '<section aria-labelledby="overview-dailies-heading" class="overview-panel"><h2 id="overview-dailies-heading">Current Dailies</h2><div class="overview-dailies"><a href="/?game=draft-run&daily=1">Regular Daily</a><a href="/?game=draft-run&set=powered-cube&daily=1">Powered Cube</a><a href="/?game=draft-run&set=latest&daily=1">Latest Set</a></div></section>'+
    '</details>'+
    '<details class="overview-more"><summary>Other admin tools</summary><div class="overview-tools">'+
      tool('insights','Check difficulty, scoring and puzzle quality.')+
      tool('users','Search accounts, public usernames and access.')+
      tool('campaign-links','Create and reuse tracked links.')+
      tool('creator-challenges','Publish and review creator runs.')+
      (role==='owner'?tool('patreon','Check Patreon connection and post verification.'):'')+
      (role==='owner'&&sponsorships?tool('sponsorships','Manage sponsored Dailies and scheduled placements.'):'')+
      (role==='owner'?tool('team','Administrator access and audit history.'):'')+
    '</div></details>'+
    '<p class="overview-footnote">Pacific game dates. Unavailable values are not zero.</p>'+
  '</section>';
}

// Read-only composition of existing endpoints. Never fetch Team membership or
// publish, activate, retry, or moderate anything from the dashboard.
export async function renderOverview(root,request,{role='admin',isCurrent=()=>true,onRefresh,now=new Date(),serviceRelease=null,sponsorships=false}={}) {
  root.innerHTML=overviewMarkup({role,now,sponsorships});
  const overview=root.querySelector('#admin-overview');
  const active=()=>isCurrent()&&root.querySelector('#admin-overview')===overview;
  const refresh=root.querySelector('#overview-refresh');
  refresh.onclick=()=>{if(active())onRefresh?.();};
  const {day,from}=overviewWindow(now);
  const today=new URLSearchParams({from:day,to:day});
  const recent=new URLSearchParams({from,to:day});
  const section=async(id,path,render,{optional=false}={})=>{
    const target=root.querySelector('#'+id);
    try {
      const data=await request(path);
      if(active())target.innerHTML=render(data);
    } catch(error) {
      if(!active())return;
      if(!optional&&(error?.status===401||error?.status===403))throw error;
      target.innerHTML='<p class="overview-status unknown" role="status">Temporarily unavailable. Refresh or open the full section.</p>';
    }
  };
  const platformScope=root.querySelector('#overview-platform-scope'),platformDays=root.querySelector('#overview-platform-days'),platformFormat=root.querySelector('#overview-platform-format'),platformFilter=root.querySelector('#overview-platform-filter'),platformTarget=root.querySelector('#overview-platforms');
  const platformCustom=root.querySelector('#overview-platform-custom'),platformFrom=root.querySelector('#overview-platform-from'),platformTo=root.querySelector('#overview-platform-to');
  const trendTarget=root.querySelector('#overview-platform-trends'),trendPeriod=root.querySelector('#overview-platform-period'),trendMeasure=root.querySelector('#overview-platform-measure');
  let platformData=null,platformRequest=0,trendData=null,trendSerial=0;
  const platformDates=()=>{
    if(platformDays.value==='custom'){
      const from=platformFrom.value,to=platformTo.value;
      if(!from||!to||from>to||to>day||(Date.parse(to)-Date.parse(from))/86400000>=366)throw Error('Choose up to 366 days ending no later than today.');
      return new URLSearchParams({from,to,scope:platformScope.value});
    }
    const start=new Date(day+'T12:00:00Z');start.setUTCDate(start.getUTCDate()-Number(platformDays.value)+1);
    return new URLSearchParams({from:start.toISOString().slice(0,10),to:day,scope:platformScope.value});
  };
  const showTrends=()=>{if(active()&&trendData)trendTarget.innerHTML=platformTrendsMarkup(trendData,platformFormat.value,platformFilter.value,trendPeriod.value,trendMeasure.value);};
  const loadTrends=async()=>{
    const serial=++trendSerial;trendData=null;trendTarget.innerHTML=loading('platform trends');
    try{const data=await request('/v1/admin/overview/platform-trends?'+platformDates());if(active()&&serial===trendSerial){trendData=data;showTrends();}}
    catch{if(active()&&serial===trendSerial)trendTarget.textContent='Platform trends unavailable or invalid date range.';}
  };
  trendPeriod.onchange=trendMeasure.onchange=showTrends;
  const showPlatforms=()=>{
    if(active()&&platformData)platformTarget.innerHTML=platformsMarkup(platformData,platformFormat.value,platformFilter.value);
    showTrends();
  };
  const loadPlatforms=async()=>{
    const requestId=++platformRequest;
    platformData=null;
    platformTarget.innerHTML=loading('platform activity');
    platformCustom.hidden=platformDays.value!=='custom';
    if(platformDays.value==='90'&&trendPeriod.value==='day')trendPeriod.value='week';
    void loadTrends();
    try {
      const data=await request('/v1/admin/overview/platforms?'+platformDates());
      if(active()&&requestId===platformRequest){platformData=data;showPlatforms();}
    }catch(error){
      if(active()&&requestId===platformRequest)platformTarget.innerHTML='<p class="overview-status unknown" role="status">Platform activity temporarily unavailable.</p>';
    }
  };
  const sponsorDetails=root.querySelector('#overview-sponsor-details'),sponsorTarget=root.querySelector('#overview-sponsor-report'),sponsorFormat=root.querySelector('#overview-sponsor-format'),sponsorPlatform=root.querySelector('#overview-sponsor-platform');
  let sponsorData=null,sponsorSerial=0;
  const showSponsor=()=>{if(active()&&sponsorDetails.open&&sponsorData)sponsorTarget.innerHTML=sponsorInventoryMarkup(sponsorData,sponsorFormat.value,sponsorPlatform.value);};
  const loadSponsor=async()=>{
    const serial=++sponsorSerial;
    sponsorData=null;sponsorTarget.innerHTML=loading('sponsorship inventory');
    const end=new Date(day+'T12:00:00Z');end.setUTCDate(end.getUTCDate()-1);
    const start=new Date(end);start.setUTCDate(start.getUTCDate()-29);
    const qs=new URLSearchParams({from:start.toISOString().slice(0,10),to:end.toISOString().slice(0,10)});
    try{const data=await request('/v1/admin/overview/sponsor-inventory?'+qs);
      if(active()&&serial===sponsorSerial&&sponsorDetails.open){sponsorData=data;showSponsor();}}
    catch{if(active()&&serial===sponsorSerial&&sponsorDetails.open)sponsorTarget.textContent='Sponsorship inventory unavailable.';}
  };
  sponsorDetails.ontoggle=()=>{if(sponsorDetails.open)void loadSponsor();else ++sponsorSerial;};
  sponsorFormat.onchange=showSponsor;sponsorPlatform.onchange=showSponsor;
  platformScope.onchange=()=>{platformFormat.value='all';return loadPlatforms();};
  platformDays.onchange=loadPlatforms;
  platformFrom.onchange=platformTo.onchange=()=>{if(platformDays.value==='custom')void loadPlatforms();};
  platformFormat.onchange=showPlatforms;
  platformFilter.onchange=showPlatforms;
  await Promise.all([
    loadPlatforms(),
    section('overview-trends','/v1/admin/overview/trends',trendsMarkup,{optional:true}),
    section('overview-health','/v1/admin/overview/health',data=>healthMarkup(data,serviceRelease),{optional:true}),
    section('overview-campaigns','/v1/admin/campaign-performance?'+recent,data=>{
      const rows=data?.rows;
      if(!Array.isArray(rows))throw Error('Missing campaign summary');
      const top=rows.filter(row=>Number(row.daily_completions)>0).sort((a,b)=>Number(b.daily_completions)-Number(a.daily_completions)).slice(0,5);
      return top.length?'<div class="scroll"><table><thead><tr><th>Source / campaign</th><th>Daily completions</th></tr></thead><tbody>'+
        top.map(row=>'<tr><th>'+escape(String(row.source||'direct')+(row.campaign&&row.campaign!=='(none)'?' / '+row.campaign:''))+'</th><td>'+count(row.daily_completions)+'</td></tr>').join('')+
        '</tbody></table></div><p class="subpage-help">Dailies credited to the first promotion recorded for each player. This does not show how many visitors became players.</p>':
        '<p>No Dailies credited to tracked promotions in the last 30 days.</p>';
    },{optional:true}),
    section('overview-activity','/v1/admin/measurements?'+today+'&corpus=all',data=>{
      if(!data.summary)throw Error('Missing activity summary');
      const s=data.summary,f=data.share_funnel||{},href='?area=insights&'+today;
      return `<div class="overview-metrics">${metric('Observed players',count(s.players),href,'Viewed at least one draft decision')}${metric('Completed / observed runs',`${count(s.completed_runs)} / ${count(s.runs)}`,href)}${metric('Share-link arrivals',count(f.arrivals),href,'Best-effort client analytics')}${metric('Share arrival to Daily start',percent(f.start_pct),href,`${count(f.starts)} attributed starts`)}</div><p class="overview-footnote">Today\'s first-encounter decision viewers on every corpus version, with QA excluded, including unfinished runs. These are neither site visitors nor the Users page\'s completed-run players: identity grouping and Daily date attribution also differ. Do not subtract the counts to estimate abandonment. Open Insights for detailed filters or Users for completed-run activity.</p>`;
    }),
    section('overview-reports','/v1/admin/player-reports/summary',data=>{
      const d=data.summary?.decisions,p=data.summary?.profiles;
      if(!d||!p||number(d.open)===null||number(p.open)===null)throw Error('Missing report summary');
      const total=number(d.open)+number(p.open),broken=number(d.broken_open);
      return `<p class="overview-status ${total?'warning':'ready'}">${count(total)} open reports</p><p>${count(d.open)} decision reports &middot; <a href="?area=reports&kind=profiles">${count(p.open)} profile reports</a></p><p>${broken===null?'Urgent report count unavailable':`${count(broken)} marked something broken`}</p>`;
    }),
    section('overview-operations','/v1/admin/corpus',data=>{
      if(!Array.isArray(data.sets))throw Error('Missing corpus summary');
      const status=servingSummary(data.readiness),live=data.sets.filter(s=>s.status==='Live');
      const newest=live.filter(s=>yes(s.regular_run)&&s.release_date&&s.release_date<=day).sort((a,b)=>b.release_date.localeCompare(a.release_date)||a.set_id.localeCompare(b.set_id))[0];
      return `<p class="overview-status ${status.kind}">${escape(status.text)}</p><p>${count(live.length)} live ${live.length===1?'set':'sets'} &middot; ${count(data.sets.filter(s=>s.status==='Candidate').length)} candidates</p>${newest?`<p>Newest live set: <strong>${escape(newest.set_name||newest.set_id)}</strong></p>`:''}<p class="muted">Making a set Live does not change today's Dailies.</p>`;
    }),
    section('overview-creators','/v1/admin/creator-challenges?limit=100',data=>{
      if(!Array.isArray(data.challenges))throw Error('Missing creator summary');
      const challenges=data.challenges,failed=challenges.filter(c=>c.status==='failed'||c.status==='retired'&&c.publication_detail?.live_verified!==true).length;
      const pending=challenges.filter(c=>['draft','publishing'].includes(c.status)).length;
      return `<p class="overview-status ${failed?'warning':'ready'}">${failed?`${count(failed)} publication ${failed===1?'operation needs':'operations need'} attention`:'No failed publication operations'}</p><p>${count(challenges.filter(c=>c.status==='published').length)} published &middot; ${count(pending)} draft or publishing</p><p class="muted">Most recent 100 challenges.</p>`;
    }),
    section('overview-accounts','/v1/admin/users?summary_only=1',data=>{
      const s=data.summary;if(!s)throw Error('Missing account summary');
      return `<dl class="overview-facts"><dt>Accounts</dt><dd>${count(s.total)}</dd><dt>New in 30 days</dt><dd>${count(s.new_30d)}</dd><dt>Active in 30 days</dt><dd>${count(s.active_30d)}</dd><dt>Premium access</dt><dd>${count(s.paid)}</dd><dt>Username attention</dt><dd>${count(s.username_attention)}</dd></dl>`;
    }),
    section('overview-retention','/v1/admin/measurements/habits?'+recent,data=>{
      const rows=data.habit_metrics?.cohorts;if(!Array.isArray(rows))throw Error('Missing cohort summary');
      const first=rows.length&&rows.every(row=>number(row.cohort_people)!==null)?rows.reduce((sum,row)=>sum+number(row.cohort_people),0):null;
      const next=cohortRate(rows,'next_day'),seven=cohortRate(rows,'seven_day');
      return '<div class="overview-metrics">'+
        metric('First-time Daily players',first===null?'Unavailable':count(first),'?area=players','First completed Daily in 30 days')+
        metric('Next-day return',percent(next.rate),'?area=players',count(next.returned)+' / '+count(next.mature)+' eligible players')+
        metric('7-day return',percent(seven.rate),'?area=players',count(seven.returned)+' / '+count(seven.mature)+' eligible players')+
        '</div><details class="admin-method"><summary>How returns are counted</summary><p>Return rates count only players who have had enough time to come back. Linked accounts count as one person; guests count by browser. Test and admin play is excluded.</p></details>';
    }),
  ]);
}
