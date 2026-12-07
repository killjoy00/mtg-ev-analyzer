// Read-only Custom Practice latency benchmark (#1992).
//
// Runs the production count and draw statements against the current serving
// snapshot under concurrency and reports warm latency percentiles. It never
// writes. Use it locally on synthetic data during development, and on the
// approved temporary clone during release preparation. Never point it at
// production.
//
//   PACK1_BENCH_DATABASE_URL=... node scripts/benchmark-filtered-practice.mjs \
//     [--concurrency 8] [--requests 400] [--warmup 40] [--target-ms 1000]
import pg from 'pg';
import {FILTER_CATALOG,FILTER_PRESETS} from '../practice-filter-catalog.mjs';
import {createFilteredPracticeInventory,FILTER_LAYOUT_SHA256,FILTERED_PRACTICE_ATTRIBUTE_VERSION} from '../worker/filtered-practice-filters.mjs';

const arg=(name,fallback)=>{const i=process.argv.indexOf('--'+name);return i>=0?Number(process.argv[i+1]):fallback;};
const concurrency=arg('concurrency',8),requests=arg('requests',400),warmup=arg('warmup',40),targetMs=arg('target-ms',1000);
const url=process.env.PACK1_BENCH_DATABASE_URL;
if(!url)throw Error('Set PACK1_BENCH_DATABASE_URL to a local or approved temporary database.');
if(![concurrency,requests,warmup,targetMs].every(n=>Number.isInteger(n)&&n>=0)||concurrency<1||requests<1)throw Error('Invalid benchmark options.');

const pool=new pg.Pool({connectionString:url,max:concurrency});
const query=(sql,params)=>pool.query(sql,params);
let seed=1992;
const random=()=>{seed=(seed*1103515245+12345)%2147483648;return seed/2147483648;};
const pick=xs=>xs[Math.floor(random()*xs.length)];

const snapshot=(await query(`SELECT s.id::text,s.revision::text,s.difficulty_version FROM draft_run_serving_snapshots s
  JOIN draft_run_serving_revision v ON v.singleton AND v.revision=s.revision
  WHERE EXISTS(SELECT 1 FROM draft_run_filtered_practice_ready r WHERE r.snapshot_id=s.id AND r.layout_sha256=$1 AND r.attribute_version=$2)
  ORDER BY s.id DESC LIMIT 1`,[FILTER_LAYOUT_SHA256,FILTERED_PRACTICE_ATTRIBUTE_VERSION])).rows[0];
if(!snapshot)throw Error('No current snapshot has Custom Practice ready markers for this layout.');
const sets=(await query('SELECT set_id FROM draft_run_filtered_practice_ready WHERE snapshot_id=$1::bigint AND layout_sha256=$2 ORDER BY set_id',[snapshot.id,FILTER_LAYOUT_SHA256])).rows.map(r=>r.set_id);
const values=async kind=>{
  const stored=(await query('SELECT value FROM draft_run_filtered_practice_values WHERE snapshot_id=$1::bigint AND kind=$2 ORDER BY picks DESC LIMIT 200',[snapshot.id,kind])).rows.map(r=>r.value);
  if(stored.length)return stored;
  const column=kind==='card'?'pack_names':'pack_creature_types';
  return (await query(`SELECT DISTINCT unnest(${column}) AS value FROM draft_run_filtered_practice_facts TABLESAMPLE SYSTEM(1) LIMIT 200`)).rows.map(r=>r.value);
};
const cards=await values('card'),types=await values('creature-type');

// Workload: presets plus random combinations of one to three criteria, over
// every ready set (the most expensive scope) or one to three sets.
const criteria=Object.entries(FILTER_CATALOG);
function randomFilters(){
  if(random()<0.35)return pick(FILTER_PRESETS).filters;
  const filters={},count=1+Math.floor(random()*3);
  while(Object.keys(filters).length<count){
    const [key,rule]=pick(criteria);
    if(!rule.options){const names=rule.choice==='type-search'?types:cards;if(names.length)filters[key]=[pick(names)];continue;}
    const options=rule.options.map(o=>o.value),n=rule.choice==='single'?1:1+Math.floor(random()*Math.min(2,options.length));
    filters[key]=[...new Set(Array.from({length:n},()=>pick(options)))];
  }
  return filters;
}
function randomScope(){
  if(random()<0.6)return sets;
  return [...new Set(Array.from({length:1+Math.floor(random()*3)},()=>pick(sets)))];
}
async function one(){
  const setIds=randomScope(),filters=randomFilters(),kind=random()<0.5?'count':'draw';
  const inv=createFilteredPracticeInventory(query,{snapshotId:snapshot.id,snapshotRevision:snapshot.revision,difficultyVersion:snapshot.difficulty_version,setIds,filters});
  const started=performance.now();
  if(kind==='count')await inv.counts();
  else await inv.sample('bench-'+random(),{size:8});
  return {ms:performance.now()-started,kind,sets:setIds.length,criteria:Object.keys(filters)};
}
async function run(total){
  const times=[];let next=0;
  await Promise.all(Array.from({length:concurrency},async()=>{while(next++<total)times.push(await one());}));
  return times.sort((a,b)=>a.ms-b.ms);
}
const percentile=(xs,p)=>xs[Math.min(xs.length-1,Math.ceil(p/100*xs.length)-1)].ms;
await run(warmup);
const started=performance.now(),times=await run(requests),elapsed=(performance.now()-started)/1000;
const picks=(await query('SELECT count(*)::text n FROM draft_run_filtered_practice_matrix WHERE snapshot_id=$1::bigint',[snapshot.id])).rows[0].n;
const report={picks:Number(picks),sets:sets.length,concurrency,requests,throughputPerSecond:Math.round(requests/elapsed*10)/10,
  p50Ms:Math.round(percentile(times,50)),p95Ms:Math.round(percentile(times,95)),p99Ms:Math.round(percentile(times,99)),maxMs:Math.round(times.at(-1).ms),targetP95Ms:targetMs,
  slowest:times.slice(-5).reverse().map(t=>({ms:Math.round(t.ms),kind:t.kind,sets:t.sets,criteria:t.criteria}))};
console.log(JSON.stringify(report,null,2));
await pool.end();
if(report.p95Ms>targetMs){console.error('Warm p95 exceeds the target.');process.exitCode=1;}
