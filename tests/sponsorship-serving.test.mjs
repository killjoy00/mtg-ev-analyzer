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

test('passive checks are scoped and never issue creatives, even with delivery enabled',async()=>{
 const writes=[];
 const observe=(extra='',env={})=>handleSponsorshipServing(new Request('https://example.com/v1/sponsorships?surface=home&layout=presenting-v1&observe='+view+extra),{
  env,player:async()=>id,limit:async()=>{},query:async(sql,params)=>{
   if(sql.includes('AS eligible FROM players'))return {rows:[{eligible:true}]};
   assert.match(sql,/sponsor_placement_checked/);
   assert.doesNotMatch(sql,/sponsor_eligible|sponsor_viewable|pack1_sponsorship_campaigns/);
   writes.push(params);return {rows:[]};
  }});
 assert.deepEqual(await observe(),{enabled:false,creatives:{}});
 assert.equal(JSON.parse(writes[0][1]).length,5);
 assert.deepEqual(writes[0].slice(2),['unknown','eligible',view,'visit']);
 await observe('&visible=home_banner,home_banner',{PACK1_SPONSORSHIP_DELIVERY_ENABLED:'1'});
 assert.deepEqual(JSON.parse(writes[1][1]),['home_banner']);
 assert.equal(writes[1][5],'visible');
 await observe('&visible=leaderboard');
 await observe('',{PACK1_INVENTORY_DISABLED:'1'});
 assert.equal(writes.length,2);
 await assert.rejects(observe('&observe='+view),/Invalid observation/);
});
