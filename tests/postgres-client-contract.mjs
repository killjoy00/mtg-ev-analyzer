import assert from 'node:assert/strict';
import {DRAFT_RUN_DIFFICULTY_VERSION,V7_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {fixturePool,postgresTransport,SQL_CONNECTION,textTypes} from './support/postgres-fixture.mjs';
import {gateway} from '../edge/gateway.mjs';
import {DRAFT_RUN_SELECTION_VERSION} from '../draft-run-policy.mjs';
import {loadDraftRunInsights} from '../worker/draft-run-insights.mjs';
const pool=fixturePool(),sql=postgresTransport(pool);
let failResultPersistence=false,trackGameplaySql=false;
const gameplaySql=[];
const secret='a'.repeat(64),cookies=new Map(),memory=new Map();
process.env.DATABASE_URL=SQL_CONNECTION;
process.env.PACK1_REQUIRE_INGRESS='1';process.env.PACK1_INGRESS_SECRET=secret;
const {default:growth}=await import('../worker/growth-function.js');
const {default:draft}=await import('../worker/draft-run-function.mjs');
const env={MODE:'preview',NEON_BRANCH_ID:'br-ci-fixture',QUOTA_KEY:secret,PREVIEW_KEY:secret,ORIGIN_SECRET:secret,
  NETWORK_QUOTA:{idFromName:value=>value,get:()=>({fetch:async()=>new Response(null,{status:204})})}};
globalThis.window={PACK1_API:{growthUrl:'https://api-preview.packone.pro/growth',draftRunUrl:'https://api-preview.packone.pro/draft',firstParty:true}};
globalThis.document={cookie:''};
globalThis.localStorage={getItem:key=>memory.get(key)||null,setItem:(key,value)=>memory.set(key,value),removeItem:key=>memory.delete(key)};
// Non-QA synthetic player is necessary to exercise the real Insights eligibility path.
// This client/gateway/PostgreSQL fixture is disposable and cannot hit production.
memory.set('pack1-player-name-v1','Insight Tester');
const dispatch=async(upstream,init)=>{
  const host=new URL(upstream).hostname;
  const service=host==='br-ci-fixture-pack1growth.compute.c-5.us-east-2.aws.neon.tech'?growth:
    host==='br-ci-fixture-draftrunapi.compute.c-5.us-east-2.aws.neon.tech'?draft:null;
  assert.ok(service,'Gateway must target only the fixture branch');
  return service.fetch(new Request(upstream,init));
};
globalThis.fetch=async(url,options={})=>{
  if(String(url)==='https://api.us-east-2.aws.neon.tech/sql'){
    if(trackGameplaySql)gameplaySql.push(String(JSON.parse(options.body).query));
    if(failResultPersistence&&String(JSON.parse(options.body).query).includes('INSERT INTO game_results'))
      return Response.json({code:'XX000',message:'Synthetic result persistence failure'},{status:400});
    return sql(url,options);
  }
  const target=new URL(url);
  if(target.hostname!=='api-preview.packone.pro')throw Error('Unexpected external request: '+target.hostname);
  const headers=new Headers(options.headers);headers.set('origin','https://packone.pro');
  headers.set('cf-connecting-ip','192.0.2.1');headers.set('x-pack1-preview-key',secret);
  if(cookies.size)headers.set('cookie',[...cookies].map(([key,value])=>key+'='+value).join('; '));
  const response=await gateway(new Request(url,{...options,headers}),env,dispatch);
  for(const line of response.headers.getSetCookie()) {
    const [key,value]=line.split(';')[0].split('=');cookies.set(key,value);
  }
  return response;
};
async function request(path,body,status=200) {
  const response=await fetch('https://api-preview.packone.pro/draft'+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const result=await response.json();
  if(Array.isArray(status)){assert.ok(status.includes(response.status),`${path}: ${response.status} ${JSON.stringify(result)}`);return {status:response.status,body:result};}
  assert.equal(response.status,status,`${path}: ${JSON.stringify(result)}`);return result;
}
async function nativeRequest(path,body,platform,status=200,service='draft') {
  const playerToken=cookies.get('__Host-pack1_player');
  assert.ok(playerToken);
  // Same signed existing identity via native transport; no browser cookie or Origin.
  const headers={'content-type':'application/json','x-pack1-mobile-session':playerToken,
    'cf-connecting-ip':'192.0.2.1','x-pack1-preview-key':secret,
    ...(platform?{'x-pack1-client-platform':platform}:{})};
  const response=await gateway(new Request('https://api-preview.packone.pro/'+service+path,{
    method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),
  }),env,dispatch);
  const result=await response.json();
  assert.equal(response.status,status,`${path}: ${JSON.stringify(result)}`);
  return result;
}
try {
  const client=await import('../growth-api.mjs');
  const player=await client.ensurePackSession();assert.ok(player.playerId);
  assert.ok(cookies.get('__Host-pack1_player'),'Actual client must receive its first-party player cookie');
  const status=await client.loadDailyStatus();assert.ok(status);
  const bypass=await draft.fetch(new Request('https://fixture.invalid/v1/daily-status'));
  assert.equal(bypass.status,403,'Worker must reject bypassing the gateway');
  // The fixture has no source ledger. Seed every source draft with a known,
  // varied record so each served pick can be checked against it.
  const fixtureQuery=async(text,values=[])=>pool.query({text,values,types:textTypes});
  // Actual ingress -> growth worker -> SQL: a client cannot spoof the new
  // platform property even while the historical context remains available.
  const membershipBody={events:[{name:'membership_offer_viewed',props:{context:'android',attribution_platform:'android'}},{name:'daily_share_arrival',props:{context:'android',attribution_platform:'android'}},{name:'unrelated_fixture_event',props:{attribution_platform:'android'}}]};
  const webEvent=await fetch('https://api-preview.packone.pro/growth/v1/events',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(membershipBody)});
  assert.equal(webEvent.status,200);
  await nativeRequest('/v1/events',membershipBody,'ios',200,'growth');
  const stamped=(await fixtureQuery(`SELECT event_name,event_props->>'attribution_platform' platform
    FROM analytics_events WHERE player_id=$1::uuid AND event_name IN ('membership_offer_viewed','daily_share_arrival','unrelated_fixture_event') ORDER BY id`,[player.playerId])).rows;
  assert.ok(stamped.some(r=>r.event_name==='membership_offer_viewed'&&r.platform==='web'));
  assert.ok(stamped.some(r=>r.event_name==='membership_offer_viewed'&&r.platform==='ios'));
  assert.ok(stamped.some(r=>r.event_name==='daily_share_arrival'&&r.platform==='web'));
  assert.ok(stamped.some(r=>r.event_name==='daily_share_arrival'&&r.platform==='ios'));
  assert.equal(stamped.filter(r=>r.event_name==='unrelated_fixture_event'&&r.platform===null).length,2,'Unrelated analytics never acquire new platform props');
  const seededLosses='get_byte(decode(md5(p.source_draft_hash),\'hex\'),0)%3';
  await fixtureQuery(`INSERT INTO corpus_trophy_trajectories(set_id,corpus_version,source_draft_hash,event_type,wins,losses,qualified,included)
    SELECT DISTINCT p.set_id,p.corpus_version,p.source_draft_hash,'PremierDraft',7,(${seededLosses})::smallint,true,true
    FROM draft_run_verified_puzzles p ON CONFLICT DO NOTHING`);
  const expectedRecord=async puzzleId=>'7\u2013'+(await fixtureQuery(`SELECT ${seededLosses} losses FROM draft_run_verified_puzzles p WHERE p.puzzle_id=$1`,[puzzleId])).rows[0].losses;
  const completedRuns=[];
  trackGameplaySql=true;
  for(const environment of ['mixed','powered-cube','latest']) {
    let run=environment==='powered-cube'
      ?await nativeRequest('/v1/runs',{daily:true,environment},'android')
      :await request('/v1/runs',{daily:true,environment});
    const startPlatform=environment==='powered-cube'?'android':'web';
    const completionPlatform=environment==='mixed'?'ios':'web';
    const before=(await fixtureQuery('SELECT start_platform,completion_platform,completion_accepted_at FROM draft_run_sessions WHERE id=$1::uuid',[run.id])).rows[0];
    assert.equal(before.start_platform,startPlatform);
    assert.equal(before.completion_platform,'unknown');
    assert.equal(before.completion_accepted_at,null);
    assert.equal(run.selection_version,DRAFT_RUN_SELECTION_VERSION);assert.equal(run.run_length,8);
    assert.equal(run.difficulty_version,DRAFT_RUN_DIFFICULTY_VERSION);
    assert.equal(run.current.difficulty,undefined,'Findability-derived difficulty is revealed after the pick');
    assert.equal((await request('/v1/runs',{daily:true,environment})).id,run.id,'Daily retry must recover the same persisted run');
    assert.equal(run.current.historical_pick_id,undefined,'Unanswered API response must conceal the answer');
    await request(`/v1/runs/${run.id}/stats?round=0`,undefined,403);
    if(environment==='mixed'){
      const view={revision:run.revision,puzzleId:run.current.puzzle_id,viewId:crypto.randomUUID()};
      const resumes=async()=>(await fixtureQuery('SELECT platform,resume_day::text FROM draft_run_resume_observations WHERE session_id=$1::uuid ORDER BY platform',[run.id])).rows;
      await request(`/v1/runs/${run.id}/view`,view);
      assert.deepEqual(await resumes(),[],'Initial visible decision is not a resume');
      const idle=async()=>{
        await fixtureQuery("UPDATE draft_run_decision_observations SET last_seen_at=now()-interval '31 minutes' WHERE session_id=$1::uuid",[run.id]);
        await fixtureQuery("UPDATE draft_run_sessions SET updated_at=now()-interval '31 minutes' WHERE id=$1::uuid",[run.id]);
      };
      await idle();
      await nativeRequest(`/v1/runs/${run.id}`,undefined,'android');
      assert.deepEqual(await resumes(),[],'GET polling cannot manufacture a resume');
      await nativeRequest(`/v1/runs/${run.id}/view`,{...view,revision:run.revision+1},'ios',409);
      assert.deepEqual(await resumes(),[],'A stale view cannot manufacture a resume');
      await nativeRequest(`/v1/runs/${run.id}/view`,view,'ios');
      await nativeRequest(`/v1/runs/${run.id}/view`,view,'ios');
      assert.deepEqual((await resumes()).map(r=>r.platform),['ios']);
      await idle();
      await nativeRequest(`/v1/runs/${run.id}/view`,view,null);
      assert.deepEqual((await resumes()).map(r=>r.platform),['ios','native_unknown'],'Older native builds retain known transport');
    }
    // Contract crosses browser first-party gateway -> real Draft worker -> local PostgreSQL.
    // This would catch a gateway 404 and SQL errors which regex-only tests miss.
    for(let round=0;round<8;round++) {
      const body={revision:run.revision,round,puzzleId:run.current.puzzle_id,cardId:run.current.candidates[0].id};
      const other=run.current.candidates[1].id;
      if(environment==='mixed'&&round===7){
        // Fail the result INSERT after the final-pick revision is accepted.
        failResultPersistence=true;
        try {await nativeRequest(`/v1/runs/${run.id}/pick`,body,'ios',500);}
        finally {failResultPersistence=false;}
        const accepted=(await fixtureQuery(`SELECT start_platform,completion_platform,completion_accepted_at,result_persisted_at,revision
          FROM draft_run_sessions WHERE id=$1::uuid`,[run.id])).rows[0];
        assert.equal(accepted.start_platform,'web');
        assert.equal(accepted.completion_platform,'ios');
        assert.ok(accepted.completion_accepted_at);
        assert.equal(accepted.result_persisted_at,null);
        assert.equal(Number(accepted.revision),body.revision+1);
        assert.equal((await fixtureQuery('SELECT count(*) n FROM game_results WHERE client_result_id=$1',['draft-run:'+run.id])).rows[0].n,'0');
        run=await nativeRequest(`/v1/runs/${run.id}`,undefined,'android');
        assert.equal(run.complete,true);
        assert.equal((await nativeRequest(`/v1/runs/${run.id}/pick`,body,'android')).revision,run.revision);
        const repaired=(await fixtureQuery('SELECT completion_platform,completion_accepted_at,result_persisted_at FROM draft_run_sessions WHERE id=$1::uuid',[run.id])).rows[0];
        assert.equal(repaired.completion_platform,'ios');
        assert.equal(repaired.completion_accepted_at,accepted.completion_accepted_at);
        assert.ok(repaired.result_persisted_at);
        continue;
      }
      // The API uses optimistic concurrency: an overlapping write may return
      // 409, while retrying an already persisted identical pick is idempotent.
      const outcomes=await Promise.all([request(`/v1/runs/${run.id}/pick`,body,[200,409]),request(`/v1/runs/${run.id}/pick`,body,[200,409])]);
      const accepted=outcomes.filter(result=>result.status===200);assert.ok(accepted.length>=1);
      assert.equal(accepted[0].body.revision,body.revision+1,'Exactly one revision must be persisted');
      for(const result of accepted)assert.equal(result.body.revision,accepted[0].body.revision);
      run=await request(`/v1/runs/${run.id}`);assert.equal(run.revision,accepted[0].body.revision);
      if(round===0){
        const peer=await request(`/v1/runs/${run.id}/stats?round=0`);
        assert.equal(typeof peer.available,'boolean','post-lock stats must reach SQL through the gateway');
        await request(`/v1/runs/${run.id}/stats?round=1`,undefined,403);
      }
      assert.equal((await request(`/v1/runs/${run.id}/pick`,body)).revision,run.revision,'An identical persisted pick must be retryable');
      await request(`/v1/runs/${run.id}/pick`,{...body,cardId:other},409);
    }
    assert.equal(run.complete,true);assert.equal(run.answers.length,8);assert.ok(Number.isFinite(run.score));
    for(const answer of run.answers) {
      assert.equal(Object.hasOwn(answer,'trophyRecord'),false,'Responses never send the legacy headline string');
      assert.equal(answer.trophyDrafter?.record,await expectedRecord(answer.puzzle.puzzle_id),'Each pick carries its source draft\u2019s ledger record');
      assert.equal(answer.puzzle.event_match_losses,undefined,'The public puzzle still conceals source results');
      if(DRAFT_RUN_DIFFICULTY_VERSION===V7_DIFFICULTY_VERSION) {
        assert.equal(answer.difficulty.version,run.difficulty_version);
        const rating=(await fixtureQuery('SELECT rating,band FROM draft_run_puzzle_ratings WHERE puzzle_id=$1 AND difficulty_version=$2',
          [answer.puzzle.puzzle_id,run.difficulty_version])).rows[0];
        assert.deepEqual(answer.difficulty,{version:run.difficulty_version,rating:Number(rating.rating),band:rating.band});
      } else assert.equal(answer.difficulty,undefined);

    }
    await request(`/v1/runs/${run.id}`);
    const result=await pool.query({text:'SELECT count(*)::text n FROM game_results WHERE player_id=$1::uuid AND client_result_id=$2',values:[player.playerId,'draft-run:'+run.id],types:textTypes});
    assert.equal(result.rows[0].n,'1','Completion and retry must persist exactly one result');
    const stored=(await fixtureQuery(`SELECT s.start_platform,s.completion_platform,s.completion_accepted_at,
      r.completion_platform result_platform,r.completion_accepted_at result_accepted_at
      FROM draft_run_sessions s JOIN game_results r ON r.client_result_id='draft-run:'||s.id::text
      WHERE s.id=$1::uuid`,[run.id])).rows[0];
    assert.equal(stored.start_platform,startPlatform);
    assert.equal(stored.completion_platform,completionPlatform);
    assert.equal(stored.result_platform,completionPlatform);
    assert.equal(stored.result_accepted_at,stored.completion_accepted_at);
    const eventRows=(await fixtureQuery(`SELECT event_name,event_props->>'platform' platform,count(*) n
      FROM analytics_events WHERE event_props->>'run_id'=$1 AND event_name IN ('daily_started','daily_completed')
      GROUP BY event_name,event_props->>'platform'`,[run.id])).rows;
    assert.deepEqual(eventRows.find(e=>e.event_name==='daily_started'),{event_name:'daily_started',platform:startPlatform,n:'1'});
    assert.deepEqual(eventRows.find(e=>e.event_name==='daily_completed'),{event_name:'daily_completed',platform:completionPlatform,n:'1'});
    completedRuns.push(run.id);
    console.log('Real client/gateway/worker/PostgreSQL contract passed: '+environment);
  }
  trackGameplaySql=false;
  assert.ok(gameplaySql.length>0);
  assert.ok(gameplaySql.every(q=>!/pack1_sponsor_membership_state|sponsor_placement_checked|start_sponsor_eligibility|completion_sponsor_eligibility/.test(q)),'Gameplay must not calculate or record placement eligibility');
  assert.equal((await fixtureQuery("SELECT count(*) n FROM analytics_events WHERE event_name='sponsor_placement_checked' AND player_id=$1::uuid",[player.playerId])).rows[0].n,'0');
  await nativeRequest('/v1/events',{events:[{name:'sponsor_placement_checked',props:{placement:'daily_result:mixed',eligibility:'eligible'}}]},'ios',200,'growth');
  assert.equal((await fixtureQuery("SELECT count(*) n FROM analytics_events WHERE event_name='sponsor_placement_checked' AND player_id=$1::uuid",[player.playerId])).rows[0].n,'0','Client cannot forge a checked placement');
  const originalDelivery=process.env.PACK1_SPONSORSHIP_DELIVERY_ENABLED;
  const passiveVisit=crypto.randomUUID();
  try {
    delete process.env.PACK1_SPONSORSHIP_DELIVERY_ENABLED;
    assert.equal((await request('/v1/sponsorships?surface=home')).enabled,false);
    assert.equal((await request('/v1/sponsorships?surface=home&layout=presenting-v1&observe='+passiveVisit)).enabled,false);
    assert.equal((await request('/v1/sponsorships?surface=home&layout=presenting-v1&observe='+passiveVisit+'&visible=home_banner')).enabled,false);
    process.env.PACK1_SPONSORSHIP_DELIVERY_ENABLED='1'; // isolated fixture only, no booked campaign needed
    await request('/v1/sponsorships?surface=home');
    await request('/v1/sponsorships?surface=home&layout=presenting-v1');
    await request('/v1/sponsorships?surface=home&layout=presenting-v1');
    await nativeRequest('/v1/sponsorships?surface=leaderboard&layout=presenting-v1',undefined,'ios');
    await nativeRequest('/v1/sponsorships?surface=leaderboard&layout=presenting-v1',undefined,'ios');
    await nativeRequest('/v1/sponsorships?surface=result&run_id='+completedRuns[0],undefined,'ios');
    await nativeRequest('/v1/sponsorships?surface=result&run_id='+completedRuns[0],undefined,'ios');
    await nativeRequest('/v1/sponsorships?surface=result&run_id='+crypto.randomUUID(),undefined,'ios');
    const observed=(await fixtureQuery("SELECT event_props->>'placement' placement,count(*) FILTER(WHERE coalesce(event_props->>'observation','visit')='visit') n FROM analytics_events WHERE event_name='sponsor_placement_checked' AND player_id=$1::uuid GROUP BY 1 ORDER BY 1",[player.playerId])).rows;
    assert.equal(observed.length,7,'Four legacy home slots, presenting header, leaderboard, and only the owned completed result');
    assert.equal(observed.find(r=>r.placement==='presenting_home').n,'3');
    assert.equal(observed.find(r=>r.placement==='leaderboard').n,'2');
    assert.equal(observed.find(r=>r.placement==='daily_result:mixed').n,'2','Repeated placement checks are raw observations; report deduplicates');
  } finally {if(originalDelivery===undefined)delete process.env.PACK1_SPONSORSHIP_DELIVERY_ENABLED;else process.env.PACK1_SPONSORSHIP_DELIVERY_ENABLED=originalDelivery;}
  const {ADMIN_CAMPAIGN_SQL,ADMIN_PLATFORM_SQL,ADMIN_PLATFORM_DETAILS_SQL,ADMIN_PLATFORM_OVERVIEW_SQL,ADMIN_PLATFORM_COHORT_SQL,ADMIN_SPONSOR_INVENTORY_SQL,ADMIN_PLATFORM_TRENDS_SQL,ADMIN_ATTRIBUTION_COVERAGE_SQL,ADMIN_PRODUCT_PLATFORM_SQL,ADMIN_NATIVE_ADOPTION_SQL,TRAFFIC_SQL,VISITS_SQL}=await import('../worker/admin-dashboard.mjs');
  const {ALL_INVENTORY}=await import('../worker/sponsorship-policy.mjs');
  // The actual final-pick transaction sets score with the last answer.
  // Validate the compact report fast path against the previous exact predicate.
  const lifecycleScore=(await fixtureQuery(`SELECT count(*)::int n FROM draft_run_sessions
    WHERE player_id=$1::uuid AND score IS NOT NULL
      AND jsonb_array_length(answers)<>jsonb_array_length(puzzle_ids)`,[player.playerId])).rows[0];
  assert.equal(Number(lifecycleScore.n),0,'Scored lifecycle rows have all answers');
  const oldComplete=sql=>sql.replaceAll('(CASE WHEN s.score IS NOT NULL THEN true ELSE jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) END)','jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids)');
  for(const [report,params] of [[ADMIN_CAMPAIGN_SQL,[status.day,status.day]],[ADMIN_PLATFORM_SQL,[status.day,status.day,'all']],[ADMIN_PLATFORM_DETAILS_SQL,[status.day,status.day,'all']],[ADMIN_PLATFORM_TRENDS_SQL,[status.day,status.day,'daily']],[ADMIN_PLATFORM_COHORT_SQL,[status.day,status.day,status.day]],[ADMIN_SPONSOR_INVENTORY_SQL,[status.day,status.day]],[ADMIN_NATIVE_ADOPTION_SQL,[status.day,status.day,status.day]]]){
    assert.deepEqual((await fixtureQuery(report,params)).rows,(await fixtureQuery(oldComplete(report),params)).rows,'Optimized reporting matches exact historical answer-count report');
  }
  const trends=(await fixtureQuery(ADMIN_PLATFORM_TRENDS_SQL,[status.day,status.day,'daily'])).rows;
  const dayTotal=trends.find(r=>r.period==='day'&&r.environment==='all'&&r.platform==='all');
  const weekTotal=trends.find(r=>r.period==='week'&&r.environment==='all'&&r.platform==='all');
  assert.ok(dayTotal&&weekTotal);assert.equal(dayTotal.completions,weekTotal.completions);assert.equal(dayTotal.active_player_ids,weekTotal.active_player_ids);
  const coverage=(await fixtureQuery(ADMIN_ATTRIBUTION_COVERAGE_SQL)).rows[0];assert.ok(coverage.first_start_stamp&&coverage.first_completion_stamp);
  const inventory=(await fixtureQuery(ADMIN_SPONSOR_INVENTORY_SQL,[status.day,status.day])).rows;
  const traffic=(await fixtureQuery(TRAFFIC_SQL,[status.day,status.day])).rows[0];
  const trafficPeriods=typeof traffic.periods==='string'?JSON.parse(traffic.periods):traffic.periods||[];
  const currentTraffic=trafficPeriods.find(p=>p.current_window);
  assert.ok(currentTraffic&&Number(currentTraffic.screen_visits)>=1,'TRAFFIC_SQL counts passive screen visits in Postgres');
  const visits=(await fixtureQuery(VISITS_SQL,[status.day,status.day,JSON.stringify(ALL_INVENTORY)])).rows;
  const homeBannerVisit=visits.find(r=>r.slot==='home_banner'&&r.platform==='all');
  assert.ok(homeBannerVisit&&Number(homeBannerVisit.gross)>=1&&Number(homeBannerVisit.visible)>=1,'VISITS_SQL aggregates passive visit and visible proxy rows in Postgres');
  const product=(await fixtureQuery(ADMIN_PRODUCT_PLATFORM_SQL,[status.day,status.day])).rows;
  assert.ok(product.some(r=>r.event_name==='daily_share_arrival'&&r.platform==='ios'&&Number(r.stamped_events)>0));
  assert.ok(!product.some(r=>r.event_name==='unrelated_fixture_event'));
  assert.ok(Number((await fixtureQuery(ADMIN_NATIVE_ADOPTION_SQL,[status.day,status.day,status.day])).rows[0].matched_accounts)===0,'Immature adoption windows excluded');
  for(const row of inventory){assert.ok(Number(row.eligible_player_ids)<=Number(row.player_ids));assert.ok(Number(row.player_ids)<=Number(row.opportunities));}
  for(const row of inventory)assert.equal(Number(row.opportunities),['membership_eligible','ad_free','blocked','unknown'].reduce((n,k)=>n+Number(row[k]),0));
  assert.ok(inventory.some(r=>r.stage==='result'&&r.environment==='mixed'&&r.platform==='ios'&&Number(r.membership_eligible)===1),'Repeated checks deduplicate; starts and picks alone never count');
  assert.ok(inventory.some(r=>r.stage==='home_banner'&&r.platform==='web'&&Number(r.membership_eligible)===1));
  for(const [stage,platform] of [['presenting_home','web'],['leaderboard','ios']]){
    const row=inventory.find(r=>r.stage===stage&&r.environment==='hub'&&r.platform===platform);
    assert.ok(row,stage);
    assert.equal(Number(row.opportunities),1,'repeat checks deduplicate within platform/day/placement');
    assert.equal(Number(row.membership_eligible),1);
    assert.ok(!inventory.some(r=>r.stage===stage&&['mixed','latest','powered-cube'].includes(r.environment)),'shared slot never attributed to format');
  }
  const report=(await fixtureQuery(ADMIN_PLATFORM_SQL,[status.day,status.day,'daily'])).rows;
  for(const format of ['all','mixed','latest','powered-cube']){
    const total=report.find(row=>row.environment===format&&row.platform==='all');
    assert.ok(total,format);
    const split=report.filter(row=>row.environment===format&&row.platform!=='all');
    for(const metric of ['run_starts','run_completions','completed_start_cohort'])
      assert.equal(split.reduce((n,row)=>n+Number(row[metric]),0),Number(total[metric]),format+' '+metric);
    assert.ok(split.reduce((n,row)=>n+Number(row.completing_player_ids),0)>=Number(total.completing_player_ids));
  }
  assert.ok(report.some(row=>row.environment==='mixed'&&row.platform==='ios'&&Number(row.run_completions)>0));
  assert.ok(report.some(row=>row.environment==='mixed'&&row.platform==='ios'&&Number(row.observed_resumed_runs)>0));
  assert.ok(report.some(row=>row.environment==='mixed'&&row.platform==='native_unknown'&&Number(row.observed_resumed_runs)>0));
  const totalResume=report.find(row=>row.environment==='mixed'&&row.platform==='all');
  assert.ok(Number(totalResume.observed_resumed_runs)<=report.filter(row=>row.environment==='mixed'&&row.platform!=='all').reduce((n,r)=>n+Number(r.observed_resumed_runs),0),'Resume totals deduplicate by run across platforms');
  assert.ok(report.some(row=>row.environment==='powered-cube'&&row.platform==='android'&&Number(row.run_starts)>0));
  const detail=(await fixtureQuery(ADMIN_PLATFORM_DETAILS_SQL,[status.day,status.day,'daily'])).rows[0];
  const merged=(await fixtureQuery(ADMIN_PLATFORM_OVERVIEW_SQL,[status.day,status.day,'daily'])).rows[0];
  assert.deepEqual(JSON.parse(merged.platform_rows,(_key,v)=>typeof v==='number'?String(v):v),report);
  assert.equal(merged.transitions,detail.transitions);
  assert.equal(merged.adoption,detail.adoption);
  const transitions=JSON.parse(detail.transitions),adoption=JSON.parse(detail.adoption);
  assert.ok(transitions.some(row=>row.environment==='mixed'&&row.start_platform==='web'&&row.completion_platform==='ios'&&row.completions>0));
  assert.ok(transitions.some(row=>row.environment==='powered-cube'&&row.start_platform==='android'&&row.completion_platform==='web'&&row.completions>0));
  const allAdoption=adoption.find(row=>row.environment==='all');
  assert.ok(allAdoption.web_and_native>=1,'One existing identity completed Dailies on web and native');
  assert.equal(allAdoption.web_only_observed+allAdoption.native_only_observed+allAdoption.web_and_native+allAdoption.unknown_only,allAdoption.total_identities);
  assert.equal(transitions.filter(row=>row.environment==='all').reduce((sum,row)=>sum+row.completions,0),Number(report.find(row=>row.environment==='all'&&row.platform==='all').run_completions));

  // Synthetic non-Daily dates exercise accepted-time versus legacy persistence
  // fallback, a start outside the report window, and QA exclusion. The fixture
  // is local-only and deletes these rows before continuing the existing suite.
  const synthetic=crypto.randomUUID(),qa=crypto.randomUUID(),fixtureIds=[];
  const reportParams=[status.day,status.day,'practice'];
  const beforePractice=(await fixtureQuery(ADMIN_PLATFORM_SQL,reportParams)).rows.find(row=>row.environment==='all'&&row.platform==='all');
  const addPractice=async({owner=synthetic,startOffset=0,accepted=true,legacy=false,unplaced=false,qaFlag=false}={})=>{
    const id=crypto.randomUUID();fixtureIds.push(id);
    await fixtureQuery(`INSERT INTO draft_run_sessions(id,player_id,seed,corpus_version,scoring_version,puzzle_ids,seen_sources,answers,environment,custom_set_ids,
      created_at,completion_accepted_at,result_persisted_at,start_platform,completion_platform,start_native_transport,completion_native_transport,measurement_qa)
      SELECT $1::uuid,$2::uuid,$1::text,corpus_version,scoring_version,puzzle_ids,'[]'::jsonb,answers,'mixed','[]'::jsonb,
        (($3::date+$4::int)::timestamp+interval '12 hours') AT TIME ZONE 'America/Los_Angeles',
        CASE WHEN $5::boolean THEN ($3::date::timestamp+interval '12 hours') AT TIME ZONE 'America/Los_Angeles' END,
        CASE WHEN $6::boolean THEN ($3::date::timestamp+interval '13 hours') AT TIME ZONE 'America/Los_Angeles' END,
        CASE WHEN $5::boolean THEN 'web' ELSE 'unknown' END,
        CASE WHEN $5::boolean THEN 'android' ELSE 'unknown' END,
        false,$5::boolean,$7::boolean
      FROM draft_run_sessions WHERE player_id=$8::uuid AND day=$3::date AND environment='mixed' LIMIT 1`,
      [id,owner,status.day,startOffset,accepted,legacy&&!unplaced,qaFlag,player.playerId]);
  };
  try {
    await fixtureQuery("INSERT INTO players(id,display_name) VALUES($1::uuid,'Platform report fixture'),($2::uuid,'QA platform fixture')",[synthetic,qa]);
    await addPractice({startOffset:-1});
    await addPractice({accepted:false,legacy:true});
    await addPractice({accepted:false,unplaced:true});
    const resumeId=fixtureIds.at(-1);
    await fixtureQuery("INSERT INTO draft_run_resume_observations(session_id,resume_day,platform) VALUES($1::uuid,$2::date,'web'),($1::uuid,$2::date,'ios')",[resumeId,status.day]);
    await addPractice({owner:qa,qaFlag:true});
    const practice=(await fixtureQuery(ADMIN_PLATFORM_SQL,reportParams)).rows.find(row=>row.environment==='all'&&row.platform==='all');
    const delta=key=>Number(practice[key])-Number(beforePractice?.[key]||0);
    assert.equal(delta('run_starts'),2,'Starts use the Pacific creation date');
    assert.equal(delta('run_completions'),2,'Completions use acceptance or legacy persistence date, never the start date');
    assert.equal(delta('completed_start_cohort'),2);
    assert.equal(delta('legacy_timed_completions'),1);
    assert.equal(delta('unplaced_completed_starts'),1);
    assert.equal(delta('observed_resumed_runs'),1,'Two platforms on one run count once in total');
    assert.equal(delta('completing_linked_or_guest_identities'),1,'Repeated completions deduplicate within the window');
  } finally {
    for(const id of fixtureIds){
      await fixtureQuery('DELETE FROM draft_run_sessions WHERE id=$1::uuid',[id]);
      assert.equal((await fixtureQuery('SELECT count(*) n FROM draft_run_resume_observations WHERE session_id=$1::uuid',[id])).rows[0].n,'0','Session deletion cascades to resume observations');
    }
    await fixtureQuery('DELETE FROM players WHERE id IN ($1::uuid,$2::uuid)',[synthetic,qa]);
  }
  // Synthetic first-Daily cohorts on a fully elapsed day. Compare deltas to
  // the actual local fixture, never production. Include cross-platform returns,
  // two first-day platforms, unknown history, QA, and a non-converting start.
  const offsetGameDay=async(day,offset)=>(await fixtureQuery('SELECT ($1::date+$2::int)::text AS report_day',[day,offset])).rows[0].report_day;
  const cohortDay=await offsetGameDay(status.day,-10);
  const cohortParams=[cohortDay,cohortDay,status.day],cohortPeople=Array.from({length:4},()=>crypto.randomUUID());
  const cohortBefore=(await fixtureQuery(ADMIN_PLATFORM_COHORT_SQL,cohortParams)).rows;
  const cohortIds=[];
  const addDaily=async(owner,offset,startPlatform,finishPlatform,{environment='mixed',complete=true,qaFlag=false}={})=>{
    const id=crypto.randomUUID();cohortIds.push(id);
    await fixtureQuery(`INSERT INTO draft_run_sessions(id,player_id,day,seed,corpus_version,scoring_version,puzzle_ids,seen_sources,answers,environment,created_at,
      completion_accepted_at,start_platform,completion_platform,start_native_transport,completion_native_transport,measurement_qa)
      SELECT $1::uuid,$2::uuid,$3::date+$4::int,$1::text,corpus_version,scoring_version,puzzle_ids,'[]'::jsonb,
        CASE WHEN $5::boolean THEN answers ELSE '[]'::jsonb END,$6,
        (($3::date+$4::int)::timestamp+interval '12 hours') AT TIME ZONE 'America/Los_Angeles',
        CASE WHEN $5::boolean AND $8<>'unknown' THEN (($3::date+$4::int)::timestamp+interval '13 hours') AT TIME ZONE 'America/Los_Angeles' END,
        $7,$8,$7 IN ('ios','android'),$8 IN ('ios','android'),$9::boolean
      FROM draft_run_sessions WHERE player_id=$10::uuid AND day=$11::date AND environment='mixed' LIMIT 1`,
      [id,owner,cohortDay,offset,complete,environment,startPlatform,finishPlatform,qaFlag,player.playerId,status.day]);
  };
  try {
    for(const [i,id] of cohortPeople.entries())await fixtureQuery('INSERT INTO players(id,display_name) VALUES($1::uuid,$2)',[id,i===3?'QA platform cohort':'Platform cohort fixture']);
    const [mixed,unknown,nonconvert,qaPlayer]=cohortPeople;
    await addDaily(mixed,0,'web','ios');
    await addDaily(mixed,0,'android','web',{environment:'powered-cube'});
    await addDaily(mixed,1,'web','web');
    await addDaily(mixed,6,'web','web');
    await addDaily(unknown,0,'unknown','unknown');
    await addDaily(nonconvert,0,'ios','unknown',{complete:false});
    await addDaily(qaPlayer,0,'web','web',{qaFlag:true});
    const after=(await fixtureQuery(ADMIN_PLATFORM_COHORT_SQL,cohortParams)).rows;
    const delta=(kind,platform,key)=>Number(after.find(r=>r.kind===kind&&r.platform===platform)?.[key]||0)-Number(cohortBefore.find(r=>r.kind===kind&&r.platform===platform)?.[key]||0);
    assert.equal(delta('first_start','all','cohort_people'),3);
    assert.equal(delta('first_start','all','conversion_mature'),3);
    assert.equal(delta('first_start','all','conversion_completed'),2);
    assert.equal(delta('first_start','mixed','cohort_people'),1);
    assert.equal(delta('first_start','ios','conversion_completed'),0);
    assert.equal(delta('first_completion','all','cohort_people'),2);
    assert.equal(delta('first_completion','mixed','next_day_returned'),1,'Return on another platform counts');
    assert.equal(delta('first_completion','mixed','seven_day_returned'),1);
    assert.equal(delta('first_completion','mixed','three_in_seven_reached'),1);
    assert.equal(delta('first_completion','mixed','fourteen_day_mature'),0,'Immature long windows are not denominators');
    assert.equal(delta('first_completion','mixed','thirty_day_mature'),0);
    assert.equal(delta('first_completion','unknown','cohort_people'),1,'Historical unknown stays in the cohort');
    const totals=kind=>after.filter(r=>r.kind===kind&&r.platform!=='all').reduce((n,r)=>n+Number(r.cohort_people),0);
    for(const kind of ['first_start','first_completion'])assert.equal(totals(kind),Number(after.find(r=>r.kind===kind&&r.platform==='all').cohort_people));
    const later=(await fixtureQuery(ADMIN_PLATFORM_COHORT_SQL,[await offsetGameDay(cohortDay,1),await offsetGameDay(cohortDay,6),status.day])).rows;
    const baselineLater=(await fixtureQuery(ADMIN_PLATFORM_COHORT_SQL,[status.day,status.day,status.day])).rows;
    assert.ok(baselineLater.every(r=>Number(r.conversion_mature)===0&&Number(r.next_day_mature)===0&&Number(r.seven_day_mature)===0),'Current-day cohorts have no mature follow-up');
    assert.ok(later.every(r=>Number(r.cohort_people)>=0),'Later window is computed from first-ever days');
  } finally {
    for(const id of cohortIds)await fixtureQuery('DELETE FROM draft_run_sessions WHERE id=$1::uuid',[id]);
    for(const id of cohortPeople)await fixtureQuery('DELETE FROM players WHERE id=$1::uuid',[id]);
  }
  const {ADMIN_MEMBERSHIP_PLATFORM_SQL}=await import('../worker/admin-dashboard.mjs');
  const funnelDay=await offsetGameDay(status.day,-12);
  const funnelParams=[funnelDay,funnelDay],funnelBefore=(await fixtureQuery(ADMIN_MEMBERSHIP_PLATFORM_SQL,funnelParams)).rows[0];
  const [funnelOne,funnelTwo]=Array.from({length:2},()=>crypto.randomUUID()),funnelAuth=crypto.randomUUID();
  try {
    await fixtureQuery("INSERT INTO players(id,display_name) VALUES($1::uuid,'Membership fixture'),($2::uuid,'Membership fixture')",[funnelOne,funnelTwo]);
    await fixtureQuery('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,false)',[funnelAuth,'Membership fixture','membership-'+funnelAuth+'@example.invalid']);
    await fixtureQuery('INSERT INTO account_links(auth_user_id,player_id) VALUES($1::uuid,$2::uuid)',[funnelAuth,funnelTwo]);
    const {membershipAdvertisingSnapshot}=await import('../worker/patreon.mjs');
    const {sponsorshipPlacementState}=await import('../worker/sponsorship-serving.mjs');
    const membershipState=async()=>sponsorshipPlacementState(await membershipAdvertisingSnapshot(fixtureQuery,funnelAuth));
    assert.equal(await membershipState(),'eligible','Linked free account');
    // Main now includes Play billing. Active provider grants are evaluated
    // using the existing membership snapshot only when a placement is requested.
    const grant=async(provider,capability)=>fixtureQuery(`INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at)
      VALUES($1::uuid,$2,$3,'platform-fixture',now()+interval '1 day')`,[funnelAuth,capability,provider]);
    await grant('google-play','custom_corpus');
    assert.equal(await membershipState(),'blocked','Partial Play grants fail closed');
    await grant('google-play','unlimited_cube_practice');
    assert.equal(await membershipState(),'ad_free','Active Google Play Elite is never sponsor eligible');
    await fixtureQuery("UPDATE entitlement_grants SET expires_at=now()-interval '1 second' WHERE auth_user_id=$1::uuid AND provider='google-play'",[funnelAuth]);
    assert.equal(await membershipState(),'eligible','Expired Play grants do not exclude an otherwise free account');
    await grant('apple-app-store','custom_corpus');
    assert.equal(await membershipState(),'ad_free','Active Apple grant preserves existing ad-free contract');
    await fixtureQuery("DELETE FROM entitlement_grants WHERE auth_user_id=$1::uuid",[funnelAuth]);
    await fixtureQuery(`INSERT INTO provider_accounts(auth_user_id,provider,provider_user_id,provider_campaign_id,membership_status,tier_ids,last_synced_at)
      VALUES($1::uuid,'patreon',$2,'16808916','active_patron','["29631835"]'::jsonb,now())`,[funnelAuth,'fixture-'+funnelAuth]);
    assert.equal(await membershipState(),'ad_free','Paid Supporter is ad-free without Elite capabilities');
    await fixtureQuery("UPDATE provider_accounts SET tier_ids='[]'::jsonb,last_synced_at=now()-interval '4 hours' WHERE auth_user_id=$1::uuid",[funnelAuth]);
    assert.equal(await membershipState(),'blocked','Stale membership fails closed');
    await fixtureQuery("UPDATE provider_accounts SET last_synced_at=now(),sync_requested_at=now() WHERE auth_user_id=$1::uuid",[funnelAuth]);
    assert.equal(await membershipState(),'blocked','Pending sync fails closed');
    await fixtureQuery("DELETE FROM provider_accounts WHERE auth_user_id=$1::uuid",[funnelAuth]);
    const event=async(owner,name,offset,props)=>fixtureQuery(`INSERT INTO analytics_events(player_id,event_name,event_props,created_at) VALUES($1::uuid,$2,$3::jsonb,
      ($4::date::timestamp AT TIME ZONE 'America/Los_Angeles')+$5::int*interval '1 hour')`,[owner,name,JSON.stringify(props),funnelDay,offset]);
    await event(funnelOne,'membership_offer_viewed',1,{context:'android',attribution_platform:'web'});
    await event(funnelOne,'membership_offer_viewed',2,{context:'ios',attribution_platform:'ios'});
    await event(funnelOne,'membership_purchase_clicked',3,{attribution_platform:'ios'});
    await event(funnelOne,'elite_activated',26,{provider:'patreon'});
    await event(funnelTwo,'membership_offer_viewed',1,{context:'ios'});
    await event(funnelTwo,'membership_verification_succeeded',2,{context:'ios',outcome:'active'});
    const addChain=async(environment)=>fixtureQuery(`INSERT INTO apple_subscription_entitlements(original_transaction_id,auth_user_id,app_account_token,product_id,environment,status,last_transaction_id,last_event_signed_at,created_at)
      VALUES($1,$2::uuid,$2::uuid,'pro.packone.app.elite.monthly',$3,'expired',$1,now(),($4::date::timestamp AT TIME ZONE 'America/Los_Angeles')+interval '2 days')`,['fixture-'+environment+'-'+funnelAuth,funnelAuth,environment,funnelDay]);
    await addChain('Sandbox');
    const playRef='pa01'+crypto.randomUUID().replaceAll('-','');
    await fixtureQuery('INSERT INTO google_play_account_refs(ref,auth_user_id) VALUES($1,$2::uuid)',[playRef,funnelAuth]);
    const addPlayToken=async(environment)=>fixtureQuery(`INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,encrypted_token,environment,status,auto_renew_enabled,acknowledged,apply_version,last_observation_id,confirmed_at,observed_at,created_at)
      VALUES($1,$2::uuid,$3,'synthetic fixture not a provider token',$4,'expired',false,true,1,1,now(),now(),($5::date::timestamp AT TIME ZONE 'America/Los_Angeles')+interval '3 days')`,[crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-',''),funnelAuth,playRef,environment,funnelDay]);
    await addPlayToken('Sandbox');
    const withoutProduction=(await fixtureQuery(ADMIN_MEMBERSHIP_PLATFORM_SQL,funnelParams)).rows[0];
    const get=(data,section,platform,basis,key)=>Number(JSON.parse(data[section]).find(r=>r.platform===platform&&r.basis===basis)?.[key]||0);
    const diff=(data,section,platform,basis,key)=>get(data,section,platform,basis,key)-get(funnelBefore,section,platform,basis,key);
    assert.equal(diff(withoutProduction,'stages','all','all','offer_people'),2,'Three offer events from two identities');
    assert.equal(diff(withoutProduction,'stages','web','gateway','offer_people'),1,'Gateway attribution wins over declared context');
    assert.equal(diff(withoutProduction,'followups','web','gateway','offer_cohort'),1,'First offer anchors attribution despite a later iOS offer');
    assert.equal(diff(withoutProduction,'followups','web','gateway','patreon_activation'),1);
    assert.equal(diff(withoutProduction,'followups','ios','legacy_declared','verification_marker'),1);
    assert.equal(diff(withoutProduction,'followups','ios','legacy_declared','any_provider_observation'),0,'Client verification and Sandbox are not production provider evidence');
    assert.equal(diff(withoutProduction,'followups','ios','legacy_declared','play_observation'),0,'Play Sandbox excluded');
    await addPlayToken('Production');
    await addPlayToken('Production');
    const playOnly=(await fixtureQuery(ADMIN_MEMBERSHIP_PLATFORM_SQL,funnelParams)).rows[0];
    assert.equal(diff(playOnly,'followups','ios','legacy_declared','play_observation'),1,'Two verified production tokens count one existing identity after the original offer; not paid purchases');
    assert.equal(diff(playOnly,'followups','ios','legacy_declared','apple_observation'),0);
    assert.equal(diff(playOnly,'followups','all','all','any_provider_observation'),2);
    await addChain('Production');
    const withProduction=(await fixtureQuery(ADMIN_MEMBERSHIP_PLATFORM_SQL,funnelParams)).rows[0];
    assert.equal(diff(withProduction,'followups','ios','legacy_declared','apple_observation'),1,'Production chain observation, including expired/restored chains, stays separate from paid purchase');
    assert.equal(diff(withProduction,'followups','all','all','any_provider_observation'),2);
    assert.equal(diff(withProduction,'followups','all','all','mature'),2);
  } finally {
    await fixtureQuery('DELETE FROM google_play_subscription_entitlements WHERE auth_user_id=$1::uuid',[funnelAuth]);
    await fixtureQuery('DELETE FROM google_play_account_refs WHERE auth_user_id=$1::uuid',[funnelAuth]);
    await fixtureQuery('DELETE FROM apple_subscription_entitlements WHERE auth_user_id=$1::uuid',[funnelAuth]);
    await fixtureQuery('DELETE FROM provider_accounts WHERE auth_user_id=$1::uuid',[funnelAuth]);
    await fixtureQuery('DELETE FROM account_links WHERE auth_user_id=$1::uuid',[funnelAuth]);
    await fixtureQuery('DELETE FROM neon_auth."user" WHERE id=$1::uuid',[funnelAuth]);
    await fixtureQuery('DELETE FROM analytics_events WHERE player_id IN ($1::uuid,$2::uuid)',[funnelOne,funnelTwo]);
    await fixtureQuery('DELETE FROM players WHERE id IN ($1::uuid,$2::uuid)',[funnelOne,funnelTwo]);
  }
  console.log('Platform completion recovery, independent start/finish, adoption, acquisition, retention, membership evidence and Admin reconciliation passed.');
  // In the isolated fixture this player was non-QA at session creation,
  // so the immutable per-run measurement_qa flag correctly remains false.
  const {trophySourceLosses}=await import('../worker/trophy-source-record.mjs');
  const probe=(await fixtureQuery(`SELECT p.puzzle_id,p.set_id,p.source_draft_hash,${seededLosses} losses,
      (SELECT s.source_snapshot_id FROM corpus_source_snapshots s WHERE s.set_id=p.set_id LIMIT 1) snapshot
    FROM draft_run_verified_puzzles p ORDER BY p.puzzle_id LIMIT 1`)).rows[0];
  assert.equal(await trophySourceLosses(fixtureQuery,probe.puzzle_id),Number(probe.losses),'Real PostgreSQL resolves the frozen ledger record');
  const snapshotRow=losses=>fixtureQuery(`INSERT INTO corpus_source_snapshot_trajectories(source_snapshot_id,source_draft_hash,event_type,wins,losses,qualified,included)
    VALUES($1,$2,'PremierDraft',7,$3::smallint,true,true) ON CONFLICT(source_snapshot_id,source_draft_hash) DO UPDATE SET losses=EXCLUDED.losses`,[probe.snapshot,probe.source_draft_hash,losses]);
  await snapshotRow(Number(probe.losses));
  assert.equal(await trophySourceLosses(fixtureQuery,probe.puzzle_id),Number(probe.losses),'Agreeing snapshot and frozen ledgers keep the record');
  await snapshotRow((Number(probe.losses)+1)%3);
  assert.equal(await trophySourceLosses(fixtureQuery,probe.puzzle_id),null,'Disagreeing ledgers omit the record');
  await snapshotRow(3);
  assert.equal(await trophySourceLosses(fixtureQuery,probe.puzzle_id),null,'An invalid 7\u20133 entry is never shown as a trophy record');
  await fixtureQuery('DELETE FROM corpus_source_snapshot_trajectories WHERE source_snapshot_id=$1 AND source_draft_hash=$2',[probe.snapshot,probe.source_draft_hash]);
  assert.equal(await trophySourceLosses(fixtureQuery,'missing-puzzle'),null,'An unknown puzzle has no record');
  console.log('Real PostgreSQL trophy source record contract passed.');
  const insightQuery=fixtureQuery;
  const insightResult=await loadDraftRunInsights(insightQuery,player.playerId,{environment:'mixed',period:'all'});
  assert.equal(insightResult.unlocked,true,'Eight completed picks unlock Insights in real PostgreSQL');
  assert.ok(insightResult.eligible_decisions>=8);
  assert.equal(insightResult.formats.length,3);
  assert.ok(insightResult.pick_depth.length>0,'Real source pick numbers survive joins');
  assert.ok(insightResult.difficulty.some(d=>d.count>0),'Real rated puzzle difficulty joins');
  assert.ok(insightResult.months.every(row=>row.count>=10),'Only months with ten picks appear in progress');
  const inaccessible=await fetch('https://api-preview.packone.pro/growth/v1/profile/insights?environment=mixed');
  assert.equal(inaccessible.status,401,'Guest player cookie cannot authorize private Insights');
  const rankings=await fetch('https://api-preview.packone.pro/growth/v1/profile/rankings?period=week');
  assert.equal(rankings.status,401,'Gateway must route the private ranking endpoint and reject guests');
  const noMobileRankings=await fetch('https://api-preview.packone.pro/growth/v1/mobile/profile/rankings?period=week');
  assert.equal(noMobileRankings.status,401,'Native ranking route must reject unauthenticated requests');
  const noMobileAuth=await fetch('https://api-preview.packone.pro/growth/v1/mobile/profile/insights?environment=mixed');
  assert.notEqual(noMobileAuth.status,200,'Missing native account token denies private Insights');
  console.log('Real PostgreSQL Insights SQL, filtering and private-API denial contract passed.');
  // Use an actual saved fixture run as the first seven decisions, then
  // finish through the public worker. No separate paid corpus is needed.
  const filteredId=crypto.randomUUID();
  const statsResponse=async()=>{const response=await fetch('https://api-preview.packone.pro/growth/v1/stats');assert.equal(response.status,200);return response.json();};
  const profileResponse=async()=>{const response=await fetch('https://api-preview.packone.pro/growth/v1/profile/me');assert.equal(response.status,200);return response.json();};
  const statsBefore=await statsResponse(),profileBefore=await profileResponse();
  await fixtureQuery("INSERT INTO draft_run_sessions(id,player_id,seed,corpus_version,scoring_version,puzzle_ids,seen_sources,answers,environment,difficulty_version,selection_version,serving_policy_version,revision,practice_filters,leaderboard_eligible) SELECT $1::uuid,player_id,$1::text,corpus_version,scoring_version,puzzle_ids,seen_sources,answers-7,environment,difficulty_version,'filtered-eight-pick-v1',serving_policy_version,7,'{\"difficulty\":[\"hard\"]}'::jsonb,false FROM draft_run_sessions WHERE player_id=$2::uuid AND day=$3::date AND environment='mixed'",[filteredId,player.playerId,status.day]);
  let customRun=await request('/v1/runs/'+filteredId);
  assert.equal(customRun.answers.length,7);
  const viewId=crypto.randomUUID();
  assert.deepEqual(await request('/v1/runs/'+filteredId+'/view',{revision:7,puzzleId:customRun.current.puzzle_id,viewId}),{ok:true});
  const pick={revision:7,round:7,puzzleId:customRun.current.puzzle_id,cardId:customRun.current.candidates[0].id,viewId,activeMs:1000};
  customRun=await request('/v1/runs/'+filteredId+'/pick',pick);
  assert.equal(customRun.complete,true);assert.equal(customRun.answers.length,8);
  await request('/v1/runs/'+filteredId+'/pick',pick);
  const filteredExposure=(await fixtureQuery('SELECT observed,outcome,answered_at,score,trophy_match,active_ms FROM draft_run_decision_observations WHERE session_id=$1::uuid',[filteredId])).rows;
  assert.equal(filteredExposure.length,1);
  assert.ok(filteredExposure[0].observed===true||filteredExposure[0].observed==='t');
  for(const key of ['outcome','answered_at','score','trophy_match','active_ms'])assert.equal(filteredExposure[0][key],null,'No performance outcome: '+key);
  const refusedShare=await request('/v1/runs/'+filteredId+'/share',{},409);
  assert.match(refusedShare.error,/Custom Practice runs can.t be shared/);
  assert.equal(Number((await fixtureQuery('SELECT count(*) n FROM draft_run_shares WHERE session_id=$1::uuid',[filteredId])).rows[0].n),0);
  // Old preview links must not permit replay into a standard challenge.
  const staleShare=crypto.randomUUID().replaceAll('-','').slice(0,24);
  await fixtureQuery("INSERT INTO draft_run_shares(id,session_id,display_name,score,puzzle_ids) SELECT $2,id,'Fixture',score,puzzle_ids FROM draft_run_sessions WHERE id=$1::uuid",[filteredId,staleShare]);
  try { await request('/v1/shared-runs/'+staleShare,undefined,404); }
  finally {await fixtureQuery('DELETE FROM draft_run_shares WHERE id=$1',[staleShare]);}
  assert.equal((await fixtureQuery('SELECT count(*) n FROM draft_run_resume_observations WHERE session_id=$1::uuid',[filteredId])).rows[0].n,'0');
  const resultRows=await fixtureQuery('SELECT id::text cursor FROM game_results WHERE player_id=$1::uuid AND client_result_id=$2',[player.playerId,'draft-run:'+filteredId]);
  assert.equal(resultRows.rows.length,1,'Custom Practice saves exactly one owned history result');
  assert.equal((await fixtureQuery('SELECT count(*) n FROM game_result_environments WHERE game_result_id=$1::bigint',[resultRows.rows[0].cursor])).rows[0].n,'0');
  assert.deepEqual((await fixtureQuery("SELECT event_name FROM analytics_events WHERE player_id=$1::uuid AND event_props->>'run_id'=$2 ORDER BY event_name",[player.playerId,filteredId])).rows,[{event_name:'custom_practice_completed'}]);
  assert.deepEqual(await statsResponse(),statsBefore,'All standard stats, including legacy recent form, remain unchanged');
  const expectedPlayedAt='2026-09-27T00:13:12.987Z';
  // Real PostgreSQL raw timestamptz uses a space and +00, which native Date parsers can reject.
  await fixtureQuery("UPDATE game_results SET played_at='2026-09-26 17:43:12.987654-06:30'::timestamptz WHERE id=$1::bigint",[resultRows.rows[0].cursor]);
  const profileAfter=await profileResponse();
  assert.equal(profileAfter.recent.find(row=>row.cursor===resultRows.rows[0].cursor)?.played_at,expectedPlayedAt,'Recent list emits portable ISO UTC');
  assert.ok(profileAfter.trend.length>0,'Standard trend fixture exists');
  for(const row of profileAfter.trend)assert.equal(new Date(row.played_at).toISOString(),row.played_at,'Trend emits portable ISO UTC');
  for(const key of ['summary','by_set','by_mode','trend','achievements'])assert.deepEqual(profileAfter[key],profileBefore[key],key+' remains unchanged');
  const historyResponse=await fetch('https://api-preview.packone.pro/growth/v1/profile/history');
  assert.equal(historyResponse.status,200);
  const historyRow=(await historyResponse.json()).rows.find(row=>row.cursor===resultRows.rows[0].cursor);
  assert.equal(historyRow?.custom_practice,true,'Owner still sees and can identify the completed Custom Practice run');
  assert.equal(historyRow?.played_at,expectedPlayedAt,'History emits portable ISO UTC');
  const cursor=(BigInt(resultRows.rows[0].cursor)+1n).toString();
  const pagedHistory=await fetch('https://api-preview.packone.pro/growth/v1/profile/history?cursor='+cursor);
  assert.equal(pagedHistory.status,200);
  assert.equal((await pagedHistory.json()).rows.find(row=>row.cursor===resultRows.rows[0].cursor)?.played_at,expectedPlayedAt,'Cursor page uses the same date shape');
  // by_set[].last_played_at and achievements[].earned_at use the same ISO UTC
  // shape. Local evening at a non-UTC offset crosses midnight (and the year) in UTC.
  const isoUtc=(value,label)=>assert.equal(new Date(value).toISOString(),value,label);
  const latestStandard=(await fixtureQuery("SELECT id::text id,played_at::text played_at FROM game_results WHERE player_id=$1::uuid AND client_result_id IS DISTINCT FROM $2 ORDER BY id DESC LIMIT 1",[player.playerId,'draft-run:'+filteredId])).rows[0];
  assert.ok(latestStandard,'A standard result fixture exists');
  const unlockedBefore=profileAfter.achievements.find(item=>item.unlocked&&item.earned_at);
  assert.ok(unlockedBefore,'An earned achievement fixture exists');
  const savedEarned=(await fixtureQuery('SELECT earned_at::text earned_at FROM player_achievements WHERE player_id=$1::uuid AND achievement_id=$2',[player.playerId,unlockedBefore.id])).rows[0].earned_at;
  try {
    await fixtureQuery("UPDATE game_results SET played_at='2099-12-31 21:45:07.123456-05:00'::timestamptz WHERE id=$1::bigint",[latestStandard.id]);
    await fixtureQuery("UPDATE player_achievements SET earned_at='2099-12-31 19:30:00.4567-06:30'::timestamptz WHERE player_id=$1::uuid AND achievement_id=$2",[player.playerId,unlockedBefore.id]);
    const dated=await profileResponse();
    assert.ok(dated.by_set.length>0,'Environment record fixture exists');
    for(const row of dated.by_set)isoUtc(row.last_played_at,'by_set last played emits portable ISO UTC');
    assert.ok(dated.by_set.some(row=>row.last_played_at==='2100-01-01T02:45:07.123Z'),'by_set last played is the UTC instant with millisecond precision');
    for(const item of dated.achievements.filter(item=>item.earned_at!=null))isoUtc(item.earned_at,'Achievement earned date emits portable ISO UTC');
    assert.equal(dated.achievements.find(item=>item.id===unlockedBefore.id)?.earned_at,'2100-01-01T02:00:00.456Z','Earned date is the UTC instant with millisecond precision');
    for(const item of dated.achievements.filter(item=>!item.unlocked))assert.equal(item.earned_at,undefined,'Locked achievements have no earned date');
    assert.deepEqual(dated.by_set.map(row=>row.set_id),profileAfter.by_set.map(row=>row.set_id),'Environment order is unchanged');
    assert.deepEqual(dated.achievements.map(({earned_at,...rest})=>rest),profileAfter.achievements.map(({earned_at,...rest})=>rest),'Achievement unlocks are unchanged');
  } finally {
    await fixtureQuery('UPDATE game_results SET played_at=$2::timestamptz WHERE id=$1::bigint',[latestStandard.id,latestStandard.played_at]);
    await fixtureQuery('UPDATE player_achievements SET earned_at=$3::timestamptz WHERE player_id=$1::uuid AND achievement_id=$2',[player.playerId,unlockedBefore.id,savedEarned]);
  }
  // Fill the recent-history limit entirely with Custom Practice. One profile
  // request must still retrieve the prior thirty standard trend points.
  const extraIds=Array.from({length:31},()=>crypto.randomUUID());
  try {
   await fixtureQuery(`WITH added AS (
     INSERT INTO draft_run_sessions(id,player_id,seed,corpus_version,scoring_version,puzzle_ids,seen_sources,answers,environment,difficulty_version,selection_version,serving_policy_version,revision,practice_filters,leaderboard_eligible,score,result_persisted_at)
     SELECT x.id,player_id,x.id::text,corpus_version,scoring_version,puzzle_ids,seen_sources,answers,environment,difficulty_version,selection_version,serving_policy_version,revision,practice_filters,false,score,now()
     FROM draft_run_sessions CROSS JOIN unnest($2::uuid[]) x(id) WHERE draft_run_sessions.id=$1::uuid
     RETURNING id,player_id,seed,score)
     INSERT INTO game_results(player_id,set_id,mode,score,grade,seed,is_daily,client_result_id)
     SELECT player_id,'mixed','draft_run',score,'B',seed,false,'draft-run:'||id::text FROM added`,[filteredId,'{'+extraIds.join(',')+'}']);
   const filled=await profileResponse();
   assert.equal(filled.recent.length,30);
   assert.ok(filled.recent.every(row=>row.custom_practice===true));
   assert.deepEqual(filled.trend,profileBefore.trend,'Filtered history does not crowd standard chart points out');
  } finally {
   await fixtureQuery("DELETE FROM game_results WHERE player_id=$1::uuid AND client_result_id=ANY($2::text[])",[player.playerId,'{'+extraIds.map(id=>'draft-run:'+id).join(',')+'}']);
   await fixtureQuery('DELETE FROM draft_run_sessions WHERE id=ANY($1::uuid[])',['{'+extraIds.join(',')+'}']);
  }
  const insightsAfter=await loadDraftRunInsights(insightQuery,player.playerId,{environment:'mixed',period:'all'});
  assert.deepEqual(insightsAfter,insightResult,'Insights already excludes the filtered selection version');
  console.log('Custom Practice final pick, retry, result history, and standard profile isolation passed.');
  // Merge the actual completed fixture guest into a synthetic linked account
  // using the production merge routine, inside a transaction we roll back.
  // The copied result must not lose the original immutable completion stamp.
  const mergeFixture=await pool.connect();
  const mergeQuery=(text,values=[])=>mergeFixture.query({text,values,types:textTypes});
  const target=crypto.randomUUID(),auth=crypto.randomUUID();
  const snapshots=async(owner)=>(await mergeQuery(`SELECT s.id,s.start_platform,s.completion_platform,s.completion_native_transport,
      s.completion_accepted_at,
      r.completion_platform result_platform,r.completion_native_transport result_native,r.completion_accepted_at result_accepted_at,
      r.score,r.grade,
      (SELECT count(*) FROM draft_run_resume_observations o WHERE o.session_id=s.id)::text resumes,
      (SELECT count(*) FROM analytics_events e WHERE e.player_id=s.player_id AND e.event_props->>'run_id'=s.id::text AND e.event_name='daily_completed')::text completion_events
      FROM draft_run_sessions s JOIN game_results r ON r.player_id=s.player_id AND r.client_result_id='draft-run:'||s.id::text
      WHERE s.player_id=$1::uuid AND s.day=$2::date ORDER BY s.id`,[owner,status.day])).rows;
  try {
    await mergeQuery('BEGIN');
    const before=await snapshots(player.playerId);
    assert.equal(before.length,3);
    assert.ok(before.some(row=>row.completion_platform==='ios'&&row.completion_accepted_at));
    await mergeQuery("INSERT INTO players(id,display_name) VALUES($1::uuid,'Merge target fixture')",[target]);
    await mergeQuery('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,true)',[auth,'Merge fixture','merge-'+auth+'@example.invalid']);
    await mergeQuery('INSERT INTO account_links(auth_user_id,player_id) VALUES($1::uuid,$2::uuid)',[auth,target]);
    await mergeQuery('SELECT merge_pack1_player($1::uuid,$2::uuid)',[player.playerId,target]);
    assert.deepEqual(await snapshots(target),before,'Guest-to-account merge retains start/finish, result stamp, eligibility, scores, resume and completion event counts');
    assert.deepEqual(await snapshots(player.playerId),[],'Source records no longer belong to the guest');
    console.log('Real PostgreSQL guest-to-account attribution preservation passed.');
  } finally {await mergeQuery('ROLLBACK');mergeFixture.release();}
  await firstDailyContract({player,fixtureQuery,request,completedRuns});
} finally {await pool.end();}

// A new guest finishing their first web Daily gets one stable reference
// through the real gateway, worker and SQL. Everyone else gets none.
async function firstDailyContract({player,fixtureQuery,request,completedRuns}) {
  const {firstDailyConversion,conversionReference}=await import('../worker/first-daily-conversion.mjs');
  const {query}=await import('../worker/growth-function.js');
  const template=completedRuns.at(-1);
  assert.equal((await request('/v1/runs/'+template)).first_daily_conversion,undefined,'A player with an earlier Daily is not new');
  cookies.clear();memory.clear();memory.set('pack1-player-name-v1','First Daily Tester');
  const guest=await (await import('../growth-api.mjs?first-daily')).ensurePackSession();assert.notEqual(guest.playerId,player.playerId);
  const copy=async(owner,changes={})=>{
    const id=crypto.randomUUID();
    await fixtureQuery(`INSERT INTO draft_run_sessions SELECT (jsonb_populate_record(s,jsonb_build_object('id',$2::uuid,'player_id',$3::uuid,
      'daily_account_id',null,'result_persisted_at',null,'completion_platform','web','completion_accepted_at',now(),'created_at',now(),'measurement_qa',false)||$4::jsonb)).*
      FROM draft_run_sessions s WHERE s.id=$1::uuid`,[template,id,owner,JSON.stringify(changes)]);
    return id;
  };
  const first=await copy(guest.playerId,{environment:'mixed'});
  const confirmed=await request('/v1/runs/'+first);
  assert.equal(confirmed.complete,true);
  assert.equal(confirmed.first_daily_conversion,conversionReference(first));
  assert.equal((await request('/v1/runs/'+first)).first_daily_conversion,confirmed.first_daily_conversion,'Refresh repeats the same reference');
  const second=await copy(guest.playerId,{environment:'latest'});
  assert.equal((await request('/v1/runs/'+second)).first_daily_conversion,undefined,'A second Daily is never a first');
  assert.equal((await request('/v1/runs/'+first)).first_daily_conversion,confirmed.first_daily_conversion,'The first run stays the only first');

  const saved=async id=>(await fixtureQuery('SELECT * FROM draft_run_sessions WHERE id=$1::uuid',[id])).rows[0];
  const check=async({changes={},name='Synthetic finisher',prepare,event=true}={})=>{
    const owner=crypto.randomUUID();
    await fixtureQuery('INSERT INTO players(id,display_name) VALUES($1::uuid,$2)',[owner,name]);
    const id=await copy(owner,{result_persisted_at:new Date().toISOString(),...changes});
    if(event)await fixtureQuery("INSERT INTO analytics_events(player_id,event_name,event_props) VALUES($1::uuid,'daily_completed',jsonb_build_object('run_id',$2::text))",[owner,id]);
    await prepare?.(owner,id);
    const row=await saved(id);
    return firstDailyConversion(query,{...row,practice_filters:row.practice_filters?JSON.parse(row.practice_filters):null});
  };
  const account=async(owner,admin=false)=>{
    const auth=crypto.randomUUID();
    await fixtureQuery('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,true)',[auth,'Fixture','first-'+auth+'@example.invalid']);
    await fixtureQuery('INSERT INTO account_links(auth_user_id,player_id) VALUES($1::uuid,$2::uuid)',[auth,owner]);
    if(admin)await fixtureQuery('INSERT INTO pack1_admins(auth_user_id) VALUES($1::uuid)',[auth]);
    return auth;
  };
  const earlier="now()-interval '30 days'";
  assert.ok(await check(),'The synthetic baseline is eligible');
  assert.ok(await check({prepare:owner=>account(owner)}),'A new signed-in player is eligible');
  const excluded={
    'app completion':{changes:{completion_platform:'ios',completion_native_transport:true}},
    'QA run':{changes:{measurement_qa:true}},
    'QA player':{name:'QA browser'},
    'smoke player':{name:'Production smoke'},
    'practice':{changes:{day:null}},
    'old completion':{changes:{completion_accepted_at:new Date(Date.now()-25*3600000).toISOString()}},
    'unconfirmed completion':{event:false},
    'admin':{prepare:owner=>account(owner,true)},
    'earlier event':{prepare:owner=>fixtureQuery(`INSERT INTO analytics_events(player_id,event_name,event_props,created_at) VALUES($1::uuid,'daily_completed','{"run_id":"older"}',${earlier})`,[owner])},
    'earlier result':{prepare:owner=>fixtureQuery(`INSERT INTO game_results(player_id,set_id,mode,score,grade,is_daily,client_result_id,played_at) VALUES($1::uuid,'mixed','draft_run',80,'B',true,'older',${earlier})`,[owner])},
    'earlier score':{prepare:owner=>fixtureQuery(`INSERT INTO scores(player_id,challenge_date,set_id,mode,score,grade,selections_json,created_at) VALUES($1::uuid,'2026-01-01','mixed','draft_run',80,'B','[]',${earlier})`,[owner])},
    'earlier run':{prepare:owner=>copy(owner,{environment:'mixed',day:'2026-01-01',completion_accepted_at:null})},
    'earlier run on the same account':{prepare:async owner=>{const auth=await account(owner);await copy(player.playerId,{environment:'mixed',day:'2026-01-02',completion_accepted_at:null,daily_account_id:auth});}},
  };
  for(const [name,options] of Object.entries(excluded))assert.equal(await check(options),null,name+' is excluded');
  const abandoned=async owner=>{const id=await copy(owner,{environment:'mixed',day:'2026-01-03',completion_accepted_at:null});await fixtureQuery("UPDATE draft_run_sessions SET answers='[]'::jsonb,score=NULL WHERE id=$1::uuid",[id]);};
  assert.ok(await check({prepare:abandoned}),'An earlier abandoned run is not a completed Daily');
  console.log('First Daily conversion eligibility passed: '+Object.keys(excluded).length+' exclusions.');
}
