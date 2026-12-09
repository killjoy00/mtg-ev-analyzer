import fs from 'node:fs';
import assert from 'node:assert/strict';
import {liveRegularSets} from '../daily-selection.mjs';
if(!process.argv.includes('--dev-fixtures'))throw Error('Use a disposable branch.');
process.env.DATABASE_URL=fs.readFileSync(process.argv[2],'utf8').trim();
process.env.PACK1_CAPACITY_DIAGNOSTICS='1';
const originalFetch=globalThis.fetch;globalThis.fetch=(url,options={})=>originalFetch(url,{...options,signal:AbortSignal.timeout(60000)});
const RealDate=Date,instant=RealDate.parse('2040-01-10T16:00:00Z');
globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[instant]));}static now(){return instant;}};
const growthModule=await import('../worker/growth-function.js');
const {query}=growthModule, growth=growthModule.default;
const {default:api}=await import('../worker/draft-run-function.mjs');
const {DRAFT_RUN_CORPUS_VERSION}=await import('../draft-run.mjs');
const {loadPuzzleMetadata,loadLiveSetMetadata}=await import('../worker/draft-run-selection.mjs');
const tag=crypto.randomUUID().slice(0,8),day='2040-01-10';
const parse=v=>typeof v==='string'?JSON.parse(v):v;
async function callWith(target,path,body,token,auth,status=200){
 // Owner-approved cold Daily timing waiver (#1981, 2026-12-05). Identify
 // first publication before calling the API. Never waive a cached start,
 // Practice, an error response, or time spent outside schedule generation.
 const coldDaily=path==='/v1/runs'&&body?.daily===true&&status===200&&
   !(await query('SELECT 1 FROM draft_run_schedules WHERE day=$1::date AND environment=$2',[day,body.environment||'mixed'])).rows.length;
 const r=await target.fetch(new Request('https://packone.pro'+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...(auth?{'x-pack1-auth-session':auth}:{})},body:body===undefined?undefined:JSON.stringify(body)}));
 const timing=r.headers.get('x-pack1-start-timing');
 if(timing&&path==='/v1/runs') {
   console.log('Draft start timing',timing);
   const measured=JSON.parse(timing);
   const scheduleMs=Number(measured.phases?.daily_schedule);
   if(coldDaily&&r.status===200&&measured.total_ms>=30000&&Number.isFinite(scheduleMs)&&scheduleMs>0&&scheduleMs<=measured.total_ms) {
     assert.ok(measured.total_ms-scheduleMs<30000,`Draft Run non-generation work exceeded 30s SLA: ${timing}`);
     console.warn('Owner-approved cold Daily generation timing waiver (#1981); all functional checks still required.');
   } else {
     assert.ok(measured.total_ms<30000,`Draft Run start exceeded 30s SLA: ${timing}`);
   }
 }
 console.log('Checked',path,r.status);const data=await r.json();assert.equal(r.status,status,JSON.stringify(data));return data;
}
const call=(path,body,token,auth,status=200)=>callWith(api,path,body,token,auth,status);
const callGrowth=(path,body,token,auth,status=200)=>callWith(growth,path,body,token,auth,status);
const guest=await call('/v1/session',{displayName:'QA fixed '+tag});
const before=(await query('SELECT count(*) n FROM draft_run_schedules WHERE day=$1::date',[day])).rows[0].n;
const emptyStatus=await call('/v1/daily-status',undefined,guest.token);
assert.equal(emptyStatus.daily_history.length,0);
const existingLatest=(await query("SELECT 1 FROM draft_run_schedules WHERE day=$1::date AND environment='latest'",[day])).rows[0];
if(!existingLatest)assert.equal(emptyStatus.latest_daily_set_name,null,'no published schedule means no advertised set name');
assert.equal((await query('SELECT count(*) n FROM draft_run_schedules WHERE day=$1::date',[day])).rows[0].n,before);
let run=await call('/v1/runs',{daily:true},guest.token);
const schedule=parse((await query("SELECT puzzle_ids FROM draft_run_schedules WHERE day=$1::date AND environment='mixed'",[day])).rows[0].puzzle_ids);
const rows=(await query('SELECT set_id,source_draft_hash FROM draft_run_verified_puzzles WHERE puzzle_id=ANY($1::text[])',['{'+schedule.join(',')+'}'])).rows;
assert.equal(rows.length,8);assert.equal(new Set(rows.map(p=>p.source_draft_hash)).size,8);
// The schedule's required pool comes from currently Live corpus metadata, not
// a fixed release list. Older sets can be paused without changing this policy.
const live=liveRegularSets(await loadLiveSetMetadata(query,DRAFT_RUN_CORPUS_VERSION),day);
assert.ok(live.length>=4,'The mixed Daily requires at least four Live regular releases.');
const newest=live[0].set_id,previous=new Set(live.slice(1,4).map(s=>s.set_id));
const selectedSets=rows.map(p=>p.set_id);
console.log('Fixed Daily composition',JSON.stringify({newest,previous:[...previous],selected:selectedSets}));
assert.ok(selectedSets.filter(id=>id===newest).length>=2,'The mixed Daily must contain at least two picks from its newest Live set.');
assert.ok(selectedSets.filter(id=>previous.has(id)).length>=4,'The mixed Daily must contain at least four picks from its previous-three Live pool.');
assert.deepEqual(run.rerolls,{set:0,pack:0});
await call(`/v1/runs/${run.id}/reroll`,{revision:run.revision,round:0,puzzleId:run.current.puzzle_id,type:'pack'},guest.token,null,409);
async function finish(s,token,auth){
 while(!s.complete){const p=parse((await query('SELECT payload FROM draft_run_verified_puzzles WHERE puzzle_id=$1',[s.current.puzzle_id])).rows[0].payload);
  s=await call(`/v1/runs/${s.id}/pick`,{revision:s.revision,round:s.round-1,puzzleId:s.current.puzzle_id,cardId:p.historical_pick_id},token,auth);
 }return s;
}
run=await finish(run,guest.token);assert.equal(run.score,100);assert.equal(run.standing,null);
assert.equal((await query('SELECT count(*) n FROM scores WHERE player_id=$1::uuid',[guest.playerId])).rows[0].n,'0');
const guestStatus=await call('/v1/daily-status',undefined,guest.token);
assert.equal(guestStatus.daily_history.length,1);
const guestProfile=await callGrowth('/v1/profile/me',undefined,guest.token);
assert.equal(guestStatus.daily_streak,1);
assert.equal(guestProfile.summary.current_streak,guestStatus.daily_streak,'an unranked Daily counts toward the same streak on home and profile');
assert.equal(guestProfile.daily_history.length,0,'unranked completions do not become leaderboard history');
const shared=await call(`/v1/runs/${run.id}/share`,{},guest.token);assert.equal(shared.daily,true);assert.match(shared.url,/daily=1/);assert.equal(shared.id,undefined);
assert.equal((await query('SELECT count(*) n FROM draft_run_shares WHERE session_id=$1::uuid',[run.id])).rows[0].n,'0');
const owner=await call('/v1/session',{displayName:'QA ranked '+tag});
const authId=crypto.randomUUID(),auth=crypto.randomUUID()+crypto.randomUUID();
await query('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,false)',[authId,'QA fixed account',`qa-fixed-${tag}@example.invalid`]);
await query('INSERT INTO neon_auth.session(token,"userId","expiresAt","updatedAt") VALUES($1,$2::uuid,now()+interval \'1 hour\',now())',[auth,authId]);
// Use the real link path so this ranked fixture also reserves its username.
// Directly inserting account_links no longer creates a public identity.
await callGrowth('/v1/account/link',{},owner.token,auth);
// A Supporter holds no paid capability, so the homepage cannot tell one from a
// free account on capabilities alone and would offer to make them a member.
assert.deepEqual((await call('/v1/daily-status',undefined,guest.token)).membership,{connected:false},'a guest is never connected');
assert.deepEqual((await call('/v1/daily-status',undefined,owner.token,auth)).membership,{connected:false},'an account with no provider link is not connected');
await query("INSERT INTO provider_accounts(auth_user_id,provider,provider_user_id) VALUES($1::uuid,'patreon',$2)",[authId,'qa-provider-'+tag]);
const connectedStatus=await call('/v1/daily-status',undefined,owner.token,auth);
assert.deepEqual(connectedStatus.membership,{connected:true},'a linked provider account reports connected');
assert.deepEqual(connectedStatus.capabilities,['account','unlimited_regular_practice'],'linkage alone grants nothing');
await query("DELETE FROM provider_accounts WHERE auth_user_id=$1::uuid",[authId]);
assert.deepEqual((await call('/v1/daily-status',undefined,owner.token,auth)).membership,{connected:false},'disconnecting is reflected');
await call('/v1/daily-status',undefined,owner.token,null,401);
await call('/v1/runs',{daily:true},owner.token,null,401);
let accountRun=await call('/v1/runs',{daily:true},owner.token,auth);
assert.equal(accountRun.ranked_name,'QA ranked '+tag);
assert.equal(accountRun.current.puzzle_id,schedule[0]);assert.equal(accountRun.leaderboard_eligible,true);
assert.equal((await call('/v1/runs',{daily:true},owner.token,auth)).id,accountRun.id);
accountRun=await finish(accountRun,owner.token,auth);assert.ok(accountRun.standing);
assert.equal((await query('SELECT count(*) n FROM scores WHERE player_id=$1::uuid AND challenge_date=$2::date',[owner.playerId,day])).rows[0].n,'1');
// An explicit validation request also reconciles a second completed fixed
// Daily, even though installed clients still send just one run ID.
const guestLatest=await finish(await call('/v1/runs',{daily:true,environment:'latest'},guest.token),guest.token);
assert.equal(guestLatest.leaderboard_eligible,false);
assert.equal((await query('SELECT count(*) n FROM scores WHERE player_id=$1::uuid',[guest.playerId])).rows[0].n,'0');
// A completed guest Daily can be validated by the explicit sign-in/link action.
const guestAuthId=crypto.randomUUID(),guestAuth=crypto.randomUUID()+crypto.randomUUID();
await query('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,false)',[guestAuthId,'QA late link',`qa-late-${tag}@example.invalid`]);
await query('INSERT INTO neon_auth.session(token,"userId","expiresAt","updatedAt") VALUES($1,$2::uuid,now()+interval \'1 hour\',now())',[guestAuth,guestAuthId]);
const validated=await callGrowth('/v1/account/link',{validateDailyRunId:run.id},guest.token,guestAuth);
assert.equal(validated.validatedDailyScore,true);
await call('/v1/runs',{daily:true},guest.token,null,401);
const lateResume=await call('/v1/runs',{daily:true},guest.token,guestAuth);
assert.equal(lateResume.id,run.id);assert.equal(lateResume.leaderboard_eligible,true);assert.ok(lateResume.standing);
assert.equal((await query('SELECT count(*) n FROM scores WHERE player_id=$1::uuid',[guest.playerId])).rows[0].n,'2');
const recoveredLatest=await call('/v1/runs',{daily:true,environment:'latest'},guest.token,guestAuth);
assert.equal(recoveredLatest.id,guestLatest.id);
assert.equal(recoveredLatest.leaderboard_eligible,true);
assert.ok(recoveredLatest.standing);
assert.equal((await callGrowth('/v1/account/link',{validateDailyRunId:run.id},guest.token,guestAuth)).validatedDailyScore,true,'retry confirms the requested ranked result');
assert.equal((await query('SELECT count(*) n FROM scores WHERE player_id=$1::uuid',[guest.playerId])).rows[0].n,'2','retry cannot duplicate scores');
// A linked player without current account proof cannot use any account gameplay.
await call('/v1/runs',{},owner.token,null,401);
let latest=await call('/v1/runs',{daily:true,environment:'latest'},owner.token,auth);
assert.equal(latest.leaderboard_eligible,true);assert.deepEqual(latest.daily_featured_sets,[newest]);
const expectedLatestName=(await query('SELECT set_name FROM draft_run_environment_policy WHERE set_id=$1',[newest])).rows[0].set_name;
assert.equal((await call('/v1/daily-status',undefined,owner.token,auth)).latest_daily_set_name,expectedLatestName,'home label comes from the persisted latest Daily schedule');
assert.deepEqual(latest.rerolls,{set:0,pack:0});
latest=await finish(latest,owner.token,auth);
assert.ok(latest.answers.every(a=>a.puzzle.set_id===newest));
assert.deepEqual(latest.answers.map(a=>a.puzzle.pick_number),[1,2,3,4,5,6,7,8]);
assert.equal((await call('/v1/runs',{daily:true,environment:'latest'},owner.token,auth)).id,latest.id);
assert.match((await call(`/v1/runs/${latest.id}/share`,{},owner.token,auth)).url,/set=latest/);
assert.ok((await call('/v1/leaderboard?environment=latest')).rows.some(r=>r.display_name==='QA ranked '+tag));
await call('/v1/runs',{environment:'latest'},owner.token,auth,400);
// Newly paused data must not invalidate today's already-published schedule.
await query("UPDATE draft_run_environment_policy SET status='Paused' WHERE set_id=$1",[newest]);
const later=await call('/v1/session',{displayName:'QA fixed later '+tag});
assert.equal((await call('/v1/runs',{daily:true},later.token)).current.puzzle_id,schedule[0]);
await query("UPDATE draft_run_environment_policy SET status='Live' WHERE set_id=$1",[newest]);
// A different corpus revision cannot replace an already-published Daily.
// Replay an actually published retained schedule. A superseded parent is
// intentionally unavailable for new generation after the serving cutover.
const retained=(await query(`SELECT corpus_version,puzzle_ids,selection_version,difficulty_version
 FROM draft_run_schedules WHERE environment='powered-cube' AND corpus_version<>$1
 AND jsonb_array_length(puzzle_ids)=8 ORDER BY day DESC LIMIT 1`,[DRAFT_RUN_CORPUS_VERSION])).rows[0];
assert.ok(retained,'A retained eight-pick Cube schedule is required.');
const retainedVersion=retained.corpus_version,retainedIds=parse(retained.puzzle_ids);
const older=await loadPuzzleMetadata(query,retainedVersion,retainedIds);
assert.equal(older.length,8);assert.ok(older.every(Boolean),'Every retained decision must still resolve');
assert.deepEqual(older.map(p=>p.puzzle_id),retainedIds,'Frozen historical decision order is unchanged');
await query(`INSERT INTO draft_run_schedules(day,environment,corpus_version,puzzle_ids,selection_version,difficulty_version)
 VALUES($1::date,'powered-cube',$3,$2::jsonb,$4,$5) ON CONFLICT DO NOTHING`,
 [day,JSON.stringify(retainedIds),retainedVersion,retained.selection_version,retained.difficulty_version]);
const cube=await call('/v1/runs',{daily:true,environment:'powered-cube'},later.token);
assert.equal(cube.current.puzzle_id,older[0].puzzle_id);
assert.equal((await query('SELECT corpus_version FROM draft_run_sessions WHERE id=$1::uuid',[cube.id])).rows[0].corpus_version,retainedVersion);
// Exercise the all-three handoff with the retained Cube schedule. Sign in to
// an existing account with no Dailies today, using the third run as anchor.
const guestMixed=await finish(await call('/v1/runs',{daily:true},later.token),later.token);
const guestCube=await finish(cube,later.token);
const third=await finish(await call('/v1/runs',{daily:true,environment:'latest'},later.token),later.token);
assert.equal(third.leaderboard_eligible,false);
const target=await call('/v1/session',{displayName:'QA merge target '+tag});
const targetAuthId=crypto.randomUUID(),targetAuth=crypto.randomUUID()+crypto.randomUUID();
await query('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,false)',[targetAuthId,'QA merge account',`qa-merge-${tag}@example.invalid`]);
await query('INSERT INTO neon_auth.session(token,"userId","expiresAt","updatedAt") VALUES($1,$2::uuid,now()+interval \'1 hour\',now())',[targetAuth,targetAuthId]);
await callGrowth('/v1/account/link',{},target.token,targetAuth);
// A different account's run cannot authorize promotion even after the guest
// data has been legitimately merged. No missing ID or foreign ID is consent.
const foreign=await callGrowth('/v1/account/link',{validateDailyRunId:accountRun.id},later.token,targetAuth);
assert.equal(foreign.validatedDailyScore,false);
assert.equal(foreign.merged,true);
assert.equal((await query('SELECT count(*) n FROM scores WHERE player_id=$1::uuid',[target.playerId])).rows[0].n,'0');
const rankedAll=await callGrowth('/v1/account/link',{validateDailyRunId:third.id},target.token,targetAuth);
assert.equal(rankedAll.validatedDailyScore,true);
const expected=new Map([[guestMixed.id,'mixed'],[guestCube.id,'powered-cube'],[third.id,'latest']]);
const recovered=(await query(`SELECT x.set_id,x.score,x.details_json->>'run' run_id,s.leaderboard_eligible,s.daily_account_id::text
  FROM scores x JOIN draft_run_sessions s ON s.id::text=x.details_json->>'run'
  WHERE x.player_id=$1::uuid AND x.challenge_date=$2::date AND x.mode='draft_run' ORDER BY x.set_id`,[target.playerId,day])).rows;
assert.equal(recovered.length,3);
for(const row of recovered){
  assert.equal(row.set_id,expected.get(row.run_id));
  assert.equal(Number(row.score),100);
  // Neon SQL transport may return PostgreSQL booleans as 't'/'f'.
  assert.ok(row.leaderboard_eligible===true||row.leaderboard_eligible==='t');
  assert.equal(row.daily_account_id,targetAuthId);
  const board=await call('/v1/leaderboard?environment='+row.set_id);
  assert.ok(board.rows.some(r=>r.player_id===target.playerId&&r.score===100));
}
assert.equal((await callGrowth('/v1/account/link',{validateDailyRunId:third.id},target.token,targetAuth)).validatedDailyScore,true);
assert.equal((await query('SELECT count(*) n FROM scores WHERE player_id=$1::uuid',[target.playerId])).rows[0].n,'3');
console.log(JSON.stringify({fixedDaily:'passed',allThreeGuestDailiesRecovered:true,anonymousScoresUnranked:true,guestScoreValidatesAfterSignIn:true,accountDailyUnique:true,noRerolls:true,quotas:true,sourceUnique:true,dailyShareDoesNotCreateRun:true,statusAndCorpusChangesPreserveSchedule:true,currentCorpus:DRAFT_RUN_CORPUS_VERSION}));
