import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright';
const base='http://127.0.0.1:4173', dest='artifacts/visual-preview';
fs.mkdirSync(dest,{recursive:true});
const browser=await chromium.launch({headless:true});
const uid='11111111-1111-4111-8111-111111111111';
const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const creative=(slot)=>({placement:slot,campaign_id:uid,view_id:'22222222-2222-4222-8222-222222222222',expires_at:new Date(Date.now()+240000).toISOString(),sponsor:'Your Brand',disclosure:'Presented by Your Brand',message:'',cta:'Visit sponsor',destination:'https://example.invalid/',logo_path:'/assets/sponsors/fixture-logo.png'});
const rows=['ManaCurve','TrophyChaser','CubeCrafter','Topdeck','DraftFan','LandDrop'].map((display_name,i)=>({rank:i+1,display_name,score:99-i*2,days:1,profile_key:null}));
for(const [kind,width,height] of [['mobile',390,844],['desktop',1440,1050]]){
 for(const theme of ['light']){
  const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:2});
  await context.addInitScript(t=>localStorage.setItem('packone-appearance-v1',t),theme);
  let sponsorEnabled=false;
  await context.route('**/*',async route=>{
    const u=new URL(route.request().url()), p=u.pathname;
    if(u.origin===base){if(p==='/sponsorship-config.js')return route.fulfill({contentType:'text/javascript',body:'window.PACKONE_SPONSORSHIPS={enabled:'+sponsorEnabled+'};'});if(p==='/tcgplayer-config.js')return route.fulfill({contentType:'text/javascript',body:'window.PACKONE_TCGPLAYER={homeBannerEnabled:true,impactDeepLinkTemplate:"https://example.invalid/?u={url}"};'});if(p==='/ad-config.js')return route.fulfill({contentType:'text/javascript',body:'window.PACKONE_ADSENSE={enabled:false};'});return route.continue();}
    if(p.endsWith('/v1/sponsorships'))return route.fulfill({json:{enabled:true,creatives:{home_banner:creative('home_banner')}}});
    if(p.endsWith('/v1/sponsorships/event'))return route.fulfill({json:{ok:true,recorded:true}});
    if(p.endsWith('/v1/daily-status')||p.endsWith('/v1/profile/me'))return route.fulfill({json:{day,latest_daily_set_name:'Star Trek',player:{claimed:false},capabilities:[],membership:{connected:false},daily_history:[],summary:{},achievements:[],progress:[]}});
    if(p.endsWith('/v1/leaderboard'))return route.fulfill({json:{rows,period:'daily',environment:'mixed',start:day,today:day}});
    if(p.endsWith('/v1/account/session'))return route.fulfill({status:401,json:{error:'signed out'}});
    if(p.endsWith('/v1/patreon/status'))return route.fulfill({json:{ads_allowed:true}});
    if(p.endsWith('/v1/session'))return route.fulfill({json:{token:'fixture-only'}});
    if(u.hostname.includes('google'))return route.fulfill({contentType:'text/javascript',body:''});
    if(u.hostname.includes('neon.tech')||u.hostname==='api.packone.pro')return route.fulfill({json:{ok:true}});
    return route.abort();
  });
  const page=await context.newPage();
  await page.goto(base);
  await page.locator('[data-daily-home][data-completed="0"]').waitFor({timeout:30000});
  const slot=page.locator('[data-ad-slot="home"]');
  await slot.locator('.tcg-affiliate-promo').waitFor({timeout:20000});
  await page.evaluate(()=>document.fonts.ready);
  await page.waitForFunction(()=>[...document.querySelectorAll('.tcg-affiliate-promo img')].every(i=>i.complete&&i.naturalWidth>0));
  const affiliateBox=await slot.boundingBox();
  assert.ok(affiliateBox&&affiliateBox.height>0);
  sponsorEnabled=true;
  await page.reload();
  await page.locator('[data-daily-home][data-completed="0"]').waitFor({timeout:30000});
  await slot.locator('.direct-sponsor').waitFor({timeout:20000});
  await slot.evaluate((el,h)=>{
    el.dataset.slotContent='affiliate';
    el.dataset.fixtureMatchAffiliate='true';
    el.style.height=h+'px';
    el.style.boxSizing='border-box';
    el.style.padding='0';
  },affiliateBox.height);
  await page.evaluate(()=>document.fonts.ready);
  const sponsoredBox=await slot.boundingBox();
  assert.ok(sponsoredBox&&Math.abs(sponsoredBox.width-affiliateBox.width)<=1&&Math.abs(sponsoredBox.height-affiliateBox.height)<=1,'sponsor outer footprint must equal actual affiliate slot');
  console.log(JSON.stringify({kind,affiliate:affiliateBox,sponsored:sponsoredBox}));
  assert.equal(await page.locator('.sponsor-format:visible').count(),0);
  assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
  await page.evaluate(()=>document.fonts.ready);
  await page.waitForFunction(()=>[...document.querySelectorAll('[data-ad-slot="home"] img')].every(i=>i.complete&&i.naturalWidth>0));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.locator('.fixture-header-partner img').waitFor(); 
  const lockup=page.locator('.fixture-date-row');
  assert.ok(await lockup.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  const info=page.locator('[data-ad-slot="home"] .direct-sponsor-about summary');
  assert.equal(await info.getAttribute('aria-label'),'About or report this sponsorship');
  await info.focus(); await page.keyboard.press('Enter');
  await page.getByRole('link',{name:'Report inappropriate ad'}).waitFor();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('[data-ad-slot="home"] details[open]').count(),0);
  await page.evaluate(()=>document.activeElement?.blur());
  const ib=await info.boundingBox(), hb=await page.locator('[data-ad-slot="home"] .direct-sponsor').boundingBox();
  assert.ok(ib&&hb&&ib.x>=hb.x&&ib.x+ib.width<=hb.x+hb.width+1&&ib.y>=hb.y&&ib.y+ib.height<=hb.y+hb.height+1,'information target is inside banner');
  await page.screenshot({path:dest+'/'+kind+'-daily-home-'+theme+'.png',fullPage:true,animations:'disabled'});
  if(theme==='light'){
   await page.goto(base+'/?game=draft-run&board=daily');
   await page.locator('.run-board').waitFor();
   await page.waitForTimeout(600);
   // Isolated example placement: after the actual board filters, before scores.
   const rankings=page.locator('.run-board > ol');
   await rankings.waitFor({state:'visible'});
   await rankings.evaluate((list,mobile)=>{
     const ad=document.createElement('aside');
     ad.className='fixture-leaderboard-sponsor';
     ad.setAttribute('aria-label','Leaderboard sponsorship');
     Object.assign(ad.style,{width:'100%',boxSizing:'border-box',margin:'16px 0 18px',background:'#f7f9fc',border:'1px solid var(--line)',overflow:'hidden'});
     const img=document.createElement('img');
     img.src=mobile?'/assets/sponsors/fixture-mobile.png':'/assets/sponsors/fixture-desktop.png';
     img.alt='Your Brand — sample leaderboard sponsor';
     Object.assign(img.style,{display:'block',width:'100%',height:'auto',aspectRatio:mobile?'2 / 1':'4 / 1',maxHeight:mobile?'150px':'184px',objectFit:'contain'});
     ad.append(img);list.before(ad);
   },kind==='mobile');
   const boardAd=page.locator('.fixture-leaderboard-sponsor');
   await boardAd.locator('img').evaluate(img=>img.decode());
   const adBox=await boardAd.boundingBox(),listBox=await rankings.boundingBox();
   const filtersBox=await page.locator('.run-board-periods').boundingBox();
   assert.ok(adBox&&listBox&&filtersBox&&adBox.y>=filtersBox.y+filtersBox.height-1&&adBox.y+adBox.height<=listBox.y+1,'banner must be above ranks and below filters');
   assert.ok(adBox.width>=width*(kind==='mobile'?.80:.40)&&adBox.height>=90&&adBox.height<=186,'banner must have a prominent compact footprint');
   assert.equal(await page.locator('.run-board .fixture-presenter').count(),0);
   await page.evaluate(()=>document.fonts.ready);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   await page.screenshot({path:dest+'/'+kind+'-leaderboard.png',fullPage:true,animations:'disabled'});
  }
  await context.close();
 }
}
await browser.close();
