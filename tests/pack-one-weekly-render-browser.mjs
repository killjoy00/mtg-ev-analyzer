// Synthetic-only browser acceptance. No credentials, database or live artwork.
// Exercise the actual packaged renderer and all its canonical brand assets.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {captureWeeklyEditorial,captureWeeklyRecap,weeklyHtml,loadWeeklyBrand,jpegDimensions} from '../scripts/pack-one-weekly-render.mjs';
import {buildWeeklyEditorial,weeklyEditorialHtml} from '../scripts/pack-one-weekly-editorial.mjs';
import {nativePackage,nativeHash} from '../weekly-native-contract.mjs';
import {scanNativeElements,matchNativeElements,assertNativeCreatorSettings,choosePublic,assertPublicAudience,uploadInlineImage,openBlankNativePost,inspectNativeEditorLayout,nativeNavigationDiagnosticCode,prepareNativePublish,submitNativePublish,inspectDiagnosticProgress,publishNativeInEditor,NATIVE_DIAGNOSTIC_TITLE,dismissEditorIntroduction} from '../scripts/pack-one-weekly-native-editor.mjs';
import {FORMATS,easiestPick} from '../scripts/pack-one-weekly-data.mjs';
const cardArt='<svg xmlns="http://www.w3.org/2000/svg" width="250" height="350"><rect width="250" height="350" fill="#dce6ed"/><rect x="10" y="12" width="230" height="38" fill="#1e4d7a"/><rect x="10" y="60" width="230" height="160" fill="#94b5ce"/><rect x="10" y="230" width="230" height="108" fill="#fafafa"/></svg>';
const cards=Array.from({length:13},(_,i)=>({id:'fixture-'+i,name:'Synthetic card '+i,image_url:'https://cards.scryfall.io/normal/front/a/b/fixture-'+i+'.jpg',rarity:i===0?'rare':'common'}));
const pick=easiestPick([{day:'2026-11-25',environment:'latest',set_id:'fixture',puzzle_id:'fixture',round:2,pick_number:2,payload:{candidates:cards,prior_picks:cards.slice(1,2),historical_pick_id:cards[0].id},votes:{'fixture-0':98,'fixture-1':2}}]);
const board=environment=>({environment,rows:Array.from({length:5},(_,i)=>({rank:i+1,name:'Fixture '+i,score:99-i,average_score:98-i,days:7}))});
const article={start:'2026-11-23',end:'2026-11-29',weekly:FORMATS.map(board),perfectDailies:[{day:'2026-11-25',environment:'mixed',name:'Fixture 0'}],hardest:{...board('mixed'),day:'2026-11-29',mean:73,rest:83},easiest:pick,seasonName:'Fixture Set',seasonBoards:FORMATS.map(board)};
const syntheticChromium={
 async launch(opts){
  const b=await chromium.launch(opts);
  return {close:()=>b.close(),async newPage(opts){
   const page=await b.newPage(opts);
   const original=page.route.bind(page);
   page.route=(pattern,handler)=>original(pattern,route=>{
    if(route.request().url().startsWith('https://cards.scryfall.io/'))return route.fulfill({contentType:'image/svg+xml',body:cardArt});
    return handler(route);
   });
   return page;
  }};
 }
};
test('real Chromium produces the complete mobile-width article and all approved panels',async()=>{
 assert.ok(pick);
 const capture=await captureWeeklyRecap(article,{chromiumImpl:syntheticChromium,jpeg:true});
 assert.deepEqual(jpegDimensions(capture.jpeg),{width:capture.width,height:capture.height});
 assert.equal(capture.width,960);
 assert.ok(capture.height>capture.width&&capture.height<30000);
 assert.ok(capture.jpeg.length>=5000&&capture.jpeg.length<12_000_000);
 assert.deepEqual(Object.keys(capture.panels),['week-mixed','week-powered-cube','week-latest','perfect-dailies','hardest-daily','easiest-pick','season-mixed','season-powered-cube','season-latest','weekly-footer']);
 for(const bytes of Object.values(capture.panels))assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
});
test('mobile markup shows actual link targets, top-five styling and no excluded blocks',async()=>{
 const brand=await loadWeeklyBrand(),browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage({viewport:{width:480,height:1000}});
  await page.route('**/*',r=>r.request().url().startsWith('https://cards.scryfall.io/')?r.fulfill({contentType:'image/svg+xml',body:cardArt}):r.abort());
  await page.setContent(weeklyHtml(article,brand),{waitUntil:'load'});
  assert.equal(await page.locator('.weekly-winner').count(),3);
  assert.equal(await page.getByText('98% of you got this one right!',{exact:true}).count(),1);
  assert.equal(await page.locator('a[href="https://apps.apple.com/app/id6814318676"]').count(),1);
  assert.equal(await page.locator('a[href="https://play.google.com/store/apps/details?id=pro.packone.app"]').count(),1);
  const content=await page.locator('main').innerText();
  assert.doesNotMatch(content,/Hardest Pick|A pick from the Daily|moved into/i);
  assert.ok(await page.locator('.weekly-article').evaluate(e=>e.scrollWidth<=e.clientWidth+2));
 }finally{await browser.close();}
});

test('native article real Chromium rendering produces independent media in order, with readable semantic body on mobile and desktop',async()=>{
 const captured=await captureWeeklyEditorial(article,{chromiumImpl:syntheticChromium});
 const editorial=buildWeeklyEditorial(article),pack=nativePackage(editorial,captured.media,article.end);
 assert.equal(captured.full,undefined);assert.equal(captured.jpeg,undefined);
 assert.equal(captured.media.length,10);
 assert.ok(captured.media.every(m=>m.width<=2000&&m.height<=5000));
 const browser=await chromium.launch({headless:true});
 try{
  const byId=new Map(captured.media.map(m=>[m.id,m]));
  // Use only synthetic rendered images and the actual native text encoder.
  const html=editorial.blocks.map(b=>b.type==='image'?'<figure><img alt="'+b.alt.replaceAll('&','&amp;').replaceAll('"','&quot;')+'" src="data:image/png;base64,'+byId.get(b.id).png.toString('base64')+'"></figure>':weeklyEditorialHtml({...editorial,blocks:[b]})).join('');
  for(const width of [390,1100]){
   const page=await browser.newPage({viewport:{width,height:900}});
   await page.setContent('<style>body{margin:16px;font:16px sans-serif;max-width:750px}img{display:block;max-width:100%;height:auto}figure{margin:10px 0}</style><article>'+html+'</article>',{waitUntil:'load'});
   const elements=await page.locator('article').evaluate(scanNativeElements);
   assert.equal(matchNativeElements(elements,pack,{exact:true,publicView:true}),true);
   // Alt metadata is optional for the actual Patreon editor and readback.
   await page.locator('article img').evaluateAll(images=>images.forEach((e,i)=>i%2?e.setAttribute('alt','Provider-generated description'):e.removeAttribute('alt')));
   const withoutAlt=await page.locator('article').evaluate(scanNativeElements);
   assert.equal(matchNativeElements(withoutAlt,pack,{exact:true}),true);
   assert.equal(matchNativeElements(withoutAlt,pack,{exact:true,publicView:true}),true);
   const wrongDimensions=withoutAlt.map(e=>e.type==='image'?{...e,width:1}:e);
   assert.equal(matchNativeElements(wrongDimensions,pack,{exact:true,publicView:true}),false);
   const unloaded=withoutAlt.map(e=>e.type==='image'?{...e,complete:false}:e);
   assert.equal(matchNativeElements(unloaded,pack,{exact:true,publicView:true}),false);
   const moved=withoutAlt.slice(),imageIndex=moved.findIndex(e=>e.type==='image');
   const [image]=moved.splice(imageIndex,1);moved.unshift(image);
   assert.equal(matchNativeElements(moved,pack,{exact:true}),false);
   await page.locator('article img').first().evaluate(e=>e.remove());
   assert.equal(matchNativeElements(await page.locator('article').evaluate(scanNativeElements),pack,{exact:true,publicView:true}),false);
   await page.close();
  }
 }finally{await browser.close();}
});

// Current official Patreon Page details URL (read only). Test actual role and
// label resolution with Chromium, no real login, settings change or publication.
test('creator URL proof accepts current labelled settings and rejects public, unrecognized and wrong-account pages',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  let html='';
  await page.route('https://www.patreon.com/**',r=>r.fulfill({contentType:'text/html',body:html}));
  for(const value of ['PackOne','https://www.patreon.com/c/PackOne','https://www.patreon.com/PackOne']){
   html='<label for="vanity">Your Patreon URL</label><input id="vanity" value="'+value+'">';
   await page.goto('https://www.patreon.com/edit/about');
   await assertNativeCreatorSettings(page,100);
  }
  html='<label>Patreon URL<input value="DifferentCreator"></label>';
  await page.reload();await assert.rejects(()=>assertNativeCreatorSettings(page,100),/creator-mismatch/);
  html='<a href="/c/PackOne">Pack One</a><button>Create</button>';
  await page.reload();await assert.rejects(()=>assertNativeCreatorSettings(page,100),/creator-page-unrecognized/);
  await page.goto('https://www.patreon.com/c/PackOne');await assert.rejects(()=>assertNativeCreatorSettings(page,100),/creator-page-unrecognized/);
  await page.goto('https://www.patreon.com/login');await assert.rejects(()=>assertNativeCreatorSettings(page,100),/login-required/);
  await page.close();await assert.rejects(()=>assertNativeCreatorSettings(page,100),/browser-closed/);
 }finally{await browser.close();}
});

test('current desktop audience requires explicit selected public visitors option, not just Free access',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  await page.setContent('<label><input type="radio" name="access" checked>Free access</label><label><input type="radio" name="access">Paid access</label><button id="more">More options</button><div id="options" hidden><label><input type="radio" name="visibility" checked>Free and paid members</label><label><input type="radio" name="visibility">Everyone</label></div><script>document.querySelector("#more").onclick=()=>document.querySelector("#options").hidden=false</script>');
  await assert.rejects(()=>assertPublicAudience(page),/public-audience-unverified/);
  await choosePublic(page);
  await assertPublicAudience(page);
  await page.getByRole('radio',{name:'Free and paid members',exact:true}).check();
  await assert.rejects(()=>assertPublicAudience(page),/public-audience-unverified/);
 }finally{await browser.close();}
});
test('inline image uses the documented insert menu and in-memory file at the correct marker',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  await page.setContent('<div id="body" contenteditable="true"><p>Before</p><p>P1-marker-1</p><p>After</p></div><button aria-label="Add media" id="add">+</button><button id="image" hidden>Image</button><input id="file" type="file" accept="image/png" hidden><script>document.querySelector("#add").onclick=()=>document.querySelector("#image").hidden=false;document.querySelector("#image").onclick=()=>document.querySelector("#file").click();document.querySelector("#file").addEventListener("change",e=>{const p=[...document.querySelectorAll("#body p")].find(p=>!p.innerText.trim());const img=document.createElement("img");img.src=URL.createObjectURL(e.target.files[0]);p.replaceWith(img);});</script>');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/f2QAAAAASUVORK5CYII=','base64');
  const body=page.locator('#body');
  await uploadInlineImage(page,body,'P1-marker-1',{id:'fixture',png});
  await body.locator('img').waitFor({state:'attached'});
  assert.deepEqual(await body.evaluate(e=>[...e.children].map(c=>c.tagName)),['P','IMG','P']);
  assert.equal(await page.locator('#file').evaluate(e=>e.files[0].name),'fixture.png');
 }finally{await browser.close();}
});

test('native Create navigation handles icon menu, normal new-post route, and a new tab without duplicate actions',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const blank='<input aria-label="Title"><div class="tiptap" contenteditable="true" aria-label="Post body" role="textbox"><p><br></p></div><button disabled>Publish</button>';
  for(const variant of ['icon','direct','popup','label']){
   const context=await browser.newContext(),page=await context.newPage();
   let newVisits=0;
   const start=variant==='direct'?'<nav><a href="/home">Home</a></nav>':
    variant==='popup'?'<nav><button aria-label="Create" onclick="window.open(\'/posts/new\',\'_blank\')">+</button></nav>':
    variant==='label'?'<nav><button title="Create" id="create"><svg aria-hidden="true"></svg></button></nav><div role="menu" hidden id="menu"><a role="menuitem" href="/posts/new">Post</a></div><script>document.querySelector("#create").onclick=()=>document.querySelector("#menu").hidden=false</script>':
    '<nav><button aria-label="+" id="create">+</button></nav><div role="menu" hidden id="menu"><a role="menuitem" href="/posts/new">Post</a></div><script>document.querySelector("#create").onclick=()=>document.querySelector("#menu").hidden=false</script>';
   await context.route('https://www.patreon.com/**',route=>{
    const pathname=new URL(route.request().url()).pathname;
    if(pathname==='/posts/new'){newVisits++;return route.fulfill({contentType:'text/html',body:blank});}
    return route.fulfill({contentType:'text/html',body:start});
   });
   await page.goto('https://www.patreon.com/home');
   const result=await openBlankNativePost({context,page},{timeout:4000,findTimeout:250});
   assert.equal(result.page.url(),'https://www.patreon.com/posts/new',variant);
   assert.equal(await result.title.inputValue(),'');
   assert.equal((await result.body.innerText()).trim(),'');
   assert.equal(newVisits,1,variant);
   await context.close();
  }
 }finally{await browser.close();}
});
test('native Create refuses existing content, login, or an inert Create menu without a second creation action',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  for(const variant of ['existing','login','inert']){
   const context=await browser.newContext(),page=await context.newPage();
   let visits=0;
   await context.route('https://www.patreon.com/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/posts/new'){
     visits++;
     // Client navigation keeps the synthetic login target inside the intercepted
     // browser context. A mocked HTTP redirect can escape Playwright routing.
     if(variant==='login')return route.fulfill({contentType:'text/html',body:'<script>location.replace("/login")</script>'});
     return route.fulfill({contentType:'text/html',body:'<input aria-label="Title" value="Existing draft"><div contenteditable="true" class="tiptap">Do not overwrite</div><button>Publish</button>'});
    }
    return route.fulfill({contentType:'text/html',body:variant==='inert'?'<nav><button aria-label="Create post" id="create">+</button></nav><script>document.querySelector("#create").onclick=()=>{window.clicks=(window.clicks||0)+1}</script>':'<nav>Home</nav>'});
   });
   await page.goto('https://www.patreon.com/home');
   await assert.rejects(()=>openBlankNativePost({context,page},{timeout:500,findTimeout:100}),new RegExp('navigation-'+({existing:'existing-draft',login:'login',inert:'menu'})[variant]));
   assert.equal(visits,variant==='inert'?0:1);
   if(variant==='inert')assert.equal(await page.evaluate(()=>window.clicks),1);
   if(variant==='existing')assert.equal(await page.getByRole('textbox',{name:'Title'}).inputValue(),'Existing draft');
   await context.close();
  }
 }finally{await browser.close();}
});

test('direct draft navigation bypasses a stalled creator menu and fails closed without a scoped blank draft',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  for(const variant of ['scoped','unscoped','wrong-creator','existing','login']){
   const context=await browser.newContext(),page=await context.newPage();
   let visits=0;
   const blank='<header><span>Create</span><span>Preview</span><button>Next</button></header><input aria-label="Title"><div class="ProseMirror" contenteditable="true"><p><br></p></div>';
   await context.route('https://www.patreon.com/**',route=>{
    const p=new URL(route.request().url()).pathname;
    if(p==='/home')return route.fulfill({contentType:'text/html',body:'<nav><button id="create">Create</button></nav><script>document.querySelector("#create").onclick=()=>localStorage.setItem("menu-clicked","yes")</script>'});
    if(p==='/posts/new'){
     visits++;
     if(variant==='unscoped')return route.fulfill({contentType:'text/html',body:blank});
     const next=variant==='login'?'/login':variant==='wrong-creator'?'/OtherCreator/posts/123456789/edit':'/PackOne/posts/123456789/edit';
     return route.fulfill({contentType:'text/html',body:'<script>location.replace('+JSON.stringify(next)+')</script>'});
    }
    return route.fulfill({contentType:'text/html',body:variant==='existing'?blank.replace('aria-label="Title"','aria-label="Title" value="Existing draft"'):blank});
   });
   await page.goto('https://www.patreon.com/home');
   const opts={directDraft:true,timeout:1500,findTimeout:100};
   if(variant==='scoped'){
    const editor=await openBlankNativePost({context,page},opts);
    assert.equal(editor.draftId,'123456789');
    assert.equal(await editor.title.inputValue(),'');
   }else{
    await assert.rejects(()=>openBlankNativePost({context,page},opts),e=>!!nativeNavigationDiagnosticCode(e.nativeDiagnosticCode));
    if(variant==='existing')assert.equal(await page.getByRole('textbox',{name:'Title'}).inputValue(),'Existing draft');
   }
   assert.equal(visits,1,variant);
   assert.equal(await page.evaluate(()=>localStorage.getItem('menu-clicked')),null,variant);
   assert.equal(context.pages().length,1,variant);
   await context.close();
  }
 }finally{await browser.close();}
});

test('recognizes documented Title and Start writing placeholders on separate rich editing hosts',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const variants=[
   '<div contenteditable="plaintext-only" aria-placeholder="Title" style="min-height:30px"></div><div contenteditable="true"><p data-placeholder="Start writing…"><br></p></div><button disabled>Publish post</button>',
   '<div contenteditable="true"><h1 data-placeholder="Title"><br></h1></div><div contenteditable=""><p data-placeholder="Start writing..."><br></p></div><button title="Publish"><svg></svg></button>',
   '<textarea data-testid="post-title"></textarea><div contenteditable="true" aria-placeholder="Start writing..." role="textbox"><p><br></p></div><button disabled>Publish</button>'
  ];
  for(const blank of variants){
   const context=await browser.newContext(),page=await context.newPage();
   await context.route('https://www.patreon.com/**',route=>route.fulfill({contentType:'text/html',body:new URL(route.request().url()).pathname==='/posts/new'?blank:'<nav>Home</nav>'}));
   await page.goto('https://www.patreon.com/home');
   const {title,body}=await openBlankNativePost({context,page},{timeout:2500,findTimeout:100});
   assert.match(await inspectNativeEditorLayout(page),/^native-diagnostic-layout-t1-b1-p1-/);
   await title.fill('Synthetic title');
   assert.equal(await title.evaluate(e=>('value' in e)?e.value:e.innerText),'Synthetic title');
   assert.equal((await body.innerText()).trim(),'');
   await context.close();
  }
 }finally{await browser.close();}
});
test('reports bounded missing-control flags without exposing URL, markup, private text, or tokens',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const context=await browser.newContext(),page=await context.newPage();
  await context.route('https://www.patreon.com/**',route=>route.fulfill({contentType:'text/html',body:new URL(route.request().url()).pathname.startsWith('/posts/')?'<textarea placeholder="Unrecognized field">Private draft text</textarea><div contenteditable="true"><p data-placeholder="Start writing..."><br></p></div><button>Publish</button><button>Preview post</button><h2>Settings</h2>':'<nav>Home</nav>'}));
  await page.goto('https://www.patreon.com/home');
  await assert.rejects(()=>openBlankNativePost({context,page},{timeout:400,findTimeout:100}),e=>{
   assert.equal(e.nativeDiagnosticCode,'native-diagnostic-layout-t0-b1-p1-e2-i0-s1-v1-n0-rnew');
   assert.equal(nativeNavigationDiagnosticCode(e.nativeDiagnosticCode),e.nativeDiagnosticCode);
   return true;
  });
  await page.goto('https://www.patreon.com/posts/secret-post-id/edit?token=secret');
  const code=await inspectNativeEditorLayout(page);
  assert.equal(code,'native-diagnostic-layout-t0-b1-p1-e2-i0-s1-v1-n0-redit');
  assert.equal(nativeNavigationDiagnosticCode(code+'-private'),null);
  assert.equal(nativeNavigationDiagnosticCode('https://www.patreon.com/posts/private'),null);
  await context.close();
 }finally{await browser.close();}
});
test('documented audience cards include full descriptions and recommended label but reject restricted choices',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  await page.setContent('<div role="radio" aria-checked="true">Free access <span>Let everyone access this post and discover your work</span></div><button id="more">More options</button><div id="options" hidden><div role="radio" id="everyone" aria-checked="false">Everyone <span>Recommended</span><p>Reach new fans</p></div><div role="radio" id="restricted" aria-checked="true">Free and paid members</div></div><script>document.querySelector("#more").onclick=()=>document.querySelector("#options").hidden=false;document.querySelector("#everyone").onclick=()=>{document.querySelector("#everyone").setAttribute("aria-checked","true");document.querySelector("#restricted").setAttribute("aria-checked","false")};</script>');
  await assert.rejects(()=>assertPublicAudience(page),/public-audience-unverified/);
  await choosePublic(page);
  await assertPublicAudience(page);
  await page.locator('#everyone').evaluate(e=>e.setAttribute('aria-checked','false'));
  await page.locator('#restricted').evaluate(e=>e.setAttribute('aria-checked','true'));
  await assert.rejects(()=>assertPublicAudience(page),/public-audience-unverified/);
 }finally{await browser.close();}
});

test('owner Create/Preview screenshot flow pins changing placeholders, validates saved draft, and never publishes during preparation',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const draftTitle='Synthetic diagnostic only',text='Synthetic article paragraph',manifest=[{type:'p',sha256:nativeHash(text)}];
  const pack={text_manifest:manifest,media_manifest:[],body_sha256:nativeHash(manifest),manifest_sha256:nativeHash([])};
  for(const variant of ['same-draft','slug-autosave','wrong-slug-draft','wrong-slug-creator','no-audience-preview','active-preview','wrong-active-step','duplicate-active-step','roleless-back','inactive-audience','clipped-audience','persisted-restricted','persisted-drift','preview-restricted-summary','unknown-preview','clipped-header','unrelated-step','next-remains','wrong-draft','wrong-creator','changed-content','restricted','paywall','disabled-publish','unsaved','existing']){
   const context=await browser.newContext(),page=await context.newPage();
   const draftId='123456789';
   const readOnly=['slug-autosave','no-audience-preview','active-preview','wrong-active-step','duplicate-active-step','roleless-back','inactive-audience','clipped-audience','persisted-restricted','persisted-drift','preview-restricted-summary','unknown-preview','clipped-header','unrelated-step','next-remains','paywall','disabled-publish'].includes(variant);
   let readbacks=0;
   const html='<header><span>Saved</span><span>Create</span><span>Preview</span><button id="next">Next</button></header>'+
    '<main><div id="title" contenteditable="true" style="min-height:30px" data-placeholder="Title"></div>'+
    '<div id="body" contenteditable="true" style="min-height:60px"><p data-placeholder="Start writing, or type @ to mention a creator"><br></p></div></main>'+
    '<aside><h2>Audience</h2><label><input type="radio" name="access" checked>Free access</label><button id="more">More options</button><div id="options" hidden><label><input type="radio" name="audience" checked>Everyone</label><label><input type="radio" name="audience">Free and paid members</label></div></aside>'+
    '<script>window.nextCount=0;window.publishCount=0;document.querySelector("#more").onclick=()=>document.querySelector("#options").hidden=false;document.querySelector("#title").oninput=e=>{e.target.removeAttribute("data-placeholder");'+(variant==='slug-autosave'?'history.replaceState({}, "", "/PackOne/posts/synthetic-diagnostic-123456789/edit");':variant==='wrong-slug-draft'?'history.replaceState({}, "", "/PackOne/posts/synthetic-diagnostic-987654321/edit");':variant==='wrong-slug-creator'?'history.replaceState({}, "", "/OtherCreator/posts/synthetic-diagnostic-123456789/edit");':'')+'};document.querySelector("#next").onclick=()=>{window.nextCount++;'+
    'document.querySelector("main").innerHTML="<h1></h1><article><p></p></article>";document.querySelector("h1").textContent='+JSON.stringify(draftTitle)+';document.querySelector("article p").textContent='+JSON.stringify(variant==='changed-content'?'Different article':text)+';document.querySelector("#next").outerHTML="<button id=publish>Publish</button>";document.querySelector("#publish").onclick=()=>window.publishCount++;'+
    ((readOnly)?(variant==='inactive-audience'?'document.querySelector("aside").setAttribute("aria-hidden","true");document.querySelector("aside").inert=true;':variant==='clipped-audience'?'document.querySelector("aside").style.cssText="position:absolute;left:200vw;top:0;width:200px";':'document.querySelector("aside").remove();')+
     (variant==='unknown-preview'?'':variant==='roleless-back'?'document.querySelector("header").insertAdjacentHTML("beforeend","<div tabindex=0><span><span>Back</span></span></div>");':'document.querySelector("header").insertAdjacentHTML("beforeend","<button>Back</button>");'):'')+
    (['active-preview','wrong-active-step','duplicate-active-step'].includes(variant)?'const steps=document.querySelectorAll("header span");steps[1].outerHTML="<button type=button'+(variant==='active-preview'?'':' aria-current=step')+'>Create</button>";steps[2].outerHTML="<button type=button'+(variant==='wrong-active-step'?'':' aria-current=step')+'>Preview</button>";':'')+
    (variant==='clipped-header'?'document.querySelector("header").style.cssText="position:absolute;left:200vw;top:0";':'')+
    (variant==='unrelated-step'?'document.querySelector("header").insertAdjacentHTML("beforeend","<button type=button aria-current=step>Unrelated step</button>");':'')+
    (variant==='next-remains'?'document.querySelector("header").insertAdjacentHTML("beforeend","<button style=position:absolute;left:200vw>Next</button>");':'')+
    (variant==='preview-restricted-summary'?'document.querySelector("main").insertAdjacentHTML("beforeend","<div>Paid members only</div>");':'')+
    (variant==='paywall'?'document.querySelector("main").insertAdjacentHTML("beforeend","<div data-testid=post-paywall>Locked</div>");':'')+
    (variant==='disabled-publish'?'document.querySelector("#publish").disabled=true;':'')+
    (variant==='wrong-draft'?'history.pushState({}, "", "/PackOne/posts/987654321/preview");':variant==='wrong-creator'?'history.pushState({}, "", "/OtherCreator/posts/123456789/preview");':variant==='slug-autosave'?'history.pushState({}, "", "/PackOne/posts/synthetic-diagnostic-123456789/edit");':'history.pushState({}, "", "/PackOne/posts/123456789/edit");')+
    (variant==='restricted'?'document.querySelectorAll("input[name=audience]")[1].checked=true;':'')+
    '};</script>';
   let editLoads=0;
   const saved=html.replace('data-placeholder="Title"></div>','data-placeholder="Title">'+draftTitle+'</div>')
    .replace('<p data-placeholder="Start writing, or type @ to mention a creator"><br></p>','<p>'+(variant==='persisted-drift'?'Different saved article':text)+'</p>');
   const persisted=variant==='persisted-restricted'?saved.replace('name="audience" checked>Everyone','name="audience">Everyone').replace('name="audience">Free and paid members','name="audience" checked>Free and paid members'):saved;
   await context.route('https://www.patreon.com/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/home')return route.fulfill({contentType:'text/html',body:'<nav><button id="create">Create</button><div id="menu" role="menu" hidden><a role="menuitem" href="/PackOne/posts/'+draftId+'/edit">Post</a></div></nav><script>document.querySelector("#create").onclick=()=>document.querySelector("#menu").hidden=false</script>'});
    assert.equal(route.request().frame().page(),page,'verification must not open a second editor tab');
    if(editLoads++){readbacks++;assert.equal(path,'/PackOne/posts/'+draftId+'/edit');return route.fulfill({contentType:'text/html',body:persisted});}
    return route.fulfill({contentType:'text/html',body:variant==='existing'?html.replace('data-placeholder="Title"></div>','data-placeholder="Title">Unrelated draft</div>'):html});
   });
   await page.goto('https://www.patreon.com/home');
   if(variant==='existing'){
    await assert.rejects(()=>openBlankNativePost({context,page},{timeout:1500,findTimeout:100}),/existing-draft/);
    assert.equal(await page.locator('#title').innerText(),'Unrelated draft');
    assert.equal(await page.evaluate(()=>window.nextCount),0);
   }else{
    const editor=await openBlankNativePost({context,page},{timeout:1500,findTimeout:100});
    assert.equal(editor.draftId,draftId);
    assert.equal(await page.evaluate(()=>window.nextCount),0,'recognition must never click Next');
    await editor.title.fill(draftTitle);
    assert.equal(await editor.title.innerText(),draftTitle,'pin survives disappearance of title placeholder');
    await editor.body.evaluate((e,text)=>{e.innerHTML='';const p=document.createElement('p');p.textContent=text;e.append(p);},text);
    await choosePublic(page);
    if(variant==='unsaved')await page.getByText('Saved',{exact:true}).evaluate(e=>e.textContent='Saving...');
    if(['same-draft','slug-autosave','no-audience-preview','active-preview','roleless-back','inactive-audience','clipped-audience','unknown-preview','clipped-header','unrelated-step'].includes(variant)){
     const publish=await prepareNativePublish(page,editor,draftTitle,pack,{timeout:900});
     assert.equal(await publish.innerText(),'Publish');
     assert.equal(await page.evaluate(()=>window.nextCount),1);
     assert.equal(readbacks,1,'persisted audience must be verified in the original tab before Next');
    }else{
     const reason={'wrong-active-step':'step-conflict','duplicate-active-step':'step-conflict','persisted-restricted':'saved-audience','persisted-drift':'saved-content','preview-restricted-summary':'restricted-summary','next-remains':'next-present','paywall':'paywall'}[variant];
     const expected=new RegExp('navigation-preview'+({'wrong-draft':'-draft','wrong-creator':'-draft','wrong-slug-draft':'-draft','wrong-slug-creator':'-draft','changed-content':'-content','restricted':'-audience','next-remains':'-audience','wrong-active-step':'-audience','duplicate-active-step':'-audience','persisted-restricted':'-audience','persisted-drift':'-audience','preview-restricted-summary':'-audience','paywall':'-audience','disabled-publish':'','unsaved':''})[variant]);
     await assert.rejects(()=>prepareNativePublish(page,editor,draftTitle,pack,{timeout:700}),error=>{
      assert.match(error.message,expected);
      if(reason)assert.equal(error.previewState,reason);
      return true;
     });
     assert.equal(await page.evaluate(()=>window.nextCount),['unsaved','wrong-slug-draft','wrong-slug-creator','persisted-restricted','persisted-drift'].includes(variant)?0:1);
    }
   }
   assert.equal(await page.evaluate(()=>window.publishCount),0,'preparation and diagnostic must never publish');
   assert.equal(context.pages().length,1,'no parallel editor tab');
   if(['persisted-restricted','persisted-drift'].includes(variant))assert.equal(readbacks,1);
   if(['preview-restricted-summary','wrong-active-step','duplicate-active-step','next-remains'].includes(variant))assert.equal(readbacks,1);
   await context.close();
  }
 }finally{await browser.close();}
});

test('nested Free access card reaches Everyone without guessing the visual radio state and restores the editor',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  await page.setContent('<aside><div id="main"><h2>Audience</h2><div><span>Free access</span><p>Let everyone access this post and discover your work</p><button id="more">More options</button></div><div><span>Paid access</span></div></div><section id="options" hidden><header><button id="back" aria-label="Back">←</button><h2>More options</h2></header><h3>Who can access this post</h3><div><input type="radio" name="who" id="everyone" style="display:none"><span id="pick">Everyone</span><span>Recommended</span><p>Reach new fans</p></div><label><input type="radio" name="who" id="restricted" checked>Free and paid members</label></section></aside><script>const main=document.querySelector("#main"),options=document.querySelector("#options");document.querySelector("#more").onclick=()=>{main.hidden=true;options.hidden=false};document.querySelector("#back").onclick=()=>{options.hidden=true;main.hidden=false};document.querySelector("#pick").onclick=()=>{document.querySelector("#everyone").checked=true};</script>');
  await assert.rejects(()=>assertPublicAudience(page),e=>e.nativeDiagnosticCode==='native-diagnostic-audience-selection');
  assert.equal(await page.locator('#restricted').isChecked(),true);
  await choosePublic(page);
  assert.equal(await page.locator('#everyone').isChecked(),true);
  assert.equal(await page.locator('#options').isVisible(),false);
  await assertPublicAudience(page);
  assert.equal(await page.locator('#options').isVisible(),false);
  // Explicitly non-semantic drawing is never proof of a checked radio.
  await page.locator('#everyone').evaluate(e=>e.remove());
  await assert.rejects(()=>assertPublicAudience(page),e=>e.nativeDiagnosticCode==='native-diagnostic-audience-everyone');
 }finally{await browser.close();}
});

test('owner audience screenshot layout verifies default Everyone, nested radio state, all three restricted rows and unlabeled Back',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  const options=[
   ['Everyone','Recommended','Reach new fans'],
   ['Free and paid members','','Showcase membership benefits'],
   ['Free members only','','Retain and target free members'],
   ['Free members and public visitors','','Keep hidden from paid members']
  ];
  const html='<aside><div id="main"><h2>Audience</h2><div><span>Free access</span><p>Let everyone access this post and discover your work</p><button id="more">More options</button></div><div><span>Paid access</span></div></div>'+
   '<section id="options" hidden><header><button id="back"><svg aria-hidden="true" width="20" height="20"><path d="M12 4L5 10L12 16" fill="none" stroke="black"/></svg></button><h2>More options</h2></header><h3>Who can access this post</h3>'+
   options.map(([title,badge,description],i)=>'<button class="option" data-index="'+i+'"><span role="radio" aria-hidden="true" aria-checked="'+String(i===0)+'"></span><span>'+title+'</span> '+(badge?'<span>'+badge+'</span> ':'')+'<span>'+description+'</span></button>').join('')+'</section></aside>'+
   '<script>const main=document.querySelector("#main"),options=document.querySelector("#options");window.choiceClicks=0;document.querySelector("#more").onclick=()=>{main.hidden=true;options.hidden=false};document.querySelector("#back").onclick=()=>{options.hidden=true;main.hidden=false};for(const row of document.querySelectorAll(".option"))row.onclick=()=>{window.choiceClicks++;for(const item of document.querySelectorAll(".option"))item.querySelector("[role=radio]").setAttribute("aria-checked",String(item===row))};</script>';
  await page.setContent(html);
  await choosePublic(page);
  assert.equal(await page.evaluate(()=>window.choiceClicks),0,'default selected Everyone need not be clicked');
  assert.equal(await page.locator('#options').isVisible(),false,'unlabeled Back returns to Create');
  for(const index of [1,2,3]){
   await page.locator('.option').evaluateAll((rows,index)=>rows.forEach((row,i)=>row.querySelector('[role=radio]').setAttribute('aria-checked',String(i===index))),index);
   await assert.rejects(()=>assertPublicAudience(page),e=>e.nativeDiagnosticCode==='native-diagnostic-audience-selection');
   assert.equal(await page.locator('.option').nth(index).locator('[role=radio]').getAttribute('aria-checked'),'true','read-only verification never changes restricted selection');
   await choosePublic(page);
   assert.equal(await page.locator('.option').first().locator('[role=radio]').getAttribute('aria-checked'),'true');
   assert.equal(await page.locator('#options').isVisible(),false);
  }
  // A conflicting explicit state is not accepted as proof of access.
  await page.locator('.option').first().evaluate(e=>e.setAttribute('aria-pressed','false'));
  await assert.rejects(()=>assertPublicAudience(page),e=>e.nativeDiagnosticCode==='native-diagnostic-audience-selection');
 }finally{await browser.close();}
});

test('inspected Patreon native Public radio is a sibling of the label; verify live checked state across all four rows',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  const options=[
   ['Public','Everyone','Recommended','Reach new fans'],
   ['fixture-members','Free and paid members','','Showcase membership benefits'],
   ['fixture-free','Free members only','','Retain and target free members'],
   ['fixture-visitors','Free members and public visitors','','Keep hidden from paid members']
  ];
  const html='<aside><div id="main"><h2>Audience</h2><div><span>Free access</span><p>Let everyone access this post and discover your work</p><button id="more">More options</button></div><div><span>Paid access</span></div></div>'+
   '<section id="options" hidden><header><button id="back"><svg aria-hidden="true" width="20" height="20"><path d="M12 4L5 10L12 16" fill="none" stroke="black"/></svg></button><h2>More options</h2></header><div><span>Who can access this post</span><div id="group">'+
   options.map(([value,title,badge,description],i)=>'<div class="fixture-row"><input type="radio" value="'+value+'" name="who"'+(i===0?' checked':'')+'><div role="button" tabindex="0"><span>'+title+'</span> '+(badge?'<span>'+badge+'</span> ':'')+'<div>'+description+'</div></div></div>').join('')+'</div></div></section></aside>'+
   '<script>const main=document.querySelector("#main"),options=document.querySelector("#options");window.publicClicks=0;window.labelClicks=0;window.backClicks=0;document.querySelector("#more").onclick=()=>{main.hidden=true;options.hidden=false};document.querySelector("#back").onclick=()=>{window.backClicks++;throw Error("Back is not required")};document.querySelector("[value=Public]").onclick=()=>window.publicClicks++;for(const row of document.querySelectorAll(".fixture-row"))row.querySelector("[role=button]").onclick=()=>{window.labelClicks++;row.querySelector("input").checked=true};</script>';
  await page.setContent(html);
  const publicInput=page.locator('input[value=Public]');
  await choosePublic(page);
  assert.equal(await page.evaluate(()=>window.publicClicks+window.labelClicks),0,'already checked, do not click');
  assert.equal(await page.locator('#options').isVisible(),true,'keep verified audience sidebar open');
  for(const i of [1,2,3]){
   // The initial markup retains checked, even after the live radio state
   // has changed. Read .checked, not getAttribute("checked").
   await page.locator('#group input').nth(i).evaluate(e=>e.checked=true);
   assert.equal(await publicInput.getAttribute('checked'),'');
   assert.equal(await publicInput.isChecked(),false);
   await assert.rejects(()=>assertPublicAudience(page),e=>e.nativeDiagnosticCode==='native-diagnostic-audience-selection');
   assert.equal(await page.locator('#group input').nth(i).isChecked(),true);
   await choosePublic(page);
   assert.equal(await publicInput.isChecked(),true);
   assert.equal(await page.locator('#options').isVisible(),true,'keep verified audience sidebar open');
  }
  assert.equal(await page.evaluate(()=>window.publicClicks),3,'click native input once per required change');
  assert.equal(await page.evaluate(()=>window.labelClicks),0,'never mistake sibling text button for selected radio');
  assert.equal(await page.evaluate(()=>window.backClicks),0,'no redundant return navigation');
  // A malformed group or mismatched value/label must not fall back to a
  // generic accessible label or a visual checked marker.
  await page.locator('.fixture-row').first().locator('span').first().evaluate(e=>e.textContent='Free members only');
  await assert.rejects(()=>assertPublicAudience(page),e=>e.nativeDiagnosticCode==='native-diagnostic-audience-selection');
 }finally{await browser.close();}
});

test('observed Patreon sidebar stays open while the same saved draft advances to Preview',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const context=await browser.newContext(),page=await context.newPage();
  const draftId='123456789',draftTitle='Synthetic diagnostic only',text='Synthetic article paragraph';
  const manifest=[{type:'p',sha256:nativeHash(text)}];
  const pack={text_manifest:manifest,media_manifest:[],body_sha256:nativeHash(manifest),manifest_sha256:nativeHash([])};
  const options=[['Public','Everyone'],['fixture-members','Free and paid members'],['fixture-free','Free members only'],['fixture-visitors','Free members and public visitors']];
  const html='<header><span>Saved</span><span>Create</span><span>Preview</span><button id="next">Next</button></header>'+
   '<main><div id="title" contenteditable="true" style="min-height:30px" data-placeholder="Title"></div>'+
   '<div id="body" contenteditable="true" style="min-height:60px"><p data-placeholder="Start writing, or type @ to mention a creator"><br></p></div></main>'+
   '<aside><div id="access"><h2>Audience</h2><button id="more">More options</button></div>'+
   '<section id="options" hidden><header><button id="sidebar-back">Back</button><h2>More options</h2></header><div><span>Who can access this post</span><div id="group">'+
   options.map(([value,title],i)=>'<div><input type="radio" value="'+value+'" name="who"'+(i===0?' checked':'')+'><div role="button" tabindex="0"><span>'+title+'</span></div></div>').join('')+
   '</div></div></section></aside>'+
   '<script>window.backClicks=0;window.nextCount=0;window.publishCount=0;document.querySelector("#more").onclick=()=>{document.querySelector("#access").hidden=true;document.querySelector("#options").hidden=false};document.querySelector("#sidebar-back").onclick=()=>{window.backClicks++;throw Error("Back is not required")};document.querySelector("#next").onclick=()=>{window.nextCount++;if(document.querySelector("#options").hidden||!document.querySelector("[value=Public]").checked)throw Error("Expected open verified audience");document.querySelector("main").innerHTML="<h1></h1><article><p></p></article>";document.querySelector("h1").textContent='+JSON.stringify(draftTitle)+';document.querySelector("article p").textContent='+JSON.stringify(text)+';document.querySelector("aside").remove();document.querySelector("#next").outerHTML="<button>Back</button><button id=publish>Publish</button>";document.querySelector("#publish").onclick=()=>window.publishCount++};</script>';
  let readbacks=0,editLoads=0;
  const saved=html.replace('data-placeholder="Title"></div>','data-placeholder="Title">'+draftTitle+'</div>').replace('<p data-placeholder="Start writing, or type @ to mention a creator"><br></p>','<p>'+text+'</p>');
  await context.route('https://www.patreon.com/**',route=>{
   assert.equal(route.request().frame().page(),page,'same-tab persisted readback');
   if(new URL(route.request().url()).pathname!=='/home'&&editLoads++){readbacks++;return route.fulfill({contentType:'text/html',body:saved});}
   return route.fulfill({contentType:'text/html',body:new URL(route.request().url()).pathname==='/home'?'<nav><button id="create">Create</button><div role="menu" id="menu" hidden><a role="menuitem" href="/PackOne/posts/'+draftId+'/edit">Post</a></div></nav><script>document.querySelector("#create").onclick=()=>document.querySelector("#menu").hidden=false</script>':html});
  });
  await page.goto('https://www.patreon.com/home');
  const editor=await openBlankNativePost({context,page},{timeout:2000,findTimeout:100});
  await choosePublic(page);
  assert.equal(await page.locator('#options').isVisible(),true);
  await editor.title.fill(draftTitle);
  await editor.body.evaluate((e,t)=>{e.innerHTML='';const p=document.createElement('p');p.textContent=t;e.append(p);},text);
  await assertPublicAudience(page);
  const publish=await prepareNativePublish(page,editor,draftTitle,pack,{timeout:1200});
  assert.equal(await publish.innerText(),'Publish');
  assert.equal(readbacks,1);
  assert.deepEqual(await page.evaluate(()=>({back:window.backClicks,next:window.nextCount,publish:window.publishCount})),{back:0,next:1,publish:0});
  assert.equal(page.url(),'https://www.patreon.com/PackOne/posts/'+draftId+'/edit');
  await context.close();
 }finally{await browser.close();}
});

test('owner inline Basics menu selects PNG in Upload image dialog and confirms once, never top-level Image',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/f2QAAAAASUVORK5CYII=','base64');
  for(const variant of ['success','hidden-file-input','missing-confirm','ambiguous-menu','deep-menu','preexisting-image-only']){
   const page=await browser.newPage();
   const html='<style>#body{margin-left:70px;width:500px}#add{position:absolute;width:28px;height:28px;left:35px}#menu{position:absolute;left:75px;top:130px;background:white;border:1px solid black}#upload{position:fixed;top:200px;left:200px;background:white;border:1px solid black;padding:16px}</style>'+
    '<button id="topimage">Image</button><button id="globalconfirm">Confirm</button><div id="body" contenteditable="true"><p>Before</p><p>P1-marker-1</p><p>After</p></div><button id="add"><svg width="12" height="12" aria-hidden="true"><path d="M6 0V12M0 6H12"/></svg></button>'+
    '<div id="menu" hidden><div'+(variant==='deep-menu'?' style="display:contents"':'')+'>Basics</div>'+(variant==='deep-menu'?'<div>'.repeat(12):'')+'<div role="button" id="image" tabindex="0"><span>Image</span></div>'+(variant==='deep-menu'?'</div>'.repeat(12):'')+'<div>Paywall</div><div>Video</div><div>Audio</div><div>Others</div><div>Button</div><div>Divider</div><div>Attachments</div>'+(variant==='ambiguous-menu'?'<div role="button">Image</div>':'')+(variant==='deep-menu'?'<div style="position:absolute;left:180px;top:20px;width:160px">Paid access starts here</div>':'')+'</div>'+
    '<div id="upload" role="dialog" hidden><h2>Upload image</h2><div>Any image file up to 2GB</div><button id="select">Select image file</button><input type="file" id="file" accept="image/png" hidden><input placeholder="Type or paste image URL"><button>Cancel</button>'+(variant==='missing-confirm'?'':'<button id="confirm" disabled>Confirm</button>')+'</div>'+
    '<script>window.wrong=0;window.confirmClicks=0;window.selectClicks=0;window.plusClicks=0;document.querySelector("#topimage").onclick=()=>window.wrong++;document.querySelector("#globalconfirm").onclick=()=>window.wrong++;const p=document.querySelector("#body p:nth-child(2)"),add=document.querySelector("#add"),menu=document.querySelector("#menu"),upload=document.querySelector("#upload"),file=document.querySelector("#file"),confirm=document.querySelector("#confirm");add.style.top=(p.getBoundingClientRect().top+p.getBoundingClientRect().height/2-14)+"px";add.onclick=()=>{window.plusClicks++;'+(variant==='preexisting-image-only'?'':'menu.hidden=false;')+'};document.querySelector("#image").onclick=()=>{menu.hidden=true;upload.hidden=false};document.querySelector("#select").onclick=()=>{window.selectClicks++;'+(variant==='hidden-file-input'?'':'file.click();')+'};file.onchange=()=>{if(confirm)setTimeout(()=>confirm.disabled=false,20)};if(confirm)confirm.onclick=()=>{window.confirmClicks++;const target=[...document.querySelectorAll("#body p")].find(p=>!p.innerText.trim());const img=document.createElement("img");img.src=URL.createObjectURL(file.files[0]);target.replaceWith(img);upload.hidden=true};</script>';
   await page.setContent(html);
   const body=page.locator('#body'),media={id:'fixture',png};
   const options={timeout:600,chooserTimeout:300,insertTimeout:1000};
   if(['success','hidden-file-input','deep-menu'].includes(variant)){
    await uploadInlineImage(page,body,'P1-marker-1',media,options);
    assert.deepEqual(await body.evaluate(e=>[...e.children].map(c=>c.tagName)),['P','IMG','P']);
    assert.equal(await page.locator('#file').evaluate(e=>e.files[0].name),'fixture.png');
    assert.equal(await page.locator('#upload').isVisible(),false);
    assert.deepEqual(await page.evaluate(()=>({wrong:window.wrong,confirm:window.confirmClicks,select:window.selectClicks,plus:window.plusClicks})),{wrong:0,confirm:1,select:1,plus:1});
   }else{
    await assert.rejects(()=>uploadInlineImage(page,body,'P1-marker-1',media,options),e=>e.nativeDiagnosticCode===(variant==='missing-confirm'?'native-diagnostic-inline-dialog':'native-diagnostic-inline-menu'));
    assert.equal(await body.locator('img').count(),0);
    assert.equal(await page.evaluate(()=>window.wrong+window.confirmClicks),0);
   }
   await page.close();
  }
  for(const stage of ['marker','plus','menu','dialog','file','confirm','inserted','alt']){
   const code='native-diagnostic-inline-'+stage;
   assert.equal(nativeNavigationDiagnosticCode(code),code);
   assert.equal(nativeNavigationDiagnosticCode(code+'-private-data'),null);
  }
 }finally{await browser.close();}
});

test('inspected Remirror aria-hidden insertion div follows active blank line; no generic or wrong-line click',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/f2QAAAAASUVORK5CYII=','base64');
  for(const variant of ['success','wrapped','native-caret','hover-reflow','wrong-line','duplicate','outside-wrapper']){
   const page=await browser.newPage({viewport:{width:900,height:620}});
   const insertion='<div data-tag="remirror-floating-insertion-button" aria-hidden="true" style="--insertion-top: 0px; --insertion-height: 22px"></div>';
   const html='<style>#wrap{position:relative;margin:25px 0 0 100px;width:500px}#body p{height:24px;line-height:24px;margin:8px 0}#body{outline:none} [data-tag=remirror-floating-insertion-button]{position:absolute;left:-40px;top:0;transform:translateY(var(--insertion-top));width:24px;height:var(--insertion-height);opacity:0;cursor:pointer}#wrap:hover [data-tag=remirror-floating-insertion-button]{opacity:1}[data-tag=remirror-floating-insertion-button]::after{content:"+"}#menu,#upload{position:fixed;top:50px;left:420px;background:white;padding:12px;border:1px solid black;z-index:10}</style>'+
    '<button id="decoy" aria-label="Add media">+</button><button id="topimage">Image</button>'+
    '<div id="wrap" data-tag="text-editor-remirror-wrapper"><div id="body" contenteditable="true"><p>Before</p><p>P1-marker-1</p><p>Middle</p>'+(variant==='wrapped'?'<p id="wrapped-marker" style="width:60px;overflow-wrap:anywhere;height:auto;min-height:24px"><span>P1-marker-</span><span>2</span></p>':'<p>P1-marker-2</p>')+'<p>After</p></div>'+
    (variant==='outside-wrapper'?'':insertion)+(variant==='duplicate'?insertion:'')+'</div>'+(variant==='outside-wrapper'?insertion:'')+
    '<div id="menu" hidden><div>Basics</div><div role="button" tabindex="0" id="image"><span>Image</span></div><div>Paywall</div><div>Video</div><div>Audio</div><div>Others</div><div>Button</div><div>Divider</div><div>Attachments</div></div>'+
    '<div id="upload" role="dialog" hidden><h2>Upload image</h2><button id="select">Select image file</button><input id="file" type="file" accept="image/png" hidden><input placeholder="Type or paste image URL"><button>Cancel</button><button id="confirm" disabled>Confirm</button></div>'+
    '<script>window.wrong=0;window.plusClicks=0;window.confirmClicks=0;const wrap=document.querySelector("#wrap"),body=document.querySelector("#body"),menu=document.querySelector("#menu"),upload=document.querySelector("#upload"),file=document.querySelector("#file"),confirm=document.querySelector("#confirm");let target=null,programmaticCaret=false;'+(variant==='native-caret'?'const add=Selection.prototype.addRange;Selection.prototype.addRange=function(r){if(r.collapsed)programmaticCaret=true;return add.call(this,r)};document.addEventListener("pointerdown",()=>programmaticCaret=false,true);document.addEventListener("keydown",()=>programmaticCaret=false,true);':'')+'document.querySelector("#decoy").onclick=()=>window.wrong++;document.querySelector("#topimage").onclick=()=>window.wrong++;function locate(){const n=getSelection().anchorNode,p=(n?.nodeType===1?n:n?.parentElement)?.closest("p");if(!p||!body.contains(p)||p.innerText.trim())return;target=p;for(const button of wrap.querySelectorAll("[data-tag=remirror-floating-insertion-button]")){button.style.display=programmaticCaret?"none":"";button.style.setProperty("--insertion-top",(p.getBoundingClientRect().top-wrap.getBoundingClientRect().top'+(variant==='wrong-line'?'+80':'')+')+"px");button.style.setProperty("--insertion-height",p.getBoundingClientRect().height+"px")}}document.addEventListener("selectionchange",locate);wrap.addEventListener("mousemove",locate);'+(variant==='hover-reflow'?'let interrupted=false;wrap.addEventListener("mousemove",e=>{if(!interrupted&&target&&target.innerText.trim()===""&&e.target.closest("[data-tag=remirror-floating-insertion-button]")){interrupted=true;window.reflowed=true;getSelection().removeAllRanges()}});':'')+'for(const button of document.querySelectorAll("[data-tag=remirror-floating-insertion-button]"))button.onclick=()=>{window.plusClicks++;menu.hidden=false};document.querySelector("#image").onclick=()=>{menu.hidden=true;upload.hidden=false;confirm.disabled=true;file.value=""};document.querySelector("#select").onclick=()=>file.click();file.onchange=()=>{confirm.disabled=false};confirm.onclick=()=>{window.confirmClicks++;const img=document.createElement("img");img.src=URL.createObjectURL(file.files[0]);'+(variant==='wrapped'?'if(window.confirmClicks===1){img.style.height="1050px";img.style.width="80px";}':'')+'target.replaceWith(img);upload.hidden=true};</script>';
   await page.setContent(html);
   const body=page.locator('#body'),options={timeout:700,chooserTimeout:250,insertTimeout:1200};
   if(['success','wrapped','native-caret','hover-reflow'].includes(variant)){
    if(variant==='wrapped')assert.equal(await page.locator('#wrapped-marker').evaluate(e=>e.getBoundingClientRect().height>24),true);
    for(const i of [1,2])await uploadInlineImage(page,body,'P1-marker-'+i,{id:'fixture-'+i,png},options);
    assert.deepEqual(await body.evaluate(e=>[...e.children].map(c=>c.tagName)),['P','IMG','P','IMG','P']);
    assert.deepEqual(await page.evaluate(()=>({wrong:window.wrong,plus:window.plusClicks,confirm:window.confirmClicks})),{wrong:0,plus:2,confirm:2});
    if(variant==='hover-reflow')assert.equal(await page.evaluate(()=>window.reflowed),true);
   }else{
    await assert.rejects(()=>uploadInlineImage(page,body,'P1-marker-1',{id:'fixture',png},options),e=>e.nativeDiagnosticCode==='native-diagnostic-inline-plus');
    assert.equal(await body.locator('img').count(),0);
    assert.equal(await page.evaluate(()=>window.wrong+window.plusClicks+window.confirmClicks),0);
   }
   await page.close();
  }
 }finally{await browser.close();}
});

test('inline marker lookup rejects ambiguity and never deletes neighboring text',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  const body=page.locator('#body'),media={id:'fixture',png:Buffer.from('unused')};
  for(const [html,state] of [
   ['<p>Before</p><p>After</p>','lookup-missing'],
   ['<p>P1-marker-1</p><p>P1-marker-1</p>','lookup-ambiguous'],
   ['<p><a href="https://example.invalid">P1-marker-1</a></p>','lookup-unsafe']
  ]){
   await page.setContent('<div id="body" contenteditable="true">'+html+'</div><button aria-label="Add media" onclick="window.clicked=true">+</button>');
   const original=await body.innerHTML();
   await assert.rejects(()=>uploadInlineImage(page,body,'P1-marker-1',media,{timeout:150}),e=>e.nativeDiagnosticCode==='native-diagnostic-inline-marker'&&e.markerState===state);
   assert.equal(await body.innerHTML(),original);
   assert.equal(await page.evaluate(()=>window.clicked),undefined);
  }
 }finally{await browser.close();}
});

test('clear verification tolerates harmless paragraph normalization but rejects altered content and ambiguous gaps',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/f2QAAAAASUVORK5CYII=','base64');
  for(const variant of ['spacer','delete-retry','changed-text','ambiguous','missing']){
   await page.setContent('<div id="body" contenteditable="true" style="width:600px"><p>Before</p><h3>Section</h3><p id="marker">P1-marker-1</p><p>After</p></div><button aria-label="Add media" id="add">+</button><button id="image" hidden>Image</button><input id="file" type="file" accept="image/png" hidden><style>#body p{min-height:20px}</style>');
   await page.evaluate(variant=>{
    const body=document.querySelector('#body'),marker=document.querySelector('#marker');
    window.plusClicks=0;window.blockedBackspace=0;
    body.addEventListener('beforeinput',e=>{if(variant==='delete-retry'&&e.inputType==='deleteContentBackward'){e.preventDefault();window.blockedBackspace++}});
    body.addEventListener('input',()=>{
     if(marker.innerText.trim())return;
     if(variant==='spacer'){const p=document.createElement('p');p.innerHTML='<br>';body.prepend(p);}
     if(variant==='changed-text')body.querySelector('h3').textContent='Changed heading';
     if(variant==='ambiguous'){const p=document.createElement('p');p.innerHTML='<br>';marker.after(p);}
     if(variant==='missing')marker.remove();
    },{once:true});
    document.querySelector('#add').onclick=()=>{window.plusClicks++;document.querySelector('#image').hidden=false};
    document.querySelector('#image').onclick=()=>document.querySelector('#file').click();
    document.querySelector('#file').onchange=e=>{const img=document.createElement('img');img.src=URL.createObjectURL(e.target.files[0]);marker.replaceWith(img)};
   },variant);
   const body=page.locator('#body'),media={id:'fixture',png},options={timeout:450,chooserTimeout:250,insertTimeout:1000};
   if(['spacer','delete-retry'].includes(variant)){
    await uploadInlineImage(page,body,'P1-marker-1',media,options);
    assert.equal(await body.locator('img').count(),1);
    assert.equal(await page.evaluate(()=>window.plusClicks),1);
    if(variant==='delete-retry')assert.equal(await page.evaluate(()=>window.blockedBackspace),1);
    assert.equal(await body.locator('h3').innerText(),'Section');
   }else{
    const reason={'changed-text':'content-changed',ambiguous:'slot-ambiguous',missing:'slot-missing'}[variant];
    await assert.rejects(()=>uploadInlineImage(page,body,'P1-marker-1',media,options),e=>e.nativeDiagnosticCode==='native-diagnostic-inline-marker'&&e.markerState==='clear'&&e.clearState===reason);
    assert.equal(await page.evaluate(()=>window.plusClicks),0);
    assert.equal(await body.locator('img').count(),0);
   }
  }
 }finally{await browser.close();}
});

test('synthetic draft resume checks exact article progress, recovers only a unique cleared marker and rejects drift',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  const source=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=960;c.height=480;return c.toDataURL('image/png')});
  const markers=new Map([['first','P1-fixture-1'],['second','P1-fixture-2']]);
  const text=[{type:'p',sha256:nativeHash('Before')},{type:'image',id:'first',alt_sha256:nativeHash('first')},{type:'p',sha256:nativeHash('Middle')},{type:'image',id:'second',alt_sha256:nativeHash('second')},{type:'p',sha256:nativeHash('After')}];
  const media=[{id:'first',width:960,height:480,bytes:200,sha256:nativeHash('first')},{id:'second',width:960,height:480,bytes:200,sha256:nativeHash('second')}];
  const pack={text_manifest:text,media_manifest:media,body_sha256:nativeHash(text),manifest_sha256:nativeHash(media)};
  const body=page.locator('#body'),img='<img src="'+source+'" style="width:320px;height:160px">';
  const set=html=>page.setContent('<div id="body" contenteditable="true" style="width:600px"><style>p{min-height:20px}</style><p>Before</p>'+html+'<p>After</p></div>',{waitUntil:'load'});
  await set('<p>P1-fixture-1</p><p>Middle</p><p>P1-fixture-2</p>');
  assert.deepEqual(await inspectDiagnosticProgress(body,pack,markers),{count:0,blank:null});
  await set(img+'<p>Middle</p><p>P1-fixture-2</p>');
  assert.deepEqual(await inspectDiagnosticProgress(body,pack,markers),{count:1,blank:null});
  await set(img+'<p>Middle</p><p><br></p>');
  const recovered=await inspectDiagnosticProgress(body,pack,markers);
  assert.equal(recovered.count,1);
  assert.equal((await recovered.blank.innerText()).trim(),'');
  // A noneditable image-wrapper paragraph and an unrelated spacer must
  // not masquerade as the recovered insertion line.
  await set('<p><br></p><figure contenteditable="false"><p>'+img+'</p></figure><p>Middle</p><p><br></p>');
  const wrapped=await inspectDiagnosticProgress(body,pack,markers);
  assert.equal(wrapped.count,1);
  assert.equal(await wrapped.blank.evaluate(p=>p.isContentEditable&&!p.querySelector('img')),true);
  await set(img+'<p>Middle</p>'+img);
  assert.deepEqual(await inspectDiagnosticProgress(body,pack,markers),{count:2,blank:null});
  for(const html of [
   img+'<p>Middle</p><p><br></p><p><br></p>',
   img+'<p>Changed text</p><p>P1-fixture-2</p>',
   '<p>P1-fixture-1</p><p>Middle</p>'+img,
   img+'<p>Middle</p><p>Not our marker</p>',
   img+'<p>Middle</p><p>P1-fixture-2</p><div data-type="paywallBreakpoint"></div>'
  ]){
   await set(html);
   await assert.rejects(()=>inspectDiagnosticProgress(body,pack,markers),e=>e.nativeDiagnosticCode==='native-diagnostic-navigation-existing-draft');
  }
 }finally{await browser.close();}
});

test('complete seven-image diagnostic survives paragraph normalization and resumes at the second image without a second draft or Publish',async()=>{
 const browser=await chromium.launch({headless:true}),local=await mkdtemp(join(tmpdir(),'packone-resume-browser-'));
 try{
  const context=await browser.newContext({viewport:{width:1100,height:900}}),page=await context.newPage();
  let draftId='123456789';const origin='https://www.patreon.com',env={LOCALAPPDATA:local};
  const blocks=[{type:'p',text:'Synthetic before'}];
  for(let i=1;i<=7;i++)blocks.push({type:'h3',text:'Synthetic section '+i},{type:'p',text:'Synthetic row '+i},{type:'image',id:'fixture-'+i,alt:'Fixture '+i});
  blocks.push({type:'p',text:'Synthetic after'});
  const editorial={title:'Unused synthetic title',blocks,media:blocks.filter(b=>b.type==='image').map(({id,alt})=>({id,alt}))};
  const media=[];
  for(const [i,m] of editorial.media.entries()){
   const source=await page.evaluate(i=>{const c=document.createElement('canvas');c.width=960;c.height=480;const ctx=c.getContext('2d');ctx.fillStyle=i?'blue':'red';ctx.fillRect(0,0,960,480);return c.toDataURL('image/png').split(',')[1]},i);
   media.push({...m,width:960,height:480,png:Buffer.from(source,'base64')});
  }
  const text=blocks.map(b=>b.type==='image'?{type:'image',id:b.id,alt_sha256:nativeHash(b.alt)}:{type:b.type,sha256:nativeHash(b.text)});
  const manifest=media.map(m=>({id:m.id,width:m.width,height:m.height,bytes:m.png.length,sha256:nativeHash(m.png)}));
  const pack={text_manifest:text,media_manifest:manifest,body_sha256:nativeHash(text),manifest_sha256:nativeHash(manifest)};
  let newDrafts=0,readbacks=0,restrictProbe=false,verifyingSaved=false;
  const html='<style>body{font:16px sans-serif}#wrap{position:relative;margin:25px 0 0 100px;width:540px}#body p{min-height:24px;line-height:24px;margin:8px 0}#body img{display:block;width:320px;height:160px}#body{outline:none} [data-tag=remirror-floating-insertion-button]{position:absolute;left:-40px;top:0;transform:translateY(var(--insertion-top));width:24px;height:var(--insertion-height);opacity:0;cursor:pointer}#wrap:hover [data-tag=remirror-floating-insertion-button]{opacity:1}[data-tag=remirror-floating-insertion-button]::after{content:"+"}#menu,#upload{position:fixed;top:60px;left:700px;background:white;padding:12px;border:1px solid black;z-index:10}</style>'+
   '<header><span>Saved</span><span>Create</span><span>Preview</span><button id="next">Next</button></header>'+
   '<main><textarea data-testid="post-title" aria-label="Title"></textarea><div id="wrap" data-tag="text-editor-remirror-wrapper"><div id="body" class="ProseMirror" contenteditable="true"><p><br></p></div><div data-tag="remirror-floating-insertion-button" aria-hidden="true" style="--insertion-top:0px;--insertion-height:24px"></div></div></main>'+
   '<aside><label><input type="radio" name="audience" checked>Everyone</label><label><input type="radio" name="audience">Free and paid members</label></aside>'+
   '<button id="topimage">Image</button><div id="menu" hidden><div>Basics</div><div role="button" tabindex="0" id="image"><span>Image</span></div><div>Paywall</div><div>Video</div><div>Audio</div><div>Others</div><div>Button</div><div>Divider</div><div>Attachments</div></div>'+
   '<div id="upload" role="dialog" hidden><h2>Upload image</h2><button id="select">Select image file</button><input id="file" type="file" accept="image/png" hidden><input placeholder="Type or paste image URL"><button>Cancel</button><button id="confirm" disabled>Confirm</button></div>'+
   '<script>const body=document.querySelector("#body"),title=document.querySelector("textarea"),wrap=document.querySelector("#wrap"),plus=wrap.querySelector("[data-tag=remirror-floating-insertion-button]"),menu=document.querySelector("#menu"),upload=document.querySelector("#upload"),file=document.querySelector("#file"),confirm=document.querySelector("#confirm");let target=null,blockSecond=false,programmaticCaret=false;const add=Selection.prototype.addRange;Selection.prototype.addRange=function(r){if(r.collapsed)programmaticCaret=true;return add.call(this,r)};document.addEventListener("pointerdown",()=>programmaticCaret=false,true);document.addEventListener("keydown",()=>programmaticCaret=false,true);body.innerHTML=localStorage.getItem("fixture-body")||"<p><br></p>";title.value=localStorage.getItem("fixture-title")||"";const save=()=>{localStorage.setItem("fixture-body",body.innerHTML);localStorage.setItem("fixture-title",title.value)};title.oninput=save;body.oninput=()=>{if(body.querySelectorAll("img").length>0){const spacer=body.querySelector("[data-fixture-spacer]");if(spacer)spacer.remove();else{const p=document.createElement("p");p.setAttribute("data-fixture-spacer","yes");p.innerHTML="<br>";body.prepend(p)}window.fixtureNormalized=(window.fixtureNormalized||0)+1}save()};body.onpaste=e=>{e.preventDefault();body.innerHTML=e.clipboardData.getData("text/html");save()};function locate(){const n=getSelection().anchorNode,p=(n?.nodeType===1?n:n?.parentElement)?.closest("p");if(!p||!body.contains(p)||p.innerText.trim())return;target=p;plus.style.setProperty("--insertion-top",(p.getBoundingClientRect().top-wrap.getBoundingClientRect().top)+"px");plus.style.setProperty("--insertion-height",p.getBoundingClientRect().height+"px");plus.style.display=blockSecond||programmaticCaret?"none":""}document.addEventListener("selectionchange",locate);wrap.addEventListener("mousemove",locate);plus.onclick=()=>{menu.hidden=false};document.querySelector("#topimage").onclick=()=>{localStorage.setItem("fixture-wrong","yes")};document.querySelector("#image").onclick=()=>{menu.hidden=true;upload.hidden=false;confirm.disabled=true;file.value=""};document.querySelector("#select").onclick=()=>file.click();file.onchange=()=>{confirm.disabled=false};confirm.onclick=()=>{const reader=new FileReader();reader.onload=()=>{const img=document.createElement("img");img.src=reader.result;img.style.width="320px";img.style.height="160px";if(!body.querySelector("img")){const figure=document.createElement("figure"),p=document.createElement("p");figure.contentEditable="false";p.append(img);figure.append(p);target.replaceWith(figure)}else target.replaceWith(img);upload.hidden=true;save();if(!localStorage.getItem("fixture-interrupted")){localStorage.setItem("fixture-interrupted","yes");blockSecond=true;plus.style.display="none"}};reader.readAsDataURL(file.files[0])};document.querySelector("#next").onclick=()=>{localStorage.setItem("fixture-next","yes");const article=document.createElement("article");article.innerHTML=body.innerHTML;const h=document.createElement("h1");h.textContent=title.value;document.querySelector("main").replaceChildren(h,article);document.querySelector("aside").remove();document.querySelector("#next").outerHTML="<button>Back</button><button id=publish>Publish</button>";document.querySelector("#publish").onclick=()=>localStorage.setItem("fixture-published","yes")};</script>';
  await context.route('https://www.patreon.com/**',route=>{
   const p=new URL(route.request().url()).pathname;
   assert.equal(route.request().frame().page(),page,'no concurrent creator settings or draft tabs');
   if(p==='/edit/about'){
    verifyingSaved=/\/PackOne\/posts\/\d+\/edit/i.test(page.url());
    return route.fulfill({contentType:'text/html',body:'<label>Patreon URL<input value="PackOne"></label>'});
   }
   if(p==='/home')return route.fulfill({contentType:'text/html',body:'<nav><button id="create">Create</button></nav><script>document.querySelector("#create").onclick=()=>localStorage.setItem("fixture-stalled-menu","yes")</script>'});
   if(p==='/posts/new')return route.fulfill({contentType:'text/html',body:'<script>location.replace("/PackOne/posts/'+draftId+'/edit?fixture=create")</script>'});
   if(new URL(route.request().url()).searchParams.get('fixture')==='create')newDrafts++;
   else if(verifyingSaved){
    verifyingSaved=false;readbacks++;
    if(restrictProbe)return route.fulfill({contentType:'text/html',body:html.replace('name="audience" checked>Everyone','name="audience">Everyone').replace('name="audience">Free and paid members','name="audience" checked>Free and paid members')});
   }
   return route.fulfill({contentType:'text/html',body:html});
  });
  await page.goto(origin+'/home');
  const opts={session:{context,page},editorial,media,pack,diagnostic:true,diagnosticEnv:env};
  await assert.rejects(()=>publishNativeInEditor(opts),asyncError=>{
   assert.equal(asyncError.nativeDiagnosticCode,'native-diagnostic-inline-plus','expected interruption after article manifest preflight');
   return true;
  });
  assert.equal(newDrafts,1);
  const checkpoint=JSON.parse(await readFile(join(local,'PackOnePublisher','native-diagnostic-checkpoint.json'),'utf8'));
  assert.equal(checkpoint.draftId,draftId);
  const report=JSON.parse(await readFile(join(local,'PackOnePublisher','native-diagnostic-report.json'),'utf8'));
  assert.equal(report.code,'native-diagnostic-inline-plus');assert.equal(report.mediaIndex,2);
  assert.equal(report.plusState,'hidden');
  assert.doesNotMatch(JSON.stringify(report),/123456789|Synthetic before|fixture-title|https:\/\//);
  assert.equal(await page.locator('#body img').count(),1);
  assert.equal(await page.evaluate(()=>window.fixtureNormalized>0),true,'normalization changed the raw paragraph count when clearing the second marker');
  restrictProbe=true;
  await page.goto(origin+'/home');
  await assert.rejects(()=>publishNativeInEditor(opts),error=>error.nativeDiagnosticCode==='native-diagnostic-navigation-preview-audience');
  const failedConfirmation=JSON.parse(await readFile(join(local,'PackOnePublisher','native-diagnostic-report.json'),'utf8'));
  assert.equal(failedConfirmation.stage,'confirmation');
  assert.equal(failedConfirmation.previewState,'saved-audience');
  assert.equal(failedConfirmation.mediaIndex,7,'resumed draft reports all completed images even without new uploads');
  assert.equal(await page.locator('#body img').count(),7);
  assert.equal(newDrafts,1);
  assert.equal(readbacks,1);
  restrictProbe=false;
  await page.goto(origin+'/home');
  assert.deepEqual(await publishNativeInEditor(opts),{diagnosticVerified:true});
  assert.equal(newDrafts,1,'each diagnostic reopens its original draft');
  assert.equal(readbacks,2,'each attempt independently verifies saved audience exactly once without another tab');
  assert.equal(context.pages().length,1);
  assert.equal(await page.locator('article img').count(),7);
  assert.equal(await page.getByRole('button',{name:'Publish',exact:true}).isEnabled(),true);
  assert.equal(await page.evaluate(()=>localStorage.getItem('fixture-published')),null);
  assert.equal(await page.evaluate(()=>localStorage.getItem('fixture-wrong')),null);
  await page.evaluate(()=>{localStorage.clear();localStorage.setItem('fixture-interrupted','yes')});
  draftId='123456790';
  const finalBlocks=blocks.slice(0,-1);
  const finalText=text.slice(0,-1),finalPack={...pack,text_manifest:finalText,body_sha256:nativeHash(finalText)};
  await page.goto(origin+'/home');
  const registered=[];
  const actual=await publishNativeInEditor({session:{context,page},editorial:{...editorial,title:'Owner review fixture',blocks:finalBlocks},media,pack:finalPack,draftOnly:true,diagnosticEnv:env,onDraftOpened:async id=>registered.push(id)});
  assert.deepEqual(actual,{draftSaved:true,draftId});
  assert.deepEqual(registered,[draftId]);
  assert.equal(newDrafts,2);assert.equal(readbacks,3);
  assert.equal(await page.evaluate(()=>localStorage.getItem('fixture-stalled-menu')),null,'draft review and diagnostic bypass the inert Create menu');
  assert.equal(await page.locator('#body img').count(),7);
  assert.equal(await page.evaluate(()=>localStorage.getItem('fixture-next')),null,'draft mode never advances to Preview');
  assert.equal(await page.evaluate(()=>localStorage.getItem('fixture-published')),null);
  await context.close();
 }finally{await browser.close();await rm(local,{recursive:true,force:true});}
});

test('final Publish submits once when instant, supports a scoped confirmation, and stops on multiple tabs or uncertainty',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  for(const variant of ['instant','confirm','multi-tab','uncertain']){
   const context=await browser.newContext(),page=await context.newPage();
   await page.setContent('<button id="publish">Publish</button><div role="dialog" hidden><button id="confirm">Publish now</button></div><script>window.clicks=0;document.querySelector("#publish").onclick=()=>{window.clicks++;'+(variant==='instant'?'document.querySelector("#publish").remove();':variant==='confirm'?'document.querySelector("[role=dialog]").hidden=false;':'')+'};document.querySelector("#confirm").onclick=()=>{window.clicks++;document.querySelector("[role=dialog]").remove();document.querySelector("#publish").remove()};</script>');
   const publish=page.locator('#publish');
   if(variant==='multi-tab'){
    await context.newPage();
    await assert.rejects(()=>submitNativePublish(page,publish,{timeout:400}),/multiple-tabs/);
    assert.equal(await page.evaluate(()=>window.clicks),0);
   }else if(variant==='uncertain'){
    await assert.rejects(()=>submitNativePublish(page,publish,{timeout:400}),/publish-unconfirmed/);
    assert.equal(await page.evaluate(()=>window.clicks),1);
   }else{
    await submitNativePublish(page,publish,{timeout:800});
    assert.equal(await page.evaluate(()=>window.clicks),variant==='confirm'?2:1);
   }
   await context.close();
  }
 }finally{await browser.close();}
});

test('only uniquely identified informational onboarding can be dismissed; confirmation dialogs are never clicked',async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  await page.setContent('<div role="dialog" id="intro"><h2>New features</h2><p>Learn about the editor.</p><button id="dismiss">Got it</button></div><button id="publish">Publish</button><script>window.published=0;document.querySelector("#publish").onclick=()=>window.published++;document.querySelector("#dismiss").onclick=()=>document.querySelector("#intro").remove()</script>');
  assert.equal(await dismissEditorIntroduction(page),true);
  assert.equal(await page.evaluate(()=>window.published),0);
  await page.setContent('<div role="dialog"><h2>New feature</h2><button>Got it</button><button>Confirm</button></div>');
  assert.equal(await dismissEditorIntroduction(page),false);
  await page.setContent('<div role="dialog"><h2>Unknown message</h2><button>Got it</button></div>');
  assert.equal(await dismissEditorIntroduction(page),false);
 }finally{await browser.close();}
});

import {buildRemotePresentation} from '../scripts/pack-one-remote-presentation.mjs';
import {captureRemotePresentation} from '../scripts/pack-one-remote-render.mjs';
import {presentationTextManifest} from '../patreon-presentation-contract.mjs';
test('one installed renderer accepts changed server wording and panel styling without rebuilding the desktop',async()=>{
 const plan=buildRemotePresentation('weekly',article,{revision:'a'.repeat(40)});
 const prepare=p=>({article,title:p.editorial.title,presentation:p,body_sha256:nativeHash(presentationTextManifest('weekly',p.editorial,article))});
 const original=await captureRemotePresentation(prepare(plan),{kind:'weekly',chromiumImpl:syntheticChromium});
 const {sha256,...payload}=structuredClone(plan);payload.revision='b'.repeat(40);
 payload.editorial.blocks[0].text='Updated weekly introduction.';
 payload.document=payload.document.replace('</style>','.weekly-article .run-board{background:#d8e6f4!important}</style>');
 const first=payload.editorial.blocks.find(b=>b.type==='image'&&b.id==='week-mixed');
 first.id='panel-weekly-board';
 payload.document=payload.document.replace('id="week-mixed"','id="panel-weekly-board"');
 payload.editorial.media=payload.editorial.blocks.filter(b=>b.type==='image').map(({id,alt})=>({id,alt}));
 const updated={...payload,sha256:nativeHash(payload)};
 const revised=await captureRemotePresentation(prepare(updated),{kind:'weekly',chromiumImpl:syntheticChromium});
 assert.equal(revised.blocks[0].text,'Updated weekly introduction.');
 assert.deepEqual(revised.media.map(m=>m.id),original.media.map(m=>m.id==='week-mixed'?'panel-weekly-board':m.id));
 assert.notEqual(nativeHash(revised.media[0].png),nativeHash(original.media[0].png));
 const broken={...payload,document:payload.document.replace('id="panel-weekly-board"','id="missing"')};
 await assert.rejects(()=>captureRemotePresentation(prepare({...broken,sha256:nativeHash(broken)}),{kind:'weekly',chromiumImpl:syntheticChromium}),/presentation-panel-missing-or-duplicate/);
});
