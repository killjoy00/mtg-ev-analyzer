import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {liveRegularSets} from '../daily-selection.mjs';
import {EASY_RULE,STAKES_RULE,SELECTION_FEATURE_VERSION} from '../puzzle-selection.mjs';
import {loadLiveSetMetadata,toPgArray} from '../worker/draft-run-selection.mjs';
import {loadPlayerDailyContext,playerDailyBatchParams,PLAYER_DAILY_BATCH_MATCH,PLAYER_DAILY_BATCH_COMPLETENESS} from '../worker/player-daily-model.mjs';
import {DAILY_CONTENT_CANDIDATE as policy,classifyDailyContent} from '../worker/player-daily-content.mjs';
import {compactDailyReference,dailyOptimizerReference} from '../worker/player-daily-optimize.mjs';
import {dailyContentGroupKey} from '../worker/player-daily-slate.mjs';
import {loadStrengthTable} from './score-puzzle-selection.mjs';

const contextSQL=readFileSync(new URL('./player-daily-content-context.sql',import.meta.url),'utf8');
const inventorySQL=`SELECT c.puzzle_id AS id,i.source_draft_hash AS src,f.trophy_card_id AS card,
 c.round,left(c.slot,1) AS slot,c.trophy AS t,c.score AS s,r.findability AS raw,
 round(f.trophy_strength_margin*100)::float8/100 AS margin,f.trophy_off_colour AS off,f.credible_count AS credible,
 coalesce(r.target_support_ratio>=${EASY_RULE.min_trophy_support_ratio} AND f.trophy_strength_margin>=${EASY_RULE.min_strength_margin}
   AND (c.round<${EASY_RULE.colour_fit_from_pick} OR f.trophy_off_colour IS FALSE),false) AS clear
 FROM draft_run_player_daily_batches b JOIN draft_run_player_daily_predictions c ON c.batch_id=b.id
 JOIN draft_run_serving_inventory i ON i.snapshot_id=b.snapshot_id AND i.puzzle_id=c.puzzle_id COLLATE "C" AND i.set_id=b.set_id
 JOIN draft_run_puzzle_ratings r ON r.puzzle_id=c.puzzle_id AND r.difficulty_version=$2
 LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=c.puzzle_id AND f.feature_version=$3
 WHERE b.id=$1::bigint AND i.pick_number=c.round+CASE WHEN b.set_id='powered-cube' THEN 1 ELSE 0 END
 AND (b.set_id='powered-cube' OR ((i.pick_number<${STAKES_RULE.deck_gate_from_pick} OR f.trophy_in_main_deck IS TRUE)
   AND (i.pick_number<${STAKES_RULE.no_land_answer_from_pick} OR f.trophy_is_land IS FALSE)))
 AND (c.slot<>'out' OR c.trophy>=.65 AND c.score>=.80)
 ORDER BY c.puzzle_id COLLATE "C"`;

const optionalNumber=value=>value==null?null:Number(value);

export function packContentBatch(set,rows,tags,groups){
  const packed=[];
  for(const row of rows){
    const round=Number(row.round),t=Number(row.t),s=Number(row.s),raw=optionalNumber(row.raw),
      margin=optionalNumber(row.margin),credible=optionalNumber(row.credible);
    if(raw===null)continue;
    const band=classifyDailyContent({...row,t,s,raw},policy);
    if(!band)continue;
    const pick=round+Number(set==='powered-cube');
    const key=dailyContentGroupKey(set,round,band);
    if(!groups.has(key))groups.set(key,{band,rows:[]});
    groups.get(key).rows.push({t,s});
    packed.push([row.id,row.src,row.card,round,row.slot,t,s,raw,margin,row.off,credible,row.clear,
      tags[`${row.src}:${pick}`]??null]);
  }
  return {candidate_count:packed.length,candidates:gzipSync(JSON.stringify(packed)).toString('base64')};
}

export async function materializeDailyContent(client,day,{environments=['mixed','latest','powered-cube']}={}){
  const query=(sql,params)=>client.query(sql,params);
  const context={day,corpusVersion:DRAFT_RUN_CORPUS_VERSION,difficultyVersion:DRAFT_RUN_DIFFICULTY_VERSION,
    servingPolicyVersion:SERVING_POLICY_VERSION};
  const ctx=await loadPlayerDailyContext(query,context);
  const regular=liveRegularSets(await loadLiveSetMetadata(query,ctx.corpusVersion),day).map(row=>row.set_id);
  if(!regular.length)throw Error('No released Daily sets');
  const result=[];
  for(const [env,sets] of [['mixed',regular],['latest',[regular[0]]],['powered-cube',['powered-cube']]]){
    if(!environments.includes(env))continue;
    await query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    try{
      const batches=[];
      for(const set of [...sets].sort()){
        const {rows:[batch]}=await query(`SELECT id::text,row_count,model_version,policy_version,${PLAYER_DAILY_BATCH_COMPLETENESS}
         FROM draft_run_player_daily_batches b WHERE ${PLAYER_DAILY_BATCH_MATCH} AND completed_at IS NOT NULL`,
        playerDailyBatchParams(ctx,env,set));
        if(!batch||Number(batch.row_count)<=0||Number(batch.row_count)!==Number(batch.stored_count)||
          batch.model_version!==ctx.modelVersion||batch.policy_version!==ctx.policyVersion)throw Error('Prediction batch missing or incomplete');
        batches.push({set,id:batch.id,strength:loadStrengthTable(set)});
      }
      const sources=batches.map(({id,strength})=>[id,strength?.sha256??null]);
      const catalog=createHash('sha256').update(JSON.stringify([policy.name,sources])).digest('hex');
      const {rows:[cached]}=await query(`SELECT count(*)::int batches,sum(candidate_count) candidates
        FROM draft_run_daily_content_cache WHERE policy_version=$1 AND catalog_key=$2 AND batch_id=ANY($3::bigint[])`,
        [policy.name,catalog,batches.map(({id})=>id)]);
      if(Number(cached.batches)===batches.length){
        await query('COMMIT');
        result.push({environment:env,batches:batches.length,candidates:Number(cached.candidates),reused:true});
        continue;
      }
      const groups=new Map(),payloads=[];
      for(const {set,id,strength} of batches){
        const strengths=strength?Object.fromEntries([...strength.cards].map(([name,value])=>[name,[value]])):{};
        const {rows:[tagged]}=strength?await query(contextSQL,[id,JSON.stringify(strengths)]):{rows:[{tags:{}}]};
        const {rows}=await query(inventorySQL,[id,context.difficultyVersion,SELECTION_FEATURE_VERSION]);
        payloads.push({batch_id:id,...packContentBatch(set,rows,tagged.tags,groups)});
      }
      const reference=compactDailyReference(dailyOptimizerReference([...groups.values()]));
      const revision=(await query('SELECT revision FROM draft_run_serving_revision WHERE singleton AND revision=$1::bigint FOR SHARE',
        [ctx.servingRevision])).rows[0];
      if(!revision)throw Error('Serving revision changed during content cache preparation');
      await query(`INSERT INTO draft_run_daily_content_cache(batch_id,policy_version,catalog_key,reference,candidate_count,candidates)
       SELECT batch_id,$1,$2,$3::jsonb,candidate_count,decode(candidates,'base64')
       FROM jsonb_to_recordset($4::jsonb) AS c(batch_id bigint,candidate_count int,candidates text) ORDER BY batch_id
       ON CONFLICT(batch_id,policy_version) DO UPDATE SET catalog_key=excluded.catalog_key,reference=excluded.reference,
       candidate_count=excluded.candidate_count,candidates=excluded.candidates`,[policy.name,catalog,JSON.stringify(reference),JSON.stringify(payloads)]);
      await query('COMMIT');
      result.push({environment:env,batches:payloads.length,candidates:payloads.reduce((sum,row)=>sum+row.candidate_count,0)});
    }catch(error){await query('ROLLBACK');throw error;}
  }
  return result;
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const day=process.argv[2];
  if(!day||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day)||
    process.env.PACK1_DAILY_CONTENT_CANDIDATE!=='development'||!process.env.DATABASE_URL)
    throw Error('Explicit development candidate mode and a private database connection are required');
  const {Client}=await import('pg');
  const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:120000});
  try{
    await client.connect();
    console.log(JSON.stringify(await materializeDailyContent(client,day)));
  }catch(error){
    console.error(JSON.stringify({event:'daily_content_precompute_failed',reason:error?.playerDailyReason??error?.code??'precompute_failed'}));
    process.exitCode=1;
  }finally{await client.end();}
}
