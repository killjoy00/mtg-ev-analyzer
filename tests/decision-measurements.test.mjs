import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {decisionClock} from '../decision-clock.mjs';
import {measurementInput,observeDecisionForRequest} from '../worker/decision-measurements.mjs';
import {reportFilters,handleAdmin} from '../worker/measurement-admin.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
test('foreground timing excludes hidden time and resets only for a new decision',()=>{
  let time=0;const c=decisionClock(()=>time),id=c.show('run:0');
  time=1200;c.pause();time=40000;c.resume();time=41500;
  assert.deepEqual(c.sample(),{viewId:id,activeMs:2700});
  assert.equal(c.show('run:0'),id);c.clear();time=45000;
  assert.equal(c.sample().activeMs,0);assert.notEqual(c.show('run:1'),id);
});
test('invalid client time becomes missing rather than clamped into a useful-looking value',()=>{
  for(const activeMs of [-1,NaN,Infinity,1800001,'100',1.5])assert.equal(measurementInput({activeMs}).activeMs,null);
  assert.equal(measurementInput({activeMs:0}).activeMs,0);
  assert.equal(measurementInput({viewId:'not-uuid'}).viewId,null);
});
test('view request validation keeps ownership and revision errors ahead of view ID errors',async()=>{
  const id=crypto.randomUUID(),owner=crypto.randomUUID(),body={revision:0,puzzleId:'p',viewId:crypto.randomUUID()};
  for(const [row,status] of [[{found:false,matches:false,ok:false},404],[{found:true,matches:false,ok:false},409]]) {
    await assert.rejects(()=>observeDecisionForRequest(async()=>({rows:[row]}),id,owner,{...body,viewId:'bad'}),e=>e.status===status);
  }
  await assert.rejects(()=>observeDecisionForRequest(async()=>({rows:[{found:true,matches:true,ok:false}]}),id,owner,{...body,viewId:'bad'}),e=>e.status===400);
  let calls=0;
  assert.deepEqual(await observeDecisionForRequest(async(_sql,params)=>{
    calls++;assert.deepEqual(params,[id,owner,0,'p',body.viewId,true,'unknown']);
    return {rows:[{found:'t',matches:'t',ok:'t'}]};
  },id,owner,body),{ok:true});
  assert.equal(calls,1);
});
test('reports reject malformed dates and filters and bound the query range',()=>{
  for(const qs of ['from=2026-02-30','from=2020-01-01&to=2026-01-01','from=2026-09-12&to=2026-09-11','environment=bad','set=%27'])
    assert.throws(()=>reportFilters(new URL('https://test/?'+qs)));
  const filters=reportFilters(new URL('https://test/?from=2026-09-01&to=2026-09-12'));
  assert.equal(filters.start,'2026-09-01');
  assert.equal(filters.corpus_version,DRAFT_RUN_CORPUS_VERSION);
  assert.equal(filters.params.at(-2),DRAFT_RUN_CORPUS_VERSION);
  assert.equal(filters.params.at(-1),'all');
  const all=reportFilters(new URL('https://test/?from=2026-09-01&to=2026-09-12&corpus=all'));
  assert.equal(all.corpus_version,'all');
  assert.equal(all.params.length,filters.params.length,'corpus=all keeps the parameter positions');
  assert.equal(all.params.at(-1),'all');
  assert.throws(()=>reportFilters(new URL('https://test/?corpus=elite-trophy-colour-stage-v9')));
});
test('admin report defaults stay on the Pack One Pacific day across the UTC boundary',()=>{
  const filters=reportFilters(new URL('https://test/'),new Date('2026-10-07T01:30:00Z'));
  assert.equal(filters.end,'2026-10-06');
  assert.equal(filters.start,'2026-09-07');
});
test('admin reports never accept a guest player token and deny ordinary accounts',async()=>{
  let reads=0;
  await assert.rejects(handleAdmin(new Request('https://test/v1/admin/measurements',{headers:{authorization:'Bearer guest'}}),async()=>{reads++;},()=>{}),e=>e.status===401);
  assert.equal(reads,0);
  const query=async sql=>({rows:sql.includes('neon_auth.session')?[{id:'ordinary-account'}]:[]});
  await assert.rejects(handleAdmin(new Request('https://test/v1/admin/measurements',{headers:{'x-pack1-auth-session':'valid'}}),query,()=>{}),e=>e.status===403);
});


test('core admin measurements cannot regress to deferred habit or review aggregation',()=>{
  const source=fs.readFileSync('worker/measurement-admin.mjs','utf8');
  const start=source.indexOf("if(url.pathname==='/v1/admin/measurements') {");
  const end=source.indexOf("const match=url.pathname.match",start);
  assert.ok(start>0&&end>start);
  const core=source.slice(start,end);
  assert.doesNotMatch(core,/HABIT_METRICS_SQL/);
  assert.doesNotMatch(core,/chosen AS/);
  assert.match(source,/url\.pathname==='\/v1\/admin\/measurements\/habits'/);
  assert.match(source,/url\.pathname==='\/v1\/admin\/measurements\/reviews'/);
});


test('decision metrics default to the current corpus while player metrics span every corpus version',()=>{
  const source=fs.readFileSync('worker/measurement-admin.mjs','utf8');
  assert.match(source,/AND \(\$9='all' OR corpus_version=\$9\)/,'decision aggregates filter the session parent corpus unless corpus=all');
  assert.match(source,/puzzle_id=\$11/,'decision detail must keep its puzzle parameter after the corpus and difficulty scopes');
  const habits=source.match(/const HABIT_METRICS_SQL=`([\s\S]*?)`;/)?.[1];
  assert.ok(habits,'the habit SQL must be defined');
  assert.doesNotMatch(habits,/corpus_version/,'Daily habit cohorts count every corpus version');
  const funnel=source.slice(source.indexOf("'share_funnel'"),source.indexOf('dated_arrivals'));
  assert.ok(funnel.length>0,'the share funnel SQL must be present');
  assert.doesNotMatch(funnel,/corpus_version|corpus_epoch/,'the share funnel counts every corpus version');
  assert.match(source,/Historical measurements remain stored\./);
});

// The core must compute the expensive first-encounter view once, not in
// multiple concurrent SQL calls. The shape still matches the existing UI.
test('Insights core reuses a single scoped scan and returns all report fields',async()=>{
  const statements=[];
  const query=async(sql,params=[])=>{
    statements.push(sql);
    if(sql.includes('FROM neon_auth.session s'))return {rows:[{user_id:'11111111-1111-4111-8111-111111111111'}]};
    if(sql.includes('SELECT role FROM pack1_admins'))return {rows:[{role:'owner'}]};
    if(sql.includes('WITH scoped_population AS MATERIALIZED'))return {rows:[{
      coverage:JSON.stringify({recorded:12,qa_excluded:1,repeats_excluded:2,unobserved_excluded:3}),
      summary:JSON.stringify({exposures:8,answers:6,players:4,runs:2,completed_runs:1}),
      groups:JSON.stringify([{dimension:'difficulty',label:'hard',answers:3}]),
    }]};
    if(sql.includes('SELECT set_id FROM draft_run_environment_policy'))return {rows:[{set_id:'blb'}]};
    if(sql.includes('WITH arrivals AS'))return {rows:[{arrivals:3,starts:2,completions:1}]};
    throw Error('Unexpected SQL in admin Insights mock: '+sql.slice(0,75));
  };
  const request=new Request('https://packone.pro/v1/admin/measurements?from=2026-10-01&to=2026-10-24',{
    headers:{'x-pack1-auth-session':'synthetic-admin-token'},
  });
  const data=await handleAdmin(request,query,async()=>({}));
  assert.equal(data.summary.answers,6);
  assert.equal(data.coverage.repeats_excluded,2);
  assert.deepEqual(data.groups,[{dimension:'difficulty',label:'hard',answers:3}]);
  assert.deepEqual(data.sets,['blb']);
  assert.equal(data.share_funnel.starts,2);
  const funnel=statements.find(sql=>sql.includes('WITH arrivals AS'));
  assert.match(funnel,/s\.completion_platform='web'/);
  assert.match(funnel,/JOIN web_finishers f USING\(player_id\)/);
  assert.match(funnel,/context' IS DISTINCT FROM 'daily_set'/);
  assert.match(funnel,/attribution_platform'='ios'\)::int ios_shares/);
  assert.match(funnel,/HAVING count\(\*\)>0/);
  const scans=statements.filter(sql=>sql.includes('WITH scoped_population AS MATERIALIZED'));
  assert.equal(scans.length,1,'shared report runs the scoped history aggregate exactly once');
  assert.match(scans[0],/WITH scoped_population AS MATERIALIZED/);
  assert.match(scans[0],/primary_data AS MATERIALIZED/);
  assert.match(scans[0],/first_encounter/);
  assert.match(scans[0],/history_keys AS MATERIALIZED/);
  assert.match(scans[0],/relevant_players AS MATERIALIZED/);
  assert.match(scans[0],/jsonb_array_elements\(old\.answers\)/);
  assert.doesNotMatch(scans[0],/FROM draft_run_source_measurements/);
});

test('Insights groups by model-implied trophy credit without re-scoring or changing serving rules',()=>{
  const source=fs.readFileSync('worker/measurement-admin.mjs','utf8');
  const core=source.slice(source.indexOf("if(url.pathname==='/v1/admin/measurements') {"),source.indexOf('const match=url.pathname.match'));
  assert.match(core,/LEFT JOIN draft_run_puzzle_ratings support/);
  assert.match(core,/support\.puzzle_id=primary_data\.puzzle_id AND support\.difficulty_version='support-ratio-v1'/);
  assert.match(core,/\('trophy_support',\$\{TROPHY_SUPPORT_BRACKET_SQL\}\)/);
  assert.doesNotMatch(core,/\('model_disagreement',model_disagreement::text\)/);
  const bracket=source.match(/const TROPHY_SUPPORT_BRACKET_SQL=\`([\s\S]*?)\`;/)?.[1];
  assert.ok(bracket,'the SQL must define the trophy support bracket');
  assert.match(bracket,/support\.target_support_ratio IS NULL THEN 'Unrated'/);
  for(const [cut,label] of [[20,'Below 20'],[40,'20–39'],[60,'40–59'],[80,'60–79']])
    assert.ok(bracket.includes(`floor(95*support.target_support_ratio+0.5) < ${cut} THEN '${label}'`));
  assert.match(bracket,/ELSE '80–100'/);
  assert.match(core,/\$\{ENCOUNTER_SCOPE\}/);
  assert.match(source,/WITH scoped_population AS MATERIALIZED/);
  assert.match(source,/primary_data AS MATERIALIZED/);
});


test('habits query keeps first-Daily attribution and rolling seven-day math without repeated historical self-joins',()=>{
  const source=fs.readFileSync('worker/measurement-admin.mjs','utf8');
  const sql=source.match(/const HABIT_METRICS_SQL=\x60([\s\S]*?)\x60;/)?.[1];
  assert.ok(sql,'the admin habits SQL must exist as an explicit bounded statement');
  assert.match(sql,/first_daily AS \(/);
  assert.match(sql,/cohort_first_daily AS \(/);
  assert.match(sql,/FROM first_daily\s+WHERE first_day BETWEEN \$1::date AND \$2::date/);
  assert.match(sql,/JOIN cohort_first_daily f ON f\.player_id=e\.player_id/);
  assert.equal((sql.match(/FROM cohort_first_daily f/g)||[]).length,3,
    'activity, attribution and cohorts must share the identical first-Daily date filter');
  assert.match(sql,/first_activity AS MATERIALIZED/);
  assert.match(sql,/attribution AS MATERIALIZED/);
  assert.match(sql,/cohort_completed_days AS MATERIALIZED/);
  assert.match(sql,/cohort_flags AS MATERIALIZED/);
  // Every cohort person has at least their first completed day, so carrying
  // first_day forward preserves all retention flags without a second join.
  assert.match(sql,/SELECT d\.person_id,d\.day,f\.first_day FROM completed_days d/);
  assert.match(sql,/FROM cohort_completed_days d\s+GROUP BY d\.person_id/);
  assert.doesNotMatch(sql,/FROM cohort_first_daily f\s+JOIN cohort_completed_days d/);
  // The three cohort CTEs have the same person_id set by construction.
  // FULL JOIN retains exact output but prevents a quadratic nested-loop plan
  // when PostgreSQL misestimates the 3k-row cohort as just one person.
  assert.match(sql,/FROM cohort_first_daily f\s+FULL JOIN attribution a USING\(person_id\)\s+FULL JOIN cohort_flags flags USING\(person_id\)/);
  const cohortsSql=sql.slice(sql.indexOf('), cohorts AS ('),sql.indexOf('), today AS ('));
  assert.doesNotMatch(cohortsSql,/WHERE f\.first_day BETWEEN/);
  assert.match(sql,/FROM cohort_completed_days d\s+GROUP BY d\.person_id/);
  assert.match(sql,/LEFT JOIN ever_three_in_seven ever USING\(person_id\)/);
  assert.match(sql,/bool_or\(d\.day=d\.first_day\+1\) next_day_return/);
  assert.match(sql,/bool_or\(d\.day BETWEEN d\.first_day\+1 AND d\.first_day\+7\) seven_day_return/);
  assert.doesNotMatch(sql,/EXISTS\(SELECT 1 FROM completed_days d WHERE d\.person_id=f\.person_id/);
  assert.doesNotMatch(sql,/EXISTS\(SELECT 1 FROM ever_three_in_seven e/);
  assert.doesNotMatch(sql,/\(SELECT count\(\*\) FROM completed_days d WHERE d\.person_id=f\.person_id/);
  assert.match(sql,/lag\(day,2\) OVER\(PARTITION BY person_id ORDER BY day\)/);
  assert.match(sql,/WHERE third_day>=day-6/);
  assert.match(sql,/CROSS JOIN generate_series\(0,6\) offsets\(n\)/);
  assert.match(sql,/d\.day\+offsets\.n BETWEEN \$1::date AND \$2::date/);
  assert.match(sql,/GROUP BY d\.person_id,d\.day\+offsets\.n/);
  assert.doesNotMatch(sql,/JOIN completed_days recent/);
  assert.doesNotMatch(sql,/LEFT JOIN LATERAL/);
  assert.match(sql,/FROM cohorts CROSS JOIN today/);
  assert.match(sql,/jsonb_agg\(to_jsonb\(h\) ORDER BY h\.day\)/);
  assert.match(sql,/NOT s\.measurement_qa/);
  assert.match(sql,/NOT EXISTS \(\s*SELECT 1 FROM account_links admin_link/);
});

test('Latest Daily is accepted as a real Insights filter; coverage copy describes included first encounters',async()=>{
  const latest=reportFilters(new URL('https://test/?environment=latest'));
  assert.equal(latest.environment,'latest');
  assert.equal(latest.params[2],'latest');
  const {missingViewCoverageText}=await import('../admin/insights-coverage.mjs');
  assert.equal(missingViewCoverageText(2),'View coverage: 2 first-encounter answers without a recorded view, across web and native (included in answer totals).');
  assert.equal(missingViewCoverageText(1200).includes('1,200 first-encounter'),true);
  // SQL coverage, repeat exclusion and Latest-scoped aggregates run against
  // PostgreSQL in tests/measurement-report-math.mjs, not source regexes.
});

test('resume attribution is bounded and the validated view stays a single atomic query',async()=>{
  const id=crypto.randomUUID(),owner=crypto.randomUUID(),body={revision:2,puzzleId:'p',viewId:crypto.randomUUID(),platform:'android'};
  for(const [stamp,expected] of [[{platform:'ios',nativeTransport:true},'ios'],[{platform:'unknown',nativeTransport:true},'native_unknown'],[{platform:'ios',nativeTransport:false},'unknown'],[{},'unknown']]){
    let calls=0;
    await observeDecisionForRequest(async(sql,params)=>{
      calls++;assert.equal(params.at(-1),expected);
      assert.match(sql,/JOIN observed o ON o\.session_id=c\.id/);
      assert.match(sql,/interval '30 minutes'/);
      assert.match(sql,/ON CONFLICT\(session_id,resume_day,platform\) DO NOTHING/);
      return {rows:[{found:true,matches:true,ok:true}]};
    },id,owner,body,stamp);
    assert.equal(calls,1);
  }
});

test('Custom Practice records authorized exposure but not performance outcomes or resumes',async()=>{
 const {observeDecision,MEASUREMENT_CTE}=await import('../worker/decision-measurements.mjs');
 const id=crypto.randomUUID(),owner=crypto.randomUUID(),viewId=crypto.randomUUID();
 let writes=0;
 assert.deepEqual(await observeDecision(async(sql)=>{
   writes++;
   assert.match(sql,/INSERT INTO draft_run_decision_observations/);
   assert.doesNotMatch(sql,/practice_filters IS NULL/);
   return {rows:[{session_id:id}]};
 },{id,player_id:owner,revision:0,practice_filters:{difficulty:['hard']}},{viewId}),{ok:true});
 assert.equal(writes,1);
 assert.match(MEASUREMENT_CTE,/FROM changed WHERE practice_filters IS NULL/);
 await observeDecisionForRequest(async(sql)=>{
   const resumeHistory=sql.slice(sql.indexOf('prior_activity AS'),sql.indexOf('observed AS'));
   const observe=sql.slice(sql.indexOf('observed AS'),sql.indexOf('resumed AS'));
   assert.match(resumeHistory,/c\.practice_filters IS NULL/);
   assert.doesNotMatch(observe,/practice_filters IS NULL/);
   assert.match(sql,/EXISTS\(SELECT 1 FROM observed\) ok/);
   return {rows:[{found:true,matches:true,ok:true,resumed:false}]};
 },id,owner,{revision:0,puzzleId:'p',viewId});
});

test('difficulty report filters never combine two scales in a band-restricted summary',()=>{
  const prior=reportFilters(new URL('https://test/?difficulty=hard'));
  assert.equal(prior.difficulty_version,'gameplay-risk-v1');
  const current=reportFilters(new URL('https://test/?difficulty=medium&difficulty_version=player-practice-v1'));
  assert.equal(current.params.at(-1),'player-practice-v1');
  assert.throws(()=>reportFilters(new URL('https://test/?difficulty_version=invalid')));
});

test('sharing, delivery and combined Insights request only their own aggregates',async()=>{
  const statements=[];
  const query=async sql=>{
    if(sql.includes('FROM neon_auth.session s'))return {rows:[{user_id:'11111111-1111-4111-8111-111111111111'}]};
    if(sql.includes('SELECT role FROM pack1_admins'))return {rows:[{role:'owner'}]};
    statements.push(sql);
    return {rows:[{reviews:[],picks:3,arrivals:2}]};
  };
  const run=section=>handleAdmin(new Request('https://packone.pro/v1/admin/measurements?section='+section,{headers:{'x-pack1-auth-session':'synthetic-admin-token'}}),query,()=>{});
  assert.equal((await run('sharing')).share_funnel.arrivals,2);
  assert.equal(statements.length,1);
  assert.match(statements.pop(),/^WITH arrivals AS/);
  assert.equal((await run('pick_delivery')).pick_delivery.picks,3);
  assert.equal(statements.length,1);
  assert.match(statements.pop(),/event_name='pick_delivery'/);
  const combined=await run('insights');
  assert.deepEqual(combined.reviews,[]);
  assert.equal(combined.share_funnel,undefined);
  assert.equal(statements.length,2);
  assert.match(statements[0],/reviews AS \(WITH chosen AS/);
  assert.doesNotMatch(statements[0],/draft_run_source_measurements|daily_result_shared/);
  assert.equal((statements[0].match(/jsonb_array_elements\(old\.answers\)/g)||[]).length,1);
  assert.match(statements[1],/draft_run_environment_policy/);
});
