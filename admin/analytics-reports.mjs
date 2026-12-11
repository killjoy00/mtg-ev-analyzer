// Admin-only presentation and safe period preferences. No additional tracking.
import {gameDateKey} from '../game-date.mjs';
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const n=v=>v==null||v===''||!Number.isSafeInteger(Number(v))||Number(v)<0?null:Number(v);
const fmt=v=>n(v)==null?'Unavailable':n(v).toLocaleString();
const day=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v))&&Number.isFinite(Date.parse(v))?new Date(v+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}):'Unavailable';
const key='pack1-admin-report-days-v1';
export const validPeriod=v=>[7,30,90].includes(Number(v))?Number(v):null;
export function preferredPeriod(fallback=30){
  try{return validPeriod(globalThis.sessionStorage?.getItem(key))||fallback;}catch{return fallback;}
}
export function reportPeriod(search=globalThis.location?.search||'',fallback=30){
  return validPeriod(new URLSearchParams(search).get('days'))||preferredPeriod(fallback);
}
export function rememberPeriod(days,{updateUrl=true}={}){
  const value=validPeriod(days);if(!value)return;
  try{globalThis.sessionStorage?.setItem(key,String(value));}catch{}
  if(updateUrl&&globalThis.location&&globalThis.history){
    const url=new URL(location.href);url.searchParams.set('days',String(value));
    history.replaceState(history.state,'',url.pathname+url.search+url.hash);
  }
}
export function reportRange(days,now=new Date()){
  const to=gameDateKey(now),start=new Date(to+'T12:00:00Z');
  start.setUTCDate(start.getUTCDate()-(days-1));return {from:start.toISOString().slice(0,10),to};
}
function rateCell(row,returned,mature){
  const a=n(row[returned]),b=n(row[mature]);
  if(a==null||b==null||a>b)return '<td>Unavailable</td>';
  if(b===0)return '<td class="cohort-not-ready">Not ready</td>';
  const rate=100*a/b,level=Math.min(4,Math.floor(rate/25));
  return '<td class="cohort-rate-'+level+'">'+rate.toFixed(1)+'%<small>'+fmt(a)+' / '+fmt(b)+(b<20?' · Small sample':'')+'</small></td>';
}
export function cohortGrid(cohorts){
  if(!Array.isArray(cohorts))return '<p class="muted">Weekly cohorts unavailable.</p>';
  return '<div class="scroll"><table class="retention-grid"><thead><tr><th>First Daily week</th><th>Players</th><th>Week 1</th><th>Week 2</th><th>Week 3</th><th>Week 4</th></tr></thead><tbody>'+
    (cohorts.map(r=>'<tr><th>'+esc(day(r.week_start))+'</th><td>'+fmt(r.players)+'</td>'+[1,2,3,4].map(w=>rateCell(r,'w'+w+'_returned','w'+w+'_mature')).join('')+'</tr>').join('')||'<tr><td colspan="6">No completed first-Daily cohorts.</td></tr>')+
    '</tbody></table></div><p class="subpage-help">Week 1 = days 7–13 after first Daily; weeks 2–4 = days 14–20, 21–27 and 28–34. Each rate includes only players whose entire follow-up window has elapsed. Cohorts are clipped to the selected first-Daily dates; today is excluded.</p>';
}
const audienceKeys=['new_players','retained_players','reactivated_players'];
const activeKeys=['days_1','days_2','days_3','days_4_plus'];
function reconciled(row,keys){
  const total=n(row.players),counts=keys.map(k=>n(row[k]));
  return total!=null&&counts.every(v=>v!=null)&&counts.reduce((a,b)=>a+b,0)===total;
}
export function audienceMarkup(audience){
  if(!Array.isArray(audience?.weekly)||!Array.isArray(audience?.cohorts))return '<p class="muted">Weekly audience and retention cohorts unavailable on the current reporting service.</p>';
  const weeks=audience.weekly;
  if(!weeks.every(r=>reconciled(r,audienceKeys)&&reconciled(r,activeKeys)))return '<p class="error" role="status">Weekly audience counts could not be reconciled.</p>';
  const max=Math.max(1,...weeks.map(r=>n(r.players))),slot=620/Math.max(1,weeks.length),width=Math.min(44,slot*.72);
  const svg=weeks.length?'<svg viewBox="0 0 660 166" class="audience-chart" role="img" aria-label="New, retained and reactivated Daily players by calendar week; exact counts below"><line x1="24" x2="646" y1="144" y2="144" stroke="currentColor" opacity=".4"/><text x="24" y="12" fill="currentColor" font-size="12">'+fmt(max)+'</text>'+
    weeks.map((r,i)=>{let y=144;return audienceKeys.map((k,j)=>{const h=120*n(r[k])/max;y-=h;return '<rect class="audience-segment-'+j+'" x="'+(24+i*slot+(slot-width)/2).toFixed(2)+'" y="'+y.toFixed(2)+'" width="'+width.toFixed(2)+'" height="'+h.toFixed(2)+'"><title>'+esc(day(r.week_start))+' · '+['New','Retained','Reactivated'][j]+': '+fmt(r[k])+'</title></rect>';}).join('');}) .join('')+'</svg><div class="audience-date-labels"><span>'+esc(day(weeks[0].covered_from))+'</span><span>'+esc(day(weeks.at(-1).covered_to))+'</span></div>':'<p>No completed weeks in this range.</p>';
  const latestFull=weeks.filter(r=>r.week_start===r.covered_from&&(Date.parse(r.covered_to)-Date.parse(r.covered_from))/86400000===6).at(-1);
  const frequency=latestFull?'<div class="audience-frequency"><strong>'+esc(day(latestFull.week_start))+' · latest complete week</strong><div class="scroll"><table><thead><tr><th>1 day</th><th>2 days</th><th>3 days</th><th>4–7 days</th></tr></thead><tbody><tr>'+activeKeys.map(k=>'<td>'+fmt(latestFull[k])+'</td>').join('')+'</tr></tbody></table></div></div>':'<p class="muted">Select a longer period to see a full calendar week of play frequency.</p>';
  return '<div class="audience-two-up"><div><h3>Weekly audience</h3>'+svg+'<div class="audience-legend"><span>New</span><span>Retained</span><span>Reactivated</span></div><p class="subpage-help">New: first Daily in that calendar week. Retained: played the previous calendar week. Reactivated: played earlier, but not the previous week. Partial weeks are marked in the table; today is excluded.</p></div><div><h3>Days played per week</h3>'+frequency+'</div></div>'+
    '<details class="admin-method"><summary>Weekly counts and play frequency</summary><div class="scroll"><table><thead><tr><th>Covered dates (Pacific)</th><th>Players</th><th>New</th><th>Retained</th><th>Reactivated</th><th>1 day</th><th>2 days</th><th>3 days</th><th>4–7 days</th></tr></thead><tbody>'+weeks.map(r=>'<tr><th>'+esc(day(r.covered_from))+' – '+esc(day(r.covered_to))+(r.covered_from!==r.week_start||(Date.parse(r.covered_to)-Date.parse(r.covered_from))/86400000!==6?' · Partial':'')+'</th><td>'+fmt(r.players)+'</td>'+[...audienceKeys,...activeKeys].map(k=>'<td>'+fmt(r[k])+'</td>').join('')+'</tr>').join('')+'</tbody></table></div></details>'+
    '<h3>Weekly retention cohorts</h3>'+cohortGrid(audience.cohorts);
}
export function acquisitionSourceRows(cohorts){
  if(!Array.isArray(cohorts))return null;
  const fields=['cohort_people','seven_day_mature','seven_day_returned','three_in_seven_mature','three_in_seven_reached'];
  const groups=new Map();
  for(const row of cohorts){
    const source=String(row.source||'direct'),group=groups.get(source)||{source,...Object.fromEntries(fields.map(k=>[k,0]))};
    for(const field of fields){const value=n(row[field]);group[field]=group[field]==null||value==null?null:group[field]+value;}
    groups.set(source,group);
  }
  return [...groups.values()].sort((a,b)=>(b.cohort_people??-1)-(a.cohort_people??-1)||a.source.localeCompare(b.source));
}
export function acquisitionSourceMarkup(cohorts){
  const rows=acquisitionSourceRows(cohorts);if(!rows)return '<p class="muted">Acquisition cohorts unavailable.</p>';
  return '<div class="scroll"><table class="retention-grid"><thead><tr><th>First recorded source</th><th>First Daily players</th><th>Returned in 7 days</th><th>3 days in first week</th></tr></thead><tbody>'+
    (rows.map(r=>'<tr><th>'+esc(r.source==='pre_tracking'?'Before source tracking':r.source)+'</th><td>'+fmt(r.cohort_people)+'</td>'+rateCell(r,'seven_day_returned','seven_day_mature')+rateCell(r,'three_in_seven_reached','three_in_seven_mature')+'</tr>').join('')||'<tr><td colspan="4">No first-Daily cohorts.</td></tr>')+
    '</tbody></table></div><p class="subpage-help">All first-Daily source cohorts, including direct and pre-tracking play. Rates use returned / eligible, not averages of campaign percentages.</p>';
}
