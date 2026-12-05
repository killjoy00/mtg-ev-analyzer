#!/usr/bin/env node
// #1986 conservative bounded sample stress test. Exact static group counts,
// deterministic samples capped at 128 per slot. Not production RNG parity;
// fixed snapshot 144 and pre-Dec-6 history, no release evolution or writes.
import {Client} from 'pg';
import {PANEL_SQL} from './packone-player-difficulty-continuum.mjs';
export function fitCandidate(input){
 const sum=(a,f)=>a.reduce((s,r)=>s+f(r),0),rnd=(x,d=1)=>Number(x.toFixed(d)),sig=x=>1/(1+Math.exp(-Math.max(-35,Math.min(35,x))));
 const rows=input.map(o=>{const r=Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==="string"&&!["set_id","env"].includes(k)?Number(v):v]));r.logfind=Math.log(Math.max(.001,r.findability)/Math.max(.001,1-r.findability));r.altmax/=100;r.altmin/=100;r.altq=r.alt_expected*r.logfind;r.round=r.pick_number-(r.set_id==="powered-cube"?1:0);r.late=r.round>=6;r.depth=r.round/8;r.depthExpected=r.depth*r.expected;r.depthFind=r.depth*r.logfind;r.t=100*r.tm/r.n;r.s=r.earned/r.n;return r;}).filter(r=>r.round>=1&&r.round<=8);
 const specs={minimal:["logfind","expected"],miss:["logfind","expected","alt_expected","altq","downside","hard_mass","altmax"],depth:["logfind","expected","alt_expected","altq","downside","hard_mass","altmax","depth","depthExpected","depthFind"]};
 function fit(a,fs,target,weight){
 const d=fs.length,mu=fs.map(k=>sum(a,r=>r[k])/a.length),sd=fs.map((k,i)=>Math.max(.002,Math.sqrt(sum(a,r=>(r[k]-mu[i])**2)/a.length))),xs=a.map(r=>Float64Array.from([1,...fs.map((k,i)=>(r[k]-mu[i])/sd[i])])),ys=a.map(r=>{const n=target==="t"?r.n:r.n-r.tm,y=target==="t"?r.tm:Math.max(0,Math.min(n,(r.earned/100-r.tm-n*r.altmin)/Math.max(.00001,r.altmax-r.altmin))),w=weight==="equal"?1/r.n:weight==="sqrt"?1/Math.sqrt(r.n):1;return [n*w,y*w]}),N=sum(ys,y=>y[0]),w=new Float64Array(d+1);
 for(let it=0;it<600;it++){const g=new Float64Array(d+1);for(let j=0;j<a.length;j++){let z=0;for(let k=0;k<=d;k++)z+=w[k]*xs[j][k];const e=(sig(z)*ys[j][0]-ys[j][1])/N;for(let k=0;k<=d;k++)g[k]+=e*xs[j][k]}for(let k=0;k<=d;k++)w[k]-=.2*(g[k]+(k?.02*w[k]:0))}
 return {fs,mu,sd,w:Array.from(w),predict:r=>{let z=w[0];for(let i=0;i<d;i++)z+=w[i+1]*(r[fs[i]]-mu[i])/sd[i];return sig(z)}};
 }
 function fitModel(a,fs,weight){const t=fit(a,fs,"t",weight),m=fit(a,fs,"m",weight);return {t:{fs:t.fs,mu:t.mu,sd:t.sd,w:t.w},m:{fs:m.fs,mu:m.mu,sd:m.sd,w:m.w},predict:r=>{const p=t.predict(r);return {t:p,s:p+(1-p)*(r.altmin+m.predict(r)*(r.altmax-r.altmin))}}}}

 return fitModel(rows.filter(r=>r.period===0&&r.source_period===0),specs.miss,'answer');
}
export function inventorySQL(fit,list,snapshot=144,cap=128){
 const expr=m=>`(1/(1+exp(-greatest(-35::float8,least(35::float8,${m.w[0]}::float8 ${m.fs.map((k,i)=>`+ (${m.w[i+1]}::float8)*((${k}-(${m.mu[i]}::float8))/(${m.sd[i]}::float8))`).join(" ")})))))`;
 if(!list.every(s=>/^[a-z0-9-]+$/.test(s))||!Number.isInteger(snapshot)||!Number.isInteger(cap))throw Error("Invalid inventory arguments");
 return `WITH recent AS MATERIALIZED (
 SELECT p.source_draft_hash,p.pick_number,max(s.day) last_decision
 FROM draft_run_schedules s CROSS JOIN LATERAL jsonb_array_elements_text(s.puzzle_ids) x(id) JOIN draft_run_verified_puzzles p ON p.puzzle_id=x.id
 WHERE s.day BETWEEN '2026-11-09' AND '2026-12-05' GROUP BY 1,2
), recent_source AS (SELECT source_draft_hash,max(last_decision) last_source FROM recent GROUP BY 1),
base AS MATERIALIZED (
 SELECT i.set_id,i.pick_number,i.source_draft_hash,p.payload,r.rating,c.policy,p.puzzle_id,
 (r.target_support_ratio>=1 AND f.trophy_strength_margin>=0 AND (i.pick_number<3 OR f.trophy_off_colour IS FALSE)) clear_easy,
 coalesce(f.trophy_card_id,p.payload->>'historical_pick_id') card
 FROM draft_run_serving_inventory i JOIN draft_run_verified_puzzles p USING(puzzle_id)
 JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version='gameplay-risk-v1'
 JOIN draft_run_v7_difficulty_cuts c ON c.set_id=i.set_id
 LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=p.puzzle_id AND f.feature_version='stakes-v1'
 WHERE i.snapshot_id=${snapshot} AND i.set_id IN (${list.map(s=>"'"+s+"'").join(",")})
 AND i.pick_number BETWEEN (CASE WHEN i.set_id='powered-cube' THEN 2 ELSE 1 END) AND (CASE WHEN i.set_id='powered-cube' THEN 9 ELSE 8 END)
 AND (i.set_id='powered-cube' OR ((i.pick_number<5 OR NOT f.trophy_is_land) AND (i.pick_number<4 OR f.trophy_in_main_deck IS TRUE)))
), features AS MATERIALIZED (
 SELECT b.set_id,b.pick_number,b.source_draft_hash,b.rating,b.clear_easy,b.card,b.puzzle_id,k.*
 FROM base b CROSS JOIN LATERAL (
  WITH c AS (SELECT (e->>'model_probability')::float8 q,(e->>'id')=(b.payload->>'historical_pick_id') trophy FROM jsonb_array_elements(b.payload->'candidates') e),
  g AS (SELECT trophy,q,q/sum(q) over() pn,case when trophy then 100 else floor(95*power(least(1,q/max(q) over()),1/((b.policy->'map_b_tau'->>case when b.set_id='powered-cube' then 'powered-cube' else 'regular' end)::float8))+.5) end grade FROM c)
  SELECT sum(pn*grade)/100 expected,max(q) filter(where trophy) findability,coalesce(sum(pn) filter(where grade<50),0) downside,count(*) filter(where grade>=75 and pn>=.1) good,
  count(*) filter(where not trophy and grade between 30 and 80) normal_count,count(*) filter(where not trophy and grade between 20 and 70) hard_count,
  coalesce(sum(pn) filter(where not trophy and grade between 20 and 70),0) hard_mass,max(grade) filter(where not trophy)/100 altmax,min(grade) filter(where not trophy)/100 altmin,
  coalesce(sum(pn*grade) filter(where not trophy)/nullif(sum(pn) filter(where not trophy),0),0)/100 alt_expected,
  (count(*) filter(where grade>=90 and pn>=.1)>=3 and coalesce(sum(pn) filter(where grade>=90 and pn>=.1),0)>=.75) near_tie
  FROM g
 ) k
), x AS (SELECT *,ln(greatest(.001,findability)/greatest(.001,1-findability)) logfind,alt_expected*ln(greatest(.001,findability)/greatest(.001,1-findability)) altq FROM features),
predictions AS (SELECT *,${expr(fit.t)} t,${expr(fit.m)} a FROM x),
scores AS (SELECT *,t+(1-t)*(altmin+a*(altmax-altmin)) s,pick_number-case when set_id='powered-cube' then 1 else 0 end round FROM predictions),
labels AS (SELECT *,case when round<=5 and t>=.65 and s>=.80 then 'easy' when round>=6 and t<=.55 and s<=.74 and hard_count>=2 and downside>0 and not near_tie then 'hard' when good>=2 then 'split' when normal_count>=1 and t>=.40 and t<=.76 and s>=.75 and s<=.89 then 'normal' else 'out' end candidate,
 case when rating<50 and round<=5 then 'easy' when rating between 50 and 64 then 'split' when rating between 65 and 79 and normal_count>=1 then 'normal' when rating>=80 and round>=6 and hard_count>=2 then 'hard' else 'out' end baseline
 FROM scores),
 expanded AS (
 SELECT l.*,a.arm,a.slot,coalesce(r.last_decision-'2026-12-06'::date,-100) d,coalesce(rs.last_source-'2026-12-06'::date,-100) sd
 FROM labels l CROSS JOIN LATERAL (VALUES ('candidate',l.candidate),('baseline',l.baseline)) a(arm,slot)
 LEFT JOIN recent r ON r.source_draft_hash=l.source_draft_hash AND r.pick_number=l.pick_number LEFT JOIN recent_source rs ON rs.source_draft_hash=l.source_draft_hash WHERE a.slot<>'out'
), counted AS (
 SELECT *,row_number() over(partition by arm,set_id,round,slot order by md5(puzzle_id||':1986')) rk,count(*) over(partition by arm,set_id,round,slot) n
 FROM expanded
)
 SELECT arm,set_id,round,slot,max(n) n,count(distinct source_draft_hash) sources,
 count(distinct source_draft_hash) filter(where clear_easy) clear_sources,
 jsonb_agg(jsonb_build_array(substr(md5(source_draft_hash),1,16),case when slot='easy' then substr(md5(set_id||':'||card),1,12) else null end,clear_easy,round(t*1000)::int,round(s*1000)::int,d,sd) ORDER BY rk) FILTER (WHERE rk<=${cap}) sample
 FROM counted GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`;
}
export function replayStudy(inventory,sets,cap=128,days=120){
 const groups=new Map(inventory.map(x=>[`${x.arm}:${x.set_id}:${x.round}:${x.slot}`,{...x,n:Number(x.n),sources:Number(x.sources),sample:(typeof x.sample==="string"?JSON.parse(x.sample):x.sample).map(v=>({source:v[0],card:v[1],clear:v[2],t:v[3]/10,s:v[4]/10,d:Number(v[5]),sd:Number(v[6]),round:Number(x.round),set:x.set_id,slot:x.slot}))}]));
 const recentSource=new Map,recentDecision=new Map;
 const key=v=>v.source+":"+(v.round+(v.set==="powered-cube"?1:0));
 for(const x of groups.values())for(const v of x.sample){recentSource.set(v.source,Math.max(recentSource.get(v.source)??-100,v.sd));recentDecision.set(key(v),Math.max(recentDecision.get(key(v))??-100,v.d))}
 const regular=sets.filter(s=>s!=="powered-cube"),newest=regular[0],fall={easy:["split","normal"],split:["normal"],normal:["split"],hard:[]};
 function replay(arm,seed){
 let state=seed>>>0;const random=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296),shuffle=a=>{a=[...a];for(let i=a.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a},weightSet=a=>{let t=random()*a.reduce((s,_,i)=>s+2**(-i/4),0);for(let i=0;i<a.length;i++){t-=2**(-i/4);if(t<0)return a[i]}return a.at(-1)};
 const lastS=new Map(recentSource),lastD=new Map(recentDecision),lastE=new Map;
 const by=Object.fromEntries(["mixed","latest","powered-cube"].map(e=>[e,{runs:0,failed:0,fallbacks:0,exact:0,picks:0,buckets:{easy:[0,0,0],normal:[0,0,0],split:[0,0,0],hard:[0,0,0]},min_pool:Infinity,fail_detail:{}}]));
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
  for(const v of selected){lastS.set(v.source,day);lastD.set(key(v),day);if(v.slot==="easy"&&env!=="powered-cube")lastE.set(v.card,day);z.picks++;const b=z.buckets[v.slot];b[0]++;b[1]+=v.t;b[2]+=v.s}
 }
 for(const z of Object.values(by)){z.buckets=Object.fromEntries(Object.entries(z.buckets).map(([k,v])=>[k,{picks:v[0],pred_t:v[0]?+(v[1]/v[0]).toFixed(1):null,pred_score:v[0]?+(v[2]/v[0]).toFixed(1):null}]));if(!Number.isFinite(z.min_pool))z.min_pool=null}
 return by;
 }
 const counts={};for(const arm of ["baseline","candidate"]){const windows=[];for(const set of sets)for(let round=1;round<=8;round++)for(const slot of (round<=5?["easy","normal","split"]:["hard","normal","split"])){const g=groups.get(`${arm}:${set}:${round}:${slot}`),n=g?.sources||0;windows.push({set,round,slot,sources:n})}counts[arm]={groups:windows.length,zero:windows.filter(x=>x.sources===0),under16:windows.filter(x=>x.sources>0&&x.sources<16),hard_min:Math.min(...windows.filter(x=>x.slot==="hard").map(x=>x.sources)),normal_min:Math.min(...windows.filter(x=>x.slot==="normal").map(x=>x.sources)),sampled:inventory.filter(x=>x.arm===arm).reduce((s,x)=>s+Math.min(cap,Number(x.n)),0),eligible:inventory.filter(x=>x.arm===arm).reduce((s,x)=>s+Number(x.n),0)}}
 const reports={};for(const arm of ["baseline","candidate"])reports[arm]=[1986,1987,1988].map(seed=>({seed,by:replay(arm,seed)}));
 return {counts,reports};
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:300000});await client.connect();
 try{
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');
 const fit=fitCandidate((await client.query(PANEL_SQL)).rows);
 const sets=(await client.query("SELECT e.set_id FROM draft_run_environment_policy e WHERE e.status='Live' AND (e.regular_run OR e.set_id='powered-cube') AND EXISTS (SELECT 1 FROM draft_run_serving_inventory i WHERE i.snapshot_id=144 AND i.set_id=e.set_id) ORDER BY e.release_date DESC NULLS LAST")).rows.map(r=>r.set_id);
 const inventory=[];for(let i=0;i<sets.length;i+=6)inventory.push(...(await client.query(inventorySQL(fit,sets.slice(i,i+6)))).rows);
 const report=replayStudy(inventory,sets);await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2));
 }finally{await client.end()}
}
