#!/usr/bin/env node
// #1986: frozen preserve-Split pilot, bounded all-live-format sample.
// Do not write player or puzzle-level data; report aggregate diagnostics only.
import {Client} from 'pg';
import {inventorySQL} from './packone-player-difficulty-replay-study.mjs';
export const FROZEN_MODEL={
  "t": {
    "fs": [
      "logfind",
      "expected",
      "alt_expected",
      "altq",
      "downside",
      "hard_mass",
      "altmax"
    ],
    "mu": [
      0.4993526241128937,
      0.8389936760110965,
      0.47220777594001295,
      -0.1186493582788156,
      0.1618870344068599,
      0.1838215554241289,
      0.5693170731707295
    ],
    "sd": [
      1.4891678441208573,
      0.07523557046668863,
      0.26694660427831324,
      0.5476493031258942,
      0.1086827686703073,
      0.15492007256524792,
      0.3111669961043498
    ],
    "w": [
      0.07615629221494138,
      0.26130209090434753,
      0.11195945541107205,
      -0.14505723363603035,
      0.2145084597407191,
      0.010002862300186368,
      -0.053588949891249175,
      -0.15331188408129065
    ]
  },
  "m": {
    "fs": [
      "logfind",
      "expected",
      "alt_expected",
      "altq",
      "downside",
      "hard_mass",
      "altmax"
    ],
    "mu": [
      0.4993526241128937,
      0.8389936760110965,
      0.47220777594001295,
      -0.1186493582788156,
      0.1618870344068599,
      0.1838215554241289,
      0.5693170731707295
    ],
    "sd": [
      1.4891678441208573,
      0.07523557046668863,
      0.26694660427831324,
      0.5476493031258942,
      0.1086827686703073,
      0.15492007256524792,
      0.3111669961043498
    ],
    "w": [
      0.9952867233798022,
      -0.05172611622512044,
      0.09673821666021921,
      0.2217023953698474,
      0.1397760885393323,
      -0.09648734265438982,
      0.01357764203349464,
      -0.05912979621027564
    ]
  }
};
export function sampledInventorySQL(fit,sets,snapshot=144,cap=96,olderCap=480){
 let sql=inventorySQL(fit,sets,snapshot,cap);
 sql=sql.replace("base AS MATERIALIZED (",`recent_easy AS MATERIALIZED (
 SELECT p.set_id||':'||f.trophy_card_id card,max(s.day) last_easy
 FROM draft_run_schedules s CROSS JOIN LATERAL jsonb_array_elements_text(s.puzzle_ids) z(id)
 JOIN draft_run_verified_puzzles p ON p.puzzle_id=z.id
 JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version=CASE WHEN s.difficulty_version='legacy' THEN 'support-ratio-v1' ELSE s.difficulty_version END AND r.band='easy'
 JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=p.puzzle_id AND f.feature_version='stakes-v1' AND f.trophy_card_id IS NOT NULL
 WHERE s.environment IN ('mixed','latest') AND s.day BETWEEN '2026-11-09' AND '2026-12-05' GROUP BY 1
 ), sampled AS MATERIALIZED (
 SELECT * FROM (
  SELECT i.*,row_number() over(partition by set_id,pick_number order by md5(puzzle_id||':1986-universe')) sample_rank
  FROM draft_run_serving_inventory i WHERE snapshot_id=${snapshot} AND set_id IN (${sets.map(s=>"'"+s+"'").join(",")}) 
  AND pick_number BETWEEN (CASE WHEN set_id='powered-cube' THEN 2 ELSE 1 END) AND (CASE WHEN set_id='powered-cube' THEN 9 ELSE 8 END)
 ) i WHERE set_id IN ('fra','hob','msh','sos','powered-cube') OR sample_rank<=${olderCap}
 ), base AS MATERIALIZED (`);
 sql=sql.replace("FROM draft_run_serving_inventory i JOIN draft_run_verified_puzzles p USING(puzzle_id)","FROM sampled i JOIN draft_run_verified_puzzles p USING(puzzle_id)");
 sql=sql.replace(/case when round<=5 and t>=\.65 and s>=\.80 then 'easy' when round>=6 and t<=\.55 and s<=\.74 and hard_count>=2 and downside>0 and not near_tie then 'hard' when good>=2 then 'split' when normal_count>=1 and t>=\.40 and t<=\.76 and s>=\.75 and s<=\.89 then 'normal' else 'out' end candidate/,`case when rating between 50 and 64 then 'split' when rating<50 and round<=5 then 'easy' when rating>=65 and round>=6 and t<=.55 and s<=.74 and hard_count>=2 and downside>0 and not near_tie then 'hard' when rating>=65 and normal_count>=1 and t>=.40 and t<=.76 and s>=.75 and s<=.89 then 'normal' else 'out' end candidate`);
 sql=sql.replace("coalesce(rs.last_source-'2026-12-06'::date,-100) sd","coalesce(rs.last_source-'2026-12-06'::date,-100) sd,coalesce(re.last_easy-'2026-12-06'::date,-100) ed");
 sql=sql.replace("LEFT JOIN recent_source rs ON rs.source_draft_hash=l.source_draft_hash WHERE a.slot<>'out'","LEFT JOIN recent_source rs ON rs.source_draft_hash=l.source_draft_hash LEFT JOIN recent_easy re ON re.card=l.set_id||':'||l.card WHERE a.slot<>'out'");
 sql=sql.replace("round(s*1000)::int,d,sd)","round(s*1000)::int,d,sd,ed)");
 // Keep full sample for high frequency sets, 40 for older sets.
 sql=sql.replace(`FILTER (WHERE rk<=${cap}) sample`,`FILTER (WHERE rk<=CASE WHEN set_id IN ('fra','hob','msh','sos','powered-cube') THEN ${cap} ELSE 40 END) sample`);
 return sql;
}
export function replayStudy(inventory,sets,cap=128,days=120){
 const groups=new Map(inventory.map(x=>[`${x.arm}:${x.set_id}:${x.round}:${x.slot}`,{...x,n:Number(x.n),sources:Number(x.sources),sample:(typeof x.sample==="string"?JSON.parse(x.sample):x.sample).map(v=>({source:v[0],card:v[1],clear:v[2],t:v[3]/10,s:v[4]/10,d:Number(v[5]),sd:Number(v[6]),ed:Number(v[7]),round:Number(x.round),set:x.set_id,slot:x.slot}))}]));
 const recentSource=new Map,recentDecision=new Map,recentEasy=new Map;
 const key=v=>v.source+":"+(v.round+(v.set==="powered-cube"?1:0));
 for(const x of groups.values())for(const v of x.sample){recentSource.set(v.source,Math.max(recentSource.get(v.source)??-100,v.sd));recentDecision.set(key(v),Math.max(recentDecision.get(key(v))??-100,v.d));if(v.card)recentEasy.set(v.card,Math.max(recentEasy.get(v.card)??-100,v.ed))}
 const regular=sets.filter(s=>s!=="powered-cube"),newest=regular[0],fall={easy:["split","normal"],split:["normal"],normal:["split"],hard:[]};
 function replay(arm,seed){
 let state=seed>>>0;const random=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296),shuffle=a=>{a=[...a];for(let i=a.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a},weightSet=a=>{let t=random()*a.reduce((s,_,i)=>s+2**(-i/4),0);for(let i=0;i<a.length;i++){t-=2**(-i/4);if(t<0)return a[i]}return a.at(-1)};
 const lastS=new Map(recentSource),lastD=new Map(recentDecision),lastE=new Map(recentEasy);
 const by=Object.fromEntries(["mixed","latest","powered-cube"].map(e=>[e,{runs:0,failed:0,fallbacks:0,exact:0,picks:0,buckets:{easy:[0,0,0],normal:[0,0,0],split:[0,0,0],hard:[0,0,0]},min_pool:Infinity,fail_detail:{},sets:{}}]));
 for(let day=0;day<days;day++)for(const env of ["mixed","latest","powered-cube"]){
  const z=by[env],nSplit=random()<.5?1:2,med=shuffle([...Array(nSplit).fill("split"),...Array(5-nSplit).fill("normal")]),shape=[...shuffle(["easy","easy","medium","medium","medium"]),...shuffle(["hard","medium","medium"])].map(b=>b==="medium"?med.shift():b);
  const plan=env==="latest"?Array(8).fill(newest):env==="powered-cube"?Array(8).fill("powered-cube"):[newest,newest,...Array.from({length:4},()=>weightSet(regular.slice(1,4))),...Array.from({length:2},()=>weightSet(regular))];
  const pools=new Map;for(const set of new Set(plan))for(let i=0;i<8;i++)for(const b of [shape[i],...fall[shape[i]]]){const a=groups.get(`${arm}:${set}:${i+1}:${b}`)?.sample||[];pools.set(`${set}:${i}:${b}`,a.filter(v=>(lastS.get(v.source)??-100)<day-6&&(lastD.get(key(v))??-100)<day-27))}
  const order=shuffle(Array.from({length:8},(_,i)=>i)),assign=new Map;
  function place(i,allow){if(i===plan.length)return true;for(const round of order){if(assign.has(round)||![shape[round],...(allow?fall[shape[round]]:[])].some(b=>(pools.get(`${plan[i]}:${round}:${b}`)||[]).length))continue;assign.set(round,plan[i]);if(place(i+1,allow))return true;assign.delete(round)}return false}
  let ok=place(0,false);if(!ok){assign.clear();ok=place(0,true)}
  if(!ok){z.failed++;z.fail_detail.assignment=(z.fail_detail.assignment||0)+1;continue}
  const used=new Set,selected=[];let fallbacks=0;
  for(let i=0;i<8;i++){const set=assign.get(i);let a=[],b=shape[i];for(const kind of [b,...fall[b]]){a=(pools.get(`${set}:${i}:${kind}`)||[]).filter(v=>!used.has(v.source));if(a.length){b=kind;break}}
   if(!a.length){ok=false;const k=`${set}:${i+1}:${shape[i]}`;z.fail_detail[k]=(z.fail_detail[k]||0)+1;break}
   if(b!==shape[i])fallbacks++;z.min_pool=Math.min(z.min_pool,a.length);
   if(b==="easy"&&env!=="powered-cube"){const clear=a.filter(v=>v.clear);if(clear.length){const fresh=clear.filter(v=>(lastE.get(v.card)??-100)<day-27);a=fresh.length?fresh:clear}}
   const v=a[Math.floor(random()*a.length)];used.add(v.source);selected.push(v)
  }
  if(!ok){z.failed++;continue}
  z.runs++;z.fallbacks+=fallbacks;if(!fallbacks)z.exact++;
  for(const v of selected){lastS.set(v.source,day);lastD.set(key(v),day);if(v.slot==="easy"&&env!=="powered-cube")lastE.set(v.card,day);z.picks++;z.sets[v.set]=(z.sets[v.set]||0)+1;const b=z.buckets[v.slot];b[0]++;b[1]+=v.t;b[2]+=v.s}
 }
 for(const z of Object.values(by)){z.buckets=Object.fromEntries(Object.entries(z.buckets).map(([k,v])=>[k,{picks:v[0],pred_t:v[0]?+(v[1]/v[0]).toFixed(1):null,pred_score:v[0]?+(v[2]/v[0]).toFixed(1):null}]));if(!Number.isFinite(z.min_pool))z.min_pool=null}
 return by;
 }
 const counts={};for(const arm of ["baseline","candidate"]){const windows=[];for(const set of sets)for(let round=1;round<=8;round++)for(const slot of (round<=5?["easy","normal","split"]:["hard","normal","split"])){const g=groups.get(`${arm}:${set}:${round}:${slot}`),n=g?.sources||0;windows.push({set,round,slot,sources:n})}counts[arm]={groups:windows.length,zero:windows.filter(x=>x.sources===0),under16:windows.filter(x=>x.sources>0&&x.sources<16),hard_min:Math.min(...windows.filter(x=>x.slot==="hard").map(x=>x.sources)),normal_min:Math.min(...windows.filter(x=>x.slot==="normal").map(x=>x.sources)),sampled:inventory.filter(x=>x.arm===arm).reduce((s,x)=>s+(typeof x.sample==='string'?JSON.parse(x.sample):x.sample).length,0),eligible:inventory.filter(x=>x.arm===arm).reduce((s,x)=>s+Number(x.n),0)}}
 const reports={};for(const arm of ["baseline","candidate"])reports[arm]=[1986,1987,1988].map(seed=>({seed,by:replay(arm,seed)}));
 return {counts,reports};
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:300000});await client.connect();
 try{
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');
 const sets=(await client.query("SELECT e.set_id FROM draft_run_environment_policy e WHERE e.status='Live' AND (e.regular_run OR e.set_id='powered-cube') AND EXISTS (SELECT 1 FROM draft_run_serving_inventory i WHERE i.snapshot_id=144 AND i.set_id=e.set_id) ORDER BY e.release_date DESC NULLS LAST")).rows.map(r=>r.set_id);
 const inventory=(await client.query(sampledInventorySQL(FROZEN_MODEL,sets))).rows;
 const report=replayStudy(inventory,sets,96,120);await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2));
 }finally{await client.end()}
}
