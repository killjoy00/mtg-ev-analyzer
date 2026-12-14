// Owner-only editorial operations. All server data is rendered as text.
const LABELS={'weekly':'Pack One Weekly','pick-of-week':'Pick of the Week','season-results':'Season Results & Awards','midseason-guide':'Midseason Set Guide'};
const TIMES={'weekly':'noon CT','pick-of-week':'9 AM CT','season-results':'noon CT','midseason-guide':'noon CT'};
const STAGES={'admission':'Player-name permission check','creator':'Creator connection','create':'Opening the new draft','editor':'Recognizing the editor','audience':'Audience settings','text':'Inserting text','inline-upload':'Inserting images','alt-text':'Image metadata','draft-validation':'Saved-draft verification','confirmation':'Review confirmation','publish':'Publication check','receipt':'Recording the draft receipt','unknown':'Unknown stage'};
const EMAIL={'pending':'Email pending','sending':'Email pending','sent':'Email accepted','attention':'Email needs attention'};
export function editorialDate(day){
 if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))return 'Date not determined';
 const d=new Date(day+'T12:00:00Z');
 if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==day)return 'Date not determined';
 return new Intl.DateTimeFormat('en-US',{timeZone:'UTC',weekday:'short',month:'short',day:'numeric',year:'numeric'}).format(d);
}
export function editorialCalendarStatus(c,enabled){
 if(c.reserved)return c.receiptState==='verified'?'Published or verified — see history':'Reserved — see draft history';
 if(c.skipped)return 'Skipped';
 if(c.missed)return 'Missed — no catch-up';
 if(c.guideState==='rejected')return 'Guide rejected';
 if(c.paused)return 'Paused';
 if(!enabled)return 'Draft review not enabled';
 if(c.guideState==='draft')return 'Needs guide approval';
 if(c.guideState==='approved')return 'Approved — awaiting Patreon draft';
 if(c.kind==='season-results'&&!c.day)return 'Waiting for the next season to start';
 return 'Scheduled';
}
export function editorialHistoryStatus(r){
 if(r.published)return r.ownerPublished?'Published by owner — edits not verified':'Published';
 if(r.registered&&r.namesCurrent===false)return 'Name permissions changed — do not publish';
 if(r.ready&&r.namesCurrent===true)return 'Draft ready';
 if(r.ready||r.saved)return 'Saved draft — needs review';
 if(r.recovery)return 'Manual review requested';
 if(!r.registered)return 'Reserved — no registered draft';
 return 'Incomplete draft — needs review';
}
export function editorialFailureStage(stage){
 const m=String(stage||'').match(/^review-(?:before-confirm|after-confirm)-(.+)$/);
 return m&&Object.hasOwn(STAGES,m[1])?STAGES[m[1]]:null;
}
const exactDraftId=r=>{
 if(!r.registered||typeof r.url!=='string')return null;
 return /^https:\/\/www\.patreon\.com\/PackOne\/posts\/(\d{1,20})\/edit$/.exec(r.url)?.[1]||null;
};
const safePublic=url=>typeof url==='string'&&/^https:\/\/www\.patreon\.com\/posts\/\d{1,20}$/.test(url);
function node(parent,tag,text,cls){
 const el=document.createElement(tag);if(text!=null)el.textContent=text;if(cls)el.className=cls;parent.append(el);return el;
}
function link(parent,url,label){
 const a=node(parent,'a',label);a.href=url;a.target='_blank';a.rel='noopener noreferrer';return a;
}
export function renderEditorialOperations(root,{data,enabled,call,refresh}){
 root.replaceChildren();
 if(data.status!=='available'){node(root,'p','Editorial calendar and recovery tools are not deployed yet.','subpage-help');return false;}
 const message=node(root,'p','All scheduled dates are Central Time. Pause stops new reservations; an existing reservation may finish. Resume applies to future dates only.','subpage-help');
 message.setAttribute('role','status');message.setAttribute('aria-live','polite');
 let busy=false;
 const button=(parent,label,action,disabled=false)=>{
  const b=node(parent,'button',label,'secondary');b.type='button';b.disabled=disabled||!enabled;
  b.onclick=async()=>{
   if(busy)return;busy=true;
   const buttons=[...root.querySelectorAll('button')],previous=buttons.map(x=>x.disabled);
   buttons.forEach(x=>x.disabled=true);
   try{
    const result=await action();
    if(result){await refresh();const live=root.querySelector('[role="status"]');if(live)live.textContent=result;}
   }catch{message.textContent='Change not accepted. Refresh the dashboard, then check whether the edition is already reserved or its permissions changed.';}
   finally{busy=false;buttons.forEach((x,i)=>{x.disabled=previous[i];});}
  };return b;
 };
 const scheduleSettings=node(root,'details',null,'admin-method');
 node(scheduleSettings,'summary','Recurring schedule settings');
 const schedules=node(scheduleSettings,'div');
 for(const [kind,label] of Object.entries(LABELS)){
  const lane=data.lanes?.[kind];if(!lane)continue;
  const row=node(schedules,'div',null,'actions');
  node(row,'span',label+' · '+(lane.paused?'Paused':enabled?'Scheduled':'Not enabled'));
  button(row,lane.paused?'Resume '+label:'Pause '+label,async()=>{
   if(!window.confirm(lane.paused?'Resume future '+label+' editions? Missed or skipped editions will not be recreated.':'Pause new '+label+' reservations? Existing drafts and reservations remain intact.'))return null;
   const r=await call('schedule',{kind,paused:!lane.paused});
   if(!['paused','resumed-future'].includes(r.status))throw Error('schedule');
   return r.status==='paused'?label+' paused.':label+' resumed for future dates.';
  });
 }
 node(root,'h3','Editorial calendar');
 for(const c of data.calendar||[]){
  if(!Object.hasOwn(LABELS,c.kind))continue;
  const item=node(root,'div',null,'editorial-list-row');
  node(item,'strong',LABELS[c.kind]+(c.setName?' · '+c.setName:''));
  node(item,'p',(c.day?editorialDate(c.day)+' · '+TIMES[c.kind]:'First day of the next season · noon CT')+
   (c.fallback?' · Thursday fallback '+editorialDate(c.fallback):'')+' — '+editorialCalendarStatus(c,enabled));
  if(c.kind==='midseason-guide'&&c.guideState==='draft'&&!c.skipped&&!c.paused&&!c.missed){
   node(item,'p',data.guideNotice==='sent'?'Approval email accepted.':data.guideNotice==='attention'?'Approval email needs attention.':'Approval email pending.','subpage-help');
   const a=node(item,'a','Review the guide');a.href='#season-patreon-controls';
  }
  if(c.canSkip)button(item,'Skip this edition',async()=>{
   if(!window.confirm('Skip this exact '+LABELS[c.kind]+' edition? This also cancels any fallback window. It cannot be backfilled.'))return null;
   if((await call('skip',{kind:c.kind,key:c.key,confirmed:true})).status!=='skipped')throw Error('skip');
   return 'Edition skipped. Other editions are unchanged.';
  });
 }
 node(root,'h3','Draft review and history');
 const history=Array.isArray(data.history)?data.history:[];
 if(!history.length)node(root,'p','No native article reservations yet.');
 const renderRow=(parent,r)=>{
  if(!Object.hasOwn(LABELS,r.kind))return;
  const item=node(parent,'div',null,'editorial-list-row');
  node(item,'strong',r.title||LABELS[r.kind]);
  node(item,'p',editorialDate(r.day)+' · '+editorialHistoryStatus(r)+(r.email&&!r.published?' · '+(EMAIL[r.email]||'Email status unavailable'):''));
  const stage=editorialFailureStage(r.stage);
  if(!r.published&&!r.ready&&stage)node(item,'p','Stopped at: '+stage+'.','subpage-help');
  if(!r.published&&!r.ready&&Number.isInteger(r.textBlocks)&&Number.isInteger(r.imageCount)&&r.textBlocks>=r.imageCount&&r.imageCount>=1)node(item,'p','Expected saved article: '+(r.textBlocks-r.imageCount)+' text blocks and '+r.imageCount+' individual images. Check their order and all links in the existing draft.','subpage-help');
  const id=exactDraftId(r);
  if(r.published&&safePublic(r.url)){link(item,r.url,'Open public post');return;}
  if(!r.published&&id){
   if(r.namesCurrent===true)node(item,'p','Original name permissions checked. Recheck immediately before publishing.','subpage-help');
   else if(r.namesCurrent===false)node(item,'p','Name permissions changed. Do not publish the original draft; resolve the affected names first.','subpage-help');
   else node(item,'p','Name permissions have not been verified. Refresh before publishing.','subpage-help');
   link(item,r.url,'Open exact draft');
   const actions=node(item,'div',null,'actions');
   button(actions,'Check public status',async()=>{
    const result=await call('check-publication',{edition:r.kind+':'+r.key,draftId:id});
    if(result.status==='owner-published')return 'Publication confirmed by Patreon. Owner-edited content is not manifest-verified.';
    if(result.status==='publication-unconfirmed')return 'No public post confirmed. This does not authorize a new draft.';
    throw Error('public status');
   });
   if(!r.ready&&!r.saved&&r.namesCurrent===true&&!r.recovery&&['handoff','queued','review'].includes(r.state))button(actions,'Review incomplete draft',async()=>{
    if(!window.confirm('Pause scheduled checks in the Windows publisher first. Confirm you will inspect or finish only this exact draft manually, not create a replacement. This will not mark the article verified or resend an email.'))return null;
    const result=await call('recover',{edition:r.kind+':'+r.key,draftId:id,publisherPaused:true,confirmed:true});
    if(result.status!=='manual-review-recorded')throw Error('recovery');
    return 'Manual recovery recorded. Open the exact draft and verify its content; no replacement or automatic publication was authorized.';
   });
   if(r.recovery)node(item,'p','Manual review recorded. Finish or inspect this exact draft in Patreon. No automatic replacement, ready status or email is granted.','subpage-help');
  }else if(!r.published){
   node(item,'p','No verified draft identity is registered. Inspect the Patreon creator library and reconcile with the operator. Do not create a replacement.','subpage-help');
   link(item,'https://www.patreon.com/PackOne','Open Pack One on Patreon');
   if(r.retryAvailable===true)button(item,'Retry this Weekly',async()=>{
    if(!window.confirm('Close the Windows publisher completely. Confirm the corrected editor test passed, and check the Patreon creator library again: no draft, scheduled article or public post exists for this Weekly. Authorize one new draft attempt today? The original failed receipt is retained. No public posting is authorized.'))return null;
    const result=await call('retry-unregistered-weekly',{weekEnd:r.key,publisherStopped:true,cleanupConfirmed:true,editorTestPassed:true});
    if(result.status!=='weekly-retry-authorized')throw Error('weekly retry');
    return 'One retry authorized for today. Open the corrected Windows publisher, enable scheduled drafts and click Check now. The failed attempt is retained in history.';
   });
  }
 };
 const pending=history.filter(r=>!r.published),published=history.filter(r=>r.published);
 for(const r of pending)renderRow(root,r);
 const recent=node(root,'details');node(recent,'summary','Published history ('+published.length+')');
 for(const r of published)renderRow(recent,r);
 if(!published.length)node(recent,'p','No confirmed native publication history.');
 if(data.retiredWeeklyAttempts?.length){
  const retired=node(root,'details');node(retired,'summary','Retired Weekly attempts ('+data.retiredWeeklyAttempts.length+')');
  for(const r of data.retiredWeeklyAttempts)node(retired,'p',editorialDate(r.day)+' — stopped before draft creation; owner authorized one retry.');
 }
 if(data.skips?.length){
  const skipped=node(root,'details');node(skipped,'summary','Skipped editions ('+data.skips.length+')');
  for(const s of data.skips)node(skipped,'p',(LABELS[s.kind]||'Article')+' · '+(s.day?editorialDate(s.day):'Season-close edition')+' — skipped');
 }
 return true;
}
