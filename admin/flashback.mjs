// Flashback Draft calendar (issue 1808). Every administrator can view it; only
// the Owner can change it. Dates are Pacific game days, stored as YYYY-MM-DD
// and shown as readable dates.
const esc=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const API='/v1/admin/flashback';
// Date-only values, formatted in UTC so a calendar day never shifts.
const fmt=(day,options)=>new Intl.DateTimeFormat('en-US',{timeZone:'UTC',...options}).format(new Date(day+'T12:00:00Z'));
export function flashbackDates(start,end) {
  if(start===end)return fmt(start,{month:'short',day:'numeric',year:'numeric'});
  const sameYear=start.slice(0,4)===end.slice(0,4),sameMonth=sameYear&&start.slice(5,7)===end.slice(5,7);
  return sameMonth?`${fmt(start,{month:'short',day:'numeric'})} – ${fmt(end,{day:'numeric'})}, ${start.slice(0,4)}`
    :sameYear?`${fmt(start,{month:'short',day:'numeric'})} – ${fmt(end,{month:'short',day:'numeric'})}, ${start.slice(0,4)}`
    :`${fmt(start,{month:'short',day:'numeric',year:'numeric'})} – ${fmt(end,{month:'short',day:'numeric',year:'numeric'})}`;
}
// Status plus, once started, how many of its days so far have a Daily.
export function flashbackStatus(event) {
  if(event.status==='upcoming')return 'Upcoming';
  const label=event.status==='running'?'Running':'Ended';
  const done=Number(event.generated_days),due=Number(event.days_so_far);
  if(!Number.isFinite(done)||!Number.isFinite(due))return label;
  return `${label} · ${done.toLocaleString('en-US')} of ${due.toLocaleString('en-US')} ${due===1?'day':'days'} generated`;
}
const nextDay=day=>new Date(Date.parse(day+'T12:00:00Z')+864e5).toISOString().slice(0,10);

export async function renderFlashbackAdmin(root,request) {
  let data,editing=null;
  try{data=await request(API);}
  catch(error){
    // The page can reach players before the server release that adds the calendar.
    if(error?.status!==404)throw error;
    root.innerHTML='<section class="admin-flashback"><header class="subpage-heading"><h1>Flashback Drafts</h1></header><p role="status">Flashback Drafts can be managed here after the next server release.</p></section>';
    return;
  }
  const setName=id=>data.sets.find(s=>s.set_id===id)?.set_name||`${id.toUpperCase()} (not Live)`;
  const draw=(message='')=>{
    const owner=data.can_edit,event=editing?data.events.find(e=>e.id===editing):null;
    const locked=event&&!event.can_change.details;
    const values=event?{set_id:event.set_id,short_name:event.short_name,start:event.start,end:event.end}:{set_id:'',short_name:'',start:'',end:''};
    const setOptions=[...(values.set_id&&!data.sets.some(s=>s.set_id===values.set_id)?[{set_id:values.set_id,set_name:values.set_id.toUpperCase()}]:[]),...data.sets];
    root.innerHTML=`<section class="admin-flashback">
      <header class="subpage-heading"><h1>Flashback Drafts</h1><p class="admin-quick-links"><a href="?area=corpus">Sets &amp; Data</a></p></header>
      <section class="subpage-section">
      <div class="scroll"><table><thead><tr><th>Title</th><th>Set</th><th>Dates (Pacific)</th><th>Status</th>${owner?'<th>Actions</th>':''}</tr></thead>
        <tbody>${data.events.map(e=>`<tr><th>${esc(e.title)}</th><td>${esc(setName(e.set_id))}</td><td>${esc(flashbackDates(e.start,e.end))}</td>
          <td>${esc(flashbackStatus(e))}</td>
          ${owner?`<td class="flashback-actions">${e.can_change.end?`<button type="button" class="secondary" data-edit="${esc(e.id)}">${e.can_change.details?'Edit':'Change end date'}</button>`:''}
            ${e.can_change.delete?`<button type="button" class="secondary" data-delete="${esc(e.id)}">Delete</button>`:''}</td>`:''}</tr>`).join('')
          ||`<tr><td colspan="${owner?5:4}">No Flashback Drafts scheduled.</td></tr>`}</tbody></table></div></section>
      ${owner?`<section class="subpage-section"><h2>${event?(locked?'Change end date':'Edit Flashback Draft'):'Add a Flashback Draft'}</h2>
        <form id="flashback-form" class="filters">
          <label>Set<select name="set_id" required ${locked?'disabled':''}><option value="">Choose a Live set</option>${setOptions.map(s=>`<option value="${esc(s.set_id)}"${s.set_id===values.set_id?' selected':''}>${esc(s.set_name)}</option>`).join('')}</select></label>
          <label>Name in title<input name="short_name" required maxlength="40" value="${esc(values.short_name)}" placeholder="Avatar" ${locked?'disabled':''}></label>
          <label>Start date (Pacific)<input name="start" type="date" required value="${esc(values.start)}" min="${esc(nextDay(data.today))}" ${locked?'disabled':''}></label>
          <label>End date (Pacific)<input name="end" type="date" required value="${esc(values.end)}" min="${esc(locked?data.today:nextDay(data.today))}"></label>
          <p class="subpage-help" id="flashback-preview" aria-live="polite"></p>
          <button type="submit">${event?'Save changes':'Add Flashback Draft'}</button>${event?' <button type="button" class="secondary" id="flashback-cancel">Cancel</button>':''}
        </form></section>`:'<p class="subpage-help">Only the Owner can change Flashback Drafts.</p>'}
      <p id="flashback-status" role="status">${esc(message)}</p>
    </section>`;
    const status=root.querySelector('#flashback-status');
    const fail=error=>{status.setAttribute('role','alert');status.textContent=error?.message||'The calendar couldn’t be updated. Try again.';};
    const save=async(path,body,done)=>{
      try{data=await request(path,body);editing=null;draw(done);}
      catch(error){fail(error);root.querySelectorAll('button').forEach(b=>{b.disabled=false;});}
    };
    const form=root.querySelector('#flashback-form');
    if(form) {
      const preview=root.querySelector('#flashback-preview');
      const show=()=>{const name=String(new FormData(form).get('short_name')??event?.short_name??'').trim();
        preview.textContent=name?`Players see “Flashback Draft: ${name}”.`:'';};
      form.oninput=show;show();
      form.onsubmit=submit=>{
        submit.preventDefault();
        const f=new FormData(form);
        const next={set_id:locked?event.set_id:String(f.get('set_id')||''),short_name:locked?event.short_name:String(f.get('short_name')||''),
          start:locked?event.start:String(f.get('start')||''),end:String(f.get('end')||'')};
        form.querySelectorAll('button').forEach(b=>{b.disabled=true;});
        status.textContent='Saving…';
        void save(event?`${API}/${encodeURIComponent(event.id)}`:API,event?{event:next,expected_revision:event.revision}:{event:next},
          event?'Flashback Draft saved.':'Flashback Draft added.');
      };
      root.querySelector('#flashback-cancel')?.addEventListener('click',()=>{editing=null;draw();});
    }
    root.querySelectorAll('[data-edit]').forEach(button=>button.onclick=()=>{editing=button.dataset.edit;draw();root.querySelector('#flashback-form')?.scrollIntoView({block:'nearest'});});
    root.querySelectorAll('[data-delete]').forEach(button=>button.onclick=()=>{
      const e=data.events.find(item=>item.id===button.dataset.delete);
      if(!e||!confirm(`Delete ${e.title} (${flashbackDates(e.start,e.end)})?`))return;
      button.disabled=true;
      void save(`${API}/${encodeURIComponent(e.id)}/delete`,{expected_revision:e.revision},'Flashback Draft deleted.');
    });
  };
  draw();
}
