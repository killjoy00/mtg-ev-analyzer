import {gameDateKey} from '../game-date.mjs';

const escape=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const number=value=>value===null||value===undefined||value===''||!Number.isFinite(Number(value))?null:Number(value);
const count=value=>number(value)===null?'Unavailable':number(value).toLocaleString();
const percent=value=>number(value)===null?'Not enough data':`${number(value).toLocaleString(undefined,{maximumFractionDigits:1})}%`;
export function dateLabel(value){
  if(typeof value!=='string'||! /^\d{4}-\d{2}-\d{2}$/.test(value))return 'Unavailable';
  const date=new Date(value+'T12:00:00Z');
  return Number.isFinite(date.getTime())?date.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}):'Unavailable';
}

export const ADMIN_AREAS=Object.freeze({
  insights:'Puzzle Performance',reports:'Player Feedback',corpus:'Sets & Data',users:'Users',
  players:'Players & Retention',growth:'Marketing & Growth',publishing:'Publishing',
  'campaign-links':'Campaign Links','creator-challenges':'Creator Challenges',team:'Settings',
  patreon:'Patreon Publishing',sponsorships:'Sponsorships',flashback:'Flashback Drafts',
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
    '<details class="admin-method"><summary>Weekly breakdown and definitions</summary>'+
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
export function platformTrendsMarkup(data,environment='all',platform='all',period='week',measure='completing_player_ids',{compact=false}={}){
  if(!Array.isArray(data?.rows)||!['day','week','month'].includes(period))throw Error('Missing platform trends');
  const found=data.rows.filter(r=>r.period===period&&r.environment===environment&&r.platform===platform).sort((a,b)=>String(a.period_start).localeCompare(String(b.period_start)));
  const measures={completing_player_ids:'Completing player IDs',active_player_ids:'Active player IDs',completions:'Completed runs',starts:'Starts'};
  if(!Object.hasOwn(measures,measure))throw Error('Invalid measure');
  if(compact)return activityChart(found.map(r=>({date:r.period_start,value:r[measure]})),{label:measures[measure],period})+'<details class="admin-method"><summary>Chart values</summary><div class="scroll"><table><thead><tr><th>Period start</th><th>Players</th></tr></thead><tbody>'+found.map(r=>'<tr><th>'+escape(dateLabel(r.period_start))+'</th><td>'+count(r[measure])+'</td></tr>').join('')+'</tbody></table></div></details>';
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
export function socialEvidenceLabel(row) {
  if(!row)return 'Unavailable';
  if(row.status==='not_configured')return 'Not connected';
  if(row.status==='draft')return 'Draft — not booked';
  if(row.status==='outside_window')return 'Outside recent evidence window';
  if(row.status!=='available')return 'Unavailable';
  if(row.complete===true&&row.publications!=null)return count(row.publications);
  return row.observed_publications!=null?'At least '+count(row.observed_publications)+' observed':'Unavailable';
}
export function socialMetricSummary(row){
  if(row?.status!=='available')return 'Unavailable';
  const labels={views:'lifetime views',likes:'likes',comments:'comments',reposts:'reposts',replies:'replies',quotes:'quotes'};
  const entries=Object.entries(labels).filter(([key])=>Object.hasOwn(row.metrics||{},key));
  return entries.length?entries.map(([key,label])=>label+': '+count(row.metrics[key])).join(' · '):'Unavailable';
}
export function socialInventoryMarkup(social) {
  return '<h3>Featured social sponsorship</h3><div class="scroll"><table><thead><tr><th scope="col">Channel</th><th scope="col">Public channel posts</th><th scope="col">Provider metrics on those posts</th></tr></thead><tbody>'+
    [['bluesky','Bluesky'],['youtube','YouTube Shorts']].map(([channel,label])=>{
      const row=social?.find?.(r=>r.channel===channel);
      return '<tr><th scope="row">'+label+'</th><td>'+escape(socialEvidenceLabel(row))+'</td><td>'+escape(socialMetricSummary(row))+'</td></tr>';
    }).join('')+'</tbody></table></div><p class="subpage-help">Planning: public channel posts published in the selected date range, with current lifetime provider counts. Not sponsored delivery. Bluesky does not expose impressions; no social audience is included in tracked player-ID reach. Campaign-linked public credits appear in the campaign report.</p>';
}
export function sponsorInventoryMarkup(data,environment='all',platform='all') {
  if(!Array.isArray(data?.rows)||data.internal_only!==true)throw Error('Missing inventory');
  const table=(stage,format=environment)=>{
    const rows=data.rows.filter(r=>r.stage===stage&&r.environment===format&&(platform==='all'||r.platform===platform));
    if(!rows.length)return '<p>No placement checks observed for this selection.</p>';
    return '<div class="scroll"><table><thead><tr><th>Platform</th><th>Checked player-day/placement buckets</th><th>Player IDs</th><th>Membership eligible</th><th>Eligible player IDs</th><th>Ad-free</th><th>Blocked</th><th>Unknown eligibility</th></tr></thead><tbody>'+
      Object.keys(PLATFORM_LABELS).filter(key=>platform==='all'||key===platform).map(key=>{
        const r=rows.find(row=>row.platform===key);
        return '<tr><th scope="row">'+escape(PLATFORM_LABELS[key])+'</th>'+['opportunities','player_ids','membership_eligible','eligible_player_ids','ad_free','blocked','unknown'].map(k=>'<td>'+count(r?.[k])+'</td>').join('')+'</tr>';
      }).join('')+'</tbody></table></div>';
  };
  const resultRows=data.rows.filter(r=>r.stage==='result'&&r.environment===environment);
  const eligible=key=>number(resultRows.find(r=>r.platform===key)?.membership_eligible);
  const web=eligible('web'),unknown=eligible('unknown'),total=eligible('all');
  const nativeValues=['ios','android','native_unknown'].map(eligible);
  // SQL emits no platform group if it has no observations. Display those
  // rows as unavailable; an observed all-platform total can reconcile sums.
  const native=nativeValues.some(v=>v!==null)?nativeValues.reduce((n,v)=>n+(v??0),0):null;
  const known=web!==null&&native!==null?web+native:null;
  const slotTable=(slot,label)=>'<h3>'+label+'</h3>'+
    (Array.isArray(data.measured_in_app_slots)&&data.measured_in_app_slots.includes(slot)?table(slot,'all'):
      '<p>Measurement unavailable on the connected backend.</p>');
  return '<p>Internal planning only · '+escape(dateLabel(data.from))+' – '+escape(dateLabel(data.to))+'</p>'+
    '<p>Observed eligible result-placement checks for this format: web <strong>'+count(web)+'</strong>; native <strong>'+count(native)+'</strong>; unknown platform <strong>'+count(unknown)+'</strong> (total '+count(total)+'). Native share of known checked inventory: '+(known>0?percent(100*native/known):'—')+'. These are not all completed Dailies.</p>'+
    (environment==='all'?'<h3>Daily home banner checks</h3>'+table('home_banner','all')+
      slotTable('presenting_home','Presenting-partner header checks')+slotTable('leaderboard','Leaderboard attribution checks'):'<p class="subpage-help">Shared header, banner and leaderboard checks are shown under All Dailies.</p>')+
    '<h3>Format home placement checks</h3>'+table('format_home')+
    '<h3>Daily results opportunities</h3>'+table('result')+
    (environment==='all'?socialInventoryMarkup(data.social):'')+
    '<p class="subpage-help">The eligibility tables group passive and delivery checks. Repeat checks are deduplicated by player, Pacific day, placement and platform; mixed eligibility is blocked. New clients can check placements independently of paid delivery. Unavailable means no observed row, not a measured zero. Other ad providers are not measured here. No historical or missing-state estimate. Rendered ads, viewability and clicks are in the campaign report.</p>'+
    '<p>'+escape(data.planning?.available?'Sitewide 30-day observed eligible result-placement checks: '+count(data.planning.eligible_result_placement_checks):'Sponsor-shareable estimate withheld: '+(data.planning?.reason||'Insufficient coverage.'))+'</p>';
}

export function overviewCounts(trends,platformData){
  const current=trends?.weekly?.find(x=>x.label==='current'),previous=trends?.weekly?.find(x=>x.label==='previous');
  const latest=(trends?.daily||[]).slice().sort((a,b)=>String(a.label).localeCompare(String(b.label))).at(-1);
  const thirty=platformData?.rows?.find(r=>r.environment==='all'&&r.platform==='all');
  return '<div class="overview-metrics overview-counts">'+
    metric('Daily players · latest day',count(latest?.daily_players),'?area=players',latest?dateLabel(latest.label)+' · in progress':'Pacific game date')+
    metric('Daily players · 7 days',count(current?.daily_players),'?area=players',trendChange(current?.daily_players,previous?.daily_players)+' vs previous 7 days')+
    metric('Daily players · 30 days',count(thirty?.completing_player_ids),'?area=players','Distinct IDs in the last 30 Pacific dates')+'</div>';
}
export function compactPlatformMarkup(data,environment='all',platform='all'){
  if(!Array.isArray(data?.rows))throw Error('Missing platform summary');
  const keys=Object.keys(PLATFORM_LABELS).filter(key=>platform==='all'||key===platform);
  return '<div class="overview-chart-period">'+escape(dateLabel(data.from))+' – '+escape(dateLabel(data.to))+'</div>'+
    '<div class="scroll"><table><thead><tr><th scope="col">Platform</th><th scope="col">Players</th><th scope="col">Runs</th></tr></thead><tbody>'+
    keys.map(key=>{
      const r=data.rows.find(row=>row.environment===environment&&row.platform===key);
      return '<tr><th scope="row">'+escape(key==='all'?'Total':PLATFORM_LABELS[key])+'</th><td>'+count(r?.completing_player_ids)+'</td><td>'+count(r?.run_completions)+'</td></tr>';
    }).join('')+'</tbody></table></div><p class="overview-footnote">Players are distinct completing IDs; platform rows may overlap.</p>';
}
export function activityMarkup({now=new Date(),detailed=false}={}){
  const {day,from}=overviewWindow(now);
  return '<section class="overview-activity" aria-labelledby="overview-platforms-heading">'+
    '<h2 id="overview-platforms-heading">'+(detailed?'Detailed activity':'Player activity')+'</h2><div class="filters admin-report-filters">'+
    (detailed?'<label>Run type <select id="overview-platform-scope"><option value="daily">Dailies</option><option value="practice">Practice</option><option value="shared">Friend challenges</option><option value="creator">Creator challenges</option><option value="all">All runs</option></select></label>':'')+
    '<label>Window <select id="overview-platform-days"><option value="7">7 days</option><option value="14">14 days</option><option value="30" selected>30 days</option><option value="90">90 days</option><option value="custom">Custom range</option></select></label>'+
    '<span id="overview-platform-custom" hidden><label>From <input type="date" id="overview-platform-from" max="'+escape(day)+'" value="'+escape(from)+'"></label> <label>To <input type="date" id="overview-platform-to" max="'+escape(day)+'" value="'+escape(day)+'"></label></span>'+
    '<label>Format <select id="overview-platform-format"><option value="all">All formats</option><option value="mixed">Regular</option><option value="latest">Latest Set</option><option value="powered-cube">Powered Cube</option>'+(detailed?'<option value="custom">Custom practice</option>':'')+'</select></label>'+
    '<label>Platform <select id="overview-platform-filter"><option value="all">All platforms</option><option value="web">Web</option><option value="ios">iOS</option><option value="android">Android</option><option value="native_unknown">Native, OS unknown</option><option value="unknown">Unknown</option></select></label>'+
    '<label>Group by <select id="overview-platform-period"><option value="day" selected>Day</option><option value="week">Week</option><option value="month">Month</option></select></label>'+
    (detailed?'<label>Metric <select id="overview-platform-measure"><option value="completing_player_ids">Completing player IDs</option><option value="active_player_ids">Active player IDs</option><option value="completions">Completed runs</option><option value="starts">Starts</option></select></label>':'')+'</div>'+
    '<div class="overview-activity-layout"><div class="overview-chart-area"><div id="overview-platform-trends">'+loading('player activity')+'</div></div><div class="overview-platform-area"><h3>Platform breakdown</h3><div id="overview-platforms">'+loading('platform activity')+'</div></div></div>'+
    (detailed?'<div id="overview-weekly-detail">'+loading('weekly detail')+'</div>':'<a class="overview-detail-link" href="?area=players">Detailed activity and retention</a>')+'</section>';
}
export function pickDeliveryText(stats){
  if(number(stats?.picks)===null)return 'Pick recovery temporarily unavailable.';
  if(number(stats.picks)===0)return 'No picks reported yet.';
  const rate=value=>number(value)===null?'Unavailable':number(value).toLocaleString(undefined,{maximumFractionDigits:2})+'%';
  const failed=count(stats.failures)+' of '+count(stats.picks)+' reported picks failed on the first attempt ('+rate(stats.failure_pct)+').';
  return failed+(number(stats.failures)>0?' Players recovered '+count(stats.recovered)+' of those picks ('+rate(stats.recovery_pct)+').':'');
}

export function overviewMarkup(){
  return '<section class="admin-overview" id="admin-overview">'+
    '<header class="overview-heading"><h1>Overview</h1><button type="button" class="secondary" id="overview-refresh">Refresh</button></header>'+
    '<section aria-labelledby="overview-trends-heading"><h2 class="overview-sr-only" id="overview-trends-heading">Player counts</h2><div id="overview-trends">'+loading('player counts')+'</div></section>'+
    '<div id="overview-activity-panel" class="overview-panel"></div>'+
    '<section aria-labelledby="overview-retention-heading" class="overview-retention-strip"><h2 id="overview-retention-heading">Retention <small>Last 30 days</small></h2><div id="overview-retention">'+loading('return rates')+'</div><a href="?area=players">View retention</a></section>'+
    '<details class="admin-method" id="overview-pick-delivery"><summary>Pick recovery · Last 30 days</summary><p role="status"></p><p class="subpage-help">Includes Daily, Practice and shared runs reported by supported clients. A saved pick confirmed after an interruption counts as recovered. Offline clients may miss reports. Dates use Pacific time.</p></details>'+
    '<p class="overview-footnote">Daily counts use Pacific game dates and distinct completing player IDs. Today may be incomplete.</p></section>';
}
export async function renderActivity(root,request,{detailed=false,now=new Date(),isCurrent=()=>true,onAccessError,initialPlatforms}={}){
  root.innerHTML=activityMarkup({now,detailed});
  const view=root.querySelector('.overview-activity');
  const active=()=>isCurrent()&&root.isConnected&&root.querySelector('.overview-activity')===view;
  const expired=error=>{if(error?.status===401||error?.status===403){onAccessError?.(error);return !!onAccessError;}return false;};
  const {day}=overviewWindow(now);
  const platformScope=root.querySelector('#overview-platform-scope')||{value:'daily'},platformDays=root.querySelector('#overview-platform-days'),platformFormat=root.querySelector('#overview-platform-format'),platformFilter=root.querySelector('#overview-platform-filter'),platformTarget=root.querySelector('#overview-platforms');
  const platformCustom=root.querySelector('#overview-platform-custom'),platformFrom=root.querySelector('#overview-platform-from'),platformTo=root.querySelector('#overview-platform-to');
  const trendTarget=root.querySelector('#overview-platform-trends'),trendPeriod=root.querySelector('#overview-platform-period'),trendMeasure=root.querySelector('#overview-platform-measure')||{value:'completing_player_ids'};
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
  const showTrends=()=>{if(active()&&trendData)trendTarget.innerHTML=platformTrendsMarkup(trendData,platformFormat.value,platformFilter.value,trendPeriod.value,trendMeasure.value,{compact:!detailed});};
  const loadTrends=async()=>{
    const serial=++trendSerial;trendData=null;trendTarget.innerHTML=loading('platform trends');
    try{const data=await request('/v1/admin/overview/platform-trends?'+platformDates());if(active()&&serial===trendSerial){trendData=data;showTrends();}}
    catch(error){if(active()&&serial===trendSerial){if(expired(error))return;trendTarget.textContent='Platform trends unavailable or invalid date range.';}}
  };
  trendPeriod.onchange=trendMeasure.onchange=showTrends;
  const showPlatforms=()=>{
    if(active()&&platformData)platformTarget.innerHTML=(detailed?platformsMarkup:compactPlatformMarkup)(platformData,platformFormat.value,platformFilter.value);
    showTrends();
  };
  const loadPlatforms=async()=>{
    const requestId=++platformRequest;
    platformData=null;
    platformTarget.innerHTML=loading('platform activity');
    platformCustom.hidden=platformDays.value!=='custom';
    if(platformDays.value==='90'&&trendPeriod.value==='day')trendPeriod.value='week';
    const trendJob=loadTrends();
    try {
      const dates=platformDates();
      const data=await (initialPlatforms&&requestId===1?initialPlatforms:request('/v1/admin/overview/platforms?'+dates));
      if(active()&&requestId===platformRequest){platformData=data;showPlatforms();}
    }catch(error){
      if(active()&&requestId===platformRequest&&!expired(error))platformTarget.innerHTML='<p class="overview-status unknown" role="status">Platform activity temporarily unavailable.</p>';
    }
    await trendJob;
  };
  platformScope.onchange=()=>{platformFormat.value='all';return loadPlatforms();};
  platformDays.onchange=loadPlatforms;
  platformFrom.onchange=platformTo.onchange=()=>{if(platformDays.value==='custom')void loadPlatforms();};
  platformFormat.onchange=showPlatforms;
  platformFilter.onchange=showPlatforms;

  const jobs=[loadPlatforms()];
  if(detailed)jobs.push(request('/v1/admin/overview/trends').then(data=>{if(active())root.querySelector('#overview-weekly-detail').innerHTML=trendsMarkup(data);}).catch(error=>{if(active()&&!expired(error))root.querySelector('#overview-weekly-detail').textContent='Weekly detail unavailable.';}));
  await Promise.all(jobs);
}
const slotTitles={home_banner:'Daily home banner',presenting_home:'Presenting partner',leaderboard:'Leaderboard'};
const formatTitles={mixed:'Regular',latest:'Latest Set','powered-cube':'Powered Cube'};
for(const [key,label] of Object.entries(formatTitles)){
  slotTitles['format_home:'+key]=label+' home';
  slotTitles['daily_result:'+key]=label+' results';
}
const decimal=n=>number(n)===null?'Unavailable':Number(n).toLocaleString('en-US',{maximumFractionDigits:2});
export function durationLabel(value){
  const n=number(value);
  if(n===null||n<0)return 'Unavailable';
  const total=Math.round(n);
  if(total<60)return `${total} sec`;
  const hours=Math.floor(total/3600),minutes=Math.floor((total%3600)/60),secs=total%60;
  if(hours>0)return minutes?`${hours} hr ${minutes} min`:`${hours} hr`;
  return secs?`${minutes} min ${secs} sec`:`${minutes} min`;
}
const divide=(a,b)=>number(a)!==null&&Number(b)>0?a/b:null;
const grid=(headers,body)=>'<div class="scroll"><table><thead><tr>'+headers.map(h=>'<th scope="col">'+escape(h)+'</th>').join('')+
  '</tr></thead><tbody>'+body.map(row=>'<tr><th scope="row">'+escape(row[0])+'</th>'+row.slice(1).map(x=>'<td>'+escape(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
export function inventoryForecast(row,days){
  if(days<7||Number(row.days)!==days||Number(row.reach)<10||!Array.isArray(row.daily)||row.daily.length!==days)return null;
  const free=30-Number(row.reserved);
  const low=row.daily.map(r=>Number(r.visible)).sort((a,b)=>a-b)[Math.floor(days/4)];
  return {projected:Math.floor(row.gross*30/days),available:Math.floor(row.gross*free/days),
    cautious:row.visible>0?Math.floor(low*free):null};
}
export function trafficMarkup(data,environment='all',platform='all'){
  if(!data?.internal_only||!data.traffic||!Array.isArray(data.visits))return '';
  const {periods=[],daily=[],breakdown=[]}=data.traffic;
  const current=periods?.find(p=>p.current_window),previous=periods?.find(p=>!p.current_window);
  const days=1+(Date.parse(data.to)-Date.parse(data.from))/86400000;
  const metrics=[
    ['Page views (web)','views'],['Home, result and leaderboard screen visits','screen_visits'],['Visitor IDs (web)','visitors'],['Browser sessions (web)','sessions'],
    ['Views per session (web)',r=>divide(r.views,r.sessions)],['Returning visitors (web)',r=>divide(r.repeat_visitors,r.visitors),'%'],
    ['Active time per measured session (web)','seconds','duration'],['Games completed','games'],
    ['Games per visitor ID (web visitors)',r=>divide(r.browser_games,r.visitors)],['Games per session (web)',r=>divide(r.browser_games,r.sessions)],
    ['Active player IDs','players'],['Average daily players','avg_daily'],['Playing days per player','days_played'],
    ['Daily starts','starts'],['Daily completions','finishes'],['Completions / starts',r=>divide(r.finishes,r.starts),'%'],
    ['Leaderboard views','boards'],['Profile views','profiles'],['Archive views','archives']
  ];
  const audit=metrics.map(([label,key,unit])=>{
    const value=p=>!p?null:number(typeof key==='function'?key(p):p[key]);
    const a=value(current),b=value(previous);
    const fmt=v=>unit==='%'?(v===null?'Not enough data':percent(v*100)):unit==='duration'?durationLabel(v):decimal(v);
    const change=unit==='%'?(a!==null&&b!==null?((a-b)*100>=0?'+':'')+((a-b)*100).toFixed(1)+' pp':'Unavailable'):trendChange(a,b);
    return [label,fmt(a),fmt(b),change];
  });
  const region=new Intl.DisplayNames(['en'],{type:'region'});
  const distribution=[['platform','Web page views by platform'],['country','Web page views by country'],['source','Acquisition touches by source']].map(([kind,title])=>{
    const items=breakdown?.filter(r=>r.kind===kind).slice(0,10)||[];
    const name=k=>kind==='platform'?PLATFORM_LABELS[k]||'Unknown':kind==='country'&&/^[A-Z]{2}$/.test(k)?region.of(k):k;
    return '<h4>'+title+'</h4>'+(items.length?grid(['Group','Count'],items.map(r=>[name(r.label),count(r.n)])):'<p>No reportable groups yet.</p>');
  }).join('');
  const slots=Object.keys(slotTitles).filter(s=>environment==='all'||s.endsWith(':'+environment));
  const bySlot=s=>data.visits.find(r=>r.slot===s&&r.platform===platform);
  const reservedDays=s=>bySlot(s)?.reserved??data.visits.find(r=>r.slot===s&&r.reserved!=null)?.reserved;
  const delivery=slots.map(s=>{
    const r=bySlot(s);
    return [slotTitles[s],count(r?.checks),count(r?.gross),count(r?.visible),count(r?.reach),decimal(divide(r?.gross,r?.reach)),decimal(divide(r?.player_days,r?.days)),count(r?.days)];
  });
  const projection=slots.map(s=>{
    const r=bySlot(s),f=r&&inventoryForecast(r,days);
    return [slotTitles[s],decimal(divide(r?.gross,days)),count(f?.projected),count(reservedDays(s)),count(f?.available),count(f?.cautious)];
  });
  return '<h3>Audience and traffic</h3><p>'+escape(dateLabel(data.from))+' – '+escape(dateLabel(data.to))+' · Pacific time · All formats (web-only rows labeled)</p>'+
    grid(['Metric','Selected period','Previous '+days+' days','Change'],audit)+
    '<p class="subpage-help">Page views, visitor IDs, browser sessions, country breakdowns and active time measure web traffic only. Screen visits and gameplay counts cover all platforms. Screen visits cover measured placement screens only and overlap page views. Returning IDs visited on multiple days. Games per visitor and session use completions by web visitor IDs. Active time stops after 30 seconds of inactivity or when hidden. Active players completed a game. Starts and completions are separate period totals.</p>'+
    '<details><summary>Daily activity and audience breakdowns</summary>'+
    grid(['Pacific day','Web page views','Active players'],(daily||[]).map(d=>[dateLabel(d.day),count(d.views),count(d.players)]))+distribution+
    '<p>Top groups shown. Countries and acquisition sources require 10 visitor IDs. Older or unmeasured page views may lack attribution.</p></details>'+
    '<h3>Placement visits and reach</h3><p>'+escape(PLATFORM_LABELS[platform])+' · '+escape(formatTitles[environment]||'All Dailies')+'</p>'+
    grid(['Placement','Visits','Eligible visits','Visible proxies','Eligible IDs','Visits per eligible ID','Daily eligible IDs¹','Days observed'],delivery)+
    '<p class="subpage-help">Each return counts again. Each ID counts once per placement for reach. ¹ Average on observed days. Visible proxies count eligible visits where nearby content was measured at least half visible for one second. They cannot establish paid impressions. Unmeasured anchors may undercount. Placements can share the same screen.</p>'+
    '<details><summary>Daily reach and repeat visits</summary>'+slots.map(s=>{
      const records=bySlot(s)?.daily;
      return records?.length?'<h4>'+escape(slotTitles[s])+'</h4>'+grid(['Pacific day','Eligible visits','Eligible IDs','Visible proxies'],records.map(d=>[dateLabel(d.day),count(d.gross),count(d.reach),count(d.visible)])):'';
    }).join('')+'</details>'+
    '<h3>Next 30 days of inventory</h3>'+grid(['Placement','Eligible per day','Projected visits','Booked days','Available visits','Conservative visible proxies'],projection)+
    '<p class="subpage-help">Internal estimates require at least seven complete days, checks every day and 10 eligible IDs. Projections use the daily mean. Scheduled bookings remove whole Pacific days starting tomorrow. The conservative estimate uses the lower quartile of daily visible proxies on the remaining days. No guaranteed delivery.</p>';
}
export function renderSponsorInventory(root,request,{now=new Date(),isCurrent=()=>true}={}){
  root.innerHTML='<section class="overview-panel"><details class="admin-method" id="overview-sponsor-details"><summary>Audience and sponsorship inventory (internal)</summary><div class="filters admin-report-filters"><label>Period <select id="inventory-window"><option value="7">7 days</option><option value="30" selected>30 days</option><option value="90">90 days</option><option value="custom">Custom</option></select></label><span hidden id="inventory-custom"><label>From <input type="date" id="inventory-from"></label><label>To <input type="date" id="inventory-to"></label></span><button type="button" id="inventory-apply">Apply dates</button></div><label>Format <select id="overview-sponsor-format" ><option value="all">All Dailies</option><option value="mixed">Regular</option><option value="latest">Latest Set</option><option value="powered-cube">Powered Cube</option></select></label> <label>Platform <select id="overview-sponsor-platform"><option value="all">All platforms</option><option value="web">Web</option><option value="ios">iOS</option><option value="android">Android</option><option value="native_unknown">Native, OS unknown</option><option value="unknown">Unknown</option></select></label><div id="overview-sponsor-report">Open to load the last 30 complete Pacific days.</div></details></section>';
  const {day}=overviewWindow(now);
  const view=root.querySelector('#overview-sponsor-details');
  const active=()=>isCurrent()&&root.isConnected&&root.querySelector('#overview-sponsor-details')===view;
  const sponsorDetails=root.querySelector('#overview-sponsor-details'),sponsorTarget=root.querySelector('#overview-sponsor-report'),sponsorFormat=root.querySelector('#overview-sponsor-format'),sponsorPlatform=root.querySelector('#overview-sponsor-platform');
  let sponsorData=null,sponsorSerial=0;
  const period=view.querySelector('#inventory-window'),from=view.querySelector('#inventory-from'),to=view.querySelector('#inventory-to');
  const offset=n=>new Date(Date.parse(day+'T12:00:00Z')-n*86400000).toISOString().slice(0,10);
  from.max=to.max=offset(1);from.value=offset(30);to.value=offset(1);
  period.onchange=()=>{view.querySelector('#inventory-custom').hidden=period.value!=='custom';};
  let detail=null;
  const showSponsor=()=>{if(active()&&sponsorDetails.open&&sponsorData)sponsorTarget.innerHTML=(detail?trafficMarkup(detail,sponsorFormat.value,sponsorPlatform.value):"<p>Traffic details unavailable.</p>")+sponsorInventoryMarkup(sponsorData,sponsorFormat.value,sponsorPlatform.value);};
  const loadSponsor=async()=>{
    const serial=++sponsorSerial;
    sponsorData=null;detail=null;sponsorTarget.innerHTML=loading('sponsorship inventory');
    const qs=new URLSearchParams(period.value==='custom'?{from:from.value,to:to.value}:{from:offset(Number(period.value)),to:offset(1)});
    if(!qs.get('from')||!qs.get('to')||qs.get('to')>offset(1)||qs.get('from')>qs.get('to')||Date.parse(qs.get('to'))-Date.parse(qs.get('from'))>=90*86400000){
      sponsorTarget.textContent='Choose up to 90 complete Pacific days ending yesterday or earlier.';return;
    }
    const path='/v1/admin/overview/sponsor-inventory?'+qs;
    try{const [data,extra]=await Promise.all([request(path),request(path+'&detail=traffic').catch(()=>null)]);
      if(active()&&serial===sponsorSerial&&sponsorDetails.open){sponsorData=data;detail=extra;showSponsor();}}
    catch{if(active()&&serial===sponsorSerial&&sponsorDetails.open)sponsorTarget.textContent='Sponsorship inventory unavailable.';}
  };
  view.querySelector('#inventory-apply').onclick=loadSponsor;
  sponsorDetails.ontoggle=()=>{if(sponsorDetails.open)void loadSponsor();else ++sponsorSerial;};
  sponsorFormat.onchange=showSponsor;sponsorPlatform.onchange=showSponsor;
}
export async function renderOverview(root,request,{isCurrent=()=>true,onRefresh,onAccessError,now=new Date()}={}){
  root.innerHTML=overviewMarkup();
  const view=root.querySelector('#admin-overview');
  const active=()=>isCurrent()&&root.querySelector('#admin-overview')===view;
  const expired=error=>{if(active()&&(error?.status===401||error?.status===403)){onAccessError?.(error);return true;}return false;};
  root.querySelector('#overview-refresh').onclick=()=>{if(active())onRefresh?.();};
  const {day,from}=overviewWindow(now),recent=new URLSearchParams({from,to:day});
  const recovery=root.querySelector('#overview-pick-delivery');
  let collecting=false,loaded=false;
  if(recovery)recovery.ontoggle=async()=>{
    if(!active()||!recovery.open||collecting||loaded)return;
    const target=recovery.querySelector('[role="status"]');
    collecting=true;
    target.textContent='Checking pick recovery…';
    try{
      const data=await request('/v1/admin/measurements?section=pick_delivery&'+recent);
      if(!active())return;
      loaded=number(data?.pick_delivery?.picks)!==null;
      target.textContent=pickDeliveryText(data?.pick_delivery);
    }catch(error){
      if(active()&&!expired(error))target.textContent=pickDeliveryText(null);
    }finally{collecting=false;}
  };
  const fixedPlatforms=request('/v1/admin/overview/platforms?'+new URLSearchParams({from,to:day,scope:'daily'}));
  let trends=null,thirty=null;
  const counts=()=>{if(active())root.querySelector('#overview-trends').innerHTML=overviewCounts(trends,thirty);};
  const settle=(promise,save)=>promise.then(data=>{if(active()){save(data);counts();}}).catch(error=>{if(active()&&!expired(error))counts();});
  const retention=request('/v1/admin/measurements/habits?'+recent).then(data=>{
    if(!active())return;
    const rows=data.habit_metrics?.cohorts;if(!Array.isArray(rows))throw Error('Missing cohort summary');
    const first=rows.length&&rows.every(row=>number(row.cohort_people)!==null)?rows.reduce((sum,row)=>sum+number(row.cohort_people),0):null;
    const next=cohortRate(rows,'next_day'),seven=cohortRate(rows,'seven_day');
    root.querySelector('#overview-retention').innerHTML='<div class="overview-retention-values">'+
      metric('First-time Daily players',count(first),'?area=players')+
      metric('Next-day return',percent(next.rate),'?area=players',count(next.returned)+' / '+count(next.mature)+' eligible')+
      metric('7-day return',percent(seven.rate),'?area=players',count(seven.returned)+' / '+count(seven.mature)+' eligible')+'</div>';
  }).catch(error=>{if(active()&&!expired(error))root.querySelector('#overview-retention').textContent='Retention temporarily unavailable.';});
  await Promise.all([
    settle(request('/v1/admin/overview/trends'),data=>{trends=data;}),
    settle(fixedPlatforms,data=>{thirty=data;}),
    renderActivity(root.querySelector('#overview-activity-panel'),request,{now,isCurrent:active,onAccessError,initialPlatforms:fixedPlatforms}),
    retention
  ]);
}
