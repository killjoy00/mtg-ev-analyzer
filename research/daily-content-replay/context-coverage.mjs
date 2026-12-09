import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {replay} from './replay.mjs';

// These are independent pack-shape monitors. None participates in ranking.
// Hybrid, modal, variable and missing costs are outside the simple-cost
// comparisons. Missing rules text leaves some fixing options undetected.
export function coverageSQL(privateSlates,snapshot){
  if(!/^\d+$/.test(String(snapshot)))throw Error('Expected a serving snapshot ID');
  const rows=privateSlates.flatMap(slate=>(slate.rows??[]).map(({set,pick,src})=>({
    arm:slate.policy,environment:slate.env,set_id:set,pick,src,
  })));
  return {values:[JSON.stringify(rows),String(snapshot)],text:String.raw`
WITH requests AS MATERIALIZED (
 SELECT * FROM jsonb_to_recordset($1::jsonb) AS r(arm text,environment text,set_id text,pick int,src text)
), keys AS MATERIALIZED (
 SELECT DISTINCT set_id,pick,src FROM requests
), matches AS MATERIALIZED (
 SELECT k.set_id,k.pick,k.src,p.payload
 FROM keys k JOIN draft_run_serving_inventory i ON i.snapshot_id=$2::bigint
   AND i.set_id=k.set_id AND i.pick_number=k.pick AND left(md5(i.source_draft_hash),12)=k.src
 JOIN draft_run_verified_puzzles p ON p.puzzle_id=i.puzzle_id COLLATE "default"
), profiles AS MATERIALIZED (
 SELECT k.set_id,k.pick,k.src,coalesce(s.openness,false) openness,coalesce(s.curve,false) curve,
   coalesce(s.fixing,false) fixing,coalesce(s.has_rules,false) has_rules
 FROM matches k
 CROSS JOIN LATERAL (
   WITH options AS (
     SELECT a.i,a.c->>'type_line' AS type,a.c->>'mana_cost' AS cost,a.c->>'oracle_text' AS rules,
       (a.c->>'model_probability')::float8 AS support
     FROM jsonb_array_elements(k.payload->'candidates') WITH ORDINALITY a(c,i)
   ), stamped AS (
     SELECT *,max(support) OVER() AS leader,
       regexp_replace(cost,'[^WUBRG]','','g') AS pips,
       CASE WHEN cost ~ '^(\{([0-9]+|[WUBRGCS])\})+$'
         THEN (SELECT sum(CASE WHEN tokens[1]~'^[0-9]+$' THEN tokens[1]::int ELSE 1 END)
           FROM regexp_matches(cost,'\{([^}]+)\}','g') tokens)
       END AS mana_value,
       (type ~ '(^| )Land .* (Plains|Island|Swamp|Mountain|Forest) (Plains|Island|Swamp|Mountain|Forest)( |$)'
         OR coalesce(rules ~* 'add one mana of any color|search your library for a basic land',false)) AS fixes
     FROM options
   ), credible AS (
     SELECT * FROM stamped WHERE support>=.35*leader
   )
   SELECT bool_or(k.pick-CASE WHEN k.set_id='powered-cube' THEN 1 ELSE 0 END<=3
       AND a.mana_value IS NOT NULL AND b.mana_value IS NOT NULL
       AND length(a.pips)<=1 AND length(b.pips)>=2 AND a.pips<>b.pips) AS openness,
     bool_or(k.pick-CASE WHEN k.set_id='powered-cube' THEN 1 ELSE 0 END>=4
       AND a.type ~ 'Creature' AND a.mana_value<=2 AND b.mana_value>=4) AS curve,
     bool_or(a.fixes AND b.type !~ '(^| )Land( |$)') AS fixing,
     EXISTS(SELECT 1 FROM options WHERE rules IS NOT NULL AND rules<>'') AS has_rules
   FROM credible a JOIN credible b ON b.i<>a.i
 ) s
)
SELECT r.arm,r.environment,count(*)::int AS requested,count(p.src)::int AS matched,
 count(*) FILTER(WHERE p.openness)::int AS early_commitment,
 count(*) FILTER(WHERE p.curve)::int AS curve_contrast,
 count(*) FILTER(WHERE p.fixing)::int AS fixing_contrast,
 count(*) FILTER(WHERE p.has_rules)::int AS with_rules_text
FROM requests r LEFT JOIN profiles p USING(set_id,pick,src)
GROUP BY 1,2 ORDER BY 1,2`};
}

export function auditCoverage(directory,snapshot,{start,days=9}={}){
  const privateSlates=[];
  replay(directory,{start,days,replicates:1,privateSlates,arms:[
    'current-original-d24','content-first','content-d24-variety','content-d24-neutral-unknown',
  ]});
  return coverageSQL(privateSlates,snapshot);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const [directory,snapshot,start,days]=process.argv.slice(2);
  if(!directory||!snapshot||!start||!process.env.DATABASE_URL)
    throw Error('Private export, serving snapshot, date, and read-only DATABASE_URL required');
  const sql=auditCoverage(directory,snapshot,{start,days:days?Number(days):9});
  const {Client}=await import('pg');
  const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:45000});
  await client.connect();
  try{
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const {rows}=await client.query(sql);
    if(rows.some(row=>row.requested!==row.matched))throw Error('Coverage audit did not match every sampled pick');
    console.log(JSON.stringify(rows,null,2));
    await client.query('ROLLBACK');
  }finally{
    await client.end();
  }
}
