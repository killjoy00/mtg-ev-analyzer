// Local creator UI only. No cookie export, undocumented API, remote browser,
// credential copying, CAPTCHA bypass or logging of named content.
import {join} from 'node:path';
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {assertPrivateRuntime,publicLocator} from '../weekly-patreon-contract.mjs';
import {nativeHash,normalText,checkNativePackage} from '../weekly-native-contract.mjs';
import {weeklyEditorialHtml} from './pack-one-weekly-editorial.mjs';

const ORIGIN='https://www.patreon.com';
const role=(type,name)=>p=>p.getByRole(type,{name});
const text=value=>p=>p.getByText(value,{exact:true});
const css=value=>p=>p.locator(value);
async function control(page,locators,timeout=12000){
 const end=Date.now()+timeout;
 do{
  for(const pick of locators){
   const loc=pick(page),count=await loc.count();
   if(count>50)continue;
   const visible=[];
   for(let i=0;i<count;i++){const item=loc.nth(i);if(await item.isVisible())visible.push(item);}
   if(visible.length===1)return visible[0];
  }
  if(Date.now()>=end)return null;
  await sleep(200);
 }while(true);
}
// Dismiss only an explicitly identified informational onboarding dialog.
 // Never click generic Confirm/Next/Publish or guess an unfamiliar popup.
export async function dismissEditorIntroduction(page){
 const dialogs=page.getByRole('dialog');const matches=[];
 for(let i=0;i<Math.min(await dialogs.count(),20);i++){
  const d=dialogs.nth(i);
  if(!await d.isVisible())continue;
  const heading=d.getByRole('heading',{name:/^(?:What's new|What’s new|New feature|New features|Introducing the new post editor|Meet the new post editor|Welcome to the new post editor)$/i});
  if(await heading.count()===1&&await heading.isVisible())matches.push(d);
 }
 if(matches.length!==1)return false;
 const d=matches[0];
 if(await d.locator('input,textarea,select,[contenteditable="true"]').count()||await d.getByRole('button',{name:/^(?:Publish|Schedule|Confirm|Delete|Save changes)$/i}).count())return false;
 const dismiss=d.getByRole('button',{name:/^(?:Got it|Dismiss|Close|No thanks)$/i});
 if(await dismiss.count()!==1||!await dismiss.isVisible()||!await dismiss.isEnabled())return false;
 await dismiss.click();
 await d.waitFor({state:'hidden',timeout:5000});
 return true;
}
async function required(page,specs){const found=await control(page,specs);if(!found)throw Error('native-editor-control-missing');return found;}
const CREATOR_SETTINGS=ORIGIN+'/edit/about';
// Ordinary browser-visible new-post URL. A signed-out request redirects
// to Patreon's login. Never call an undocumented write API.
const NEW_POST=ORIGIN+'/posts/new';
const CREATOR_SLUG='packone';
const urlLabel=/^(?:Your Patreon URL|Patreon URL|Custom URL|Vanity URL|Page URL)$/i;
const creatorPath=value=>['/c/'+CREATOR_SLUG,'/'+CREATOR_SLUG].includes(value.replace(/\/$/,'').toLowerCase());
function creatorUrl(page){
 const u=new URL(page.url());
 return u.origin===ORIGIN&&!/login|auth|challenge|captcha/i.test(u.pathname);
}
function matchesCreatorUrl(value){
 const v=String(value||'').trim();
 if(v.toLowerCase()===CREATOR_SLUG)return true;
 try{
  const u=new URL(v.startsWith('patreon.com/')?'https://www.'+v:v.startsWith('www.patreon.com/')?'https://'+v:v);
  return u.origin===ORIGIN&&!u.username&&!u.password&&!u.search&&!u.hash&&creatorPath(u.pathname);
 }catch{return false;}
}
// Read only the official authenticated creator Page details field. A public
// page, profile display name, generic Create button, or user assertion is not
// sufficient to prove that this local session manages the Pack One campaign.
export async function assertNativeCreatorSettings(page,timeout=2500){
 if(page.isClosed())throw Error('native-editor-browser-closed');
 if(!creatorUrl(page))throw Error('native-editor-login-required');
 if(new URL(page.url()).pathname.replace(/\/$/,'')!=='/edit/about')throw Error('native-editor-creator-page-unrecognized');
 const field=await control(page,[role('textbox',urlLabel),p=>p.getByLabel(urlLabel),
  p=>p.getByText(urlLabel,{exact:true}).locator('..').getByRole('textbox'),
  p=>p.getByText(urlLabel,{exact:true}).locator('../..').getByRole('textbox')],timeout);
 if(!field||!await field.isEditable())throw Error('native-editor-creator-page-unrecognized');
 const value=await field.inputValue();
 if(!value.trim())throw Error('native-editor-creator-page-unrecognized');
 if(!matchesCreatorUrl(value))throw Error('native-editor-creator-mismatch');
}
function assertSingleCreatorTab(page){
 if(page.isClosed()||page.context().pages().filter(p=>!p.isClosed()).length!==1)throw Error('native-editor-multiple-tabs');
}
async function keepOnlyCreatorTab(page){
 // The publisher owns a dedicated browser context, not the owner's
 // ordinary browser. Close other tabs without deleting any saved drafts.
 for(const other of page.context().pages())if(other!==page&&!other.isClosed())await other.close();
 assertSingleCreatorTab(page);
}
async function proveCreatorInPlace(page){
 assertSingleCreatorTab(page);
 await page.goto(CREATOR_SETTINGS,{waitUntil:'domcontentloaded',timeout:30000});
 await assertNativeCreatorSettings(page,12000);
 assertSingleCreatorTab(page);
}
export async function assertNativeCreator(page){
 if(page.isClosed())throw Error('native-editor-browser-closed');
 if(!creatorUrl(page))throw Error('native-editor-login-required');
 const initial=page.url();
 // Only used before opening a draft. Saved editor proof is performed by
 // prepareNativePublish, which reopens the exact admitted draft in-place.
 if(scopedNativeDraft(page))throw Error('native-editor-draft-already-open');
 await proveCreatorInPlace(page);
 await page.goto(initial,{waitUntil:'domcontentloaded',timeout:30000});
 if(!creatorUrl(page))throw Error('native-editor-login-required');
 assertSingleCreatorTab(page);
}
// Local profile, ordinary browser login, and a documented read-only creator
// settings screen. Never export cookies or read unrelated settings fields.
export async function openNativeCreator({env=process.env,chromiumImpl,connect=false,loginTimeout=180000}={}){
 assertPrivateRuntime(env);
 if(!env.LOCALAPPDATA)throw Error('native-editor-windows-profile-required');
 const profile=join(env.LOCALAPPDATA,'PackOnePublisher','native-creator');
 await mkdir(profile,{recursive:true});
 const chromium=chromiumImpl||(await import('playwright')).chromium;
 let context;
 try{context=await chromium.launchPersistentContext(profile,{headless:false,acceptDownloads:false,viewport:{width:1200,height:900}});}
 catch{throw Error('native-editor-browser-unavailable');}
 let closed=false;
 context.on('close',()=>{closed=true;});
 try{
  const page=context.pages()[0]||await context.newPage();
  page.setDefaultTimeout(12000);
  await keepOnlyCreatorTab(page);
  await page.goto(CREATOR_SETTINGS,{waitUntil:'domcontentloaded',timeout:30000});
  if(connect){
   const expires=Date.now()+loginTimeout;
   while(true){
    if(closed||page.isClosed())throw Error('native-editor-browser-closed');
    try{await assertNativeCreatorSettings(page);break;}
    catch(e){
     if(closed||page.isClosed())throw Error('native-editor-browser-closed');
     if(e.message==='native-editor-creator-mismatch')throw e;
     if(Date.now()>=expires)throw Error(creatorUrl(page)?'native-editor-creator-page-unrecognized':'native-editor-login-timeout');
     await sleep(500);
    }
   }
  }else{
   await assertNativeCreatorSettings(page,12000);
   await page.goto(ORIGIN+'/',{waitUntil:'domcontentloaded',timeout:30000});
   const studio=await control(page,[role('link',/^Creator studio$/i),role('button',/^Creator studio$/i)],2500);
   if(studio)await studio.click();
   if(!creatorUrl(page))throw Error('native-editor-login-required');
  }
  return {context,page,close:()=>context.close()};
 }catch(error){await context.close().catch(()=>{});if(closed&&error.message.includes('Target page'))throw Error('native-editor-browser-closed');throw error;}
}


// A real blank standard post editor is the only acceptable destination.
// In particular, never reuse a non-empty draft or assume a click succeeded.
// Current documented desktop editor shows Title, Start writing…, Preview
// post and Publish. Placeholder text can be on a child paragraph rather
// than the editable host (ProseMirror and other rich editors).
const editableHost='[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]';
const titleLabel=/^(?:Title|Post title|Add a title|Enter a title|Title your post)$/i;
const bodyLabel=/^(?:Content|Description|Body|Post body|Post content|Write your post|Start writing, or type @ to mention a creator|Start writing(?:\.{3}|…)?|Write something(?:\.{3}|…)?)$/i;
function placeholderHost(labels){
 const attrs=['placeholder','aria-placeholder','data-placeholder','data-empty-text','aria-label'];
 const markers=labels.flatMap(label=>attrs.map(attr=>'['+attr+'="'+label+'" i]'));
 const hosts=editableHost.split(',');
 return hosts.flatMap(host=>markers.flatMap(marker=>[host+marker,host+':has('+marker+')'])).join(',');
}
const titleControls=[
 role('textbox',titleLabel),p=>p.getByLabel(titleLabel),
 p=>p.getByPlaceholder(titleLabel),
 css('input[name="title"],textarea[name="title"],input[data-testid="post-title"],textarea[data-testid="post-title"]'),
 css(placeholderHost(['Title','Post title','Add a title','Enter a title','Title your post'])),
 css('[contenteditable="true"][data-testid="post-title"],[contenteditable=""][data-testid="post-title"]')
];
const bodyControls=[
 role('textbox',bodyLabel),p=>p.getByLabel(bodyLabel),
 p=>p.getByPlaceholder(bodyLabel),
 css(placeholderHost(['Start writing, or type @ to mention a creator','Start writing...','Start writing…','Start writing','Write your post','Post body','Post content','Content','Description','Body','Write something...','Write something…'])),
 css('[contenteditable].tiptap,[contenteditable].ProseMirror,[contenteditable][data-testid="post-body"]'),
 css('[contenteditable][role="textbox"]'),
 css(editableHost)
];
const publishLabel=/^Publish(?: (?:now|post))?$/i;
const publishControls=[
 role('button',publishLabel),
 p=>p.getByTitle(publishLabel).locator('xpath=ancestor-or-self::*[self::button or @role="button"][1]'),
 p=>p.getByText(publishLabel,{exact:true}).locator('xpath=ancestor-or-self::*[self::button or @role="button"][1]')
];
const nextControls=[role('button',/^Next$/i),
 p=>p.getByText(/^Next$/i,{exact:true}).locator('xpath=ancestor-or-self::*[self::button or @role="button"][1]')];
const editorStepControls={
 create:[role('button',/^Create$/i),role('tab',/^Create$/i),p=>p.getByText(/^Create$/i,{exact:true})],
 preview:[role('button',/^Preview$/i),role('tab',/^Preview$/i),p=>p.getByText(/^Preview$/i,{exact:true})]
};
// Owner screenshots show both /PackOne/posts/<id>/edit and the
// provider's title-slug-<id> form after autosave. Both are scoped to
// the same numeric draft identity; never hardcode or log the owner ID.
function scopedNativeDraft(page){
 if(!creatorUrl(page))return null;
 const match=new URL(page.url()).pathname.match(/^\/packone\/posts\/(?:[a-z0-9]+-)*(\d+)\/(edit|preview)\/?$/i);
 return match?{id:match[1],step:match[2].toLowerCase()}:null;
}
function wrongScopedEditor(page){
 if(!creatorUrl(page))return true;
 const match=new URL(page.url()).pathname.match(/^\/([^/]+)\/posts\/(?:[a-z0-9]+-)*\d+\/(?:edit|preview)\/?$/i);
 return !!match&&match[1].toLowerCase()!==CREATOR_SLUG;
}
async function nextEditorStep(page){
 const draft=scopedNativeDraft(page);
 if(!draft||draft.step!=='edit')return null;
 const next=await control(page,nextControls,0);
 if(!next||!await control(page,editorStepControls.create,0)||!await control(page,editorStepControls.preview,0))return null;
 return {next,draftId:draft.id};
}
const createName=/^(?:Create(?: a)?(?: post)?|Create icon|New post)$/i;
const postName=/^(?:Post|New post|Create (?:a )?post)$/i;
const newPostControls=[
 role('menuitem',postName),role('link',/^Post$/i),role('button',/^Post$/i),
 p=>p.getByRole('menu').getByText(postName,{exact:true}),
 p=>p.getByRole('dialog').getByText(postName,{exact:true}),
 p=>p.getByText(/^Post$/i,{exact:true}).locator('xpath=ancestor-or-self::*[self::a or self::button or @role="menuitem" or @role="button"][1]')
];
const creatorControls=[
 role('button',createName),role('link',createName),role('menuitem',createName),
 p=>p.getByTitle(createName).locator('xpath=ancestor-or-self::*[self::a or self::button or @role="button" or @role="menuitem"][1]'),
 p=>p.getByText(/^Create$/i,{exact:true}).locator('xpath=ancestor-or-self::*[self::a or self::button or @role="button" or @role="menuitem"][1]'),
 // Patreon replaced the labelled Create button with a small plus in the
 // left navigation. Never click an unlabeled plus elsewhere in the page.
 p=>p.locator('nav,[role="navigation"],aside,[role="complementary"]').getByRole('button',{name:/^(?:\+|Create icon)$/i}),
 p=>p.locator('nav,[role="navigation"],aside,[role="complementary"]').getByRole('link',{name:/^(?:\+|Create icon)$/i})
];
const navigationError=code=>Object.assign(Error(code),{nativeDiagnosticCode:code});
const NAVIGATION_CODES=new Set(['native-diagnostic-navigation-ambiguous','native-diagnostic-navigation-closed','native-diagnostic-navigation-login','native-diagnostic-navigation-menu','native-diagnostic-navigation-route','native-diagnostic-navigation-existing-draft','native-diagnostic-navigation-editor','native-diagnostic-navigation-preview','native-diagnostic-navigation-preview-draft','native-diagnostic-navigation-preview-content','native-diagnostic-navigation-preview-audience']);
// Only bounded, fixed structural flags can leave a diagnostic. Never
// print DOM attributes, URLs, values, page text, screenshots or secrets.
const layoutCode=/^native-diagnostic-layout-t[01]-b[01]-p[01]-e[0-9]-i[0-9]-s[01]-v[01](?:-n[01])?-r(?:new|edit|post|other)$/;
export const nativeNavigationDiagnosticCode=value=>typeof value==='string'&&!/\s/.test(value)&&(NAVIGATION_CODES.has(value)||audienceCodes.has(value)||inlineCodes.has(value)||layoutCode.test(value))?value:null;
async function titleValue(loc){
 return loc.evaluate(e=>('value' in e)?String(e.value):String(e.innerText||e.textContent||''));
}
// Identify editable hosts, not a nested non-editable placeholder or
// toolbar textbox. Do not pick a generic text field as the title.
async function findEditable(page,specs,{title=null,rich=false}={}){
 for(const spec of specs){
  const matches=spec(page),count=await matches.count(),eligible=[];
  if(count>50)continue;
  for(let i=0;i<count;i++){
   const candidate=matches.nth(i);
   if(!await candidate.isVisible()||!await candidate.isEditable())continue;
   if(!await candidate.evaluate((e,rich)=>{
    if(e.isContentEditable){
     // A descendant inside the same contenteditable is not its own field.
     return !e.parentElement?.isContentEditable&&(!rich||e.getAttribute('contenteditable')!=='plaintext-only');
    }
    return !rich&&e.matches('input:not([type]),input[type="text"],textarea');
   },rich))continue;
   if(title){
    const th=await title.elementHandle();
    if(!th)continue;
    try{if(await candidate.evaluate((e,t)=>e===t||e.contains(t)||t.contains(e),th))continue;}
    finally{await th.dispose();}
   }
   eligible.push(candidate);
  }
  // Ambiguity at any candidate tier is a failure, not permission to select
  // a different unrelated field using a less specific fallback.
  if(eligible.length>1)return null;
  if(eligible.length===1)return eligible[0];
 }
 return null;
}
async function editorFields(page){
 const title=await findEditable(page,titleControls);
 // Body is always a rich editable host. A plain textarea cannot preserve
 // headings or inline image order. The generic host fallback is allowed
 // only after identifying a distinct title.
 const body=await findEditable(page,title?bodyControls:bodyControls.slice(0,-2),{title,rich:true});
 return {title,body};
}
function editorRoute(page){
 const path=new URL(page.url()).pathname;
 if(/^\/posts\/new\/?$/.test(path))return 'new';
 if(scopedNativeDraft(page)||/^\/(?:posts\/[^/]+\/edit|edit\/posts\/[^/]+)\/?$/.test(path))return 'edit';
 if(/^\/posts(?:\/|$)/.test(path))return 'post';
 return 'other';
}
// Owner-local report: boolean control matches and bounded counts only.
// The actual pathname, account, post ID, draft text, and markup never leave.
export async function inspectNativeEditorLayout(page){
 if(page.isClosed()||!creatorUrl(page))return null;
 const {title,body}=await editorFields(page);
 const publish=await control(page,publishControls,0);
 const preview=await control(page,[role('button',/^Preview post$/i),...editorStepControls.preview],0);
 const next=await control(page,nextControls,0);
 const settings=await control(page,[role('heading',/^Settings$/i),p=>p.getByText(/^Settings$/i,{exact:true})],0);
 const counts=await page.evaluate(()=>{
  const visible=e=>{const r=e.getBoundingClientRect();return !!(r.width&&r.height)&&getComputedStyle(e).visibility!=='hidden';};
  const fields=[...document.querySelectorAll('input:not([type]),input[type="text"],textarea,[contenteditable]')].filter(e=>visible(e)&&(e.isContentEditable&&!e.parentElement?.isContentEditable||e.matches('input:not([type]),input[type="text"],textarea')));
  return {editable:Math.min(9,fields.length),frames:Math.min(9,[...document.querySelectorAll('iframe')].filter(visible).length)};
 });
 return 'native-diagnostic-layout-t'+Number(!!title)+'-b'+Number(!!body)+'-p'+Number(!!publish)+'-e'+counts.editable+'-i'+counts.frames+'-s'+Number(!!settings)+'-v'+Number(!!preview)+'-n'+Number(!!next)+'-r'+editorRoute(page);
}
// Playwright locators are re-evaluated after every write. A placeholder
// can disappear when its field gains content. Pin the verified distinct
// hosts locally for this one draft; if the provider replaces a host,
// stop rather than falling back to another field after content is written.
async function pinEditorFields(page,title,body){
 const token=randomBytes(16).toString('hex');
 for(const [field,name] of [[title,'title'],[body,'body']]){
  await field.evaluate((e,value)=>e.setAttribute('data-packone-local-editor',value),token+'-'+name);
 }
 const pinned={title:page.locator('[data-packone-local-editor="'+token+'-title"]'),body:page.locator('[data-packone-local-editor="'+token+'-body"]')};
 if(await pinned.title.count()!==1||await pinned.body.count()!==1)throw navigationError('native-diagnostic-navigation-editor');
 return pinned;
}
async function blankPostFields(page){
 if(page.isClosed())throw navigationError('native-diagnostic-navigation-closed');
 if(!creatorUrl(page)||wrongScopedEditor(page))throw navigationError('native-diagnostic-navigation-login');
 const {title,body}=await editorFields(page);
 if(!title||!body)return null;
 // The current owner UI has Next, not Publish on Create. Require both
 // step labels and the exact Pack One draft edit route to accept Next.
 const publish=await control(page,publishControls,0);
 const transition=publish?null:await nextEditorStep(page);
 if(!publish&&!transition)return null;
 if(normalText(await titleValue(title))||normalText(await body.innerText())||await body.locator('img,video,audio,iframe,figure,object,embed,[data-type="paywallBreakpoint"]').count())
  throw navigationError('native-diagnostic-navigation-existing-draft');
 return {page,...await pinEditorFields(page,title,body),draftId:transition?.draftId||null};
}
async function chosenPage(context,original,initial){
 const extra=context.pages().filter(p=>!initial.has(p)&&!p.isClosed());
 if(extra.length>1)throw navigationError('native-diagnostic-navigation-ambiguous');
 if(extra.length===1)return extra[0];
 if(original.isClosed())throw navigationError('native-diagnostic-navigation-closed');
 return original;
}
async function waitForBlankPost(context,original,initial,timeout,failureCode,{requireScopedDraft=false}={}){
 const until=Date.now()+timeout;
 let last=null;
 do{
  const page=await chosenPage(context,original,initial);
  if(page.url()==='about:blank'){await sleep(150);continue;}
  last=page;
  if(requireScopedDraft){
   if(!creatorUrl(page)||wrongScopedEditor(page))throw navigationError('native-diagnostic-navigation-login');
   // Wait for the provider to identify the exact Pack One edit page.
   // Never type, click Next, or attempt a second creation to obtain an ID.
   if(scopedNativeDraft(page)?.step!=='edit'){await sleep(200);continue;}
  }
  await dismissEditorIntroduction(page);
  const blank=await blankPostFields(page);
  if(blank){await page.bringToFront();return blank;}
  if(Date.now()>=until)break;
  await sleep(200);
 }while(Date.now()<until);
 const report=last?await inspectNativeEditorLayout(last).catch(()=>null):null;
 throw navigationError(nativeNavigationDiagnosticCode(report)||failureCode);
}
// This helper is called ONLY after the authenticated Pack One creator
// proof. Draft review and its synthetic diagnostic use the existing
// browser-visible new-post URL directly: the creator menu can stall on
// an otherwise authenticated dashboard. Keep the historical menu path
// for legacy regression. Neither path falls back after an attempted
// creation. Direct draft mode requires the exact scoped edit identity.
export async function openBlankNativePost(session,{timeout=16000,findTimeout=2500,directDraft=false}={}){
 const {context,page}=session;
 if(!creatorUrl(page))throw navigationError('native-diagnostic-navigation-login');
 const initial=new Set(context.pages());
 if(directDraft){
  try{await page.goto(NEW_POST,{waitUntil:'domcontentloaded',timeout:30000});}
  catch{throw navigationError('native-diagnostic-navigation-route');}
  return await waitForBlankPost(context,page,initial,timeout,'native-diagnostic-navigation-route',{requireScopedDraft:true});
 }
 const create=await control(page,creatorControls,findTimeout);
 if(!create){
  try{await page.goto(NEW_POST,{waitUntil:'domcontentloaded',timeout:30000});}
  catch{throw navigationError('native-diagnostic-navigation-route');}
  return await waitForBlankPost(context,page,initial,timeout,'native-diagnostic-navigation-route');
 }
 try{await create.click();}
 catch{throw navigationError('native-diagnostic-navigation-menu');}
 const until=Date.now()+timeout;
 do{
  const current=await chosenPage(context,page,initial);
  if(current.url()!=='about:blank'){
   if(!creatorUrl(current))throw navigationError('native-diagnostic-navigation-login');
   await dismissEditorIntroduction(current);
   const blank=await blankPostFields(current);
   if(blank){await current.bringToFront();return blank;}
   const post=await control(current,newPostControls,250);
   if(post){
    try{await post.click();}
    catch{throw navigationError('native-diagnostic-navigation-menu');}
    return await waitForBlankPost(context,page,initial,timeout,'native-diagnostic-navigation-editor');
   }
  }
  await sleep(200);
 }while(Date.now()<until);
 throw navigationError('native-diagnostic-navigation-menu');
}

// Extract only semantic content and image properties. This callback runs in
// Chromium and returns no DOM HTML, screenshots, cookies or provider tokens.
export function scanNativeElements(root,inline=false){
 const norm=s=>String(s||'').replace(/\s+/gu,' ').trim();
 const paragraphs=inline?[...root.querySelectorAll('p')]:[];
 return [...root.querySelectorAll('h2,h3,p,img')].flatMap(el=>{
  const rect=el.getBoundingClientRect();
  if(!rect.width||!rect.height||getComputedStyle(el).visibility==='hidden'||getComputedStyle(el).display==='none')return [];
  if(el.tagName==='IMG')return [{type:'image',width:el.naturalWidth,height:el.naturalHeight,
   renderedWidth:rect.width,renderedHeight:rect.height,left:rect.left,right:rect.right,viewport:window.innerWidth,complete:el.complete}];
  const value=norm(el.innerText||el.textContent);
  const paragraphIndex=inline&&el.tagName==='P'?paragraphs.indexOf(el):-1;
  const safe=inline&&paragraphIndex>=0&&el.isContentEditable&&
   !el.querySelector('img,video,audio,iframe,figure,object,embed,button,input,textarea,a[href],[contenteditable="false"]');
  if(!value||!value.replace(/[\s\u200b\u2060\ufeff]/gu,'')){
   // Normal public verification ignores empty markup; insertion proof
   // retains its semantic location and whether the paragraph is editable.
   return inline&&paragraphIndex>=0?[{type:'blank',paragraphIndex,safe}]:[];
  }
  const links=[...el.querySelectorAll('a[href]')].map(a=>a.href);
  return [{type:el.tagName.toLowerCase(),text:value,left:rect.left,right:rect.right,viewport:window.innerWidth,fontSize:parseFloat(getComputedStyle(el).fontSize),overflow:el.scrollWidth>el.clientWidth+2,bold:[...el.querySelectorAll('strong,b')].some(b=>norm(b.innerText||b.textContent)===value),links,...(inline?{paragraphIndex,safe}:{})}];
 });
}
export function matchNativeElements(actual,pack,{exact=false,publicView=false}={}){
 checkNativePackage(pack);
 const expected=pack.text_manifest,media=new Map(pack.media_manifest.map(m=>[m.id,m]));
 const same=(got,want)=>{
  if(!got||got.type!==want.type)return false;
  if(want.type==='image'){
   const m=media.get(want.id);
   if(!got.complete||got.width<Math.min(m.width,480)||got.height<100||Math.abs(got.width/got.height-m.width/m.height)>Math.max(.025,m.width/m.height*.06))return false;
   if(publicView&&(got.left<0||got.right>got.viewport+2||got.renderedWidth<Math.min(220,got.viewport*.55)))return false;
   return true;
  }
  if(publicView&&(got.left<0||got.right>got.viewport+2||got.overflow===true||got.fontSize<14))return false;
  return nativeHash(normalText(got.text))===want.sha256&&(!want.bold||got.bold===true)&&
   (!want.href||got.links?.length===1&&got.links[0]===want.href)&&(!want.href?!(got.links||[]).length:true);
 };
 if(exact)return actual.length===expected.length&&expected.every((b,i)=>same(actual[i],b));
 // Match one contiguous ordered semantic article, not unrelated global
 // metadata or a gallery above the article. Empty paragraphs are ignored.
 let matches=0;
 for(let i=0;i<=actual.length-expected.length;i++)if(expected.every((b,j)=>same(actual[i+j],b)))matches++;
 return matches===1;
}

async function writeClipboard(page,html,plain){
 await page.evaluate(async({html,plain})=>{
  await navigator.clipboard.write([new ClipboardItem({'text/html':new Blob([html],{type:'text/html'}),'text/plain':new Blob([plain],{type:'text/plain'})})]);
 },{html,plain});
}
// Owner screenshots confirm the inline gutter +, Basics > Image, and
// Upload image modal with Select image file and Confirm. Never use the
// top-level post gallery or image URL field.
const inlineCodes=new Set(['native-diagnostic-inline-marker','native-diagnostic-inline-plus','native-diagnostic-inline-menu','native-diagnostic-inline-dialog','native-diagnostic-inline-file','native-diagnostic-inline-confirm','native-diagnostic-inline-inserted','native-diagnostic-inline-alt']);
const inlineError=code=>Object.assign(Error(code),{nativeDiagnosticCode:code});
const markerStates=new Set(['lookup-missing','lookup-ambiguous','lookup-unsafe','selection','clear','caret','line']);
const clearStates=new Set(['marker-present','content-changed','slot-missing','slot-ambiguous','slot-unsafe','slot-shifted']);
const markerError=(state,reason)=>Object.assign(inlineError('native-diagnostic-inline-marker'),{markerState:state,clearState:reason});
// One ordered semantic scan for insertion, recovery and resume. Extra
// empty paragraphs and image-load geometry are not article content.
async function inlineArticleState(body,markers){
 const semantic=[],blanks=[];
 for(const item of await body.evaluate(scanNativeElements,true)){
  if(item.type==='blank'){blanks.push({...item,at:semantic.length});continue;}
  const token=item.type==='p'?String(item.text||'').replace(/[\s\u200b\u2060\ufeff]/gu,''):null;
  semantic.push(markers.has(token)?{...item,text:token}:item);
 }
 return {semantic,blanks};
}
function inlineSemanticKey(semantic){
 return nativeHash(semantic.map(item=>item.type==='image'?{type:'image'}:
  {type:item.type,text:normalText(item.text),links:item.links||[],bold:item.bold===true}));
}
function blankAt(state,at){
 const candidates=state.blanks.filter(b=>b.at===at);
 const eligible=candidates.filter(b=>b.safe);
 if(eligible.length===1)return {index:eligible[0].paragraphIndex,reason:null};
 return {index:null,reason:eligible.length?'slot-ambiguous':candidates.length?'slot-unsafe':'slot-missing'};
}
const plusStates=new Set(['missing','ambiguous','caret-lost','hidden','geometry','blocked','click']);
const plusError=state=>Object.assign(inlineError('native-diagnostic-inline-plus'),{plusState:state});
// A unique whole ASCII nonce paragraph, not a substring or visual line.
async function inlineParagraphs(body){
 return await body.locator('p').evaluateAll(ps=>ps.map(p=>{
  const text=String(p.textContent||'').replace(/\s+/gu,' ').trim();
  const token=s=>String(s||'').replace(/[\s\u200b\u2060\ufeff]/gu,'');
  const r=p.getBoundingClientRect(),s=getComputedStyle(p);
  return {text,token:token(p.textContent),visual:token(p.innerText),
   safe:p.isContentEditable&&!p.querySelector('img,video,audio,iframe,figure,object,embed,button,input,textarea,a[href],[contenteditable="false"]'),
   visible:!!(r.width&&r.height)&&s.visibility!=='hidden'&&s.display!=='none'};
 }));
}
async function exactInlineTarget(body,marker,blank,timeout){
 if(!/^P1-[a-z0-9-]+$/i.test(marker))throw markerError('lookup-unsafe');
 const until=Date.now()+Math.min(timeout,3500);
 do{
  const snapshot=await inlineParagraphs(body);
  let indexes;
  if(blank){
   const handle=await blank.elementHandle();
   if(!handle)throw markerError('lookup-missing');
   try{indexes=[await body.evaluate((root,p)=>[...root.querySelectorAll('p')].indexOf(p),handle)];}
   finally{await handle.dispose().catch(()=>{});}
   if(indexes[0]<0)throw markerError('lookup-missing');
  }else indexes=snapshot.flatMap((p,i)=>p.token===marker?[i]:[]);
  if(indexes.length>1)throw markerError('lookup-ambiguous');
  if(indexes.length===1){
   const index=indexes[0],p=snapshot[index],expected=blank?'':marker;
   if(!p?.safe||p.token!==expected||p.visual!==expected)throw markerError('lookup-unsafe');
   if(p.visible)return {index,snapshot,paragraph:body.locator('p').nth(index)};
  }
  if(Date.now()>=until)throw markerError('lookup-missing');
  await sleep(100);
 }while(true);
}
// Prefer trusted mouse/keyboard events: Remirror tracks its own editor
// selection, not just the browser DOM Range. Only use a full paragraph
// Range for a nonempty wrapped marker when native line selection is short.
async function inlineSelectionIs(paragraph,expected,{collapse=false}={}){
 return await paragraph.evaluate((p,{expected,collapse})=>{
  const token=s=>String(s||'').replace(/[\s\u200b\u2060\ufeff]/gu,'');
  const s=window.getSelection(),inside=n=>!!n&&(n===p||p.contains(n));
  return !!s&&s.rangeCount===1&&s.isCollapsed===collapse&&inside(s.anchorNode)&&inside(s.focusNode)&&
   p.isContentEditable&&token(p.textContent)===expected&&token(p.innerText)===expected&&
   !p.querySelector('img,video,audio,iframe,figure,object,embed,button,input,textarea,a[href],[contenteditable="false"]')&&
   token(s.toString())===(collapse?'':expected);
 },{expected,collapse});
}
async function selectInlineMarker(page,paragraph,marker){
 await paragraph.scrollIntoViewIfNeeded();
 await paragraph.click();
 await page.keyboard.press('Home');
 await page.keyboard.press('Shift+End');
 if(await inlineSelectionIs(paragraph,marker))return;
 // Wrapped markers cannot necessarily be covered by Home/End. Select
 // only their exact paragraph; never write directly to the editor DOM.
 const selected=await paragraph.evaluate((p,expected)=>{
  const token=s=>String(s||'').replace(/[\s\u200b\u2060\ufeff]/gu,'');
  if(!p.isContentEditable||token(p.textContent)!==expected||token(p.innerText)!==expected||
    p.querySelector('img,video,audio,iframe,figure,object,embed,button,input,textarea,a[href],[contenteditable="false"]'))return false;
  const selection=window.getSelection();if(!selection)return false;
  const range=document.createRange();range.selectNodeContents(p);
  selection.removeAllRanges();selection.addRange(range);
  return true;
 },marker);
 if(!selected)throw markerError('selection');
 await sleep(100);
 if(!await inlineSelectionIs(paragraph,marker))throw markerError('selection');
}
// Keep the editor's trusted caret whenever Backspace has already placed
// it correctly. On resume or lost focus, use the original click/Home
// interaction; do not replace a valid caret with a collapsed DOM Range.
async function restoreInlineCaret(page,body,index,{keep=false}={}){
 if(keep){
  const current=await liveInlineLine(body,index);
  if(current)return current;
 }
 const paragraph=body.locator('p').nth(index);
 if(!await paragraph.evaluate(p=>p.isContentEditable&&
    !String(p.innerText||p.textContent||'').replace(/[\s\u200b\u2060\ufeff]/gu,'')&&
    !p.querySelector('img,video,audio,iframe,figure,object,embed,button,input,textarea,a[href],[contenteditable="false"]')))return null;
 await paragraph.scrollIntoViewIfNeeded();
 await paragraph.click();
 await page.keyboard.press('Home');
 let line=await liveInlineLine(body,index);
 if(line&&await inlineSelectionIs(paragraph,'',{collapse:true}))return line;
 const box=await paragraph.boundingBox();
 if(!box||!box.width||!box.height)return null;
 await paragraph.click({position:{x:Math.min(8,box.width/2),y:Math.min(10,box.height/2)}});
 await page.keyboard.press('Home');
 line=await liveInlineLine(body,index);
 return line&&await inlineSelectionIs(paragraph,'',{collapse:true})?line:null;
}
async function prepareInlineParagraph(page,body,marker,blank,timeout,slot=null){
 const initial=await exactInlineTarget(body,marker,blank,timeout);
 const markers=new Set([marker]),before=await inlineArticleState(body,markers);
 const at=blank?before.blanks.find(b=>b.safe&&b.paragraphIndex===initial.index)?.at:
  before.semantic.findIndex(b=>b.type==='p'&&b.paragraphIndex===initial.index&&b.text===marker);
 if(!Number.isInteger(at)||at<0||(slot!==null&&at!==slot))throw markerError('clear','slot-shifted');
 if(blank&&blankAt(before,at).index!==initial.index)throw markerError('clear','slot-ambiguous');
 const expected=before.semantic.filter((_,i)=>blank||i!==at);
 const key=inlineSemanticKey(expected),original=inlineSemanticKey(before.semantic);
 if(!blank){
  await selectInlineMarker(page,initial.paragraph,marker);
  await page.keyboard.press('Backspace');
 }
 // Resolve the logical gap on every re-read. Raw paragraph counts and
 // indices can change when the editor wraps an image, normalizes a blank
 // or inserts/removes a spacer. Never accept a changed article.
 let reason='slot-missing';
 const resolveIndex=async()=>{
  const current=await inlineArticleState(body,markers),currentKey=inlineSemanticKey(current.semantic);
  if(currentKey!==key){reason=!blank&&currentKey===original?'marker-present':'content-changed';return null;}
  const candidate=blankAt(current,at);
  reason=candidate.reason;
  // At the end of the body the provider may add a trailing empty paragraph.
  // The original trusted, collapsed caret can disambiguate ONLY this exact
  // terminal semantic gap; never guess between unrelated blank slots.
  if(candidate.reason==='slot-ambiguous'&&at===current.semantic.length){
   const caret=await body.evaluate(root=>{
    const sel=window.getSelection();if(!sel?.isCollapsed||!sel.anchorNode)return -1;
    const node=sel.anchorNode.nodeType===1?sel.anchorNode:sel.anchorNode.parentElement;
    const p=node?.closest('p');return p&&root.contains(p)?[...root.querySelectorAll('p')].indexOf(p):-1;
   });
   if(current.blanks.some(b=>b.at===at&&b.safe&&b.paragraphIndex===caret)){reason=null;return caret;}
  }
  return candidate.index;
 };
 let index=null;
 const until=Date.now()+Math.min(timeout,3500);
 do{
  index=await resolveIndex();
  if(index!==null||Date.now()>=until)break;
  await sleep(100);
 }while(true);
 // Retry with Delete only if the complete original content is unchanged.
 // Never retry after partial deletion or changes to neighboring blocks.
 if(index===null&&reason==='marker-present'&&!blank){
  const target=await exactInlineTarget(body,marker,null,timeout);
  const state=await inlineArticleState(body,markers);
  if(inlineSemanticKey(state.semantic)!==original||state.semantic[at]?.paragraphIndex!==target.index)throw markerError('clear','content-changed');
  await selectInlineMarker(page,target.paragraph,marker);
  await page.keyboard.press('Delete');
  const retryUntil=Date.now()+Math.min(timeout,3500);
  do{
   index=await resolveIndex();
   if(index!==null||Date.now()>=retryUntil)break;
   await sleep(100);
  }while(true);
 }
 if(index===null)throw markerError('clear',reason);
 const line=await restoreInlineCaret(page,body,index,{keep:!blank});
 if(!line)throw markerError('caret');
 return {index,line,resolveIndex};
}
const plusName=/^(?:\+|Add media|Insert media|Insert content|Add content|Insert block|Add block|Insert)$/i;
const imageName=/^Image$/i;
const selectImageName=/^(?:Select image file|Upload(?: from (?:your )?computer| image| file)?|Browse(?: files)?|Choose file)$/i;
const exactAction=(root,name)=>control(root,[role('button',name),role('menuitem',name),role('option',name),p=>p.getByText(name,{exact:true}).locator('xpath=ancestor-or-self::*[self::button or @role="button" or @role="menuitem" or @role="option" or self::label][1]')],0);
// Owner-inspected HTML: an aria-hidden, role-less div, not a button.
// The editor positions this floating control alongside the active line.
// Neither aria-hidden nor an initially transparent hover style is proof
// that the control is missing. Scope the stable data-tag to the pinned
// editor, and verify live geometry and pointer hit before a normal click.
const remirrorWrapper='xpath=ancestor-or-self::*[@data-tag="text-editor-remirror-wrapper" or @id="text-editor-remirror-wrapper"][1]';
const remirrorInsertion='[data-tag="remirror-floating-insertion-button"]';
async function liveInlineLine(body,index){
 return await body.evaluate((e,index)=>{
  const selection=window.getSelection(),node=selection?.anchorNode;
  const paragraph=(node?.nodeType===1?node:node?.parentElement)?.closest('p');
  if(!selection?.isCollapsed||!paragraph||paragraph!==e.querySelectorAll('p')[index]||
     String(paragraph.innerText||paragraph.textContent||'').replace(/[\s\u200b\u2060\ufeff]/gu,'')||
     paragraph.querySelector('img,video,audio,iframe,figure,object,embed'))return null;
  const rect=paragraph.getBoundingClientRect();
  if(!rect.width||!rect.height||rect.top+rect.height/2<0||rect.top+rect.height/2>=innerHeight)return null;
  return {x:rect.x+Math.min(10,rect.width/2),left:rect.left,y:rect.y+rect.height/2,height:rect.height};
 },index);
}
async function remirrorPlus(page,body,wrapper,timeout,index,resolveIndex){
 const button=wrapper.locator(remirrorInsertion),until=Date.now()+timeout;
 let recovered=false,refreshAt=Date.now()+Math.min(1200,timeout/2),last='missing';
 const inspect=at=>body.evaluate((e,index)=>{
  const w=e.closest('[data-tag="text-editor-remirror-wrapper"],#text-editor-remirror-wrapper');
  if(!w)return {count:0,reason:'missing'};
  const nodes=w.querySelectorAll('[data-tag="remirror-floating-insertion-button"]');
  if(nodes.length!==1)return {count:nodes.length,reason:nodes.length?'ambiguous':'missing'};
  const selection=window.getSelection(),node=selection?.anchorNode;
  const p=(node?.nodeType===1?node:node?.parentElement)?.closest('p');
  if(!selection?.isCollapsed||!p||p!==e.querySelectorAll('p')[index]||
     String(p.innerText||p.textContent||'').replace(/[\s\u200b\u2060\ufeff]/gu,''))return {count:1,reason:'caret-lost'};
  const item=nodes[0],r=item.getBoundingClientRect(),line=p.getBoundingClientRect(),s=getComputedStyle(item);
  const x=r.left+r.width/2,y=r.top+r.height/2;
  if(s.display==='none'||s.visibility==='hidden'||!r.width||!r.height)return {count:1,reason:'hidden'};
  if(r.width>80||r.height>Math.max(64,line.height+12)||x<0||x>=innerWidth||y<0||y>=innerHeight||
     x<line.left-100||x>line.left+12||Math.abs(y-(line.top+line.height/2))>Math.min(24,Math.max(8,line.height*.6)))return {count:1,reason:'geometry'};
  const target=document.elementFromPoint(x,y);
  const hit=!!target&&(target===item||item.contains(target));
  return {count:1,x,y,hit,reason:hit?null:'blocked'};
 },at);
 do{
  const currentIndex=await resolveIndex();
  if(currentIndex===null)throw markerError('clear','slot-shifted');
  index=currentIndex;
  let line=await liveInlineLine(body,index);
  // The first hover can coincide with autosave, an image layout update
  // or loss of the editor's selection. Re-anchor once on the same verified
  // blank paragraph; never scan other lines or use a global + fallback.
  if(!line||(!recovered&&Date.now()>=refreshAt)){
   if(recovered&&!line)throw plusError('caret-lost');
   recovered=true;
   line=await restoreInlineCaret(page,body,index);
   if(!line)throw plusError('caret-lost');
  }
  // Refresh the actual hover-driven line position after scroll/reflow.
  await page.mouse.move(line.x,line.y);
  let state=await inspect(index);
  last=state.reason||last;
  if(state.count>1)throw plusError('ambiguous');
  if(state.count===1&&Number.isFinite(state.x)&&Number.isFinite(state.y)){
   await page.mouse.move(state.x,state.y);
   state=await inspect(index);
   last=state.reason||last;
   // A normal locator click performs Playwright's own actionability
   // checks as well; no forced or scripted clicks on a hidden element.
   if(state.hit&&await button.count()===1&&await liveInlineLine(body,index))return button;
  }
  if(Date.now()>=until)break;
  await sleep(150);
 }while(true);
 throw plusError(last);
}
async function inlinePlus(page,body,line,timeout,index,resolveIndex){
 const wrapper=body.locator(remirrorWrapper);
 const wrappers=await wrapper.count();
 if(wrappers>1)throw inlineError('native-diagnostic-inline-plus');
 if(wrappers===1)return remirrorPlus(page,body,wrapper,timeout,index,resolveIndex);
 // Older layouts without the inspected Remirror wrapper retain their
 // existing semantic and geometry-based path.
 const named=await control(page,[role('button',plusName),p=>p.getByTitle(plusName).locator('xpath=ancestor-or-self::*[self::button or @role="button"][1]')],Math.min(1000,timeout));
 if(named)return named;
 // Only one icon-only interactive control in the exact insertion gutter.
 // Require the recognized inline menu after clicking, before any upload.
 const candidates=page.locator('button,[role="button"],[tabindex="0"]');
 const until=Date.now()+timeout;
 do{
  const hits=await candidates.evaluateAll((items,line)=>items.flatMap((e,i)=>{
   const r=e.getBoundingClientRect(),s=getComputedStyle(e);
   const x=r.left+r.width/2,y=r.top+r.height/2;
   if(s.display==='none'||s.visibility==='hidden'||r.width<8||r.width>52||r.height<8||r.height>52||
     x<line.left-80||x>line.left+12||Math.abs(y-line.y)>25)return [];
   const name=(e.getAttribute('aria-label')||e.getAttribute('title')||e.textContent||'').trim();
   if(name&&name!=='+')return [];
   return name==='+'||e.querySelector('svg')?[i]:[];
  }),line);
  if(hits.length===1)return candidates.nth(hits[0]);
  if(hits.length>1)throw inlineError('native-diagnostic-inline-plus');
  if(Date.now()>=until)break;
  await sleep(150);
 }while(true);
 return null;
}
// Match the newly opened menu's ordered left column, not a fixed DOM
// nesting depth, an accessibility role, or a second top-level Image.
// The observed menu is a popover with a separate changing preview pane.
const inlineMenuLabels=['Basics','Image','Paywall','Video','Audio','Others','Button','Divider','Attachments'];
async function visibleImageHandles(page){
 const handles=await page.getByText(imageName,{exact:true}).elementHandles(),visible=[];
 for(const h of handles){if(await h.isVisible())visible.push(h);else await h.dispose();}
 return visible;
}
async function inlineImageMenu(page,body,prior,timeout,{legacy=false}={}){
 const until=Date.now()+timeout,editor=await body.elementHandle();
 if(!editor)throw inlineError('native-diagnostic-inline-menu');
 try{
  do{
   const groups=await Promise.all(inlineMenuLabels.map(name=>page.getByText(name,{exact:true}).elementHandles()));
   let selected=null;
   try{
    if(groups.some(g=>g.length>50))throw inlineError('native-diagnostic-inline-menu');
    const result=await page.evaluate(({groups,prior,editor})=>{
     const box=e=>{
      if(!e?.isConnected)return null;
      // Exact text labels can live in display:contents wrappers.
      const style=getComputedStyle(e);
      if(style.visibility!=='visible'||style.display==='none')return null;
      let r=e.getBoundingClientRect();
      if(!r.width||!r.height){
       const range=document.createRange();range.selectNodeContents(e);r=range.getBoundingClientRect();
      }
      if(!r.width||!r.height||r.bottom<=0||r.top>=innerHeight||r.right<=0||r.left>=innerWidth)return null;
      return {x:r.left,y:r.top+r.height/2};
     };
     const rows=groups.map(g=>g.flatMap(e=>{const rect=box(e);return rect?[{e,...rect}]:[];}));
     const images=rows[1],matches=[];
     let ambiguous=false;
     for(let i=0;i<groups[1].length;i++){
      const image=groups[1][i],candidate=images.find(x=>x.e===image);
      if(!candidate||prior.includes(image))continue;
      // Search actual shared ancestors, not a seven-parent guess.
      // Stop before the article container or page itself.
      for(let root=image.parentElement;root&&root!==document.body&&root!==document.documentElement&&!root.contains(editor);root=root.parentElement){
       const column=rows.map(g=>g.filter(x=>root.contains(x.e)&&Math.abs(x.x-candidate.x)<=72));
       if(column.some(g=>!g.length))continue;
       // A second Image in the same column is not a safe selection.
       if(column[1].length!==1){ambiguous=true;break;}
       // Basics above Image; the remaining rows follow in the exact
       // observed order. A separate preview pane is not a menu row.
       let y=-Infinity,ordered=true;
       for(const g of column){
        const next=g.filter(x=>x.y>y+1).sort((a,b)=>a.y-b.y)[0];
        if(!next){ordered=false;break;}
        y=next.y;
       }
       if(!ordered)continue;
       matches.push(i);break;
      }
     }
     return {index:matches.length===1&&!ambiguous?matches[0]:-1,ambiguous:ambiguous||matches.length>1,hasMenu:rows[0].length>0&&rows[5].length>0};
    },{groups,prior,editor});
    if(result.ambiguous)throw inlineError('native-diagnostic-inline-menu');
    if(result.index>=0){selected=groups[1][result.index];return selected;}
    // Legacy direct chooser only when Image did not exist before and
    // the observed menu headings are absent. Never bypass an ambiguous
    // or unrecognized Basics menu.
    if(legacy&&!result.hasMenu){const direct=await exactAction(page,imageName);if(direct)return direct;}
   }finally{
    for(const group of groups)for(const handle of group)if(handle!==selected)await handle.dispose().catch(()=>{});
   }
   if(Date.now()>=until)break;
   await sleep(150);
  }while(true);
  return null;
 }finally{await editor.dispose().catch(()=>{});}
}
async function imageUploadDialog(page,timeout=8000){
 const until=Date.now()+timeout;
 do{
  const title=await control(page,[role('heading',/^Upload image$/i),p=>p.getByText(/^Upload image$/i,{exact:true})],0);
  if(title){
   for(let depth=1;depth<=7;depth++){
    const root=title.locator('xpath='+'..'+'/..'.repeat(depth-1));
    if(await root.count()!==1)continue;
    const valid=await root.evaluate(e=>e!==document.body&&e!==document.documentElement&&!e.querySelector('[contenteditable="true"],[contenteditable=""]'));
    if(!valid)break;
    const select=await exactAction(root,selectImageName);
    const confirm=await exactAction(root,/^Confirm$/i);
    const cancel=await exactAction(root,/^Cancel$/i);
    if(confirm&&cancel&&(select||await root.locator('input[type="file"][accept*="image"]').count()===1||await root.getByPlaceholder(/type or paste image url/i).count()===1))return root;
   }
  }
  if(Date.now()>=until)break;
  await sleep(150);
 }while(true);
 return null;
}
async function clickFileChooser(page,button,media,timeout){
 const pending=page.waitForEvent('filechooser',{timeout}).catch(()=>null);
 await button.click();
 const chooser=await pending;
 if(!chooser)return false;
 await chooser.setFiles({name:media.id+'.png',mimeType:'image/png',buffer:media.png});
 return true;
}
export async function uploadInlineImage(page,body,marker,media,{timeout=12000,chooserTimeout=3500,insertTimeout=45000,blank=null,slot=null}={}){
 const before=await body.locator('img').count(),url=page.url(),draft=scopedNativeDraft(page);
 const unchanged=()=>{
  if(page.isClosed())return false;
  if(!draft)return page.url()===url;
  const current=scopedNativeDraft(page);
  return !!current&&current.id===draft.id&&current.step===draft.step;
 };
 const inserted=async()=>unchanged()&&await body.locator('img').count()===before+1;
 let stage='native-diagnostic-inline-marker';
 try{
  const {index,line,resolveIndex}=await prepareInlineParagraph(page,body,marker,blank,timeout,slot);
  stage='native-diagnostic-inline-plus';
  const priorImages=await visibleImageHandles(page);
  let image=null;
  try{
   const hadImage=priorImages.length>0||!!await exactAction(page,imageName);
   await page.mouse.move(line.x,line.y);
   const plus=await inlinePlus(page,body,line,timeout,index,resolveIndex);
   if(!plus)throw plusError('missing');
   const currentIndex=await resolveIndex();
   if(currentIndex===null)throw markerError('clear','slot-shifted');
   if(!unchanged()||!await liveInlineLine(body,currentIndex))throw plusError('caret-lost');
   try{await plus.click();}catch{throw plusError('click');}
   stage='native-diagnostic-inline-menu';
   image=await inlineImageMenu(page,body,priorImages,timeout,{legacy:!hadImage&&await body.locator(remirrorWrapper).count()===0});
   if(!image||!unchanged())throw inlineError(stage);
  }finally{for(const handle of priorImages)await handle.dispose().catch(()=>{});}
  stage='native-diagnostic-inline-dialog';
  let direct;
  try{direct=await clickFileChooser(page,image,media,chooserTimeout);}
  finally{if(typeof image.dispose==='function')await image.dispose().catch(()=>{});}
  const dialog=await imageUploadDialog(page,direct?0:timeout);
  if(!direct&&!dialog)throw inlineError(stage);
  if(dialog){
   stage='native-diagnostic-inline-file';
   if(!direct){
    const select=await exactAction(dialog,selectImageName);
    const supplied=select?await clickFileChooser(page,select,media,chooserTimeout):false;
    if(!supplied){
     const input=dialog.locator('input[type="file"][accept*="image"]');
     if(await input.count()!==1)throw inlineError(stage);
     await input.setInputFiles({name:media.id+'.png',mimeType:'image/png',buffer:media.png});
    }
   }
   stage='native-diagnostic-inline-confirm';
   const until=Date.now()+insertTimeout;
   let confirmed=false;
   do{
    if(!unchanged())throw inlineError(stage);
    const open=await dialog.isVisible().catch(()=>false);
    if(!open){if(await inserted()){confirmed=true;break;}}
    else{
     const confirm=await exactAction(dialog,/^Confirm$/i);
     if(confirm&&await confirm.isEnabled()){
      await confirm.click();confirmed=true;break;
     }
    }
    if(Date.now()>=until)break;
    await sleep(200);
   }while(true);
   if(!confirmed)throw inlineError(stage);
   const closeUntil=Date.now()+insertTimeout;
   while(await dialog.isVisible().catch(()=>false)){
    if(!unchanged()||Date.now()>=closeUntil)throw inlineError(stage);
    await sleep(200);
   }
  }
  stage='native-diagnostic-inline-inserted';
  const until=Date.now()+insertTimeout;
  while(!await inserted()){
   if(!unchanged()||await body.locator('img').count()>before+1||Date.now()>=until)throw inlineError(stage);
   await sleep(250);
  }
  await body.locator('img').nth(before).waitFor({state:'visible',timeout:insertTimeout});
 }catch(error){
  if(inlineCodes.has(error?.nativeDiagnosticCode))throw error;
  throw stage==='native-diagnostic-inline-marker'?markerError('selection'):inlineError(stage);
 }
}
const publicName=/^(?:Public|Everyone(?:\s+(?:\(recommended\)|Recommended))?(?:\s+Reach new fans)?|Anyone|Anyone who visits your (?:page|Patreon))$/i;
const freeName=/^Free access(?:\s+Let everyone access this post and discover your work)?$/i;
const paidName=/^Paid access(?:\s+.*)?$/i;
const restrictedName=/^(?:Free and paid members|Free members only|Free members and public visitors)(?:\s+.*)?$/i;
const choices=name=>[role('radio',name),role('menuitemradio',name),role('option',name),role('button',name),
 p=>p.getByText(name,{exact:true}).locator('xpath=ancestor-or-self::*[self::label or self::button or @role="radio" or @role="menuitemradio" or @role="option" or @role="button"][1]')];
const moreControls=[role('button',/^More options$/i),role('link',/^More options$/i),
 p=>p.getByText(/^More options$/i,{exact:true}).locator('xpath=ancestor-or-self::*[self::button or self::a or @role="button" or @tabindex="0"][1]')];
const publicOptionsHeading=[role('heading',/^Who can access this post\??$/i),p=>p.getByText(/^Who can access this post\??$/i,{exact:true})];
const optionTitles=/^(?:Everyone|Public|Anyone|Free access|Paid access|Free and paid members|Free members only|Free members and public visitors)$/i;
const audienceCodes=new Set(['native-diagnostic-audience-free','native-diagnostic-audience-more','native-diagnostic-audience-everyone','native-diagnostic-audience-selection','native-diagnostic-audience-restricted','native-diagnostic-audience-back']);
const audienceError=code=>Object.assign(Error('native-editor-public-audience-unverified'),{nativeDiagnosticCode:code});
async function selectedChoice(loc){
 return await loc.evaluate(e=>{
  if(e.matches('input[type="radio"],input[type="checkbox"]'))return e.checked;
  const radios=[...e.querySelectorAll('input[type="radio"],input[type="checkbox"],[role="radio"],[role="menuitemradio"],[role="option"]')];
  const associated=e.matches('label')?e.control:null;
  if(associated?.matches('input[type="radio"],input[type="checkbox"]')&&!radios.includes(associated))radios.push(associated);
  if(radios.length>1)return false;
  const states=[];
  for(const node of [e,...radios]){
   if(node.matches('input[type="radio"],input[type="checkbox"]'))states.push(node.checked);
   for(const attr of ['aria-checked','aria-selected','aria-pressed']){
    const value=node.getAttribute(attr);
    if(value==='true'||value==='false')states.push(value==='true');
   }
   const state=node.getAttribute('data-state');
   if(state==='checked'||state==='unchecked')states.push(state==='checked');
  }
  // The actual nested state must agree with any explicit wrapper state.
  // A visual marker, missing state or contradictory state is not proof.
  return states.length>0&&states.every(Boolean);
 });
}
// Resolve an exact option title through a single enclosing semantic radio,
// or a single native radio nested in its label/row. Never use its CSS
// color, a drawn radio circle, or a generic SVG as selected-state proof.
async function findAudienceChoice(page,name,heading,timeout=2500){
 const direct=await control(page,choices(name),Math.min(500,timeout));
 if(direct)return direct;
 const until=Date.now()+timeout;
 do{
  const label=await control(page,[p=>p.getByText(heading,{exact:true})],0);
  if(label){
   for(let depth=0;depth<=4;depth++){
    const parent=depth===0?label:label.locator('xpath='+'..'+'/..'.repeat(depth-1));
    if(await parent.count()!==1)continue;
    // Never climb into a group containing a different option title:
    // one remaining restricted radio is not the missing Everyone radio.
    const titles=parent.getByText(optionTitles,{exact:true});
    let other=false;
    for(let k=0;k<await titles.count();k++){
     const item=titles.nth(k);
     if(await item.isVisible()&&!heading.test((await item.innerText()).trim())){other=true;break;}
    }
    if(other)break;
    const candidate=parent.locator('input[type="radio"],[role="radio"],[role="menuitemradio"],[role="option"]');
    const n=await candidate.count();
    if(n>1)break;
    if(n===1){
     const radio=candidate.first();
     // Click the visible option label; read the actual nested radio.
     return {click:()=>label.click(),evaluate:(fn)=>radio.evaluate(fn)};
    }
   }
  }
  if(Date.now()>=until)break;
  await sleep(200);
 }while(Date.now()<until);
 return null;
}
async function selectChoice(loc){
 if(!await selectedChoice(loc))await loc.click();
}
async function waitSelected(loc,timeout=2000){
 const until=Date.now()+timeout;
 do{
  if(await selectedChoice(loc))return true;
  if(Date.now()>=until)break;
  await sleep(150);
 }while(Date.now()<until);
 return false;
}
async function rejectRestricted(page){
 for(const heading of [/^Free and paid members$/i,/^Free members only$/i,/^Free members and public visitors$/i,/^Paid access$/i]){
  const candidate=await findAudienceChoice(page,new RegExp(heading.source.slice(0,-1)+'(?:\\s+.*)?$','i'),heading,0);
  if(candidate&&await selectedChoice(candidate))throw audienceError('native-diagnostic-audience-restricted');
 }
 const specs=[...choices(restrictedName),...choices(paidName)];
 for(const spec of specs){
  const loc=spec(page),n=await loc.count();
  if(n>50)throw audienceError('native-diagnostic-audience-restricted');
  for(let i=0;i<n;i++){
   const candidate=loc.nth(i);
   if(await candidate.isVisible()&&await selectedChoice(candidate))throw audienceError('native-diagnostic-audience-restricted');
  }
 }
}
// The owner's inspected live HTML shows a native radio input with
// value="Public" and a separate sibling div[role="button"] containing
// Everyone. The label button has no checked state of its own. Bind the
// actual input to its exact option row and the four-option group. Never
// use the CSS class or the static checked attribute as state evidence.
async function inspectedPublicRadio(page,{select=false}={}){
 const heading=await control(page,publicOptionsHeading,0);
 if(!heading)return false; // older/direct layouts use semantic fallback
 const matches=page.locator('input[type="radio"][value="Public"]');
 const visible=[];
 for(let i=0,n=await matches.count();i<n;i++){
  if(n>50)throw audienceError('native-diagnostic-audience-selection');
  if(await matches.nth(i).isVisible())visible.push(matches.nth(i));
 }
 if(!visible.length)return false;
 if(visible.length!==1)throw audienceError('native-diagnostic-audience-selection');
 const radio=visible[0],group=radio.locator('xpath=../..');
 const inspect=async()=>{
  const h=await heading.elementHandle();
  if(!h)throw audienceError('native-diagnostic-audience-selection');
  try{
   return await group.evaluate((root,heading)=>{
    const expected=['Everyone','Free and paid members','Free members only','Free members and public visitors'];
    // The heading and group must share a nearby panel, not merely a page.
    let panel=heading.parentElement,within=false;
    for(let i=0;i<4&&panel&&panel!==document.body;i++,panel=panel.parentElement){
     if(panel.contains(root)){within=true;break;}
    }
    if(!within)return {valid:false};
    const inputs=[...root.querySelectorAll('input[type="radio"]')];
    if(inputs.length!==expected.length)return {valid:false};
    const records=[];
    for(const input of inputs){
     const row=input.parentElement;
     if(!row||row.parentElement!==root||row.querySelectorAll('input[type="radio"]').length!==1)return {valid:false};
     const labels=[...row.children].filter(e=>e!==input&&e.matches('button,[role="button"],label'));
     if(labels.length!==1)return {valid:false};
     const textNodes=[labels[0],...labels[0].querySelectorAll('*')].map(e=>String(e.textContent||'').replace(/\s+/g,' ').trim());
     const names=expected.filter(name=>textNodes.includes(name));
     if(names.length!==1)return {valid:false};
     const box=input.getBoundingClientRect(),style=getComputedStyle(input);
     if(!box.width||!box.height||style.visibility==='hidden'||style.display==='none')return {valid:false};
     records.push({title:names[0],publicValue:input.value==='Public',checked:input.checked});
    }
    if(new Set(records.map(x=>x.title)).size!==expected.length||
       records.some(x=>x.publicValue!==(x.title==='Everyone')))return {valid:false};
    const everyone=records.find(x=>x.publicValue);
    return {valid:true,selected:everyone.checked,restricted:records.some(x=>!x.publicValue&&x.checked)};
   },h);
  }finally{await h.dispose();}
 };
 let state=await inspect();
 if(!state.valid)throw audienceError('native-diagnostic-audience-selection');
 // No click is needed when the default already is Everyone. Verification
 // mode never changes the audience, even when a restricted row is checked.
 if(select&&!state.selected){
  await radio.click();
  const until=Date.now()+2500;
  do{
   state=await inspect();
   if(!state.valid)throw audienceError('native-diagnostic-audience-selection');
   if(state.selected&&!state.restricted)break;
   await sleep(150);
  }while(Date.now()<until);
 }
 if(!state.selected)throw audienceError('native-diagnostic-audience-selection');
 if(state.restricted)throw audienceError('native-diagnostic-audience-restricted');
 return true;
}
async function publicChoice(page,{select=false}={}){
 // The current creator layout can nest More options in a custom card
 // whose accessible name/selected state is not independently exposed.
 // Open the explicitly named free-audience details rather than giving up
 // before reaching the authoritative Everyone choice.
 let everyone=await findAudienceChoice(page,publicName,/^Everyone$/i,500);
 let heading=await control(page,publicOptionsHeading,0);
 let inspected=heading?await inspectedPublicRadio(page,{select}):false;
 if(!everyone&&!inspected){
  // If the paid card is positively selected, do not open its More
  // options as if it were the free settings. Change it only in select
  // mode, and re-discover the details control after the UI updates.
  const paid=await findAudienceChoice(page,paidName,/^Paid access$/i,0);
  if(paid&&await selectedChoice(paid)){
   if(!select)throw audienceError('native-diagnostic-audience-restricted');
   const free=await findAudienceChoice(page,freeName,/^Free access$/i,1500);
   if(!free)throw audienceError('native-diagnostic-audience-free');
   await selectChoice(free);
   if(!await waitSelected(free))throw audienceError('native-diagnostic-audience-free');
  }
  let more=await control(page,moreControls,1000);
  if(!more){
   const free=await findAudienceChoice(page,freeName,/^Free access$/i,1500);
   if(!free){
    const audience=await control(page,[role('button',/^(?:Audience(?:.*)?|Public|Everyone|Free access|Paid access)$/i)],500);
    if(audience)await audience.click();
   }else if(select)await selectChoice(free);
   more=await control(page,moreControls,2000);
   everyone=await findAudienceChoice(page,publicName,/^Everyone$/i,500);
   if(!everyone&&!more)throw audienceError(free?'native-diagnostic-audience-more':'native-diagnostic-audience-free');
  }
  if(!everyone){
   await more.click();
   heading=await control(page,publicOptionsHeading,1000);
   inspected=heading?await inspectedPublicRadio(page,{select}):false;
   if(!inspected)everyone=await findAudienceChoice(page,publicName,/^Everyone$/i,3500);
  }
 }
 if(!inspected){
  if(!everyone)throw audienceError('native-diagnostic-audience-everyone');
  if(select)await selectChoice(everyone);
  if(!await waitSelected(everyone))throw audienceError('native-diagnostic-audience-selection');
 }
 await rejectRestricted(page);
 // The actual inspected Patreon layout is a sidebar, not a separate
 // editor. Title, rich body, Saved and Next remain available while it
 // is open. Do not require or click Back after native Public proof.
 // Repeated verification can read the same live radio directly.
 if(inspected)return true;
 // Retain the legacy alternate-layout return path only for layouts
 // without the inspected native radio structure.
 if(heading&&await heading.isVisible()){
  const moreHeading=await control(page,[role('heading',/^More options$/i),p=>p.getByText(/^More options$/i,{exact:true})],0);
  if(!moreHeading)throw audienceError('native-diagnostic-audience-back');
  {
   let back=null;
   for(let depth=1;depth<=3&&!back;depth++){
    const parent=moreHeading.locator('xpath='+'..'+'/..'.repeat(depth-1));
    back=await control(parent,[role('button',/^(?:Back|Go back|Return)$/i),p=>p.getByTitle(/^(?:Back|Go back|Return)$/i)],0);
   }
   // An unlabeled arrow is only eligible inside the unique More options
   // heading's immediate header, with exactly one visible button.
   if(!back){
    const header=moreHeading.locator('xpath=..');
    back=await control(header,[p=>p.locator('button:has(svg),[role="button"]:has(svg)').and(p.getByRole('button',{name:'',exact:true}))],0);
   }
   if(!back)throw audienceError('native-diagnostic-audience-back');
   await back.click();
   const returned=await control(page,moreControls,2500);
   if(!returned)throw audienceError('native-diagnostic-audience-back');
   if(await control(page,publicOptionsHeading,0))throw audienceError('native-diagnostic-audience-back');
  }
 }
 return true;
}
export async function choosePublic(page){await publicChoice(page,{select:true});}
export async function assertPublicAudience(page){await publicChoice(page);}
// Only the non-publishing Next navigation is permitted here. It must
// remain the same newly created Pack One draft; a real Publish action
// is returned, never clicked. For the staged variant we also verify the
// actual preview's title and full semantic article. The owner's Preview
// screen does not contain the Audience sidebar. In that exact two-step
// layout, independently read back the saved draft's explicit audience;
// if active audience controls remain visible, verify them directly.
// Preview can leave inactive Create controls mounted. Playwright's
// isVisible alone includes translated/clipped and aria-hidden elements.
// Use the actual current screen for recognizing the preview header and
// audience controls, without treating a hidden radio as audience proof.
async function previewVisible(loc){
 if(!await loc.isVisible())return false;
 return loc.evaluate(e=>{
  let r=e.getBoundingClientRect(),left=Math.max(0,r.left),top=Math.max(0,r.top),right=Math.min(innerWidth,r.right),bottom=Math.min(innerHeight,r.bottom);
  for(let p=e;p&&p.nodeType===1;p=p.parentElement){
   if(p.hidden||p.inert||p.getAttribute('aria-hidden')==='true')return false;
   const s=getComputedStyle(p);
   if(s.display==='none'||s.visibility==='hidden'||s.visibility==='collapse'||Number(s.opacity)===0)return false;
   if(p===e)continue;
   const q=p.getBoundingClientRect();
   if(/^(?:hidden|clip|scroll|auto)$/.test(s.overflowX)){left=Math.max(left,q.left);right=Math.min(right,q.right);}
   if(/^(?:hidden|clip|scroll|auto)$/.test(s.overflowY)){top=Math.max(top,q.top);bottom=Math.min(bottom,q.bottom);}
  }
  return right>left&&bottom>top;
 });
}
async function anyVisible(page,specs){
 for(const spec of specs){
  const loc=spec(page),count=await loc.count();
  if(count>50)return true;
  for(let i=0;i<count;i++)if(await previewVisible(loc.nth(i)))return true;
 }
 return false;
}
async function visibleAudienceControls(page){
 return anyVisible(page,[...choices(freeName),...choices(publicName),...choices(paidName),...choices(restrictedName),
  ...moreControls,...publicOptionsHeading,role('heading',/^Audience$/i),p=>p.getByText(/^Audience$/i,{exact:true}),
  p=>p.locator('input[type="radio"][value="Public"]')]);
}
async function visibleRestrictedSummary(page){
 return anyVisible(page,[p=>p.getByText(restrictedName,{exact:true}),p=>p.getByText(paidName,{exact:true}),
  p=>p.getByText(/^(?:Paid members only|Members only|Paid members|Selected tiers only)$/i,{exact:true})]);
}
// The authenticated, saved Create -> Next transition is already proven
// before reaching here. Preview header geometry and accessibility labels
// are not audience evidence. Do not require Back/Create/Preview to occupy
// a particular viewport or ancestor structure. Reject only an explicit,
// contradictory active Create/Preview marker (ignore unrelated steppers).
async function contradictoryPreviewStep(page){
 return page.evaluate(()=>{
  const active=[...document.querySelectorAll('[aria-current="step"]')].filter(e=>{
   const label=String(e.innerText||e.textContent||'').trim(),r=e.getBoundingClientRect(),s=getComputedStyle(e);
   return /^(Create|Preview)$/i.test(label)&&!!r.width&&!!r.height&&s.visibility!=='hidden'&&s.display!=='none'&&!e.closest('[hidden],[inert],[aria-hidden="true"]');
  });
  return active.length>1||active.some(e=>/^Create$/i.test(String(e.innerText||e.textContent||'').trim()));
 });
}
async function nextStillVisible(page){
 // Unlike the optional audience panel, Next is a hard transition gate;
 // don't mistake an offscreen or ambiguous active Next for its absence.
 for(const spec of nextControls){
  const loc=spec(page),n=await loc.count();
  if(n>50)return true;
  for(let i=0;i<n;i++)if(await loc.nth(i).isVisible()&&await loc.nth(i).evaluate(e=>!e.closest('[hidden],[inert],[aria-hidden="true"]')))return true;
 }
 return false;
}
async function hasVisiblePaywall(page){
 const loc=page.locator('[data-type="paywallBreakpoint"],[data-type="paywall"],[data-testid="paywall"],[data-testid="post-paywall"]');
 for(let i=0;i<await loc.count();i++)if(await loc.nth(i).isVisible())return true;
 return !!await control(page,[role('button',/^(?:Unlock (?:this )?post|Join to unlock|Become a member to unlock)$/i)],0);
}
const previewStates=new Set(['draft-changed','paywall','controls-unverified','restricted-summary','unrecognized-layout','saved-readback-failed','preview-changed','next-present','publish-unverified','step-conflict','preview-content','saved-route','saved-content','saved-audience','saved-paywall']);
const previewError=state=>Object.assign(navigationError('native-diagnostic-navigation-preview-audience'),{previewState:state});
async function previewContentMatches(page,editor,draftTitle,pack){
 const heading=await control(page,[p=>p.getByRole('heading',{name:draftTitle,exact:true}),p=>p.getByText(draftTitle,{exact:true})],0);
 const titleOk=!!heading||(await editor.title.count()===1&&await editor.title.isVisible()&&await titleValue(editor.title)===draftTitle);
 const editorVisible=await editor.body.count()===1&&await editor.body.isVisible();
 return titleOk&&(editorVisible?matchNativeElements(await editor.body.evaluate(scanNativeElements),pack,{exact:true}):
  matchNativeElements(await page.locator('body').evaluate(scanNativeElements),pack));
}
async function assertFinalPreview(page,id,editor,draftTitle,pack){
 const draft=scopedNativeDraft(page);
 if(!draft||draft.id!==id||wrongScopedEditor(page))throw previewError('draft-changed');
 if(await nextStillVisible(page))throw previewError('next-present');
 const publish=await control(page,publishControls,0);
 if(!publish||!await publish.isEnabled())throw previewError('publish-unverified');
 if(await contradictoryPreviewStep(page))throw previewError('step-conflict');
 if(await hasVisiblePaywall(page))throw previewError('paywall');
 if(!await previewContentMatches(page,editor,draftTitle,pack))throw previewError('preview-content');
}
async function verifySavedDraftAudience(page,id,draftTitle,pack,verifyAudience,timeout){
 if(!/^\d{1,20}$/.test(id)||!checkNativePackage(pack))throw previewError('saved-readback-failed');
 assertSingleCreatorTab(page);
 // Reopen the exact saved draft in the SAME browser tab. Patreon can
 // reject simultaneous editor tabs even after the second tab closes.
 // This is an ordinary creator GET with no content or audience mutation.
 const probe=page;
 try{
  await probe.goto(ORIGIN+'/PackOne/posts/'+id+'/edit',{waitUntil:'domcontentloaded',timeout:30000});
  const until=Date.now()+timeout;
  let title,body;
  do{
   const draft=scopedNativeDraft(probe);
   if(!draft||draft.id!==id||draft.step!=='edit'||wrongScopedEditor(probe))throw previewError('saved-route');
   if(await nextEditorStep(probe)){
    title=await existingDraftTitleField(probe,draftTitle);
    body=title?await findEditable(probe,bodyControls,{title,rich:true}):null;
    if(title&&body&&await titleValue(title)===draftTitle&&
       matchNativeElements(await body.evaluate(scanNativeElements),pack,{exact:true}))break;
   }
   title=null;body=null;
   if(Date.now()>=until)throw previewError('saved-content');
   await sleep(250);
  }while(true);
  if(await hasVisiblePaywall(probe))throw previewError('saved-paywall');
  try{await verifyAudience(probe);}catch{throw previewError('saved-audience');}
  if(scopedNativeDraft(probe)?.id!==id||!await nextEditorStep(probe))throw previewError('saved-route');
  if(await titleValue(title)!==draftTitle||!matchNativeElements(await body.evaluate(scanNativeElements),pack,{exact:true}))throw previewError('saved-content');
  if(await hasVisiblePaywall(probe))throw previewError('saved-paywall');
  assertSingleCreatorTab(page);
  return {...await pinEditorFields(page,title,body),savedAudienceProof:{id,title:draftTitle,bodyHash:pack.body_sha256}};
 }catch(error){throw error?.previewState?error:previewError('saved-readback-failed');}
}
async function verifyPreviewAudience(page,id,verifyAudience,{editor,draftTitle,pack}={}){
 try{
  if(!editor||!draftTitle||!pack)throw previewError('unrecognized-layout');
  await assertFinalPreview(page,id,editor,draftTitle,pack);
  if(await visibleAudienceControls(page)){
   try{await verifyAudience(page);}catch{throw previewError('controls-unverified');}
  }else{
   if(await visibleRestrictedSummary(page))throw previewError('restricted-summary');
   // The persisted Everyone radio was independently read in this tab
   // immediately before Next. Bind that proof to the exact saved draft
   // and body; never open an editor probe while Preview is mounted.
   const proof=editor.savedAudienceProof;
   if(!proof||proof.id!==id||proof.title!==draftTitle||proof.bodyHash!==pack.body_sha256)throw previewError('saved-readback-failed');
  }
  await assertFinalPreview(page,id,editor,draftTitle,pack);
  assertSingleCreatorTab(page);
 }catch(error){throw error?.previewState?error:previewError('controls-unverified');}
}

export async function prepareNativePublish(page,editor,draftTitle,pack,{timeout=16000,verifyAudience=assertPublicAudience,verifyCreator=null}={}){
 assertSingleCreatorTab(page);
 if(!editor.draftId)throw navigationError('native-diagnostic-navigation-preview-draft');
 const id=editor.draftId,initial=scopedNativeDraft(page);
 if(!initial||initial.id!==id||initial.step!=='edit'||wrongScopedEditor(page))
  throw navigationError('native-diagnostic-navigation-preview-draft');
 const transition=await nextEditorStep(page);
 if(!transition||transition.draftId!==id)
  throw navigationError('native-diagnostic-navigation-preview');
 // Do not accidentally advance during a save or after a route change.
 // The owner's Create screen has a Saved indicator.
 await verifyAudience(page);
 const saved=await control(page,[p=>p.getByText(/^Saved$/i,{exact:true})],timeout);
 if(!saved)throw navigationError('native-diagnostic-navigation-preview');
 const ready=await nextEditorStep(page);
 if(!ready||ready.draftId!==id||!await ready.next.isEnabled())throw navigationError('native-diagnostic-navigation-preview');
 // Next can be clicked only after the saved draft itself matches the
 // exact admitted title/body. The caller checked this before audience,
 // but re-check because the provider may have remounted or changed it.
 if(await editor.title.count()!==1||await editor.body.count()!==1||
    await titleValue(editor.title)!==draftTitle||
    !matchNativeElements(await editor.body.evaluate(scanNativeElements),pack,{exact:true})||
    await hasVisiblePaywall(page))
  throw navigationError('native-diagnostic-navigation-preview-content');
 // These checks bind the chosen audience to the exact saved draft
 // immediately before its navigation-only transition.
 await verifyAudience(page);
 if(!await saved.isVisible()||scopedNativeDraft(page)?.id!==id)throw navigationError('native-diagnostic-navigation-preview-draft');
 // Re-prove the creator on the same tab, then independently reopen
 // the exact saved article before navigating Next. No parallel editor.
 if(verifyCreator)await verifyCreator(page);
 Object.assign(editor,await verifySavedDraftAudience(page,id,draftTitle,pack,verifyAudience,timeout));
 const persisted=await nextEditorStep(page);
 if(!persisted||persisted.draftId!==id||!await persisted.next.isEnabled())throw navigationError('native-diagnostic-navigation-preview');
 assertSingleCreatorTab(page);
 await persisted.next.click();
 const until=Date.now()+timeout;
 let publish=null;
 do{
  if(page.isClosed())throw navigationError('native-diagnostic-navigation-closed');
  const current=scopedNativeDraft(page);
  if(!current||current.id!==id||wrongScopedEditor(page))
   throw navigationError('native-diagnostic-navigation-preview-draft');
  publish=await control(page,publishControls,0);
  if(publish)break;
  await sleep(200);
 }while(Date.now()<until);
 if(!publish)throw navigationError('native-diagnostic-navigation-preview');
 // Verify the preview, not merely presence of a final button. Some
 // versions keep the editor mounted; in that case verify the still
 // visible rich body, otherwise verify the rendered article.
 let previewVerified=false;
 const previewUntil=Date.now()+timeout;
 do{
  if(scopedNativeDraft(page)?.id!==id)throw navigationError('native-diagnostic-navigation-preview-draft');
  if(await previewContentMatches(page,editor,draftTitle,pack)){previewVerified=true;break;}
  await sleep(250);
 }while(Date.now()<previewUntil);
 if(!previewVerified)throw navigationError('native-diagnostic-navigation-preview-content');
 if(!await publish.isEnabled())throw navigationError('native-diagnostic-navigation-preview');
 await verifyPreviewAudience(page,id,verifyAudience,{editor,draftTitle,pack});
 const final=scopedNativeDraft(page);
 if(!final||final.id!==id||wrongScopedEditor(page))throw navigationError('native-diagnostic-navigation-preview-draft');
 const button=await required(page,publishControls);
 if(!await button.isEnabled())throw navigationError('native-diagnostic-navigation-preview');
 return button;
}

// A single final click, with no forced action or retry after uncertainty.
// The caller must have completed the separate one-shot server consent.
export async function submitNativePublish(page,publish,{timeout=8000}={}){
 assertSingleCreatorTab(page);
 if(!await publish.isVisible()||!await publish.isEnabled())throw Error('native-editor-publish-control-unavailable');
 await publish.click();
 const until=Date.now()+timeout;
 while(Date.now()<until){
  if(page.isClosed())return;
  assertSingleCreatorTab(page);
  const dialog=page.getByRole('dialog');
  if(await dialog.count()===1&&await dialog.isVisible()){
   const confirm=await required(dialog,publishControls);
   await confirm.click();
   return;
  }
  if(!await publish.isVisible().catch(()=>false))return;
  await sleep(250);
 }
 throw Error('native-editor-publish-unconfirmed');
}

export const NATIVE_DIAGNOSTIC_TITLE='Pack One publisher diagnostic — DO NOT PUBLISH';
// Only the explicitly invoked, paused, synthetic diagnostic may resume.
// Real publications continue using the new-draft-only receipt protocol.
const diagnosticResumeError=()=>navigationError('native-diagnostic-navigation-existing-draft');
const diagnosticPaths=env=>{
 if(!env.LOCALAPPDATA)throw diagnosticResumeError();
 const dir=join(env.LOCALAPPDATA,'PackOnePublisher');
 return {dir,checkpoint:join(dir,'native-diagnostic-checkpoint.json'),report:join(dir,'native-diagnostic-report.json')};
};
async function atomicLocalJson(path,value){
 const temp=path+'.'+randomBytes(8).toString('hex')+'.tmp';
 await writeFile(temp,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
 await rename(temp,path);
}
export async function loadDiagnosticCheckpoint(env,pack){
 const {checkpoint}=diagnosticPaths(env);
 let raw;
 try{raw=await readFile(checkpoint,'utf8');}
 catch(error){if(error.code==='ENOENT')return null;throw diagnosticResumeError();}
 let value;
 try{value=JSON.parse(raw);}catch{throw diagnosticResumeError();}
 if(raw.length>2048||!value||Object.keys(value).sort().join(',')!=='bodyHash,draftId,nonce,version'||
    value.version!==1||typeof value.draftId!=='string'||!/^\d{1,20}$/.test(value.draftId)||typeof value.nonce!=='string'||!/^([a-f0-9]{12})$/.test(value.nonce)||value.bodyHash!==pack.body_sha256)throw diagnosticResumeError();
 return value;
}
async function saveDiagnosticCheckpoint(env,pack,draftId,nonce){
 if(!/^\d{1,20}$/.test(draftId||''))throw diagnosticResumeError();
 const {dir,checkpoint}=diagnosticPaths(env);
 await mkdir(dir,{recursive:true});
 const value={version:1,draftId,nonce,bodyHash:pack.body_sha256};
 await atomicLocalJson(checkpoint,value);
 return value;
}
async function existingDraftTitleField(page,expectedTitle,{allowBlank=false}={}){
 const known=await findEditable(page,titleControls);
 if(known&&[expectedTitle,...(allowBlank?['']:[])].includes(await titleValue(known)))return known;
 const candidates=page.locator('input:not([type]),input[type="text"],textarea,[contenteditable]');
 const matches=[];
 for(let i=0,n=await candidates.count();i<n&&n<=50;i++){
  const field=candidates.nth(i);
  if(!await field.isVisible()||!await field.isEditable())continue;
  if(!await field.evaluate((e,expected)=>!e.parentElement?.isContentEditable&&('value' in e?String(e.value):String(e.innerText||e.textContent||''))===expected,expectedTitle))continue;
  matches.push(field);
 }
 return matches.length===1?matches[0]:null;
}
async function openDiagnosticDraft(session,checkpoint){
 const {page}=session;
 // Never reuse an arbitrary recent draft, a title search result, or a
 // published post. Only the ID saved from our own fresh synthetic draft.
 await page.goto(ORIGIN+'/PackOne/posts/'+checkpoint.draftId+'/edit',{waitUntil:'domcontentloaded',timeout:30000});
 const until=Date.now()+16000;
 do{
  const current=scopedNativeDraft(page);
  if(current?.id===checkpoint.draftId&&current.step==='edit'&&await nextEditorStep(page)){
   const title=await existingDraftTitleField(page,NATIVE_DIAGNOSTIC_TITLE,{allowBlank:true});
   const body=title?await findEditable(page,bodyControls,{title,rich:true}):null;
   if(title&&body)return {page,...await pinEditorFields(page,title,body),draftId:checkpoint.draftId};
  }
  await sleep(200);
 }while(Date.now()<until);
 throw diagnosticResumeError();
}
// Infer progress from the actual persisted synthetic draft, not from a
// counter written before an uncertain upload. Verify the full text and
// image prefix and remaining markers. Only a single cleared next marker
// is recoverable, and only at its exact unique empty paragraph.
export async function inspectDiagnosticProgress(body,pack,markers){
 const count=await body.locator('img').count();
 if(count>pack.media_manifest.length||await body.locator('video,audio,iframe,object,embed,[data-type="paywallBreakpoint"],[data-type="paywall"]').count())throw diagnosticResumeError();
 const state=await inlineArticleState(body,new Set(markers.values())),actual=state.semantic;
 let index=0,missing=-1;
 const build=skip=>{
  let i=0;
  const text=pack.text_manifest.flatMap((b,j)=>{
   if(b.type!=='image')return [b];
   const slot=i++;
   if(slot<count)return [b];
   if(skip&&slot===count){missing=j;return [];}
   return [{type:'p',sha256:nativeHash(normalText(markers.get(b.id)))}];
  });
  const media=pack.media_manifest.slice(0,count);
  return {text_manifest:text,media_manifest:media,body_sha256:nativeHash(text),manifest_sha256:nativeHash(media)};
 };
 if(matchNativeElements(actual,build(false),{exact:true}))return {count,blank:null};
 if(count===pack.media_manifest.length||!matchNativeElements(actual,build(true),{exact:true})||missing<0)throw diagnosticResumeError();
 const blank=blankAt(state,missing);
 if(blank.index===null)throw diagnosticResumeError();
 return {count,blank:body.locator('p').nth(blank.index)};
}
// Capture only enumerated structural information from the synthetic test.
// No page text, arbitrary attributes, screenshots, draft URLs/IDs, account
// information, cookies, HTML, or production content enter this report.
async function writeDiagnosticReport(env,page,stage,error,mediaIndex){
 const {dir,report}=diagnosticPaths(env);
 await mkdir(dir,{recursive:true});
 const safeCode=nativeNavigationDiagnosticCode(error?.nativeDiagnosticCode)||null;
 const info={version:1,stage,code:safeCode,mediaIndex:Math.max(0,Math.min(10,mediaIndex)),markerState:markerStates.has(error?.markerState)?error.markerState:null,clearState:clearStates.has(error?.clearState)?error.clearState:null,plusState:plusStates.has(error?.plusState)?error.plusState:null,previewState:previewStates.has(error?.previewState)?error.previewState:null,layout:null,controls:null};
 if(!page.isClosed()&&creatorUrl(page)){
  info.layout=await inspectNativeEditorLayout(page).catch(()=>null);
  info.controls=await page.evaluate(()=>{
   const names=['Basics','Image','Paywall','Video','Audio','Others','Button','Divider','Attachments','Upload image','Select image file','Confirm','Cancel','Next','Publish','Saved','Everyone','Back','Create','Preview','Preview post','Audience','Who can access this post','More options','Public','Free access','Paid access','Free and paid members','Free members only','Free members and public visitors'];
   const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return !!(r.width&&r.height)&&s.visibility!=='hidden'&&s.display!=='none';};
   const tags=new Set(['DIV','SPAN','BUTTON','INPUT','LABEL','A','P','H2','H3','SECTION','ASIDE','SVG']);
   const roles=new Set(['button','menuitem','option','radio','dialog','heading','menu','textbox']);
   const describe=e=>{
    const tag=tags.has(e.tagName)?e.tagName:'other',role=roles.has(e.getAttribute('role'))?e.getAttribute('role'):'none';
    return {tag,role,ariaHidden:e.getAttribute('aria-hidden')==='true',disabled:e.matches(':disabled,[aria-disabled="true"]'),visible:visible(e)};
   };
   const elements=[...document.querySelectorAll('button,[role],label,span,div,h2,h3')].slice(0,15000);
   const labels=Object.fromEntries(names.map(name=>{
    const matching=elements.filter(e=>visible(e)&&e.textContent.trim()===name&&!([...e.children].some(c=>c.textContent.trim()===name)));
    return [name,{count:Math.min(9,matching.length),matches:matching.slice(0,3).map(e=>({self:describe(e),parents:[e.parentElement,e.parentElement?.parentElement,e.parentElement?.parentElement?.parentElement].filter(Boolean).map(describe)}))}];
   }));
   const insertion=[...document.querySelectorAll('[data-tag="remirror-floating-insertion-button"]')];
   return {labels,insertion:{count:Math.min(9,insertion.length),matches:insertion.slice(0,3).map(describe)},fileInputs:Math.min(9,document.querySelectorAll('input[type="file"]').length),images:Math.min(99,document.querySelectorAll('[contenteditable] img').length),dialogs:Math.min(9,[...document.querySelectorAll('[role="dialog"]')].filter(visible).length)};
  }).catch(()=>null);
 }
 await atomicLocalJson(report,info);
}
export async function publishNativeInEditor({session,editorial,media,pack,onSubmit,draftOnly=false,onDraftOpened,diagnostic=false,diagnosticEnv=process.env,renderHtml=weeklyEditorialHtml}){
 if(!checkNativePackage(pack)||(diagnostic||draftOnly?onSubmit!==undefined:typeof onSubmit!=='function')||
    draftOnly&&(diagnostic||typeof onDraftOpened!=='function'))throw Error('native-editor-package-invalid');
 const draftTitle=diagnostic?NATIVE_DIAGNOSTIC_TITLE:editorial.title;
 const {context}=session;
 let page=session.page,stage='creator',mediaIndex=0;
 try{
  await keepOnlyCreatorTab(page);
  await assertNativeCreator(page);
  await page.bringToFront();
  await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:ORIGIN});
  stage='create';
  const checkpoint=diagnostic?await loadDiagnosticCheckpoint(diagnosticEnv,pack):null;
  const editor=checkpoint?await openDiagnosticDraft({context,page},checkpoint):await openBlankNativePost({context,page},{directDraft:draftOnly||diagnostic});
  page=editor.page;
  const {title,body}=editor;
  stage='editor';
  // A provider-opened editor tab replaces the initial studio tab.
  // Never keep two copies of the editor or open a parallel account probe.
  await keepOnlyCreatorTab(page);
  if(!editor.draftId||scopedNativeDraft(page)?.id!==editor.draftId)throw navigationError('native-diagnostic-navigation-preview-draft');
  await page.bringToFront();
  const currentTitle=await titleValue(title);
  const empty=!normalText(await body.innerText())&&await body.locator('img,video,audio,iframe,figure,object,embed,[data-type="paywallBreakpoint"]').count()===0;
  if(!creatorUrl(page)||(!checkpoint&&(normalText(currentTitle)||!empty))||
    (checkpoint&&(currentTitle!==draftTitle&&!(empty&&!normalText(currentTitle)))))throw diagnosticResumeError();
  // Reserve the exact new draft identity before any named article content.
  if(draftOnly)await onDraftOpened(editor.draftId);
  const nonce=checkpoint?.nonce||randomBytes(6).toString('hex');
  if(diagnostic&&!checkpoint)await saveDiagnosticCheckpoint(diagnosticEnv,pack,editor.draftId,nonce);
  stage='audience';
  await dismissEditorIntroduction(page);
  await choosePublic(page);
  stage='text';
  const markers=new Map(media.map((m,i)=>[m.id,'P1-'+nonce+'-'+(i+1)]));
  let progress={count:0,blank:null};
  if(checkpoint&&!empty){
   // Re-read the whole synthetic draft, even if the previous run
   // stopped during an uncertain file upload or after Preview.
   const resumeUntil=Date.now()+30000;
   do{
    try{progress=await inspectDiagnosticProgress(body,pack,markers);break;}
    catch(error){if(Date.now()>=resumeUntil)throw error;}
    await sleep(250);
   }while(true);
  }else{
   await title.fill(draftTitle);
   if(await titleValue(title)!==draftTitle)throw Error('native-editor-title-mismatch');
   const blocks=editorial.blocks.map(b=>b.type==='image'?{type:'p',text:markers.get(b.id)}:b);
   const html=renderHtml({...editorial,blocks});
   await body.click();
   await writeClipboard(page,html,'');
   await page.keyboard.press('Control+V');
  }
  mediaIndex=progress.count;
  for(let i=progress.count;i<media.length;i++){
   const m=media[i];
   mediaIndex=i+1;
   await dismissEditorIntroduction(page);
   stage='inline-upload';
   if(editor.draftId&&scopedNativeDraft(page)?.id!==editor.draftId)throw diagnosticResumeError();
   if(nativeHash(m.png)!==pack.media_manifest[i].sha256)throw Error('native-editor-media-changed');
   const slot=pack.text_manifest.findIndex(b=>b.type==='image'&&b.id===m.id);
   if(slot<0)throw Error('native-editor-media-changed');
   let current;
   const readyUntil=Date.now()+30000;
   do{
    try{
     const candidate=await inspectDiagnosticProgress(body,pack,markers);
     if(candidate.count===i&&(!candidate.blank||(diagnostic&&checkpoint&&i===progress.count&&progress.blank))){current=candidate;break;}
    }catch{}
    if(Date.now()>=readyUntil)throw markerError('clear','content-changed');
    await sleep(250);
   }while(true);
   if(editor.draftId&&scopedNativeDraft(page)?.id!==editor.draftId)throw diagnosticResumeError();
   await uploadInlineImage(page,body,markers.get(m.id),m,{blank:current.blank,slot});
   const images=body.locator('img');
   const until=Date.now()+45000;
   while(await images.count()!==i+1){if(Date.now()>=until)throw inlineError('native-diagnostic-inline-inserted');await sleep(250);}
   const image=images.nth(i);
   await image.waitFor({state:'visible',timeout:45000});
   await image.scrollIntoViewIfNeeded({timeout:12000});
   const loadedUntil=Date.now()+45000;
   while(!await image.evaluate(img=>img.complete&&img.naturalWidth>0&&img.naturalHeight>0)){
    if(Date.now()>=loadedUntil)throw inlineError('native-diagnostic-inline-inserted');
    await sleep(250);
   }
   // Owner does not require alt text. Do not open image edit controls.
   // Image buffers are already hash-verified, and the final article
   // verifies loaded image count, position, dimensions and text order.
  }
  stage='draft-validation';
  // Verify each heading, text row, link and loaded image position/dimensions
  // against the claimed package. Alt text is not a publication prerequisite.
  // Unknown editor transformations still stop before publish.
  const expectedUntil=Date.now()+30000;
  while(!matchNativeElements(await body.evaluate(scanNativeElements),pack,{exact:true})){
   if(Date.now()>=expectedUntil)throw Error('native-editor-draft-content-mismatch');
   await sleep(400);
  }
  if(await titleValue(title)!==draftTitle||!creatorUrl(page)||await body.locator('[data-type="paywallBreakpoint"]').count())throw Error('native-editor-draft-invalid');
  // Recheck audience and all names immediately before the external handoff.
  stage='audience';
  await assertPublicAudience(page);
  stage='confirmation';
  await page.bringToFront();
  if(draftOnly){
   // Draft-only is not a synthetic diagnostic. Keep the real title, verify
   // provider autosave, re-prove creator and independently reopen the same
   // exact saved draft. No Next, Publish, submit callback or consent handoff.
   const saved=await control(page,[p=>p.getByText(/^Saved$/i,{exact:true})],16000);
   if(!saved||scopedNativeDraft(page)?.id!==editor.draftId)throw previewError('saved-readback-failed');
   await proveCreatorInPlace(page);
   await verifySavedDraftAudience(page,editor.draftId,draftTitle,pack,assertPublicAudience,16000);
   return {draftSaved:true,draftId:editor.draftId};
  }
  const publish=await prepareNativePublish(page,editor,draftTitle,pack,{verifyCreator:proveCreatorInPlace});
  // Creator and persisted audience were verified on the same tab just
  // before Next. Recheck the exact final preview without opening another tab.
  await page.bringToFront();
  await verifyPreviewAudience(page,editor.draftId,assertPublicAudience,{editor,draftTitle,pack});
  if(!await publish.isVisible()||!await publish.isEnabled())throw navigationError('native-diagnostic-navigation-preview');
  // Explicit owner-invoked, synthetic-only diagnostic stops before any
  // Publish action or consent handoff, even when all editor checks pass.
  if(diagnostic){
   await writeDiagnosticReport(diagnosticEnv,page,'verified',null,media.length).catch(()=>{});
   return {diagnosticVerified:true};
  }
  await onSubmit();
  stage='publish';
  await verifyPreviewAudience(page,editor.draftId,assertPublicAudience,{editor,draftTitle,pack});
  await submitNativePublish(page,publish);
  return {submitted:true};
 }catch(error){
  if(diagnostic||draftOnly)await writeDiagnosticReport(diagnosticEnv,page,stage,error,mediaIndex).catch(()=>{});
  // Only a closed diagnostic enum may be shown locally. The production
  // review-stage protocol remains unchanged; no raw provider error leaves.
  throw Object.assign(Error('native-editor-stage-'+stage),{nativeReviewStage:stage,
   nativeDiagnosticCode:nativeNavigationDiagnosticCode(error?.nativeDiagnosticCode)});
 }finally{
  // Do not leave a named result or an image on the user's system clipboard.
  await page.evaluate(async()=>{
   for(const field of document.querySelectorAll('[data-packone-local-editor]'))field.removeAttribute('data-packone-local-editor');
   await navigator.clipboard.writeText('');
  }).catch(()=>{});
  await context.clearPermissions().catch(()=>{});
 }
}

export async function verifyNativePublic({title,url,...pack},{chromiumImpl}={}){
 if(!publicLocator(url)||!checkNativePackage(pack))throw Error('native-public-invalid');
 const chromium=chromiumImpl||(await import('playwright')).chromium;
 const browser=await chromium.launch({headless:true});
 try{
  for(const viewport of [{width:1100,height:1000},{width:390,height:844}]){
   const page=await browser.newPage({viewport});
   try{
    await page.goto(url,{waitUntil:'domcontentloaded',timeout:30000});
    if(!creatorUrl(page))throw Error('native-public-url-invalid');
    const path=new URL(page.url()).pathname;
    if(!path.match(/\/posts\/(?:[^/]+-)?\d+\/?$/)||path.match(/(\d+)\/?$/)?.[1]!==url.split('/').at(-1))throw Error('native-public-url-invalid');
    await page.getByRole('heading',{name:title,exact:true}).waitFor({state:'visible',timeout:20000});
    const more=page.getByRole('button',{name:/^Read more$/i});
    if(await more.count()===1&&await more.isVisible())await more.click();
    const until=Date.now()+45000;
    while(!matchNativeElements(await page.locator('body').evaluate(scanNativeElements),pack,{publicView:true})){
     if(Date.now()>=until)throw Error('native-public-content-mismatch');
     await page.evaluate(()=>{for(const image of document.images)if(image.loading==='lazy')image.loading='eager';});
     await sleep(500);
    }
   }finally{await page.close();}
  }
  return true;
 }finally{await browser.close();}
}
