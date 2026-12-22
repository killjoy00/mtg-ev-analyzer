// Season integration gate. The first mode runs against the untouched production
// clone before fixture suites mutate it; the second mode runs destructive
// scenarios only at the very end of the disposable CI branch.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {seasonRatingPolicy,conservativeSeasonRating} from '../worker/season-rating.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';

const connection=process.argv[2];
const productionBootstrap=process.argv.includes('--production-bootstrap');
const devFixtures=process.argv.includes('--dev-fixtures');
if(!connection||productionBootstrap===devFixtures)throw new Error('Pass a connection file and exactly one season smoke mode.');
process.env.DATABASE_URL=fs.readFileSync(connection,'utf8').trim();

const {default:growth,query,gameDateKey}=await import('../worker/growth-function.js');
const {default:runApi}=await import('../worker/draft-run-function.mjs');
const {ensureDailySchedule}=await import('../worker/draft-run-daily.mjs');
const {currentSeasonForPlayer,pastRankingsForPlayer,draftRunLeaderboardRows,reconcilePersistedSeasons,resolveCurrentSeason,normalizeSeason}=await import('../worker/draft-run-season.mjs');

const parse=value=>typeof value==='string'?JSON.parse(value):value;
async function board(period,environment='mixed'){
  const response=await runApi.fetch(new Request(`https://packone.pro/v1/leaderboard?period=${period}&environment=${environment}`));
  const data=await response.json();
  assert.equal(response.status,200,JSON.stringify(data));
  return data;
}
async function growthCall(path,body,token,status=200,extra={}) {
  const response=await growth.fetch(new Request('https://packone.pro'+path,{
    method:extra.method||(body===undefined?'GET':'POST'),
    headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...extra.headers},
    body:body===undefined?undefined:JSON.stringify(body),
  }));
  const data=await response.json();
  assert.equal(response.status,status,`${path}: ${JSON.stringify(data)}`);
  return data;
}

if(productionBootstrap){
  const scoreBefore=(await query("SELECT count(*) n,coalesce(sum(score),0)::text score_sum FROM scores WHERE mode='draft_run'")).rows[0];
  const current=await resolveCurrentSeason(query);
  const scoreAfter=(await query("SELECT count(*) n,coalesce(sum(score),0)::text score_sum FROM scores WHERE mode='draft_run'")).rows[0];
  assert.deepEqual(scoreAfter,scoreBefore,'Season bootstrap must not change ranked scores.');
  assert.ok(current,'Production clone must establish a current season.');
  // The resolver returns the latest season. Validate inaugural history from
  // its own row so the bootstrap gate also works after a later set launches.
  const seasons=(await query('SELECT id,set_id,set_name,set_release_date::text,start_date::text,end_date::text,established_by_day::text FROM draft_run_seasons ORDER BY start_date,id')).rows.map(normalizeSeason);
  const season=seasons[0];
  assert.ok(season,'Production clone must retain its inaugural season.');
  assert.deepEqual(current,seasons.at(-1));
  assert.equal(current.end_date,null);
  const earliest=(await query("SELECT min(challenge_date)::text AS ranked_day FROM scores WHERE mode='draft_run' AND set_id IN ('mixed','powered-cube','latest')")).rows[0]?.ranked_day||null;
  const first=(await query("SELECT day::text,daily_featured_sets FROM draft_run_schedules WHERE environment='latest' ORDER BY day LIMIT 1")).rows[0];
  assert.ok(earliest,'Production clone must contain ranked Draft Run history.');
  assert.ok(first,'Production clone must contain a Latest Set schedule after current-state resolution.');
  const firstSet=parse(first.daily_featured_sets)[0];
  const expectedStart=earliest<first.day?earliest:first.day;
  assert.equal(season.start_date,expectedStart);
  assert.equal(firstSet,season.set_id);
  const policy=(await query("SELECT set_id,set_name,release_date::text,regular_run,status FROM draft_run_environment_policy WHERE set_id=$1",[season.set_id])).rows[0];
  const newest=(await query("SELECT set_id FROM draft_run_environment_policy WHERE regular_run=true AND status IN ('Live','Paused') AND release_date<=$1::date ORDER BY release_date DESC,set_id LIMIT 1",[earliest])).rows[0]?.set_id||null;
  assert.ok(policy.regular_run===true||policy.regular_run==='t');
  assert.ok(policy.release_date<=earliest);
  assert.equal(newest,season.set_id);
  assert.equal(season.set_id,'hob');
  assert.equal(season.name,'The Hobbit');
  console.log('PACK_ONE_INAUGURAL_EVIDENCE '+JSON.stringify({season,earliest_ranked_date:earliest,first_latest_schedule_day:first.day,first_latest_set:firstSet,policy,newest_published_regular_set_on_ranked_launch:newest}));
  process.exit(0);
}

// From here on the branch is intentionally disposable and no later backend suite runs.
let source=(await query("SELECT corpus_version,puzzle_ids::text,difficulty_version,selection_version,scoring_version,serving_policy_version FROM draft_run_schedules WHERE environment='latest' ORDER BY day DESC LIMIT 1")).rows[0];
if(!source){
  await ensureDailySchedule(query,gameDateKey(),'latest');
  source=(await query("SELECT corpus_version,puzzle_ids::text,difficulty_version,selection_version,scoring_version,serving_policy_version FROM draft_run_schedules WHERE environment='latest' ORDER BY day DESC LIMIT 1")).rows[0];
}
assert.ok(source,'Need one valid schedule plan for season fixtures.');

// A production-derived disposable branch can now contain actual retained
// season publication receipts. Remove the dependent rows before resetting
// fixture seasons. Never run this path in the production-bootstrap mode.
await query("DELETE FROM patreon_season_runs");
await query("DELETE FROM patreon_midseason_drafts");
await query("DELETE FROM patreon_midseason_plans");
await query("DELETE FROM draft_run_seasons");
await query("DELETE FROM draft_run_schedules WHERE environment='latest'");
await query("UPDATE draft_run_season_reconciliation_state SET last_reconciled_day=NULL WHERE singleton=true");
await query("DELETE FROM scores WHERE mode='draft_run'");
await query("UPDATE draft_run_environment_policy SET status='Paused' WHERE regular_run=true AND status='Live'");

// With no season and no buildable Latest Set Daily, both canonical and old-client
// requests return the explicit HTTP-200 empty state.
let empty=await board('season');
assert.equal(empty.period,'season');assert.equal(empty.season,null);assert.deepEqual(empty.rows,[]);
let oldEmpty=await board('month');
assert.equal(oldEmpty.period,'season');assert.equal(oldEmpty.season,null);assert.deepEqual(oldEmpty.rows,[]);

await query("UPDATE draft_run_environment_policy SET status='Live' WHERE set_id IN ('msh','hob')");
const targetPlayer=crypto.randomUUID(),targetAuth=crypto.randomUUID(),profileKey=crypto.randomBytes(8).toString('hex');
await query('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,false)',[targetAuth,'Season Target',`season-${targetPlayer}@example.invalid`]);
await query('INSERT INTO players(id,display_name,profile_key,profile_public,username_owned) VALUES($1::uuid,$2,$3,true,true)',[targetPlayer,'Season Target',profileKey]);
await query('INSERT INTO account_links(auth_user_id,player_id) VALUES($1::uuid,$2::uuid)',[targetAuth,targetPlayer]);
await query("INSERT INTO scores(player_id,challenge_date,set_id,mode,score,grade,selections_json) VALUES($1::uuid,'2026-07-01','mixed','draft_run',50,'C','[]'::jsonb)",[targetPlayer]);

async function schedule(day,setId){
  await query(`INSERT INTO draft_run_schedules(day,environment,corpus_version,puzzle_ids,difficulty_version,selection_version,daily_featured_sets,scoring_version,serving_policy_version)
    VALUES($1::date,'latest',$2,$3::jsonb,$4,$5,$6::jsonb,$7,$8)`,[day,source.corpus_version,source.puzzle_ids,source.difficulty_version,source.selection_version,JSON.stringify([setId]),source.scoring_version,source.serving_policy_version]);
}

await schedule('2026-07-02','msh');
let season=await reconcilePersistedSeasons(query);
assert.equal(season.set_id,'msh');assert.equal(season.start_date,'2026-07-01');
assert.equal(season.established_by_day,'2026-07-02');

// The schedule is already there (created=false), simulating a successful Daily
// write followed by a failed season write. Later reconciliation repairs it.
await schedule('2026-09-01','hob');
const existing=await ensureDailySchedule(query,'2026-09-01','latest');
assert.equal(existing.created,false);
assert.equal((await query("SELECT set_id FROM draft_run_seasons WHERE end_date IS NULL")).rows[0].set_id,'msh');
season=await reconcilePersistedSeasons(query);
assert.equal(season.set_id,'hob');assert.equal(season.start_date,'2026-09-01');
assert.equal((await query("SELECT end_date::text FROM draft_run_seasons WHERE set_id='msh'")).rows[0].end_date,'2026-08-31');

await schedule('2026-09-02','msh');
await schedule('2026-09-03','hob');
season=await reconcilePersistedSeasons(query);
assert.equal(season.set_id,'hob');
assert.equal(Number((await query("SELECT count(*) n FROM draft_run_seasons")).rows[0].n),2);

// Concurrency from an unreconciled state still yields one open season.
await query("DELETE FROM draft_run_seasons");
await query("UPDATE draft_run_season_reconciliation_state SET last_reconciled_day=NULL WHERE singleton=true");
const concurrent=await Promise.all(Array.from({length:6},()=>reconcilePersistedSeasons(query)));
assert.ok(concurrent.every(row=>row?.set_id==='hob'));
const counts=(await query("SELECT count(*) n,count(*) FILTER(WHERE end_date IS NULL) open FROM draft_run_seasons")).rows[0];
assert.equal(Number(counts.n),2);assert.equal(Number(counts.open),1);
const before=JSON.stringify((await query("SELECT set_id,set_name,set_release_date::text,start_date::text,end_date::text FROM draft_run_seasons ORDER BY start_date")).rows);
await reconcilePersistedSeasons(query);await reconcilePersistedSeasons(query);
assert.equal(JSON.stringify((await query("SELECT set_id,set_name,set_release_date::text,start_date::text,end_date::text FROM draft_run_seasons ORDER BY start_date")).rows),before);

// A fallback set that never owned a season is validated once, then becomes
// settled history. Later mutable-policy damage cannot poison reconciliation.
const fallback=(await query(`SELECT p.set_id,p.set_name,p.release_date::text,p.regular_run
  FROM draft_run_environment_policy p
  WHERE p.regular_run=true
    AND p.set_name IS NOT NULL AND btrim(p.set_name)<>''
    AND p.release_date IS NOT NULL
    AND p.release_date < (SELECT set_release_date FROM draft_run_seasons WHERE end_date IS NULL)
    AND NOT EXISTS(SELECT 1 FROM draft_run_seasons s WHERE s.set_id=p.set_id)
  ORDER BY p.release_date DESC,p.set_id
  LIMIT 1`)).rows[0];
assert.ok(fallback,'Need one older regular set that never owned a season.');
await schedule('2026-09-04',fallback.set_id);
season=await reconcilePersistedSeasons(query);
assert.equal(season.set_id,'hob');
assert.equal((await query("SELECT last_reconciled_day::text reconciled_day FROM draft_run_season_reconciliation_state WHERE singleton=true")).rows[0].reconciled_day,'2026-09-04');
await query("UPDATE draft_run_environment_policy SET set_name=NULL,regular_run=false WHERE set_id=$1",[fallback.set_id]);
await schedule('2026-09-05','hob');
season=await reconcilePersistedSeasons(query);
assert.equal(season.set_id,'hob');
assert.equal((await query("SELECT last_reconciled_day::text reconciled_day FROM draft_run_season_reconciliation_state WHERE singleton=true")).rows[0].reconciled_day,'2026-09-05');

// Profile season enrichment is non-critical. A brand-new invalid schedule still
// makes direct season reconciliation fail, but must not block My Pack One,
// public profiles, or profile privacy/settings changes.
const profileOwner=await growthCall('/v1/session',{displayName:'Season fail-open owner'});
const profileAuth=crypto.randomUUID(),profileAuthToken=crypto.randomUUID()+crypto.randomUUID();
await query('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,false)',[profileAuth,'Season fail-open owner',`season-fail-open-${profileAuth}@example.invalid`]);
await query('INSERT INTO neon_auth.session(token,"userId","expiresAt","updatedAt") VALUES($1,$2::uuid,now()+interval \'1 hour\',now())',[profileAuthToken,profileAuth]);
await query('INSERT INTO account_links(auth_user_id,player_id) VALUES($1::uuid,$2::uuid)',[profileAuth,profileOwner.playerId]);
await schedule('2026-09-06','qa-missing-season-policy');
await assert.rejects(()=>reconcilePersistedSeasons(query),/unvalidated regular set/);
const authHeaders={'x-pack1-auth-session':profileAuthToken};
let failOpenProfile=await growthCall('/v1/profile/me',undefined,profileOwner.token,200,{headers:authHeaders});
assert.equal(failOpenProfile.current_season,null);
failOpenProfile=await growthCall('/v1/profile',{profilePublic:true},profileOwner.token,200,{method:'PATCH',headers:authHeaders});
assert.equal(failOpenProfile.player.profile_public,true);assert.equal(failOpenProfile.current_season,null);
const failOpenPublic=await growthCall('/v1/profile/'+failOpenProfile.player.profile_key,undefined,undefined,200);
assert.equal(failOpenPublic.current_season,null);
failOpenProfile=await growthCall('/v1/profile',{profilePublic:false},profileOwner.token,200,{method:'PATCH',headers:authHeaders});
assert.equal(failOpenProfile.player.profile_public,false);assert.equal(failOpenProfile.current_season,null);
await query("DELETE FROM draft_run_schedules WHERE environment='latest' AND day='2026-09-06'::date");
await query('DELETE FROM neon_auth.session WHERE token=$1',[profileAuthToken]);
await query('DELETE FROM account_links WHERE auth_user_id=$1::uuid',[profileAuth]);
await query('DELETE FROM neon_auth."user" WHERE id=$1::uuid',[profileAuth]);

// Expected unavailability leaves the established current season alone.
season=await resolveCurrentSeason(query,{today:'2026-09-03',ensureSchedule:async()=>{throw Object.assign(new Error('expected'),{status:503});}});
assert.equal(season.set_id,'hob');
await assert.rejects(()=>resolveCurrentSeason(query,{today:'2026-09-03',ensureSchedule:async()=>{throw Object.assign(new Error('unexpected'),{status:500});}}),/unexpected/);

// Seed all three environment standings in the same HOB season.
await query("INSERT INTO scores(player_id,challenge_date,set_id,mode,score,grade,selections_json,details_json) VALUES ($1::uuid,'2026-09-01','mixed','draft_run',10,'F','[]'::jsonb,jsonb_build_object('corpus_version',$2::text)),($1::uuid,'2026-09-01','powered-cube','draft_run',91,'A','[]'::jsonb,jsonb_build_object('corpus_version',$2::text)),($1::uuid,'2026-09-01','latest','draft_run',82,'B','[]'::jsonb,jsonb_build_object('corpus_version',$2::text))",[targetPlayer,DRAFT_RUN_CORPUS_VERSION]);

// More than 100 eligible peers prove profile rank is calculated before the
// public board's LIMIT 100.
const peers=Array.from({length:105},(_,i)=>({id:crypto.randomUUID(),auth_id:crypto.randomUUID(),name:`Season Peer ${String(i).padStart(3,'0')}`,email:`season-peer-${i}-${targetPlayer}@example.invalid`}));
await query('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") SELECT auth_id::uuid,name,email,false FROM jsonb_to_recordset($1::jsonb) AS x(auth_id text,name text,email text)',[JSON.stringify(peers)]);
await query('INSERT INTO players(id,display_name,username_owned) SELECT id::uuid,name,true FROM jsonb_to_recordset($1::jsonb) AS x(id text,name text)',[JSON.stringify(peers)]);
await query('INSERT INTO account_links(auth_user_id,player_id) SELECT auth_id::uuid,id::uuid FROM jsonb_to_recordset($1::jsonb) AS x(id text,auth_id text)',[JSON.stringify(peers)]);
await query("INSERT INTO scores(player_id,challenge_date,set_id,mode,score,grade,selections_json,details_json) SELECT id::uuid,'2026-09-01','mixed','draft_run',20,'F','[]'::jsonb,jsonb_build_object('corpus_version',$2::text) FROM jsonb_to_recordset($1::jsonb) AS x(id text)",[JSON.stringify(peers),DRAFT_RUN_CORPUS_VERSION]);

const profileSeason=await currentSeasonForPlayer(query,targetPlayer,{today:'2026-09-03',ensureSchedule:async()=>({created:false})});
assert.equal(profileSeason.set_id,'hob');
assert.deepEqual(profileSeason.standings.map(row=>row.environment),['mixed','powered-cube','latest']);
for(const {environment,scoring,...standing} of profileSeason.standings) {
  const [boardRow]=await draftRunLeaderboardRows(query,{start:profileSeason.start_date,end:'2026-09-03',
    environment,playerId:targetPlayer,limit:1,ratingPolicy:scoring});
  assert.deepEqual(standing,{rank:boardRow.rank,average:boardRow.score,rating:boardRow.rating,
    average_score:boardRow.average_score,days:boardRow.days});
}
assert.equal(profileSeason.standings.find(row=>row.environment==='mixed').rank,106);
// The first Daily qualifies, and low scores cannot be raised by the baseline.
assert.equal(profileSeason.standings.find(row=>row.environment==='mixed').average,0);
assert.equal(profileSeason.standings.find(row=>row.environment==='mixed').average_score,10);
assert.equal(profileSeason.standings.find(row=>row.environment==='mixed').rating,0);
assert.equal(profileSeason.standings.find(row=>row.environment==='mixed').days,1);

// Completed history uses saved period dates and the recorded Daily corpus.
await query("INSERT INTO scores(player_id,challenge_date,set_id,mode,score,grade,selections_json,details_json) VALUES($1::uuid,'2026-07-02','latest','draft_run',82,'B','[]'::jsonb,jsonb_build_object('corpus_version',$2::text))",[targetPlayer,source.corpus_version]);
const pastSeason=await pastRankingsForPlayer(query,targetPlayer,{today:'2026-09-08'});
assert.equal(pastSeason.rows.length,1);
assert.equal(pastSeason.rows[0].start_date,'2026-07-01');
assert.equal(pastSeason.rows[0].end_date,'2026-08-31');
const expectedPast=(await draftRunLeaderboardRows(query,{start:'2026-07-01',end:'2026-08-31',environment:'latest',playerId:targetPlayer,limit:1,corpusVersion:source.corpus_version,ratingPolicy:seasonRatingPolicy('latest','2026-07-01')}))[0];
assert.equal(pastSeason.rows[0].standings.find(r=>r.environment==='latest').rank,expectedPast.rank);
const pastWeek=await pastRankingsForPlayer(query,targetPlayer,{period:'week',today:'2026-09-08',before:'2026-08-01'});
assert.equal(pastWeek.rows[0].start_date,'2026-06-29');
assert.equal(pastWeek.rows[0].end_date,'2026-07-05');
assert.equal(pastWeek.rows[0].standings.find(r=>r.environment==='latest').score,27.3);
assert.equal(pastWeek.next_before,null);
await query("DELETE FROM scores WHERE player_id=$1::uuid AND challenge_date='2026-07-02' AND set_id='latest'",[targetPlayer]);

const seasonBoards=[];
for(const environment of ['mixed','powered-cube','latest']){
  const data=await board('season',environment);
  assert.equal(data.period,'season');assert.equal(data.season.set_id,'hob');assert.equal(data.start,'2026-09-01');
  seasonBoards.push(data);
}
const oldClient=await board('month','mixed');
assert.equal(oldClient.period,'season');assert.equal(oldClient.season.set_id,'hob');
assert.deepEqual(oldClient.rows,seasonBoards[0].rows);
assert.equal(seasonBoards[0].best_of,null);
assert.equal(seasonBoards[0].scoring.version,'conservative-season-v1');
// The all-time board is retired; old links and installed apps get the season.
const retiredAll=await board('all','mixed');
assert.equal(retiredAll.period,'season');assert.equal(retiredAll.best_of,null);
assert.deepEqual(retiredAll.rows,seasonBoards[0].rows);
assert.equal((await board('week','mixed')).best_of,3);
assert.equal((await board('daily','mixed')).best_of,null);

// Best-of-N: the average of a player's best N days, with unplayed days as 0.
const bestPeer=peers[0].id;
await query("INSERT INTO scores(player_id,challenge_date,set_id,mode,score,grade,selections_json,details_json) SELECT $1::uuid,day::date,'mixed','draft_run',score,'B','[]'::jsonb,jsonb_build_object('corpus_version',$2::text) FROM (VALUES ('2026-09-02',90),('2026-09-03',60),('2026-09-04',30)) x(day,score)",[bestPeer,DRAFT_RUN_CORPUS_VERSION]);
const bestRow=async bestOf=>(await draftRunLeaderboardRows(query,{start:'2026-09-01',end:'2026-09-07',environment:'mixed',playerId:bestPeer,limit:1,bestOf}))[0];
assert.equal((await bestRow(3)).score,60,'best 3 of 20/90/60/30');
assert.equal((await bestRow(3)).days,4);
const ratingPolicy=seasonRatingPolicy('mixed','2026-09-01');
const seasonRow=(await draftRunLeaderboardRows(query,{start:'2026-09-01',end:'2026-09-07',environment:'mixed',playerId:bestPeer,limit:1,ratingPolicy}))[0];
assert.equal(seasonRow.average_score,50);
assert.ok(Math.abs(seasonRow.rating-conservativeSeasonRating({sum:200,days:4},ratingPolicy))<1e-9);
assert.equal(seasonRow.days,4);
assert.equal((await bestRow(null)).score,50,'daily boards keep the plain average');
await query("DELETE FROM scores WHERE player_id=$1::uuid AND challenge_date BETWEEN '2026-09-02' AND '2026-09-04'",[bestPeer]);


// Full precision ranking, one-day eligibility and exact ties use real SQL.
const cubePolicy=seasonRatingPolicy('powered-cube','2026-09-01');
for(const [peer,days,score] of [[peers[1],1,40],[peers[2],30,65],[peers[3],31,65],[peers[4],30,65]]) {
  await query(`INSERT INTO scores(player_id,challenge_date,set_id,mode,score,grade,selections_json,details_json)
    SELECT $1::uuid,'2026-09-01'::date+day,'powered-cube','draft_run',$3,'B','[]'::jsonb,
      jsonb_build_object('corpus_version',$4::text) FROM generate_series(0,$2::int-1) day`,
    [peer.id,days,score,DRAFT_RUN_CORPUS_VERSION]);
}
const cubeRows=async end=>draftRunLeaderboardRows(query,{start:'2026-09-01',end,environment:'powered-cube',ratingPolicy:cubePolicy});
const rated=await cubeRows('2026-10-01');
const low=rated.find(row=>row.player_id===peers[1].id),veteran=rated.find(row=>row.player_id===peers[2].id);
const extra=rated.find(row=>row.player_id===peers[3].id),tie=rated.find(row=>row.player_id===peers[4].id);
assert.equal(low.days,1);
assert.ok(veteran.rank<low.rank);
assert.equal(veteran.score,extra.score,'displayed rounding ties do not collapse ranks');
assert.ok(extra.rank<veteran.rank);
assert.equal(tie.rank,veteran.rank,'exact equal ratings share a rank');
for(const row of rated)assert.ok(Math.abs(row.rating-conservativeSeasonRating({sum:row.average_score*row.days,days:row.days},cubePolicy))<1e-9);
assert.deepEqual(await cubeRows('2026-11-23'),rated,'missing days and a longer window do not change evidence');
const profileCube=(await currentSeasonForPlayer(query,peers[3].id,{today:'2026-10-01'})).standings.find(row=>row.environment==='powered-cube');
assert.equal(profileCube.rank,extra.rank);
assert.equal(profileCube.rating,extra.rating);
assert.equal(profileCube.average_score,extra.average_score);

// A genuinely later persisted release advances B -> C; editing mutable policy
// afterward cannot move the stored season release or reopen B.
const tmtOriginal=(await query("SELECT release_date::text,status,set_name FROM draft_run_environment_policy WHERE set_id='tmt'")).rows[0];
const laterDate=new Date(gameDateKey()+'T12:00:00Z');laterDate.setUTCDate(laterDate.getUTCDate()+1);
const laterDay=laterDate.toISOString().slice(0,10);
await query("UPDATE draft_run_environment_policy SET release_date=$1::date,status='Live' WHERE set_id='tmt'",[laterDay]);
await schedule(laterDay,'tmt');
season=await reconcilePersistedSeasons(query);
assert.equal(season.set_id,'tmt');assert.equal(season.start_date,laterDay);assert.equal(season.set_release_date,laterDay);
assert.equal((await query("SELECT end_date::text FROM draft_run_seasons WHERE set_id='hob'")).rows[0].end_date,gameDateKey());
await query("UPDATE draft_run_environment_policy SET release_date=$1::date,status=$2 WHERE set_id='tmt'",[tmtOriginal.release_date,tmtOriginal.status]);
season=await reconcilePersistedSeasons(query);
assert.equal(season.set_id,'tmt');assert.equal(season.set_release_date,laterDay);

console.log('Pack One season backend smoke passed: no-season 200, month and all aliases, best-of-N standings, inaugural backfill, retry repair, idempotency, concurrency, settled fallback watermarking, profile fail-open, A -> B -> A monotonicity, B -> C advancement, shared windows and profile rank >100.');

// Only the disposable fixture reaches here. An older event crosses a Monday,
// followed immediately by a second run of the same set.
const {flashbackRows,closeFlashbacks}=await import('../worker/draft-run-season.mjs');
const eventId=crypto.randomUUID(),nextId=crypto.randomUUID();
await query(`INSERT INTO public.pack1_flashback_events(id,set_id,short_name,starts_on,ends_on)
 VALUES ($1::uuid,'tla','Avatar','2020-01-07','2020-01-13'),($2::uuid,'tla','Avatar','2020-01-14','2020-01-20')`,[eventId,nextId]);
const contenders=peers.slice(0,3).map(p=>p.id);
await query(`INSERT INTO scores(player_id,challenge_date,set_id,mode,score,grade,selections_json,details_json)
 SELECT player,day::date,'flashback','draft_run',score,'A','[]','{}' FROM (VALUES
  ($1::uuid,'2020-01-07',90),($1::uuid,'2020-01-08',1),($1::uuid,'2020-01-09',80),($1::uuid,'2020-01-13',99),
  ($2::uuid,'2020-01-08',90),($2::uuid,'2020-01-09',80),($2::uuid,'2020-01-13',99),
  ($3::uuid,'2020-01-08',100),($3::uuid,'2020-01-14',93)) x(player,day,score)`,contenders);
const live=await flashbackRows(query,eventId,'2020-01-13');
assert.deepEqual(live.map(r=>[r.rank,r.score,r.days]),[[1,89.7,4],[1,89.7,3],[3,33.3,1]]);
assert.deepEqual((await flashbackRows(query,nextId,'2020-01-14')).map(r=>r.score),[31]);
const history=today=>pastRankingsForPlayer(query,contenders[0],{today,period:'flashback'});
await closeFlashbacks(query,'2020-01-13');
assert.deepEqual((await history('2020-01-13')).rows,[]);
await closeFlashbacks(query,'2020-01-14');
await query("DELETE FROM scores WHERE player_id=$1::uuid AND set_id='flashback'",[contenders[0]]);
await closeFlashbacks(query,'2020-01-14');
assert.deepEqual((await history('2020-01-14')).rows,[{name:'Avatar',start_date:'2020-01-07',end_date:'2020-01-13',
  standings:[{environment:'flashback',rank:1,score:89.7,days:4}]}]);
