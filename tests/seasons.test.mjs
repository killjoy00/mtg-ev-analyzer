import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {currentSeasonForPlayer,pastRankingsForPlayer,normalizeLeaderboardPeriod,resolveCurrentSeason,DRAFT_RUN_LEADERBOARD_ENVIRONMENTS} from '../worker/draft-run-season.mjs';

const [migration,hardeningMigration,seasonModule,backend,client,legacyWorker,legacyCore,growth,myPack,migrationWorkflow,hardeningWorkflow,releaseSmoke]=await Promise.all([
  readFile(new URL('../migrations/0037_pack_one_seasons.sql',import.meta.url),'utf8'),
  readFile(new URL('../migrations/0038_pack_one_season_hardening.sql',import.meta.url),'utf8'),
  readFile(new URL('../worker/draft-run-season.mjs',import.meta.url),'utf8'),
  readFile(new URL('../worker/draft-run-function.mjs',import.meta.url),'utf8'),
  readFile(new URL('../draft-run-product.mjs',import.meta.url),'utf8'),
  readFile(new URL('../worker/index.js',import.meta.url),'utf8'),
  readFile(new URL('../worker/core.mjs',import.meta.url),'utf8'),
  readFile(new URL('../worker/growth-function.js',import.meta.url),'utf8'),
  readFile(new URL('../my-pack-one.mjs',import.meta.url),'utf8'),
  readFile(new URL('../.github/workflows/pack-one-season-migration.yml',import.meta.url),'utf8'),
  readFile(new URL('../.github/workflows/pack-one-season-hardening-migration.yml',import.meta.url),'utf8'),
  readFile(new URL('./release-functions-smoke.mjs',import.meta.url),'utf8'),
]);

test('current leaderboard canonicalizes old month clients to season',()=>{
  assert.equal(normalizeLeaderboardPeriod('month'),'season');
  assert.equal(normalizeLeaderboardPeriod('season'),'season');
  assert.equal(normalizeLeaderboardPeriod('all'),'season','the retired all-time board resolves to the season');
  assert.match(backend,/normalizeLeaderboardPeriod/);
  assert.match(backend,/\['daily','week','season'\]\.includes\(period\)/);
  assert.match(client,/value==='month'\|\|value==='all'\?'season':value/);
  assert.doesNotMatch(client,/All time/);
  assert.match(client,/This season/);
  assert.doesNotMatch(client,/This month/);
});

test('retired leaderboard handlers are absent while date helpers remain',()=>{
  assert.match(legacyWorker,/isRetiredLegacyRoute/);
  assert.doesNotMatch(legacyWorker,/handleLeaderboard|FROM scores/);
  assert.match(legacyCore,/monthly/);
  assert.doesNotMatch(legacyWorker,/draft_run_seasons/);
  assert.doesNotMatch(legacyCore,/draft_run_seasons/);
});

test('season storage is durable, monotonic and serialized',()=>{
  assert.match(migration,/CREATE TABLE IF NOT EXISTS draft_run_seasons/);
  assert.match(migration,/set_name text NOT NULL/);
  assert.match(migration,/set_release_date date NOT NULL/);
  assert.match(migration,/CREATE UNIQUE INDEX IF NOT EXISTS draft_run_seasons_current_uq/);
  assert.match(migration,/pg_advisory_xact_lock/);
  assert.match(migration,/policy\.release_date <= current_season\.set_release_date/);
  assert.match(migration,/WHERE set_id=candidate_set/);
  assert.doesNotMatch(migration,/REFERENCES draft_run_environment_policy/);
  assert.match(hardeningMigration,/CREATE TABLE IF NOT EXISTS draft_run_season_reconciliation_state/);
  assert.match(hardeningMigration,/last_reconciled_day date/);
  assert.match(hardeningMigration,/day::date > reconciled_through/);
  assert.match(hardeningMigration,/SET last_reconciled_day=scheduled\.day/);
});

test('current season resolution ensures Latest Set Daily before reconciliation',async()=>{
  const calls=[];
  const query=async sql=>{calls.push('reconcile');assert.match(sql,/pack1_reconcile_draft_run_seasons/);return {rows:[{id:'hob',set_id:'hob',set_name:'The Hobbit',set_release_date:'2026-08-14',start_date:'2026-09-10',end_date:null,established_by_day:'2026-09-19'}]};};
  const season=await resolveCurrentSeason(query,{today:'2026-09-23',ensureSchedule:async(_q,day,environment)=>{calls.push('ensure');assert.equal(day,'2026-09-23');assert.equal(environment,'latest');}});
  assert.deepEqual(calls,['ensure','reconcile']);
  assert.equal(season.name,'The Hobbit');
  assert.equal(season.start_date,'2026-09-10');
});

test('season reads are side-effect free unless the Draft Run caller explicitly supplies the Daily writer',async()=>{
  const calls=[];
  const query=async sql=>{calls.push('reconcile');assert.match(sql,/pack1_reconcile_draft_run_seasons/);return {rows:[]};};
  assert.equal(await resolveCurrentSeason(query,{today:'2026-09-23'}),null);
  assert.deepEqual(calls,['reconcile']);
  assert.doesNotMatch(seasonModule,/draft-run-daily/);
  assert.match(backend,/resolveCurrentSeason\(query,\{today,ensureSchedule:ensureDailyScheduleForQuery\}\)/);
});

test('expected Latest Set unavailability retains persisted season, unexpected failures surface',async()=>{
  const row={id:'hob',set_id:'hob',set_name:'The Hobbit',set_release_date:'2026-08-14',start_date:'2026-09-10',end_date:null,established_by_day:'2026-09-19'};
  const query=async()=>({rows:[row]});
  const season=await resolveCurrentSeason(query,{today:'2026-09-23',ensureSchedule:async()=>{throw Object.assign(new Error('unavailable'),{status:503});}});
  assert.equal(season.id,'hob');
  await assert.rejects(()=>resolveCurrentSeason(query,{ensureSchedule:async()=>{throw Object.assign(new Error('broken'),{status:500});}}),/broken/);
});

test('season standings start all independent environment queries together',async()=>{
  const pending=new Map(),called=[];
  const query=async(sql,params)=>{
    if(sql.includes('pack1_reconcile_draft_run_seasons'))
      return {rows:[{id:'season-1',set_id:'hob',set_name:'The Hobbit',set_release_date:'2026-08-14',start_date:'2026-09-10',end_date:null,established_by_day:'2026-09-19'}]};
    assert.match(sql,/WITH day_scores AS/);
    const environment=params[2];called.push(environment);
    return new Promise(resolve=>pending.set(environment,resolve));
  };
  const run=currentSeasonForPlayer(query,'11111111-1111-4111-8111-111111111111',{today:'2026-11-09'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(called,DRAFT_RUN_LEADERBOARD_ENVIRONMENTS,
    'all three ratings should be in flight before any finishes');
  for(const environment of called)
    pending.get(environment)({rows:[{rank:'3',score:'52.123',average_score:'57',days:'4'}]});
  const season=await run;
  assert.deepEqual(season.standings.map(row=>row.environment),DRAFT_RUN_LEADERBOARD_ENVIRONMENTS);
  assert.deepEqual(season.standings.map(row=>row.rank),[3,3,3]);
  assert.deepEqual(season.standings.map(row=>row.average_score),[57,57,57]);
});

test('profiles and leaderboard use the same current season implementation',()=>{
  assert.match(growth,/currentSeasonForProfile\(playerId\)/);
  assert.match(growth,/profile_current_season_unavailable/);
  assert.match(growth,/return null;/);
  assert.match(myPack,/current_season/);
  assert.match(myPack,/if\(!season\|\|!rows\.length\)return ''/);
  assert.match(myPack,/current-season-title/);
  assert.match(myPack,/esc\(season\.name\)\+' Season<\/h2>/);
  assert.doesNotMatch(myPack,/Season <span>· Current<\/span>/);
  assert.match(myPack,/#'\+num\(row\.rank\)/);
  assert.match(client,/run-board-season/);
  assert.match(client,/Season ·/);
  assert.match(growth,/eventProps\.mode==='draft_run'&&eventProps\.period==='month'/);
  assert.match(growth,/eventProps\.period='season'/);
});


test('season release uses the reviewed exact-revision migration and acceptance path',()=>{
  assert.match(migrationWorkflow,/git merge-base --is-ancestor/);
  assert.match(migrationWorkflow,/migrations\/0037_pack_one_seasons\.sql/);
  assert.match(hardeningWorkflow,/migrations\/0038_pack_one_season_hardening\.sql/);
  assert.match(hardeningWorkflow,/development\) branch=br-twilight-hill-ayffyd2b/);
  assert.match(hardeningWorkflow,/production\) branch=br-orange-feather-ayps8kep/);
  assert.match(migrationWorkflow,/development\) branch=br-twilight-hill-ayffyd2b/);
  assert.match(migrationWorkflow,/production\) branch=br-orange-feather-ayps8kep/);
  assert.match(releaseSmoke,/leaderboard\?period=season/);
  assert.match(releaseSmoke,/\['mixed','powered-cube','latest'\]/);
  assert.match(releaseSmoke,/All three boards must share one season/);
  assert.ok(releaseSmoke.indexOf('await waitForStableMarkers();') < releaseSmoke.indexOf('const seasonBoards=[]'));
});


test('past rankings page uses completed periods, the historical corpus and canonical board rules',async()=>{
  const calls=[];
  const windows=Array.from({length:4},(_,i)=>({start_date:`2026-0${9-i}-01`,end_date:`2026-0${9-i}-28`,name:'Set '+i}));
  const owner='11111111-1111-4111-8111-111111111111';
  const query=async(sql,params)=>{
    calls.push({sql,params});
    if(sql.includes('FROM draft_run_seasons s'))return {rows:windows};
    if(sql.includes('WITH played_weeks'))return {rows:[{start_date:'2026-09-07',end_date:'2026-09-13',name:null}]};
    if(sql.includes('FROM draft_run_schedules'))return {rows:[{environment:'mixed',corpus_version:'historical-corpus'}]};
    assert.match(sql,/WITH day_scores AS/);
    assert.equal(params[3],owner);
    assert.equal(params[4],1);
    assert.equal(params[6],null,'historical corpus uses its own existing lineage policy');
    return {rows:[{rank:'106',score:'84.6',average_score:'91.0',days:'9',player_id:owner,display_name:'Must not be returned'}]};
  };
  const seasons=await pastRankingsForPlayer(query,owner,{today:'2026-10-01',before:'2026-10-01'});
  assert.equal(seasons.rows.length,3);
  assert.equal(seasons.next_before,'2026-07-01');
  assert.equal(seasons.rows[0].standings[0].rank,106);
  assert.deepEqual(seasons.rows[0].standings[1],{environment:'powered-cube',rank:null,unavailable:true});
  assert.doesNotMatch(JSON.stringify(seasons),/player_id|display_name|Must not be returned/);
  assert.match(calls[0].sql,/s.end_date<\$2::date/);
  assert.match(calls[0].sql,/s.start_date<\$3::date/);
  const seasonRank=calls.find(call=>call.sql.includes('WITH day_scores AS'));
  assert.equal(seasonRank.params[7],null);
  assert.equal(seasonRank.params[8],70);
  calls.length=0;
  const weeks=await pastRankingsForPlayer(query,owner,{period:'week',today:'2026-09-16'});
  assert.equal(weeks.rows[0].start_date,'2026-09-07');
  assert.equal(weeks.next_before,null);
  assert.match(calls[0].sql,/challenge_date<date_trunc\('week',\$2::date\)::date/);
  const weekRank=calls.find(call=>call.sql.includes('WITH day_scores AS'));
  assert.equal(weekRank.params[7],3);
  assert.equal(weekRank.params[8],null);
  for(const invalid of [{period:'all'},{before:'2026-02-30'},{before:'tomorrow'},{before:'2027-01-01'}])
    await assert.rejects(()=>pastRankingsForPlayer(query,owner,{...invalid,today:'2026-10-01'}),error=>error.status===400);
});
