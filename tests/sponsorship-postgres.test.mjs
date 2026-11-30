// Local fixture only, after real migration application.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {handleSponsorshipAdmin} from '../worker/sponsorship-admin.mjs';
import {handleSponsorshipServing} from '../worker/sponsorship-serving.mjs';
import {sponsorshipReport} from '../worker/sponsorship-report.mjs';
test('real campaign API and schema serialize exclusive reservations and audit writes',{skip:!process.env.PACK1_TEST_DATABASE_URL},async()=>{
  const {fixturePool}=await import('./support/postgres-fixture.mjs');
  const pool=fixturePool(),q=(sql,args)=>pool.query(sql,args);
  const actor=randomUUID(),ids=[],path='/v1/admin/sponsorships';
  let ownerCreated=false,userCreated=false;const guest=randomUUID(),otherGuest=randomUUID();let guestCreated=false;
  const fixture={state:'draft',sponsor:'Fixture Cards',message:'Shop Magic',cta:'Visit sponsor',
    destination:'https://example.com/',logo_path:'/assets/sponsors/fixture.webp',
    starts_at:'2037-12-01T00:00:00Z',ends_at:'2037-12-31T00:00:00Z',
    inventory:['format_home:powered-cube','daily_result:powered-cube'],price_cents:4900};
  const call=(suffix,method,body,who=actor,role='owner')=>handleSponsorshipAdmin(
    new Request('https://example.com'+path+suffix,{method,...(body===undefined?{}:{body:JSON.stringify(body),headers:{'content-type':'application/json'}})}),
    q,r=>r.json(),who,role,{clock:()=>Date.parse('2037-12-15T00:00:00Z')});
  const create=async(patch={})=>{const r=await call('','POST',{campaign:{...fixture,...patch}});ids.push(r.campaign.id);return r.campaign;};
  const schedule=(row,patch={})=>call('/'+row.id,'POST',{campaign:{...fixture,...patch,state:'scheduled'},expected_revision:row.revision});
  try{
    assert.equal((await q("SELECT count(*)::int n FROM pg_constraint WHERE conrelid='public.pack1_sponsorship_campaigns'::regclass AND contype='x'")).rows[0].n,7);
    // This CI step runs before the other owner fixture. Never displace an existing owner.
    assert.equal((await q("SELECT count(*)::int n FROM pack1_admins WHERE role='owner'")).rows[0].n,0);
    await q('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)',[actor,'Fixture Sponsor Owner',actor+'@example.invalid']);userCreated=true;
    await q("INSERT INTO pack1_admins(auth_user_id,role) VALUES($1,'owner')",[actor]);ownerCreated=true;
    const [a,b]=await Promise.all([create(),create()]);
    const competing=await Promise.allSettled([schedule(a),schedule(b)]);
    assert.equal(competing.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(competing.find(x=>x.status==='rejected').reason.code,'sponsorship_overlap');
    const winner=competing.find(x=>x.status==='fulfilled').value.campaign;
    assert.equal(winner.status,'active');assert.equal(winner.revision,2);
    const loser=winner.id===a.id?b:a;
    assert.equal((await call('/'+loser.id,'GET')).campaign.revision,1);
    assert.equal((await q('SELECT count(*)::int n FROM pack1_sponsorship_campaign_events WHERE campaign_id=$1',[winner.id])).rows[0].n,2);
    assert.equal((await q('SELECT count(*)::int n FROM pack1_sponsorship_campaign_events WHERE campaign_id=$1',[loser.id])).rows[0].n,1);
    await assert.rejects(call('/'+winner.id,'POST',{campaign:fixture,expected_revision:1}),{code:'sponsorship_revision_conflict'});
    const home=await create({inventory:['home_banner']});
    assert.equal((await schedule(home,{inventory:['home_banner']})).campaign.status,'active');
    const adjacent=await create({starts_at:fixture.ends_at,ends_at:'2038-01-30T00:00:00Z'});
    await schedule(adjacent,{starts_at:fixture.ends_at,ends_at:'2038-01-30T00:00:00Z'});
    await assert.rejects(call('','GET',undefined,actor,'admin'),{status:403});
    const paused=await call('/'+winner.id,'POST',{campaign:{...fixture,state:'paused'},expected_revision:2});
    assert.equal(paused.campaign.status,'paused');
    assert.equal((await schedule(loser)).campaign.status,'active');
    const list=await call('','GET');assert.equal(list.campaigns.length,4);
    // Use actual database time for delivery; scheduling tests use a fixed clock.
    const active=await create({inventory:['home_banner'],starts_at:new Date(Date.now()-60000).toISOString(),ends_at:new Date(Date.now()+3600000).toISOString()});
    await schedule(active,{inventory:['home_banner'],starts_at:active.starts_at,ends_at:active.ends_at});
    await q('INSERT INTO players(id,display_name) VALUES($1,$2),($3,$4)',[guest,'Sponsor contract guest',otherGuest,'Sponsor contract second guest']);guestCreated=true;
    const env={PACK1_SPONSORSHIP_DELIVERY_ENABLED:'1'};
    const serve=(url,who=guest,body)=>handleSponsorshipServing(new Request('https://example.com/v1/sponsorships'+url,
      body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{}),
      {query:q,player:async()=>who,readJson:r=>r.json(),env,limit:async()=>{}});
    const response=await serve('?surface=home'),creative=response.creatives.home_banner;
    assert.equal(creative.campaign_id,active.id);assert.equal(creative.price_cents,undefined);
    const event=(kind,who=guest)=>serve('/event',who,{kind,view_id:creative.view_id});
    assert.equal((await event('viewable')).recorded,false,'viewability requires render');
    assert.equal((await event('rendered',otherGuest)).recorded,false,'another player cannot claim the view');
    assert.equal((await event('rendered')).recorded,true);
    assert.equal((await event('rendered')).recorded,false,'render retries deduplicate');
    assert.equal((await event('viewable')).recorded,true);
    assert.equal((await event('click')).recorded,true);
    assert.equal((await event('click')).recorded,false);
    const report=await sponsorshipReport(q,active.id,actor);
    assert.deepEqual(report.totals,{eligible:1,rendered:1,viewable:1,clicks:1,reached:1,measured_ids:1,ctr_rendered:100});
    assert.equal(report.shareable,null,'small audience cannot be exported');
  }finally{
    try{
      if(guestCreated){await q('DELETE FROM analytics_events WHERE player_id=ANY($1::uuid[])',[[guest,otherGuest]]);await q('DELETE FROM players WHERE id=ANY($1::uuid[])',[[guest,otherGuest]]);}
      if(ids.length){await q('DELETE FROM public.pack1_sponsorship_campaign_events WHERE campaign_id=ANY($1::uuid[])',[ids]);await q('DELETE FROM public.pack1_sponsorship_campaigns WHERE id=ANY($1::uuid[])',[ids]);}
      if(ownerCreated)await q('DELETE FROM pack1_admins WHERE auth_user_id=$1',[actor]);
      if(userCreated)await q('DELETE FROM neon_auth."user" WHERE id=$1',[actor]);
    }finally{await pool.end();}
  }
});
