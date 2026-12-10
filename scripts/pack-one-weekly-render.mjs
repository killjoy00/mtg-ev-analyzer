// Private rasterization and installed brand resources; presentation is pure.
import {readFile} from 'node:fs/promises';
import {imageUrl} from './featured-pick.mjs';
import {buildWeeklyEditorial,weeklyEditorialHtml} from './pack-one-weekly-editorial.mjs';
import {weeklyHtml} from './pack-one-weekly-presentation.mjs';
import {staticPresentationDocument} from '../patreon-presentation-contract.mjs';
import {validNativePanelId} from '../weekly-native-contract.mjs';
export {leaderboardMarkup,easiestMarkup,weeklyArticleMarkup,weeklyDocument,weeklyHtml,STORE_LINKS} from './pack-one-weekly-presentation.mjs';
const ROOT=new URL('../',import.meta.url);
const read=path=>readFile(new URL(path,ROOT));
const dataUri=(type,bytes)=>'data:'+type+';base64,'+Buffer.from(bytes).toString('base64');
export async function loadWeeklyBrand() {
 const [base,game,visual,display600,display700,body400,body600,body700,logo,ios,android]=await Promise.all([
  read('pack1.css'),read('draft-run.css'),read('visual-c.css'),
  read('assets/fonts/barlow-condensed-600.woff2'),read('assets/fonts/barlow-condensed-700.woff2'),
  read('assets/fonts/source-sans-3-400.woff2'),read('assets/fonts/source-sans-3-600.woff2'),read('assets/fonts/source-sans-3-700.woff2'),
  read('mobile/assets/images/brand-mark.svg'),read('assets/store-badges/app-store-en-black.svg'),read('assets/store-badges/google-play-en.png')
 ]);
 const font=(family,weight,bytes)=>'@font-face{font-family:"'+family+'";font-weight:'+weight+';font-style:normal;src:url('+dataUri('font/woff2',bytes)+') format("woff2");}';
 return {css:[font('Barlow Condensed',600,display600),font('Barlow Condensed',700,display700),font('Source Sans 3',400,body400),font('Source Sans 3',600,body600),font('Source Sans 3',700,body700),base.toString(),game.toString(),visual.toString().replace(/^@import\s+url\([^\n]*\);\s*$/gm,'')].join('\n'),
  logo:dataUri('image/svg+xml',logo),ios:dataUri('image/svg+xml',ios),android:dataUri('image/png',android)};
}
// Read the actual SOF dimensions without adding an image-decoder dependency.
export function jpegDimensions(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<12||bytes[0]!==255||bytes[1]!==216)throw Error('weekly-invalid-jpeg');
 for(let i=2;i+4<bytes.length;){
  if(bytes[i++]!==255)break;
  while(bytes[i]===255)i++;
  const marker=bytes[i++];
  if(marker===217||marker===218)break;
  if(marker===1||(marker>=208&&marker<=215))continue;
  const length=bytes.readUInt16BE(i);
  if(length<2||i+length>bytes.length)break;
  if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)&&length>=8){
   const height=bytes.readUInt16BE(i+3),width=bytes.readUInt16BE(i+5);
   if(width&&height)return {width,height};
  }
  i+=length;
 }
 throw Error('weekly-invalid-jpeg');
}
// No screenshot saved to disk; the caller must use an authenticated private
// publisher runtime, never upload these named captures to the public repo.
export async function captureWeeklyRecap(article,{chromiumImpl,brand,jpeg=false,panelsOnly=false,renderHtml=weeklyHtml,panelIds=null,staticPlan=false}={}) {
 if(panelIds!==null&&(!panelsOnly||!Array.isArray(panelIds)||panelIds.length<1||panelIds.length>10||new Set(panelIds).size!==panelIds.length||panelIds.some(id=>staticPlan?!validNativePanelId(id):!/^(?:guide-(?:chart|table-1|example-[12])|weekly-footer)$/.test(id))))throw Error('weekly-render-panel-ids');
 brand=brand||await loadWeeklyBrand();
 const chromium=chromiumImpl||(await import('playwright')).chromium;
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage({viewport:{width:jpeg||panelsOnly?480:850,height:1100},deviceScaleFactor:2,...(staticPlan?{javaScriptEnabled:false,serviceWorkers:'block'}:{})});
  await page.route('**/*',route=>{
   const request=route.request();
   const url=request.url();
   if(request.resourceType()==='image'&&imageUrl(url))return route.continue();
   return route.abort();
  });
  const document=renderHtml(article,brand);
  await page.setContent(staticPlan?staticPresentationDocument(document,brand):document,{waitUntil:'load',timeout:30000});
  // FontFaceSet.ready only waits for weights actually used in the document.
  // Explicitly load every required bundled face (including unused weights)
  // and require a real loaded face, not a successful fallback-font check.
  const verified=await page.evaluate(async()=>{
   const required=['600 18px "Barlow Condensed"','700 26px "Barlow Condensed"','400 16px "Source Sans 3"','600 16px "Source Sans 3"','700 16px "Source Sans 3"'];
   const faces=await Promise.all(required.map(async font=>{
    try{const loaded=await document.fonts.load(font,'Pack One 0123456789');return loaded.length>0&&loaded.every(face=>face.status==='loaded')&&document.fonts.check(font,'Pack One 0123456789');}
    catch{return false;}
   }));
   await document.fonts.ready;
   try{await Promise.all([...document.images].map(img=>img.decode()));}catch{return {images:false,fonts:faces.every(Boolean)};}
   return {images:[...document.images].every(img=>img.complete&&img.naturalWidth>0),fonts:faces.every(Boolean)};
  });
  if(!verified.fonts)throw Error('weekly-render-fonts-not-loaded');
  if(!verified.images)throw Error('weekly-render-images-not-loaded');
  if(jpeg||panelsOnly){
   const fits=await page.evaluate(()=>[...document.querySelectorAll('.weekly-article,.weekly-article .run-board,.weekly-article .run-board li,.weekly-pack,.weekly-footer')].every(e=>e.scrollWidth<=e.clientWidth+2));
   if(!fits)throw Error('weekly-render-horizontal-overflow');
  }
  const panels={};
  for(const id of panelIds||['week-mixed','week-powered-cube','week-latest','perfect-dailies','hardest-daily','easiest-pick','season-mixed','season-powered-cube','season-latest','weekly-footer']){
   const locator=page.locator('#'+id);
   if(await locator.count()===1)panels[id]=await locator.screenshot({type:'png',animations:'disabled',timeout:15000});
   else if(staticPlan)throw Error('presentation-panel-missing-or-duplicate');
  }
  if(panelsOnly)return {panels};
  const articleLocator=page.locator('.weekly-article');
  if(jpeg){
   // PostyBirb's verified local protocol accepts one JPEG. Retain the full
   // composite and ordinary public text links. A public readback must prove
   // the composite's geometry; never silently replace it with a cropped card.
   const box=await articleLocator.boundingBox();
   if(!box||box.width<100||box.height<100||box.height*2>30000)throw Error('weekly-render-dimensions');
   const image=await articleLocator.screenshot({type:'jpeg',quality:88,animations:'disabled',timeout:20000});
   // Use actual screenshot metadata (pixel dimensions, not CSS estimates).
   const size=jpegDimensions(image);
   if(size.width<100||size.height<100||size.height>30000)throw Error('weekly-render-dimensions');
   return {panels,jpeg:image,...size};
  }
  return {panels,full:await articleLocator.screenshot({type:'png',animations:'disabled',timeout:15000})};
 }finally{await browser.close();}
}

// New native article preview: text and independent media, never a composite.
// The private writer must support ordered inline media and verified readback
// before this can replace the legacy publishing protocol.
export async function captureWeeklyEditorial(article,options={}) {
 const editorial=buildWeeklyEditorial(article);
 const {panels}=await captureWeeklyRecap(article,{...options,jpeg:false,panelsOnly:true});
 const media=editorial.media.map(slot=>{
  const png=panels[slot.id];
  if(!Buffer.isBuffer(png)||png.length<24||!png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('weekly-editorial-media-missing');
  const width=png.readUInt32BE(16),height=png.readUInt32BE(20);
  if(width<100||height<100||width>2000||height>5000)throw Error('weekly-editorial-media-dimensions');
  return {...slot,png,width,height};
 });
 return {...editorial,html:weeklyEditorialHtml(editorial),media};
}
