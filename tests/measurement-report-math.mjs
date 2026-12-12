// Controlled aggregate arithmetic and review-detail checks; development only.
import fs from 'node:fs';import assert from 'node:assert/strict';
import {isCoreAggregate,referenceCoreAggregate,sameSnapshotComparison,verifyAnswerExpansion} from './support/measurement-query-plan.mjs';
if(!process.argv.includes('--dev-fixtures'))throw Error('Requires an isolated development connection and --dev-fixtures.');
process.env.DATABASE_URL=fs.readFileSync(process.argv[2],'utf8').trim();
const {query,readJson}=await import('../worker/growth-function.js');
const {handleAdmin,DAILY_PREDICTION_REPORT_CTES,REGISTRATION_ACTIVATION_SQL}=await import('../worker/measurement-admin.mjs');
const {DRAFT_RUN_CORPUS_VERSION}=await import('../draft-run.mjs');
const {ADMIN_TRENDS_SQL,ADMIN_QUALITY_SQL}=await import('../worker/admin-dashboard.mjs');
const user=crypto.randomUUID(),token=crypto.randomUUID(),version='math-'+crypto.randomUUID().slice(0,8);let ids=[],players=[],habitSessionIds=[],habitPlayers=[],habitUsers=[],reportExtraSessions=[],reportExtraPlayers=[];
try {
 await query('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,false)',[user,'QA report math',`qa-math-${user}@example.invalid`]);
 await query('INSERT INTO neon_auth.session(id,"userId",token,"updatedAt","expiresAt") VALUES($1::uuid,$2::uuid,$3,now(),now()+interval \'1 hour\')',[crypto.randomUUID(),user,token]);
 await query('INSERT INTO pack1_admins(auth_user_id) VALUES($1::uuid)',[user]);
 const source=(await query('SELECT * FROM draft_run_sessions WHERE corpus_version=$1 AND jsonb_array_length(puzzle_ids)>0 ORDER BY created_at DESC LIMIT 1',[DRAFT_RUN_CORPUS_VERSION])).rows[0];
 assert.ok(source,'measurement math requires at least one seeded Draft Run session');
 const puzzleIds=JSON.parse(source.puzzle_ids),puzzle=(await query('SELECT payload FROM draft_run_verified_puzzles WHERE puzzle_id=$1',[puzzleIds[0]])).rows[0];const p=JSON.parse(puzzle.payload);
 const data=Array.from({length:5},(_,i)=>({id:crypto.randomUUID(),player:crypto.randomUUID(),score:[100,100,20,50,80][i],match:i<2,selected:i<2?p.historical_pick_id:p.candidates.find(c=>c.id!==p.historical_pick_id).id,ms:(i+1)*1000}));ids=data.map(x=>x.id);players=data.map(x=>x.player);
 await query(`WITH data AS (SELECT * FROM jsonb_to_recordset($1::jsonb) d(id uuid,player uuid,score int,match boolean,selected text,ms int)),
 players_added AS (INSERT INTO players(id,display_name) SELECT player,'Report math fixture' FROM data),
 sessions_added AS (INSERT INTO draft_run_sessions(id,player_id,seed,corpus_version,scoring_version,puzzle_ids,seen_sources,environment,difficulty_version,selection_version)
 SELECT id,player,id::text,$2,$3,$4::jsonb,'[]'::jsonb,'mixed','support-ratio-v1',$5 FROM data RETURNING id)
 INSERT INTO draft_run_decision_observations(session_id,revision,round,puzzle_id,observed,outcome,answered_at,selected_id,score,trophy_match,active_ms)
 SELECT d.id,0,1,$6,true,'pick',now(),d.selected,d.score,d.match,d.ms FROM data d JOIN sessions_added s ON s.id=d.id`,[JSON.stringify(data),DRAFT_RUN_CORPUS_VERSION,source.scoring_version,source.puzzle_ids,version,puzzleIds[0]]);
 const today=(await query("SELECT (now() AT TIME ZONE 'America/Los_Angeles')::date::text AS day")).rows[0].day,
   funnelUrl='https://packone.pro/v1/admin/measurements?from='+today+'&to='+today+'&environment=mixed';
 const beforeFunnel=(await handleAdmin(new Request(funnelUrl,{headers:{'x-pack1-auth-session':token}}),query,readJson)).share_funnel;
 await query(`INSERT INTO analytics_events(player_id,event_name,event_props) VALUES
   ($1::uuid,'daily_share_arrival',jsonb_build_object('source','result_share','daily',true,'session_id','math-share')),
   ($1::uuid,'daily_started',jsonb_build_object('source','result_share','daily',true,'mode','draft_run','set_id','mixed','run_id',$2::text)),
   ($1::uuid,'daily_completed',jsonb_build_object('daily',true,'mode','draft_run','set_id','mixed','run_id',$2::text))`,[data[0].player,data[0].id]);
 const afterFunnel=(await handleAdmin(new Request(funnelUrl,{headers:{'x-pack1-auth-session':token}}),query,readJson)).share_funnel;
 assert.equal(Number(afterFunnel.arrivals),Number(beforeFunnel.arrivals)+1);assert.equal(Number(afterFunnel.visitors)>=Number(beforeFunnel.visitors),true);
 assert.equal(Number(afterFunnel.starts),Number(beforeFunnel.starts)+1);assert.equal(Number(afterFunnel.completions),Number(beforeFunnel.completions)+1);
 const report=await handleAdmin(new Request('https://packone.pro/v1/admin/measurements?version='+version,{headers:{'x-pack1-auth-session':token}}),query,readJson);
 assert.equal(Number(report.summary.answers),5);assert.equal(Number(report.summary.trophy_match_pct),40);assert.equal(Number(report.summary.average_partial_credit),50);assert.equal(Number(report.summary.median_seconds),3);assert.equal(Number(report.summary.p90_seconds),4.6);
 assert.equal(report.reviews,undefined);assert.equal(report.habit_metrics,undefined);
 const reviewReport=await handleAdmin(new Request('https://packone.pro/v1/admin/measurements/reviews?version='+version,{headers:{'x-pack1-auth-session':token}}),query,readJson);
 assert.equal(reviewReport.reviews.length,1);
 const combined=await handleAdmin(new Request('https://packone.pro/v1/admin/measurements?section=insights&version='+version,{headers:{'x-pack1-auth-session':token}}),query,readJson);
 assert.equal(combined.share_funnel,undefined);
 assert.deepEqual(combined.summary,report.summary);
 assert.deepEqual(combined.groups,report.groups);
 assert.equal(combined.reviews.length,reviewReport.reviews.length);
 for(const [key,value] of Object.entries(reviewReport.reviews[0])){
   const current=combined.reviews[0][key];
   if(typeof current==='number')assert.equal(current,Number(value),key);
   else if(typeof current==='boolean')assert.equal(current,value==='t'||value===true,key);
   else assert.equal(current,value,key);
 }
 const narrow=await handleAdmin(new Request(funnelUrl+'&section=sharing',{headers:{'x-pack1-auth-session':token}}),query,readJson);
 assert.deepEqual(narrow.share_funnel,afterFunnel);
 for(const environment of ['all','mixed','latest','powered-cube']){
   const url=funnelUrl.replace('mixed',environment)+'&corpus=all&version='+version;
   const run=path=>handleAdmin(new Request(path,{headers:{'x-pack1-auth-session':token}}),query,readJson);
   assert.deepEqual((await run(url+'&section=sharing')).share_funnel,(await run(url)).share_funnel);
 }
 await query(`INSERT INTO analytics_events(player_id,event_name,event_props,created_at)
   SELECT $1::uuid,'pick_delivery',jsonb_build_object('context',repeat(k,32),'outcome',outcome),'2099-01-01 18:00:00+00'
   FROM (VALUES ('a','saved'),('b','failed'),('b','failed'),('b','recovered'),('c','recovered'),('d','failed'),('z','saved')) e(k,outcome)`,[data[0].player]);
 const delivery=await handleAdmin(new Request('https://packone.pro/v1/admin/measurements?section=pick_delivery&from=2099-01-01&to=2099-01-01',{headers:{'x-pack1-auth-session':token}}),query,readJson);
 assert.deepEqual(Object.fromEntries(Object.entries(delivery.pick_delivery).map(([key,value])=>[key,Number(value)])),{picks:4,failures:3,recovered:2,failure_pct:75,recovery_pct:66.67});
 const detail=await handleAdmin(new Request('https://packone.pro/v1/admin/decisions/'+puzzleIds[0]+'?version='+version,{headers:{'x-pack1-auth-session':token}}),query,readJson);
 assert.equal(detail.choices.reduce((n,r)=>n+Number(r.answers),0),5);
 const empty=await handleAdmin(new Request('https://packone.pro/v1/admin/measurements?version='+version+'&difficulty=invalid',{headers:{'x-pack1-auth-session':token}}),query,readJson).catch(e=>e.status);assert.equal(empty,400);


 // Real PostgreSQL assertions cover the actual reporting queries and metrics.
 // No source-string matching can substitute for the observed output here.
 const syntheticVersion='coverage-'+crypto.randomUUID().replaceAll('-','').slice(0,8);
 const addSyntheticPlayer=async()=>{
   const player=crypto.randomUUID();reportExtraPlayers.push(player);
   await query("INSERT INTO players(id,display_name) VALUES($1::uuid,'Report DB fixture')",[player]);
   return player;
 };
 const addSyntheticSession=async(player,answers=[],environment='mixed',puzzles=puzzleIds)=>{
   const id=crypto.randomUUID();reportExtraSessions.push(id);
   await query("INSERT INTO draft_run_sessions(id,player_id,seed,corpus_version,scoring_version,puzzle_ids,seen_sources,environment,difficulty_version,selection_version,answers) SELECT $1::uuid,$2::uuid,$1::text,corpus_version,scoring_version,$7::jsonb,'[]'::jsonb,$6,difficulty_version,$3,$4::jsonb FROM draft_run_sessions WHERE id=$5::uuid",
     [id,player,syntheticVersion,JSON.stringify(answers),source.id,environment,JSON.stringify(puzzles)]);
   return id;
 };
 const addSyntheticObservation=async(id,{observed=false,outcome='pick',puzzleId=puzzleIds[0]}={})=>{
   await query("INSERT INTO draft_run_decision_observations(session_id,revision,round,puzzle_id,observed,outcome,answered_at,score,trophy_match) VALUES($1::uuid,0,1,$2,$3::boolean,$4::text,CASE WHEN $4='pick' THEN now() ELSE NULL END,CASE WHEN $4='pick' THEN 70 ELSE NULL END,CASE WHEN $4='pick' THEN false ELSE NULL END)",
     [id,puzzleId,observed,outcome]);
 };
 const todayTrend=rows=>rows.find(row=>row.kind==='day'&&row.label===today);
 const trendBefore=todayTrend((await query(ADMIN_TRENDS_SQL,[today])).rows);
 const native=await addSyntheticPlayer(),failedWeb=await addSyntheticPlayer();
 const firstNoView=await addSyntheticSession(native,[{puzzle:{puzzle_id:puzzleIds[0]}}]);
 await addSyntheticObservation(firstNoView); // simulated native answer
 const webNoView=await addSyntheticSession(failedWeb,[{puzzle:{puzzle_id:puzzleIds[0]}}]);
 await addSyntheticObservation(webNoView); // simulated failed web /view
 const repeatNoView=await addSyntheticSession(native);
 await addSyntheticObservation(repeatNoView);
 const flags=(await query("SELECT session_id,first_encounter FROM draft_run_source_measurements WHERE session_id=ANY($1::uuid[])",['{'+[firstNoView,webNoView,repeatNoView].join(',')+'}'])).rows;
 const first=id=>{const row=flags.find(r=>r.session_id===id);return row?.first_encounter===true||row?.first_encounter==='t';};
 assert.equal(first(firstNoView),true,'native pick without /view is a first encounter');
 assert.equal(first(webNoView),true,'a web pick with failed /view is a first encounter');
 assert.equal(first(repeatNoView),false,'a repeated native answer is excluded');
 const coverage=await handleAdmin(new Request('https://packone.pro/v1/admin/measurements?version='+syntheticVersion,{headers:{'x-pack1-auth-session':token}}),query,readJson);
 assert.equal(Number(coverage.summary.answers),2,'Insights counts two eligible first-encounter picks');
 assert.equal(Number(coverage.coverage.answered_without_view),2,'missing-view coverage excludes the repeat');
 assert.equal(Number(coverage.coverage.repeats_excluded),1,'repeat picks without views are excluded from Insights');
 const trendAfter=todayTrend((await query(ADMIN_TRENDS_SQL,[today])).rows);
 assert.equal(Number(trendAfter.answers)-Number(trendBefore.answers),3,'Trends counts both first and repeated submitted answers even without a view');
 assert.equal(Number(trendAfter.observed_players)-Number(trendBefore.observed_players),2,'two new players appear in Trends');
 const latestPlayer=await addSyntheticPlayer();
 const latestSession=await addSyntheticSession(latestPlayer,[{puzzle:{puzzle_id:puzzleIds[0]}}],'latest');
 await addSyntheticObservation(latestSession);
 const latestScope=await handleAdmin(new Request('https://packone.pro/v1/admin/measurements?version='+syntheticVersion+'&environment=latest',{headers:{'x-pack1-auth-session':token}}),query,readJson);
 assert.equal(Number(latestScope.summary.answers),1,'Latest filter selects the Latest Daily answer');
 const mixedScope=await handleAdmin(new Request('https://packone.pro/v1/admin/measurements?version='+syntheticVersion+'&environment=mixed',{headers:{'x-pack1-auth-session':token}}),query,readJson);
 assert.equal(Number(mixedScope.summary.answers),2,'Latest answers do not bleed into Regular results');

 // A separate selection version isolates deliberately adversarial history.
 // Existing coverage/trend assertions above remain unchanged.
 await verifyAnswerExpansion(query);
 const edgeVersion='history-'+crypto.randomUUID().replaceAll('-','').slice(0,8);
 const oldVersion=edgeVersion+'-old';
 const t0=(await query("SELECT (($1::date::timestamp AT TIME ZONE 'America/Los_Angeles')+interval '12 hours')::text as t",[today])).rows[0].t;
 const time=(hours)=>new Date(Date.parse(t0)+hours*3600000).toISOString();
 const puzzleId=puzzleIds[0];
 const answersFor=id=>[{puzzle:{puzzle_id:id}}];
 const edgeSessions=[],expectations=[];
 async function edgeSession(player,{created=0,answers=[],old=false,qa=false,environment='mixed'}={}) {
   const id=await addSyntheticSession(player,answers,environment);
   await query('UPDATE draft_run_sessions SET created_at=$2::timestamptz,updated_at=$2::timestamptz,selection_version=$3,measurement_qa=$4 WHERE id=$1::uuid',
     [id,time(created),old?oldVersion:edgeVersion,qa]);
   if(!old)edgeSessions.push(id);
   return id;
 }
 async function edgeObservation(id,{revision=0,seen=0,observed=true,outcome='pick',expected=true}={}) {
   await query(`INSERT INTO draft_run_decision_observations(session_id,revision,round,puzzle_id,observed,outcome,first_seen_at,last_seen_at,answered_at,score,trophy_match)
     VALUES($1::uuid,$2,1,$3,$4,$5,$6::timestamptz,$6::timestamptz,
       CASE WHEN $5='pick' THEN $6::timestamptz ELSE NULL END,
       CASE WHEN $5='pick' THEN 70 ELSE NULL END,
       CASE WHEN $5='pick' THEN false ELSE NULL END)`,
     [id,revision,puzzleId,observed,outcome,time(seen)]);
   if(edgeSessions.includes(id))expectations.push({id,revision,expected});
 }
 // Past QA observation is excluded from coverage, but must still disqualify a repeat.
 const pastObserver=await addSyntheticPlayer();
 await edgeObservation(await edgeSession(pastObserver,{created:-72,old:true,qa:true}),{seen:-72,outcome:null});
 await edgeObservation(await edgeSession(pastObserver),{expected:false});
 // Earlier answer without an observation, also outside the date/version scope.
 const pastAnswerer=await addSyntheticPlayer();
 const priorCorpusAnswer=await edgeSession(pastAnswerer,{created:-72,old:true,qa:true,answers:answersFor(puzzleId)});
 // The same puzzle can be retained across session corpus versions. History
 // is scoped to player/puzzle, not the current report's corpus or environment.
 await query('UPDATE draft_run_sessions SET corpus_version=$2,environment=$3 WHERE id=$1::uuid',
   [priorCorpusAnswer,oldVersion,'latest']);
 await edgeObservation(await edgeSession(pastAnswerer),{observed:false,expected:false});
 // Unobserved prior reroll is not a prior encounter.
 const unobservedPlayer=await addSyntheticPlayer();
 await edgeObservation(await edgeSession(unobservedPlayer,{created:-72,old:true}),{seen:-72,observed:false,outcome:'set'});
 await edgeObservation(await edgeSession(unobservedPlayer),{expected:true});
 // Same-session revisions with exactly the same first_seen_at tie-break by revision.
 const revisionPlayer=await addSyntheticPlayer(),revisionSession=await edgeSession(revisionPlayer);
 await edgeObservation(revisionSession,{revision:0,outcome:'pack',expected:true});
 await edgeObservation(revisionSession,{revision:1,expected:false});
 // Equal session creation timestamps are not strictly earlier answers.
 const timestampPlayer=await addSyntheticPlayer();
 await edgeSession(timestampPlayer,{old:true,answers:answersFor(puzzleId)});
 await edgeObservation(await edgeSession(timestampPlayer),{observed:false,expected:true});
 // Separate sessions sharing first_seen_at tie-break by UUID, not created_at.
 const tiePlayer=await addSyntheticPlayer();
 const tieSessions=[await edgeSession(tiePlayer,{created:-1}),await edgeSession(tiePlayer,{created:1})].sort();
 await edgeObservation(tieSessions[0],{expected:true});
 await edgeObservation(tieSessions[1],{expected:false});
 // Observation ordering and session creation ordering are independent.
 const skewPlayer=await addSyntheticPlayer();
 await edgeObservation(await edgeSession(skewPlayer,{created:1,old:true}),{seen:-72,outcome:null});
 await edgeObservation(await edgeSession(skewPlayer),{expected:false});
 // An answer for another puzzle or another player does not disqualify this key.
 const otherPuzzle=puzzleIds.find(id=>id!==puzzleId);
 assert.ok(otherPuzzle,'edge fixtures need two distinct puzzle IDs');
 const distinctPlayer=await addSyntheticPlayer();
 await edgeSession(distinctPlayer,{created:-72,old:true,answers:answersFor(otherPuzzle)});
 await edgeObservation(await edgeSession(distinctPlayer,{environment:'latest'}),{expected:true});
 // QA and unobserved non-picks retain the existing coverage semantics.
 await edgeObservation(await edgeSession(await addSyntheticPlayer(),{qa:true}),{expected:true});
 await edgeObservation(await edgeSession(await addSyntheticPlayer()),{observed:false,outcome:null,expected:true});
 const edgeFlags=(await query('SELECT session_id,revision,first_encounter FROM draft_run_source_measurements WHERE session_id=ANY($1::uuid[])',['{'+edgeSessions.join(',')+'}'])).rows;
 assert.equal(edgeFlags.length,expectations.length);
 for(const expected of expectations) {
   const actual=edgeFlags.find(row=>row.session_id===expected.id&&Number(row.revision)===expected.revision);
   assert.ok(actual,'missing edge fixture observation');
   assert.equal(actual.first_encounter===true||actual.first_encounter==='t',expected.expected,'reference historical encounter semantics');
 }
 // Add a different-corpus answer inside the report's date and version window:
 // current-only reports must exclude it and all-corpus reports must retain it.
 const otherCorpus=await edgeSession(await addSyntheticPlayer());
 await edgeObservation(otherCorpus,{expected:true});
 await query('UPDATE draft_run_sessions SET corpus_version=$2 WHERE id=$1::uuid',[otherCorpus,oldVersion]);
 const rating=(await query(`SELECT p.set_id,p.pick_number,r.band FROM draft_run_verified_puzzles p
   LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version=$2 WHERE p.puzzle_id=$1`,[puzzleId,source.difficulty_version])).rows[0];
 const edgeUrl=new URL('https://packone.pro/v1/admin/measurements');
 for(const [k,v] of Object.entries({from:today,to:today,version:edgeVersion}))edgeUrl.searchParams.set(k,v);
 const requestFor=(extras={})=>{
   const url=new URL(edgeUrl);
   for(const [k,v] of Object.entries(extras))url.searchParams.set(k,String(v));
   return new Request(url,{headers:{'x-pack1-auth-session':token}});
 };
 const edgeReport=await handleAdmin(requestFor(),query,readJson);
 assert.equal(Number(edgeReport.coverage.recorded),12);
 assert.equal(Number(edgeReport.coverage.repeats_excluded),5);
 assert.equal(Number(edgeReport.coverage.qa_excluded),1);
 assert.equal(Number(edgeReport.coverage.unobserved_excluded),1);
 assert.equal(Number(edgeReport.coverage.answered_without_view),1);
 assert.equal(Number(edgeReport.summary.exposures),5);
 assert.equal(Number(edgeReport.summary.answers),4);
 assert.equal(Number(edgeReport.summary.rerolls),1);
 const allCorporaEdgeReport=await handleAdmin(requestFor({corpus:'all'}),query,readJson);
 assert.equal(Number(allCorporaEdgeReport.coverage.recorded),13);
 assert.equal(Number(allCorporaEdgeReport.summary.answers),5);
 assert.equal(Number(allCorporaEdgeReport.coverage.repeats_excluded),5);
 const scopes=[{}, {corpus:'all'}, {environment:'mixed'}, {environment:'latest'},
   {type:'practice'}, {set:rating.set_id,pick:rating.pick_number}, {type:'daily'}];
 if(['easy','medium','hard'].includes(rating.band))scopes.push({difficulty:rating.band});
 for(const scope of scopes) {
   let compared=false;
   await handleAdmin(requestFor({...scope,section:'insights'}),async(sql,params)=>{
     if(!isCoreAggregate(sql))return query(sql,params);
     const result=await query(sameSnapshotComparison(referenceCoreAggregate(sql),sql),params);
     assert.ok([true,'t'].includes(result.rows[0]?.equivalent),'complete report differs on controlled scope');
     compared=true;
     return {rows:[],rowCount:0};
   },readJson);
   assert.ok(compared,'core aggregate was not compared');
 }
 console.log('PASS: exact history tuple ordering, out-of-window QA history, legacy answers, repeat/QA/unobserved exclusions and complete scoped aggregate parity.');

 // Use a verified puzzle with no recent observations; this avoids inheriting
 // unrelated production/fixture viewers or exhausting the watchlist's LIMIT 20.
 const qualityPuzzle=(await query(`SELECT p.puzzle_id FROM draft_run_verified_puzzles p
   WHERE p.corpus_version=$1 AND NOT EXISTS (
     SELECT 1 FROM draft_run_decision_observations o
     WHERE o.puzzle_id=p.puzzle_id AND o.first_seen_at>=now()-interval '30 days'
   ) AND NOT EXISTS (
     SELECT 1 FROM draft_run_decision_reports r
     WHERE r.puzzle_id=p.puzzle_id AND r.review_status='open'
   ) LIMIT 1`,[DRAFT_RUN_CORPUS_VERSION])).rows[0]?.puzzle_id;
 assert.ok(qualityPuzzle,'requires an unused verified puzzle for isolated quality metrics');
 const qualityPuzzles=[qualityPuzzle,...puzzleIds.slice(1)];
 const agedIds=[];
 for(let i=0;i<12;i++){
   const id=await addSyntheticSession(await addSyntheticPlayer(),[],'mixed',qualityPuzzles);
   agedIds.push(id);
   await addSyntheticObservation(id,{observed:true,outcome:null,puzzleId:qualityPuzzle});
   await query("UPDATE draft_run_decision_observations SET first_seen_at=now()-interval '26 hours',last_seen_at=CASE WHEN $2::boolean THEN now()-interval '26 hours' ELSE now() END WHERE session_id=$1::uuid",[id,i<4]);
   await query("UPDATE draft_run_sessions SET updated_at=now()-interval '26 hours' WHERE id=$1::uuid",[id]);
 }
 // The quality watch includes actual picks even without the optional /view.
 for(let i=0;i<2;i++){
   const id=await addSyntheticSession(await addSyntheticPlayer(),[{puzzle:{puzzle_id:qualityPuzzle}}],'mixed',qualityPuzzles);
   await addSyntheticObservation(id,{observed:false,outcome:'pick',puzzleId:qualityPuzzle});
 }
 // Evaluate the production SQL with candidate rows restricted to this unique
 // puzzle. The additional WHERE predicate only isolates test data; the
 // watchlist's real aggregation, thresholds and abandonment logic all execute.
 const isolatedQualitySql=ADMIN_QUALITY_SQL.replace(
   "WHERE o.first_seen_at>=now()-interval '30 days'",
   "WHERE o.puzzle_id=$2 AND o.first_seen_at>=now()-interval '30 days'");
 assert.notEqual(isolatedQualitySql,ADMIN_QUALITY_SQL,'the test must scope the actual quality query');
 const watchRows=()=>query(isolatedQualitySql,[DRAFT_RUN_CORPUS_VERSION,qualityPuzzle]).then(r=>r.rows);
 const watched=(await watchRows()).find(row=>row.puzzle_id===qualityPuzzle);
 assert.ok(watched,'four abandoned out of twelve mature choices should be flagged');
 assert.ok(watched.high_abandonment===true||watched.high_abandonment==='t',
   'PostgreSQL boolean true is returned as t by the raw CI client');
 assert.equal(Number(watched.mature_views),12,'only the twelve aged views count as mature');
 assert.equal(Number(watched.likely_left),4,'eight resumed views must no longer be counted abandoned');
 assert.equal(Number(watched.answers),2,'native/web answers without view pings appear in quality review');
 // Earlier Custom Practice viewing disqualifies a later standard first
 // encounter in the quality watch without adding a Custom Practice outcome.
 const returning=(await query('SELECT player_id FROM draft_run_sessions WHERE id=$1::uuid',[agedIds[0]])).rows[0].player_id;
 const earlierCustom=await addSyntheticSession(returning,[],'mixed',qualityPuzzles);
 await query("UPDATE draft_run_sessions SET practice_filters='{\"difficulty\":[\"hard\"]}'::jsonb,selection_version='filtered-eight-pick-v1',created_at=now()-interval '48 hours' WHERE id=$1::uuid",[earlierCustom]);
 await addSyntheticObservation(earlierCustom,{observed:true,outcome:null,puzzleId:qualityPuzzle});
 await query("UPDATE draft_run_decision_observations SET first_seen_at=now()-interval '48 hours',last_seen_at=now()-interval '48 hours' WHERE session_id=$1::uuid",[earlierCustom]);
 const afterExposure=(await watchRows()).find(row=>row.puzzle_id===qualityPuzzle);
 assert.equal(afterExposure,undefined,'The remaining eleven mature views are below the watch threshold after excluding a Custom Practice repeat');
 await query("UPDATE draft_run_decision_observations SET last_seen_at=now() WHERE session_id=ANY($1::uuid[])",['{'+agedIds.join(',')+'}']);
 const afterReturn=(await watchRows()).find(row=>row.puzzle_id===qualityPuzzle);
 assert.equal(afterReturn,undefined,'returning players clear the abandonment watchlist for this puzzle');

 // Launch habit metrics: authoritative Daily sessions, shared exclusions, person
 // collapsing, first-touch attribution, Pacific day bucketing and maturity.
 const isoDay=(value,offset=0)=>{const d=new Date(value+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+offset);return d.toISOString().slice(0,10);};
 const pacificToday=today;
 const firstDay=isoDay(pacificToday,-20),nextDay=isoDay(firstDay,1),sixthDay=isoDay(firstDay,6),crossDay=isoDay(pacificToday,-1);
 let trackingStart=(await query("SELECT min(created_at) started_at FROM analytics_events WHERE event_name='acquisition_touch'")).rows[0].started_at;
 const addPlayer=async(name,{linked=false,admin=false}={})=>{
   const player=crypto.randomUUID();habitPlayers.push(player);
   await query('INSERT INTO players(id,display_name) VALUES($1::uuid,$2)',[player,name]);
   let auth=null;
   if(linked){
     auth=crypto.randomUUID();habitUsers.push(auth);
     await query('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,false)',[auth,name,`habit-${auth}@example.invalid`]);
     await query('INSERT INTO account_links(auth_user_id,player_id) VALUES($1::uuid,$2::uuid)',[auth,player]);
     if(admin)await query('INSERT INTO pack1_admins(auth_user_id) VALUES($1::uuid)',[auth]);
   }
   return {player,auth};
 };
 const touch=async(player,props,createdAt)=>query(
   "INSERT INTO analytics_events(player_id,event_name,event_props,created_at) VALUES($1::uuid,'acquisition_touch',$2::jsonb,$3::timestamptz)",
   [player,JSON.stringify(props),createdAt]
 );
 if(!trackingStart){
   const anchorPlayer=await addPlayer('Habit tracking anchor');
   const anchorAt=new Date(Date.now()-120*86400000).toISOString();
   await touch(anchorPlayer.player,{source:'direct'},anchorAt);
   trackingStart=anchorAt;
 }
 const trackingMs=new Date(trackingStart).getTime();
 const afterTracking=(days=1)=>new Date(trackingMs+days*86400000).toISOString();
 const beforeTracking=new Date(trackingMs-86400000).toISOString();
 const answersJson=JSON.stringify(Array.from({length:puzzleIds.length},()=>({})));
 const completeDaily=async(player,day,environment,{qa=false,createdAt=afterTracking(2)}={})=>{
   const id=crypto.randomUUID();habitSessionIds.push(id);
   await query(`INSERT INTO draft_run_sessions(
       id,player_id,day,seed,corpus_version,scoring_version,puzzle_ids,answers,seen_sources,rerolls,revision,score,
       created_at,updated_at,merged_daily_date,environment,difficulty_version,difficulty_anchors,selection_version,
       measurement_qa,daily_featured_sets,source_components,daily_account_id,leaderboard_eligible,custom_set_ids,serving_policy_version
     )
     SELECT $1::uuid,$2::uuid,$3::date,$1::text,corpus_version,scoring_version,puzzle_ids,$4::jsonb,seen_sources,rerolls,0,80,
       $7::timestamptz,$7::timestamptz,NULL,$5,difficulty_version,difficulty_anchors,selection_version,$6::boolean,
       daily_featured_sets,source_components,NULL,false,custom_set_ids,serving_policy_version
     FROM draft_run_sessions WHERE id=$8::uuid`,
     [id,player,day,answersJson,environment,qa,createdAt,source.id]);
   return id;
 };
 const habitUrl=(from=firstDay,to=pacificToday)=>`https://packone.pro/v1/admin/measurements/habits?from=${from}&to=${to}`;
 const habitBefore=await handleAdmin(new Request(habitUrl()+'&audience=1',{headers:{'x-pack1-auth-session':token}}),query,readJson);
 const beforeCohorts=habitBefore.habit_metrics?.cohorts||[];
 const beforePre=beforeCohorts.filter(r=>r.source==='pre_tracking').reduce((n,r)=>n+Number(r.cohort_people||0),0);
 const beforeDirectNone=beforeCohorts.filter(r=>r.source==='direct'&&r.campaign==='(none)').reduce((n,r)=>n+Number(r.cohort_people||0),0);
 const tag=crypto.randomUUID().replaceAll('-','').slice(0,8);

 // Admin timestamp windows are Pacific midnights, not database-session
 // midnights. 18:30 Pacific is already the following UTC date during DST but
 // must remain inside the report for its Pacific calendar day.
 const boundaryPlayer=await addPlayer('Pacific edge '+tag);
 // The funnel spans every corpus version, so the Pacific date window alone
 // decides whether this arrival counts.
 const boundaryUrl=`https://packone.pro/v1/admin/measurements?from=${crossDay}&to=${crossDay}`;
 const boundaryBefore=await handleAdmin(new Request(boundaryUrl,{headers:{'x-pack1-auth-session':token}}),query,readJson);
 await query(`INSERT INTO analytics_events(player_id,event_name,event_props,created_at)
   VALUES($1::uuid,'daily_share_arrival','{"set":"mixed"}'::jsonb,
     (($2::date + time '18:30') AT TIME ZONE 'America/Los_Angeles'))`,[
   boundaryPlayer.player,crossDay,
 ]);
 const boundaryAfter=await handleAdmin(new Request(boundaryUrl,{headers:{'x-pack1-auth-session':token}}),query,readJson);
 assert.equal(Number(boundaryAfter.share_funnel.arrivals),Number(boundaryBefore.share_funnel.arrivals)+1,
   'Pacific-evening arrival remains inside the same Pacific report date after UTC rollover');

 // An untagged direct first touch remains authoritative even after a later
 // tagged visit.
 const direct=await addPlayer('Habit direct '+tag);
 await touch(direct.player,{source:'direct'},afterTracking(1));
 await completeDaily(direct.player,firstDay,'mixed');
 await touch(direct.player,{source:'reddit_'+tag,campaign:'later_'+tag},afterTracking(4));

 // Three Dailies on one Pacific date still count as one distinct day.
 const sameDaySource='same_day_'+tag,sameDayCampaign='distinct_'+tag,sameDay=await addPlayer('Habit same day '+tag);
 await touch(sameDay.player,{source:sameDaySource,campaign:sameDayCampaign},afterTracking(1));
 await completeDaily(sameDay.player,firstDay,'mixed');
 await completeDaily(sameDay.player,firstDay,'powered-cube');
 await completeDaily(sameDay.player,firstDay,'latest');
 await completeDaily(sameDay.player,nextDay,'mixed');

 // A run whose timestamps spill into a later date is still bucketed by its
 // stored Pacific Daily date.
 const crossSource='cross_'+tag,crossCampaign='midnight_'+tag,cross=await addPlayer('Habit cross '+tag);
 await touch(cross.player,{source:crossSource,campaign:crossCampaign},afterTracking(1));
 const crossTimestamp=new Date(Math.max(Date.parse(isoDay(crossDay,1)+'T08:30:00Z'),trackingMs+5*86400000)).toISOString();
 await completeDaily(cross.player,crossDay,'mixed',{createdAt:crossTimestamp});

 // Old product activity is pre_tracking even if the first captured touch later
 // carries a campaign.
 const pre=await addPlayer('Habit pre '+tag);
 const prePractice=await completeDaily(pre.player,firstDay,'mixed',{createdAt:beforeTracking});
 await query("UPDATE draft_run_sessions SET day=NULL,selection_version='filtered-eight-pick-v1',practice_filters='{\"difficulty\":[\"hard\"]}'::jsonb WHERE id=$1::uuid",[prePractice]);
 await completeDaily(pre.player,firstDay,'mixed',{createdAt:afterTracking(2)});
 await touch(pre.player,{source:'reddit_'+tag,campaign:'pre_'+tag},afterTracking(1));

 // Shared exclusions: measurement QA, QA-name traffic and admin-linked traffic.
 const excludedSource='excluded_'+tag,excludedCampaign='excluded_'+tag;
 const qaFlag=await addPlayer('Habit flag '+tag);await touch(qaFlag.player,{source:excludedSource,campaign:excludedCampaign},afterTracking(1));await completeDaily(qaFlag.player,firstDay,'mixed',{qa:true});
 const qaName=await addPlayer('QA Habit '+tag);await touch(qaName.player,{source:excludedSource,campaign:excludedCampaign},afterTracking(1));await completeDaily(qaName.player,firstDay,'mixed');
 const adminPlayer=await addPlayer('Habit admin '+tag,{linked:true,admin:true});await touch(adminPlayer.player,{source:excludedSource,campaign:excludedCampaign},afterTracking(1));await completeDaily(adminPlayer.player,firstDay,'mixed');

 // One linked account survives a browser-player merge as one person; two
 // unlinked guests remain two people.
 const identitySource='identity_'+tag,identityCampaign='people_'+tag;
 const target=await addPlayer('Habit account '+tag,{linked:true});
 const sourceGuest=await addPlayer('Habit merge '+tag);
 await touch(target.player,{source:identitySource,campaign:identityCampaign},afterTracking(1));
 await touch(sourceGuest.player,{source:identitySource,campaign:identityCampaign},afterTracking(2));
 await completeDaily(target.player,firstDay,'mixed');
 await completeDaily(sourceGuest.player,nextDay,'mixed');
 await query('SELECT merge_pack1_player($1::uuid,$2::uuid)',[sourceGuest.player,target.player]);
 for(let i=0;i<2;i++){const guest=await addPlayer('Habit guest '+i+' '+tag);await touch(guest.player,{source:identitySource,campaign:identityCampaign},afterTracking(1));await completeDaily(guest.player,firstDay,'mixed');}

 // Mature launch KPI: days 0, +1 and +6 reach 3-in-7. Separate immature
 // cohort verifies rate denominators do not include open windows.
 const kpiSource='kpi_'+tag,kpiCampaign='launch_'+tag,kpi=await addPlayer('Habit KPI '+tag);
 await touch(kpi.player,{source:kpiSource,campaign:kpiCampaign},afterTracking(1));
 await completeDaily(kpi.player,firstDay,'mixed');await completeDaily(kpi.player,nextDay,'powered-cube');await completeDaily(kpi.player,sixthDay,'latest');
 const immatureSource='immature_'+tag,immatureCampaign='open_'+tag,immature=await addPlayer('Habit immature '+tag);
 await touch(immature.player,{source:immatureSource,campaign:immatureCampaign},afterTracking(1));await completeDaily(immature.player,crossDay,'mixed');

 // Longer follow-up: same-day fixture returns in the next and following weeks.
 // A different fixture skips a full week, then reactivates. Neither changes
 // the earlier next-day/3-in-7 assertions.
 await completeDaily(sameDay.player,isoDay(firstDay,7),'mixed');
 await completeDaily(sameDay.player,isoDay(firstDay,14),'mixed');
 await completeDaily(pre.player,isoDay(firstDay,14),'mixed');
 const habitAfter=await handleAdmin(new Request(habitUrl()+'&audience=1',{headers:{'x-pack1-auth-session':token}}),query,readJson);
 const cohorts=habitAfter.habit_metrics.cohorts||[],row=(source,campaign)=>cohorts.find(r=>r.source===source&&r.campaign===campaign);
 const afterDirectNone=cohorts.filter(r=>r.source==='direct'&&r.campaign==='(none)').reduce((n,r)=>n+Number(r.cohort_people||0),0);
 assert.equal(afterDirectNone,beforeDirectNone+1,'untagged direct first touch is retained');
 assert.equal(row('reddit_'+tag,'later_'+tag),undefined,'later tagged visit never replaces the first direct touch');
 const sameDayRow=row(sameDaySource,sameDayCampaign);assert.ok(sameDayRow);assert.equal(Number(sameDayRow.cohort_people),1);assert.equal(Number(sameDayRow.next_day_returned),1);
 assert.equal(Number(sameDayRow.three_in_seven_reached),0,'three Dailies on day zero plus one next-day Daily are only two distinct days');
 const crossOnly=await handleAdmin(new Request(habitUrl(crossDay,crossDay),{headers:{'x-pack1-auth-session':token}}),query,readJson);
 assert.equal(Number((crossOnly.habit_metrics.cohorts||[]).find(r=>r.source===crossSource&&r.campaign===crossCampaign)?.cohort_people||0),1,'Daily is bucketed by stored day, not activity timestamp');
 const afterPre=cohorts.filter(r=>r.source==='pre_tracking').reduce((n,r)=>n+Number(r.cohort_people||0),0);assert.equal(afterPre,beforePre+1,'Earlier Custom Practice activity is labeled pre_tracking');
 assert.equal(row(excludedSource,excludedCampaign),undefined,'QA and admin-linked Daily sessions are excluded');
 const identityRow=row(identitySource,identityCampaign);assert.ok(identityRow);assert.equal(Number(identityRow.cohort_people),3,'one merged linked account plus two guests counts as three people');
 const kpiRow=row(kpiSource,kpiCampaign);assert.ok(kpiRow);assert.equal(Number(kpiRow.three_in_seven_mature),1);assert.equal(Number(kpiRow.three_in_seven_reached),1);assert.equal(Number(kpiRow.three_in_seven_rate),100);assert.equal(Number(kpiRow.ever_three_in_seven_people),1);
 const immatureRow=row(immatureSource,immatureCampaign);assert.ok(immatureRow);assert.equal(Number(immatureRow.next_day_mature),0);assert.equal(Number(immatureRow.next_day_immature),1);assert.equal(immatureRow.next_day_rate,null);assert.equal(Number(immatureRow.seven_day_mature),0);assert.equal(Number(immatureRow.three_in_seven_mature),0);
 const health=(habitAfter.habit_metrics.daily_health||[]).find(r=>r.day===sixthDay);assert.ok(health&&Number(health.people)>=1,'daily health reports people at 3+ distinct Daily days in the trailing seven days');


 const beforeAudience=habitBefore.habit_metrics.audience,afterAudience=habitAfter.habit_metrics.audience;
 assert.ok(beforeAudience&&afterAudience,'optional audience aggregation must execute successfully in PostgreSQL');
 const monday=value=>{const d=new Date(value+'T12:00:00Z');return isoDay(value,-((d.getUTCDay()+6)%7));};
 const firstWeek=monday(firstDay),firstCohort=afterAudience.cohorts.find(r=>r.week_start===firstWeek);
 const priorCohort=beforeAudience.cohorts.find(r=>r.week_start===firstWeek)||{};
 assert.equal(Number(firstCohort.players)-Number(priorCohort.players||0),7,'first week cohort counts merged identity once, excludes QA/admin, and ignores three same-day runs');
 assert.equal(Number(firstCohort.w1_mature)-Number(priorCohort.w1_mature||0),7);
 assert.equal(Number(firstCohort.w1_returned)-Number(priorCohort.w1_returned||0),1,'days 7–13 only');
 assert.equal(Number(firstCohort.w2_mature)-Number(priorCohort.w2_mature||0),0,'a week ending today is not mature');
 // Independently construct the expected contributions of fixture identities.
 const fixtureDays=[[firstDay],[firstDay,nextDay,isoDay(firstDay,7),isoDay(firstDay,14)],[firstDay,isoDay(firstDay,14)],[firstDay,nextDay],[firstDay],[firstDay],[firstDay,nextDay,sixthDay],[crossDay],[crossDay]];
 const expected=new Map();
 for(const dates of fixtureDays){
   const groups=new Map();
   for(const date of new Set(dates)){const week=monday(date);groups.set(week,(groups.get(week)||0)+1);}
   const first=monday(dates[0]);
   for(const [week,days] of groups){
     const v=expected.get(week)||{players:0,new_players:0,retained_players:0,reactivated_players:0,days_1:0,days_2:0,days_3:0,days_4_plus:0};
     v.players++;v[week===first?'new_players':groups.has(isoDay(week,-7))?'retained_players':'reactivated_players']++;
     v[days>=4?'days_4_plus':'days_'+days]++;expected.set(week,v);
   }
 }
 for(const [week,fields] of expected){
   const after=afterAudience.weekly.find(r=>r.week_start===week),before=beforeAudience.weekly.find(r=>r.week_start===week)||{};
   assert.ok(after,'calendar week present');
   for(const [key,value] of Object.entries(fields))assert.equal(Number(after[key])-Number(before[key]||0),value,'audience partition '+week+' '+key);
 }
 for(const r of afterAudience.weekly){
   assert.equal(r.players,r.new_players+r.retained_players+r.reactivated_players);
   assert.equal(r.players,r.days_1+r.days_2+r.days_3+r.days_4_plus);
 }
 assert.equal(crossOnly.habit_metrics.audience,undefined,'existing consumers do not pay for optional audience query');

 // Account-registration follow-up is a separate, optional, bounded cohort.
 const signupDay=isoDay(firstDay,1),signupSource='activation_'+tag;
 const registrationBefore=(await query(REGISTRATION_ACTIVATION_SQL,[firstDay,pacificToday])).rows;
 const registrationFixture=async(name,kind,{day=signupDay,admin=false,qa=false}={})=>{
   const fixtureName=(qa?'QA ':'')+'Reg '+name+' '+tag;
   assert.ok(fixtureName.length<=24,'registration fixture satisfies player display-name limit');
   const entry=await addPlayer(fixtureName,{linked:true,admin});
   await query('UPDATE neon_auth."user" SET "createdAt"=$2::timestamptz WHERE id=$1::uuid',[entry.auth,day+'T19:00:00Z']);
   await touch(entry.player,{source:signupSource},day+'T18:00:00Z');
   if(kind==='prior')await completeDaily(entry.player,isoDay(day,-1),'mixed');
   if(kind==='same')await completeDaily(entry.player,day,'mixed');
   if(kind==='later')await completeDaily(entry.player,isoDay(day,1),'mixed');
   if(kind==='unlinked')await query('DELETE FROM account_links WHERE auth_user_id=$1::uuid',[entry.auth]);
   await touch(entry.player,{source:'late_touch_'+tag},day+'T20:00:00Z');
 };
 await registrationFixture('prior','prior');
 await registrationFixture('same','same');
 await registrationFixture('later','later');
 await registrationFixture('none','none');
 await registrationFixture('unlinked','unlinked');
 await registrationFixture('immature','none',{day:crossDay});
 await registrationFixture('staff','later',{admin:true});
 await registrationFixture('qa','later',{qa:true});
 const activationReport=await handleAdmin(new Request(habitUrl()+'&activation=1',{headers:{'x-pack1-auth-session':token}}),query,readJson);
 const activationRows=activationReport.habit_metrics.activation;
 assert.ok(Array.isArray(activationRows),'registration activation must execute in PostgreSQL');
 const activationRow=activationRows.find(r=>r.source===signupSource);
 assert.equal(Number(activationRow.registrations),5);
 assert.equal(Number(activationRow.mature),4);
 for(const key of ['previously_played','same_day','later_in_week','no_observed_first_daily'])assert.equal(Number(activationRow[key]),1,key);
 assert.equal(Number(activationRow.unlinked),0);
 assert.equal(activationRows.find(r=>r.source==='late_touch_'+tag),undefined,'later acquisition touches never create signup attribution');
 const allAfter=activationRows.find(r=>r.source==null),allBefore=registrationBefore.find(r=>r.source==null)||{};
 assert.equal(Number(allAfter.registrations)-Number(allBefore.registrations||0),6,'exclude QA and admin accounts');
 assert.equal(Number(allAfter.unlinked)-Number(allBefore.unlinked||0),1,'unlinked accounts remain unknown, not failed conversions');

 // Exercise the actual production CTE with controlled in-query schedules and
 // answers. No schedule row is inserted, published or modified by this test.
 const oldDate=isoDay(pacificToday,-3),currentDate=pacificToday;
 const receipt={strategy:'player',model_version:'fixture-fit',policy_version:'fixture-policy',model_hash:'fixture-model',calendar_hash:'fixture-calendar',rounds:[{round:1,puzzle_id:'fixture-puzzle',served_slot:'normal',predicted_trophy:.6,predicted_score:.8}]};
 const schedule={day:oldDate,environment:'mixed',corpus_version:'fixture-corpus',scoring_version:'fixture-score',selection_version:'fixture-selector',difficulty_version:'fixture-rating',puzzle_ids:['fixture-puzzle'],player_selection:receipt};
 const pick={day:oldDate,environment:'mixed',corpus_version:'fixture-corpus',scoring_version:'fixture-score',selection_version:'fixture-selector',difficulty_version:'fixture-rating',round:1,puzzle_id:'fixture-puzzle',score:100,trophy_match:true,run_type:'daily',outcome:'pick',player_id:crypto.randomUUID()};
 const answers=[pick,{...pick,player_id:crypto.randomUUID(),score:50,trophy_match:false},{...pick,player_id:crypto.randomUUID(),scoring_version:'mismatch'},{...pick,player_id:crypto.randomUUID(),puzzle_id:'mismatch'},{...pick,player_id:crypto.randomUUID(),round:2},{...pick,player_id:crypto.randomUUID(),day:currentDate},{...pick,player_id:crypto.randomUUID(),run_type:'practice'}];
 const syntheticSql=`WITH draft_run_schedules AS (
   SELECT * FROM jsonb_to_recordset($1::jsonb) AS s(day date,environment text,corpus_version text,scoring_version text,selection_version text,difficulty_version text,puzzle_ids jsonb,player_selection jsonb)
 ), primary_data AS (
   SELECT * FROM jsonb_to_recordset($2::jsonb) AS p(day date,environment text,corpus_version text,scoring_version text,selection_version text,difficulty_version text,round int,puzzle_id text,score numeric,trophy_match boolean,run_type text,outcome text,player_id uuid)
 )`+DAILY_PREDICTION_REPORT_CTES+` SELECT (SELECT count(*)::int FROM prediction_candidates) eligible,(SELECT count(*)::int FROM prediction_matched) matched,(SELECT jsonb_agg(to_jsonb(g)) FROM prediction_groups g) groups`;
 const pred=(await query(syntheticSql,[JSON.stringify([schedule,{...schedule,day:currentDate}]),JSON.stringify(answers)])).rows[0];
 assert.equal(Number(pred.eligible),5,'open date and non-Daily excluded');
 assert.equal(Number(pred.matched),2,'exact original version, round and puzzle only');
 const groups=typeof pred.groups==='string'?JSON.parse(pred.groups):pred.groups;
 assert.equal(groups.length,1);assert.equal(Number(groups[0].expected_trophy_pct),60);assert.equal(Number(groups[0].measured_trophy_pct),50);
 assert.equal(Number(groups[0].expected_grade),80);assert.equal(Number(groups[0].measured_grade),75);
 const coreCalibration=await handleAdmin(new Request('https://packone.pro/v1/admin/measurements?version='+version+'&calibration=1',{headers:{'x-pack1-auth-session':token}}),query,readJson);
 assert.equal(Number(coreCalibration.calibration.eligible_answers),0,'non-Daily fixture excluded in the real core query');
 assert.equal(Number(coreCalibration.calibration.matched_answers),0);


 // Separate historical window so the checks cannot overlap other cohorts.
 const sharingDay='2001-03-08';
 const sharingReport=async(day,environment='all')=>(await handleAdmin(new Request(
   'https://packone.pro/v1/admin/measurements?section=sharing&from='+day+'&to='+day+'&environment='+environment,
   {headers:{'x-pack1-auth-session':token}}),query,readJson)).share_funnel;
 const sharedStart=async(person,day,{finished=true,visits=1}={})=>{
   const at=day+'T18:00:00Z';
   const id=await completeDaily(person.player,day,'latest',{createdAt:at});
   if(!finished)await query("UPDATE draft_run_sessions SET answers='[]'::jsonb,score=NULL WHERE id=$1::uuid",[id]);
   await query(`INSERT INTO analytics_events(player_id,event_name,event_props,created_at)
     SELECT $1::uuid,'daily_share_arrival','{"set":"latest"}'::jsonb,$3::timestamptz FROM generate_series(1,$4::int)
     UNION ALL SELECT $1::uuid,'daily_started',jsonb_build_object('run_id',$2::text,'source','result_share','set_id','latest'),$3::timestamptz`,
     [person.player,id,at,visits]);
 };
 const acquiredPlayer=await addPlayer('Referral fixture',{linked:true});
 const priorPlayer=await addPlayer('Previous starter');
 const priorRun=await completeDaily(priorPlayer.player,'2001-03-07','mixed',{createdAt:'2001-03-07T18:00:00Z'});
 await query("UPDATE draft_run_sessions SET answers='[]'::jsonb,score=NULL WHERE id=$1::uuid",[priorRun]);
 await sharedStart(priorPlayer,sharingDay);
 await sharedStart(acquiredPlayer,sharingDay,{visits:3});
 await completeDaily(acquiredPlayer.player,sharingDay,'mixed',{createdAt:'2001-03-08T19:00:00Z'});
 await completeDaily(acquiredPlayer.player,'2001-03-15','powered-cube',{createdAt:'2001-03-15T19:00:00Z'});
 await sharedStart(await addPlayer('Incomplete referral'),sharingDay,{finished:false});
 await sharedStart(await addPlayer('QA referral'),sharingDay);
 await sharedStart(await addPlayer('Admin referral',{linked:true,admin:true}),sharingDay);
 const newActions={surface:'app_daily_result',set:'latest',share_scope:'all_three',context:'daily_set',
   destination_set:'mixed',method:'share_sheet',attribution_platform:'android'};
 await query(`INSERT INTO analytics_events(player_id,event_name,event_props,created_at)
   SELECT $1::uuid,name,$2::jsonb||jsonb_build_object('outcome',outcome),'2001-03-08 19:00:00+00'
   FROM (VALUES ('share_click','attempt'),('share_outcome','chooser_opened')) e(name,outcome)`,
   [acquiredPlayer.player,JSON.stringify(newActions)]);
 const referrals=await sharingReport(sharingDay,'latest');
 for(const [key,expected] of Object.entries({arrivals:5,visitors:3,starts:3,first_daily_players:2,
   converted_visitors:2,first_daily_pct:66.7,first_daily_finishes:1,first_finish_pct:50,
   next_day_returns:0,next_day_eligible:1,week_returns:1,week_eligible:1})){
   assert.equal(Number(referrals[key]),expected,key);
 }
 assert.deepEqual(referrals.share_paths,[]);
 const allShares=await sharingReport(sharingDay);
 assert.deepEqual(allShares.share_paths,[{origin:'latest',destination:'mixed',scope:'all_three',attempts:1}]);
 assert.equal(Number(allShares.android_chooser_opens),1);
 assert.equal(Number(allShares.ios_shares),0);
 const futureDay='2099-01-03';
 await sharedStart(await addPlayer('Recent referral'),futureDay,{visits:0});
 const immatureReferrals=await sharingReport(futureDay);
 assert.equal(Number(immatureReferrals.first_daily_players),1);
 assert.equal(immatureReferrals.first_daily_pct,null);
 assert.equal(Number(immatureReferrals.next_day_eligible),0);
 assert.equal(Number(immatureReferrals.week_eligible),0);
 console.log('PASS: decision math plus launch habit cohorts, exclusions, attribution, maturity, Pacific bucketing, person counting and exact weekly audience partitions.');
} finally {
 if(reportExtraSessions.length){
   const names='{'+reportExtraSessions.join(',')+'}';
   await query('DELETE FROM draft_run_decision_observations WHERE session_id=ANY($1::uuid[])',[names]);
   await query('DELETE FROM draft_run_sessions WHERE id=ANY($1::uuid[])',[names]);
 }
 if(reportExtraPlayers.length)await query('DELETE FROM players WHERE id=ANY($1::uuid[])',['{'+reportExtraPlayers.join(',')+'}']);
 if(players.length)await query('DELETE FROM analytics_events WHERE player_id=ANY($1::uuid[])',['{'+players.join(',')+'}']);
 if(ids.length)await query('UPDATE draft_run_sessions SET measurement_qa=true WHERE id=ANY($1::uuid[])',['{'+ids.join(',')+'}']);
 if(habitPlayers.length)await query('DELETE FROM analytics_events WHERE player_id=ANY($1::uuid[])',['{'+habitPlayers.join(',')+'}']);
 if(habitSessionIds.length)await query('DELETE FROM draft_run_sessions WHERE id=ANY($1::uuid[])',['{'+habitSessionIds.join(',')+'}']);
 if(habitUsers.length){await query('DELETE FROM pack1_admins WHERE auth_user_id=ANY($1::uuid[])',['{'+habitUsers.join(',')+'}']);await query('DELETE FROM account_links WHERE auth_user_id=ANY($1::uuid[])',['{'+habitUsers.join(',')+'}']);await query('DELETE FROM neon_auth."user" WHERE id=ANY($1::uuid[])',['{'+habitUsers.join(',')+'}']);}
 if(habitPlayers.length)await query('DELETE FROM players WHERE id=ANY($1::uuid[])',['{'+habitPlayers.join(',')+'}']);
 await query('DELETE FROM pack1_admins WHERE auth_user_id=$1::uuid',[user]);await query('DELETE FROM neon_auth.session WHERE token=$1',[token]);
}
