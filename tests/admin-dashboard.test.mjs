import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {handleAdmin} from '../worker/measurement-admin.mjs';
import {trendChange,trendsMarkup,healthMarkup} from '../admin/overview.mjs';
const authSql=sql=>sql.includes('FROM neon_auth.session s JOIN')?[{user_id:'11111111-1111-4111-8111-111111111111'}]:sql.includes('SELECT role FROM pack1_admins')?[{role:'owner'}]:null;
async function queryFixture(sql,params){
  const auth=authSql(sql);if(auth)return {rows:auth};
  if(sql.includes('FROM dimensions d LEFT JOIN observation_metrics'))return {rows:[{kind:'week',label:'current',completed_runs:10},{kind:'week',label:'previous',completed_runs:5},{kind:'day',label:'2026-10-24',completed_runs:2}]};
  if(sql.includes("('mixed'),('powered-cube'),('latest')"))return {rows:[{environment:'mixed',scheduled:true}]};
  if(sql.includes('snapshot.id IS NOT NULL cache_current'))return {rows:[{cache_current:true,revision:'21'}]};
  if(sql.includes('failed_publications'))return {rows:[{failed_publications:0,urgent_reports:0}]};
  if(sql.includes('FROM ranked')&&sql.includes('unexpected_choices'))return {rows:[{puzzle_id:'a'.repeat(32),answers:15,unexpected_choices:true}]};
  if(sql.includes('FROM keys k LEFT JOIN arrivals'))return {rows:[{source:'reddit',campaign:'launch',daily_starts:10,daily_completions:5,tracked_arrivals:20}]};
  if(sql.includes('FROM platform_events'))return {rows:[{transitions:'[]',adoption:'[]',platform_rows:[{environment:'all',platform:'all',run_starts:10,run_completions:6,observed_resumed_runs:2,completed_start_cohort:6,completing_player_ids:5,completing_linked_or_guest_identities:4,active_player_ids:7}]}]};
  if(sql.includes('FROM cohorts GROUP BY GROUPING SETS'))return {rows:[{kind:'first_start',platform:'all',cohort_people:4,conversion_mature:3,conversion_completed:2}]};
  if(sql.includes('FROM stages s'))return {rows:[{stages:'[]',followups:'[]'}]};
  if(sql.includes('FROM opportunities GROUP BY GROUPING SETS'))return {rows:[{stage:'result',environment:'all',platform:'all',opportunities:10,identities:6,membership_eligible:4,eligible_identities:3,ad_free:1,blocked:1,unknown:4}]};
  if(sql.includes('FROM counts ORDER BY period'))return {rows:[{period:'week',period_start:'2026-10-19',environment:'all',platform:'all',starts:10,completions:6,active_player_ids:7,completing_player_ids:5,returning_daily_identities:3}]};
  if(sql.includes('FROM product_events GROUP BY'))return {rows:[{event_name:'daily_share_arrival',platform:'ios',events:2,player_ids:1,stamped_events:2}]};
  if(sql.includes('FROM matched'))return {rows:[{matched_accounts:0}]};
  if(sql.includes('first_start_stamp'))return {rows:[{first_start_stamp:'2026-10-20',first_completion_stamp:'2026-10-20',first_resume_stamp:null}]};
  throw Error('Unexpected dashboard SQL');
}
const request=path=>new Request('https://packone.pro'+path,{headers:{'x-pack1-auth-session':'synthetic-admin-token'}});
test('dashboard routes remain admin protected',async()=>{
  await assert.rejects(handleAdmin(request('/v1/admin/overview/trends'),async()=>({rows:[]}),async()=>({})),x=>x.status===401);
});
test('dashboard routes return bounded read-only reports',async()=>{
  for(const [path,key] of [['/v1/admin/overview/platform-trends','rows'],['/v1/admin/overview/sponsor-inventory','rows'],['/v1/admin/overview/membership-platforms','stages'],['/v1/admin/overview/platform-cohorts','rows'],['/v1/admin/overview/platforms','rows'],['/v1/admin/overview/trends','weekly'],['/v1/admin/overview/health','dailies'],['/v1/admin/insights/quality-watch','rows'],['/v1/admin/campaign-performance','rows']]){
    const result=await handleAdmin(request(path),queryFixture,async()=>({}));
    assert.ok(Array.isArray(result[key]),path);
  }
  await assert.rejects(handleAdmin(request('/v1/admin/campaign-performance?from=2025-01-01&to=2026-10-24'),queryFixture,async()=>({})),x=>x.status===400);
});
test('player activity trends and campaign performance count every corpus version',async()=>{
  const calls=[];
  const query=async(sql,params)=>{calls.push({sql,params});return queryFixture(sql,params);};
  const trends=await handleAdmin(request('/v1/admin/overview/trends'),query,async()=>({}));
  const campaign=await handleAdmin(request('/v1/admin/campaign-performance?from=2026-10-01&to=2026-10-24'),query,async()=>({}));
  const trendCall=calls.find(c=>c.sql.includes('FROM dimensions d LEFT JOIN observation_metrics'));
  const campaignCall=calls.find(c=>c.sql.includes('FROM keys k LEFT JOIN arrivals'));
  assert.doesNotMatch(trendCall.sql,/corpus_version/,'a corpus release must not erase earlier days from the trend');
  assert.equal(trendCall.params.length,1);
  assert.doesNotMatch(campaignCall.sql,/corpus_version/,'campaign starts and completions count every corpus version');
  assert.deepEqual(campaignCall.params,['2026-10-01','2026-10-24']);
  assert.equal(trends.corpus_scope,'all');
  assert.equal(campaign.corpus_scope,'all');
});
test('trend changes handle zeros and rates use real denominators',()=>{
  assert.equal(trendChange(20,10),'+100.0%');
  assert.equal(trendChange(0,0),'No change');
  assert.equal(trendChange(4,0),'New activity');
  assert.match(trendsMarkup({weekly:[{label:'current',completed_runs:20,answers:40,trophy_matches:20},{label:'previous',completed_runs:10,answers:30,trophy_matches:6}],daily:[]}),/\+30\.0 pp/);
  assert.match(healthMarkup({day:'2026-10-24',dailies:[],serving:{cache_current:false},attention:{}}),/Needs attention/);
});
test('quality watchlist is advisory and guards small samples',async()=>{
  const {ADMIN_QUALITY_SQL}=await import('../worker/admin-dashboard.mjs');
  assert.match(ADMIN_QUALITY_SQL,/m\.answers>=12/);
  assert.match(ADMIN_QUALITY_SQL,/m\.mature_views>=12/);
  assert.match(ADMIN_QUALITY_SQL,/count\(DISTINCT player_id\)/);
  assert.match(ADMIN_QUALITY_SQL,/LIMIT 20/);
  assert.doesNotMatch(ADMIN_QUALITY_SQL,/UPDATE |DELETE FROM/);
});


test('Trends prefilters only completed non-QA sessions for its unchanged three completion metrics',()=>{
  const source=fs.readFileSync('worker/admin-dashboard.mjs','utf8');
  const sql=source.match(/const ADMIN_TRENDS_SQL=\x60([\s\S]*?)\x60;/)?.[1];
  assert.ok(sql);
  const sessions=sql.slice(sql.indexOf('), sessions AS MATERIALIZED ('));
  assert.match(sessions,/FROM draft_run_sessions s JOIN players p ON p\.id=s\.player_id/);
  assert.match(sessions,/AND NOT s\.measurement_qa/);
  assert.match(sessions,/AND jsonb_array_length\(s\.answers\)=jsonb_array_length\(s\.puzzle_ids\)/);
  assert.match(sessions,/s\.created_at>=/);
  assert.match(sessions,/s\.created_at</);
  assert.match(sessions,/count\(\*\)::int completed_runs/);
  assert.match(sessions,/count\(DISTINCT s\.player_id\) FILTER\(WHERE s\.daily\)::int daily_players/);
  assert.match(sessions,/count\(\*\) FILTER\(WHERE s\.daily\)::int daily_completions/);
  assert.doesNotMatch(sessions,/\bs\.complete\b/);
  assert.match(sessions,/s\.report_day BETWEEN \$1::date-13 AND \$1::date/);
});

test('quality watchlist returns its measured counts and flags without inventing a diagnosis',async()=>{
  const result=await handleAdmin(request('/v1/admin/insights/quality-watch'),queryFixture,async()=>({}));
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0].puzzle_id,'a'.repeat(32));
  assert.equal(result.rows[0].answers,15);
  assert.equal(result.rows[0].unexpected_choices,true);
  // SQL semantics are tested with actual first-encounter and returning-view
  // rows in the isolated PostgreSQL measurement-report-math suite.
});

test('platform overview is admin protected, bounded and explicit about sponsorship limits',async()=>{
  const path='/v1/admin/overview/platforms';
  await assert.rejects(handleAdmin(request(path),async()=>({rows:[]}),async()=>({})),x=>x.status===401);
  await assert.rejects(handleAdmin(request(path+'?from=2025-01-01&to=2026-10-24'),queryFixture,async()=>({})),x=>x.status===400);
  const data=await handleAdmin(request(path+'?from=2026-10-01&to=2026-10-14'),queryFixture,async()=>({}));
  assert.equal(data.rows[0].run_completions,6);
  assert.equal(data.scope,'daily');
  assert.deepEqual(data.transitions,[]);
  const practice=await handleAdmin(request(path+'?scope=practice'),queryFixture,async()=>({}));
  assert.equal(practice.scope,'practice');
  await assert.rejects(handleAdmin(request(path+'?scope=invalid'),queryFixture,async()=>({})),x=>x.status===400);
  assert.match(data.definitions.inventory,/not measured/);
  const {ADMIN_PLATFORM_SQL}=await import('../worker/admin-dashboard.mjs');
  assert.match(ADMIN_PLATFORM_SQL,/start_platform/);
  assert.match(ADMIN_PLATFORM_SQL,/completion_platform/);
  assert.match(ADMIN_PLATFORM_SQL,/count\(DISTINCT player_id\)/);
  assert.match(ADMIN_PLATFORM_SQL,/GROUPING SETS/);
  assert.doesNotMatch(ADMIN_PLATFORM_SQL,/corpus_version|UPDATE |DELETE FROM/);
});

test('platform cohorts have bounded dates, admin auth, all-history first days, and mature follow-up only',async()=>{
  const path='/v1/admin/overview/platform-cohorts';
  await assert.rejects(handleAdmin(request(path),async()=>({rows:[]}),async()=>({})),e=>e.status===401);
  await assert.rejects(handleAdmin(request(path+'?from=2024-01-01&to=2026-10-01'),queryFixture,async()=>({})),e=>e.status===400);
  await assert.rejects(handleAdmin(request(path+'?from=2099-01-01&to=2099-01-02'),queryFixture,async()=>({})),e=>e.status===400);
  const data=await handleAdmin(request(path+'?from=2026-10-01&to=2026-10-14'),queryFixture,async()=>({}));
  assert.equal(data.rows[0].conversion_completed,2);
  assert.match(data.definitions.acquisition,/not install or signup/);
  const {ADMIN_PLATFORM_COHORT_SQL}=await import('../worker/admin-dashboard.mjs');
  assert.match(ADMIN_PLATFORM_COHORT_SQL,/min\(day\) first_start/);
  assert.match(ADMIN_PLATFORM_COHORT_SQL,/cohort_day\+7<\$3::date/);
  assert.match(ADMIN_PLATFORM_COHORT_SQL,/count\(DISTINCT completion_platform\) FILTER\(WHERE complete\)>1/);
  assert.doesNotMatch(ADMIN_PLATFORM_COHORT_SQL,/corpus_version|UPDATE |DELETE FROM/);
});

test('membership platform report is admin-only, bounded and does not call observations paid conversions',async()=>{
  const path='/v1/admin/overview/membership-platforms';
  await assert.rejects(handleAdmin(request(path),async()=>({rows:[]}),async()=>({})),e=>e.status===401);
  await assert.rejects(handleAdmin(request(path+'?from=2024-01-01&to=2026-10-01'),queryFixture,async()=>({})),e=>e.status===400);
  const data=await handleAdmin(request(path+'?from=2026-10-01&to=2026-10-14'),queryFixture,async()=>({}));
  assert.deepEqual(data.stages,[]);assert.deepEqual(data.followups,[]);
  assert.match(data.definitions.provider_observations,/not new paid purchases/);
  const {ADMIN_MEMBERSHIP_PLATFORM_SQL}=await import('../worker/admin-dashboard.mjs');
  assert.match(ADMIN_MEMBERSHIP_PLATFORM_SQL,/legacy_declared/);
  assert.match(ADMIN_MEMBERSHIP_PLATFORM_SQL,/a\.environment='Production'/);
  assert.match(ADMIN_MEMBERSHIP_PLATFORM_SQL,/g\.environment='Production'/);
  assert.match(ADMIN_MEMBERSHIP_PLATFORM_SQL,/play_observation/);
  assert.match(ADMIN_MEMBERSHIP_PLATFORM_SQL,/DISTINCT ON \(person_id\)/);
  assert.doesNotMatch(ADMIN_MEMBERSHIP_PLATFORM_SQL,/UPDATE |DELETE FROM/);
});

test('sponsor inventory remains internal and only shares a covered large fixed-window aggregate',async()=>{
  const {sponsorShareablePlanning}=await import('../worker/admin-dashboard.mjs');
  const r={stage:'result',environment:'all',platform:'all',opportunities:45,observed_days:30,membership_eligible:40,eligible_identities:20,ad_free:5,unknown:0,blocked:0};
  const ok=sponsorShareablePlanning([r],'2026-10-01','2026-10-30','2026-10-31');
  assert.equal(ok.available,true);assert.equal(ok.eligible_result_placement_checks,40);
  assert.equal(ok.eligible_identities,undefined);
  for(const bad of [{observed_days:29},{observed_days:undefined},{eligible_identities:19},{unknown:1},{blocked:1},{unknown:undefined},{blocked:null},{opportunities:46},{eligible_identities:41},{membership_eligible:NaN},{ad_free:-1}])assert.equal(sponsorShareablePlanning([{...r,...bad}],'2026-10-01','2026-10-30','2026-10-31').available,false);
  assert.equal(sponsorShareablePlanning([r],'2026-10-01','2026-10-29','2026-10-31').available,false);
  assert.equal(sponsorShareablePlanning([r],'2026-10-01','2026-10-30','2026-10-30').available,false,'Today is incomplete');
  assert.equal(sponsorShareablePlanning([r,r],'2026-10-01','2026-10-30','2026-10-31').available,false,'Duplicate aggregate fails closed');
  const path='/v1/admin/overview/sponsor-inventory';
  await assert.rejects(handleAdmin(request(path),async()=>({rows:[]}),async()=>({})),e=>e.status===401);
  const data=await handleAdmin(request(path+'?from=2026-10-01&to=2026-10-30'),queryFixture,async()=>({}));
  assert.equal(data.internal_only,true);assert.equal(data.planning.available,false);
  assert.match(data.definitions.impressions,/Not measured/);
});

test('platform trends are admin protected, period-deduplicated and date bounded',async()=>{
  const path='/v1/admin/overview/platform-trends';
  const result=await handleAdmin(request(path+'?from=2026-10-01&to=2026-10-14'),queryFixture,async()=>({}));
  assert.equal(result.rows[0].active_player_ids,7);assert.equal(result.coverage.first_start_stamp,'2026-10-20');assert.equal(result.product_events[0].platform,'ios');assert.equal(result.native_adoption.matched_accounts,0);
  await assert.rejects(handleAdmin(request(path),async()=>({rows:[]}),async()=>({})),e=>e.status===401);
  await assert.rejects(handleAdmin(request(path+'?scope=invalid'),queryFixture,async()=>({})),e=>e.status===400);
  await assert.rejects(handleAdmin(request(path+'?from=2024-01-01&to=2026-10-01'),queryFixture,async()=>({})),e=>e.status===400);
});

test('Custom Practice usage is separate from performance and distinguishes zero from unavailable',async()=>{
 const {ADMIN_TRENDS_SQL,ADMIN_QUALITY_SQL,ADMIN_PLATFORM_SQL,ADMIN_PLATFORM_TRENDS_SQL,ADMIN_PLATFORM_DETAILS_SQL,ADMIN_PLATFORM_COHORT_SQL,ADMIN_CAMPAIGN_SQL,ADMIN_NATIVE_ADOPTION_SQL,ADMIN_ATTRIBUTION_COVERAGE_SQL}=await import('../worker/admin-dashboard.mjs');
 for(const sql of [ADMIN_TRENDS_SQL,ADMIN_QUALITY_SQL,ADMIN_PLATFORM_SQL,ADMIN_PLATFORM_TRENDS_SQL,ADMIN_PLATFORM_DETAILS_SQL,ADMIN_PLATFORM_COHORT_SQL,ADMIN_CAMPAIGN_SQL,ADMIN_NATIVE_ADOPTION_SQL,ADMIN_ATTRIBUTION_COVERAGE_SQL])assert.match(sql,/practice_filters IS NULL/);
 assert.match(ADMIN_TRENDS_SQL,/WHERE s\.practice_filters IS NOT NULL/);
 assert.match(ADMIN_TRENDS_SQL,/THEN s\.updated_at END/);
 assert.match(ADMIN_CAMPAIGN_SQL,/old\.player_id=t\.player_id AND old\.created_at<t\.created_at/);
 assert.doesNotMatch(ADMIN_CAMPAIGN_SQL,/old\.practice_filters IS NULL/);
 assert.match(ADMIN_TRENDS_SQL,/count\(DISTINCT e\.player_id\)::int custom_practice_players/);
 const html=trendsMarkup({weekly:[{label:'current',custom_practice_started:1234,custom_practice_completed:0,custom_practice_players:987},{label:'previous',custom_practice_started:null,custom_practice_completed:0}],daily:[{label:'2026-10-24',custom_practice_started:1234,custom_practice_completed:0,custom_practice_players:987}]});
 assert.match(html,/Custom Practice/);
 assert.match(html,/>1,234</);
 assert.match(html,/>0</);
 assert.match(html,/Custom Practice by day/);
 assert.match(html,/Runs started<\/td>|Runs started<\/th>/);
 assert.match(html,/—|Unavailable/);
});

test('traffic report parses Neon text aggregates and keeps visits separate from delivery',async()=>{
 const {handleDashboardAdmin,TRAFFIC_SQL,VISITS_SQL}=await import('../worker/admin-dashboard.mjs');
 const url='/v1/admin/overview/sponsor-inventory?from=2026-10-01&to=2026-10-30&detail=traffic';
 await assert.rejects(handleAdmin(request(url),async()=>({rows:[]}),async()=>({})),e=>e.status===401);
 const data=await handleDashboardAdmin(request(url),async(sql,params)=>{
   if(sql===TRAFFIC_SQL)return {rows:[{periods:'[{"views":10}]',daily:null,breakdown:'[]'}]};
   assert.equal(sql,VISITS_SQL);assert.ok(JSON.parse(params[2]).includes('leaderboard'));
   return {rows:[{daily:'[{"reach":1,"gross":2}]'}]};
 });
 assert.equal(data.traffic.periods[0].views,10);assert.equal(data.visits[0].daily[0].gross,2);
});
