const route='/v1/admin/short-campaigns';
const channels={youtube:'YouTube',instagram:'Instagram',facebook:'Facebook',tiktok:'TikTok',discord:'Discord',bluesky:'Bluesky',reply:'Bluesky reply'};
const states={planned:'Planned',sending:'Awaiting a receipt',pending:'Checking delivery',published:'Published',review:'Check on platform before retrying',failed:'Rejected before publication'};
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
const number=n=>!Number.isFinite(n)?'Unavailable':n.toLocaleString('en-US');
const stamp=d=>new Date(d).toLocaleString('en-US',{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZone:'America/Chicago',timeZoneName:'short'});
const service=p=>p.channel==='reply'?'bluesky':p.channel;
const localInput=d=>{
  const date=new Date(d);
  return new Date(date.getTime()-60000*date.getTimezoneOffset()).toISOString().slice(0,16);
};
const localZone=d=>new Intl.DateTimeFormat('en-US',{timeZoneName:'short'}).formatToParts(new Date(d)).find(p=>p.type==='timeZoneName').value;
const centralDay=d=>new Date(d).toLocaleDateString('sv-SE',{timeZone:'America/Chicago'});
const table=(headers,rows)=>'<div class="scroll"><table><thead><tr>'+headers.map(x=>'<th scope="col">'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table></div>';
function median(values) {
  const a=values.filter(Number.isFinite).sort((x,y)=>x-y);
  return a.length?{n:a.length,value:(a[Math.floor(a.length/2)]+a[Math.floor((a.length-1)/2)])/2}:null;
}
export function grouped(report,channel,age,cohorts) {
  return Object.entries(report.buckets).map(([bucket,label])=>{
    const posts=report.posts.filter(p=>String(p.bucket)===bucket&&p.channel===channel);
    const published=posts.filter(p=>p.state==='published');
    const samples=published.flatMap(p=>p.samples.filter(s=>s.age===age&&s.reason!=='late'));
    const campaigns=new Set(published.filter(p=>p.source&&(channel!=='bluesky'||report.posts.some(r=>r.channel==='reply'&&r.source===p.source&&r.state==='published'))).map(p=>new URL(p.source).searchParams.get('utm_campaign')));
    const matches=cohorts?.filter(c=>c.source===channel&&campaigns.has(c.campaign));
    const sum=k=>campaigns.size&&matches&&matches.every(c=>c[k]!=null&&Number.isFinite(Number(c[k])))?matches.reduce((n,c)=>n+Number(c[k]),0):null;
    return {label,planned:posts.length,published:published.length,metrics:['views','likes','comments','shares'].map(k=>median(samples.map(s=>s[k]))),
      players:sum('cohort_people'),returned:sum('seven_day_returned'),mature:sum('seven_day_mature'),three:sum('three_in_seven_reached'),eligible:sum('three_in_seven_mature')};
  });
}
const ctrl=(action,title)=>'<button type="button" class="secondary" data-change="'+action+'">'+title+'</button>';
function publication(report,list){
  return table(['Planned time','Short','Destination','Status','Review'],list.map(p=>{
    const mutable=['planned','failed'].includes(p.state);
    const preview='<details><summary>Copy and controls</summary><p style="white-space:pre-wrap">'+esc([p.caption,p.description].filter(Boolean).join('\n'))+'</p>'+
      (mutable?ctrl(p.held?'unhold':'hold',p.held?'Remove hold':'Hold')+' <label>New time on this device ('+esc(localZone(p.due))+') <input type="datetime-local" value="'+localInput(p.due)+'"></label> '+ctrl('move','Reschedule')+
      (p.state==='failed'?ctrl('retry','Reset for review'):p.held?'': '<label>AI disclosure <select data-ai><option value="">Check first</option><option value="yes" '+(p.ai===true?'selected':'')+'>Yes</option><option value="no" '+(p.ai===false?'selected':'')+'>No</option></select></label><label><input type="checkbox" data-confirm> I checked the copy, rights, destination and disclosure.</label> '+ctrl('approve','Approve this post')):'')+'</details>';
    const status=p.state!=='planned'?states[p.state]:p.held?'On hold':report.paused.includes(service(p))?'Channel paused':Date.parse(p.due)<=Date.now()?'Past planned time':p.approved?'Approved':'Needs approval';
    return '<tr data-id="'+esc(p.id)+'"><td>'+esc(stamp(p.due))+'</td><th scope="row">'+esc(p.title)+'<small> · '+esc(report.buckets[p.bucket])+'</small></th><td>'+channels[p.channel]+'</td><td>'+esc(status)+(p.actual?' · '+esc(stamp(p.actual)):'')+'</td><td>'+preview+'</td></tr>';
  }));
}
const ratio=(n,d)=>n!=null&&d?number(n)+' of '+number(d):'Unavailable';
function results(report,channel,age,cohorts){
  const groups=grouped(report,channel,age,cohorts);
  const clicks=['discord','bluesky'].includes(channel);
  return '<p>Counts use the selected dates, based on publication time or the planned time for unpublished posts. Each median uses only on-time observations for this channel and age. Sample sizes appear in parentheses.</p>'+
    table(['Bucket','Published / planned',...(channel==='discord'?[]:['Median views','Median likes','Median comments','Median shares']),...(clicks?['First Daily','Returned within 7 days','3 days in 7']:[])],
      groups.map(g=>'<tr><th scope="row">'+esc(g.label)+'</th><td>'+g.published+' / '+g.planned+'</td>'+
        (channel==='discord'?'':g.metrics.map(m=>'<td>'+(m?number(m.value)+' ('+m.n+')':'Unavailable')+'</td>').join(''))+
        (clicks?'<td>'+number(g.players)+'</td><td>'+ratio(g.returned,g.mature)+'</td><td>'+ratio(g.three,g.eligible)+'</td>':'')+'</tr>'))+
    '<p class="subpage-help">'+(clicks?'First-time players use the selected Growth period and the first tracked link. Return counts include only players with enough follow-up time.':'Shared profile visits cannot be assigned to a specific short.')+'</p>';
}
export function scheduleStatus(r,now=Date.now()){
  const checks=r.checks||{};
  if(!r.enabled)return checks.pausedAt?'Campaign stopped':'Posting off';
  if(checks.schedulerBlocked)return 'Automatic posting blocked';
  const seen=Date.parse(checks.schedulerSeen);
  if(!Number.isFinite(seen))return 'Waiting for the scheduler to check in';
  const stale=now-seen>7*3600000;
  return (stale?'Scheduler overdue. Last check ':'Scheduler checked in ')+stamp(seen);
}

export function mountShorts(root,request,mode) {
  if(!root||!request)return;
  let cohorts,reports,index=0,channel=mode==='report'?'youtube':'all',age=168,bucket='',clip='',from='',through='';
  const paint=()=>{
    if(!root.isConnected||!reports)return;
    if(!reports.length){root.textContent='No private campaigns yet.';return;}
    const r=reports[index],report=mode==='report',options=Object.entries(channels).filter(([c])=>c!=='reply'&&r.posts.some(p=>p.channel===c));
    if(report&&!options.some(([c])=>c===channel))channel=options[0][0];
    const labels=Object.entries(channels).filter(([c])=>c!=='reply'&&r.posts.some(p=>p.channel===c));
    const clips=new Map(r.posts.filter(p=>!bucket||String(p.bucket)===bucket).map(p=>[p.clip,p.title]));
    const choices=(values,selected)=>[...values].map(([k,v])=>'<option value="'+esc(k)+'" '+(k===selected?'selected':'')+'>'+esc(v)+'</option>').join('');
    const filtered=r.posts.filter(p=>(!bucket||String(p.bucket)===bucket)&&(!clip||p.clip===clip)&&
      (!from||centralDay(p.actual||p.due)>=from)&&(!through||centralDay(p.actual||p.due)<=through));
    const list=filtered.filter(p=>channel==='all'||service(p)===channel);
    const selection={...r,posts:filtered,buckets:bucket?{[bucket]:r.buckets[bucket]}:r.buckets};
    const ready=r.checks?.[channel];
    root.innerHTML='<div class="filters"><label>Campaign <select data-campaign>'+reports.map((o,i)=>'<option value="'+i+'" '+(i===index?'selected':'')+'>Added '+esc(stamp(o.created_at))+'</option>').join('')+'</select></label>'+
      '<label>Channel <select data-channel>'+(!report?'<option value="all">All channels</option>':'')+labels.map(([k,v])=>'<option value="'+k+'" '+(k===channel?'selected':'')+'>'+v+'</option>').join('')+'</select></label>'+
      '<label>Bucket <select data-bucket><option value="">All buckets</option>'+choices(Object.entries(r.buckets),bucket)+'</select></label>'+
      '<label>Short <select data-clip><option value="">All shorts</option>'+choices(clips,clip)+'</select></label>'+
      '<label>From (Central) <input type="date" data-from value="'+esc(from)+'"></label>'+
      '<label>Through (Central) <input type="date" data-through value="'+esc(through)+'"></label>'+
      (report?'<label>Age <select data-age>'+[[24,'24 hours'],[168,'7 days'],[672,'28 days']].map(([n,s])=>'<option value="'+n+'" '+(age===n?'selected':'')+'>'+s+'</option>').join('')+'</select></label>':'')+
      ctrl('refresh','Refresh')+'</div><div role="status"></div>'+
      (report?results(selection,channel,age,cohorts):'<p><strong>'+esc(scheduleStatus(r))+'</strong> · '+number(new Set(r.posts.map(p=>p.clip)).size)+' shorts · '+number(r.posts.filter(p=>p.channel!=='reply').length)+' posts · '+number(r.posts.filter(p=>p.channel==='reply').length)+' replies. Times shown in Central time.</p>'+
      (r.enabled?ctrl('stop','Stop campaign'):r.checks?.pausedAt?
        ctrl('resumeSchedule','Resume future posts')+'<p>Posts that were due while stopped will stay unsent.</p>':
        '<p>Approvals alone cannot start posting.</p>')+
      (channel==='all'?'':'<p>'+(ready?(ready.ok?'Connection checked':'Connection needs attention')+' · '+esc(stamp(ready.at)):'Connection not checked')+' '+ctrl(r.paused.includes(channel)?'resume':'pause',r.paused.includes(channel)?'Resume channel':'Pause channel')+'</p>')+
      (list.length?publication(r,list):'<p>No posts match these filters.</p>'));
  };
  let serial=0;
  const refresh=async body=>{
    const n=++serial;
    try{
      const data=await request(route,body);
      if(n!==serial||!root.isConnected)return;
      reports=data.reports;paint();
    }catch{
      if(n===serial&&root.isConnected)root.textContent='Could not confirm the schedule. Reload this page before trying again.';
    }
  };
  root.onchange=event=>{
    const input=event.target;
    if(input.hasAttribute('data-channel'))channel=input.value;
    else if(input.hasAttribute('data-age'))age=Number(input.value);
    else if(input.hasAttribute('data-bucket')){bucket=input.value;clip='';}
    else if(input.hasAttribute('data-clip'))clip=input.value;
    else if(input.hasAttribute('data-from'))from=input.value;
    else if(input.hasAttribute('data-through'))through=input.value;
    else if(input.hasAttribute('data-campaign')){index=Number(input.value);bucket=clip=from=through='';channel=mode==='report'?'youtube':'all';}
    else return;
    paint();
  };
  root.onclick=event=>{
    const button=event.target.closest('button[data-change]');
    if(!button)return;
    const action=button.dataset.change,row=button.closest('tr'),msg=root.querySelector('[role=status]');
    if(action==='refresh')return refresh();
    const r=reports[index],body={action,name:r.name,channel,id:row?.dataset.id};
    if(action==='resumeSchedule')body.pausedAt=r.checks?.pausedAt;
    if(action==='move'){
      const value=row.querySelector('input[type=datetime-local]').value;
      const old=r.posts.find(x=>x.id===body.id).due;
      if(value===localInput(old)){msg.textContent='The planned time is unchanged.';return;}
      const d=new Date(value);
      if(!value||!Number.isFinite(d.getTime())||d.getTime()<=Date.now()||d.getHours()!==Number(value.slice(11,13))||d.getMinutes()!==Number(value.slice(14,16))){
        msg.textContent='Choose a valid future time on this device.';return;
      }
      if(!window.confirm('Move this post to '+stamp(d)+'? This clears its approval.'))return;
      body.due=d.toISOString();
    }
    if(action==='approve'){
      const ai=row.querySelector('[data-ai]').value;
      if(!ai||!row.querySelector('[data-confirm]').checked){msg.textContent='Select a disclosure and confirm your review.';return;}
      body.ai=ai==='yes';body.confirmed=true;body.due=r.posts.find(x=>x.id===body.id).due;
    }
    button.disabled=true;
    return refresh(body);
  };
  refresh();
  return rows=>{cohorts=rows;paint();};
}
