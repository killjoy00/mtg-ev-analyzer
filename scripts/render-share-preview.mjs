// Render the static link-preview image used by Daily result-share links.
// Spoiler-safe and data-free: it explains the game, not anyone's result.
// Run after a design change and commit the generated PNGs. Keep v1 for legacy links.
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

export const SHARE_PREVIEW_FILE='share-daily-v1.png';
// Same five grades, in the same colors, as the shared emoji squares and card.
const TILES=['#2f8a4f','#2d6fd0','#e3b62e','#2f8a4f','#e07a2b','#2d6fd0','#2f8a4f','#24292e'];

export async function renderSharePreview({out=SHARE_PREVIEW_FILE}={}) {
 const font=async name=>(await readFile('assets/fonts/'+name)).toString('base64');
 const display=await font('barlow-condensed-700.woff2'),body=await font('source-sans-3-700.woff2');
 const logo=(await readFile('mobile/assets/images/brand-mark.svg')).toString('base64');
 const html='<!doctype html><html><head><meta charset="utf-8"><style>'+
  '@font-face{font-family:Barlow;src:url(data:font/woff2;base64,'+display+') format("woff2")}'+
  '@font-face{font-family:Source;src:url(data:font/woff2;base64,'+body+') format("woff2")}'+
  'html,body{margin:0;width:1200px;height:630px;background:#f7f8fa;color:#101820;font-family:Source,sans-serif}'+
  'main{position:relative;height:630px;padding:64px 72px;box-sizing:border-box;border-left:22px solid #1e4d7a}'+
  '.brand{display:flex;align-items:center;gap:18px;font:700 44px Barlow,sans-serif}.brand img{width:72px;height:72px;border-radius:12px}'+
  'h1{font:700 92px/0.98 Barlow,sans-serif;margin:40px 0 14px;text-transform:uppercase}'+
  'p{font-size:34px;line-height:1.3;margin:0;color:#3d4852}'+
  '.tiles{display:flex;gap:14px;margin-top:40px}.tiles span{width:84px;height:84px;border-radius:14px}'+
  '.foot{position:absolute;left:72px;bottom:52px;font-size:32px;color:#1e4d7a}'+
  '</style></head><body><main><div class="brand"><img src="data:image/svg+xml;base64,'+logo+'" alt="">Pack One</div>'+
  '<h1>Today’s MTG Draft Daily</h1><p>Eight real trophy-draft picks. Make yours, then compare with the trophy drafter.</p>'+
  '<div class="tiles">'+TILES.map(c=>'<span style="background:'+c+'"></span>').join('')+'</div>'+
  '<div class="foot">Free · No account needed · packone.pro</div></main></body></html>';
 const {chromium}=await import('playwright');
 const browser=await chromium.launch({headless:true});
 try {
  const page=await browser.newPage({viewport:{width:1200,height:630},deviceScaleFactor:1});
  await page.setContent(html,{waitUntil:'domcontentloaded'});
  await page.evaluate(()=>document.fonts.ready);
  await page.screenshot({path:out,type:'png'});
 } finally {await browser.close();}
 return {out};
}
export const DAILY_PREVIEW_WIDTH=1200;
export const DAILY_PREVIEW_HEIGHT=461;
export const DAILY_PREVIEW_COPY='Eight picks from trophy drafters. Play free. No account needed.';
export const DAILY_PREVIEWS=Object.freeze([
 {mode:'mixed',title:'Daily Draft Run',file:'share-daily-draft-run-v2.png',route:'/d/'},
 {mode:'powered-cube',title:'Daily Powered Cube',file:'share-daily-powered-cube-v2.png',route:'/d/c/'},
 {mode:'latest',title:'Daily Latest Set',file:'share-daily-latest-set-v2.png',route:'/d/l/'},
].map(Object.freeze));

// Static, spoiler-free marketing artwork. The same decorative grades are
// used for every format; no player result, score, card or date is depicted.
export async function renderDailySharePreviews({outDir='.'}={}) {
 const font=async name=>(await readFile('assets/fonts/'+name)).toString('base64');
 const display=await font('barlow-condensed-700.woff2'),body=await font('source-sans-3-700.woff2');
 const logo=(await readFile('mobile/assets/images/brand-mark.svg')).toString('base64');
 const {mkdir}=await import('node:fs/promises');
 const {join}=await import('node:path');
 await mkdir(outDir,{recursive:true});
 const {chromium}=await import('playwright');
 const browser=await chromium.launch({headless:true});
 const rendered=[];
 try {
  const page=await browser.newPage({viewport:{width:DAILY_PREVIEW_WIDTH,height:DAILY_PREVIEW_HEIGHT},deviceScaleFactor:1});
  for(const preview of DAILY_PREVIEWS){
   const html='<!doctype html><html><head><meta charset="utf-8"><style>'+
    '@font-face{font-family:Barlow;src:url(data:font/woff2;base64,'+display+') format("woff2")}'+
    '@font-face{font-family:Source;src:url(data:font/woff2;base64,'+body+') format("woff2")}'+
    'html,body{margin:0;width:1200px;height:461px;background:#f7f8fa;color:#101820;font-family:Source,sans-serif}'+
    'main{box-sizing:border-box;position:relative;height:461px;border-left:20px solid #1e4d7a}'+
    'header,section,.tiles{position:absolute;left:50px;right:48px}'+
    'header{top:25px;display:flex;align-items:center;justify-content:space-between}'+
    '.brand{display:flex;align-items:center;gap:18px;font:700 44px Barlow,sans-serif}.brand img{width:72px;height:72px;border-radius:12px}'+
    '.site{font:700 36px Source,sans-serif;color:#1e4d7a}'+
    'section{top:107px}h1{font:700 126px/1 Barlow,sans-serif;margin:0;text-transform:uppercase;white-space:nowrap}'+
    'p{font:700 36px/1.25 Source,sans-serif;margin:6px 0 0;color:#3d4852;white-space:nowrap}'+
    '.tiles{bottom:26px;display:grid;grid-template-columns:repeat(8,1fr);gap:14px}.tiles span{aspect-ratio:1;border-radius:14px}'+
    '</style></head><body><main><header><div class="brand"><img src="data:image/svg+xml;base64,'+logo+'" alt="">Pack One</div>'+
    '<div class="site">packone.pro</div></header><section><h1>'+preview.title+'</h1><p>'+DAILY_PREVIEW_COPY+'</p></section>'+
    '<div class="tiles" aria-hidden="true">'+TILES.map(c=>'<span style="background:'+c+'"></span>').join('')+'</div></main></body></html>';
   await page.setContent(html,{waitUntil:'domcontentloaded'});
   await page.evaluate(()=>document.fonts.ready);
   // Fit the longest title once for every format, preserving one shared size.
   const layout=await page.evaluate(titles=>{
    const h=document.querySelector('h1'),p=document.querySelector('p'),header=document.querySelector('header'),tiles=document.querySelector('.tiles');
    const ctx=document.createElement('canvas').getContext('2d');
    ctx.font='700 126px Barlow';
    const widest=Math.max(...titles.map(title=>ctx.measureText(title.toUpperCase()).width));
    const fontSize=Math.min(126,Math.floor((h.clientWidth-2)*126/widest));
    h.style.fontSize=fontSize+'px';
    // Reserve the same title line height even when fitting a long heading.
    h.style.lineHeight='126px';
    const rect=element=>element.getBoundingClientRect();
    const brand=document.querySelector('.brand'),site=document.querySelector('.site');
    return {fontSize,
     fonts:['Barlow','Source'].every(name=>[...document.fonts].some(f=>f.family===name&&f.status==='loaded')),
     fits:h.scrollWidth<=h.clientWidth&&p.scrollWidth<=p.clientWidth&&rect(brand).right<rect(site).left&&rect(header).bottom<=rect(h).top&&rect(p).bottom<=rect(tiles).top&&rect(tiles).bottom<=innerHeight&&tiles.children.length===8};
   },DAILY_PREVIEWS.map(item=>item.title));
   if(!layout.fonts||!layout.fits||layout.fontSize<100)throw Error('Daily preview overflow or missing font: '+preview.mode+' '+JSON.stringify(layout));
   const out=join(outDir,preview.file);
   await page.screenshot({path:out,type:'png'});
   rendered.push({mode:preview.mode,out,fontSize:layout.fontSize});
  }
 } finally {await browser.close();}
 return rendered;
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]) {
 (process.argv.includes('--legacy')?renderSharePreview():renderDailySharePreviews()).then(r=>console.log(JSON.stringify(r)))
  .catch(e=>{console.error(e.message);process.exitCode=1;});
}
