// Local creator UI only. No cookie export, undocumented API, remote browser,
// credential copying, CAPTCHA bypass or logging of named content.
import {join} from 'node:path';
import {mkdir} from 'node:fs/promises';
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
export async function assertNativeCreator(page){
 if(page.isClosed())throw Error('native-editor-browser-closed');
 if(!creatorUrl(page))throw Error('native-editor-login-required');
 const probe=await page.context().newPage();
 try{
  await probe.goto(CREATOR_SETTINGS,{waitUntil:'domcontentloaded',timeout:30000});
  await assertNativeCreatorSettings(probe,12000);
 }finally{await probe.close().catch(()=>{});}
}
// Local profile, ordinary browser login, and a documented read-only creator
// settings screen. Never export cookies or read unrelated settings fields.
export async function openNativeCreator({env=process.env,chromiumImpl,connect=false,loginTimeout=180000}={}){
 assertPrivateRuntime(env);
 if(!env.LOCALAPPDATA)throw Error('native-editor-windows-profile-required');
 const profile=join(env.LOCALAPPDATA,'PackOnePatreon','native-creator');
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
const titleControls=[
 role('textbox',/^(?:Title|Post title|Add a title)$/i),
 p=>p.getByPlaceholder(/^(?:Title|Post title|Add a title|Enter a title)$/i),
 css('input[name="title"],textarea[name="title"]'),
 css('[contenteditable="true"][data-placeholder="Title"],[contenteditable="true"][aria-label="Title"]')
];
const bodyControls=[
 role('textbox',/^(?:Content|Description|Body|Post body|Post content|Write your post)$/i),
 css('[contenteditable="true"].tiptap,[contenteditable="true"].ProseMirror'),
 css('[contenteditable="true"][role="textbox"]'),
 css('[contenteditable="true"]')
];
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
const NAVIGATION_CODES=new Set(['native-diagnostic-navigation-ambiguous','native-diagnostic-navigation-closed','native-diagnostic-navigation-login','native-diagnostic-navigation-menu','native-diagnostic-navigation-route','native-diagnostic-navigation-existing-draft','native-diagnostic-navigation-editor']);
export const nativeNavigationDiagnosticCode=value=>NAVIGATION_CODES.has(value)?value:null;
async function titleValue(loc){
 return loc.evaluate(e=>('value' in e)?String(e.value):String(e.innerText||e.textContent||''));
}
async function editorFields(page,timeout=300){
 const title=await control(page,titleControls,timeout);
 if(!title||!await title.isEditable())return null;
 // Prefer editor-specific body controls. A generic fallback must identify
 // exactly one distinct editable other than the already proven title.
 let body=null;
 for(const spec of bodyControls){
  const matches=spec(page),count=await matches.count(),eligible=[];
  if(count>50)continue;
  for(let i=0;i<count;i++){
   const candidate=matches.nth(i);
   if(!await candidate.isVisible()||!await candidate.isEditable())continue;
   const th=await title.elementHandle();
   try{if(!await candidate.evaluate((e,t)=>e===t||e.contains(t)||t.contains(e),th))eligible.push(candidate);}
   finally{await th?.dispose();}
  }
  if(eligible.length===1){body=eligible[0];break;}
 }
 if(!body)return null;
 return {title,body};
}
async function blankPostFields(page){
 if(page.isClosed())throw navigationError('native-diagnostic-navigation-closed');
 if(!creatorUrl(page))throw navigationError('native-diagnostic-navigation-login');
 const fields=await editorFields(page);
 if(!fields)return null;
 const {title,body}=fields;
 // A Publish control is required to distinguish a post editor from a
 // creator settings form; it is never clicked by navigation/diagnostic.
 const publish=await control(page,[role('button',/^Publish(?: now)?$/i)],150);
 if(!publish)return null;
 if(normalText(await titleValue(title))||normalText(await body.innerText())||await body.locator('img').count())
  throw navigationError('native-diagnostic-navigation-existing-draft');
 return {page,title,body};
}
async function chosenPage(context,original,initial){
 const extra=context.pages().filter(p=>!initial.has(p)&&!p.isClosed());
 if(extra.length>1)throw navigationError('native-diagnostic-navigation-ambiguous');
 if(extra.length===1)return extra[0];
 if(original.isClosed())throw navigationError('native-diagnostic-navigation-closed');
 return original;
}
async function waitForBlankPost(context,original,initial,timeout){
 const until=Date.now()+timeout;
 do{
  const page=await chosenPage(context,original,initial);
  if(page.url()==='about:blank'){await sleep(150);continue;}
  const blank=await blankPostFields(page);
  if(blank){await page.bringToFront();return blank;}
  if(Date.now()>=until)break;
  await sleep(200);
 }while(Date.now()<until);
 return null;
}
// This helper is called ONLY after the authenticated Pack One creator
// proof. Try the documented left-nav Create/Post path. If no Create
// control is visible, navigate once to the normal new-post URL instead.
// Never try another creation action after a click or direct navigation.
export async function openBlankNativePost(session,{timeout=16000,findTimeout=2500}={}){
 const {context,page}=session;
 if(!creatorUrl(page))throw navigationError('native-diagnostic-navigation-login');
 const initial=new Set(context.pages());
 const create=await control(page,creatorControls,findTimeout);
 if(!create){
  try{await page.goto(NEW_POST,{waitUntil:'domcontentloaded',timeout:30000});}
  catch{throw navigationError('native-diagnostic-navigation-route');}
  const result=await waitForBlankPost(context,page,initial,timeout);
  if(!result)throw navigationError('native-diagnostic-navigation-route');
  return result;
 }
 try{await create.click();}
 catch{throw navigationError('native-diagnostic-navigation-menu');}
 const until=Date.now()+timeout;
 do{
  const current=await chosenPage(context,page,initial);
  if(current.url()!=='about:blank'){
   if(!creatorUrl(current))throw navigationError('native-diagnostic-navigation-login');
   const blank=await blankPostFields(current);
   if(blank){await current.bringToFront();return blank;}
   const post=await control(current,newPostControls,250);
   if(post){
    try{await post.click();}
    catch{throw navigationError('native-diagnostic-navigation-menu');}
    const result=await waitForBlankPost(context,page,initial,timeout);
    if(!result)throw navigationError('native-diagnostic-navigation-editor');
    return result;
   }
  }
  await sleep(200);
 }while(Date.now()<until);
 throw navigationError('native-diagnostic-navigation-menu');
}

// Extract only semantic content and image properties. This callback runs in
// Chromium and returns no DOM HTML, screenshots, cookies or provider tokens.
export function scanNativeElements(root){
 const norm=s=>String(s||'').replace(/\s+/gu,' ').trim();
 return [...root.querySelectorAll('h2,h3,p,img')].flatMap(el=>{
  const rect=el.getBoundingClientRect();
  if(!rect.width||!rect.height||getComputedStyle(el).visibility==='hidden'||getComputedStyle(el).display==='none')return [];
  if(el.tagName==='IMG')return [{type:'image',alt:norm(el.getAttribute('alt')),width:el.naturalWidth,height:el.naturalHeight,
   renderedWidth:rect.width,renderedHeight:rect.height,left:rect.left,right:rect.right,viewport:window.innerWidth,complete:el.complete}];
  const value=norm(el.innerText||el.textContent);if(!value)return [];
  const links=[...el.querySelectorAll('a[href]')].map(a=>a.href);
  return [{type:el.tagName.toLowerCase(),text:value,left:rect.left,right:rect.right,viewport:window.innerWidth,fontSize:parseFloat(getComputedStyle(el).fontSize),overflow:el.scrollWidth>el.clientWidth+2,bold:[...el.querySelectorAll('strong,b')].some(b=>norm(b.innerText||b.textContent)===value),links}];
 });
}
export function matchNativeElements(actual,pack,{exact=false,publicView=false}={}){
 checkNativePackage(pack);
 const expected=pack.text_manifest,media=new Map(pack.media_manifest.map(m=>[m.id,m]));
 const same=(got,want)=>{
  if(!got||got.type!==want.type)return false;
  if(want.type==='image'){
   const m=media.get(want.id);
   if(!got.complete||nativeHash(normalText(got.alt))!==want.alt_sha256||got.width<Math.min(m.width,480)||got.height<100||Math.abs(got.width/got.height-m.width/m.height)>Math.max(.025,m.width/m.height*.06))return false;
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
// Use Patreon's documented inline + > Image upload. Supply the already
// verified image buffer directly through the browser file chooser.
async function chooseFile(page,button,media){
 const pending=page.waitForEvent('filechooser',{timeout:3500}).catch(()=>null);
 await button.click();
 const chooser=await pending;
 if(chooser){await chooser.setFiles({name:media.id+'.png',mimeType:'image/png',buffer:media.png});return true;}
 return false;
}
export async function uploadInlineImage(page,body,marker,media){
 const paragraph=body.locator('p').filter({hasText:new RegExp('^'+marker+'$')});
 if(await paragraph.count()!==1||!await paragraph.isVisible())throw Error('native-editor-marker-missing');
 await paragraph.click();
 await page.keyboard.press('Home');
 await page.keyboard.press('Shift+End');
 await page.keyboard.press('Backspace');
 const line=await body.evaluate(e=>{
  const selection=window.getSelection(),node=selection?.anchorNode;
  const paragraph=(node?.nodeType===1?node:node?.parentElement)?.closest('p');
  if(!paragraph||!e.contains(paragraph)||paragraph.innerText.trim())return null;
  const rect=paragraph.getBoundingClientRect();return {x:rect.x+Math.min(10,rect.width/2),y:rect.y+rect.height/2};
 });
 if(!line)throw Error('native-editor-marker-not-cleared');
 await page.mouse.move(line.x,line.y);
 const plus=await required(page,[role('button',/^(?:\+|Add media|Insert media|Insert content|Add content|Insert block|Add block|Insert)$/i)]);
 await plus.click();
 const image=await required(page,[role('menuitem',/^Image$/i),role('button',/^Image$/i),role('option',/^Image$/i)]);
 if(await chooseFile(page,image,media))return;
 const upload=await control(page,[role('button',/^(?:Upload(?: from (?:your )?computer| image| file)?|Browse(?: files)?|Choose file)$/i),role('link',/^(?:Upload from (?:your )?computer|Browse files)$/i)],8000);
 if(upload&&await chooseFile(page,upload,media))return;
 // Do not choose an arbitrary global image, preview, or attachment input.
 const modal=page.getByRole('dialog');
 const input=modal.locator('input[type="file"][accept*="image"]');
 if(await modal.count()===1&&await modal.isVisible()&&await input.count()===1){
  await input.setInputFiles({name:media.id+'.png',mimeType:'image/png',buffer:media.png});return;
 }
 throw Error('native-editor-inline-file-control-missing');
}
const publicName=/^(?:Public|Everyone(?: \(recommended\))?|Anyone|Anyone who visits your (?:page|Patreon))$/i;
const freeName=/^Free access$/i;
const choices=name=>[role('radio',name),role('menuitemradio',name),role('option',name),role('button',name)];
async function selectedChoice(loc){
 return await loc.evaluate(e=>{
  if(e.matches('input[type="radio"],input[type="checkbox"]'))return e.checked;
  const input=e.querySelector('input[type="radio"],input[type="checkbox"]');
  return input?.checked===true||e.getAttribute('aria-checked')==='true'||e.getAttribute('aria-selected')==='true'||e.getAttribute('aria-pressed')==='true'||e.getAttribute('data-state')==='checked';
 });
}
async function selectChoice(loc){
 if(!await selectedChoice(loc))await loc.click();
}
async function openAudience(page){
 const existing=await control(page,[...choices(publicName),...choices(freeName)],1000);
 if(existing)return;
 const button=await control(page,[role('button',/^(?:Audience(?:.*)?|Public|Everyone|Free access|Paid access)$/i)],2500);
 if(button)await button.click();
}
async function publicChoice(page,{select=false}={}){
 await openAudience(page);
 let visible=await control(page,choices(publicName),1200);
 if(visible){
  if(select)await selectChoice(visible);
  if(await selectedChoice(visible))return true;
 }
 const free=await control(page,choices(freeName),2500);
 if(!free)return false;
 if(select)await selectChoice(free);
 if(!await selectedChoice(free))return false;
 // Free access alone is not proof: Patreon permits members-only access
 // within this mode. Require an explicit selected public-visitors option.
 const more=await control(page,[role('button',/^More options$/i)],2000);
 visible=await control(page,choices(publicName),500);
 if(!visible&&more){await more.click();visible=await control(page,choices(publicName),5000);}
 if(!visible)return false;
 if(select)await selectChoice(visible);
 return await selectedChoice(visible);
}
export async function choosePublic(page){
 if(!await publicChoice(page,{select:true}))throw Error('native-editor-public-audience-unverified');
}
export async function assertPublicAudience(page){
 if(!await publicChoice(page))throw Error('native-editor-public-audience-unverified');
}
async function setAlt(page,image,alt){
 await image.click();
 let field=await control(page,[role('textbox',/^Alt text$/i),p=>p.getByLabel(/^Alt text$/i),p=>p.getByPlaceholder(/alt text/i)],2000);
 if(!field){
  const edit=await control(page,[role('button',/^Edit$/i)],1500);
  if(edit)await edit.click();
  field=await required(page,[role('textbox',/^Alt text$/i),p=>p.getByLabel(/^Alt text$/i),p=>p.getByPlaceholder(/alt text/i)]);
 }
 await field.fill(alt);
 await field.press('Tab');
 const until=Date.now()+12000;
 while(await image.getAttribute('alt')!==alt){if(Date.now()>=until)throw Error('native-editor-alt-not-retained');await sleep(250);}
}
export const NATIVE_DIAGNOSTIC_TITLE='Pack One publisher diagnostic — DO NOT PUBLISH';
export async function publishNativeInEditor({session,editorial,media,pack,onSubmit,diagnostic=false}){
 if(!checkNativePackage(pack)||(diagnostic?onSubmit!==undefined:typeof onSubmit!=='function'))throw Error('native-editor-package-invalid');
 const draftTitle=diagnostic?NATIVE_DIAGNOSTIC_TITLE:editorial.title;
 const {context}=session;
 let page=session.page,stage='creator';
 try{
  await assertNativeCreator(page);
  await page.bringToFront();
  await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:ORIGIN});
  stage='create';
  const editor=await openBlankNativePost({context,page});
  page=editor.page;
  const {title,body}=editor;
  stage='editor';
  // Check the account again in the actual editor, including a new tab.
  await assertNativeCreator(page);
  await page.bringToFront();
  if(!creatorUrl(page)||normalText(await titleValue(title))||normalText(await body.innerText())||(await body.locator('img').count()))throw Error('native-editor-not-new-draft');
  stage='audience';
  await choosePublic(page);
  stage='text';
  await title.fill(draftTitle);
  if(await titleValue(title)!==draftTitle)throw Error('native-editor-title-mismatch');

  // Paste native headings and paragraphs with a unique short placeholder per
  // inline media position. Use the documented inline file chooser, never
  // a gallery, a data URL or publicly hosted named leaderboard.
  const nonce=randomBytes(6).toString('hex');
  const markers=new Map(media.map((m,i)=>[m.id,'P1-'+nonce+'-'+(i+1)]));
  const blocks=editorial.blocks.map(b=>b.type==='image'?{type:'p',text:markers.get(b.id)}:b);
  const html=weeklyEditorialHtml({...editorial,blocks});
  await body.click();
  await writeClipboard(page,html,'');
  await page.keyboard.press('Control+V');
  for(const [i,m] of media.entries()){
   stage='inline-upload';
   if(nativeHash(m.png)!==pack.media_manifest[i].sha256)throw Error('native-editor-media-changed');
   await uploadInlineImage(page,body,markers.get(m.id),m);
   const images=body.locator('img');
   const until=Date.now()+45000;
   while(await images.count()!==i+1){if(Date.now()>=until)throw Error('native-editor-inline-upload-unverified');await sleep(250);}
   const image=images.nth(i);
   await image.waitFor({state:'visible',timeout:45000});
   stage='alt-text';
   await setAlt(page,image,m.alt);
  }
  stage='draft-validation';
  // Verify each heading, text row, link, image position and alt text against
  // the claimed package. Unknown editor transformations stop before publish.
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
  await assertNativeCreator(page);
  await page.bringToFront();
  const publish=await required(page,[role('button',/^Publish(?: now)?$/i)]);
  // Explicit owner-invoked, synthetic-only diagnostic stops before any
  // Publish action or consent handoff, even when all editor checks pass.
  if(diagnostic)return {diagnosticVerified:true};
  await onSubmit();
  stage='publish';
  await publish.click();
  const until=Date.now()+8000;
  while(Date.now()<until&&!page.isClosed()){
   const dialog=page.getByRole('dialog');
   if(await dialog.count()===1&&await dialog.isVisible()){
    const confirm=await required(dialog,[role('button',/^Publish(?: now)?$/i)]);
    await confirm.click();
    break;
   }
   if(!await publish.isVisible().catch(()=>false))break;
   await sleep(250);
  }
  return {submitted:true};
 }catch(error){
  // Only a closed diagnostic enum may be shown locally. The production
  // review-stage protocol remains unchanged; no raw provider error leaves.
  throw Object.assign(Error('native-editor-stage-'+stage),{nativeReviewStage:stage,
   nativeDiagnosticCode:nativeNavigationDiagnosticCode(error?.nativeDiagnosticCode)});
 }finally{
  // Do not leave a named result or an image on the user's system clipboard.
  await page.evaluate(()=>navigator.clipboard.writeText('')).catch(()=>{});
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
