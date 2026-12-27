// Show familiar short metrics first; retain the complete original analytics in details.
const esc=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
const fmt=value=>value==null||!Number.isFinite(Number(value))?'Unavailable':Number(value).toLocaleString();
const pct=value=>value==null||!Number.isFinite(Number(value))?'Unavailable':Number(value).toFixed(1)+'%';
const reportDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)?new Date(value+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}):'Unavailable';
const reportTime=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('en-US',{timeZone:'America/Los_Angeles',month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}):null;
const formats={debate:'Debate Short',featured_v1:'Earlier featured Short',daily_generic:'Generic 10-second Short',motion:'Motion Short',narrated:'Narrated Short',other:'Other'};
const checkpoint=p=>p==='end'?'Still watching near the end':'Still watching at '+p;
const missing={not_reported:'Not reported',failed:'Request failed'};
// Left out means the Short ends before the checkpoint; null means YouTube has not reported it.
const kept=(v,p)=>!v.retention?missing[v.retention_status]||'Unavailable':p in v.retention?pct(v.retention[p]):'N/A';
export function youtubeReportMarkup(data){
  if(!data?.configured)return '<p class="muted">YouTube Analytics is not connected.</p>';
  if(data.error)return '<p class="error" role="alert">'+esc(data.error)+'</p>';
  const videos=Array.isArray(data.videos)?data.videos:[];
  if(!videos.length)return '<p class="muted">No Shorts in the last 60 days.</p>';
  const title=video=>esc(video.title||String(video.published_at||'').slice(0,10));
  const quick=videos.slice(0,15).map(v=>'<tr><th>'+title(v)+'</th><td>'+fmt(v.lifetime_views)+'</td><td>'+fmt(v.engaged_views)+'</td><td>'+pct(v.average_view_pct)+'</td><td>'+fmt(v.lifetime_likes)+'</td></tr>').join('');
  const points=Array.isArray(data.retention_points)?data.retention_points:[];
  const detailed=videos.map(v=>'<tr><th>'+esc(String(v.published_at||'').slice(0,10))+'<small>'+title(v)+'</small></th>'+
    '<td>'+esc(formats[v.format]||v.format||'Other')+'</td><td>'+fmt(v.views)+'</td>'+
    '<td>'+fmt(v.engaged_views)+'</td><td>'+esc(v.average_view_seconds==null?'Unavailable':fmt(v.average_view_seconds)+'s')+'</td>'+
    '<td>'+pct(v.average_view_pct)+'</td>'+points.map(p=>'<td>'+esc(kept(v,p))+'</td>').join('')+
    '<td>'+fmt(v.likes)+'</td><td>'+fmt(v.shares)+'</td><td>'+fmt(v.subscribers_gained)+'</td></tr>').join('');
  const updated=reportTime(data.generated_at);
  const latest=data.latest_channel_day;
  const freshness=(updated?'Retrieved '+esc(updated)+'. ':'')+'Lifetime counts come from YouTube video statistics; engagement and watch data are delayed and can be missing for recent Shorts.';
  const daily=latest&&latest.views!=null&&latest.day?'<p class="subpage-help">Latest reported channel day: <strong>'+esc(reportDate(latest.day))+' · '+fmt(latest.views)+' views</strong>. Not a real-time today count.</p>':'<p class="subpage-help">Latest reported channel-day views unavailable. This is not a real-time today count.</p>';
  const failed=videos.filter(v=>v.retention_status==='failed');
  const codes=[...new Set(failed.map(v=>v.retention_http_status).filter(Number.isInteger))];
  const broken=failed.length?'<p class="error" role="alert">Couldn’t load “still watching” data for '+fmt(failed.length)+(failed.length===1?' Short':' Shorts')+(codes.length?' (YouTube error '+esc(codes.join(', '))+')':'')+'.</p>':'';
  const partial=(data.statistics_available===false?'<p class="muted">Current video statistics unavailable.</p>':'')+(data.analytics_available===false?'<p class="muted">Detailed YouTube Analytics unavailable.</p>':'');
  return daily+partial+'<div class="scroll"><table><thead><tr><th>Short</th><th>Lifetime views</th><th>Engaged views</th><th>Average watched</th><th>Lifetime likes</th></tr></thead><tbody>'+quick+'</tbody></table></div>'+
    '<p class="subpage-help">'+freshness+' Latest '+Math.min(15,videos.length)+' uploads. Open the full report for processed Analytics totals.</p>'+
    '<details class="admin-method" id="youtube-full-report"><summary>Full YouTube report: watch time and subscribers ('+videos.length+' Shorts)</summary>'+
    broken+'<div class="scroll"><table><thead><tr><th>Published / Short</th><th>Format</th><th>Analytics views</th><th>Engaged views</th><th>Average watch time</th><th>Average watched</th>'+
    points.map(p=>'<th>'+esc(checkpoint(p))+'</th>').join('')+
    '<th>Analytics likes</th><th>Shares</th><th>Subscribers gained</th></tr></thead><tbody>'+detailed+'</tbody></table></div>'+
    '<p class="subpage-help">Not reported means YouTube has no “still watching” data for that Short. New Shorts can take a day or two, and YouTube limits data for videos with few views. N/A means the Short ends before that point. Rewatching can push a checkpoint above 100%. Engaged views may be unavailable if YouTube does not return them. Analytics request: '+esc(reportDate(data.since))+' – '+esc(reportDate(data.until))+'. Requested dates are not proof that every day has been processed.</p></details>';
}
