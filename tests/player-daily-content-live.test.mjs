import assert from 'node:assert/strict';
import test from 'node:test';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {DAILY_CONTENT_VERSION,prepareContentDaily,selectContentDaily} from '../worker/player-daily-content-live.mjs';
import {compactDailyReference,dailyBalanceTargets,dailyOptimizerReference} from '../worker/player-daily-optimize.mjs';
import {packContentBatch} from '../scripts/packone-materialize-daily-content.mjs';
import {playerDailyContentEnabled} from '../worker/draft-run-daily.mjs';
import {PLAYER_DAILY_CALENDAR_SQL,PLAYER_DAILY_SNAPSHOT_SQL,validateServingCalendar} from '../worker/player-daily-model.mjs';
import artifact from '../research/player-calibration-rank-age-env-43-fit.json' with {type:'json'};

test('a full cached reference supplies exactly the same targets at every supported slate size',()=>{
  const reference=dailyOptimizerReference([
    {band:'medium-normal',rows:[{t:.4,s:.75},{t:.6,s:.8}]},
    {band:'medium-normal',rows:[{t:.5,s:.76}]},
  ]);
  const compact=JSON.parse(JSON.stringify(compactDailyReference(reference)));
  for(let count=1;count<=8;count++){
    const rows=Array.from({length:count},()=>({band:'medium-normal',t:.54,s:.79}));
    assert.deepEqual(dailyBalanceTargets(rows,compact),dailyBalanceTargets(rows,reference));
  }
});

test('native content cache checks live eligibility using the raw-text worker adapter',async()=>{
  const date='2026-12-10',set='fixture',environment='latest';
  const bands=['easy','medium-normal','easy','medium-split','medium-normal','hard','medium-normal','medium-normal'];
  const templates={easy:{slot:'e',t:.75,s:.83},'medium-normal':{slot:'n',t:.55,s:.79},
    'medium-split':{slot:'s',t:.39,s:.84},hard:{slot:'h',t:.4,s:.68}};
  const rows=bands.map((band,i)=>({...templates[band],round:i+1,id:`p${i}`,src:`s${i}`,card:`c${i}`,
    raw:.85,margin:.65,off:false,credible:2,clear:true}));
  const ref=new Map(),cache=packContentBatch(set,rows,{},ref);
  const reference=JSON.stringify(compactDailyReference(dailyOptimizerReference([...ref.values()])));
  const calendarRows=artifact.trainingReleaseDates.map((day,i)=>({set_id:`s-${i}`,status:'Live',release_date:day}));
  const ctx={...validateServingCalendar(calendarRows,date),snapshotId:'7',servingRevision:'9'};
  const prepared={plan:{day:date,environment,sets:Array(8).fill(set),bands,seed:'native'},ctx,batches:['12'],
    input:{day:date,corpusVersion:DRAFT_RUN_CORPUS_VERSION,difficultyVersion:DRAFT_RUN_DIFFICULTY_VERSION,
      servingPolicyVersion:SERVING_POLICY_VERSION}};
  const liveNames={e:'easy',n:'normal',s:'split',h:'hard'};
  const query=async(sql,params)=>{
    if(sql.includes('FROM draft_run_daily_content_cache'))return {rows:[{set_id:set,batch_id:'12',catalog_key:'key',reference,
      candidate_count:String(cache.candidate_count),encoded:cache.candidates}]};
    if(sql.includes('AS easy,')){
      assert.equal(params[2],27);
      return {rows:[{set_id:set,trophy_card_id:'old',easy:'t',recent:'f',environment},
        {set_id:set,trophy_card_id:'recent',easy:'f',recent:'t',environment}]};
    }
    if(sql.startsWith('WITH chosen AS MATERIALIZED'))return {rows:rows.map(row=>({
      puzzle_id:row.id,set_id:set,source_draft_hash:row.src,pick_number:String(row.round),slot:liveNames[row.slot],
      raw:String(row.raw),trophy:String(row.t),score:String(row.s),trophy_card_id:row.card,margin:String(row.margin),off:'f',credible:'2',clear:'t',
    }))};
    if(sql===PLAYER_DAILY_CALENDAR_SQL)return {rows:calendarRows};
    if(sql===PLAYER_DAILY_SNAPSHOT_SQL)return {rows:[{snapshot_id:'7',serving_revision:'9'}]};
    assert.fail('Unexpected content query');
  };
  const preparedContent=await prepareContentDaily(query,prepared);
  assert.deepEqual([...preparedContent.history.easyAnswers],[`${set}:old`]);
  assert.deepEqual([...preparedContent.history.recentAnswers],[`${set}:recent`]);
  const selected=await selectContentDaily(query,prepared,preparedContent,{sources:[],decisions:[]});
  assert.deepEqual(selected.map(row=>row.puzzle_id),rows.map(row=>row.id));
  assert.equal(selected.content.version,DAILY_CONTENT_VERSION);
  assert.equal(selected.content.cap_stage,0);
  assert.equal(playerDailyContentEnabled({}),false);
  assert.equal(playerDailyContentEnabled({PACK1_DAILY_CONTENT_CANDIDATE:'off'}),false);
  assert.equal(playerDailyContentEnabled({PACK1_DAILY_CONTENT_CANDIDATE:'on'}),true);
  assert.equal(playerDailyContentEnabled({PACK1_DAILY_CONTENT_CANDIDATE:'development'}),true);
});
