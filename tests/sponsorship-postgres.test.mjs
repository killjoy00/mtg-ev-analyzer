// Local fixture only, after real migration application.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {handleSponsorshipAdmin} from '../worker/sponsorship-admin.mjs';
import {handleSponsorshipServing} from '../worker/sponsorship-serving.mjs';
import {sponsorshipReport} from '../worker/sponsorship-report.mjs';
import {issueAccountSession,digest} from '../worker/account-session.mjs';
import {requireOwnedPlayerSession} from '../worker/account-identity.mjs';
import {PATREON_POLICY} from '../patreon-policy.mjs';
import {APPLE_IAP_PROVIDER} from '../worker/apple-subscription-policy.mjs';
import {GOOGLE_PLAY_PROVIDER} from '../worker/google-play-subscription-policy.mjs';
test('real campaign API and schema serialize exclusive reservations and audit writes',{skip:!process.env.PACK1_TEST_DATABASE_URL},async()=>{
  const {fixturePool}=await import('./support/postgres-fixture.mjs');
  const pool=fixturePool(),q=(sql,args)=>pool.query(sql,args);
  const ids=[],path='/v1/admin/sponsorships';
  let actor;const guest=randomUUID(),otherGuest=randomUUID(),memberAuth=randomUUID();let guestCreated=false,memberCreated=false;
  const fixture={state:'draft',sponsor:'Fixture Cards',message:'Shop Magic',cta:'Visit sponsor',
    destination:'https://example.com/',logo_path:'/assets/sponsors/fixture.webp',
    starts_at:'2037-12-01T00:00:00Z',ends_at:'2037-12-31T00:00:00Z',
    inventory:['format_home:powered-cube','daily_result:powered-cube'],price_cents:4900};
  const call=(suffix,method,body,who=actor,role='owner',query=q)=>handleSponsorshipAdmin(
    new Request('https://example.com'+path+suffix,{method,...(body===undefined?{}:{body:JSON.stringify(body),headers:{'content-type':'application/json'}})}),
    query,r=>r.json(),who,role,{clock:()=>Date.parse('2037-12-15T00:00:00Z')});
  const create=async(patch={})=>{const r=await call('','POST',{campaign:{...fixture,...patch}});ids.push(r.campaign.id);return r.campaign;};
  const schedule=(row,patch={},query=q)=>call('/'+row.id,'POST',{campaign:{...fixture,...patch,state:'scheduled'},expected_revision:row.revision},actor,'owner',query);
  try{
    assert.equal((await q("SELECT count(*)::int n FROM pg_constraint WHERE conrelid='public.pack1_sponsorship_campaigns'::regclass AND contype='x'")).rows[0].n,9);
    // The existing, disposable admin-invitations suite establishes the
    // protected Owner before this test. Reuse it; never disable the guard,
    // delete its membership or create a competing Owner.
    const owners=(await q("SELECT a.auth_user_id FROM pack1_admins a JOIN neon_auth.\"user\" u ON u.id=a.auth_user_id WHERE a.role='owner' AND u.\"emailVerified\"=true")).rows;
    assert.equal(owners.length,1,'Run the local admin-invitations contract before sponsorship tests.');
    actor=owners[0].auth_user_id;
    const [a,b]=await Promise.all([create(),create()]);
    // Hold the first transaction open, and prove the second waits on the
    // statement-level advisory lock, not an exclusion-index transaction lock.
    // This is deterministic even when the old two-writer race happens to pass.
    const holder=await pool.connect();
    let waiter,pending,competing;
    try{
      waiter=await pool.connect();
      const pid=(await waiter.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      await holder.query('BEGIN');
      const first=await schedule(a,{},(sql,args)=>holder.query(sql,args));
      pending=schedule(b,{},(sql,args)=>waiter.query(sql,args)).then(
        value=>({status:'fulfilled',value}),reason=>({status:'rejected',reason}));
      let blocked=false;
      for(let i=0;i<100&&!blocked;i++){
        blocked=(await q("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND NOT granted) AS waiting",[pid])).rows[0].waiting;
        if(!blocked)await new Promise(resolve=>setTimeout(resolve,20));
      }
      assert.equal(blocked,true,'competing write must wait on the campaign advisory lock');
      await holder.query('COMMIT');
      competing=[{status:'fulfilled',value:first},await pending];
    }finally{
      try{await holder.query('ROLLBACK');if(pending)await pending;}
      finally{holder.release();waiter?.release();}
    }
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
    // Exercise a burst of real concurrent API reservations across two slots.
    // Every rejected writer must return the public conflict code and retain
    // its draft revision; only the winning reservation may add an audit row.
    const burstWindow={starts_at:'2040-12-01T00:00:00Z',ends_at:'2040-12-31T00:00:00Z'};
    const burstDrafts=await Promise.all(Array.from({length:8},()=>create(burstWindow)));
    const burst=await Promise.allSettled(burstDrafts.map(row=>schedule(row,burstWindow)));
    assert.equal(burst.filter(r=>r.status==='fulfilled').length,1);
    for(const [i,result] of burst.entries()){
      const booked=result.status==='fulfilled';
      if(!booked)assert.equal(result.reason.code,'sponsorship_overlap');
      const row=(await call('/'+burstDrafts[i].id,'GET')).campaign;
      assert.equal(row.state,booked?'scheduled':'draft');
      assert.equal(row.revision,booked?2:1);
      assert.equal((await q('SELECT count(*)::int n FROM pack1_sponsorship_campaign_events WHERE campaign_id=$1',[row.id])).rows[0].n,booked?2:1);
    }
    // Use actual database time for delivery; scheduling tests use a fixed clock.
    const active=await create({inventory:['home_banner'],starts_at:new Date(Date.now()-60000).toISOString(),ends_at:new Date(Date.now()+3600000).toISOString()});
    const liveFields={...fixture,inventory:['home_banner'],starts_at:active.starts_at,ends_at:active.ends_at};
    let live=(await schedule(active,liveFields)).campaign;
    assert.equal(live.terms_locked,true);
    const editLive=(row,patch)=>call('/'+row.id,'POST',{
      campaign:{...liveFields,state:row.state,...patch},expected_revision:row.revision,
    });
    await q('INSERT INTO players(id,display_name) VALUES($1,$2),($3,$4)',[guest,'SponsorGuest1',otherGuest,'SponsorGuest2']);guestCreated=true;
    const env={PACK1_SPONSORSHIP_DELIVERY_ENABLED:'1'};
    const serve=(url,who=guest,body,headers={})=>handleSponsorshipServing(new Request('https://example.com/v1/sponsorships'+url,
      {method:body?'POST':'GET',headers:{...headers,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})}),
      {query:q,player:async(request,_required,{readOnly}={})=>{await requireOwnedPlayerSession(request,q,who,{csrf:!readOnly});return who;},
        readJson:r=>r.json(),env,limit:async()=>{}});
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

    for(const change of [
      {sponsor:'Another Fixture'}, {starts_at:new Date(Date.now()-120000).toISOString()},
      {ends_at:new Date(Date.now()+7200000).toISOString()}, {inventory:['format_home:mixed']}, {state:'draft'},
    ])await assert.rejects(editLive(live,change),{status:409,code:'sponsorship_terms_locked'});
    live=(await editLive(live,{message:'Updated creative',logo_path:'/assets/sponsors/alternate.webp'})).campaign;
    assert.equal(live.message,'Updated creative');
    assert.equal(live.logo_path,'/assets/sponsors/alternate.webp');
    assert.deepEqual((await sponsorshipReport(q,active.id,actor)).totals,report.totals);

    const outstanding=(await serve('?surface=home')).creatives.home_banner;
    env.PACK1_SPONSORSHIP_DELIVERY_ENABLED='0';
    assert.deepEqual(await serve('?surface=home'),{enabled:false,creatives:{}},'Global stop blocks fresh issuance');
    assert.deepEqual(await serve('/event',guest,{kind:'rendered',view_id:outstanding.view_id}),
      {enabled:false,creatives:{}},'Global stop also rejects events for an existing view');
    assert.equal((await sponsorshipReport(q,active.id,actor)).totals.rendered,1,'Global stop leaves the report intact');
    env.PACK1_SPONSORSHIP_DELIVERY_ENABLED='1';

    // Use real first-party account sessions and the current membership query,
    // not a mocked membership response or the concurrent billing/attribution work.
    await q('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,true)',
      [memberAuth,'Sponsor fixture member','sponsor-'+memberAuth+'@example.invalid']);memberCreated=true;
    await q('INSERT INTO account_links(auth_user_id,player_id) VALUES($1::uuid,$2::uuid)',[memberAuth,otherGuest]);
    const session=await issueAccountSession(q,{user_id:memberAuth});
    const native={'x-pack1-mobile-account':session.token},browser={cookie:'__Host-pack1_account='+session.token,'x-pack1-csrf':session.csrf};
    const signed=(url='?surface=home',body,headers=native)=>serve(url,otherGuest,body,headers);
    const eventsFor=async()=>Number((await q("SELECT count(*)::int n FROM analytics_events WHERE player_id=$1::uuid AND event_name IN ('sponsor_eligible','sponsor_rendered','sponsor_viewable','sponsor_click')",[otherGuest])).rows[0].n);
    const freeView=(await signed()).creatives.home_banner.view_id;
    assert.equal(await eventsFor(),1,'A linked free account can receive sponsorship');
    await assert.rejects(serve('?surface=home',otherGuest),{status:401},'Linked identity cannot downgrade to guest');
    await assert.rejects(serve('?surface=home',guest,undefined,native),{status:401},'Cross-account identity is denied');
    await assert.rejects(signed('/event',{kind:'rendered',view_id:freeView},{cookie:browser.cookie}),{status:403});
    const placementEvents=async()=>Number((await q("SELECT count(*)::int n FROM analytics_events WHERE player_id=$1::uuid AND event_name='sponsor_placement_checked'",[otherGuest])).rows[0].n);
    assert.equal(await placementEvents(),4,'Existing home check observed each available slot');
    const blocked=async(label)=>{
      const before=await eventsFor(),checks=await placementEvents();
      assert.deepEqual((await signed()).creatives,{},label+' receives no creative');
      assert.equal((await signed('/event',{kind:'rendered',view_id:freeView})).recorded,false,label+' cannot record an earlier creative');
      assert.equal(await eventsFor(),before,label+' creates no new delivery event');
      assert.equal(await placementEvents(),checks+4,label+' measures only the existing home placement decision');
    };
    const supporter=PATREON_POLICY.adFreeTierIds.find(id=>!PATREON_POLICY.premiumTierIds.includes(id));
    assert.ok(supporter);
    await q(`INSERT INTO provider_accounts(auth_user_id,provider,provider_user_id,provider_campaign_id,membership_status,last_charge_status,tier_ids)
      VALUES($1::uuid,'patreon',$2,$3,'active_patron','Paid',$4::jsonb)`,[memberAuth,'sponsor-'+memberAuth,PATREON_POLICY.campaignId,JSON.stringify([supporter])]);
    await blocked('Patreon Supporter');
    await q("UPDATE provider_accounts SET tier_ids=$2::jsonb WHERE auth_user_id=$1::uuid",[memberAuth,JSON.stringify(PATREON_POLICY.premiumTierIds)]);
    await blocked('Patreon Elite');
    await q("UPDATE provider_accounts SET tier_ids='[]'::jsonb,last_synced_at=now()-interval '4 hours' WHERE auth_user_id=$1::uuid",[memberAuth]);
    await blocked('Stale membership');
    await q("UPDATE provider_accounts SET last_synced_at=now(),sync_requested_at=now() WHERE auth_user_id=$1::uuid",[memberAuth]);
    await blocked('Pending membership');
    await q("DELETE FROM provider_accounts WHERE auth_user_id=$1::uuid",[memberAuth]);
    // Both native membership providers are now present on main. Exercise
    // their existing grants only; this is a sponsorship contract, not a purchase test.
    for(const [provider,label] of [[APPLE_IAP_PROVIDER,'Apple Elite'],[GOOGLE_PLAY_PROVIDER,'Google Play Elite']]){
      await q(`INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at)
        VALUES($1::uuid,'custom_corpus',$2,$3,now()+interval '1 hour'),
          ($1::uuid,'unlimited_cube_practice',$2,$3,now()+interval '1 hour')`,[memberAuth,provider,'sponsor-fixture-'+memberAuth]);
      await blocked(label);
      await q("DELETE FROM entitlement_grants WHERE auth_user_id=$1::uuid AND provider=$2",[memberAuth,provider]);
    }
    await q(`INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at)
      VALUES($1::uuid,'custom_corpus','manual',$2,now()+interval '1 hour')`,[memberAuth,'sponsor-fixture-'+memberAuth]);
    await blocked('Provider-independent partial paid capability');
    await q("UPDATE entitlement_grants SET expires_at=now()-interval '1 second' WHERE auth_user_id=$1::uuid",[memberAuth]);
    const restored=(await signed('?surface=home',undefined,browser)).creatives.home_banner;
    assert.equal(restored.campaign_id,active.id,'Expired grants restore free eligibility');
    assert.equal((await signed('/event',{kind:'rendered',view_id:restored.view_id},browser)).recorded,true,'Valid browser CSRF permits a render');
    await q('UPDATE account_sessions SET revoked_at=now() WHERE session_hash=$1',[digest(session.token)]);
    await assert.rejects(signed(),{status:401},'Revoked native session is denied');

    // Campaign pause/revision and view TTL are independently checked at write time.
    const beforePause=(await serve('?surface=home')).creatives.home_banner;
    const pausedLive=(await editLive(live,{state:'paused'})).campaign;
    assert.equal(pausedLive.terms_locked,true);
    await assert.rejects(editLive(pausedLive,{sponsor:'Another Fixture'}),{status:409,code:'sponsorship_terms_locked'});
    assert.deepEqual((await serve('?surface=home')).creatives,{},'Pause stops new issuance');
    assert.equal((await serve('/event',guest,{kind:'rendered',view_id:beforePause.view_id})).recorded,false,'Paused campaign rejects stale events');
    await schedule(pausedLive,liveFields);
    const fresh=(await serve('?surface=home')).creatives.home_banner;
    assert.notEqual(fresh.view_id,beforePause.view_id);
    assert.equal((await serve('/event',guest,{kind:'rendered',view_id:beforePause.view_id})).recorded,false,'Resuming does not revive an old revision');
    await q("UPDATE analytics_events SET created_at=now()-interval '6 minutes' WHERE event_name='sponsor_eligible' AND event_props->>'view_id'=$1",[fresh.view_id]);
    assert.equal((await serve('/event',guest,{kind:'rendered',view_id:fresh.view_id})).recorded,false,'Expired view ID rejects events');
    // Switching to web-only must also reject outstanding native impressions.
    env.PACK1_ATTRIBUTION_SECRET='b'.repeat(64);
    const verified=platform=>({'x-pack1-attribution-proof':env.PACK1_ATTRIBUTION_SECRET,'x-pack1-sponsor-platform':platform});
    const nativeView=(await serve('?surface=home',guest,undefined,verified('ios'))).creatives.home_banner;
    env.PACK1_SPONSORSHIP_DELIVERY_ENABLED='web-only';
    const webEvent=creative=>serve('/event',guest,{kind:'rendered',view_id:creative.view_id},verified('web'));
    assert.equal((await webEvent(nativeView)).recorded,false);
    for(const platform of ['ios','android','native_unknown','unknown']){
      assert.deepEqual(await serve('?surface=home',guest,undefined,verified(platform)),{enabled:false,creatives:{}});
    }
    const webView=(await serve('?surface=home',guest,undefined,verified('web'))).creatives.home_banner;
    assert.equal((await webEvent(webView)).recorded,true);
    env.PACK1_SPONSORSHIP_DELIVERY_ENABLED='1';
    const beforeEnd=(await serve('?surface=home')).creatives.home_banner;
    // Advance the fixture through the natural end without waiting for its clock.
    await q("UPDATE pack1_sponsorship_campaigns SET ends_at=now()-interval '1 second' WHERE id=$1",[active.id]);
    assert.deepEqual((await serve('?surface=home')).creatives,{},'Ended campaign stops issuance');
    assert.equal((await serve('/event',guest,{kind:'rendered',view_id:beforeEnd.view_id})).recorded,false,'Ended campaign rejects events');
  }finally{
    try{
      if(memberCreated){
        await q('DELETE FROM entitlement_grants WHERE auth_user_id=$1::uuid',[memberAuth]);
        await q('DELETE FROM provider_accounts WHERE auth_user_id=$1::uuid',[memberAuth]);
        await q('DELETE FROM account_sessions WHERE auth_user_id=$1::uuid',[memberAuth]);
        await q('DELETE FROM account_links WHERE auth_user_id=$1::uuid',[memberAuth]);
        await q('DELETE FROM neon_auth."user" WHERE id=$1::uuid',[memberAuth]);
      }
      if(guestCreated){await q('DELETE FROM analytics_events WHERE player_id=ANY($1::uuid[])',[[guest,otherGuest]]);await q('DELETE FROM players WHERE id=ANY($1::uuid[])',[[guest,otherGuest]]);}
      if(ids.length){await q('DELETE FROM public.pack1_sponsorship_campaign_events WHERE campaign_id=ANY($1::uuid[])',[ids]);await q('DELETE FROM public.pack1_sponsorship_campaigns WHERE id=ANY($1::uuid[])',[ids]);}
    }finally{await pool.end();}
  }
});
