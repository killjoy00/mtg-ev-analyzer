// Frozen public Pick JPEG -> lossless PNG of the same pixels, and the
// approved midseason guide -> native text with individually captured panels.
import {buildNativePickEditorial,buildNativeGuidePresentation,additionalNativeHtml,checkNativePickFeed} from '../patreon-native-additional-contract.mjs';
import {nativeHash} from '../weekly-native-contract.mjs';
import {captureWeeklyRecap,loadWeeklyBrand,jpegDimensions,STORE_LINKS} from './pack-one-weekly-render.mjs';
import {seasonEditorialStyles} from '../admin/patreon-season-review.mjs';
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pngMedia=(slot,png)=>{
 if(!Buffer.isBuffer(png)||png.length<100||!png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('native-additional-png');
 const width=png.readUInt32BE(16),height=png.readUInt32BE(20);
 if(width<100||height<100||width>2000||height>5000)throw Error('native-additional-dimensions');
 return {...slot,png,width,height};
};
export async function captureNativePick(feed,cover,{chromiumImpl}={}){
 checkNativePickFeed(feed);
 if(!Buffer.isBuffer(cover)||cover.length<5000||cover.length>12_000_000||nativeHash(cover)!==feed.image_sha256)throw Error('native-pick-cover-mismatch');
 const size=jpegDimensions(cover);
 if(size.width<100||size.height<100||size.width>2000||size.height>5000)throw Error('native-pick-cover-dimensions');
 const editorial=buildNativePickEditorial(feed);
 const chromium=chromiumImpl||(await import('playwright')).chromium;
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  await page.route('**/*',route=>route.abort());
  const base64=cover.toString('base64');
  const encoded=await page.evaluate(async({base64,width,height})=>{
   const img=new Image();img.src='data:image/jpeg;base64,'+base64;await img.decode();
   if(img.naturalWidth!==width||img.naturalHeight!==height)throw Error('native-pick-cover-dimensions');
   const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;canvas.getContext('2d').drawImage(img,0,0);
   return canvas.toDataURL('image/png').split(',')[1];
  },{base64,...size});
  const media=[pngMedia(editorial.media[0],Buffer.from(encoded,'base64'))];
  return {...editorial,media,html:additionalNativeHtml(editorial)};
 }finally{await browser.close();}
}
export async function captureNativeGuide(article,options={}){
 const {editorial,panels}=buildNativeGuidePresentation(article);
 const brand=options.brand||await loadWeeklyBrand();
 const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><style>'+brand.css+'\n'+seasonEditorialStyles+'</style></head><body><main class="weekly-article season-editorial">'+
  panels.map(x=>'<div id="'+esc(x.id)+'">'+x.html+'</div>').join('')+
  '<footer class="weekly-footer" id="weekly-footer"><a class="weekly-web" href="'+STORE_LINKS.web+'">Play Pack One · packone.pro</a><div class="weekly-badges"><a class="ios" href="'+STORE_LINKS.ios+'"><img src="'+esc(brand.ios)+'" alt="Download on the App Store"></a><a class="android" href="'+STORE_LINKS.android+'"><img src="'+esc(brand.android)+'" alt="Get it on Google Play"></a></div></footer></main></body></html>';
 const {panels:captured}=await captureWeeklyRecap(article,{...options,brand,panelsOnly:true,panelIds:editorial.media.map(x=>x.id),renderHtml:()=>html});
 return {...editorial,html:additionalNativeHtml(editorial),media:editorial.media.map(x=>pngMedia(x,captured[x.id]))};
}
