import {mountShorts} from './short-campaigns.mjs?v=1';
import {acquisitionSourceMarkup,registrationActivationMarkup,reportPeriod,rememberPeriod} from './analytics-reports.mjs?v=1';
import {renderSponsorInventory} from './overview.mjs?v=20261219-analytics';
// Read-only marketing report; excludes account emails and exact player identities.
import {gameDateKey} from '../game-date.mjs';
import {compareCampaigns,sortCampaigns,sevenDayReturn,MIN_RETURN_SAMPLE} from './campaign-retention.mjs';
import {youtubeReportMarkup} from './youtube-details.mjs?v=20261227-retention';
import {shareFunnelMarkup} from './share-funnel-view.mjs?v=20261212-sharing';
const esc=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
const fmt=value=>value==null||!Number.isFinite(Number(value))?'Unavailable':Number(value).toLocaleString();
const range=days=>{const to=gameDateKey(),d=new Date(to+'T12:00:00Z');d.setUTCDate(d.getUTCDate()-days+1);return {from:d.toISOString().slice(0,10),to};};
const total=(rows,key)=>rows.every(row=>row[key]!=null&&row[key]!==''&&Number.isFinite(Number(row[key]))&&Number(row[key])>=0)?rows.reduce((sum,row)=>sum+Number(row[key]),0):null;
const card=(label,value,note)=>'<div class="card"><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong><small>'+esc(note)+'</small></div>';
const source=row=>String(row.source||'direct')+(row.campaign&&row.campaign!=='(none)'?' / '+row.campaign:'');

const membershipPlatforms={all:'All platforms',web:'Web',ios:'iOS',android:'Android',native_unknown:'Native, OS unknown',unknown:'Unknown'};
const membershipBasis={all:'All evidence',gateway:'Gateway transport',legacy_declared:'Older client-reported',unknown:'Unattributed'};
const membershipLabel=row=>esc(membershipPlatforms[row.platform]||'Unknown')+' · '+esc(membershipBasis[row.basis]||'Unattributed');
const membershipRate=(n,d)=>{
  const numerator=Number(n),denominator=Number(d);
  if(!Number.isFinite(numerator)||!Number.isFinite(denominator)||numerator<0||denominator<0||numerator>denominator)throw Error('Invalid membership follow-up counts');
  return denominator?(100*numerator/denominator).toFixed(1)+'% · '+fmt(numerator)+' of '+fmt(denominator)+(denominator<20?' · Small sample':''):'Not enough data';
};
export function membershipPlatformMarkup(data){
  if(!Array.isArray(data?.stages)||!Array.isArray(data?.followups))throw Error('Missing membership metrics');
  const orderRows=rows=>rows.slice().sort((a,b)=>Number(b.platform==='all')-Number(a.platform==='all')||String(a.basis).localeCompare(String(b.basis))||String(a.platform).localeCompare(String(b.platform)));
  const table=(rows,cols,cell)=>'<div class="scroll"><table><thead><tr><th>Platform / evidence</th>'+cols.map(c=>'<th>'+esc(c[0])+'</th>').join('')+'</tr></thead><tbody>'+
    orderRows(rows).map(r=>'<tr><th>'+membershipLabel(r)+'</th>'+cols.map(c=>'<td>'+cell(r,c[1])+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  return '<h3>Membership activity</h3>'+table(data.stages,[['Offer viewers','offer_people'],['Purchase clicks','click_people'],['Checkout attempts','checkout_people'],['Connection starts','connection_people'],['Connections reported','connected_people'],['Restore starts','restore_people'],['Verification markers','verification_people'],['Cancelled','cancelled_people'],['Failed','failed_people']],(r,key)=>fmt(r[key]))+
    '<p class="subpage-help">Distinct existing identities at each stage. Stages overlap, are client activity rather than receipts, and do not define conversion rates. Older client-reported platform is shown separately from gateway-derived transport.</p>'+
    '<h3>Seven-day follow-up after an offer</h3>'+table(data.followups,[['Offer cohort','offer_cohort'],['Mature offers','mature'],['Purchase click','clicked'],['Checkout or connection','attempted'],['Verification marker','verification_marker'],['Patreon Elite activation','patreon_activation'],['Apple production chain observed','apple_observation'],['Google Play production token observed','play_observation'],['Any provider observation','any_provider_observation']],(r,key)=>['offer_cohort','mature'].includes(key)?fmt(r[key]):key==='play_observation'&&r[key]==null?'Unavailable':membershipRate(r[key],r.mature))+
    '<p class="subpage-help">First offer per existing identity in the period, followed for seven full days on any platform. Provider observations can be reactivations, restores, replacements or inactive subscriptions; they are not new paid subscriptions or attributable sales. Apple and Google Play Sandbox are excluded. Unknown remains visible.</p>';
}

export async function renderGrowth(root,request,{sponsorships=false,shortsRequest=null}={}){
  let generation=0;
  root.innerHTML='<section class="admin-growth">'+
    '<header class="subpage-heading"><h1>Marketing &amp; Growth</h1></header>'+
    '<div class="actions admin-quick-links"><a href="?area=campaign-links">Create a tracked link</a></div>'+
    '<div class="filters admin-report-filters"><label>Period <select id="growth-days"><option value="7">Last 7 days</option><option value="30" selected>Last 30 days</option><option value="90">Last 90 days</option></select></label><button type="button" class="secondary" id="growth-refresh">Refresh</button></div>'+
    '<section class="subpage-section"><h2>Acquisition quality by source</h2><div id="growth-source-quality">Loading acquisition cohorts…</div></section>'+
    '<section class="subpage-section"><details class="admin-method" id="growth-registration-details"><summary>New accounts and first Daily</summary><div id="growth-registration">Loading account follow-up…</div></details></section>'+
    '<section class="subpage-section"><h2>Campaign activity</h2><div id="growth-summary" class="cards">Loading campaign activity…</div><p class="subpage-help" id="growth-coverage">Showing up to 80 campaigns.</p>'+
      '<details class="admin-method"><summary>How these numbers are counted</summary><p>First-time players finished their first Daily during this period. A return means they came back on another day within a week. We compare return rates only when at least '+MIN_RETURN_SAMPLE+' people have had a full week to return.</p><p>Tracked link visits and completed Dailies are counted separately. The two reports may assign different sources after a guest signs in. They do not establish a conversion rate.</p></details>'+
      '<div class="filters"><label>Show campaigns by <select id="growth-order"><option value="first">Most first-time players</option><option value="completions">Most completed Dailies</option><option value="returns">Highest 7-day return (20+ players)</option></select></label></div>'+      '<div id="growth-sources">Loading campaigns…</div></section>'+
    '<section class="subpage-section"><details class="admin-method" id="growth-share-details"><summary>Sharing and referrals</summary><label>Daily type <select id="growth-share-environment"><option value="all">All Dailies</option><option value="mixed">Regular</option><option value="powered-cube">Powered Cube</option><option value="latest">Latest Set</option></select></label><div id="growth-share-report">Open this report to load sharing results.</div></details></section>'+
    '<section class="subpage-section"><details class="admin-method" id="growth-membership-details"><summary>Membership activity by platform</summary><div id="growth-membership-report">Open to load membership activity.</div></details></section>'+
    (sponsorships?'<p class="admin-quick-links"><a href="?area=sponsorships">Sponsorship inventory</a></p>':'<div id="growth-sponsor-inventory"></div>')+
    (shortsRequest?'<section class="subpage-section"><h2>Comedy results</h2><div id="short-report">Loading results…</div></section>':'')+
    '<section class="subpage-section"><h2>YouTube Shorts</h2><div id="growth-youtube">Loading Shorts…</div></section>'+
    '<details class="admin-method"><summary>What is not counted</summary><p>Only visits recorded by Pack One appear here. App-store installs and untracked clicks are not included.</p></details>'+
    '</section>';
  const reportShorts=shortsRequest?mountShorts(root.querySelector('#short-report'),shortsRequest,'report'):null;
  if(!sponsorships)renderSponsorInventory(root.querySelector('#growth-sponsor-inventory'),request);
  const period=root.querySelector('#growth-days');period.value=String(reportPeriod());
  const quality=root.querySelector('#growth-source-quality'),registration=root.querySelector('#growth-registration');
  const sum=root.querySelector('#growth-summary'),sourcePanel=root.querySelector('#growth-sources'),youtubePanel=root.querySelector('#growth-youtube');
  const order=root.querySelector('#growth-order');
  const shareDetails=root.querySelector('#growth-share-details'),sharePanel=root.querySelector('#growth-share-report');
  const membershipDetails=root.querySelector('#growth-membership-details'),membershipPanel=root.querySelector('#growth-membership-report');
  let membershipSerial=0;
  const loadMembership=async()=>{
    if(!membershipDetails.open)return;
    const serial=++membershipSerial,qs=new URLSearchParams(range(Number(root.querySelector('#growth-days').value)));
    const active=()=>serial===membershipSerial&&root.isConnected&&root.querySelector('#growth-membership-details')===membershipDetails&&membershipDetails.open;
    membershipPanel.textContent='Loading membership activity…';
    try{const data=await request('/v1/admin/overview/membership-platforms?'+qs);if(active())membershipPanel.innerHTML=membershipPlatformMarkup(data);}
    catch(error){if(active())membershipPanel.textContent=error?.status===401||error?.status===403?'Administrator access expired.':'Membership activity temporarily unavailable.';}
  };
  membershipDetails.ontoggle=()=>{if(membershipDetails.open)void loadMembership();else ++membershipSerial;};
  let shareSerial=0;
  const loadShares=async()=>{
    const serial=++shareSerial,{from,to}=range(Number(root.querySelector('#growth-days').value));
    const environment=root.querySelector('#growth-share-environment').value;
    sharePanel.textContent='Loading sharing results…';
    try{
      const data=await request('/v1/admin/measurements?'+new URLSearchParams({from,to,environment,corpus:'all',section:'sharing'}));
      if(serial!==shareSerial||!root.isConnected||!shareDetails.open)return;
      sharePanel.innerHTML=shareFunnelMarkup(data);
    }catch{
      if(serial===shareSerial&&root.isConnected)sharePanel.textContent='Sharing results are unavailable.';
    }
  };
  shareDetails.addEventListener('toggle',()=>{if(shareDetails.open)void loadShares();else shareSerial++;});
  root.querySelector('#growth-share-environment').onchange=()=>{if(shareDetails.open)void loadShares();};
  const coverage=root.querySelector('#growth-coverage');
  let comparisons=null;
  const showCampaigns=()=>{
    if(!comparisons)return;
    const featured=sortCampaigns(comparisons,order.value).slice(0,25);
    sourcePanel.innerHTML=featured.length?'<div class="scroll"><table><thead><tr><th>Source / campaign</th><th>First-time Daily players</th><th>Completed Dailies</th><th>Tracked visits</th><th>Daily starts</th><th>Returned within 7 days</th></tr></thead><tbody>'+      featured.map(row=>{
        const seven=sevenDayReturn(row);
        return '<tr><th>'+esc(source(row))+'</th><td>'+fmt(row.firstDaily)+'</td><td>'+fmt(row.daily_completions)+'</td><td>'+fmt(row.tracked_arrivals)+'</td><td>'+fmt(row.daily_starts)+'</td><td class="campaign-return">'+esc(seven.value)+'<small>'+esc(seven.note)+'</small></td></tr>';
      }).join('')+'</tbody></table></div>'+      '<p class="subpage-help">Up to 25 campaigns shown. Return rates with fewer than '+MIN_RETURN_SAMPLE+' eligible players are too small to rank.</p>':
      '<p>No campaign activity in this period.</p>';
  };
  const load=async()=>{
    const serial=++generation,{from,to}=range(Number(root.querySelector('#growth-days').value)),qs=new URLSearchParams({from,to});
    reportShorts?.(undefined);
    comparisons=null;quality.textContent='Loading acquisition cohorts…';registration.textContent='Loading account follow-up…';
    coverage.textContent='Checking campaign coverage…';
    sum.textContent='Loading campaign activity…';sourcePanel.textContent='Loading campaigns…';
    const active=()=>serial===generation&&root.isConnected;
    let rows,cohorts;
    const update=()=>{
      if(!rows||!active())return;
      comparisons=compareCampaigns(rows,cohorts);
      showCampaigns();
    };
    const retention=request('/v1/admin/measurements/habits?'+qs+'&activation=1').then(habits=>{
      if(!active())return;
      cohorts=habits?.habit_metrics?.cohorts;
      reportShorts?.(cohorts);
      quality.innerHTML=acquisitionSourceMarkup(cohorts);
      registration.innerHTML=registrationActivationMarkup(habits?.habit_metrics?.activation);
      update();
    }).catch(()=>{
      if(!active())return;
      quality.textContent='Acquisition report unavailable.';
      registration.textContent='Account follow-up unavailable.';
    });
    const campaigns=request('/v1/admin/campaign-performance?'+qs).then(performance=>{
      if(!active())return;
      if(!Array.isArray(performance?.rows))throw Error('Missing campaign performance');
      rows=performance.rows;
      coverage.textContent=rows.length>=80?'Showing the first 80 campaign groups; others may not be included.':'Showing '+rows.length+' campaign '+(rows.length===1?'group':'groups')+' (maximum 80). A player may appear under more than one campaign.';
      sum.innerHTML=[
        card('Visits from tracked links',fmt(total(rows,'tracked_arrivals')),'Visits Pack One recorded'),
        card('Players on tracked links',fmt(total(rows,'arriving_players')),'Counted separately for each campaign'),
        card('New tracked players',fmt(total(rows,'new_tracked_players')),'First activity recorded near a link visit'),
        card('Dailies completed',fmt(total(rows,'daily_completions')),'Credited to first recorded promotion')
      ].join('');
      update();
    }).catch(error=>{
      if(!active())return;
      sum.textContent='Campaign summary unavailable.';
      coverage.textContent='Campaign totals unavailable.';
      sourcePanel.textContent=error?.status===401||error?.status===403?'Administrator access expired.':'Could not load campaigns. Try Refresh.';
    });
    await Promise.allSettled([campaigns,retention]);
  };
  const youtube=async()=>{
    try{
      const data=await request('/v1/admin/youtube');
      if(!root.isConnected)return;
      youtubePanel.innerHTML=youtubeReportMarkup(data);
    }catch{
      if(root.isConnected)youtubePanel.textContent='YouTube results are unavailable.';
    }
  };
  order.onchange=showCampaigns;
  period.onchange=()=>{rememberPeriod(period.value);void load();if(shareDetails.open)void loadShares();if(membershipDetails.open)void loadMembership();};
  root.querySelector('#growth-refresh').onclick=()=>{void load();if(shareDetails.open)void loadShares();if(membershipDetails.open)void loadMembership();};
  await Promise.allSettled([load(),youtube()]);
}
