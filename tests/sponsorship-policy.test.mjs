import test from 'node:test';
import assert from 'node:assert/strict';
import {INVENTORY,ALL_INVENTORY,normalizeCampaign,campaignStatus,bookingConflicts,assertBookable,previewCreative,selectSponsorCreatives} from '../worker/sponsorship-policy.mjs';

const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const base={id:id(1),state:'scheduled',sponsor:'Fixture Cards',message:'Shop for your next draft.',cta:'Visit sponsor',
  destination:'https://sponsor.example.com/magic?utm_campaign=fixture',logo_path:'/assets/sponsors/fixture.webp',
  starts_at:'2026-12-01T00:00:00-08:00',ends_at:'2026-12-31T00:00:00-08:00',price_cents:4900,
  inventory:['format_home:powered-cube','daily_result:powered-cube']};
const campaign=(patch={})=>({...base,...patch});
const middle=Date.parse('2026-12-15T00:00:00Z');
test('normalize exact inventory and offset-aware half-open time windows',()=>{
  const c=normalizeCampaign(campaign({inventory:[...base.inventory].reverse()}));
  assert.equal(c.starts_at,'2026-12-01T08:00:00.000Z');
  assert.equal(c.ends_at,'2026-12-31T08:00:00.000Z');
  assert.deepEqual(c.inventory,base.inventory);
  assert.equal(campaignStatus(c,Date.parse(c.starts_at)-1),'upcoming');
  assert.equal(campaignStatus(c,Date.parse(c.starts_at)),'active');
  assert.equal(campaignStatus(c,Date.parse(c.ends_at)-1),'active');
  assert.equal(campaignStatus(c,Date.parse(c.ends_at)),'expired');
  for(const state of ['draft','paused','archived'])assert.equal(campaignStatus(normalizeCampaign(campaign({state})),middle),state);
});
test('reject invalid input, malformed time, unsafe links and logo paths',()=>{
  for(const patch of [
    {id:'bad'},{state:'active'},{price_cents:-1},{price_cents:49.99},
    {inventory:[]},{inventory:['all']},{inventory:['home_banner','home_banner']},
    {inventory:['practice']},{starts_at:'2026-12-01T00:00:00'},{starts_at:'2026-11-31T00:00:00Z'},
    {starts_at:'2026-12-01T24:00:00Z'},{ends_at:base.starts_at},
    {destination:'javascript:alert(1)'},{destination:'http://example.com'},
    {destination:'https://user:password@example.com'},{destination:'https://127.0.0.1/'},
    {destination:'https://example.com:8080/'},{destination:'https://foo.local/'},
    {destination:'https://example.com\\@attacker.test/'},
    {logo_path:'https://example.com/logo.png'},{logo_path:'/assets/sponsors/../logo.png'},
    {logo_path:'/assets/sponsors/fixture.svg'},{logo_path:'/assets/sponsors/fixture.webp?x=1'},
    {sponsor:''},{message:'x'.repeat(141)},{cta:'\n'},{extra:'private'}]){
    assert.throws(()=>normalizeCampaign(campaign(patch)),{status:400},JSON.stringify(patch));
  }
});
test('exclusive inventory conflicts only in the same slot and overlapping time',()=>{
  const other=campaign({id:id(2),inventory:['home_banner',base.inventory[0]]});
  assert.deepEqual(bookingConflicts(base,[other]),[{campaign_id:other.id,inventory:[base.inventory[0]]}]);
  assert.throws(()=>assertBookable(base,[other]),{status:409,code:'sponsorship_overlap'});
  assert.deepEqual(bookingConflicts(base,[campaign({id:id(2),inventory:['home_banner']})]),[]);
  assert.deepEqual(bookingConflicts(base,[campaign({id:id(2),starts_at:base.ends_at,ends_at:'2027-01-30T00:00:00-08:00'})]),[]);
  assert.deepEqual(bookingConflicts(base,[campaign({id:id(2),state:'paused'})]),[]);
  assert.deepEqual(bookingConflicts(campaign({state:'draft'}),[other]),[]);
  assert.deepEqual(bookingConflicts(base,[base]),[]);
});
test('all-format reservation conflicts with any included format, not unbooked banner',()=>{
  const all=campaign({id:id(2),inventory:INVENTORY.filter(x=>x!=='home_banner')});
  assert.equal(bookingConflicts(base,[all])[0].inventory.length,2);
  assert.deepEqual(bookingConflicts(campaign({inventory:['home_banner']}),[all]),[]);
});
test('preview names each actual sponsored format and does not expose price',()=>{
  for(const [slot,name] of [['format_home:mixed','Draft Run'],['daily_result:powered-cube','Powered Cube'],['format_home:latest','Latest Set']]){
    const result=previewCreative(campaign({inventory:[slot]}),slot);
    assert.equal(result.disclosure,name+' sponsored by Fixture Cards');
    assert.equal(result.price_cents,undefined);
    assert.equal(result.starts_at,undefined);
  }
  assert.equal(previewCreative(campaign({inventory:['home_banner']}),'home_banner').disclosure,'Paid sponsorship by Fixture Cards');
  assert.equal(previewCreative(campaign({inventory:INVENTORY}),'home_banner').disclosure,'All three Dailies sponsored by Fixture Cards');
  assert.throws(()=>previewCreative(base,'home_banner'),{status:400});
});
test('delivery policy defaults off; any uncertain membership is ineligible',()=>{
  for(const opts of [{},{enabled:true},{enabled:true,adsAllowed:false},{enabled:true,adsAllowed:null},{enabled:true,adsAllowed:'true'},{enabled:false,adsAllowed:true}]){
    assert.deepEqual(selectSponsorCreatives([base],{...opts,now:middle}),{});
  }
  const opts={enabled:true,adsAllowed:true,now:middle};
  for(const state of ['draft','paused','archived'])assert.deepEqual(selectSponsorCreatives([campaign({state})],opts),{});
  assert.deepEqual(selectSponsorCreatives([base],{...opts,now:Date.parse(base.ends_at)}),{});
  assert.deepEqual(selectSponsorCreatives([base],{...opts,now:Date.parse(base.starts_at)-1}),{});
  assert.deepEqual(selectSponsorCreatives([campaign({logo_path:'/unsafe'})],opts),{});
});
test('three compact format sponsors and one independent general banner coexist',()=>{
  const records=[base,campaign({id:id(2),inventory:['format_home:mixed','daily_result:mixed']}),
    campaign({id:id(3),inventory:['format_home:latest','daily_result:latest']}),
    campaign({id:id(4),inventory:['home_banner']})];
  const actual=selectSponsorCreatives(records,{enabled:true,adsAllowed:true,now:middle});
  assert.equal(Object.keys(actual).length,7);
  assert.equal(actual.home_banner.campaign_id,id(4));
  assert.equal(actual['format_home:powered-cube'].campaign_id,id(1));
  assert.equal(actual['daily_result:latest'].campaign_id,id(3));
});
test('corrupt overlaps fail closed for affected slots; no arbitrary winner',()=>{
  const other=campaign({id:id(2),inventory:['home_banner','format_home:powered-cube']});
  const opts={enabled:true,adsAllowed:true,now:middle};
  const result=selectSponsorCreatives([base,other],opts);
  assert.equal(result['format_home:powered-cube'],undefined);
  assert.equal(result.home_banner.campaign_id,id(2));
  assert.equal(result['daily_result:powered-cube'].campaign_id,id(1));
  assert.deepEqual(selectSponsorCreatives([base,base],opts),{});
});

test('uploaded logos are canonical bounded PNG raster data',async()=>{
  const {deflateSync}=await import('node:zlib');
  const crc=bytes=>{let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;};
  const chunk=(name,data)=>{const type=Buffer.from(name),len=Buffer.alloc(4),sum=Buffer.alloc(4);len.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([type,data])));return Buffer.concat([len,type,data,sum]);};
  const header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;
  const parts=[Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('tEXt',Buffer.from('meta\\0not retained')),chunk('IDAT',deflateSync(Buffer.from([0,1,2,3,255]))),chunk('IEND',Buffer.alloc(0))];
  const raw='data:image/png;base64,'+Buffer.concat(parts).toString('base64');
  const c=normalizeCampaign(campaign({logo_path:raw}));
  assert.equal(c.logo_path,'data:image/png;base64,'+Buffer.concat(parts.filter((_,i)=>i!==2)).toString('base64'));
  assert.throws(()=>normalizeCampaign(campaign({logo_path:'data:image/png;base64,AAAA'})),{status:400});
  assert.throws(()=>normalizeCampaign(campaign({logo_path:'data:image/svg+xml;base64,AAAA'})),{status:400});
  assert.throws(()=>normalizeCampaign(campaign({logo_path:'data:image/png;base64,'+'A'.repeat(65536)})),{status:400});
});

test('presenting layout requires an explicit complete reservation; older clients keep standard slots',()=>{
  const presentation={variant:'presenting-v1',desktop_banner_path:'/assets/sponsors/fixture-desktop.png',mobile_banner_path:'/assets/sponsors/fixture-mobile.png'};
  const partner=campaign({inventory:ALL_INVENTORY,presentation});
  const opts={enabled:true,adsAllowed:true,now:middle};
  assert.deepEqual(Object.keys(selectSponsorCreatives([partner],opts)),INVENTORY);
  assert.equal(selectSponsorCreatives([partner],opts).home_banner.presentation,undefined);
  const selected=selectSponsorCreatives([partner],{...opts,presenting:true});
  assert.deepEqual(Object.keys(selected),['home_banner','daily_result:mixed','daily_result:powered-cube','daily_result:latest','presenting_home','leaderboard']);
  assert.equal(selected.home_banner.presentation.mobile_banner_path,presentation.mobile_banner_path);
  assert.equal(selected.presenting_home.campaign_id,id(1));
  assert.equal(selected.leaderboard.campaign_id,id(1));
  const noBoard=campaign({inventory:ALL_INVENTORY.filter(s=>s!=='leaderboard'),presentation});
  assert.equal(selectSponsorCreatives([noBoard],{...opts,presenting:true}).leaderboard,undefined);
  assert.equal(selectSponsorCreatives([campaign({inventory:INVENTORY})],{...opts,presenting:true}).presenting_home,undefined);
  assert.equal(selectSponsorCreatives([partner,campaign({id:id(2),inventory:['format_home:mixed']})],{...opts,presenting:true}).presenting_home,undefined);
  for(const patch of [{inventory:INVENTORY},{inventory:ALL_INVENTORY.filter(s=>s!=='daily_result:latest')},{presentation:null},
    {presentation:{...presentation,mobile_banner_path:'https://tracking.invalid/banner.png'}},{presentation:{...presentation,unknown:'bad'}}]){
    assert.throws(()=>normalizeCampaign({...partner,...patch}),{status:400});
  }
  assert.equal(bookingConflicts(partner,[campaign({id:id(2),inventory:ALL_INVENTORY,presentation})])[0].inventory.length,9);
});
