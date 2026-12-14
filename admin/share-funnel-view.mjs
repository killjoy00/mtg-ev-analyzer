// Read-only historical Daily result-share funnel; fetched only when opened.
const esc=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
const count=value=>value==null||!Number.isFinite(Number(value))?'Unavailable':Number(value).toLocaleString();
const percent=value=>value==null||!Number.isFinite(Number(value))?'Unavailable':Number(value).toFixed(1)+'%';
const ratio=(value,total)=>value==null||!(Number(total)>0)?'Unavailable':
  count(value)+' of '+count(total)+' ('+percent(100*Number(value)/Number(total))+')';
const cards=items=>'<div class="cards">'+items.map(([label,val])=>'<div class="card"><span>'+esc(label)+'</span><strong>'+esc(val)+'</strong></div>').join('')+'</div>';
const daily=value=>({mixed:'Regular',latest:'Latest Set','powered-cube':'Powered Cube',flashback:'Flashback Draft'})[value]||'Unknown';
export function shareFunnelMarkup(data){
 const f=data?.share_funnel;
 if(!f)return '<p>Sharing report is unavailable.</p>';
 const paths=Array.isArray(f.share_paths)?f.share_paths:[];
 return '<h3>First-ever Daily players from shares</h3>'+cards([
  ['Tracked visits from result shares',count(f.arrivals)],
  ['Unique visitors from shares',count(f.visitors)],
  ['First-ever Daily starts',count(f.first_daily_players)],
  ['Visitors who started their first Daily',ratio(f.converted_visitors,f.visitors)],
  ['Finished their first Daily',ratio(f.first_daily_finishes,f.first_daily_players)],
  ['Finished another Daily the next day',ratio(f.next_day_returns,f.next_day_eligible)],
  ['Finished another Daily within 7 days',ratio(f.week_returns,f.week_eligible)],
 ])+'<p class="subpage-help">A new player’s first recorded Daily in any format must start from a result link. Visitor conversion counts only players with a recorded visit in this period. Linked accounts count once. Guests on different devices may count separately.</p>'+
 '<p class="subpage-help">Return rates include first-time finishers whose full 1-day or 7-day window has closed in Pacific time. Any Daily on a later date in that window counts, even outside the selected dates.</p>'+
 '<h3>All Daily starts from shares</h3>'+cards([
  ['Dailies started from shares',count(f.starts)],
  ['Those Dailies completed',count(f.completions)],
  ['Dated share-link visits',count(f.dated_arrivals)],
  ['Starts per 100 visits',f.start_pct==null?'Unavailable':Number(f.start_pct).toLocaleString()],
  ['Attributed starts → completions',percent(f.completion_pct)],
 ])+'<h3>Sharing and copying</h3>'+cards([
  [f.share_cohort==='web'?'Website Daily finishers':'Daily finishers across platforms',count(f.finishers)],
  [f.share_cohort==='web'?'Website finishers who shared or copied':'Website players who shared or copied',count(f.sharers)],
  ['Website sharing rate',percent(f.share_cohort==='web'?f.share_pct:null)],
  ['Image shares',count(f.image_shares)],
  ['App share attempts',count(f.app_share_attempts)],
  ['App copy attempts',count(f.app_copy_attempts)],
  ['App copies',count(f.app_copies)],
  ['iOS share actions confirmed by the system',count(f.ios_shares)],
  ['Android share sheet openings',count(f.android_chooser_opens)],
  ['Reported dismissals',count(f.app_dismissals)],
  ['Failed share or copy actions',count(f.app_failures)],
  ['Other unconfirmed share actions',count(f.app_unconfirmed)],
 ])+'<p class="subpage-help">The website rate counts distinct website finishers who shared or copied during the selected dates. Older runs without a known platform are excluded. Shares of all three Dailies count only under All Dailies.</p>'+
 '<p class="subpage-help">App counts are actions on supported versions. Android can confirm copies and chooser openings. Neither copies nor system actions prove delivery. Link visits and starts include all platforms.</p>'+
 '<h3>Share and copy attempts by link destination</h3>'+
 (paths.length?cards(paths.map(row=>[(row.scope==='all_three'?'All three from ':'Single from ')+daily(row.origin)+' → '+daily(row.destination),count(row.attempts)])):
 '<p>Destination data is unavailable for this selection.</p>')+
 '<p class="subpage-help">Each label shows the result screen and the Daily the link opens. Only versions that record both are included.</p>';
}
