import {playerDailyRefreshDates,materializePlayerDaily,prunePlayerDailyCache,verifyPlayerDailies} from '../scripts/packone-materialize-player-daily.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import artifact from '../research/player-calibration-rank-age-env-43-fit.json' with {type:'json'};
import {validatePlayerDailyArtifact,validateServingCalendar,PLAYER_DAILY_SELECTION_VERSION,PLAYER_DAILY_POLICY,PLAYER_DAILY_CALENDAR_SQL,PLAYER_DAILY_SNAPSHOT_SQL,playerDailyBatchParams} from '../worker/player-daily-model.mjs';
import {playerDailyPoolSQL,playerDailyInventoryCountsSQL,RECENT_EASY_ANSWERS} from '../worker/draft-run-selection.mjs';
import {buildDailySchedule,DAILY_SCHEDULE_SELECT,RECENT_DAILY_DECISIONS,playerDailyFallbackReason,playerDailySelectionEnabled} from '../worker/draft-run-daily.mjs';
import {planPlayerDaily} from '../worker/player-daily-shadow.mjs';
import {selectPreparedPlayerDaily,playerDailyReceipt,validatePlayerDailyReceipt} from '../worker/player-daily-live.mjs';
import {inventoryChoiceSQL} from '../scripts/packone-player-difficulty-env-inventory.mjs';
import {isEightPickVersion,DRAFT_RUN_SELECTION_VERSION} from '../draft-run-policy.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
const day='2026-12-06',environment='powered-cube';
const calendarRows=artifact.trainingReleaseDates.map((release_date,i)=>({set_id:'set-'+i,status:'Live',release_date}));
const rows=[...calendarRows,{set_id:'stx',status:'Retired',release_date:null}];
const context=()=>({...validateServingCalendar(rows,day),snapshotId:'144',servingRevision:'362',corpusVersion:DRAFT_RUN_CORPUS_VERSION});
test('artifact identity and historical calendar prefix are immutable; legitimate future releases extend the calendar',()=>{
 const a=validatePlayerDailyArtifact();
 assert.match(a.modelHash,/^[a-f0-9]{64}$/);
 assert.throws(()=>validatePlayerDailyArtifact({...artifact,modelVersion:'other'}),/identity/);
 assert.throws(()=>validatePlayerDailyArtifact({...artifact,featureNames:[...artifact.featureNames].reverse()}),/identity/);
 assert.throws(()=>validatePlayerDailyArtifact({...artifact,trainingReleaseCalendarSha256:'0'.repeat(64)}),/fingerprint/);
 const original=context();
 const future=[...rows,{set_id:'new',status:'Live',release_date:'2026-12-07'}];
 assert.equal(validateServingCalendar(future,day).calendarHash,original.calendarHash);
 const next=validateServingCalendar(future,'2026-12-07');
 assert.notEqual(next.calendarHash,original.calendarHash);
 assert.equal(next.releaseDates.at(-1),'2026-12-07');
 assert.throws(()=>validateServingCalendar(rows.map(r=>r.set_id==='stx'?{...r,status:'Live'}:r),day),/Missing or invalid/);
 assert.throws(()=>validateServingCalendar([...rows,{set_id:'new',status:'Retired',release_date:null}],day),/Missing or invalid/);
 assert.throws(()=>validateServingCalendar(rows.filter(r=>r.set_id!=='set-0'),day),/historical release calendar changed/);
 // A set released after the last trained release but inside the training
 // period (TRK, 2026-11-13) extends the calendar; it is not a historical edit.
 const last=artifact.trainingReleaseDates.at(-1),inside='2026-11-13';
 assert.ok(last<inside&&inside<=artifact.trainingPeriod[1],'fixture date lies inside the training period, after the last trained release');
 const trk=validateServingCalendar([...rows,{set_id:'trk',status:'Candidate',release_date:inside}],day);
 assert.equal(trk.releaseDates.at(-1),inside);
 assert.notEqual(trk.calendarHash,original.calendarHash);
 // Dates up to the last trained release remain frozen: a backdated new set
 // or a moved historical date is still refused.
 assert.throws(()=>validateServingCalendar([...rows,{set_id:'old',status:'Candidate',release_date:'2026-09-20'}],day),/historical release calendar changed/);
 assert.throws(()=>validateServingCalendar(rows.map(r=>r.release_date===last?{...r,release_date:'2026-10-03'}:r),day),/historical release calendar changed/);
});
test('precompute is uncapped, selects exactly one environment, and binds identity to day/revision',()=>{
 const c=context(),sql=inventoryChoiceSQL(c.fit,['powered-cube'],144,null,{latestSet:'set-28',recency:c,materializeEnvironment:environment});
 assert.match(sql,/WHERE envs\.env='powered-cube'/);
 assert.match(sql,/SELECT puzzle_id,round,combined slot,t trophy,CASE WHEN s<t AND s>=t-1e-12 THEN t WHEN s>1 AND s<=1\+1e-12 THEN 1 ELSE s END score FROM labels$/);
 assert.doesNotMatch(sql,/row_number\(\) over\(partition by set_id,pick_number/);
 assert.throws(()=>inventoryChoiceSQL(c.fit,['powered-cube'],144,10,{recency:c,materializeEnvironment:environment}),/uncapped/);
 assert.deepEqual(playerDailyBatchParams(c,environment,'powered-cube').slice(-2),['144','362']);
});
test('cached candidate counts and draws reuse live removal, source and quality gates; Easy history reads actual served slot',()=>{
 const q=playerDailyPoolSQL(DRAFT_RUN_CORPUS_VERSION,'mixed',['12'],{sources:['old'],decisions:['old:3']});
 assert.match(q.where,/draft_run_pick_removals/);
 assert.match(q.where,/corpus_source_exclusions/);
 assert.match(q.where,/trophy_in_main_deck IS TRUE/);
 assert.match(q.where,/trophy_is_land IS FALSE/);
 assert.match(q.where,/source_draft_hash<>ALL/);
 assert.match(q.where,/source_draft_hash\|\|':'\|\|p.pick_number/);
 assert.match(q.from,/draft_run_player_daily_predictions/);
 const counts=playerDailyInventoryCountsSQL(['12'],{sources:['old'],decisions:['old:3']});
 assert.match(counts.from,/draft_run_serving_inventory/);
 assert.match(counts.from,/c\.batch_id=b\.id AND c\.slot<>'out' OFFSET 0/);
 assert.match(counts.from,/i\.snapshot_id=b\.snapshot_id AND i\.puzzle_id=c\.puzzle_id COLLATE "C"/);
 assert.match(counts.from,/i\.set_id=b\.set_id OFFSET 0/);
 assert.match(counts.where,/b\.id=ANY\(\$1::bigint\[\]\)/);
 assert.match(counts.where,/p\.pick_number=c\.round\+CASE/);
 assert.deepEqual(counts.params,['{"12"}','{"old"}','{"old:3"}']);
 assert.match(counts.where,/b.serving_revision=\(SELECT revision/);
 assert.match(counts.where,/source_draft_hash<>ALL/);
 assert.match(counts.where,/source_draft_hash\|\|':'\|\|p.pick_number/);
 assert.match(RECENT_EASY_ANSWERS,/WITH ORDINALITY/);
 assert.match(RECENT_EASY_ANSWERS,/served_slot'='easy'/);
 assert.match(RECENT_EASY_ANSWERS,/ELSE r.band='easy'/);
 assert.ok(isEightPickVersion(PLAYER_DAILY_SELECTION_VERSION));
 assert.notEqual(DRAFT_RUN_SELECTION_VERSION,PLAYER_DAILY_SELECTION_VERSION);
});
const selected=Array.from({length:8},(_,i)=>({puzzle_id:'p'+i,set_id:environment,source_draft_hash:'s'+i,pick_number:i+2,slot:i===2?'hard':'normal',requested_slot:i===2?'hard':'normal',trophy:.45,score:.75}));
const prepared={ctx:context()};
function adapter({rejectRevision=false,oldSchema=false,saved=null}={}){
 const writes=[],reads=[];
 const query=async(sql,params)=>{
  reads.push(sql);
  if(sql===DAILY_SCHEDULE_SELECT)return {rows:saved?[saved]:[]};
  if(sql===RECENT_DAILY_DECISIONS)return {rows:[{source_draft_hash:'old',pick_number:2,recent_source:true}]};
  if(sql.startsWith('INSERT INTO draft_run_schedules')){
   const receipt=params[10]?JSON.parse(params[10]):null;
   writes.push({receipt,selectionVersion:params[5]});
   if(oldSchema&&receipt)throw Object.assign(Error('Missing column'),{pgCode:'42703'});
   if(rejectRevision&&receipt?.strategy==='player')return {rows:[]};
   saved={puzzle_ids:JSON.parse(params[3]),selection_version:params[5]};
   return {rows:[{day}]};
  }
  throw Error('Unexpected adapter SQL: '+sql);
 };
 return {query,writes,reads};
}
const legacy=async(q,v,s,e,{report})=>{report.selectionRule='legacy';return selected.map(r=>({...r,rating:90}));};
test('flag off never reads the model and preserves legacy write shape',async()=>{
 const a=adapter();
 const saved=await buildDailySchedule(a.query,day,environment,{playerEnabled:false,preparePlayer:()=>assert.fail('flag off'),legacySelector:legacy});
 assert.equal(saved.created,true);
 assert.equal(a.writes.length,1);assert.equal(a.writes[0].receipt,null);
 assert.equal(a.writes[0].selectionVersion,DRAFT_RUN_SELECTION_VERSION);
});
test('new Daily applies the same three repeat tiers and atomically records actual round labels',async()=>{
 const a=adapter(),exclusions=[],warnings=[];
 const saved=await buildDailySchedule(a.query,day,environment,{playerEnabled:true,preparePlayer:async()=>prepared,
   selectPlayer:async(q,p,exclude)=>{exclusions.push(exclude);if(exclusions.length<3)throw Object.assign(Error('shortage'),{status:503});return selected;},
   legacySelector:()=>assert.fail('unexpected legacy fallback'),warn:(...x)=>warnings.push(x)});
 assert.equal(saved.schedule.selection_version,PLAYER_DAILY_SELECTION_VERSION);
 assert.deepEqual(exclusions,[{sources:['old'],decisions:['old:2']},{sources:[],decisions:['old:2']},null]);
 const receipt=a.writes[0].receipt;
 assert.equal(receipt.strategy,'player');assert.equal(receipt.repeat_tier,'none');assert.equal(receipt.policy_version,PLAYER_DAILY_POLICY);
 assert.equal(receipt.rounds.length,8);assert.equal(receipt.rounds[2].served_slot,'hard');
 assert.equal(receipt.rounds[2].predicted_trophy,.45);
 assert.equal(warnings.length,1);
});
test('missing cache, exhausted player candidates and stale write all publish legacy with explicit fallback receipt',async()=>{
 for(const mode of ['missing','shortage','stale']){
  const a=adapter({rejectRevision:mode==='stale'}),warn=[];
  const saved=await buildDailySchedule(a.query,day,environment,{playerEnabled:true,
   preparePlayer:async()=>{if(mode==='missing')throw Object.assign(Error('missing'),{status:503,playerDailyReason:'prediction_batch_missing'});return prepared;},
   selectPlayer:async()=>{if(mode==='shortage')throw Object.assign(Error('shortage'),{status:503});return selected;},
   legacySelector:legacy,warn:(...x)=>warn.push(x)});
  assert.equal(saved.schedule.selection_version,DRAFT_RUN_SELECTION_VERSION);
  const receipt=a.writes.at(-1).receipt;
  assert.equal(receipt.strategy,'legacy_fallback');assert.equal(receipt.rounds.length,8);
  assert.ok(receipt.rounds.every(r=>r.predicted_score===null));
  assert.equal(receipt.fallback_reason,{missing:'prediction_batch_missing',shortage:'candidate_shortage',stale:'serving_revision_changed'}[mode]);
  assert.ok(warn.length);
 }
});
test('pre-migration fallback can still write legacy schedule and existing schedule never regenerates',async()=>{
 const a=adapter({oldSchema:true}),warnings=[];
 const got=await buildDailySchedule(a.query,day,environment,{playerEnabled:true,preparePlayer:async()=>{throw Error('schema');},legacySelector:legacy,warn:(...x)=>warnings.push(x)});
 assert.equal(got.created,true);assert.equal(a.writes.at(-1).receipt,null);assert.equal(warnings.length,2);
 const b=adapter({saved:got.schedule});
 assert.equal((await buildDailySchedule(b.query,day,environment,{playerEnabled:true,preparePlayer:()=>assert.fail('already served'),legacySelector:()=>assert.fail('already served')})).created,false);
 assert.equal(b.writes.length,0);
});
test('cached live picker uses eight deterministic round draws and correct environment windows',async()=>{
 const c=context(),metadata=calendarRows.slice(-4).map(r=>({...r,regular_run:true,set_name:r.set_id}));
 for(const env of ['mixed','latest','powered-cube']){
  const plan=planPlayerDaily({metadata,day,environment:env,seed:'fixture:'+env}),cube=env==='powered-cube';
  const p={ctx:c,input:{day,corpusVersion:c.corpusVersion,difficultyVersion:'gameplay-risk-v1',servingPolicyVersion:'trophy-findability-12-v1'},plan,batches:['1']};
  const run=async({ineligible=false,developmentD24=false,prefetchFails=false,ineligibleAlternatives=false}={})=>{
   const seen=[],chosen=[],alternatives=[];
   const query=async(sql,params)=>{
    if(sql===PLAYER_DAILY_CALENDAR_SQL)return {rows};
    if(sql===PLAYER_DAILY_SNAPSHOT_SQL)return {rows:[{snapshot_id:'144',serving_revision:'362'}]};
    if(sql===RECENT_EASY_ANSWERS)return {rows:[{set_id:'set-28',trophy_card_id:'old'}]};
    if(sql.includes('GROUP BY p.set_id,p.pick_number,c.slot'))return {rows:[...new Set(plan.sets)].flatMap(set_id=>Array.from({length:8},(_,i)=>i+1+Number(cube)).flatMap(pick_number=>['easy','normal','split','hard'].map(slot=>({set_id,pick_number,slot,n:3}))))};
    if(sql.startsWith('WITH available AS MATERIALIZED')){
     const m=sql.match(/AND p\.set_id=\$(\d+) AND p\.pick_number=\$(\d+)::int/),k=sql.match(/array_position\(\$(\d+)::text\[\],p.slot\)/);
     assert.match(sql,/round_candidates AS MATERIALIZED/);
     assert.match(sql,/c.batch_id=b.id AND c.round=/);
     assert.match(sql,/i.puzzle_id=c.puzzle_id COLLATE "C"/);
     assert.match(sql,/r.puzzle_id=p.puzzle_id COLLATE "default"/);
     assert.match(sql,/f.puzzle_id=p.puzzle_id COLLATE "default"/);
     assert.ok(m&&k);const set_id=params[Number(m[1])-1],pick_number=Number(params[Number(m[2])-1]),slot=JSON.parse('['+params[Number(k[1])-1].slice(1,-1)+']')[0];
     seen.push({set_id,pick_number,slot});
     const row={puzzle_id:set_id+':'+pick_number,source_draft_hash:set_id+':'+pick_number,set_id,pick_number,slot,trophy:.45,score:.75,trophy_card_id:'card'+pick_number};
     chosen.push(row);return {rows:[row]};
    }
    if(sql.startsWith('WITH d24_targets AS MATERIALIZED')){
     assert.ok(developmentD24);
     assert.match(sql,/LIMIT 32/);
     assert.match(sql,/serving_revision=/);
     if(prefetchFails)throw Error('Unavailable prefetch');
     alternatives.push(...chosen.map((row,i)=>({...row,round:i+1,puzzle_id:row.puzzle_id+'-alternate',
      source_draft_hash:row.source_draft_hash+'-alternate',clear_easy:false,trophy:.50,score:.79})));
     return {rows:alternatives};
    }
    if(sql.startsWith('WITH chosen AS MATERIALIZED')){
     assert.match(sql,/draft_run_pick_removals/);assert.match(sql,/corpus_source_exclusions/);assert.match(sql,/p.puzzle_id=z.puzzle_id OFFSET 0/);
     const ids=JSON.parse('['+params.at(-1).slice(1,-1)+']');
     const rows=[...chosen,...(ineligibleAlternatives?[]:alternatives)].filter(row=>ids.includes(row.puzzle_id));
     return {rows:ineligible?rows.slice(0,7):rows};
    }
    throw Error('Unexpected cached query');
   };
   const out=await selectPreparedPlayerDaily(query,p,{sources:['old'],decisions:['old:2']},{developmentD24});
   assert.equal(seen.length,8);assert.equal(new Set(out.map(r=>r.source_draft_hash)).size,8);
   return playerDailyReceipt(p,out,'decision_and_source');
  };
  const a=await run(),b=await run();assert.deepEqual(a,b);
  await assert.rejects(run({ineligible:true}),error=>error.playerDailyReason==='cached_choice_ineligible');
  const optimized=await run({developmentD24:true});
  assert.equal(optimized.d24.prefetched,8);
  assert.ok(optimized.d24.evaluations<=24);
  assert.ok(optimized.d24.after.balance<=optimized.d24.before.balance);
  assert.deepEqual(optimized.rounds.map(r=>r.served_slot),a.rounds.map(r=>r.served_slot));
  assert.deepEqual(await run({developmentD24:true}),optimized);
  const guarded=await run({developmentD24:true,prefetchFails:true});
  assert.equal(guarded.d24.skipped,'prefetch_unavailable');
  assert.deepEqual(guarded.rounds,a.rounds);
  assert.ok(optimized.d24.accepted>0);
  const recovered=await run({developmentD24:true,ineligibleAlternatives:true});
  assert.equal(recovered.d24.skipped,'optimized_ineligible');
  assert.deepEqual(recovered.rounds,a.rounds);
  await assert.rejects(run({developmentD24:true,ineligible:true}),error=>error.playerDailyReason==='cached_choice_ineligible');
  assert.equal(a.rounds.filter(r=>r.served_slot==='easy').length,2);
  assert.equal(a.rounds.filter(r=>r.served_slot==='hard').length,1);
  assert.ok(a.rounds.every(r=>!r.slot_fallback));
 }
});

test('receipt rejects reordered or duplicate puzzle identities and operational faults have distinct codes',()=>{
 const receipt=playerDailyReceipt(prepared,selected,'decision_and_source'),ids=selected.map(r=>r.puzzle_id);
 assert.equal(validatePlayerDailyReceipt(receipt,ids),receipt);
 assert.throws(()=>validatePlayerDailyReceipt(receipt,[...ids].reverse()),/ordering or identity/);
 assert.throws(()=>validatePlayerDailyReceipt({...receipt,rounds:receipt.rounds.map((r,i)=>i===1?{...r,round:1}:r)},ids),/ordering or identity/);
 assert.equal(playerDailyFallbackReason({pgCode:'42501'}),'database_permission');
 assert.equal(playerDailyFallbackReason({pgCode:'57014'}),'database_timeout');
 assert.equal(playerDailyFallbackReason({playerDailyReason:'serving_inputs_changed'}),'serving_inputs_changed');
});

test('refresh targets Pacific current/next day across DST, and skips already published dates',async()=>{
 for(const [instant,expected] of [
  ['2026-03-08T07:59:59Z',['2026-03-07','2026-03-08']],
  ['2026-03-08T08:00:00Z',['2026-03-08','2026-03-09']],
  ['2026-11-01T06:59:59Z',['2026-10-31','2026-11-01']],
  ['2026-11-01T07:00:00Z',['2026-11-01','2026-11-02']],
  ['2026-12-07T07:59:59Z',['2026-12-06','2026-12-07']],
  ['2026-12-07T08:00:00Z',['2026-12-07','2026-12-08']]
 ])assert.deepEqual(playerDailyRefreshDates(new Date(instant)),expected);
 const client={query:async(sql,params)=>{
  assert.equal(sql,'SELECT environment FROM draft_run_schedules WHERE day=$1::date');
  assert.deepEqual(params,['2026-12-07']);
  return {rows:['mixed','latest','powered-cube'].map(environment=>({environment}))};
 }};
 assert.deepEqual(await materializePlayerDaily(client,'2026-12-07',{skipPublished:true}),{day:'2026-12-07',results:[],skippedPublished:true});
});
test('retention deletes only derived expired monthly batches and keeps the current revision',async()=>{
 const client={query:async(sql,params)=>{
  assert.match(sql,/DELETE FROM draft_run_player_daily_batches/);
  // Batches are keyed by month: drop months before the one two days ago.
  assert.match(sql,/b\.day<date_trunc\('month',\$1::date-2\)::date/);
  assert.match(sql,/b\.day>=date_trunc\('month',\$1::date\)::date/);
  assert.match(sql,/b.serving_revision<>/);
  assert.doesNotMatch(sql,/draft_run_schedules/);
  assert.deepEqual(params,['2026-12-07']);return {rowCount:3};
 }};
 assert.deepEqual(await prunePlayerDailyCache(client,'2026-12-07'),{prunedBatches:3});
});
test('future release changes Latest plan on its serving day, not before',()=>{
 const metadata=calendarRows.slice(-4).map(r=>({...r,regular_run:true,set_name:r.set_id}));
 metadata.push({set_id:'future-fixture',release_date:'2026-12-07',status:'Live',regular_run:true,set_name:'Future'});
 const before=planPlayerDaily({metadata,day:'2026-12-06',environment:'latest',seed:'transition-before'});
 const after=planPlayerDaily({metadata,day:'2026-12-07',environment:'latest',seed:'transition-after'});
 assert.ok(before.sets.every(s=>s!=='future-fixture'));
 assert.ok(after.sets.every(s=>s==='future-fixture'));
});

test('effective deployed environment controls activation and rollback without an injected flag',async()=>{
 const original=process.env.PACK1_PLAYER_DAILY_SELECTION;
 try{
  for(const value of [undefined,'','off','true','1','ON','on','off']){
   if(value===undefined)delete process.env.PACK1_PLAYER_DAILY_SELECTION;
   else process.env.PACK1_PLAYER_DAILY_SELECTION=value;
   const active=value==='on';
   assert.equal(playerDailySelectionEnabled(),active);
   const a=adapter();
   const got=await buildDailySchedule(a.query,day,environment,{
    preparePlayer:async()=>{assert.ok(active,'Only exact on may prepare');return prepared;},
    selectPlayer:async()=>selected,
    legacySelector:async(...args)=>{assert.ok(!active,'Exact on must use player selection');return legacy(...args);}
   });
   assert.equal(got.schedule.selection_version,active?PLAYER_DAILY_SELECTION_VERSION:DRAFT_RUN_SELECTION_VERSION);
   assert.equal(a.writes[0].receipt?.strategy??null,active?'player':null);
  }
  const b=adapter({saved:{puzzle_ids:selected.map(r=>r.puzzle_id),selection_version:PLAYER_DAILY_SELECTION_VERSION}});
  assert.equal((await buildDailySchedule(b.query,day,environment,{preparePlayer:()=>assert.fail('immutable'),legacySelector:()=>assert.fail('immutable')})).created,false);
  assert.equal(b.writes.length,0);
 }finally{
  if(original===undefined)delete process.env.PACK1_PLAYER_DAILY_SELECTION;
  else process.env.PACK1_PLAYER_DAILY_SELECTION=original;
 }
});

test('release cache verification uses a read-only transaction, skips published dates and rolls back on missing inputs',async()=>{
 const calls=[];
 const published={query:async(sql,params)=>{
  calls.push(sql);
  if(sql==='SELECT environment FROM draft_run_schedules WHERE day=$1::date')return {rows:['mixed','latest','powered-cube'].map(environment=>({environment}))};
  assert.ok(['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY','COMMIT'].includes(sql));
  return {rows:[]};
 }};
 const verified=await verifyPlayerDailies(published,new Date('2026-12-07T01:00:00Z'));
 assert.equal(verified.verified,true);
 assert.deepEqual(verified.results.map(r=>[r.day,r.skippedPublished]),[['2026-12-06',true],['2026-12-07',true]]);
 assert.equal(calls[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 assert.equal(calls.at(-1),'COMMIT');
 const failed=[];
 await assert.rejects(verifyPlayerDailies({query:async(sql)=>{
  failed.push(sql);
  if(sql==='BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'||sql==='ROLLBACK')return {rows:[]};
  throw Error('missing verification input');
 }},new Date('2026-12-07T01:00:00Z')),/missing verification input/);
 assert.equal(failed.at(-1),'ROLLBACK');
});
