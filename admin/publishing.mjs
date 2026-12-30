import {mountShorts} from './short-campaigns.mjs?v=1';
import {renderResultsEmailCampaigns} from './results-email-campaigns.mjs?v=1';
const fmt=value=>value==null||!Number.isFinite(Number(value))?'Unavailable':Number(value).toLocaleString();

export async function renderPublishing(root,request,growthRequest,{owner=false}={}){
  root.innerHTML='<section class="admin-publishing">'+
    '<header class="subpage-heading"><h1>Publishing</h1></header>'+
    '<section class="subpage-section"><h2>Channels</h2>'+
      '<div class="scroll"><table class="publishing-channel-table"><thead><tr><th>Channel</th><th>Latest verified publication</th><th>Schedule / attention</th></tr></thead><tbody>'+
      '<tr><th><a href="?area=creator-challenges">Creator challenges</a></th><td id="publishing-creator-latest">Checking…</td><td id="publishing-creators">Checking…</td></tr>'+
      (owner?'<tr><th><a href="?area=patreon">Patreon editorial</a></th><td>See independently verified posts in Patreon</td><td>Editorial calendar and approvals</td></tr>':'')+
      '<tr><th><a href="https://github.com/killjoy00/mtg-ev-analyzer/actions/workflows/daily-social-post.yml" target="_blank" rel="noopener noreferrer">Daily social and Shorts</a></th><td>Public-post verification unavailable here</td><td>Daily social workflow · 7:10 a.m. Pacific target</td></tr>'+
      (owner?'<tr><th>Results and news email</th><td>See delivery records below</td><td>Pack One Weekly: after verified Patreon recap, Monday afternoon or Tuesday Central; news requires approval</td></tr>':'')+
      '</tbody></table></div><p class="subpage-help">Workflow execution or a scheduled time is not proof of a public post.</p></section>'+
    (owner?'<section class="subpage-section"><h2>Comedy shorts</h2><div id="short-schedule">Loading schedule…</div></section>':'')+
    (owner?'<section class="subpage-section"><h2>Email subscriptions</h2><div id="publishing-optins">Loading preferences…</div><p class="subpage-help">Saved preferences; eligible recipients are shown below.</p></section>'+
      '<section class="subpage-section" id="publishing-emails"><div id="publishing-email-controls">Loading email controls…</div></section>':'')+
    '</section>';
  const view=root.querySelector('.admin-publishing');const alive=()=>root.isConnected&&root.querySelector('.admin-publishing')===view;
  const jobs=[
    request('/v1/admin/creator-challenges?limit=100').then(data=>{
      const mount=root.querySelector('#publishing-creators');
      if(!alive()||!mount)return;
      const values=data?.challenges;
      if(!Array.isArray(values))throw Error('Unavailable');
      const failed=values.filter(x=>x.status==='failed'||x.status==='retired'&&x.publication_detail?.live_verified!==true).length;
      const publishing=values.filter(x=>x.status==='publishing').length;
      const published=values.filter(x=>x.status==='published').length;
      const verified=values.filter(x=>x.status==='published'&&x.publication_detail?.live_verified===true&&Number.isFinite(Date.parse(x.published_at))).sort((a,b)=>Date.parse(b.published_at)-Date.parse(a.published_at))[0];
      const latest=root.querySelector('#publishing-creator-latest');
      if(latest)latest.textContent=verified?new Date(verified.published_at).toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}):'No independently verified post in latest 100';
      mount.innerHTML='<strong>'+fmt(published)+'</strong> published · '+fmt(publishing)+' publishing · '+fmt(failed)+' failures or unverified removals <small>(latest 100)</small>';
    }).catch(()=>{if(!alive())return;const mount=root.querySelector('#publishing-creators'),latest=root.querySelector('#publishing-creator-latest');if(mount)mount.textContent='Creator status is unavailable.';if(latest)latest.textContent='Unavailable';})
  ];
  if(owner){
    mountShorts(root.querySelector('#short-schedule'),growthRequest,'schedule');
    jobs.push(growthRequest('/v1/admin/results').then(data=>{
      if(!alive())return;
      const counts=data?.counts||{},mount=root.querySelector('#publishing-optins');
      if(mount)mount.innerHTML='<div class="cards">'+
        '<div class="card"><span>Pack One news on</span><strong>'+fmt(counts.news_on)+'</strong></div>'+
        '<div class="card"><span>News off</span><strong>'+fmt(counts.news_off)+'</strong></div>'+
        '<div class="card"><span>Weekly results on</span><strong>'+fmt(counts.on)+'</strong></div>'+
        '<div class="card"><span>Weekly results off</span><strong>'+fmt(counts.off)+'</strong></div></div>';
    }).catch(()=>{if(!alive())return;const mount=root.querySelector('#publishing-optins');if(mount)mount.textContent='Email preference counts are unavailable.';}));
    jobs.push(renderResultsEmailCampaigns(root.querySelector('#publishing-email-controls'),{owner:true,growthRequest}));
  }
  await Promise.allSettled(jobs);
}
