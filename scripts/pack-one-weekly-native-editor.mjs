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
  for(const pick of locators){const loc=pick(page);if(await loc.count()===1&&await loc.isVisible())return loc;}
  if(Date.now()>=end)return null;
  await sleep(200);
 }while(true);
}
async function required(page,specs){const found=await control(page,specs);if(!found)throw Error('native-editor-control-missing');return found;}
const CREATOR_SETTINGS=ORIGIN+'/edit/about';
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
async function pasteImage(page,png){
 await page.evaluate(async base64=>{
  const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
  await navigator.clipboard.write([new ClipboardItem({'image/png':new Blob([bytes],{type:'image/png'})})]);
 },png.toString('base64'));
 await page.keyboard.press('Control+V');
}
async function choosePublic(page){
 const audience=await control(page,[role('button',/^(?:Audience|Public|Everyone|Free access|Paid access)(?:.*)?$/i)],3000);
 if(audience)await audience.click();
 const selected=await required(page,[role('radio',/^(?:Public|Everyone)$/i),role('option',/^(?:Public|Everyone)$/i),role('menuitemradio',/^(?:Public|Everyone)$/i),role('button',/^(?:Public|Everyone)$/i)]);
 await selected.click();
 await assertPublicAudience(page);
}
async function assertPublicAudience(page){
 // Accept only an explicit selected public audience, not Free members.
 const verified=await control(page,[role('button',/^(?:Audience:\s*)?(?:Public|Everyone)$/i),
  css('[role="radio"][aria-checked="true"]')],2500);
 if(!verified||!/(?:^|\b)(?:Public|Everyone)(?:\b|$)/i.test((await verified.innerText())+' '+(await verified.getAttribute('aria-label')||'')))throw Error('native-editor-public-audience-unverified');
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
export async function publishNativeInEditor({session,editorial,media,pack,onSubmit}){
 if(!checkNativePackage(pack)||typeof onSubmit!=='function')throw Error('native-editor-package-invalid');
 const {context,page}=session;
 await assertNativeCreator(page);
 await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:ORIGIN});
 try{
  const create=await required(page,[role('button',/^Create(?: post)?$/i),role('link',/^Create(?: post)?$/i)]);
  await create.click();
  const post=await control(page,[role('menuitem',/^Post$/i),role('link',/^Post$/i),role('button',/^Post$/i)],2500);
  if(post)await post.click();
  // Patreon's standard text post editor. No image-gallery post or attachments.
  const title=await required(page,[role('textbox',/^Title$/i),p=>p.getByPlaceholder(/title/i),css('input[name="title"]'),css('textarea[name="title"]')]);
  const body=await required(page,[role('textbox',/^(?:Content|Description|Body|Post body)$/i),css('[contenteditable="true"].tiptap'),css('[contenteditable="true"][role="textbox"]'),css('[contenteditable="true"]')]);
  if(!creatorUrl(page)||await title.inputValue()||normalText(await body.innerText())||(await body.locator('img').count()))throw Error('native-editor-not-new-draft');
  await choosePublic(page);
  await title.fill(editorial.title);
  if(await title.inputValue()!==editorial.title)throw Error('native-editor-title-mismatch');

  // Paste native headings and paragraphs with a unique short placeholder per
  // inline media position. Replace each marker via ordinary PNG clipboard
  // paste, never a data URL or publicly hosted named leaderboard.
  const nonce=randomBytes(6).toString('hex');
  const markers=new Map(media.map((m,i)=>[m.id,'P1-'+nonce+'-'+(i+1)]));
  const blocks=editorial.blocks.map(b=>b.type==='image'?{type:'p',text:markers.get(b.id)}:b);
  const html=weeklyEditorialHtml({...editorial,blocks});
  await body.click();
  await writeClipboard(page,html,'');
  await page.keyboard.press('Control+V');
  for(const [i,m] of media.entries()){
   if(nativeHash(m.png)!==pack.media_manifest[i].sha256)throw Error('native-editor-media-changed');
   const marker=body.getByText(markers.get(m.id),{exact:true});
   if(await marker.count()!==1||!await marker.isVisible())throw Error('native-editor-marker-missing');
   await marker.click();
   await page.keyboard.press('Home');
   await page.keyboard.press('Shift+End');
   await page.keyboard.press('Backspace');
   await pasteImage(page,m.png);
   const images=body.locator('img');
   const until=Date.now()+45000;
   while(await images.count()!==i+1){if(Date.now()>=until)throw Error('native-editor-inline-upload-unverified');await sleep(250);}
   const image=images.nth(i);
   await image.waitFor({state:'visible',timeout:45000});
   await setAlt(page,image,m.alt);
  }
  // Verify each heading, text row, link, image position and alt text against
  // the claimed package. Unknown editor transformations stop before publish.
  const expectedUntil=Date.now()+30000;
  while(!matchNativeElements(await body.evaluate(scanNativeElements),pack,{exact:true})){
   if(Date.now()>=expectedUntil)throw Error('native-editor-draft-content-mismatch');
   await sleep(400);
  }
  if(await title.inputValue()!==editorial.title||!creatorUrl(page)||await body.locator('[data-type="paywallBreakpoint"]').count())throw Error('native-editor-draft-invalid');
  // Recheck audience and all names immediately before the external handoff.
  await assertPublicAudience(page);
  const publish=await required(page,[role('button',/^Publish(?: now)?$/i)]);
  await onSubmit();
  await publish.click();
  const dialog=page.getByRole('dialog');
  if(await dialog.count()===1&&await dialog.isVisible()){
   const confirm=await required(dialog,[role('button',/^Publish(?: now)?$/i)]);
   await confirm.click();
  }
  return {submitted:true};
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
