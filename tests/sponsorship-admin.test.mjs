import test from 'node:test';
import assert from 'node:assert/strict';
import {handleSponsorshipAdmin} from '../worker/sponsorship-admin.mjs';

const owner='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002';
const base='/v1/admin/sponsorships',now=Date.parse('2026-12-15T00:00:00Z');
const fixture={state:'draft',sponsor:'Fixture Cards',message:'Shop Magic',cta:'Visit sponsor',
 destination:'https://sponsor.example.com/magic',logo_path:'/assets/sponsors/fixture.webp',
 starts_at:'2026-12-01T00:00:00Z',ends_at:'2026-12-31T00:00:00Z',inventory:['format_home:powered-cube','daily_result:powered-cube'],price_cents:4900};
const call=(path,method,body,query,role='owner',who=owner)=>handleSponsorshipAdmin(new Request('https://example.com'+path,{method,
 ...(body===undefined?{}:{body:JSON.stringify(body),headers:{'content-type':'application/json'}})}),query,r=>r.json(),who,role,{clock:()=>now,newId:()=>id});
const forbidden=async()=>{throw Error('Unexpected database call');};
const row=(campaign,revision=1)=>({campaign:{...campaign,revision,created_at:'2026-11-29T00:00:00Z',updated_at:'2026-11-29T00:00:00Z'}});
test('only authenticated owner reaches any management route',async()=>{
  for(const [path,method,body] of [[base,'GET',undefined],[base,'POST',{campaign:fixture}],[base+'/'+id,'GET',undefined],
    [base+'/'+id,'POST',{expected_revision:1,campaign:fixture}]]){
    for(const role of ['admin',undefined,null,'guest']){
      const actualRole=role===undefined?'guest':role;
      await assert.rejects(call(path,method,body,forbidden,actualRole),{status:403});
    }
    await assert.rejects(call(path,method,body,forbidden,'owner','invalid'),{status:403});
  }
});
test('create requires draft and server-generated ID; DB write and audit share one statement',async()=>{
  let calls=0;
  const query=async(sql,args)=>{
    calls++;
    assert.match(sql,/INSERT INTO public\.pack1_sponsorship_campaigns/);
    assert.match(sql,/INSERT INTO public\.pack1_sponsorship_campaign_events/);
    assert.match(sql,/role='owner'/);
    assert.equal(args[1],owner);
    const c=JSON.parse(args[0]);
    assert.equal(c.id,id);assert.equal(c.state,'draft');
    return {rows:[row(c)]};
  };
  const result=await call(base,'POST',{campaign:fixture},query);
  assert.equal(calls,1);assert.equal(result.campaign.revision,1);
  assert.equal(result.campaign.previews[0].disclosure,'Powered Cube sponsored by Fixture Cards');
  await assert.rejects(call(base,'POST',{campaign:{...fixture,state:'scheduled'}},forbidden),{status:400});
  await assert.rejects(call(base,'POST',{campaign:{...fixture,id}},forbidden),{status:400});
});
test('update uses revision compare-and-set, owner recheck, audit and archived guard',async()=>{
  const result=await call(base+'/'+id,'POST',{expected_revision:1,campaign:{...fixture,state:'scheduled'}},async(sql,args)=>{
    assert.match(sql,/c\.revision=\$3::integer/);assert.match(sql,/c\.state<>'archived'/);
    assert.match(sql,/role='owner'/);assert.match(sql,/INSERT INTO public\.pack1_sponsorship_campaign_events/);
    assert.deepEqual(args.slice(1),[owner,1]);
    return {rows:[row(JSON.parse(args[0]),2)]};
  });
  assert.equal(result.campaign.status,'active');assert.equal(result.campaign.revision,2);
  await assert.rejects(call(base+'/'+id,'POST',{expected_revision:1,campaign:fixture},async()=>({rows:[]})),{status:409,code:'sponsorship_revision_conflict'});
  await assert.rejects(call(base+'/'+id,'POST',{expected_revision:1,campaign:fixture},async()=>{throw Object.assign(Error('private payload'),{pgCode:'23P01'});}),
    error=>error.status===409&&error.code==='sponsorship_overlap'&&!error.message.includes('private'));
  await assert.rejects(call(base+'/'+id,'POST',{expected_revision:0,campaign:fixture},forbidden),{status:400});
});
test('owner-only pagination is bounded and returns preview not a live booking',async()=>{
  const result=await call(base+'?offset=100','GET',undefined,async(sql,args)=>{
    assert.match(sql,/role='owner'/);assert.deepEqual(args,[owner,101,100]);
    return {rows:Array.from({length:101},()=>({campaign:JSON.stringify({...fixture,id,revision:1})}))};
  });
  assert.equal(result.campaigns.length,100);assert.equal(result.next_offset,200);
  assert.equal(result.campaigns[0].status,'draft');
  await assert.rejects(call(base+'?offset=-1','GET',undefined,forbidden),{status:400});
  await assert.rejects(call(base+'/'+id,'GET',undefined,async()=>({rows:[]})),{status:404});
  await assert.rejects(call(base,'DELETE',undefined,forbidden),{status:404});
});

test('owner can persist approved presenting artwork and explicit leaderboard reservation',async()=>{
 const inventory=['home_banner','format_home:mixed','format_home:latest','format_home:powered-cube','daily_result:mixed','daily_result:latest','daily_result:powered-cube','presenting_home','leaderboard'];
 const presentation={variant:'presenting-v1',desktop_banner_path:'/assets/sponsors/fixture-desktop.png',mobile_banner_path:'/assets/sponsors/fixture-mobile.png'};
 const result=await call(base,'POST',{campaign:{...fixture,inventory,presentation}},async(sql,args)=>{
  assert.match(sql,/presentation jsonb/);
  const c=JSON.parse(args[0]);assert.deepEqual(c.presentation,presentation);
  return {rows:[row(c)]};
 });
 assert.deepEqual(result.campaign.presentation,presentation);
 assert.ok(result.campaign.previews.some(c=>c.placement==='leaderboard'));
});
