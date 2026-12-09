// Check compact replay rows against the production selector's full SQL
// eligibility predicate. Only aggregate results are emitted.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {playerDailyPoolSQL} from '../../worker/draft-run-selection.mjs';
import {replay} from './replay.mjs';

const knownEnvironments=['mixed','latest','powered-cube'];

export function nativeSlateAuditSQL({environment,corpus,batches,requests}){
  if(!knownEnvironments.includes(environment))throw Error('Unknown Daily environment');
  const pool=playerDailyPoolSQL(corpus,environment,batches,null);
  pool.params.push(JSON.stringify(requests));
  const requested='$'+pool.params.length;
  const sql=`
  WITH requests AS MATERIALIZED (
    SELECT * FROM jsonb_to_recordset(${requested}::jsonb)
      AS x(src text,set_id text,pick_number int,trophy float8,score float8,raw float8,band text)
  ), live_lookup AS MATERIALIZED (
    SELECT req.src,req.set_id,req.pick_number,req.trophy,req.score,req.raw,req.band,p.puzzle_id
    FROM draft_run_player_daily_batches b
    JOIN draft_run_serving_inventory p ON p.snapshot_id=b.snapshot_id AND p.set_id=b.set_id
    JOIN requests req ON req.set_id=p.set_id AND req.pick_number=p.pick_number
      AND req.src=left(md5(p.source_draft_hash),12)
    WHERE b.id=ANY($2::bigint[]) AND b.completed_at IS NOT NULL
      AND b.serving_revision=(SELECT revision FROM draft_run_serving_revision WHERE singleton)
  ), checked AS (
    SELECT q.*, live.slot AS current_slot, live.live_trophy, live.live_score, live.live_raw
    FROM live_lookup q
    CROSS JOIN LATERAL (
      SELECT c.slot,c.trophy AS live_trophy,c.score AS live_score,r.findability AS live_raw
      ${pool.from}
      WHERE ${pool.where} AND p.puzzle_id=q.puzzle_id COLLATE "default"
      OFFSET 0
    ) live
  ), validated AS (
    SELECT *,CASE
      WHEN live_raw>=.975 THEN NULL
      WHEN current_slot='hard' THEN 'hard'
      WHEN current_slot='split' THEN 'medium-split'
      WHEN live_trophy BETWEEN .65 AND .90 AND live_score>=.80 THEN 'easy'
      WHEN live_trophy>=.40 AND live_trophy<.65 AND live_score BETWEEN .75 AND .89 THEN 'medium-normal'
      END AS validated_band
    FROM checked
  )
  SELECT (SELECT count(*)::int FROM requests) requested,count(*)::int matched,
    count(*) FILTER(WHERE trophy=live_trophy AND score=live_score AND raw=live_raw
      AND band=validated_band)::int exact
  FROM validated`;
  return {text:sql,values:pool.params};
}

function collectRequests(batchMeta,slates){
  return knownEnvironments.map(environment=>{
    const batches=batchMeta.filter(row=>row.environment===environment).map(row=>String(row.id));
    const requests=new Map();
    for(const slate of slates.filter(s=>s.env===environment)){
      if(!slate.rows||slate.rows.length!==8||new Set(slate.rows.map(r=>r.src)).size!==8)
        throw Error('Incomplete or repeated source in a replayed slate');
      for(const {src,set,pick,t,s,raw,band} of slate.rows){
        const request={src,set_id:set,pick_number:pick,trophy:t,score:s,raw,band};
        requests.set(JSON.stringify(request),request);
      }
    }
    return {environment,batches,requests:[...requests.values()]};
  });
}

export function auditRequest(directory,options){
  const batchMeta=JSON.parse(fs.readFileSync(path.join(directory,'batches.json'),'utf8'));
  const privateSlates=[];
  const report=replay(directory,{
    arms:['content-first','content-d24','content-d24-variety'],...options,privateSlates,replicates:1,
  });
  return collectRequests(batchMeta,privateSlates).map(request=>({
    environment:request.environment,
    ...nativeSlateAuditSQL({corpus:report.corpus,...request}),
  }));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const [directory,start,dayCount]=process.argv.slice(2);
  if(!directory||!start||!process.env.DATABASE_URL)throw Error('Private export, start date, and read-only DATABASE_URL required.');
  const {Client}=await import('pg');
  const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:45000});
  const requests=auditRequest(directory,{start,days:dayCount?Number(dayCount):7});
  await client.connect();
  try{
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    for(const {environment,text,values} of requests){
      const [{requested,matched,exact}]=(await client.query(text,values)).rows;
      if(!requested||requested!==matched||matched!==exact)throw Error(environment+' native candidate audit failed');
      console.log(JSON.stringify({environment,requested,matched,exact}));
    }
    await client.query('ROLLBACK');
  }finally{
    await client.end();
  }
}
