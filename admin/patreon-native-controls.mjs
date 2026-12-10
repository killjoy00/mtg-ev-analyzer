// Owner-only native recap controls. No editor session data is collected.
const path='/v1/admin/patreon-weekly';
function canonicalPost(value){
 try{
  const u=new URL(value.trim());
  if(u.origin!=='https://www.patreon.com'||u.username||u.password)return null;
  const match=u.pathname.match(/^\/(?:[^/]+\/)?posts\/(?:[^/]+-)?([0-9]+)\/?$/);
  return match?'https://www.patreon.com/posts/'+match[1]:null;
 }catch{return null;}
}
export async function renderNativeRecapControls(root,{ownerRequest}={}){
 if(!root)return;
 root.innerHTML=`<h2>Weekly article</h2>
 <p>Monday recaps use the native creator editor, not the rejected composite. Connect the editor in the Windows publisher once. The new draft-review mode supersedes automatic public posting. Do not use these legacy controls to bypass draft review.</p>
 <p data-native-status role="status" aria-live="polite">Checking native recap…</p>
 <label><input type="checkbox" data-native-connected> I connected the Pack One creator editor and authorize validated native recaps to publish automatically.</label>
 <div class="actions"><button data-native-enable type="button" disabled>Enable native recaps</button><button data-native-disable type="button" disabled>Pause recaps only</button></div>
 <h3>Replace a deleted recap</h3>
 <p>The original receipt remains intact. Only an owner-confirmed deletion, with the old post absent from Patreon’s official campaign listing, can authorize a separate corrected edition.</p>
 <label>Week ending Sunday <input type="date" data-native-week></label>
 <label>Original deleted Patreon post URL <input type="url" data-native-url placeholder="https://www.patreon.com/posts/…"></label>
 <label><input type="checkbox" data-native-deleted> I deleted the original post and authorize its corrected replacement.</label>
 <div class="actions"><button data-native-replace type="button" disabled>Authorize replacement</button><button data-native-refresh type="button" class="secondary">Refresh</button></div>
 <h3>Recover a failed replacement</h3>
 <p>Only for a failed or uncertain replacement. Pause native recaps and close the Windows publisher. In Patreon Creator studio → Library, inspect Posts, scheduled posts and Drafts, including blank drafts created by the failed attempt. Remove only confirmed abandoned copies; do not delete an already correct public post. Wait at least 20 minutes after the failed claim. The server verifies the official campaign listing and preserves the retired attempt.</p>
 <p data-native-rearm-info role="status"></p>
 <label><input type="checkbox" data-native-cleaned> I closed the publisher and confirmed no draft, scheduled or published copy of this failed attempt remains. I authorize one fresh replacement after the reviewed update.</label>
 <div class="actions"><button data-native-rearm type="button" disabled>Arm one corrected retry</button></div>`;
 const get=name=>root.querySelector('[data-native-'+name+']'),status=get('status'),connected=get('connected'),week=get('week'),url=get('url'),deleted=get('deleted');
 const cleaned=get('cleaned');
 let ready=false,enabled=false,busy=false,recovery=null;
 const buttons=()=>{
  get('enable').disabled=!ready||busy||enabled||!connected.checked;
  get('disable').disabled=!ready||busy||!enabled;
  get('replace').disabled=!ready||busy||!deleted.checked||!week.value||!canonicalPost(url.value);
  get('rearm').disabled=!ready||busy||enabled||!recovery||!cleaned.checked;
  get('refresh').disabled=busy;
 };
 const call=(action,params={})=>ownerRequest(path,{action:'native-admin-'+action,...params},'POST');
 const load=async()=>{
  if(!ownerRequest){status.textContent='Owner connection unavailable.';return;}
  try{
   const r=await call('status');ready=r.status==='available';enabled=r.enabled===true;
   if(!ready){status.textContent='Native backend release pending.';return;}
   const last=r.latest?.[0],old=r.legacy?.[0],replacement=r.replacements?.[0];
   recovery=r.recovery_ready&&['claimed','handoff','queued','review'].includes(last?.state)&&replacement?.week_end===last.week_end&&!last.public_url?last:null;
   get('rearm-info').textContent=recovery?'Failed attempt '+recovery.week_end+': '+recovery.last_status+'. Claimed '+new Date(recovery.claimed_at).toLocaleString()+'.':'No eligible failed replacement, or recovery release pending.';
   if(!week.value&&old?.week_end)week.value=old.week_end;
   if(!url.value&&old?.public_url)url.value=old.public_url;
   status.textContent=(enabled?'Native recaps enabled.':'Native recaps paused.')+
    (last?' Latest native recap '+last.week_end+': '+last.state+' ('+last.last_status+').':'')+
    (replacement?' Replacement authorized for '+replacement.week_end+'.':'');
  }catch{ready=false;status.textContent='Native recap status unavailable.';}
  finally{buttons();}
 };
 const action=async(action,params)=>{
  if(busy||!ready)return;busy=true;buttons();
  try{const result=await call(action,params);if(!['native-enabled','native-disabled','replacement-authorized','retry-armed'].includes(result.status))throw Error();await load();}
  catch{status.textContent='Request refused. Check the exact post URL, cleanup confirmation, existing receipt, pause and 20-minute safety window.';}
  finally{busy=false;buttons();}
 };
 for(const el of [connected,week,url,deleted,cleaned]){el.onchange=buttons;el.oninput=buttons;}
 get('enable').onclick=()=>action('enable',{enabled:true,editorConnected:true});
 get('disable').onclick=()=>action('enable',{enabled:false});
 get('replace').onclick=()=>action('authorize-replacement',{week_end:week.value,original_url:canonicalPost(url.value),deletedConfirmed:true});
 get('rearm').onclick=async()=>{
  if(!recovery||!cleaned.checked||enabled)return;
  await action('rearm',{week_end:recovery.week_end,expected_ticket_sha256:recovery.snapshot_ticket_sha256,cleanupConfirmed:true});
  cleaned.checked=false;buttons();
 };
 get('refresh').onclick=()=>load();
 await load();
}
