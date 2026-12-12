// Read-only historical Daily result-share funnel; fetched only when opened.
const esc=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
const count=value=>value==null||!Number.isFinite(Number(value))?'Unavailable':Number(value).toLocaleString();
const percent=value=>value==null||!Number.isFinite(Number(value))?'Unavailable':Number(value).toFixed(1)+'%';
export function shareFunnelMarkup(data){
 const f=data?.share_funnel;
 if(!f)return '<p>Sharing report is unavailable.</p>';
 const items=[
  [f.share_cohort==='web'?'Website Daily finishers':'Daily finishers across platforms',count(f.finishers)],
  [f.share_cohort==='web'?'Website finishers who shared or copied':'Website players who shared or copied',count(f.sharers)],
  ['Website sharing rate',percent(f.share_cohort==='web'?f.share_pct:null)],
  ['App share attempts',count(f.app_share_attempts)],
  ['App copies',count(f.app_copies)],
  ['iOS shares confirmed by the app',count(f.ios_shares)],
  ['Tracked visits from result shares',count(f.arrivals)],
  ['Unique visitors from shares',count(f.visitors)],
  ['New Dailies started from shares',count(f.starts)],
  ['Those Dailies completed',count(f.completions)],
  ['Dated share-link visits',count(f.dated_arrivals)],
  ['Share visits → Daily starts',percent(f.start_pct)],
  ['Attributed starts → completions',percent(f.completion_pct)],
  ['Image shares',count(f.image_shares)]
 ];
 return '<div class="cards">'+items.map(([label,val])=>'<div class="card"><span>'+esc(label)+'</span><strong>'+esc(val)+'</strong></div>').join('')+'</div>'+
   '<p class="subpage-help">The website rate counts distinct website finishers who shared or copied during the selected dates. Older runs without a known platform are excluded. Shares of all three Dailies count only under All Dailies.</p>'+
   '<p class="subpage-help">App counts are actions on supported versions. Android can confirm copies, but opening the share sheet only counts as an attempt. Copies and shares do not prove delivery. Link visits and starts include all platforms.</p>';
}
