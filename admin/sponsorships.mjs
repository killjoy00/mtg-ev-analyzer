import {renderSponsorInventory,socialEvidenceLabel,socialMetricSummary} from './overview.mjs?v=20261219-analytics';
// Owner management. All untrusted text is inserted through DOM text/value APIs.
const BASE='/v1/admin/sponsorships';
const labels=Object.freeze({
  home_banner:'Daily home banner',presenting_home:'Presenting partner credit',leaderboard:'Leaderboard attribution',
  'format_home:mixed':'Draft Run home card','daily_result:mixed':'Draft Run results',
  'format_home:powered-cube':'Powered Cube home card','daily_result:powered-cube':'Powered Cube results',
  'format_home:latest':'Latest Set home card','daily_result:latest':'Latest Set results',
});
const FORMATS=Object.freeze({mixed:'Draft Run','powered-cube':'Powered Cube',latest:'Latest Set'});
const STATES=['draft','scheduled','paused','archived'];
const USD=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const formatDate=value=>new Intl.DateTimeFormat('en-US',{
  year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short',
}).format(new Date(value));
const timeZoneLabel=()=>new Intl.DateTimeFormat('en-US',{timeZoneName:'longGeneric'}).formatToParts(new Date()).find(p=>p.type==='timeZoneName')?.value||Intl.DateTimeFormat().resolvedOptions().timeZone;
const capitalize=value=>String(value).replace(/^./,c=>c.toUpperCase());
export function localCampaignDate(value){
  const d=new Date(value),pad=n=>String(n).padStart(2,'0');
  if(!Number.isFinite(d.valueOf()))throw Error('Invalid campaign date.');
  return String(d.getFullYear()).padStart(4,'0')+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes());
}
export function campaignDateISO(value,original){
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value||''))throw Error('Choose a valid date and time.');
  // Keep the precise stored instant when editing other fields, including
  // existing times in the repeated hour or with sub-minute precision.
  if(original&&localCampaignDate(original)===value)return new Date(original).toISOString();
  const date=new Date(value);
  if(!Number.isFinite(date.valueOf())||localCampaignDate(date)!==value)throw Error('This local date or time does not exist. Choose another time.');
  // Do not silently choose between the two occurrences of a repeated hour.
  for(const delta of [-86400000,86400000]){
    const offset=new Date(date.valueOf()+delta).getTimezoneOffset()-date.getTimezoneOffset();
    if(offset&&localCampaignDate(new Date(date.valueOf()+offset*60000))===value)throw Error('This time occurs twice when clocks change. Choose another time.');
  }
  return date.toISOString();
}
export function campaignPriceDollars(cents){
  if(!Number.isSafeInteger(cents)||cents<0||cents>100000000)throw Error('Invalid campaign price.');
  return (cents/100).toFixed(2);
}
export function campaignPriceCents(value){
  if(typeof value!=='string'||!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value))throw Error('Enter a price in dollars, with up to two decimal places.');
  const [whole,fraction='']=value.split('.');
  const cents=Number(whole||0)*100+Number(fraction.padEnd(2,'0'));
  if(!Number.isSafeInteger(cents)||cents<0||cents>100000000)throw Error('Enter a price between $0 and $1,000,000.');
  return cents;
}
export function campaignFields(row){
  return Object.fromEntries(['state','sponsor','message','cta','destination','logo_path','starts_at','ends_at','inventory','price_cents','presentation'].map(k=>[k,row[k]]));
}
export function packageDefaults(kind){
  if(kind==='home_banner')return {inventory:['home_banner'],price_cents:0};
  if(kind==='all')return {inventory:Object.keys(labels).filter(k=>!['presenting_home','leaderboard'].includes(k)),price_cents:9900};
  if(kind==='presenting')return {inventory:[...packageDefaults('all').inventory,'presenting_home','leaderboard'],price_cents:0,presentation:{variant:'presenting-v1'}};
  if(kind==='launch')return {inventory:['home_banner','format_home:latest','daily_result:latest'],price_cents:7900};
  if(Object.hasOwn(FORMATS,kind))return {inventory:['format_home:'+kind,'daily_result:'+kind],price_cents:4900};
  throw Error('Unknown sponsorship package.');
}
// Import fills a new, unsaved form only. The server still validates every save.
export function importPresentingDraft(input){
  const requireField=(ok)=>{if(!ok)throw Error('Choose a valid presenting partner draft template.');};
  const allowed=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(key=>keys.includes(key));
  const art=path=>typeof path==='string'&&/^\/assets\/sponsors\/published-[a-f0-9]{64}\.(?:png|webp|jpe?g)$/.test(path);
  const unique=(list,keys)=>Array.isArray(list)&&list.length===new Set(list).size&&list.every(v=>keys.includes(v));
  requireField(allowed(input,Object.keys(campaignFields({})))&&input.state==='draft'&&art(input.logo_path));
  const {inventory,presentation:p,starts_at,ends_at}=input;
  requireField(unique(inventory,Object.keys(labels))&&packageDefaults('presenting').inventory.every(k=>k==='leaderboard'||inventory.includes(k)));
  const images=['desktop_banner_path','mobile_banner_path','dark_logo_path','leaderboard_logo_path','leaderboard_dark_logo_path'];
  requireField(allowed(p,['variant',...images,'social_channels'])&&p.variant==='presenting-v1'&&
    images.every((k,i)=>i>1&&p[k]===undefined||art(p[k]))&&(!p.leaderboard_dark_logo_path||p.leaderboard_logo_path)&&
    unique(p.social_channels??[],['bluesky','youtube']));
  for(const [key,max] of Object.entries({sponsor:80,cta:40,message:140,destination:2048})){
    const v=input[key];
    requireField(typeof v==='string'&&v.length<=max&&(key==='message'||v.trim())&&!/[\x00-\x1f\x7f]/.test(v));
  }
  requireField(URL.canParse(input.destination));
  const url=new URL(input.destination);
  requireField(url.protocol==='https:'&&!url.username&&!url.password&&!url.port);
  campaignPriceDollars(input.price_cents);
  const instant=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(value)&&Number.isFinite(Date.parse(value));
  requireField((starts_at===null&&ends_at===null)||(instant(starts_at)&&instant(ends_at)&&Date.parse(starts_at)<Date.parse(ends_at)));
  return campaignFields(input);
}
// Don't reserve a campaign with a missing or replaced published file.
// Draft work, pausing and archiving never depend on the asset host.
export async function verifyPublishedArt(campaign,read=fetch){
  if(campaign.state!=='scheduled')return;
  const paths=new Set([campaign.logo_path,...Object.entries(campaign.presentation??{}).filter(([k])=>k.endsWith('_path')).map(([,v])=>v)]);
  for(const path of paths){
    if(!path?.startsWith('/assets/sponsors/published-'))continue;
    try{
      const [,hash,ext]=/^\/assets\/sponsors\/published-([a-f0-9]{64})\.(png|webp|jpe?g)$/.exec(path);
      const res=await read(path,{mode:'same-origin',redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(12000)});
      if(!res.ok||res.headers.get('content-type')?.split(';')[0]!=='image/'+(ext==='jpg'?'jpeg':ext))throw Error();
      const digest=await crypto.subtle.digest('SHA-256',await res.arrayBuffer());
      if(Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')!==hash)throw Error();
    }catch{throw Error('Published artwork could not be verified. Check the files and paths before scheduling.');}
  }
}
function node(tag,text,attrs={}){
  const el=document.createElement(tag);
  if(text!==null&&text!==undefined)el.textContent=text;
  for(const [key,value] of Object.entries(attrs)){
    if(key==='class')el.className=value;else el.setAttribute(key,String(value));
  }
  return el;
}
function action(text,fn){const b=node('button',text,{type:'button',class:'secondary'});b.addEventListener('click',fn);return b;}
function field(form,label,name,value,{type='text',max,required=true}={}){
  const wrapper=node('label',label),input=node('input',null,{name,type});
  input.value=value??'';
  if(required)input.required=true;
  if(max)input.maxLength=max;
  wrapper.append(input);form.append(wrapper);return input;
}
function displayPreview(target,row){
  target.replaceChildren(node('h3','Placement preview'));
  for(const slot of row.inventory||[]){
    if(!Object.hasOwn(labels,slot)||row.presentation&&slot.startsWith('format_home:'))continue;
    const card=node('div',null,{class:'sponsor-admin-preview'});
    card.append(node('small',labels[slot]),node('strong',(['presenting_home','leaderboard'].includes(slot)?'Presented by ':slot==='home_banner'&&row.inventory.length>=7?'All three Dailies sponsored by ':(FORMATS[slot.split(':')[1]]||'Paid sponsorship')+(slot==='home_banner'?' by ':' sponsored by '))+row.sponsor));
    if(/^\/assets\/sponsors\/[a-z0-9][a-z0-9_-]{0,110}\.(?:png|webp|jpg|jpeg)$/.test(row.logo_path||'')||/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(row.logo_path||'')){
      const image=node('img',null,{src:row.logo_path,alt:row.sponsor,loading:'lazy'});
      card.append(image);
    }
    if(slot==='home_banner'&&row.presentation){for(const [name,path] of [['Desktop banner',row.presentation.desktop_banner_path],['Mobile banner',row.presentation.mobile_banner_path]])if(/^\/assets\/sponsors\/[a-z0-9][a-z0-9_-]{0,110}\.(?:png|webp|jpg|jpeg)$/.test(path||''))card.append(node('small',name),node('img',null,{src:path,alt:name,loading:'lazy'}));}
    if(row.message&&slot.startsWith('format_home:')===false)card.append(node('span',row.message));
    card.append(node('span',row.cta,{class:'sponsor-admin-cta'}));target.append(card);
  }
  if(row.presentation?.social_channels?.length)target.append(node('p','Featured social scope: '+row.presentation.social_channels.map(c=>c==='bluesky'?'Bluesky':'YouTube Shorts').join(' · ')+'. Publication is separately controlled.'));
}

// Generate only the server-approved external aggregate. Never use internal rows.
export function sponsorReportHtml(campaign,shareable){
  if(!shareable||!Number.isSafeInteger(shareable.totals?.measured_ids)||shareable.totals.measured_ids<10)throw Error('Sponsor-safe report unavailable.');
  const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
  const num=v=>v==null||v===''||!Number.isFinite(Number(v))||Number(v)<0?'Unavailable':Number(v).toLocaleString('en-US');
  const ctr=v=>v==null||!Number.isFinite(Number(v))?'Unavailable':Number(v).toFixed(2)+'%';
  const social=(Array.isArray(shareable.social)?shareable.social:[]).filter(r=>['bluesky','youtube'].includes(r.channel)&&r.complete===true&&r.status==='available'&&Number.isSafeInteger(r.publications)&&r.publications>0);
  const rows=shareable.breakdown_suppressed?[]:Array.isArray(shareable.breakdown)?shareable.breakdown:[];
  if(rows.some(r=>!Number.isSafeInteger(r.measured_ids)||r.measured_ids<10))throw Error('Small groups are not exportable.');
  const versions=shareable.versions_suppressed?[]:shareable.versions??[];
  if(versions.some(v=>!Number.isSafeInteger(v.revision)||v.revision<1||!Number.isSafeInteger(v.measured_ids)||v.measured_ids<10))throw Error('Invalid campaign version for export.');
  const t=shareable.totals;
  const stats=[['Rendered impressions',num(t.rendered)],['Viewable impressions',num(t.viewable)],['Unique tracked reach',num(t.reached)],['Clicks',num(t.clicks)],['CTR',ctr(t.ctr_rendered)]];
  const headers=['Placement','Platform','Rendered','Viewable','Reach','Clicks','CTR'];
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pack One sponsorship report</title><style>body{font:15px/1.55 system-ui,sans-serif;color:#101820;max-width:920px;margin:36px auto;padding:0 24px}h1,h2{color:#1e4d7a}h1{margin-bottom:4px}.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:12px;margin:24px 0}.metric{border:1px solid #d5dbe1;padding:14px}.metric strong{display:block;font-size:25px}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:8px;border-bottom:1px solid #d5dbe1}th{background:#edf1f5}small{color:#5f6770}@media print{body{margin:0;padding:0}.metric,tr{break-inside:avoid}}</style></head><body><h1>Pack One · Sponsorship report</h1><h2>'+esc(campaign.sponsor)+'</h2><p>Campaign dates: '+esc(formatDate(campaign.starts_at))+' – '+esc(formatDate(campaign.ends_at))+'</p><p>Measured activity through '+esc(formatDate(new Date()))+' (report generated). This is a snapshot, not a forecast.</p><div class="metrics">'+stats.map(([label,value])=>'<div class="metric">'+esc(label)+'<strong>'+esc(value)+'</strong></div>').join('')+'</div>'+
    (rows.length?'<h2>Placement and platform breakdown</h2><table><thead><tr>'+headers.map(h=>'<th scope="col">'+h+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+[labels[r.placement]||r.placement,r.platform,num(r.rendered),num(r.viewable),num(r.reached),num(r.clicks),ctr(r.ctr_rendered)].map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table>':shareable.breakdown_suppressed?'<p>Detailed placement/platform groups are withheld to protect small samples.</p>':'')+
    (versions.length>1?'<h2>Campaign versions</h2><p>Edits to artwork, links or other settings can start a new version. A player may see more than one version.</p><table><thead><tr>'+['Version',...headers.slice(2)].map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+versions.map(v=>'<tr>'+[num(v.revision),num(v.rendered),num(v.viewable),num(v.reached),num(v.clicks),ctr(v.ctr_rendered)].map(value=>'<td>'+esc(value)+'</td>').join('')+'</tr>').join('')+'</tbody></table>':shareable.versions_suppressed?'<p>Campaign versions are withheld to protect small samples.</p>':'')+
    (social.length?'<h2>Featured social credit</h2><table><thead><tr><th>Channel</th><th>Verified public credits</th><th>Provider totals</th></tr></thead><tbody>'+social.map(r=>'<tr><th>'+esc(r.label)+'</th><td>'+num(r.publications)+'</td><td>'+esc(socialMetricSummary(r))+'</td></tr>').join('')+'</tbody></table><p>Provider lifetime counts on credited public posts, not ad impressions or unique audience. Public caption credit is verified; individual image exposure is not.</p>':'')+'<h2>Measurement</h2><p>Rendered impressions are client-confirmed displays. Viewability is an estimated display of at least 50% for one second. Unique tracked reach counts distinct player IDs with a viewable impression, not unique people; placement and platform reach can overlap. Clicks are deduplicated link activations; CTR is clicks divided by rendered impressions. Unmeasured activity is not estimated.</p></body></html>';
}
function campaignProgress(row,now=Date.now()){
  const start=Date.parse(row.starts_at),end=Date.parse(row.ends_at);
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)return 'Campaign dates unavailable.';
  if(now<start)return 'Scheduled dates have not started.';
  if(now>=end)return 'Scheduled dates complete.';
  return Math.round(100*(now-start)/(end-start))+'% of booked time elapsed (not impression delivery).';
}

export async function renderSponsorships(root,request,{isCurrent=()=>true}={}){
  const panel=node('section',null,{class:'sponsorship-admin'});
  panel.append(node('h1','Sponsorships'),node('p','Create drafts, preview placements and reserve exclusive campaign dates. Delivery is controlled separately.'));
  const notice=node('p','',{role:'status','aria-live':'polite'}),list=node('div'),editor=node('div'),preview=node('div'),report=node('div');
  const nav=node('div',null,{class:'sponsor-admin-actions'});
  const defaults=node('select',null,{'aria-label':'Campaign package'});
  for(const [v,t] of [['mixed','Draft Run — $49'],['powered-cube','Powered Cube — $49'],['latest','Latest Set — $49'],['all','All Dailies — $99 intro'],['presenting','Presenting partner — custom price'],['launch','Set launch — $79'],['home_banner','Home banner — custom price']]){
    const opt=node('option',t,{value:v});defaults.append(opt);
  }
  nav.append(defaults,action('New draft',()=>edit(null,defaults.value)),action('Refresh campaigns',()=>void refresh()));
  const draftFile=node('input',null,{type:'file',accept:'.json,application/json',hidden:'','aria-label':'Partner draft file'});
  nav.append(action('Import partner draft',()=>draftFile.click()),draftFile);
  draftFile.addEventListener('change',async()=>{
    const file=draftFile.files?.[0];draftFile.value='';
    if(!file||busy||!alive())return;
    setBusy(true);
    let template;
    try{
      if(file.size>16384)throw Error();
      template=importPresentingDraft(JSON.parse(await file.text()));
    }catch{tell('Choose a valid presenting partner draft JSON file. Your current form is unchanged.');return;}
    finally{setBusy(false);}
    if(!alive()||editor.childElementCount&&!globalThis.confirm('Replace this form with a new unsaved partner draft?'))return;
    edit(null,'presenting',template);
    tell('Draft loaded locally. Check dates, destination and artwork before saving. Files must be published before scheduling.');
  });
  const inventory=node('div');
  panel.append(notice,report,list,nav,editor,preview,inventory);root.replaceChildren(panel);
  renderSponsorInventory(inventory,request,{isCurrent});
  let campaigns=[],selected=null,offset=0,busy=false,serial=0;
  const alive=()=>isCurrent()&&panel.isConnected;
  const tell=(text)=>{if(alive())notice.textContent=text;};
  const setBusy=value=>{busy=value;for(const control of panel.querySelectorAll('button,input,select'))control.disabled=value||control.dataset.locked==='true';};
  function drawList(){
    list.replaceChildren(node('h2','Campaigns'));
    if(!campaigns.length)list.append(node('p','No sponsorship campaigns yet.'));
    for(const row of campaigns){
      const item=node('article',null,{class:'sponsor-admin-list'});
      item.append(node('strong',row.sponsor),node('span',capitalize(row.status)+' · '+USD.format(row.price_cents/100)),
        node('span',formatDate(row.starts_at)+' to '+formatDate(row.ends_at)),node('span',[...row.inventory.map(x=>labels[x]||x),...(row.presentation?.social_channels||[]).map(c=>c==='bluesky'?'Bluesky credit':'YouTube Shorts credit')].join(' · ')),
        action('View / edit',()=>edit(row)),action('Campaign report',()=>void showReport(row)));
      list.append(item);
    }
    if(offset!==null)list.append(action('Load more',()=>void refresh(offset)));
  }
  async function showReport(row){
    if(busy||!alive())return;
    setBusy(true);report.replaceChildren(node('h2','Campaign report'),node('p','Loading measured activity…'));tell('Loading campaign report…');
    try{
      const data=await request(BASE+'/'+row.id+'/report');if(!alive())return;
      report.replaceChildren(node('h2',row.sponsor+' · Campaign report'),node('p','Eligible = issued placement opportunities; rendered = client-confirmed display; viewable = at least 50% visible for one second (client estimate); clicks = deduplicated link activations; reach = distinct tracked player IDs, not people. CTR = clicks / rendered.'));
      report.append(node('p',campaignProgress(row)));
      const totals=node('div',null,{class:'cards sponsor-report-totals'});
      for(const [label,key] of [['Rendered impressions','rendered'],['Viewable impressions','viewable'],['Unique tracked reach','reached'],['Clicks','clicks']]){
        const value=data.totals?.[key],card=node('div',null,{class:'card'});
        card.append(node('span',label),node('strong',value==null?'Unavailable':Number(value).toLocaleString()));totals.append(card);
      }
      report.append(totals);
      const table=node('table'),head=node('thead'),hr=node('tr');
      const columns=['Placement','Platform','Eligible','Rendered','Viewable','Clicks','Reach','CTR'];
      for(const name of columns)hr.append(node('th',name,{scope:'col'}));
      head.append(hr);table.append(head);
      const body=node('tbody');
      for(const r of [{...data.totals,placement:'All',platform:'All'},...data.breakdown]){
        const tr=node('tr');for(const v of [labels[r.placement]||r.placement,r.platform,r.eligible,r.rendered,r.viewable,r.clicks,r.reached,r.ctr_rendered==null?'—':r.ctr_rendered.toFixed(2)+'%'])tr.append(node('td',String(v)));body.append(tr);
      }
      table.append(body);const scroll=node('div',null,{class:'scroll'});scroll.append(table);report.append(scroll);
      if(data.versions?.length){
        report.append(node('h3','Campaign versions'),node('p','Edits to artwork, links or other settings can start a new version. Reach can overlap across versions.'));
        const grid=node('table'),header=node('tr');
        for(const label of ['Version','Rendered','Viewable','Reach','Clicks','CTR'])header.append(node('th',label,{scope:'col'}));
        grid.append(header);
        for(const v of data.versions){
          const tr=node('tr');
          for(const value of [v.revision,v.rendered,v.viewable,v.reached,v.clicks])tr.append(node('td',value==null?'Unavailable':value.toLocaleString('en-US')));
          tr.append(node('td',v.ctr_rendered==null?'—':v.ctr_rendered.toFixed(2)+'%'));grid.append(tr);
        }
        const wrap=node('div',null,{class:'scroll'});wrap.append(grid);report.append(wrap);
        if(data.shareable?.versions_suppressed)report.append(node('p','Small version groups are withheld from sponsor exports.'));
      }
      report.append(node('h3','Featured social credit'));
      if(!data.social?.scope?.length)report.append(node('p','No featured social channels reserved for this campaign.'));
      else {
        const socialTable=node('table'),socialHead=node('thead'),socialHeader=node('tr');
        for(const title of ['Channel','Verified public credits','Provider totals'])socialHeader.append(node('th',title,{scope:'col'}));
        socialHead.append(socialHeader);socialTable.append(socialHead);
        const socialBody=node('tbody');
        for(const r of data.social.channels||[]){
          const tr=node('tr');
          for(const value of [r.label,socialEvidenceLabel(r),socialMetricSummary(r)])tr.append(node('td',value));
          socialBody.append(tr);
          if(r.posts?.length){
            const detail=node('tr'),cell=node('td',null,{colspan:'3'});
            for(const post of r.posts){
              const url=String(post.url||'');
              if(/^https:\/\/(?:youtu\.be\/[A-Za-z0-9_-]{11}|bsky\.app\/profile\/[^/]+\/post\/[A-Za-z0-9._~-]+)$/.test(url)){
                cell.append(node('a',formatDate(post.at)+' · View credited post',{href:url,target:'_blank',rel:'noopener noreferrer'}),node('span',' · '));
              }
            }
            detail.append(cell);socialBody.append(detail);
          }
        }
        socialTable.append(socialBody);const socialScroll=node('div',null,{class:'scroll'});socialScroll.append(socialTable);report.append(socialScroll);
        report.append(node('p','Public caption credits are matched to the reserved channel and campaign period. Provider lifetime counts are separate from in-app impressions; individual exposure to the sponsor artwork is not measured.'));
      }
      if(data.shareable){report.append(action('Download sponsor report',()=>{
        try{const html=sponsorReportHtml(row,data.shareable),url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));const a=node('a',null,{href:url,download:'pack-one-sponsorship-report.html'});document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(error){tell(error.message);}
      }));report.append(action('Export sponsor-safe aggregate JSON',()=>{
        const payload={campaign:row.sponsor,starts_at:row.starts_at,ends_at:row.ends_at,measurement:'Tracked player IDs; not unique people. Client-reported display, estimated viewability and click activations.',...data.shareable};
        const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));const a=node('a',null,{href:url,download:'sponsorship-report.json'});document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
      }));}
      else report.append(node('p','Sponsor export is unavailable until at least 10 distinct tracked player IDs are measured.'));
      if(data.shareable?.breakdown_suppressed)report.append(node('p','Small placement/platform groups are withheld from sponsor exports.'));
      tell('Campaign report loaded.');
    }catch(error){if(alive())report.replaceChildren(node('h2','Campaign report'),node('p','Campaign report unavailable.'));tell(error.message||'Could not load report.');}finally{if(alive())setBusy(false);}
  }
  async function refresh(page=0){
    if(busy||!alive())return;
    const turn=++serial;setBusy(true);tell('Loading campaigns…');
    try{
      const result=await request(BASE+'?offset='+page);
      if(!alive()||turn!==serial)return;
      campaigns=page?[...campaigns,...result.campaigns]:result.campaigns;
      offset=result.next_offset;drawList();tell('Campaigns loaded.');
    }catch(error){tell(error.message||'Could not load campaigns.');}
    finally{if(alive()&&turn===serial)setBusy(false);}
  }
  function edit(row,kind='mixed',template=null){
    if(busy||!alive())return;
    selected=row;
    const termsLocked=row?.terms_locked===true;
    const start=new Date();start.setUTCDate(start.getUTCDate()+1);start.setUTCHours(8,0,0,0);
    const end=new Date(start);end.setUTCDate(end.getUTCDate()+(kind==='launch'?14:30));
    const current=row?campaignFields(row):template??{...packageDefaults(kind),sponsor:'',message:'',cta:'Visit sponsor',destination:'',logo_path:'',state:'draft',starts_at:start.toISOString(),ends_at:end.toISOString()};
    editor.replaceChildren(node('h2',row?'Edit campaign':'New campaign draft'));
    const form=node('form',null,{class:'sponsor-admin-form'});
    const sponsor=field(form,'Sponsor name','sponsor',current.sponsor,{max:80});
    const message=field(form,'Message','message',current.message,{max:140,required:false});
    const cta=field(form,'Link text','cta',current.cta,{max:40});
    const destination=field(form,'HTTPS destination','destination',current.destination,{type:'url',max:2048});
    const logo=node('input',null,{type:'hidden',name:'logo_path'});logo.value=current.logo_path;form.append(logo);
    const uploadLabel=node('label','Sponsor logo (PNG, JPEG or WebP)');
    const upload=node('input',null,{type:'file',accept:'image/png,image/jpeg,image/webp'});
    upload.required=!logo.value;uploadLabel.append(upload);form.append(uploadLabel);
    const logoStatus=node('span',logo.value?'Logo saved':'Choose an approved logo.');uploadLabel.append(logoStatus);
    const hosted=field(form,'Or use a published logo path','hosted_logo',logo.value.startsWith('/assets/sponsors/')?logo.value:'',{required:false,max:140});
    const previousLogo=logo.value.startsWith('data:')?logo.value:'';
    hosted.addEventListener('input',()=>{
      const path=hosted.value.trim();
      const valid=/^\/assets\/sponsors\/[a-z0-9][a-z0-9_-]{0,110}\.(png|webp|jpg|jpeg)$/.test(path);
      hosted.setCustomValidity(path&&!valid?'Enter a published Pack One logo path.':'');
      upload.value='';logo.value=valid?path:previousLogo;upload.required=!logo.value;
      logoStatus.textContent=valid?'Using published logo':previousLogo?'Using saved logo':'Choose an approved logo.';
    });
    let logoRead=0;
    upload.addEventListener('change',async()=>{
      const ticket=++logoRead,file=upload.files?.[0];
      if(!file)return;
      try{
        if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>4*1024*1024)throw Error('Choose a PNG, JPEG or WebP smaller than 4 MB.');
        setBusy(true);const bitmap=await createImageBitmap(file);
        try{
          if(!bitmap.width||!bitmap.height||bitmap.width*bitmap.height>16000000)throw Error('Image dimensions are too large.');
          const canvas=document.createElement('canvas'),context=canvas.getContext('2d');
          if(!context)throw Error('Logo conversion is unavailable.');
          let url='';
          for(const max of [320,240,160,120,96]){
            const scale=Math.min(1,max/bitmap.width,(max/2)/bitmap.height);
            canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
            context.clearRect(0,0,canvas.width,canvas.height);context.drawImage(bitmap,0,0,canvas.width,canvas.height);
            url=canvas.toDataURL('image/png');if(url.length<=65536)break;
          }
          if(url.length>65536||!url.startsWith('data:image/png;base64,'))throw Error('Logo is too large after conversion.');
          if(!alive()||ticket!==logoRead||!form.isConnected)return;
          hosted.value='';hosted.setCustomValidity('');logo.value=url;upload.required=false;logoStatus.textContent='New logo ready';displayPreview(preview,collectCreative());
        }finally{bitmap.close();}
      }catch(error){if(alive()&&ticket===logoRead){logoStatus.textContent=error.message||'Could not read logo.';upload.value='';upload.required=!logo.value;}}
      finally{if(alive()&&ticket===logoRead)setBusy(false);}
    });
    let originalStart=current.starts_at,originalEnd=current.ends_at;
    const scheduleHint=node('p','Times use your device’s time zone ('+timeZoneLabel()+'). The campaign ends at the time shown.',{id:'sponsor-schedule-hint',class:'sponsor-admin-hint'});
    form.append(scheduleHint);
    const starts=field(form,'Start date and time','starts_at',originalStart?localCampaignDate(originalStart):'',{type:'datetime-local'});
    const ends=field(form,'End date and time','ends_at',originalEnd?localCampaignDate(originalEnd):'',{type:'datetime-local'});
    for(const input of [starts,ends]){input.step='60';input.setAttribute('aria-describedby',scheduleHint.id);}
    const price=field(form,'Campaign price ($ USD)','price_dollars',campaignPriceDollars(current.price_cents),{type:'number'});
    price.min='0';price.max='1000000';price.step='0.01';price.inputMode='decimal';price.placeholder='49.00';
    const placements=node('fieldset');placements.append(node('legend','Exclusive placements'));
    const boxes=Object.keys(labels).map(slot=>{
      const label=node('label'),box=node('input',null,{type:'checkbox',name:'inventory',value:slot});
      box.checked=current.inventory.includes(slot);label.append(box,node('span',labels[slot]));placements.append(label);return box;
    });form.append(placements);
    const presentingFields=node('fieldset');presentingFields.append(node('legend','Presenting partner artwork'),node('p','Use approved artwork hosted on Pack One. Desktop banner: 4:1. Mobile banner: 2:1. Reserve all three Dailies for presenting credit; leaderboard attribution is optional.'));
    const artFields=Object.fromEntries([
      ['desktop_banner_path','Desktop banner path'],['mobile_banner_path','Mobile banner path'],['dark_logo_path','Dark-theme wordmark path (optional)'],['leaderboard_logo_path','Leaderboard mark path (optional)'],['leaderboard_dark_logo_path','Dark-theme leaderboard mark path (optional)']
    ].map(([key,label])=>[key,field(presentingFields,label,key,current.presentation?.[key],{required:false,max:140})]));
    const socialFields=node('fieldset');socialFields.append(node('legend','Featured social channels'),node('p','Reserve social credit for the presenting partner. Publication and paid-promotion disclosure are separately controlled.'));
    const socialBoxes=[['bluesky','Bluesky question'],['youtube','YouTube Shorts and TikTok']].map(([value,label])=>{
      const box=node('input',null,{type:'checkbox',name:'social_channels',value});
      box.checked=Boolean(current.presentation?.social_channels?.includes(value));
      const item=node('label');item.append(box,node('span',label));socialFields.append(item);return box;
    });
    presentingFields.append(socialFields);
    form.append(presentingFields);
    const syncArt=()=>{const enabled=boxes.find(b=>b.value==='presenting_home').checked;presentingFields.hidden=!enabled;};
    for(const box of boxes)box.addEventListener('change',syncArt);syncArt();
    const state=node('select',null,{name:'state'});
    const states=row?STATES:['draft'];
    for(const s of states){
      if(!termsLocked||s!=='draft')state.append(node('option',capitalize(s),{value:s}));
    }
    state.value=current.state;const stateLabel=node('label','Campaign state');stateLabel.append(state);form.append(stateLabel);
    const collectCreative=()=>({sponsor:sponsor.value,message:message.value,cta:cta.value,destination:destination.value,logo_path:logo.value,
      inventory:boxes.filter(b=>b.checked).map(b=>b.value),...(boxes.some(b=>b.value==='presenting_home'&&b.checked)?{presentation:{variant:'presenting-v1',...Object.fromEntries(Object.entries(artFields).filter(([,input])=>input.value.trim()).map(([key,input])=>[key,input.value.trim()])),...(socialBoxes.some(b=>b.checked)?{social_channels:socialBoxes.filter(b=>b.checked).map(b=>b.value)}:{})}}:{})});
    const collect=()=>{
      const starts_at=campaignDateISO(starts.value,originalStart),ends_at=campaignDateISO(ends.value,originalEnd);
      if(Date.parse(ends_at)<=Date.parse(starts_at))throw Error('The end date and time must be after the start.');
      return {...collectCreative(),starts_at,ends_at,price_cents:campaignPriceCents(price.value),state:state.value};
    };
    const controls=node('div',null,{class:'sponsor-admin-actions'});
    controls.append(action('Preview',()=>displayPreview(preview,collectCreative())),action('Copy as new draft',()=>{
      if(!row)return;
      selected=null;editor.querySelector('h2').textContent='Renew / copy campaign as new draft';state.replaceChildren(node('option','Draft',{value:'draft'}));state.value='draft';
      for(const control of form.querySelectorAll('[data-locked]')){delete control.dataset.locked;control.disabled=false;}
      const next=new Date(Math.max(Date.now()+86400000,Date.parse(row.ends_at))),finish=new Date(next);
      finish.setUTCDate(finish.getUTCDate()+30);
      originalStart=next.toISOString();originalEnd=finish.toISOString();
      starts.value=localCampaignDate(originalStart);ends.value=localCampaignDate(originalEnd);
      if(row.inventory.length===7)price.value=campaignPriceDollars(14900);
      save.textContent='Create draft';tell('Check new dates and price before saving the new draft.');
    }));
    const save=node('button',row?'Save campaign':'Create draft',{type:'submit',class:'primary'});controls.append(save);form.append(controls);
    editor.append(form);displayPreview(preview,current);
    if(row?.state==='archived'){
      for(const control of form.querySelectorAll('input,select,button[type=submit]')){control.disabled=true;control.dataset.locked='true';}
      tell('Archived campaigns are read-only. Create a new draft to renew.');
    }else if(termsLocked){
      for(const control of [sponsor,starts,ends,...boxes,...socialBoxes]){control.disabled=true;control.dataset.locked='true';}
      tell('The booking has started. Copy it as a new draft to change the sponsor, dates, or placements.');
    }
    form.addEventListener('submit',async event=>{
      event.preventDefault();if(busy||!alive())return;
      let values;const target=selected;
      try{values=collect();}catch(error){tell(error.message);return;}
      if(!values.inventory.length){tell('Select at least one placement.');return;}
      if(!values.logo_path){tell('Choose an approved logo.');return;}
      if(values.state==='scheduled'&&target?.state!=='scheduled'&&!globalThis.confirm('Reserve these exclusive placements for the selected dates?'))return;
      setBusy(true);tell('Saving campaign…');
      try{
        await verifyPublishedArt(values);
        if(!alive())return;
        const path=target?BASE+'/'+target.id:BASE;
        const result=await request(path,target?{campaign:values,expected_revision:target.revision}:{campaign:values},'POST');
        if(!alive())return;
        setBusy(false);edit(result.campaign);await refresh();tell('Campaign saved.');
      }catch(error){tell(error.message||'Campaign could not be saved.');}
      finally{if(alive())setBusy(false);}
    });
  }
  await refresh();
  const active=campaigns.find(row=>row.status==='active');
  if(active&&alive())await showReport(active);
}
