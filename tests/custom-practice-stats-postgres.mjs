// Real local PostgreSQL; the fixture connection refuses non-local hosts.
// Roll back every synthetic session, observation, result and account.
import assert from 'node:assert/strict';
import {fixturePool} from './support/postgres-fixture.mjs';
import * as dashboard from '../worker/admin-dashboard.mjs';
import {PLAY_ACTIVITY_SQL} from '../worker/user-admin.mjs';
import {DAILY_PEER_STATS_SQL} from '../worker/daily-peer-stats.mjs';
import {INSIGHTS_SQL} from '../worker/draft-run-insights.mjs';
import {observeDecisionForRequest} from '../worker/decision-measurements.mjs';
import {handleAdmin} from '../worker/measurement-admin.mjs';
import {standardGameResultSql} from '../worker/custom-practice-stats.mjs';

const pool=fixturePool(),client=await pool.connect();
const q=(sql,params=[])=>client.query(sql,params);
const uuid=()=>crypto.randomUUID();
const fields=['custom_practice_started','custom_practice_completed','custom_practice_players'];
const withoutUsage=rows=>rows.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>!fields.includes(key))));
const sorted=rows=>rows.map(row=>JSON.stringify(row)).sort();
try {
 await q('BEGIN');
 const today=(await q("SELECT (now() AT TIME ZONE 'America/Los_Angeles')::date::text AS day")).rows[0].day;
 const source=(await q("SELECT * FROM draft_run_sessions WHERE day IS NOT NULL AND jsonb_array_length(puzzle_ids)=8 AND jsonb_array_length(answers)=8 AND practice_filters IS NULL ORDER BY created_at DESC LIMIT 1")).rows[0];
 assert.ok(source,'Requires the completed local client contract fixture');
 const [owner,other,qa]=[uuid(),uuid(),uuid()];
 for(const id of [owner,other,qa])await q("INSERT INTO players(id,display_name) VALUES($1::uuid,'Isolation fixture')",[id]);
 const first=source.puzzle_ids[0],answer=source.answers[0];
 const selected=answer.selectedId,trophy=answer.historicalId;
 assert.ok(first&&selected&&trophy);
 const add=async(player,{custom=false,start=0,finish=0,complete=true,day=false,qa=false}={})=>{
  const id=uuid();
  await q("INSERT INTO draft_run_sessions(id,player_id,day,seed,corpus_version,scoring_version,puzzle_ids,seen_sources,answers,environment,difficulty_version,selection_version,created_at,updated_at,score,completion_accepted_at,measurement_qa,practice_filters) SELECT $1::uuid,$2::uuid,CASE WHEN $8::boolean THEN $4::date+$5::int END,$1::text,corpus_version,scoring_version,puzzle_ids,'[]'::jsonb,CASE WHEN $7::boolean THEN answers ELSE '[]'::jsonb END,'mixed',difficulty_version,CASE WHEN $9::boolean THEN 'filtered-eight-pick-v1' ELSE 'eight-pick-v4' END,(($4::date+$5::int)::timestamp+interval '10 hours') AT TIME ZONE 'America/Los_Angeles',(($4::date+$5::int)::timestamp+interval '10 hours') AT TIME ZONE 'America/Los_Angeles',CASE WHEN $7::boolean THEN 80 END,CASE WHEN $7::boolean THEN (($4::date+$6::int)::timestamp+interval '11 hours') AT TIME ZONE 'America/Los_Angeles' END,$10::boolean,CASE WHEN $9::boolean THEN '{\"difficulty\":[\"hard\"]}'::jsonb END FROM draft_run_sessions WHERE id=$3::uuid",[id,player,source.id,today,start,finish,complete,day,custom,qa]);
  return id;
 };
 const observe=async(id,offset,match)=>q("INSERT INTO draft_run_decision_observations(session_id,revision,round,puzzle_id,observed,outcome,first_seen_at,last_seen_at,answered_at,selected_id,score,trophy_match) VALUES($1::uuid,0,1,$2,true,'pick',(($3::date+$4::int)::timestamp+interval '10 hours') AT TIME ZONE 'America/Los_Angeles',(($3::date+$4::int)::timestamp+interval '10 hours') AT TIME ZONE 'America/Los_Angeles',(($3::date+$4::int)::timestamp+interval '10 hours') AT TIME ZONE 'America/Los_Angeles',$5,$6::int,$7::boolean)",[id,first,today,offset,selected,match?100:0,match]);
 const result=async(id,player,score)=>q("INSERT INTO game_results(player_id,set_id,mode,score,grade,seed,is_daily,client_result_id) VALUES($1::uuid,'mixed','draft_run',$2::int,'B',$3,false,$4)",[player,score,id,'draft-run:'+id]);
 const userId=uuid();
 await q('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,false)',[userId,'Isolation fixture','isolation-'+userId+'@example.invalid']);
 await q('INSERT INTO account_links(auth_user_id,player_id) VALUES($1::uuid,$2::uuid)',[userId,owner]);
 const normal=await add(owner,{day:true});await observe(normal,0,true);await result(normal,owner,80);
 await q("INSERT INTO analytics_events(player_id,event_name,event_props) VALUES($1::uuid,'page_view','{}'::jsonb)",[owner]);
 // Execute the actual measurement endpoints, with only the authorization
 // lookup stubbed. All metric SQL runs on the same rollback-only fixture.
 const auth=uuid();
 const adminQuery=async(sql,params=[])=>{
  if(sql.includes('FROM neon_auth.session s JOIN'))return {rows:[{user_id:auth}]};
  if(sql.includes('SELECT role FROM pack1_admins'))return {rows:[{role:'owner'}]};
  return q(sql,params);
 };
 const report=path=>handleAdmin(new Request('https://fixture.invalid'+path,{headers:{'x-pack1-auth-session':'fixture-admin-session'}}),adminQuery,async()=>({}));
 const range='?from='+today+'&to='+today+'&corpus=all';
 const reports=async()=>{
  const core=await report('/v1/admin/measurements'+range),review=await report('/v1/admin/measurements/reviews'+range);
  const habits=await report('/v1/admin/measurements/habits'+range);
  return {summary:core.summary,coverage:core.coverage,groups:core.groups,share_funnel:core.share_funnel,reviews:review.reviews,habit_metrics:habits.habit_metrics};
 };
 const queries=[
  [dashboard.ADMIN_QUALITY_SQL,[source.corpus_version]],
  [dashboard.ADMIN_PLATFORM_SQL,[today,today,'all']],
  [dashboard.ADMIN_PLATFORM_DETAILS_SQL,[today,today,'all']],
  [dashboard.ADMIN_PLATFORM_TRENDS_SQL,[today,today,'all']],
  [dashboard.ADMIN_ATTRIBUTION_COVERAGE_SQL,[]],
  [dashboard.ADMIN_PLATFORM_COHORT_SQL,[today,today,today]],
  [dashboard.ADMIN_NATIVE_ADOPTION_SQL,[today,today,today]],
  [dashboard.ADMIN_CAMPAIGN_SQL,[today,today]],
  [PLAY_ACTIVITY_SQL,[today,today]],
  [DAILY_PEER_STATS_SQL,[today,'mixed',first,0,selected,trophy]],
  [INSIGHTS_SQL,[owner]],
 ];
 const baseline=[];for(const [sql,params] of queries)baseline.push(sorted((await q(sql,params)).rows));
 const trendsBefore=(await q(dashboard.ADMIN_TRENDS_SQL,[today])).rows;
 const beforeReport=await reports();
 const userBefore=await report('/v1/admin/users/'+userId);
 assert.equal(userBefore.user.banned,false,'New fixture accounts are not banned');
 assert.equal(userBefore.user.ban_reason,null);
 assert.equal(userBefore.user.ban_expires,null);
 assert.equal(userBefore.stats.runs,1);
 assert.equal(userBefore.stats.completed_runs,1);
 const normalFacts=await q("SELECT first_encounter FROM draft_run_source_measurements WHERE session_id=$1::uuid",[normal]);
 assert.equal(normalFacts.rows[0].first_encounter,true);
 // Prior Custom Practice must not steal the normal player's first encounter.
 const prior=await add(owner,{custom:true,start:-8,finish:0});await observe(prior,-8,false);await result(prior,owner,0);
 const custom=await add(owner,{custom:true});await observe(custom,0,false);await result(custom,owner,0);
 const unfinished=await add(other,{custom:true,complete:false});
 const qaRun=await add(qa,{custom:true,qa:true});await observe(qaRun,0,false);
 // Deliberately retain a legacy observation on a malformed marked Daily to
 // exercise the explicit exclusion rather than relying on day=NULL alone.
 const markedDaily=await add(other,{custom:true,day:true,start:-9,finish:-9});
 await observe(markedDaily,-9,false);
 assert.deepEqual(await observeDecisionForRequest(q,unfinished,other,{revision:0,puzzleId:first,viewId:uuid()}),{ok:true});
 await assert.rejects(observeDecisionForRequest(q,unfinished,other,{revision:1,puzzleId:first,viewId:uuid()}),e=>e.status===409);
 assert.equal(Number((await q('SELECT count(*) n FROM draft_run_decision_observations WHERE session_id=$1::uuid',[unfinished])).rows[0].n),0);
 assert.equal(Number((await q('SELECT count(*) n FROM draft_run_resume_observations WHERE session_id=$1::uuid',[unfinished])).rows[0].n),0);
 for(const [i,[sql,params]] of queries.entries())assert.deepEqual(sorted((await q(sql,params)).rows),baseline[i],'Existing statistic changed: query '+i);
 assert.deepEqual(await reports(),beforeReport,'Core, reviews, and habits must not include custom observations or history');
 const userAfter=await report('/v1/admin/users/'+userId);
 assert.deepEqual(userAfter.stats,userBefore.stats,'Admin user performance summary unchanged');
 assert.ok(userAfter.recent_runs.some(row=>row.run_type==='Custom Practice'),'Individual admin run history remains readable and labeled');
 const directory=await report('/v1/admin/users?activity=0&search='+encodeURIComponent('isolation-'+userId));
 assert.equal(directory.users.length,1);
 assert.equal(directory.users[0].runs,1);
 assert.equal(directory.users[0].completed_runs,1);
 const trendAfter=(await q(dashboard.ADMIN_TRENDS_SQL,[today])).rows;
 assert.deepEqual(withoutUsage(trendAfter),withoutUsage(trendsBefore),'Normal trend counts remain exactly unchanged');
 const delta=(kind,label)=>fields.map(key=>Number(trendAfter.find(x=>x.kind===kind&&x.label===label)[key])-Number(trendsBefore.find(x=>x.kind===kind&&x.label===label)[key]));
 assert.deepEqual(delta('week','current'),[2,2,2],'Two starts, two actual completions, two unique players; QA excluded');
 assert.deepEqual(delta('week','previous'),[2,1,2],'Cross-window completion not attributed to its creation day');
 assert.deepEqual(delta('day',today),[2,2,2],'Daily usage is independently deduplicated');
 const view=(await q("SELECT session_id::text,first_encounter FROM draft_run_source_measurements WHERE session_id=ANY($1::uuid[]) ORDER BY session_id",[[normal,prior,custom,qaRun,markedDaily]])).rows;
 assert.deepEqual(view,[{session_id:normal,first_encounter:true}]);
 const standard=(await q("SELECT count(*)::int games,avg(score)::int average FROM game_results g WHERE player_id=$1::uuid AND "+standardGameResultSql('g'),[owner])).rows[0];
 assert.deepEqual(standard,{games:1,average:80});
 assert.equal(Number((await q('SELECT count(*) n FROM game_results WHERE player_id=$1::uuid',[owner])).rows[0].n),3,'All saved results remain in owner history');
 assert.equal(Number((await q('SELECT games FROM analytics_player_career_funnel WHERE player_id=$1::uuid',[owner])).rows[0].games),1);
 // Directly prove the Daily peer guard on a marked session in the same
 // date/format/puzzle/round, despite that impossible-in-normal-use state.
 await q('UPDATE draft_run_sessions SET day=$2::date WHERE id=$1::uuid',[markedDaily,today]);
 assert.deepEqual(sorted((await q(DAILY_PEER_STATS_SQL,[today,'mixed',first,0,selected,trophy])).rows),baseline[9]);
 console.log('Custom Practice: real PostgreSQL statistics, first encounters, mixed history, and daily/weekly usage passed.');
} finally {
 await q('ROLLBACK');client.release();await pool.end();
}
