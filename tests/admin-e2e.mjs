// Browser contract runs in CI against the local static site and synthetic data.
import {chromium} from 'playwright';
import {runOverviewChecks} from './admin-overview-e2e.mjs';
import {runAdminStartupChecks} from './admin-startup-e2e.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {ADMIN_API_VERSION} from '../admin-api-contract.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
// Exercise the real Admin sponsorship editor with a local fixture and no live requests.
async function checkSponsorshipEditor(browser){
  const context=await browser.newContext({timezoneId:'America/Chicago',viewport:{width:390,height:844}});
  try{
    const page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto('http://127.0.0.1:4173/sponsorship-config.js');
    await page.setContent('<main id="fixture"></main>');
    await page.evaluate(async()=>{
      const {renderSponsorships}=await import('/admin/sponsorships.mjs');
      const id='00000000-0000-4000-8000-000000000001';
      const fixture={id,revision:1,status:'draft',state:'draft',sponsor:'Fixture Cards',message:'Fixture',cta:'Visit sponsor',destination:'https://example.com/',logo_path:'/assets/sponsors/fixture.webp',starts_at:'2026-12-01T08:00:00.000Z',ends_at:'2027-01-01T08:00:00.000Z',inventory:['home_banner','format_home:mixed','daily_result:mixed','format_home:powered-cube','daily_result:powered-cube','format_home:latest','daily_result:latest'],price_cents:4900};
      window.__sponsorWrites=[];
      let campaign=fixture;
      await renderSponsorships(document.getElementById('fixture'),async(path,body,method)=>{
        if(method==='POST'){
          window.__sponsorWrites.push(body);
          campaign={...campaign,...body.campaign,revision:campaign.revision+1};
          if(campaign.state==='scheduled')Object.assign(campaign,{status:'active',terms_locked:true});
          return {campaign};
        }
        return {campaigns:[campaign],next_offset:null};
      });
    });
    await page.getByText('Draft · $49.00',{exact:true}).waitFor();
    assert.match(await page.locator('.sponsor-admin-list').innerText(),/Dec 1, 2026, 2:00 AM CST/);
    await page.getByRole('button',{name:'View / edit'}).click();
    const start=page.getByLabel('Start date and time'),end=page.getByLabel('End date and time'),price=page.getByLabel('Campaign price ($ USD)',{exact:true});
    assert.equal(await start.getAttribute('type'),'datetime-local');
    assert.equal(await start.inputValue(),'2026-12-01T02:00');
    assert.equal(await end.inputValue(),'2027-01-01T02:00');
    assert.match(await page.locator('#sponsor-schedule-hint').innerText(),/Central Time/);
    assert.equal(await price.inputValue(),'49.00');
    await price.fill('49.99');
    await start.fill('2026-12-01T09:30');
    await page.getByRole('button',{name:'Save campaign'}).click();
    await page.getByText('Campaign saved.',{exact:true}).waitFor();
    const writes=await page.evaluate(()=>window.__sponsorWrites);
    assert.equal(writes.length,1);
    assert.equal(writes[0].campaign.price_cents,4999);
    assert.equal(writes[0].campaign.starts_at,'2026-12-01T15:30:00.000Z');
    assert.equal(writes[0].campaign.ends_at,'2027-01-01T08:00:00.000Z');
    assert.equal(writes[0].expected_revision,1);
    page.once('dialog',dialog=>dialog.accept());
    await page.getByLabel('Campaign state').selectOption('scheduled');
    await page.getByRole('button',{name:'Save campaign'}).click();
    await page.getByText('Active · $49.99',{exact:true}).waitFor();
    assert.ok(await start.isDisabled());
    assert.ok(await end.isDisabled());
    assert.ok(await page.getByLabel('Sponsor name',{exact:true}).isDisabled());
    assert.ok(await page.getByRole('checkbox',{name:'Daily home banner'}).isDisabled());
    assert.ok(await page.getByLabel('Message',{exact:true}).isEnabled());
    assert.equal(await page.getByLabel('Campaign state').locator('option[value=draft]').count(),0);
    await page.getByRole('button',{name:'Copy as new draft'}).click();
    assert.ok(await start.isEnabled());
    assert.equal(await price.inputValue(),'149.00');
    await page.getByRole('combobox',{name:'Campaign package'}).selectOption('all');
    await page.getByRole('button',{name:'New draft',exact:true}).click();
    assert.equal(await price.inputValue(),'99.00');
    await page.getByRole('combobox',{name:'Campaign package'}).selectOption('presenting');
    await page.getByRole('button',{name:'New draft',exact:true}).click();
    const logo=page.getByLabel('Or use a published logo path');
    await logo.fill('https://example.com/remote.png');
    assert.equal(await logo.evaluate(input=>input.checkValidity()),false);
    await logo.fill('/assets/sponsors/fixture.png');
    assert.equal(await logo.evaluate(input=>input.checkValidity()),true);
    assert.equal(await page.locator('input[name=logo_path]').inputValue(),'/assets/sponsors/fixture.png');
    assert.equal(await page.locator('form input[type=file]').evaluate(input=>input.required),false);
    await logo.fill('');
    assert.equal(await page.locator('form input[type=file]').evaluate(input=>input.required),true);
    const before=await page.evaluate(()=>window.__sponsorWrites.length);
    const path='/assets/sponsors/published-'+'a'.repeat(64)+'.png';
    const template={sponsor:'Fixture Cards',message:'',cta:'Visit fixture',destination:'https://example.com/',logo_path:path,
      inventory:await page.locator('input[name=inventory]:checked').evaluateAll(boxes=>boxes.map(b=>b.value)),
      price_cents:12500,starts_at:null,ends_at:null,state:'draft',
      presentation:{variant:'presenting-v1',desktop_banner_path:path,mobile_banner_path:path,social_channels:['bluesky']}};
    const load=data=>page.getByLabel('Partner draft file').setInputFiles({name:'draft.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
    await load({...template,state:'scheduled'});
    await page.getByText(/Your current form is unchanged/).waitFor();
    await load({...template,logo_path:'https://example.com/remote.png'});
    await page.getByRole('button',{name:'Import partner draft'}).waitFor();
    page.once('dialog',d=>d.accept());
    await load(template);
    await page.getByText(/Draft loaded locally/).waitFor();
    assert.equal(await logo.inputValue(),path);
    assert.equal(await start.inputValue(),'');
    assert.equal(await end.inputValue(),'');
    assert.equal(await price.inputValue(),'125.00');
    assert.equal(await page.getByLabel('Campaign state').locator('option').count(),1);
    assert.equal(await page.getByLabel('Bluesky question').isChecked(),true);
    assert.equal(await page.evaluate(()=>window.__sponsorWrites.length),before);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
// Exercise the Flashback calendar with a fixture API: readable Pacific dates,
// generated-day status, Owner-only editing and revision-checked writes.
async function checkFlashbackCalendar(browser){
  const context=await browser.newContext({timezoneId:'Asia/Tokyo',viewport:{width:390,height:844}});
  try{
    const page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto('http://127.0.0.1:4173/sponsorship-config.js');
    const render=async(role)=>{
      await page.setContent('<main id="fixture"></main>');
      await page.evaluate(async role=>{
        const {renderFlashbackAdmin}=await import('/admin/flashback.mjs');
        const owner=role==='owner',ev=(n,o)=>({id:'5a1f4e2c-0b7d-4c1e-9a3f-1808a000000'+n,revision:1,status:'upcoming',days_so_far:0,generated_days:0,
          can_change:owner?{details:true,end:true,delete:true}:{details:false,end:false,delete:false},updated_at:'2026-12-14T00:00:00Z',...o});
        let events=[
          ev(1,{set_id:'tla',short_name:'Avatar',title:'Flashback Draft: Avatar',start:'2027-01-05',end:'2027-01-11',status:'running',days:7,days_so_far:3,generated_days:2,can_change:owner?{details:false,end:true,delete:false}:{details:false,end:false,delete:false}}),
          ev(2,{set_id:'dsk',short_name:'Duskmourn',title:'Flashback Draft: Duskmourn',start:'2027-01-12',end:'2027-01-18',days:7}),
        ];
        window.__flashbackWrites=[];
        const view=()=>({today:'2027-01-07',can_edit:owner,max_days:28,events,sets:[{set_id:'tla',set_name:'Avatar: The Last Airbender'},{set_id:'dsk',set_name:'Duskmourn: House of Horror'},{set_id:'fin',set_name:'Final Fantasy'}]});
        await renderFlashbackAdmin(document.getElementById('fixture'),async(path,body)=>{
          if(!body)return view();
          window.__flashbackWrites.push({path,body});
          if(path.endsWith('/delete')){events=events.filter(e=>!path.includes(e.id));return view();}
          if(body.event.set_id==='fin'&&body.event.start==='2027-01-14')throw Object.assign(Error('These dates overlap another Flashback Draft. Choose different dates.'),{status:409});
          const id=path.split('/')[4];
          if(id)events=events.map(e=>e.id===id?{...e,...body.event,revision:e.revision+1}:e);
          else events=[...events,ev(3,{...body.event,title:'Flashback Draft: '+body.event.short_name,days:7})];
          return view();
        });
      },role);
      await page.getByRole('heading',{name:'Flashback Drafts'}).waitFor();
    };
    await render('admin');
    const table=await page.locator('table').innerText();
    assert.match(table,/Jan 5 – 11, 2027/);
    assert.match(table,/Running · 2 of 3 days generated/);
    assert.match(table,/Upcoming/);
    assert.match(table,/Duskmourn: House of Horror/);
    assert.doesNotMatch(table,/2027-01-|T00:00/);
    assert.equal(await page.locator('form').count(),0);
    assert.match(await page.locator('.admin-flashback').innerText(),/Only the Owner can change Flashback Drafts\./);

    await render('owner');
    await page.getByRole('button',{name:'Change end date'}).click();
    assert.ok(await page.getByLabel('Set').isDisabled());
    assert.ok(await page.getByLabel('Start date (Pacific)').isDisabled());
    const end=page.getByLabel('End date (Pacific)');
    assert.equal(await end.getAttribute('type'),'date');
    assert.equal(await end.inputValue(),'2027-01-11');
    await end.fill('2027-01-10');
    await page.getByRole('button',{name:'Save changes'}).click();
    await page.getByText('Flashback Draft saved.',{exact:true}).waitFor();
    assert.match(await page.locator('table').innerText(),/Jan 5 – 10, 2027/);

    await page.getByLabel('Set').selectOption('fin');
    await page.getByLabel('Name in title').fill('Final Fantasy');
    await page.getByLabel('Start date (Pacific)').fill('2027-01-14');
    await page.getByLabel('End date (Pacific)').fill('2027-01-20');
    assert.equal(await page.locator('#flashback-preview').innerText(),'Players see “Flashback Draft: Final Fantasy”.');
    await page.getByRole('button',{name:'Add Flashback Draft'}).click();
    await page.getByText('These dates overlap another Flashback Draft. Choose different dates.',{exact:true}).waitFor();
    assert.ok(await page.getByRole('button',{name:'Add Flashback Draft'}).isEnabled());
    await page.getByLabel('Start date (Pacific)').fill('2027-01-26');
    await page.getByLabel('End date (Pacific)').fill('2027-02-01');
    await page.getByRole('button',{name:'Add Flashback Draft'}).click();
    await page.getByText('Flashback Draft added.',{exact:true}).waitFor();
    assert.match(await page.locator('table').innerText(),/Jan 26 – Feb 1, 2027/);

    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('row',{name:/Duskmourn/}).getByRole('button',{name:'Delete'}).click();
    await page.getByText('Flashback Draft deleted.',{exact:true}).waitFor();
    assert.doesNotMatch(await page.locator('table').innerText(),/Duskmourn/);
    const writes=await page.evaluate(()=>window.__flashbackWrites);
    assert.deepEqual(writes.map(w=>w.path),[
      '/v1/admin/flashback/5a1f4e2c-0b7d-4c1e-9a3f-1808a0000001','/v1/admin/flashback','/v1/admin/flashback',
      '/v1/admin/flashback/5a1f4e2c-0b7d-4c1e-9a3f-1808a0000002/delete']);
    assert.deepEqual(writes[0].body,{event:{set_id:'tla',short_name:'Avatar',start:'2027-01-05',end:'2027-01-10'},expected_revision:1});
    assert.deepEqual(writes[3].body,{expected_revision:1});
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
const browser=await chromium.launch(process.env.CI?{headless:true,channel:'chrome'}:{headless:true});
try {
  await checkSponsorshipEditor(browser);
  await checkFlashbackCalendar(browser);
  const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:4173/admin/');
  await page.getByRole('heading',{name:'Pack One administration'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Export CSV'}).count(),0);
  const sample={exposures:40,players:35,answers:32,trophy_match_pct:37.5,average_partial_credit:65,median_seconds:12,p90_seconds:28,timed_answers:29,rerolls:5,likely_abandoned:2,mature_exposures:30,pending:1,partial_0_24:1,partial_25_49:4,partial_50_74:8,partial_75_95:7,runs:9,completed_runs:6};
  const fixture={calibration:{eligible_answers:10,matched_answers:5,rows:[{environment:'mixed',slot:'normal',model_version:'fixture-model',policy_version:'fixture-policy',model_hash:'fixture-hash',calendar_hash:'fixture-calendar',answers:5,expected_trophy_pct:60,measured_trophy_pct:40,expected_grade:80,measured_grade:70}]},generated_at:'2026-09-12T12:00:00Z',corpus_version:DRAFT_RUN_CORPUS_VERSION,filters:{start:'2026-09-01',end:'2026-09-12',environment:'all',type:'all',set:'all',version:'all',band:'all',pick:'all'},coverage:{qa_excluded:8,repeats_excluded:3,unobserved_excluded:2},summary:sample,share_funnel:{arrivals:20,visitors:17,starts:12,completions:9,start_pct:60,completion_pct:75},habit_metrics:{cohorts:[{source:'reddit',campaign:'creator_one',cohort_people:10,next_day_mature:8,next_day_returned:3,next_day_immature:2,next_day_rate:37.5,seven_day_mature:5,seven_day_returned:2,seven_day_immature:5,seven_day_rate:40,three_in_seven_mature:6,three_in_seven_reached:2,three_in_seven_immature:4,three_in_seven_rate:33.3,ever_three_in_seven_people:4,ever_three_in_seven_rate:40}],daily_health:[{day:'2026-09-12',people:4}]},groups:[...['difficulty','pick','round','set','version'].map((dimension,i)=>({...sample,dimension,label:['hard','9','8','blb','first-pack-v2 / trophy-consensus-v2 / support-ratio-v1'][i]})),...['20–39','40–59','60–79','80–100'].map((label,i)=>({...sample,dimension:'trophy_support',label,answers:[4,7,9,12][i],trophy_match_pct:[25,42.9,55.6,66.7][i]}))],sets:['blb','powered-cube'],reviews:[{...sample,puzzle_id:'a'.repeat(32),set_id:'blb',pick_number:9,model_disagreement:true}]};
  await page.addInitScript(()=>{localStorage.setItem('pack1-auth-session-v1','synthetic-admin-session');Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.__copiedText=value;}}});});
  const requests=[],publishBodies=[],usernameBodies=[],deleteBodies=[],adminControlRequests=[];
  const userId='11111111-1111-4111-8111-111111111111';
  const creatorSourceSession='33333333-3333-4333-8333-333333333333';
  const creatorId='44444444-4444-4444-8444-444444444444';
  const privateCreatorId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const privateSourcePlayerId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const privateSourceSessionId='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const retryCreatorId='55555555-5555-4555-8555-555555555555';
  const existingDailyCreatorId='66666666-6666-4666-8666-666666666666';
  const creatorPublicationBodies=[];
  const creatorPurgeBodies=[];
  const creatorImageRequests=new Map();
  let creatorChallenges=[
    {id:existingDailyCreatorId,slug:'daily-creator',creator_public_name:'Daily Creator',creator_handle:'@daily',headline:'Beat Daily Creator',source_type:'daily',source_day:'2026-09-11',source_environment:'latest',source_score:91,acquisition_source:'creator',acquisition_campaign:'daily-creator',acquisition_medium:'creator',status:'published',publication_detail:{live_verified:true},published_at:'2026-09-12T01:00:00Z',created_at:'2026-09-11T20:00:00Z',opens:12,starts:8,attempts:6,completions:6,wins:2,ties:1,losses:3,beat_percentage:33.3,average_score:84.2},
    {id:retryCreatorId,slug:'retry-creator',creator_public_name:'Retry Creator',creator_handle:null,headline:'Beat Retry Creator',source_type:'practice',source_day:null,source_environment:'mixed',source_score:82,acquisition_source:'creator',acquisition_campaign:'retry-creator',acquisition_medium:'creator',status:'failed',publication_detail:{action:'publish'},publication_error:'Synthetic dispatch failure',created_at:'2026-09-12T01:00:00Z',opens:0,starts:0,attempts:0,completions:0,wins:0,ties:0,losses:0},
  ];
  let renamedPublicUsername='Test Member',deletionFixture=null,deletionStatusFailure=false;
  let failNextCreatorRetirement=false;
  let holdDeletionStatus=false,releaseDeletionStatus=null,failDeleteAfterCommit=false;
  let holdHabitReport=false,releaseHabitReport=null,holdStaleCore=false,releaseStaleCore=null;
  let markStaleCoreHeld;const staleCoreHeld=new Promise(resolve=>{markStaleCoreHeld=resolve;});
  await page.route('**/v1/admin/team',route=>route.fulfill({json:{ok:true,members:[],invitations:[],audit:[]}}));
  await page.route('**/v1/account/session',route=>route.fulfill({json:{user:{id:'22222222-2222-4222-8222-222222222222',email:'admin@example.com'}}}));
  await page.route(/\/health\?quick=1$/,route=>route.fulfill({headers:{'x-pack1-admin-api-version':String(ADMIN_API_VERSION)},json:{ok:true,admin_api_version:ADMIN_API_VERSION,campaign_link_publish_configured:true}}));
  await page.route(/^https:\/\/packone\.pro\/creator\/[^/]+\/creator-card(?:-square)?\.png(?:\?.*)?$/,route=>{
    const pathname=new URL(route.request().url()).pathname;
    const requests=(creatorImageRequests.get(pathname)||0)+1;creatorImageRequests.set(pathname,requests);
    if(pathname.endsWith('/daily-creator/creator-card.png')&&requests===1)return route.fulfill({status:404,body:'not published yet'});
    return route.fulfill({
      status:200,contentType:'image/png',
      body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'),
    });
  });
  await page.route('**/v1/admin/**',async route=>{
    requests.push(route.request().url());
    if(new URL(route.request().url()).pathname==='/v1/admin/access')return route.fulfill({json:{ok:true,role:'admin'}});
    const requestUrl=new URL(route.request().url()),path=requestUrl.pathname,method=route.request().method();
    if(path.startsWith(`/v1/admin/users/${userId}`))adminControlRequests.push({url:route.request().url(),path,method});
    if(path==='/v1/admin/creator-challenges/resolve'&&method==='POST') {
      const body=route.request().postDataJSON();
      if(body.source_type==='daily'){
        assert.equal(body.creator_player_id,privateSourcePlayerId);
        assert.equal(body.source_session_id,privateSourceSessionId);
        return route.fulfill({json:{source:{source_session_id:privateSourceSessionId,source_type:'daily',
          creator_player_id:privateSourcePlayerId,creator_auth_user_id:'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          creator_default_name:'Private Creator',creator_profile_public:false,creator_username_owned:true,
          score:83,environment:'latest',day:'2026-10-05',decisions:8,share_id:null,
          corpus_version:DRAFT_RUN_CORPUS_VERSION,scoring_version:'support-ratio-v1'}}});
      }
      assert.equal(body.source_type,'practice');
      return route.fulfill({json:{source:{source_session_id:creatorSourceSession,source_type:'practice',creator_player_id:'77777777-7777-4777-8777-777777777777',creator_auth_user_id:null,creator_default_name:'Practice Creator',creator_profile_public:true,creator_username_owned:true,score:87,environment:'mixed',day:null,decisions:8,share_id:'abcdefabcdefabcdefabcdef',corpus_version:DRAFT_RUN_CORPUS_VERSION,scoring_version:'support-ratio-v1',difficulty_version:'draft-run-difficulty-v1',selection_version:'draft-run-selection-v1',serving_policy_version:'draft-run-serving-v1',source_components:[]}}});
    }
    if(path==='/v1/admin/creator-challenges/players'&&method==='GET')
      return route.fulfill({json:{players:[{player_id:privateSourcePlayerId,display_name:'Private Creator',
        profile_public:false,username_owned:true,linked_account:true}]}});
    if(path===`/v1/admin/creator-challenges/players/${privateSourcePlayerId}/dailies`&&method==='GET')
      return route.fulfill({json:{dailies:[{session_id:privateSourceSessionId,day:'2026-10-05',environment:'latest',score:83}]}});
    if(path==='/v1/admin/creator-challenges'&&method==='GET')return route.fulfill({json:{challenges:creatorChallenges}});
    if(path==='/v1/admin/creator-challenges'&&method==='POST') {
      const body=route.request().postDataJSON();
      const isPrivate=body.source_type==='daily';
      if(isPrivate)assert.equal(body.private_profile_consent_attested,true);
      const created={id:isPrivate?privateCreatorId:creatorId,slug:body.slug,
        creator_public_name:body.creator_public_name,creator_handle:body.creator_handle,
        headline:body.headline,creator_post_run_note:body.creator_post_run_note,
        source_type:body.source_type,source_day:isPrivate?'2026-10-05':null,
        source_environment:isPrivate?'latest':'mixed',source_score:isPrivate?83:87,
        private_profile_consent_attested:body.private_profile_consent_attested===true,
        acquisition_source:body.acquisition_source,acquisition_campaign:body.acquisition_campaign,
        acquisition_medium:body.acquisition_medium,status:'draft',publication_detail:{},
        created_at:'2026-09-12T02:00:00Z',opens:0,starts:0,attempts:0,completions:0,wins:0,ties:0,losses:0};
      creatorChallenges=[created,...creatorChallenges];
      return route.fulfill({json:{challenge:created}});
    }
    const creatorPurge=path.match(/^\/v1\/admin\/creator-challenges\/([a-f0-9-]{36})\/purge$/i);
    if(creatorPurge) {
      assert.equal(method,'POST');
      const challenge=creatorChallenges.find(item=>item.id===creatorPurge[1]);
      assert.ok(challenge&&challenge.slug.startsWith('canary-')&&challenge.publication_detail?.live_verified===true);
      const body=route.request().postDataJSON();creatorPurgeBodies.push({id:challenge.id,...body});
      assert.equal(body.confirm,challenge.slug);
      creatorChallenges=creatorChallenges.filter(item=>item.id!==challenge.id);
      return route.fulfill({json:{ok:true,removed:{id:challenge.id,slug:challenge.slug}}});
    }
    const creatorPublication=path.match(/^\/v1\/admin\/creator-challenges\/([a-f0-9-]{36})\/publication$/i);
    if(creatorPublication) {
      const challenge=creatorChallenges.find(item=>item.id===creatorPublication[1]);
      assert.ok(challenge,'creator publication fixture exists');
      if(method==='POST') {
        const body=route.request().postDataJSON();creatorPublicationBodies.push({id:challenge.id,...body});
        if(body.action==='publish') {
          challenge.status='publishing';challenge.publication_detail={action:'publish',dispatch:{state:'accepted'}};
          return route.fulfill({status:202,json:{ok:true,state:'publishing',operation:'88888888-8888-4888-8888-888888888888',challenge}});
        }
        challenge.status='retired';challenge.publication_error=null;
        if(failNextCreatorRetirement) {
          failNextCreatorRetirement=false;
          challenge.publication_detail={action:'retire',live_verified:false,workflow:{status:'completed',conclusion:'failure'}};
          challenge.publication_error='Synthetic retirement CI failed';
        } else challenge.publication_detail={action:'retire',live_verified:false};
        return route.fulfill({status:202,json:{ok:true,state:'retired',operation:'99999999-9999-4999-8999-999999999999',challenge}});
      }
      if(method==='GET') {
        if(challenge.status==='publishing'){challenge.status='published';challenge.publication_detail={action:'publish',live_verified:true};challenge.published_at='2026-09-12T03:00:00Z';}
        if(challenge.status==='retired'&&challenge.publication_detail.workflow?.conclusion!=='failure')
          challenge.publication_detail={action:'retire',live_verified:true};
        return route.fulfill({json:{state:challenge.status,live_verified:challenge.publication_detail.live_verified===true,
          workflow:challenge.publication_detail.workflow||null,purge_supported:true,challenge}});
      }
    }
    if(path==='/v1/admin/campaign-links/publish') {
      publishBodies.push(route.request().postDataJSON());
      return route.fulfill({status:202,json:{ok:true,status:'queued',slug:'new-launch',tracked_url:'https://packone.pro/?utm_source=reddit&utm_campaign=launch-week&utm_medium=social',vanity_url:'https://packone.pro/go/new-launch/'}});
    }
    if(path===`/v1/admin/users/${userId}/username`&&route.request().method()==='PATCH') {
      usernameBodies.push(route.request().postDataJSON());
      renamedPublicUsername=String(usernameBodies.at(-1).displayName);
      return route.fulfill({json:{ok:true,notification:{status:'sent'}}});
    }
    if(path===`/v1/admin/users/${userId}/deletion`&&method==='GET') {
      if(holdDeletionStatus)await new Promise(resolve=>{releaseDeletionStatus=resolve;});
      if(deletionStatusFailure)return route.fulfill({status:503,json:{error:'Synthetic deletion status outage'}});
      return route.fulfill({json:{ok:true,deletion:deletionFixture}});
    }
    if(path===`/v1/admin/users/${userId}/delete`&&method==='POST') {
      deleteBodies.push(route.request().postDataJSON());
      deletionFixture={operation_id:'44444444-4444-4444-8444-444444444444',state:'pending',initiation_source:'admin',initiated_by_admin_auth_user_id:'22222222-2222-4222-8222-222222222222',target_was_admin:false,attempts:0,error_code:null,message:'Deletion has started and is continuing.'};
      if(failDeleteAfterCommit)return route.fulfill({status:500,json:{
        error:'Request failed. Please try again.',
        deletionCommitted:true,
        operationId:deletionFixture.operation_id,
        deletion:deletionFixture,
        notification:{status:'skipped',reason:'not_requested'},
      }});
      return route.fulfill({status:202,json:{ok:true,deletion:'accepted',operationId:deletionFixture.operation_id,operation:deletionFixture}});
    }
    if(path===`/v1/admin/users/${userId}`)return route.fulfill({json:{user:{id:userId,name:'Test Member',email:'member@example.com',email_verified:true,created_at:'2026-09-01T12:00:00Z',last_active:'2026-09-18T18:00:00Z',linked:true,profile_name:renamedPublicUsername,username_owned:true,profile_public:false,is_admin:false,is_self:false,banned:false},stats:{runs:12,completed_runs:10,dailies:4,practice_runs:8,cube_runs:2,custom_runs:1,average_score:84.5,best_score:100},providers:[{provider:'patreon',membership_status:'active_patron',currently_entitled_amount_cents:500,is_free_trial:false,is_gifted:false,last_synced_at:'2026-09-18T18:00:00Z'}],entitlements:[{capability:'custom_corpus',provider:'patreon',granted_at:'2026-09-10T00:00:00Z',expires_at:null,revoked_at:null,active:true}],recent_runs:[{environment:'mixed',run_type:'Practice',answered:8,total:8,score:86,updated_at:'2026-09-18T18:00:00Z'}],recent_events:[{event_name:'game_started',event_props:{mode:'draft_run',set_id:'mixed'},created_at:'2026-09-18T17:58:00Z'}],moderation_actions:[]}});
    if(path==='/v1/admin/users'&&requestUrl.searchParams.get('page')==='2')return route.fulfill({json:{
      generated_at:'2026-09-18T19:00:00Z',summary:{total:2,new_30d:2,active_30d:1,patreon:2,paid:1,admins:1},
      total_matching:101,truncated:false,page:2,page_size:100,
      users:[{id:'99999999-9999-4999-8999-999999999999',name:'Page two member',email:'page2@example.com',
        created_at:'2026-09-01T12:00:00Z',linked:false,is_admin:false,patreon_connected:false,
        banned:false,active_entitlements:0,capabilities:[],runs:1,average_score:80}],
      play_activity:{start:'2026-09-05',end:'2026-09-18',groups:[
        {group:'signed_out',players:41,completed_runs:77,first_daily_people:30,next_day_mature:24,next_day_returned:9,next_day_immature:6,next_day_rate:37.5},
        {group:'signed_in',players:6,completed_runs:20,first_daily_people:2,next_day_mature:2,next_day_returned:2,next_day_immature:0,next_day_rate:100}
      ]}
    }});
    if(path==='/v1/admin/users') {
      const payload={generated_at:'2026-09-18T19:00:00Z',filters:{search:'',status:'all'},summary:{total:2,new_30d:2,active_30d:1,patreon:2,paid:1,admins:1},total_matching:101,truncated:true,page:1,page_size:100,users:[{id:userId,name:'Test Member',email:'member@example.com',profile_name:renamedPublicUsername,username_owned:true,email_verified:true,created_at:'2026-09-01T12:00:00Z',last_active:'2026-09-18T18:00:00Z',linked:true,is_admin:false,patreon_connected:true,banned:false,active_entitlements:1,capabilities:['custom_corpus'],runs:12,completed_runs:10,average_score:84.5,best_score:100},{id:'22222222-2222-4222-8222-222222222222',name:'Pack One Admin',email:'admin@example.com',email_verified:true,created_at:'2026-09-02T12:00:00Z',last_active:'2026-09-18T19:00:00Z',linked:false,is_admin:true,patreon_connected:true,banned:false,active_entitlements:0,capabilities:[],runs:0,completed_runs:0,average_score:null,best_score:null}],play_activity:new URL(route.request().url()).searchParams.get('activity_from')==='2026-10-01'?{start:'2026-10-01',end:'2026-10-02',corpus_version:'test',groups:[{group:'signed_out',players:1,completed_runs:1,first_daily_people:0,next_day_mature:0,next_day_returned:0,next_day_immature:0,next_day_rate:null},{group:'signed_in',players:0,completed_runs:0,first_daily_people:0,next_day_mature:0,next_day_returned:0,next_day_immature:0,next_day_rate:null}]}:{start:'2026-09-05',end:'2026-09-18',corpus_version:'test',groups:[{group:'signed_out',players:41,completed_runs:77,first_daily_people:30,next_day_mature:24,next_day_returned:9,next_day_immature:6,next_day_rate:37.5},{group:'signed_in',players:6,completed_runs:20,first_daily_people:2,next_day_mature:2,next_day_returned:2,next_day_immature:0,next_day_rate:100}]}};
      const rangeFrom=requestUrl.searchParams.get('activity_from');
      if(rangeFrom&&rangeFrom!=='2026-10-01') {
        payload.play_activity.start=rangeFrom;
        payload.play_activity.end=requestUrl.searchParams.get('activity_to')||rangeFrom;
      }
      const sort=requestUrl.searchParams.get('sort')||'last_active';
      const direction=requestUrl.searchParams.get('direction')||'desc';
      payload.sort={column:sort,direction};
      if(sort==='runs'&&direction==='asc')payload.users.reverse();
      return route.fulfill({json:payload});
    }
    if(route.request().url().includes('/corpus'))return route.fulfill({json:{corpus_version:'fixture-version',gate_version:'corpus-gates-v1',thresholds:{healthMaxAgeDays:7},transitions:{Candidate:['Live','Retired']},history:[],sets:[...['Bloomburrow','Aetherdrift','Final Fantasy','Powered Cube','The Hobbit','Kamigawa: Neon Dynasty'].map((set_name,i)=>({set_id:['blb','dft','fin','powered-cube','hob','neo'][i],set_name,status:i===4?'Paused':'Live',release_date:'2026-08-01',serving_count:10000-i*456,under_floor_count:200+i*19,import_status:'complete',health_current:true,ready:i!==4,manifest:{}})),{set_id:'test',set_name:'Candidate test set',status:'Candidate',source_event_type:'PremierDraft',release_date:'2026-09-01',manifest:{},report:{gates:[{id:'images',pass:false,requirement:'100% HTTPS image references',actual:.9}]},health_current:true,ready:false}]}});
    if(path.includes('/decisions/')){
      if(requestUrl.searchParams.get('difficulty')==='hard')await new Promise(resolve=>setTimeout(resolve,100));
      return route.fulfill({json:{puzzle:{prior_picks:[],historical_pick_id:'trophy',candidates:[{id:'trophy',name:'Trophy card',model_probability:.1},{id:'alternative',name:'Alternative card',model_probability:.5}]},choices:[{selected_id:'alternative',answers:20,average_score:95}]}});
    }
    if(path==='/v1/admin/measurements/habits'&&holdHabitReport)await new Promise(resolve=>{releaseHabitReport=resolve;});
    if(path==='/v1/admin/measurements') {
      const band=requestUrl.searchParams.get('difficulty');
      if(band==='medium'&&holdStaleCore)await new Promise(resolve=>{releaseStaleCore=resolve;markStaleCoreHeld();});
      if(band==='hard')await new Promise(resolve=>setTimeout(resolve,25));
      if(band==='medium'||band==='hard')return route.fulfill({json:{...fixture,filters:{...fixture.filters,band},groups:fixture.groups.map((group,index)=>index===0?{...group,label:band==='hard'?'fresh-hard':'stale-medium'}:group)}});
    }
    return route.fulfill({json:fixture});
  });
  await page.reload();
  await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
  await page.locator('#overview-retention').getByText('37.5%',{exact:false}).waitFor();
  assert.equal(await page.locator('#admin-overview-link').isVisible(),false);
  // Habit reporting now belongs to Players, not the Puzzle Performance report.
  holdHabitReport=true;
  await page.locator('#admin-primary-nav a[href="?area=players"]').click();
  await page.getByRole('heading',{name:'Players & Retention'}).waitFor();
  await page.locator('#players-cohorts').getByText('Loading retention…').waitFor();
  assert.equal(typeof releaseHabitReport,'function','the Players cohort request is held');
  releaseHabitReport();releaseHabitReport=null;holdHabitReport=false;
  await page.locator('#players-cohorts').getByText('37.5%',{exact:false}).waitFor();
  await page.locator('#players-habit-details > summary').click();
  await page.locator('#players-habit-history').getByText('reddit / creator_one',{exact:true}).waitFor();
  assert.ok(requests.some(x=>new URL(x).pathname==='/v1/admin/measurements/habits'));
  await page.locator('#admin-primary-nav a[href="?area=insights"]').click();
  await page.getByRole('heading',{name:'Puzzle Performance'}).waitFor();
  await page.getByText('60.0% → 40.0%',{exact:false}).waitFor();
  const supportSection=page.locator('details.insights-breakdown').filter({hasText:'How strongly the model supports the trophy pick'});
  await supportSection.locator('summary').click();
  assert.equal(await supportSection.locator('tbody tr').count(),4,'all four support brackets appear');
  assert.deepEqual((await supportSection.locator('tbody tr td:first-child').allTextContents()).map(s=>s.split(' · ')[0]),['20–39','40–59','60–79','80–100']);
  assert.match(await supportSection.innerText(),/model-implied credit/);
  const insightsUrl=requests.filter(url=>new URL(url).pathname==='/v1/admin/measurements'&&new URL(url).searchParams.has('from')).at(-1);
  assert.ok(insightsUrl,'Puzzle Performance explicitly limits its first query to recent activity');
  const insightsQuery=new URL(insightsUrl).searchParams;
  assert.equal((Date.parse(insightsQuery.get('to'))-Date.parse(insightsQuery.get('from')))/86400000,6,
    'Puzzle Performance initial view requests seven Pacific dates');
  const initialReview=page.locator('#reviews details.review').first();
  await initialReview.locator('summary').waitFor();
  assert.equal(insightsQuery.get('section'),'insights');
  assert.ok(!requests.some(x=>new URL(x).pathname==='/v1/admin/measurements/reviews'),'bundled reviews never repeat the decision scan');

  await page.locator('.insights-extra-filters > summary').click();
  await page.getByLabel('Difficulty',{exact:true}).selectOption('hard');
  const previousReviews=await page.locator('#reviews').elementHandle();
  assert.ok(previousReviews);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  // Refresh replaces #admin asynchronously; wait for the old report DOM to detach before opening review details.
  await page.waitForFunction(node=>!node.isConnected,previousReviews);
  await page.getByRole('heading',{name:'Puzzle Performance'}).waitFor();
  assert.ok(requests.some(x=>x.includes('difficulty=hard')));

  // A stale core response must not replace the report backing CSV export after a newer refresh renders.
  holdStaleCore=true;
  await page.getByLabel('Difficulty',{exact:true}).selectOption('medium');
  const staleRequest=page.waitForRequest(request=>{const u=new URL(request.url());return u.pathname==='/v1/admin/measurements'&&u.searchParams.get('difficulty')==='medium';});
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await staleRequest;
  await staleCoreHeld;
  assert.equal(typeof releaseStaleCore,'function','medium core request must be held before the newer refresh starts');
  await page.getByLabel('Difficulty',{exact:true}).selectOption('hard');
  const freshRequest=page.waitForRequest(request=>{const u=new URL(request.url());return u.pathname==='/v1/admin/measurements'&&u.searchParams.get('difficulty')==='hard';});
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await freshRequest;
  await page.getByText('fresh-hard',{exact:true}).waitFor();
  const staleResponse=page.waitForResponse(response=>{const u=new URL(response.url());return u.pathname==='/v1/admin/measurements'&&u.searchParams.get('difficulty')==='medium';});
  releaseStaleCore();releaseStaleCore=null;holdStaleCore=false;
  await staleResponse;
  await page.waitForTimeout(25);
  await page.getByText('fresh-hard',{exact:true}).waitFor();

  const review=page.locator('#reviews details.review').first();
  await review.locator('summary').click();
  await review.getByText('Alternative card',{exact:true}).waitFor();
  const downloadPromise=page.waitForEvent('download');
  await page.getByRole('button',{name:'Export CSV'}).click();
  const download=await downloadPromise;
  assert.ok(download.suggestedFilename().endsWith('.csv'));
  const csv=fs.readFileSync(await download.path(),'utf8');
  assert.match(csv,/fresh-hard/);
  assert.match(csv,/trophy_support/);
  assert.match(csv,/20–39/);
  assert.match(csv,/80–100/);
  assert.doesNotMatch(csv,/stale-medium/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'Mobile page must not overflow horizontally');
  fs.mkdirSync('artifacts',{recursive:true});
  await page.screenshot({path:'artifacts/ui-admin-mobile.png',fullPage:true});
  await page.locator('#admin-overview-link').click();
  await page.locator('#admin-primary-nav a[href="?area=corpus"]').click();
  await page.getByRole('heading',{name:'Sets & Data'}).waitFor();
  assert.equal(await page.locator('.corpus-table tbody tr').count(),7);
  await page.getByLabel('Find a set').fill('missing');assert.ok((await page.locator('#corpus-rows').innerText()).includes('No sets match'));
  await page.getByLabel('Find a set').fill('test');
  await page.getByRole('button',{name:'Candidate test set TEST'}).click();
  await page.getByRole('heading',{name:'Quality & coverage'}).waitFor();
  assert.ok((await page.locator('.corpus-gates').innerText()).includes('images'));
  assert.equal(await page.locator('option[value=Live]').evaluate(option=>option.disabled),true);
  for(const width of [320,390,1440]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:`artifacts/ui-corpus-details-${width}.png`,fullPage:true});}
  await page.getByRole('button',{name:'Close set details'}).click();
  await page.getByLabel('Find a set').fill('');
  for(const width of [320,390,1440]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:`artifacts/ui-corpus-${width}.png`,fullPage:true});}
  await page.locator('#admin-overview-link').click();
  await page.locator('#admin-primary-nav a[href="?area=players"]').click();
  await page.getByRole('link',{name:'Account directory',exact:true}).click();
  await page.getByRole('heading',{name:'Users',exact:true}).waitFor();
  assert.ok((await page.getByText('Find accounts, see what they have played',{exact:false}).innerText()).includes('Guest play'));
  assert.equal(await page.locator('#user-rows tr').count(),2);
  assert.equal(await page.getByText('Page 1 of 2',{exact:true}).count(),1);
  await page.getByRole('button',{name:'Next',exact:true}).click();
  await page.getByText('Page 2 of 2',{exact:true}).waitFor();
  assert.equal(await page.locator('#user-rows tr').count(),1);
  assert.ok((await page.locator('#user-rows').innerText()).includes('Page two member'));
  assert.equal(await page.locator('.user-table [data-user-sort]').count(),9);
  // Sorting on page two resets to page one and applies to the full account query.
  const runsDescRequest=page.waitForRequest(req=>{
    const u=new URL(req.url());
    return u.pathname==='/v1/admin/users'&&u.searchParams.get('sort')==='runs'
      &&u.searchParams.get('direction')==='desc';
  });
  await page.locator('[data-user-sort="runs"]').click();
  const runsDesc=new URL((await runsDescRequest).url());
  assert.equal(runsDesc.searchParams.has('page'),false);
  assert.equal(runsDesc.searchParams.get('activity'),'0');
  await page.waitForFunction(()=>document.querySelector('.user-table th[aria-sort="descending"] [data-user-sort="runs"]'));
  await page.getByText('Page 1 of 2',{exact:true}).waitFor();
  assert.ok((await page.locator('#user-rows tr').first().innerText()).includes('Test Member'));
  const runsAscRequest=page.waitForRequest(req=>{
    const u=new URL(req.url());
    return u.pathname==='/v1/admin/users'&&u.searchParams.get('sort')==='runs'
      &&u.searchParams.get('direction')==='asc';
  });
  await page.locator('[data-user-sort="runs"]').click();
  await runsAscRequest;
  await page.waitForFunction(()=>document.querySelector('.user-table th[aria-sort="ascending"] [data-user-sort="runs"]'));
  assert.ok((await page.locator('#user-rows tr').first().innerText()).includes('Pack One Admin'));
  const nameAscRequest=page.waitForRequest(req=>{
    const u=new URL(req.url());
    return u.pathname==='/v1/admin/users'&&u.searchParams.get('sort')==='account'
      &&u.searchParams.get('direction')==='asc';
  });
  await page.locator('[data-user-sort="account"]').click();
  await nameAscRequest;
  await page.waitForFunction(()=>document.querySelector('.user-table th[aria-sort="ascending"] [data-user-sort="account"]'));
  await page.getByRole('button',{name:'Next',exact:true}).click();
  await page.getByText('Page 2 of 2',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Previous',exact:true}).click();
  await page.getByText('Page 1 of 2',{exact:true}).waitFor();
  assert.equal(await page.locator('#user-rows tr').count(),2);
  // A linked Patreon account can have no active premium entitlements.
  // Access must describe current grants, not provider-account linkage.
  const memberRow=page.locator('#user-rows tr').filter({hasText:'Test Member'});
  const expiredLinkedRow=page.locator('#user-rows tr').filter({hasText:'Pack One Admin'});
  assert.match(await memberRow.locator('.user-access').innerText(),/Premium access/);
  assert.doesNotMatch(await memberRow.locator('.user-access').innerText(),/Patreon/);
  assert.equal(await memberRow.locator('.user-connections').innerText(),'Patreon linked');
  assert.equal(await expiredLinkedRow.locator('.user-access').innerText(),'Free account');
  assert.equal(await expiredLinkedRow.locator('.user-connections').innerText(),'Patreon linked');
  await page.getByRole('heading',{name:'Guests vs account holders'}).waitFor();
  assert.ok((await page.locator('.user-activity-cards').innerText()).includes('Completed-run players'));
  assert.ok((await page.locator('.user-activity-cards').innerText()).includes('47'));
  const activity=await page.locator('.play-activity-table').innerText();
  assert.ok(activity.includes('Signed out')&&activity.includes('41')&&activity.includes('37.5%')&&activity.includes('9 / 24 returned · 6 too new'),activity);
  for(const width of [320,390,1440]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:`artifacts/ui-users-activity-${width}.png`,fullPage:true});}
  const todayRequest=page.waitForRequest(request=>{
    const url=new URL(request.url()),from=url.searchParams.get('activity_from');
    return url.pathname==='/v1/admin/users'&&/^\d{4}-\d{2}-\d{2}$/.test(from||'')&&from===url.searchParams.get('activity_to');
  });
  await page.getByRole('button',{name:'Today',exact:true}).click();
  const todaySent=new URL((await todayRequest).url()).searchParams.get('activity_from');
  // Wait for the response to render before changing the date inputs.
  await page.waitForFunction(day=>document.querySelector('#play-activity-filters input[name="from"]')?.value===day,todaySent);
  await page.getByLabel('From').fill('2026-10-01');
  await page.getByLabel('Through').fill('2026-10-02');
  const activityRange=page.waitForRequest(request=>request.url().includes('activity_from=2026-10-01&activity_to=2026-10-02'));
  await page.getByRole('button',{name:'Update dates'}).click();
  await activityRange;
  // The previous table already shows "Signed in", so wait for the reload to
  // re-render; otherwise it can replace the search box typed into below.
  await page.waitForFunction(()=>!document.querySelector('#users-loading')?.textContent);
  await page.locator('.play-activity-table').getByText('Signed in').waitFor();
  assert.equal(await page.getByLabel('From').inputValue(),'2026-10-01');
  await page.getByLabel('Find a user').fill('member@example.com');
  // The click resolves before the search request is sent, so wait for it instead of checking the log.
  const search=page.waitForRequest(request=>request.url().includes('/v1/admin/users?search=member%40example.com'));
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  const searchRequest=await search;
  assert.equal(new URL(searchRequest.url()).searchParams.get('activity'),'0','account searches reuse activity results');
  await page.getByRole('button',{name:/Test Member/}).click();
  await page.locator('#user-detail').getByRole('heading',{name:'Test Member'}).waitFor();
  assert.ok((await page.locator('#user-detail').innerText()).includes('Custom sets'));
  assert.ok((await page.locator('#user-detail').innerText()).includes('active_patron'));
  assert.ok((await page.locator('#user-detail').innerText()).includes('game_started'));
  assert.equal((await page.locator('#user-detail').innerText()).includes('player_id'),false);

  const growthBase=await page.evaluate(()=>window.PACK1_API.growthUrl);

  // A slow/hanging Growth status lookup must not block Draft Run user detail.
  await page.getByRole('button',{name:'Close'}).click();
  holdDeletionStatus=true;
  await page.getByRole('button',{name:/Test Member/}).click();
  await page.locator('#user-detail').getByRole('heading',{name:'Test Member'}).waitFor({timeout:3000});
  await page.getByText('Checking deletion status…',{exact:false}).waitFor({timeout:3000});
  assert.equal(await page.getByRole('button',{name:'Save username'}).isDisabled(),false);
  assert.equal(typeof releaseDeletionStatus,'function','the intended deletion-status mock must hold the actual Growth request');
  const heldStatusRequest=adminControlRequests.find(item=>item.path===`/v1/admin/users/${userId}/deletion`&&item.method==='GET');
  assert.ok(heldStatusRequest,'captured the actual deletion-status request');
  assert.ok(heldStatusRequest.url.startsWith(growthBase),heldStatusRequest.url);
  releaseDeletionStatus();releaseDeletionStatus=null;holdDeletionStatus=false;
  await page.getByText('Type DELETE to confirm',{exact:true}).waitFor();

  // An immediate Growth failure also leaves the rest of the detail usable.
  await page.getByRole('button',{name:'Close'}).click();
  deletionStatusFailure=true;
  await page.getByRole('button',{name:/Test Member/}).click();
  await page.locator('#user-detail').getByRole('heading',{name:'Test Member'}).waitFor({timeout:3000});
  await page.getByText('Deletion status is temporarily unavailable.',{exact:false}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Save username'}).isDisabled(),false);
  deletionStatusFailure=false;
  await page.getByRole('button',{name:'Retry deletion status'}).click();
  await page.getByText('Type DELETE to confirm',{exact:true}).waitFor();

  const renameForm=page.locator('#change-username-form');
  await renameForm.getByLabel('Public username').fill('Renamed Member');
  await renameForm.getByLabel('Reason (optional)').fill('support request');
  const oldDetailBody=await page.locator('#user-detail-body').elementHandle();
  const renameRequest=page.waitForRequest(request=>new URL(request.url()).pathname===`/v1/admin/users/${userId}/username`&&request.method()==='PATCH');
  await renameForm.getByRole('button',{name:'Save username'}).click();
  const actualRenameRequest=await renameRequest;
  assert.ok(actualRenameRequest.url().startsWith(growthBase),'rename goes to Growth, which sends the account notice: '+actualRenameRequest.url());
  await page.waitForFunction(node=>!node.isConnected,oldDetailBody);
  await page.locator('#change-username-form input[name="displayName"]').waitFor();
  assert.equal(await page.locator('#change-username-form input[name="displayName"]').inputValue(),'Renamed Member');
  assert.deepEqual(usernameBodies,[{displayName:'Renamed Member',reason:'support request',notifyUser:true}]);
  await page.locator('#username-status').getByText('Username saved. The user was emailed.').waitFor();
  assert.ok(adminControlRequests.some(item=>item.path===`/v1/admin/users/${userId}/username`&&item.method==='PATCH'));

  // Simulate an interrupted initiating request after the durable deletion tombstone committed.
  // Even with status lookup unavailable, the response's bounded operation state must keep deletion locked.
  failDeleteAfterCommit=true;deletionStatusFailure=true;
  const deleteForm=page.locator('#delete-account-form');
  await deleteForm.getByLabel('Type DELETE to confirm').fill('DELETE');
  await deleteForm.getByLabel('Reason (optional)').fill('requested by account owner');
  assert.equal(await deleteForm.getByLabel('Email the user about this deletion').isChecked(),true);
  await deleteForm.getByLabel('Email the user about this deletion').uncheck();
  const deleteRequest=page.waitForRequest(request=>new URL(request.url()).pathname===`/v1/admin/users/${userId}/delete`&&request.method()==='POST');
  await deleteForm.getByRole('button',{name:'Delete account'}).click();
  const actualDeleteRequest=await deleteRequest;
  assert.ok(actualDeleteRequest.url().startsWith(growthBase),actualDeleteRequest.url());
  await page.locator('#deletion-status').getByText('Deletion has started and is continuing.',{exact:false}).waitFor();
  await page.getByText('interrupted after permanent deletion committed',{exact:false}).waitFor();
  await page.locator('#deletion-status').getByText('No email sent: notification was turned off.').waitFor();
  assert.deepEqual(deleteBodies,[{confirm:'DELETE',reason:'requested by account owner',acknowledgeAdmin:false,notifyUser:false}]);
  assert.equal(await page.locator('#delete-account-form').count(),0,'committed deletion must never re-enable delete controls');
  assert.equal(await page.getByRole('button',{name:'Save username'}).isDisabled(),true);
  assert.ok(adminControlRequests.some(item=>item.path===`/v1/admin/users/${userId}/delete`&&item.method==='POST'));

  // A failed follow-up status lookup must preserve the known committed state.
  await page.getByRole('button',{name:'Refresh deletion status'}).click();
  await page.getByText('Synthetic deletion status outage',{exact:false}).waitFor();
  assert.equal(await page.locator('#delete-account-form').count(),0);
  assert.equal(await page.getByRole('button',{name:'Save username'}).isDisabled(),true);

  // Status recovery remains available once Growth responds again.
  failDeleteAfterCommit=false;deletionStatusFailure=false;
  await page.getByRole('button',{name:'Refresh deletion status'}).click();
  await page.locator('#deletion-status').getByText('Deletion has started and is continuing.',{exact:false}).waitFor();

  for(const width of [320,390,1440]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:`artifacts/ui-users-${width}.png`,fullPage:true});}
  await page.getByRole('button',{name:'Close'}).click();
  await page.locator('#admin-overview-link').click();
  await page.locator('#admin-primary-nav a[href="?area=growth"]').click();
  await page.getByRole('link',{name:'Create a tracked link',exact:true}).click();
  await page.getByRole('heading',{name:'Campaign Links',exact:true}).waitFor();
  const campaignPanel=page.locator('[data-panel="campaign"]');
  const publishedCampaigns=JSON.parse(fs.readFileSync(new URL('../campaign-links.json',import.meta.url),'utf8'));
  await page.getByText(`${publishedCampaigns.length} published campaign link(s).`,{exact:true}).waitFor();
  await campaignPanel.locator('input[name="source"]').fill(' Reddit ');
  await campaignPanel.locator('input[name="campaign"]').fill(' Launch-Week ');
  await campaignPanel.locator('input[name="medium"]').fill(' SOCIAL ');
  assert.equal(await page.locator('#canonical-slug').innerText(),'—');
  assert.equal(await page.locator('#canonical-source').innerText(),'reddit');
  assert.equal(await page.locator('#canonical-campaign').innerText(),'launch-week');
  assert.equal(await page.locator('#canonical-medium').innerText(),'social');
  const tracked='https://packone.pro/?utm_source=reddit&utm_campaign=launch-week&utm_medium=social';
  assert.equal(await campaignPanel.getByLabel('Tracked UTM URL').inputValue(),tracked);
  assert.equal(await campaignPanel.getByLabel('Intended vanity URL').inputValue(),'');
  assert.equal(await campaignPanel.getByLabel('campaign-links.json entry').inputValue(),'');
  assert.equal(await campaignPanel.getByRole('button',{name:'Copy tracked URL'}).isDisabled(),false);
  assert.equal(await campaignPanel.getByRole('button',{name:'Copy vanity URL'}).isDisabled(),true);
  assert.equal(await campaignPanel.getByRole('button',{name:'Copy JSON entry'}).isDisabled(),true);
  assert.equal(await campaignPanel.getByRole('button',{name:/Publish/}).isDisabled(),true);
  await campaignPanel.getByRole('button',{name:'Copy tracked URL'}).click();
  assert.equal(await page.evaluate(()=>window.__copiedText),tracked);
  assert.deepEqual(await campaignPanel.locator('select[name="destination"] option').allInnerTexts(),['Homepage','Daily Draft Run','Daily Powered Cube','Daily Latest Set']);
  await campaignPanel.getByLabel('Destination').selectOption({label:'Daily Draft Run'});
  assert.equal(await campaignPanel.getByLabel('Tracked UTM URL').inputValue(),'https://packone.pro/?game=draft-run&daily=1&utm_source=reddit&utm_campaign=launch-week&utm_medium=social');
  await campaignPanel.getByLabel('Destination').selectOption({label:'Daily Latest Set'});
  assert.equal(await campaignPanel.getByLabel('Tracked UTM URL').inputValue(),'https://packone.pro/?game=draft-run&set=latest&daily=1&utm_source=reddit&utm_campaign=launch-week&utm_medium=social');
  await campaignPanel.getByLabel('Destination').selectOption({label:'Daily Powered Cube'});
  assert.equal(await campaignPanel.getByLabel('Tracked UTM URL').inputValue(),'https://packone.pro/?game=draft-run&set=powered-cube&daily=1&utm_source=reddit&utm_campaign=launch-week&utm_medium=social');
  await campaignPanel.getByLabel('Destination').selectOption({label:'Homepage'});
  await campaignPanel.locator('input[name="slug"]').fill('New-Launch');
  assert.equal(await page.locator('#canonical-slug').innerText(),'new-launch');
  assert.equal(await campaignPanel.getByLabel('Intended vanity URL').inputValue(),'https://packone.pro/go/new-launch/');
  assert.deepEqual(JSON.parse(await campaignPanel.getByLabel('campaign-links.json entry').inputValue()),{slug:'new-launch',destination:'/',source:'reddit',campaign:'launch-week',medium:'social'});
  assert.equal(await campaignPanel.getByRole('button',{name:'Publish vanity link'}).isDisabled(),false);
  await campaignPanel.getByRole('button',{name:'Publish vanity link'}).click();
  await page.getByText('Publishing https://packone.pro/go/new-launch/. Required checks and the Pages deploy are running automatically.',{exact:true}).waitFor();
  assert.deepEqual(publishBodies,[{slug:'new-launch',destination:'/',source:'reddit',campaign:'launch-week',medium:'social'}]);
  await campaignPanel.locator('input[name="source"]').fill('launch week');
  assert.ok(await campaignPanel.locator('[data-error="source"]').isVisible());
  assert.equal(await campaignPanel.getByRole('button',{name:'Copy tracked URL'}).isDisabled(),true);
  await campaignPanel.locator('input[name="source"]').fill('reddit');
  await campaignPanel.locator('input[name="slug"]').fill('REDDIT-LAUNCH');
  assert.match(await page.locator('#slug-warning').innerText(),/already exists in campaign-links\.json/);
  assert.equal(await campaignPanel.getByRole('button',{name:'Copy JSON entry'}).isDisabled(),true);

  await page.locator('#admin-overview-link').click();
  await page.locator('#admin-primary-nav a[href="?area=publishing"]').click();
  await page.locator('a[href="?area=creator-challenges"]').first().click();
  await page.getByRole('heading',{name:'Creator Challenges',exact:true}).waitFor();
  const creatorPanel=page.locator('[data-panel="creator"]');
  await creatorPanel.getByText('2 creator challenge(s).',{exact:true}).waitFor();

  const dailyRow=creatorPanel.locator('article').filter({hasText:'daily-creator'});
  await dailyRow.getByRole('button',{name:'Creator kit'}).click();
  const dailyKit=dailyRow.locator('[data-existing-creator-kit]');
  await dailyKit.getByText('Creator kit',{exact:true}).waitFor();
  const dailyPublic='https://packone.pro/creator/daily-creator/';
  assert.equal(await dailyKit.getByLabel('Public link').inputValue(),dailyPublic);
  assert.ok((await dailyKit.getByLabel('Tracked link').inputValue()).includes('creator='+existingDailyCreatorId));
  assert.equal(await dailyKit.getByLabel('Open Graph image URL').inputValue(),dailyPublic+'creator-card.png');
  assert.equal(await dailyKit.getByLabel('Square image URL').inputValue(),dailyPublic+'creator-card-square.png');
  const dailyCaption=await dailyKit.getByLabel('Ready-to-post caption').inputValue();
  assert.match(dailyCaption,/I'm Daily Creator\.[\s\S]*91\/100[\s\S]*Sep 11, 2026[\s\S]*Latest Set Daily[\s\S]*same 8 draft decisions/);
  const dailyShort=await dailyKit.getByLabel('Short social caption').inputValue();
  assert.match(dailyShort,/Beat Daily Creator's 91\/100[\s\S]*Latest Set Daily · Sep 11, 2026[\s\S]*Same 8 decisions/);
  const dailyAlt=await dailyKit.getByLabel('Image alt text').inputValue();
  assert.match(dailyAlt,/Pack One Beat the Creator challenge for Daily Creator:[\s\S]*91 out of 100[\s\S]*Latest Set Daily, Sep 11, 2026/);
  const openChallenge=dailyKit.getByRole('link',{name:'Open challenge'});
  assert.equal(await openChallenge.getAttribute('href'),dailyPublic);
  assert.equal(await openChallenge.getAttribute('target'),'_blank');

  await dailyKit.getByRole('button',{name:'Copy alt text'}).click();
  assert.equal(await page.evaluate(()=>window.__copiedText),dailyAlt);
  await dailyKit.getByRole('button',{name:'Copy caption'}).click();
  assert.equal(await page.evaluate(()=>window.__copiedText),dailyCaption);
  await dailyKit.getByRole('button',{name:'Copy short caption'}).click();
  assert.equal(await page.evaluate(()=>window.__copiedText),dailyShort);
  const kitImages=dailyKit.locator('[data-creator-kit-image]');
  assert.equal(await kitImages.nth(0).getAttribute('alt'),dailyAlt);
  assert.equal(await kitImages.nth(1).getAttribute('alt'),dailyAlt);
  const copyImageButtons=dailyKit.getByRole('button',{name:'Copy image URL',exact:true});
  await copyImageButtons.nth(0).click();
  assert.equal(await page.evaluate(()=>window.__copiedText),dailyPublic+'creator-card.png');
  await copyImageButtons.nth(1).click();
  assert.equal(await page.evaluate(()=>window.__copiedText),dailyPublic+'creator-card-square.png');

  await dailyKit.getByText('Open Graph image is not available yet.',{exact:true}).waitFor();
  await dailyKit.getByText('Square image ready.',{exact:true}).waitFor();
  await dailyKit.getByRole('button',{name:'Retry Open Graph preview'}).click();
  await dailyKit.getByText('Open Graph image ready.',{exact:true}).waitFor();

  let imageDownload=page.waitForEvent('download');
  await dailyKit.getByRole('button',{name:'Download Open Graph image'}).click();
  let creatorDownload=await imageDownload;
  assert.equal(creatorDownload.suggestedFilename(),'pack-one-daily-creator-creator.png');
  imageDownload=page.waitForEvent('download');
  await dailyKit.getByRole('button',{name:'Download square image'}).click();
  creatorDownload=await imageDownload;
  assert.equal(creatorDownload.suggestedFilename(),'pack-one-daily-creator-creator-square.png');

  const retryRow=creatorPanel.locator('article').filter({hasText:'retry-creator'});
  await retryRow.getByRole('button',{name:'Publish / resume'}).click();
  const publishedRetryRow=creatorPanel.locator('article').filter({hasText:'retry-creator'}).filter({hasText:'Status: published'});
  await publishedRetryRow.getByRole('button',{name:'Creator kit'}).waitFor();
  assert.ok(creatorPublicationBodies.some(body=>body.id===retryCreatorId&&body.action==='publish'));

  await creatorPanel.getByLabel('Pack One shared-run URL or ID').fill('abcdefabcdefabcdefabcdef');
  await creatorPanel.getByRole('button',{name:'Resolve source'}).click();
  await creatorPanel.getByText('Source resolved.',{exact:true}).waitFor();
  await creatorPanel.locator('#creator-meta-form input[name="slug"]').fill('practice-creator');
  await creatorPanel.locator('#creator-meta-form input[name="campaign"]').fill('practice-creator');
  await creatorPanel.locator('#creator-meta-form textarea[name="creator_post_run_note"]').fill('P3 was the one I really wasn’t sure about.');
  await creatorPanel.getByRole('button',{name:'Publish creator challenge'}).click();
  await creatorPanel.getByText('Published: https://packone.pro/creator/practice-creator/',{exact:true}).waitFor();
  const freshKit=creatorPanel.locator('#creator-kit');
  assert.equal(await freshKit.getByLabel('Public link').inputValue(),'https://packone.pro/creator/practice-creator/');
  assert.ok((await freshKit.getByLabel('Tracked link').inputValue()).includes('creator='+creatorId));
  assert.equal(await freshKit.getByLabel('Open Graph image URL').inputValue(),'https://packone.pro/creator/practice-creator/creator-card.png');
  assert.equal(await freshKit.getByLabel('Square image URL').inputValue(),'https://packone.pro/creator/practice-creator/creator-card-square.png');
  assert.match(await freshKit.getByLabel('Ready-to-post caption').inputValue(),/I'm Practice Creator\.[\s\S]*87\/100[\s\S]*in Pack One Draft Run practice/);
  assert.match(await freshKit.getByLabel('Image alt text').inputValue(),/Practice Creator[\s\S]*87 out of 100[\s\S]*Draft Run Practice/);
  assert.equal((await freshKit.innerText()).includes('P3 was the one I really wasn’t sure about.'),false,'post-run creator note must not enter social kit assets/copy');
  assert.ok(creatorPublicationBodies.some(body=>body.id===creatorId&&body.action==='publish'));

  // A private, linked creator can supply an older completed Daily. Publishing
  // remains disabled until the admin explicitly attests consent for that one challenge.
  await creatorPanel.getByRole('radio',{name:'Completed Daily'}).check();
  await creatorPanel.getByLabel('Find creator').fill('Private Creator');
  await creatorPanel.getByRole('button',{name:'Find creator'}).click();
  await creatorPanel.getByRole('button',{name:/Private Creator · private profile · account/}).click();
  await creatorPanel.getByRole('button',{name:/Use this run/}).click();
  await creatorPanel.getByText('Source resolved.',{exact:true}).waitFor();
  await creatorPanel.locator('#creator-meta-form input[name="slug"]').fill('private-creator');
  await creatorPanel.locator('#creator-meta-form input[name="campaign"]').fill('private-creator');
  const consent=creatorPanel.getByLabel(/I confirm this creator explicitly approved publishing/);
  await consent.waitFor();
  assert.equal(await consent.isChecked(),false);
  assert.equal(await creatorPanel.getByRole('button',{name:'Publish creator challenge'}).isDisabled(),true);
  await consent.check();
  assert.equal(await creatorPanel.getByRole('button',{name:'Publish creator challenge'}).isDisabled(),false);
  await creatorPanel.getByRole('button',{name:'Publish creator challenge'}).click();
  await creatorPanel.getByText('Published: https://packone.pro/creator/private-creator/',{exact:true}).waitFor();
  assert.ok(creatorPublicationBodies.some(body=>body.id===privateCreatorId&&body.action==='publish'));
  assert.equal(creatorChallenges.find(challenge=>challenge.id===privateCreatorId)?.private_profile_consent_attested,true);

  // Deletion must hide a normal published challenge after live verification.
  page.once('dialog',dialog=>dialog.accept());
  await creatorPanel.locator('#creator-existing > article').filter({hasText:'daily-creator'}).getByRole('button',{name:'Delete',exact:true}).click();
  await creatorPanel.locator('#creator-existing > article').filter({hasText:'daily-creator'}).waitFor({state:'detached'});
  assert.ok(creatorPublicationBodies.some(body=>body.id===existingDailyCreatorId&&body.action==='retire'));
  await creatorPanel.getByRole('button',{name:/Show deleted/}).click();
  await creatorPanel.locator('#creator-existing > article').filter({hasText:'daily-creator'}).getByText('Status: retired').waitFor();
  assert.equal(await creatorPanel.locator('#creator-existing > article').filter({hasText:'daily-creator'}).getByRole('button',{name:'Delete',exact:true}).count(),0);
  await creatorPanel.getByRole('button',{name:/Hide deleted/}).click();

  // Failure has to show the CI error promptly and offer a working Finish delete retry.
  failNextCreatorRetirement=true;
  page.once('dialog',dialog=>dialog.accept());
  await creatorPanel.locator('#creator-existing > article').filter({hasText:'practice-creator'}).getByRole('button',{name:'Delete',exact:true}).click();
  await creatorPanel.getByText('Synthetic retirement CI failed',{exact:true}).waitFor();
  const retryDelete=creatorPanel.locator('#creator-existing > article').filter({hasText:'practice-creator'});
  await retryDelete.getByRole('button',{name:'Finish delete'}).click();
  await retryDelete.waitFor({state:'detached'});
  assert.equal(creatorPublicationBodies.filter(body=>body.id===creatorId&&body.action==='retire').length,2);

  // Verified synthetic QA challenges get a separate permanent-removal action;
  // normal creator challenges never get that action.
  const purgeId='77777777-7777-4777-8777-777777777777';
  const purgeSlug='canary-practice-1234abcd';
  creatorChallenges=[{
    id:purgeId,slug:purgeSlug,creator_public_name:'A creator',creator_handle:null,
    headline:'Creator challenge unavailable',source_type:'practice',source_day:null,source_environment:'mixed',
    source_score:44,acquisition_source:'creator',acquisition_campaign:'release-canary',
    acquisition_medium:'creator',status:'retired',publication_detail:{action:'retire',live_verified:true},
    privacy_removed_at:'2026-10-09T01:00:00Z',created_at:'2026-10-09T00:00:00Z',opens:0,starts:0,attempts:0,
  },...creatorChallenges];
  await creatorPanel.getByRole('button',{name:/Show deleted/}).click();
  const purgeRow=creatorPanel.locator('#creator-existing > article').filter({hasText:purgeSlug});
  await purgeRow.getByRole('button',{name:'Permanently remove test'}).waitFor();
  assert.equal(await creatorPanel.locator('#creator-existing > article').filter({hasText:'retry-creator'}).getByRole('button',{name:'Permanently remove test'}).count(),0);
  page.once('dialog',dialog=>dialog.accept());
  await purgeRow.getByRole('button',{name:'Permanently remove test'}).click();
  await purgeRow.waitFor({state:'detached'});
  assert.deepEqual(creatorPurgeBodies,[{id:purgeId,confirm:purgeSlug}]);
  assert.ok(creatorChallenges.some(row=>row.slug==='daily-creator'&&row.status==='retired'));

  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'Campaign link builder must not overflow horizontally');
  await page.screenshot({path:'artifacts/ui-campaign-links-mobile.png',fullPage:true});
  assert.deepEqual(errors,[]);
  await runOverviewChecks(browser);
  await runAdminStartupChecks(browser);
  console.log('Admin mobile layout, locked state, filters, review details, CSV export, and bounded first-party startup passed.');
} finally {await browser.close();}
