import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {importPresentingDraft,verifyPublishedArt,packageDefaults,campaignFields,localCampaignDate,campaignDateISO,campaignPriceDollars,campaignPriceCents,sponsorReportHtml} from '../admin/sponsorships.mjs';
import {adminArea,overviewMarkup} from '../admin/overview.mjs';
import {adminPath} from '../edge/gateway.mjs';
test('package defaults preserve approved scope and pricing',()=>{
  assert.deepEqual(packageDefaults('powered-cube'),{inventory:['format_home:powered-cube','daily_result:powered-cube'],price_cents:4900});
  assert.equal(packageDefaults('all').inventory.length,7);
  assert.equal(packageDefaults('all').price_cents,9900);
  assert.deepEqual(packageDefaults('launch'),{inventory:['home_banner','format_home:latest','daily_result:latest'],price_cents:7900});
  assert.throws(()=>packageDefaults('unknown'));
  assert.equal(campaignFields({id:'private',sponsor:'Fixture'}).id,undefined);
});
test('management is owner-only and off by default in navigation',()=>{
  assert.equal(adminArea('?area=sponsorships'),'sponsorships');
  assert.doesNotMatch(overviewMarkup({role:'admin',sponsorships:true}),/area=sponsorships/);
  assert.doesNotMatch(overviewMarkup({role:'owner'}),/area=sponsorships/);
  assert.doesNotMatch(overviewMarkup({role:'owner',sponsorships:true}),/area=sponsorships/);
  const admin=readFileSync(new URL('../admin/admin.mjs',import.meta.url),'utf8');
  assert.match(admin,/role==='owner'&&sponsorships\?\[\['sponsorships','Sponsorships'\]\]/);
  assert.match(admin,/if\(area==='sponsorships'\)\{if\(access.role!=='owner'\)/);
});
test('gateway allows only explicit management methods and paths',()=>{
  const base='/v1/admin/sponsorships',id='00000000-0000-4000-8000-000000000001';
  for(const p of [base,base+'/'+id])for(const m of ['GET','POST'])assert.equal(adminPath(p,m),true);
  assert.equal(adminPath(base,'DELETE'),false);
  assert.equal(adminPath(base+'/other','GET'),false);
});

test('campaign price entry uses dollars and converts exact cents without rounding',()=>{
  for(const [text,cents] of [['49',4900],['49.99',4999],['0.29',29],['.5',50],['0',0],['1000000.00',100000000]])assert.equal(campaignPriceCents(text),cents);
  for(const cents of [0,1,29,2900,4900,5900,7900,9900,14900,100000000])assert.equal(campaignPriceCents(campaignPriceDollars(cents)),cents);
  for(const invalid of ['', '-1', '1.999', '1e3', 'Infinity', '1000000.01', '$49', '1,000'])assert.throws(()=>campaignPriceCents(invalid));
});
test('local campaign date entry preserves stored instants and rejects clock-change ambiguity',()=>{
  const prior=process.env.TZ;
  try{
    process.env.TZ='America/Chicago';
    assert.equal(localCampaignDate('2026-12-01T08:00:00.000Z'),'2026-12-01T02:00');
    assert.equal(campaignDateISO('2026-12-01T09:30'),'2026-12-01T15:30:00.000Z');
    assert.equal(campaignDateISO('2026-07-01T09:30'),'2026-07-01T14:30:00.000Z');
    assert.equal(campaignDateISO('2026-12-01T02:00','2026-12-01T08:00:13.123Z'),'2026-12-01T08:00:13.123Z');
    assert.equal(campaignDateISO('2026-11-01T01:30','2026-11-01T07:30:00.000Z'),'2026-11-01T07:30:00.000Z');
    for(const invalid of ['','2026-02-30T09:30','2026-03-08T02:30','2026-11-01T01:30','2026-12-01T24:00'])assert.throws(()=>campaignDateISO(invalid));
    process.env.TZ='UTC';assert.equal(campaignDateISO('2026-12-01T09:30'),'2026-12-01T09:30:00.000Z');
  }finally{if(prior===undefined)delete process.env.TZ;else process.env.TZ=prior;}
});

test('printable sponsor report uses only approved aggregates and suppresses small rows',()=>{
 const campaign={sponsor:'Fixture <script>alert(1)</script>',starts_at:'2026-12-01T08:00:00Z',ends_at:'2027-01-01T08:00:00Z',id:'private-campaign',price_cents:9000};
 const totals={measured_ids:20,rendered:40,viewable:30,reached:12,clicks:2,ctr_rendered:5};
 const html=sponsorReportHtml(campaign,{totals,breakdown_suppressed:true,breakdown:[{...totals,placement:'suppressed-private-row',measured_ids:2}]});
 assert.match(html,/Unique tracked reach/);assert.match(html,/5\.00%/);assert.match(html,/withheld to protect small samples/);
 assert.doesNotMatch(html,/<script>|private-campaign|suppressed-private-row|price_cents/);
 assert.throws(()=>sponsorReportHtml(campaign,null));assert.throws(()=>sponsorReportHtml(campaign,{totals:{...totals,measured_ids:9}}));
 assert.throws(()=>sponsorReportHtml(campaign,{totals,breakdown:[{...totals,measured_ids:2}]}));
});

test('presenting partner has explicit reservations and does not change the standard package',()=>{const normal=packageDefaults('all'),presenting=packageDefaults('presenting');assert.equal(normal.inventory.length,7);assert.equal(presenting.inventory.length,9);assert.equal(presenting.presentation.variant,'presenting-v1');assert.ok(presenting.inventory.includes('presenting_home'));assert.ok(presenting.inventory.includes('leaderboard'));assert.equal(campaignFields({presentation:presenting.presentation}).presentation.variant,'presenting-v1');});

test('campaign printable report labels both new in-app placement types',()=>{
 const totals={measured_ids:20,rendered:20,viewable:20,reached:20,clicks:0,ctr_rendered:0};
 const html=sponsorReportHtml({sponsor:'Fictional sponsor',starts_at:'2026-12-01T08:00:00Z',ends_at:'2027-01-01T08:00:00Z'},{totals,breakdown_suppressed:false,breakdown:[
 {...totals,placement:'presenting_home',platform:'web'},{...totals,placement:'leaderboard',platform:'ios'}
 ]});
 assert.match(html,/Presenting partner credit/);
 assert.match(html,/Leaderboard attribution/);
});
test('version comparison is printable without leaking suppressed rows',()=>{
 const campaign={sponsor:'Fixture',starts_at:'2026-12-01T08:00:00Z',ends_at:'2027-01-01T08:00:00Z'};
 const totals={rendered:250,measured_ids:40,viewable:210,reached:34,clicks:15,ctr_rendered:6};
 const versions=[{...totals,revision:2,rendered:140},{...totals,revision:3,rendered:110}];
 assert.match(sponsorReportHtml(campaign,{totals,versions}),/Campaign versions.*<td>140<\/td>.*<td>110<\/td>/);
 versions[1].measured_ids=1;
 assert.throws(()=>sponsorReportHtml(campaign,{totals,versions}));
 assert.doesNotMatch(sponsorReportHtml(campaign,{totals,versions,versions_suppressed:true}),/<td>140<\/td>/);
});

test('private template starts a new draft and cannot import state, identity or remote art',()=>{
  const logo_path='/assets/sponsors/published-'+'a'.repeat(64)+'.png';
  const draft={...packageDefaults('presenting'),state:'draft',sponsor:'Sample',cta:'Visit',message:'',destination:'https://example.com',starts_at:null,ends_at:null,logo_path,
    presentation:{variant:'presenting-v1',desktop_banner_path:logo_path,mobile_banner_path:logo_path}};
  assert.deepEqual(importPresentingDraft(draft),draft);
  for(const patch of [{id:'id'},{state:'scheduled'},{inventory:['leaderboard']},{price_cents:-1},{destination:'javascript:alert(1)'},{logo_path:'https://example.com/x.png'},{starts_at:'2028-03-03'},{presentation:{...draft.presentation,dark_logo_path:'/remote'}}]){
    assert.throws(()=>importPresentingDraft({...draft,...patch}));
  }
});
test('only scheduling verifies each published image once and rejects missing or replaced artwork',async()=>{
  const logo_path='/assets/sponsors/published-ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.png';
  const campaign={logo_path,state:'scheduled',presentation:{desktop_banner_path:logo_path,mobile_banner_path:logo_path}};
  const png=body=>new Response(body,{headers:{'content-type':'image/png'}});
  let count=0;
  const read=async(path,opts)=>{count++;assert.equal(path,logo_path);assert.equal(opts.credentials,'omit');return png('abc');};
  for(const state of ['draft','paused','archived'])await verifyPublishedArt({...campaign,state},read);
  await verifyPublishedArt(campaign,read);
  assert.equal(count,1);
  for(const response of [png('abcd'),new Response('',{status:404}),new Response('abc')]){
    await assert.rejects(verifyPublishedArt(campaign,async()=>response),/artwork could not be verified/);
  }
});
