// Owner-only Patreon operations view. GitHub's public workflow metadata contains
// no credentials. Never accept Patreon passwords, cookies or tokens in this UI.
import {renderSeasonControls} from './patreon-season-controls.mjs';
import {renderEditorialOperations} from './patreon-editorial-operations.mjs';
import {renderNativeRecapControls} from './patreon-native-controls.mjs';
const REPO='killjoy00/mtg-ev-analyzer';
const RUNS='https://api.github.com/repos/'+REPO+'/actions/workflows/patreon-desktop-feed.yml/runs?per_page=15';
const CONNECTION_RUNS='https://api.github.com/repos/'+REPO+'/actions/workflows/patreon-publishing.yml/runs?branch=main&per_page=5';
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
export function summarizePatreonRuns(runs=[]) {
 const relevant=runs.filter(r=>r.head_branch==='main'&&['schedule','workflow_dispatch','repository_dispatch','push'].includes(r.event));
 return relevant.slice(0,5).map(r=>({id:r.id,when:r.created_at,status:r.conclusion||r.status,url:r.html_url}));
}
export function summarizePatreonConnection(jobs=[]) {
 const connection=jobs.find(j=>j.name==='connection');
 const publish=jobs.find(j=>j.name==='canary-publish');
 const status=job=>job?(job.conclusion||job.status||'unknown'):'not run';
 return {connection:status(connection),publication:status(publish),
  verified:publish?.conclusion==='success'&&publish.steps?.some(s=>
   s.name==='Publish and independently verify Patreon'&&s.conclusion==='success')===true};
}
export function unifiedPublisherRelease(releases=[]){
 for(const release of Array.isArray(releases)?releases:[]){
  if(release.draft!==false||release.prerelease!==false||release.name!=='Pack One Patreon Publisher for Windows | Remote presentation v1'||!/^patreon-publisher-windows-[a-f0-9]{40}$/.test(release.tag_name||''))continue;
  const url='https://github.com/'+REPO+'/releases/download/'+release.tag_name+'/PackOnePatreonPublisher.zip';
  if(release.assets?.some(asset=>asset.name==='PackOnePatreonPublisher.zip'&&asset.browser_download_url===url&&Number(asset.size)>0))return url;
 }
 return null;
}
export async function renderPatreonPublishing(root,{fetchImpl=fetch,ownerRequest=null}={}) {
 root.innerHTML=`<section class="subpage-section" aria-labelledby="patreon-title">
 <h1 id="patreon-title">Patreon</h1>
 <p class="subpage-help">Check whether Patreon actually received the post. A successful job alone is not proof.</p>
 <h2>Pack One Patreon Publisher</h2>
 <p class="subpage-help">Connect one Windows publisher for Monday’s recap, Wednesday’s Pick of the Week, Season Results and Midseason Set Guide. All player-data and privacy decisions stay in Pack One. No separate installers or credentials per article.</p>
 <p id="unified-download" role="status">Looking for the reviewed unified Windows release…</p>
 <p class="subpage-help">Use the new full Windows release, not an older update ZIP. Close old publishers, extract into a new folder, generate a fresh pairing code, and sign into Patreon. Previous publication receipts remain intact. The new app saves drafts for review; it does not need PostyBirb. Article wording and graphics layouts come from Pack One, so normal editorial changes do not require reinstalling.</p>
 <p id="weekly-pair-status" role="status" aria-live="polite">Checking publisher configuration…</p>
 <label><input type="checkbox" id="weekly-notice-confirmed"> I have verified the original player publication notice commitment.</label>
 <div class="actions"><button type="button" id="weekly-pair" disabled>Generate pairing code</button><button type="button" class="secondary" id="weekly-revoke" disabled>Revoke pairing</button></div>
 <div id="weekly-pair-code" hidden><label for="weekly-pair-value">Copy this code into the Windows helper once. It replaces any earlier code.</label><input type="password" id="weekly-pair-value" readonly autocomplete="off"><button class="secondary" type="button" id="weekly-copy">Copy code</button></div>
 <section id="editorial-draft-controls">
 <h2>Draft review</h2>
 <p>Prepare the four scheduled articles as private Patreon drafts, then email the verified owner when a complete draft is ready. The publisher will never click Publish in this mode.</p>
 <p data-draft-status role="status" aria-live="polite">Checking draft review…</p>
 <label><input type="checkbox" data-draft-verified> I installed the reviewed publisher, verified the creator editor and stopped all older publishers. Enable drafts only.</label>
 <div class="actions"><button type="button" data-draft-enable disabled>Enable draft review</button><button type="button" class="secondary" data-draft-refresh>Refresh drafts</button></div>
 <div data-editorial-operations></div>
 <div data-draft-list></div>
 </section>
 <section id="native-recap-controls"></section>
 <section id="season-patreon-controls"><h2>Season posts</h2><p data-season-status role="status" aria-live="polite">Checking season publisher…</p><button type="button" class="secondary" data-season-refresh>Refresh season posts</button><div data-season-content></div></section>
 <details id="legacy-patreon-history"><summary>Advanced publisher checks and legacy workflow history</summary>
 <h2>Latest Patreon check</h2>
 <details><summary>If posting stops working</summary>
 <p>Check the connection and posting verification here. This page never asks for your Patreon password.</p>
 <p><a href="https://github.com/killjoy00/mtg-ev-analyzer/actions/workflows/patreon-publishing.yml" target="_blank" rel="noopener noreferrer">Open Patreon publishing workflow</a></p>
 </details>
 <div id="patreon-connection-status" role="status" aria-live="polite">Checking the latest connection test…</div>
 <h2>Posting history</h2>
 <p>A post counts as published only when the public page was checked.</p>
 <p class="subpage-help">If posting stops, check the connection above and the recent jobs below.</p>
 <div class="actions"><button type="button" class="secondary" id="patreon-refresh">Refresh workflow history</button>
 <a href="https://github.com/${REPO}/pull/1367" target="_blank" rel="noopener noreferrer">Review publisher implementation</a></div>
 <h2>Recent posting jobs</h2><div id="patreon-runs" role="status" aria-live="polite">Checking GitHub workflow history…</div>
 <p class="subpage-help">These jobs prepare or refresh Pick of the Week on Wednesday and Thursday. Only a verified public post confirms publication.</p>
 </details>
 </section>`;
 const pairPath='/v1/admin/patreon-weekly';
 const pairStatus=root.querySelector('#weekly-pair-status'),pairButton=root.querySelector('#weekly-pair'),revokeButton=root.querySelector('#weekly-revoke'),notice=root.querySelector('#weekly-notice-confirmed'),codeBox=root.querySelector('#weekly-pair-code'),codeValue=root.querySelector('#weekly-pair-value');
 let pairingReady=false,paired=false,pairBusy=false;
 const buttons=()=>{pairButton.disabled=pairBusy||!pairingReady||!notice.checked;revokeButton.disabled=pairBusy||!paired;};
 const clearCode=()=>{codeValue.value='';codeBox.hidden=true;};
 const loadPairing=async()=>{
  if(!ownerRequest){pairStatus.textContent='Owner connection unavailable.';return;}
  try{
   const data=await ownerRequest(pairPath);
   pairingReady=data.configured===true;paired=data.paired===true;
   const latest=data.latest;
   pairStatus.textContent=(pairingReady?(paired?'A Windows publisher is paired.':'Ready to pair a Windows publisher.'):'Backend setup is not active yet.')+(latest?' Latest recap '+latest.week_end+': '+latest.state+'.':'');
  }catch{pairingReady=false;paired=false;pairStatus.textContent='Publisher setup is not available yet.';}
  buttons();
 };
 notice.onchange=buttons;
 pairButton.onclick=async()=>{
  if(pairBusy||!pairingReady||!notice.checked)return;
  if(paired&&!window.confirm('Replace the existing publisher pairing? The previous code will stop working.'))return;
  pairBusy=true;buttons();clearCode();
  try{
   const result=await ownerRequest(pairPath,{action:'pair',noticeConfirmed:true},'POST');
   if(!/^p1w_[A-Za-z0-9_-]{43}$/.test(result.pairingCode||''))throw Error();
   paired=true;codeValue.value=result.pairingCode;codeBox.hidden=false;
   pairStatus.textContent='Copy the new code into the Windows helper. The previous pairing is revoked.';
  }catch{pairStatus.textContent='Could not generate a pairing code. Check the backend connection and try again.';}
  finally{pairBusy=false;buttons();}
 };
 revokeButton.onclick=async()=>{
  if(pairBusy||!paired||!window.confirm('Revoke the Windows publisher? No new automatic post can be submitted with its code. An existing external handoff cannot be recalled.'))return;
  pairBusy=true;buttons();clearCode();
  try{await ownerRequest(pairPath,{action:'revoke'},'POST');paired=false;pairStatus.textContent='Publisher pairing revoked.';}
  catch{pairStatus.textContent='Could not revoke pairing. Check the connection.';}
  finally{pairBusy=false;buttons();}
 };
 root.querySelector('#weekly-copy').onclick=async()=>{
  if(!codeValue.value)return;
  try{await navigator.clipboard.writeText(codeValue.value);pairStatus.textContent='Pairing code copied. Paste it into the Windows helper.';}
  catch{codeValue.type='text';codeValue.select();pairStatus.textContent='Select and copy the displayed code. Keep it private.';}
 };
 void loadPairing();
 const review=root.querySelector('#editorial-draft-controls'),reviewStatus=review.querySelector('[data-draft-status]'),reviewConsent=review.querySelector('[data-draft-verified]'),reviewEnable=review.querySelector('[data-draft-enable]'),reviewList=review.querySelector('[data-draft-list]');
 let reviewAvailable=false,reviewEnabled=false,reviewBusy=false;
 const reviewButtons=()=>{reviewEnable.disabled=reviewBusy||!reviewAvailable||reviewEnabled||!reviewConsent.checked;};
 const reviewCall=(action,params={})=>ownerRequest(pairPath,{action:'draft-admin-'+action,...params},'POST');
 const reviewLoad=async()=>{
  try{
   if(!ownerRequest)throw Error();
   const state=await reviewCall('status');reviewAvailable=state.status==='available';reviewEnabled=state.enabled===true;
   reviewStatus.textContent=reviewAvailable?(reviewEnabled?'Draft review enabled. No automatic public posting.':'Draft review is not enabled.'):'Draft review backend release pending.';
   root.querySelector('#native-recap-controls').hidden=reviewEnabled;
   reviewList.replaceChildren();
   const opsRoot=review.querySelector('[data-editorial-operations]');
   let opsAvailable=false;
   try{
    const operations=await reviewCall('operations-status');
    opsAvailable=renderEditorialOperations(opsRoot,{data:operations,enabled:reviewEnabled,call:reviewCall,refresh:reviewLoad});
   }catch{opsRoot.textContent='Editorial calendar unavailable. Existing draft review remains available.';}
   root.querySelector('#season-patreon-controls').dataset.editorialMode=String(opsAvailable&&reviewEnabled);
   root.querySelector('[data-season-refresh]')?.click();
   reviewList.hidden=opsAvailable;
   if(opsAvailable)return;
   for(const draft of state.drafts||[]){
    const row=document.createElement('p');
    row.textContent=draft.title+' — '+(draft.published?'Published by owner; article edits not verified':draft.ready?'Saved draft':'Incomplete draft; needs review')+' · '+(draft.notification==='sent'?'Email accepted':draft.published?'No review email needed':draft.notification==='attention'?'Email needs attention':draft.ready?'Email pending':'No email until draft is ready');
    if(!draft.published&&!draft.namesCurrent)row.append(' · Name permissions changed: do not publish before reviewing.');
    else if(!draft.published&&draft.ready)row.append(' · Original name permissions checked. Recheck here immediately before publishing.');
    if((draft.published?/^https:\/\/www\.patreon\.com\/posts\/\d{1,20}$/:/^https:\/\/www\.patreon\.com\/PackOne\/posts\/\d{1,20}\/edit$/).test(draft.url)){
     const a=document.createElement('a');a.href=draft.url;a.textContent=draft.published?'Open public post':'Open draft';a.target='_blank';a.rel='noopener noreferrer';row.append(' · ',a);
    }
    reviewList.append(row);
   }
  }catch{reviewAvailable=false;reviewStatus.textContent='Draft review status unavailable.';}
  finally{reviewButtons();}
 };
 reviewConsent.onchange=reviewButtons;
 review.querySelector('[data-draft-refresh]').onclick=()=>void reviewLoad();
 reviewEnable.onclick=async()=>{
  if(reviewBusy||!reviewAvailable||reviewEnabled||!reviewConsent.checked)return;
  reviewBusy=true;reviewButtons();
  try{const r=await reviewCall('enable',{editorConnected:true,oldWritersStopped:true,draftOnly:true});if(r.status!=='draft-only-enabled')throw Error();await reviewLoad();}
  catch{reviewStatus.textContent='Draft review could not be enabled. Check the reviewed update, pairing and verified owner email configuration.';}
  finally{reviewBusy=false;reviewButtons();}
 };
 void reviewLoad();
 void renderNativeRecapControls(root.querySelector('#native-recap-controls'),{ownerRequest});
 void renderSeasonControls(root.querySelector('#season-patreon-controls'),{ownerRequest});
 const downloadPanel=root.querySelector('#unified-download');
 void (async()=>{
  try{
   const r=await fetchImpl('https://api.github.com/repos/'+REPO+'/releases?per_page=30',{headers:{accept:'application/vnd.github+json'},cache:'no-store',signal:AbortSignal.timeout(12000)});
   if(!r.ok)throw Error();
   const url=unifiedPublisherRelease(await r.json());
   if(!url){downloadPanel.textContent='Unified Windows release is not available yet. Do not install the retired separate helpers.';return;}
   const link=document.createElement('a');link.href=url;link.textContent='Download Pack One Patreon Publisher for Windows';link.target='_blank';link.rel='noopener noreferrer';
   downloadPanel.replaceChildren(link);
  }catch{downloadPanel.textContent='Could not check the unified publisher release. Do not install older separate helpers.';}
 })();
 const panel=root.querySelector('#patreon-runs'),refresh=root.querySelector('#patreon-refresh');
 const connectionPanel=root.querySelector('#patreon-connection-status');
 const load=async()=>{
  refresh.disabled=true;panel.textContent='Checking GitHub workflow history…';
  const json=async url=>{
   const r=await fetchImpl(url,{headers:{accept:'application/vnd.github+json'},cache:'no-store',signal:AbortSignal.timeout(12000)});
   if(!r.ok)throw Error('GitHub status unavailable.');
   return r.json();
  };
  const connectionCheck=(async()=>{
   try {
    const data=await json(CONNECTION_RUNS);
    const run=data.workflow_runs?.find(r=>r.head_branch==='main'&&
     ['push','workflow_dispatch'].includes(r.event)&&Number.isSafeInteger(r.id));
    if(!run){connectionPanel.textContent='No connection check has run yet.';return;}
    const jobs=await json('https://api.github.com/repos/'+REPO+'/actions/runs/'+run.id+'/jobs?per_page=100');
    const status=summarizePatreonConnection(jobs.jobs||[]);
    connectionPanel.textContent='Connection check: '+status.connection+'. Post check: '+status.publication+'. '+
     (status.verified?'Public image and text independently verified in the latest check.':'No public post was independently verified by this check. That does not prove publication failed.');
   } catch {connectionPanel.textContent='Could not check Patreon. Open the publishing job for details.';}
  })();
  try{
   const response=await fetchImpl(RUNS,{headers:{accept:'application/vnd.github+json'},cache:'no-store',signal:AbortSignal.timeout(12000)});
   if(!response.ok)throw Error('GitHub workflow history unavailable ('+response.status+').');
   const data=await response.json();if(!Array.isArray(data.workflow_runs))throw Error('Unexpected GitHub response.');
   const rows=summarizePatreonRuns(data.workflow_runs);
   panel.innerHTML=rows.length?'<ul>'+rows.map(r=>'<li><a href="'+esc(r.url)+'" target="_blank" rel="noopener noreferrer">'+esc(new Date(r.when).toLocaleString())+'</a> — '+esc(r.status)+'</li>').join('')+'</ul>':'No recent main-branch weekly pick runs were found.';
  }catch(error){panel.textContent='Could not load workflow history. '+String(error?.message||'Try again.');}
  finally{await connectionCheck;refresh.disabled=false;}
 };
 refresh.onclick=()=>void load();
 await load();
}
