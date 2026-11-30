// Owner management. All untrusted text is inserted through DOM text/value APIs.
const BASE='/v1/admin/sponsorships';
const labels=Object.freeze({
  home_banner:'Daily home banner',
  'format_home:mixed':'Draft Run home card','daily_result:mixed':'Draft Run results',
  'format_home:powered-cube':'Powered Cube home card','daily_result:powered-cube':'Powered Cube results',
  'format_home:latest':'Latest Set home card','daily_result:latest':'Latest Set results',
});
const FORMATS=Object.freeze({mixed:'Draft Run','powered-cube':'Powered Cube',latest:'Latest Set'});
const STATES=['draft','scheduled','paused','archived'];
const USD=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const formatDate=value=>new Date(value).toISOString().replace('T',' ').replace('.000Z',' UTC').replace('Z',' UTC');
export function campaignFields(row){
  return Object.fromEntries(['state','sponsor','message','cta','destination','logo_path','starts_at','ends_at','inventory','price_cents'].map(k=>[k,row[k]]));
}
export function packageDefaults(kind){
  if(kind==='home_banner')return {inventory:['home_banner'],price_cents:0};
  if(kind==='all')return {inventory:Object.keys(labels),price_cents:9900};
  if(kind==='launch')return {inventory:['home_banner','format_home:latest','daily_result:latest'],price_cents:9900};
  if(Object.hasOwn(FORMATS,kind))return {inventory:['format_home:'+kind,'daily_result:'+kind],price_cents:4900};
  throw Error('Unknown sponsorship package.');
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
    if(!Object.hasOwn(labels,slot))continue;
    const card=node('div',null,{class:'sponsor-admin-preview'});
    card.append(node('small',labels[slot]),node('strong',(slot==='home_banner'&&row.inventory.length===7?'All three Dailies sponsored by ':(FORMATS[slot.split(':')[1]]||'Paid sponsorship')+(slot==='home_banner'?' by ':' sponsored by '))+row.sponsor));
    if(/^\/assets\/sponsors\/[a-z0-9][a-z0-9_-]{0,110}\.(?:png|webp|jpg|jpeg)$/.test(row.logo_path||'')||/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(row.logo_path||'')){
      const image=node('img',null,{src:row.logo_path,alt:row.sponsor,loading:'lazy'});
      card.append(image);
    }
    if(row.message&&slot.startsWith('format_home:')===false)card.append(node('span',row.message));
    card.append(node('span',row.cta,{class:'sponsor-admin-cta'}));target.append(card);
  }
}
export async function renderSponsorships(root,request,{isCurrent=()=>true}={}){
  const panel=node('section',null,{class:'sponsorship-admin'});
  panel.append(node('h1','Sponsorships'),node('p','Create drafts, preview placements and reserve exclusive campaign dates. Delivery is controlled separately.'));
  const notice=node('p','',{role:'status','aria-live':'polite'}),list=node('div'),editor=node('div'),preview=node('div'),report=node('div');
  const nav=node('div',null,{class:'sponsor-admin-actions'});
  const defaults=node('select',null,{'aria-label':'Campaign package'});
  for(const [v,t] of [['mixed','Draft Run — $49'],['powered-cube','Powered Cube — $49'],['latest','Latest Set — $49'],['all','All Dailies — $99 intro'],['launch','Set launch — $99'],['home_banner','Home banner — custom price']]){
    const opt=node('option',t,{value:v});defaults.append(opt);
  }
  nav.append(defaults,action('New draft',()=>edit(null,defaults.value)),action('Refresh campaigns',()=>void refresh()));
  panel.append(nav,notice,list,editor,preview,report);root.replaceChildren(panel);
  let campaigns=[],selected=null,offset=0,busy=false,serial=0;
  const alive=()=>isCurrent()&&panel.isConnected;
  const tell=(text)=>{if(alive())notice.textContent=text;};
  const setBusy=value=>{busy=value;for(const control of panel.querySelectorAll('button,input,select'))control.disabled=value||control.dataset.locked==='true';};
  function drawList(){
    list.replaceChildren(node('h2','Campaigns'));
    if(!campaigns.length)list.append(node('p','No sponsorship campaigns yet.'));
    for(const row of campaigns){
      const item=node('article',null,{class:'sponsor-admin-list'});
      item.append(node('strong',row.sponsor),node('span',row.status+' · '+USD.format(row.price_cents/100)),
        node('span',formatDate(row.starts_at)+' — '+formatDate(row.ends_at)),node('span',row.inventory.map(x=>labels[x]||x).join(' · ')),
        action('View / edit',()=>edit(row)),action('Campaign report',()=>void showReport(row)));
      list.append(item);
    }
    if(offset!==null)list.append(action('Load more',()=>void refresh(offset)));
  }
  async function showReport(row){
    if(busy||!alive())return;
    setBusy(true);tell('Loading campaign report…');
    try{
      const data=await request(BASE+'/'+row.id+'/report');if(!alive())return;
      report.replaceChildren(node('h2',row.sponsor+' · Campaign report'),node('p','Eligible = issued placement opportunities; rendered = client-confirmed display; viewable = at least 50% visible for one second (client estimate); clicks = deduplicated link activations; reach = distinct tracked player IDs, not people. CTR = clicks / rendered.'));
      const table=node('table'),head=node('thead'),hr=node('tr');
      const columns=['Placement','Platform','Eligible','Rendered','Viewable','Clicks','Reach','CTR'];
      for(const name of columns)hr.append(node('th',name,{scope:'col'}));
      head.append(hr);table.append(head);
      const body=node('tbody');
      for(const r of [{...data.totals,placement:'All',platform:'All'},...data.breakdown]){
        const tr=node('tr');for(const v of [labels[r.placement]||r.placement,r.platform,r.eligible,r.rendered,r.viewable,r.clicks,r.reached,r.ctr_rendered==null?'—':r.ctr_rendered.toFixed(2)+'%'])tr.append(node('td',String(v)));body.append(tr);
      }
      table.append(body);report.append(table);
      if(data.shareable)report.append(action('Export sponsor-safe aggregate JSON',()=>{
        const payload={campaign:row.sponsor,starts_at:row.starts_at,ends_at:row.ends_at,measurement:'Tracked player IDs; not unique people. Client-reported display, estimated viewability and click activations.',...data.shareable};
        const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));const a=node('a',null,{href:url,download:'sponsorship-report.json'});document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
      }));
      else report.append(node('p','Sponsor export is unavailable until at least 10 distinct tracked player IDs are measured.'));
      if(data.shareable?.breakdown_suppressed)report.append(node('p','Small placement/platform groups are withheld from sponsor exports.'));
      tell('Campaign report loaded.');
    }catch(error){tell(error.message||'Could not load report.');}finally{if(alive())setBusy(false);}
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
  function edit(row,kind='mixed'){
    if(busy||!alive())return;
    selected=row;
    const start=new Date();start.setUTCDate(start.getUTCDate()+1);start.setUTCHours(8,0,0,0);
    const end=new Date(start);end.setUTCDate(end.getUTCDate()+(kind==='launch'?14:30));
    const current=row?campaignFields(row):{...packageDefaults(kind),sponsor:'',message:'',cta:'Visit sponsor',destination:'',logo_path:'',state:'draft',starts_at:start.toISOString(),ends_at:end.toISOString()};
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
          logo.value=url;upload.required=false;logoStatus.textContent='New logo ready';displayPreview(preview,collect());
        }finally{bitmap.close();}
      }catch(error){if(alive()&&ticket===logoRead){logoStatus.textContent=error.message||'Could not read logo.';upload.value='';upload.required=!logo.value;}}
      finally{if(alive()&&ticket===logoRead)setBusy(false);}
    });
    const starts=field(form,'Start (ISO 8601, explicit time zone)','starts_at',current.starts_at,{max:35});
    const ends=field(form,'End (exclusive; ISO 8601)','ends_at',current.ends_at,{max:35});
    const price=field(form,'Campaign price (USD cents)','price_cents',current.price_cents,{type:'number'});
    price.min='0';price.max='100000000';price.step='1';
    const placements=node('fieldset');placements.append(node('legend','Exclusive placements'));
    const boxes=Object.keys(labels).map(slot=>{
      const label=node('label'),box=node('input',null,{type:'checkbox',name:'inventory',value:slot});
      box.checked=current.inventory.includes(slot);label.append(box,node('span',labels[slot]));placements.append(label);return box;
    });form.append(placements);
    const state=node('select',null,{name:'state'});for(const s of (row?STATES:['draft']))state.append(node('option',s,{value:s}));
    state.value=current.state;const stateLabel=node('label','Campaign state');stateLabel.append(state);form.append(stateLabel);
    const collect=()=>({sponsor:sponsor.value,message:message.value,cta:cta.value,destination:destination.value,logo_path:logo.value,
      starts_at:starts.value,ends_at:ends.value,price_cents:Number(price.value),state:state.value,inventory:boxes.filter(b=>b.checked).map(b=>b.value)});
    const controls=node('div',null,{class:'sponsor-admin-actions'});
    controls.append(action('Preview',()=>displayPreview(preview,collect())),action('Copy as new draft',()=>{
      if(!row)return;
      const copy={...collect(),state:'draft'};selected=null;editor.querySelector('h2').textContent='Renew / copy campaign as new draft';state.replaceChildren(node('option','draft',{value:'draft'}));state.value=copy.state;
      for(const control of form.querySelectorAll('[data-locked]')){delete control.dataset.locked;control.disabled=false;}
      const next=new Date(Math.max(Date.now()+86400000,Date.parse(row.ends_at))),finish=new Date(next);
      finish.setUTCDate(finish.getUTCDate()+30);starts.value=next.toISOString();ends.value=finish.toISOString();
      if(row.inventory.length===7)price.value='14900';
      save.textContent='Create draft';tell('Check new dates and price before saving the new draft.');
    }));
    const save=node('button',row?'Save campaign':'Create draft',{type:'submit',class:'primary'});controls.append(save);form.append(controls);
    editor.append(form);displayPreview(preview,current);
    if(row?.state==='archived'){
      for(const control of form.querySelectorAll('input,select,button[type=submit]')){control.disabled=true;control.dataset.locked='true';}
      tell('Archived campaigns are read-only. Create a new draft to renew.');
    }
    form.addEventListener('submit',async event=>{
      event.preventDefault();if(busy||!alive())return;
      const values=collect(),target=selected;
      if(!values.inventory.length){tell('Select at least one placement.');return;}
      if(!values.logo_path){tell('Choose an approved logo.');return;}
      if(values.state==='scheduled'&&target?.state!=='scheduled'&&!globalThis.confirm('Reserve these exclusive placements for the selected dates?'))return;
      setBusy(true);tell('Saving campaign…');
      try{
        const path=target?BASE+'/'+target.id:BASE;
        const result=await request(path,target?{campaign:values,expected_revision:target.revision}:{campaign:values},'POST');
        if(!alive())return;
        setBusy(false);edit(result.campaign);await refresh();tell('Campaign saved.');
      }catch(error){tell(error.message||'Campaign could not be saved.');}
      finally{if(alive())setBusy(false);}
    });
  }
  await refresh();
}
