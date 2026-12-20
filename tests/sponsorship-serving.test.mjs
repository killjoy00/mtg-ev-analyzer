import test from 'node:test';
import assert from 'node:assert/strict';
import {adsEligible,handleSponsorshipServing,sponsorshipPlatform,sponsorshipPlacementState} from '../worker/sponsorship-serving.mjs';
import {sponsorshipReport} from '../worker/sponsorship-report.mjs';
import {validatedCreative,sponsorReportUrl,sponsorExplanation} from '../sponsorship-client.mjs';
const id='00000000-0000-4000-8000-000000000001',view='00000000-0000-4000-8000-000000000002',now=Date.parse('2037-12-15T00:00:00Z');
const campaign={id,state:'scheduled',sponsor:'Fixture Cards',message:'',cta:'Visit sponsor',destination:'https://example.com/',logo_path:'/assets/sponsors/fixture.webp',starts_at:'2037-12-01T00:00:00Z',ends_at:'2037-12-31T00:00:00Z',inventory:['home_banner'],price_cents:4900,revision:1};
test('delivery defaults off before authentication or database access',async()=>{
 const denied=()=>{throw Error('Must not access auth or DB');};
 assert.deepEqual(await handleSponsorshipServing(new Request('https://example.com/v1/sponsorships?surface=home'),{env:{},query:denied,player:denied,readJson:denied}),{enabled:false,creatives:{}});
});
test('only explicit current ad eligibility with verified capabilities qualifies',()=>{
 assert.equal(adsEligible({ads_allowed:true,ad_free:false,account_capabilities:[]}),true);
 for(const m of [null,{}, {ads_allowed:true,ad_free:false}, {ads_allowed:true,ad_free:true,account_capabilities:[]}, {ads_allowed:true,ad_free:false,account_capabilities:['custom_corpus']}, {ads_allowed:false,ad_free:false,account_capabilities:[]}])assert.equal(adsEligible(m),false);
 assert.equal(sponsorshipPlatform(new Request('https://example.com/',{headers:{'x-pack1-sponsor-platform':'ios'}}),{}),'unknown');
});
test('home creative requires issuance and strips private booking details',async()=>{
 let issued=false,measured=false;
 const request=new Request('https://example.com/v1/sponsorships?surface=home');
 const result=await handleSponsorshipServing(request,{env:{PACK1_SPONSORSHIP_DELIVERY_ENABLED:'1'},player:async()=>id,clock:()=>now,uuid:()=>view,limit:async()=>{},query:async(sql,params)=>{
  if(sql.includes('AS eligible FROM players'))return {rows:[{eligible:true}]};
  if(sql.includes("'sponsor_placement_checked'")){measured=true;assert.equal(params[3],'eligible');assert.equal(JSON.parse(params[1]).length,4);return {rows:[]};}
  if(sql.includes('SELECT to_jsonb(c) AS campaign')){assert.match(sql,/ARRAY\(SELECT jsonb_array_elements_text\(\$1::jsonb\)\)/);assert.deepEqual(JSON.parse(params[0]).sort(),['format_home:latest','format_home:mixed','format_home:powered-cube','home_banner']);return {rows:[{campaign}]};}
  if(sql.startsWith('WITH requested')){issued=true;assert.equal(JSON.parse(params[1])[0].view_id,view);return {rows:[{view_id:view}]};}
  throw Error('Unexpected query');
 }});
 assert.ok(issued&&measured);const creative=result.creatives.home_banner;
 assert.equal(creative.view_id,view);assert.equal(creative.price_cents,undefined);assert.equal(creative.disclosure,'Paid sponsorship by Fixture Cards');
 assert.equal(validatedCreative(creative,'home_banner',now),creative);
 for(const patch of [{destination:'javascript:alert(1)'},{logo_path:'https://tracking.invalid/x.png'},{expires_at:new Date(now-1).toISOString()},{placement:'format_home:mixed'}])assert.equal(validatedCreative({...creative,...patch},'home_banner',now),null);
});
test('report exports suppress small groups and never emit individual identities',async()=>{
 const stat=(n)=>({eligible:n,rendered:n,viewable:n,clicks:0,reached:n,measured_ids:n});
 const report=await sponsorshipReport(async()=>({rows:[{totals:stat(12),breakdown:[{placement:'home_banner',platform:'web',...stat(11)},{placement:'home_banner',platform:'ios',...stat(1)}]}]}),id,id);
 assert.equal(report.totals.reached,12);assert.deepEqual(report.shareable.breakdown,[]);assert.equal(report.shareable.breakdown_suppressed,true);
 assert.equal((await sponsorshipReport(async()=>({rows:[{totals:stat(9),breakdown:[]}]}),id,id)).shareable,null);
});

test('ad transparency and complaint route never include player or view identity',()=>{
 const url=decodeURIComponent(sponsorReportUrl({campaign_id:id,placement:'daily_result:powered-cube',view_id:view,player_id:'private'}));
 assert.match(url,/^mailto:admin@packone\.pro\?/);assert.ok(url.includes(id));assert.ok(!url.includes(view)&&!url.includes('private'));
 assert.match(sponsorExplanation('daily_result:powered-cube'),/Powered Cube/);
 assert.match(sponsorExplanation('home_banner'),/Daily home/);
 assert.equal(sponsorReportUrl({campaign_id:'invalid',placement:'home_banner'}),null);
});

test('placement state uses existing advertising decision, not a fresh membership query',()=>{
 const free={ads_allowed:true,ad_free:false,account_capabilities:[]};
 assert.equal(sponsorshipPlacementState(free),'eligible');
 assert.equal(sponsorshipPlacementState({...free,ads_allowed:false}),'blocked');
 assert.equal(sponsorshipPlacementState({...free,ads_allowed:false,ad_free:true}),'ad_free');
 assert.equal(sponsorshipPlacementState({...free,ads_allowed:false,google_play_subscription_active:true}),'ad_free');
 assert.equal(sponsorshipPlacementState({...free,account_capabilities:['custom_corpus']}),'blocked');
 assert.equal(sponsorshipPlacementState({...free,account_capabilities:['custom_corpus','unlimited_cube_practice']}),'ad_free');
 assert.equal(sponsorshipPlacementState(null),'unknown');
});

test('presenting requests issue distinct header and banner opportunities, never the three suppressed rows',async()=>{
 const partner={...campaign,inventory:['home_banner','format_home:mixed','format_home:latest','format_home:powered-cube','daily_result:mixed','daily_result:latest','daily_result:powered-cube','presenting_home','leaderboard'],presentation:{variant:'presenting-v1',desktop_banner_path:'/assets/sponsors/fixture-desktop.png',mobile_banner_path:'/assets/sponsors/fixture-mobile.png'}};
 let serial=0,issued=[];
 const serve=async(surface,drop=false)=>handleSponsorshipServing(new Request('https://example.com/v1/sponsorships?surface='+surface+'&layout=presenting-v1'),{
  env:{PACK1_SPONSORSHIP_DELIVERY_ENABLED:'1'},player:async()=>id,clock:()=>now,uuid:()=>('00000000-0000-4000-8000-'+String(++serial).padStart(12,'0')),limit:async()=>{},
  query:async(sql,params)=>{
   if(sql.includes('AS eligible FROM players'))return {rows:[{eligible:true}]};
   if(sql.includes("'sponsor_placement_checked'"))return {rows:[]};
   if(sql.includes('SELECT to_jsonb(c) AS campaign'))return {rows:[{campaign:partner}]};
   if(sql.startsWith('WITH requested')){issued=JSON.parse(params[1]);return {rows:issued.filter(r=>!drop||r.placement!=='presenting_home').map(r=>({view_id:r.view_id}))};}
   throw Error('Unexpected query');
  }});
 const result=await serve('home');
 assert.deepEqual(Object.keys(result.creatives),['home_banner','presenting_home']);
 assert.deepEqual(issued.map(r=>r.placement),['home_banner','presenting_home']);
 assert.notEqual(result.creatives.home_banner.view_id,result.creatives.presenting_home.view_id);
 const partial=await serve('home',true);
 assert.equal(partial.creatives.presenting_home,undefined);
 assert.equal(partial.creatives.home_banner.presentation,undefined);
 assert.equal((await serve('leaderboard')).creatives.leaderboard.campaign_id,id);
});

test('passive checks use their own rate-limit bucket and never issue creatives, even with delivery enabled',async()=>{
 const writes=[],scopes=[];
 const observe=(extra='',env={})=>handleSponsorshipServing(new Request('https://example.com/v1/sponsorships?surface=home&layout=presenting-v1&observe='+view+extra),{
  env,player:async()=>id,limit:async(_q,_owner,scope)=>{scopes.push(scope);},query:async(sql,params)=>{
   if(sql.includes('AS eligible FROM players'))return {rows:[{eligible:true}]};
   assert.match(sql,/sponsor_placement_checked/);
   assert.doesNotMatch(sql,/sponsor_eligible|sponsor_viewable|pack1_sponsorship_campaigns/);
   writes.push(params);return {rows:[]};
  }});
 assert.deepEqual(await observe(),{enabled:false,creatives:{}});
 assert.equal(JSON.parse(writes[0][1]).length,5);
 assert.deepEqual(writes[0].slice(2),['unknown','eligible',view,'visit']);
 assert.deepEqual(scopes,['sponsor_observe']);
 await observe('&visible=home_banner,home_banner',{PACK1_SPONSORSHIP_DELIVERY_ENABLED:'1'});
 assert.deepEqual(JSON.parse(writes[1][1]),['home_banner']);
 assert.equal(writes[1][5],'visible');
 assert.deepEqual(scopes,['sponsor_observe','sponsor_observe']);
 await observe('&visible=leaderboard');
 await observe('',{PACK1_INVENTORY_DISABLED:'1'});
 assert.equal(writes.length,2);
 await assert.rejects(observe('&observe='+view),/Invalid observation/);
});

test('web installInventory reuses result visits across pick review, falls back hidden home banner, and disposes cleanly',async()=>{
 const {installInventory}=await import('../sponsorship-client.mjs');
 const calls=[],observers=[],listeners={};
 let renderFn=null,uuids=0;
 const makeNode=(extra={})=>({isConnected:true,getClientRects:()=>[{}],...extra});
 const datebar=makeNode(),lastCard=makeNode(),adSlot=makeNode({hidden:true}),pickHeading=makeNode();
 const formatParent=makeNode();
 const formatSlot={dataset:{sponsorSlot:'format_home:mixed'},parentElement:formatParent};
 const homeEl={querySelector:s=>s==='.daily-home-datebar'?datebar:null,querySelectorAll:()=>[formatSlot],lastElementChild:lastCard};
 const resultEl={dataset:{sponsorRun:id,sponsorSlot:'daily_result:mixed'},nextElementSibling:pickHeading};
 let viewMode='result';
 const doc={
  hidden:false,
  defaultView:{crypto:{randomUUID:()=>`00000000-0000-4000-8000-${String(++uuids).padStart(12,'0')}`}},
  querySelector:sel=>{
   if(sel==='[data-daily-home]')return viewMode==='home'?homeEl:null;
   if(sel==='[data-sponsor-run]')return viewMode==='result'?resultEl:null;
   if(sel==='[data-ad-slot="home"]')return adSlot;
   return null;
  },
  addEventListener:(ev,fn)=>{listeners[ev]=fn;},
  removeEventListener:(ev,fn)=>{if(listeners[ev]===fn)delete listeners[ev];},
 };
 class FakeObserver{
  constructor(cb){this.cb=cb;this.nodes=[];this.disconnected=false;observers.push(this);}
  observe(node){this.nodes.push(node);}
  disconnect(){this.disconnected=true;}
 }
 const dispose=installInventory(doc,{
  sendRequest:p=>{calls.push(p);},
  subscribe:fn=>{renderFn=fn;fn();return ()=>{renderFn=null;};},
  Observer:FakeObserver,
  dwellMs:5,
  batchMs:5,
 });
 assert.equal(calls.length,1);
 const firstVisit=new URL(calls[0],'https://example.invalid').searchParams.get('observe');
 // Simulate entering pick review (result node temporarily removed) then returning to result summary.
 viewMode='review';renderFn();
 viewMode='result';renderFn();
 assert.equal(calls.length,1,'returning from pick review reuses the existing result visit ID');
 // Leaving to home clears result visit cache; returning to result mints a new visit ID.
 viewMode='home';renderFn();
 assert.equal(calls.length,2);
 // With no home banner provider enabled and adSlot hidden, home_banner falls back to home.lastElementChild.
 assert.ok(observers.some(o=>o.nodes.includes(lastCard)&&!o.disconnected));
 const homeObs=observers.find(o=>o.nodes.includes(datebar)&&!o.disconnected);
 homeObs.cb([{intersectionRatio:0.75}]);
 await new Promise(r=>setTimeout(r,30));
 assert.ok(calls.some(c=>c.includes('visible=presenting_home')),'visible batch is sent after dwell');
 viewMode='result';renderFn();
 const secondVisit=new URL(calls.at(-1),'https://example.invalid').searchParams.get('observe');
 assert.notEqual(secondVisit,firstVisit,'returning from home starts a fresh repeat result visit');
 dispose();
 assert.equal(listeners.visibilitychange,undefined);
 assert.equal(renderFn,null);
 assert.ok(observers.every(o=>o.disconnected));
});

test('live delivery GET with visit records visit observation in one request and passive rejects visit',async()=>{
 const writes=[];
 const res=await handleSponsorshipServing(new Request('https://example.com/v1/sponsorships?surface=home&visit='+view),{
  env:{PACK1_SPONSORSHIP_DELIVERY_ENABLED:'1'},player:async()=>id,clock:()=>now,uuid:()=>view,limit:async()=>{},query:async(sql,params)=>{
   if(sql.includes('AS eligible FROM players'))return {rows:[{eligible:true}]};
   if(sql.includes("'sponsor_placement_checked'")){writes.push({sql,params});return {rows:[]};}
   if(sql.includes('SELECT to_jsonb(c) AS campaign'))return {rows:[{campaign}]};
   if(sql.startsWith('WITH requested'))return {rows:[{view_id:view}]};
   throw Error('Unexpected query');
  }});
 assert.equal(res.enabled,true);
 assert.equal(res.creatives.home_banner.view_id,view);
 assert.equal(writes.length,1);
 assert.match(writes[0].sql,/'observation','visit'/);
 assert.equal(writes[0].params[4],view);
 await assert.rejects(
  handleSponsorshipServing(new Request('https://example.com/v1/sponsorships?surface=home&observe='+view+'&visit='+view),{env:{},player:async()=>id,limit:async()=>{},query:async()=>({rows:[]})}),
  /Invalid observation/,
 );
});

test('web installInventory adopts a live delivery visit without duplicating visit GET and falls back on delivery failure',async()=>{
 const {installInventory}=await import('../sponsorship-client.mjs');
 const calls=[],observers=[];
 const makeNode=(extra={})=>({isConnected:true,getClientRects:()=>[{}],...extra});
 const datebar=makeNode(),lastCard=makeNode(),adSlot=makeNode({hidden:true});
 const homeEl={querySelector:s=>s==='.daily-home-datebar'?datebar:null,querySelectorAll:()=>[],lastElementChild:lastCard};
 const doc={
  hidden:false,
  defaultView:{crypto:{randomUUID:()=>id}},
  querySelector:sel=>sel==='[data-daily-home]'?homeEl:sel==='[data-ad-slot="home"]'?adSlot:null,
  addEventListener(){},removeEventListener(){},
 };
 class FakeObserver{
  constructor(cb){this.cb=cb;this.nodes=[];observers.push(this);}
  observe(node){this.nodes.push(node);}
  disconnect(){}
 }
 let nextAdopted={visit:view,ok:Promise.resolve(true)};
 const dispose1=installInventory(doc,{
  sendRequest:p=>{calls.push(p);},
  subscribe:fn=>{fn();return ()=>{};},
  Observer:FakeObserver,dwellMs:5,batchMs:5,
  takeDeliveryVisit:()=>{const x=nextAdopted;nextAdopted=null;return x;},
 });
 await new Promise(r=>setTimeout(r,20));
 assert.equal(calls.length,0,'skips duplicate passive visit GET when live delivery succeeded');
 const dateObs=observers.find(o=>o.nodes.includes(datebar));
 dateObs.cb([{intersectionRatio:0.8}]);
 await new Promise(r=>setTimeout(r,30));
 assert.equal(calls.length,1);
 assert.ok(calls[0].includes('observe='+view)&&calls[0].includes('visible=presenting_home'),'visible proxy uses the adopted delivery visit ID');
 dispose1();
 // Fallback when delivery returned enabled:false.
 calls.length=0;
 nextAdopted={visit:view,ok:Promise.resolve(false)};
 const dispose2=installInventory(doc,{
  sendRequest:p=>{calls.push(p);},
  subscribe:fn=>{fn();return ()=>{};},
  Observer:FakeObserver,dwellMs:5,batchMs:5,
  takeDeliveryVisit:()=>{const x=nextAdopted;nextAdopted=null;return x;},
 });
 await new Promise(r=>setTimeout(r,20));
 assert.equal(calls.length,1,'falls back to passive visit GET if delivery did not record');
 assert.ok(calls[0].includes('observe='+view)&&!calls[0].includes('visible='));
 dispose2();
});

test('createActivityTracker enforces 30s inactivity window, 300s cap, and visibility flushes',async()=>{
 const {createActivityTracker}=await import('../retention-events.mjs');
 let now=0;
 const reported=[];
 const tracker=createActivityTracker({now:()=>now,hidden:false,onReport:d=>reported.push(d)});
 now=500;tracker.report();
 assert.deepEqual(reported,[],'sub-second activity is not emitted');
 now=45000;tracker.report();
 assert.deepEqual(reported,[30],'idle time stops counting after 30 seconds');
 tracker.resume();
 for(let i=0;i<15;i++){now+=25000;tracker.resume();}
 tracker.visibility(true);
 assert.deepEqual(reported,[30,300],'single report is capped at 300 seconds and flushes on hide');
 now+=60000;tracker.report();
 assert.deepEqual(reported,[30,300],'hidden time does not accumulate');
 tracker.visibility(false);now+=12400;tracker.report();
 assert.deepEqual(reported,[30,300,12]);
});
test('campaign versions use distinct reach and withhold the entire version breakdown for a small audience',async()=>{
 const stat=n=>({eligible:2*n,rendered:2*n,viewable:n,clicks:1,reached:n,measured_ids:n});
 const run=n=>sponsorshipReport(async sql=>{
   assert.match(sql,/GROUP BY revision/);
   return {rows:[{totals:stat(21),breakdown:[],versions:[{revision:'10',...stat(n)},{revision:'2',...stat(20)}]}]};
 },id,id);
 const report=await run(10);
 assert.deepEqual(report.shareable.versions.map(v=>v.revision),[2,10]);
 assert.equal(report.shareable.versions[1].ctr_rendered,5);
 assert.equal(report.shareable.totals.reached,21);
 const small=await run(9);
 assert.equal(small.versions.length,2);
 assert.deepEqual(small.shareable.versions,[]);
 assert.equal(small.shareable.versions_suppressed,true);
});
test('web-only mode blocks mobile, direct and unattributed views and events before lookup',async()=>{
 const proof='c'.repeat(64);
 const env={PACK1_SPONSORSHIP_DELIVERY_ENABLED:'web-only',PACK1_ATTRIBUTION_SECRET:proof};
 const req=(platform,post,token=proof)=>new Request('https://example.com/v1/sponsorships'+(post?'/event':'?surface=home'),{
  method:post?'POST':'GET',headers:{'x-pack1-sponsor-platform':platform,'x-pack1-attribution-proof':token}});
 const deny=()=>{throw Error('Unexpected lookup');};
 for(const post of [false,true]){
  for(const r of ['android','ios','unknown','native_unknown',''].map(p=>req(p,post)).concat(req('web',post,''),req('web',post,'0'.repeat(64)))){
   assert.deepEqual(await handleSponsorshipServing(r,{env,query:deny,player:deny,readJson:deny}),{enabled:false,creatives:{}});
  }
 }
 const options={env,player:async()=>id,limit:async()=>{},clock:()=>now,uuid:()=>view,
  readJson:async()=>({kind:'rendered',view_id:view}),query:async(sql,params)=>{
    if(sql.includes('AS eligible FROM players'))return {rows:[{eligible:true}]};
    if(sql.includes("'sponsor_placement_checked'"))return {rows:[]};
    if(sql.includes('SELECT to_jsonb(c) AS campaign'))return {rows:[{campaign}]};
    if(sql.startsWith('WITH requested')){
      assert.equal(JSON.parse(params[1])[0].platform,'web');return {rows:[{view_id:view}]};
    }
    if(sql.startsWith('WITH issued')){
      assert.equal(params[3],true);assert.ok(sql.includes("e.event_props->>'platform'='web'"));return {rows:[{recorded:true}]};
    }
    throw Error('Unexpected query');
  }};
 assert.equal((await handleSponsorshipServing(req('web',false),options)).creatives.home_banner.view_id,view);
 assert.equal((await handleSponsorshipServing(req('web',true),options)).recorded,true);
});
