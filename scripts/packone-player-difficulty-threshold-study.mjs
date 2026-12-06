#!/usr/bin/env node
// #1986: preserve legacy Easy and Medium Split membership; select thresholds
// exclusively on earlier leave-format-out predictions. Research only.
import {Client} from 'pg';
import {PANEL_SQL} from './packone-player-difficulty-continuum.mjs';
import {fitCandidate} from './packone-player-difficulty-replay-study.mjs';
export function finalThresholdStudy(input,fitCandidate){
 const rows=input.map(o=>{const r=Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==="string"&&!["set_id","env"].includes(k)?Number(v):v]));r.logfind=Math.log(Math.max(.001,r.findability)/Math.max(.001,1-r.findability));r.altmax/=100;r.altmin/=100;r.altq=r.alt_expected*r.logfind;r.round=r.pick_number-(r.set_id==="powered-cube"?1:0);r.late=r.round>=6;r.t=100*r.tm/r.n;r.s=r.earned/r.n;return r}).filter(r=>r.round>=1&&r.round<=8);
 const sum=(a,f)=>a.reduce((s,r)=>s+f(r),0),rnd=x=>+x.toFixed(2);
 const sets=[...new Set(rows.map(r=>r.set_id))].sort();
 const tr=rows.filter(r=>r.period===0&&r.source_period===0),later=rows.filter(r=>r.period>0&&r.period===r.source_period);
 // fitCandidate handles raw altmax/min in grade points. Feed copies, never change input.
 function fit(a){return fitCandidate(a.map(r=>({...r,altmax:r.altmax*100,altmin:r.altmin*100,period:0,source_period:0})))}
 function forecast(a,train){const m=fit(train);return new Map(a.map(r=>[r,m.predict(r)]))}
 const pred=forecast(rows,tr),oof=new Map,lofo=new Map,lofoTime=new Map;
 for(const f of sets){const held=rows.filter(r=>r.set_id===f),train=rows.filter(r=>r.set_id!==f),earlier=tr.filter(r=>r.set_id!==f);for(const [r,p] of forecast(held,train))lofo.set(r,p);for(const [r,p] of forecast(held,earlier))lofoTime.set(r,p);for(const r of tr.filter(r=>r.set_id===f))oof.set(r,lofoTime.get(r))}
 const fixed={ht:.55,hs:.74,nt:.40,ns:.75,upperT:.76,upperS:.89};
 function label(r,p,c,mode){
  if(mode==="baseline"){if(r.rating<50&&!r.late)return "easy";if(r.rating>=50&&r.rating<65)return "split";if(r.rating>=65&&r.rating<80&&r.normal_count>=1)return "normal";if(r.rating>=80&&r.late&&r.hard_count>=2)return "hard";return "out"}
  if(r.rating>=50&&r.rating<65)return "split";
  if(r.rating<50)return r.late?"out":"easy";
  if(r.late&&r.hard_count>=2&&!r.near_tie&&r.downside>0&&p.t<=c.ht&&p.s<=c.hs)return "hard";
  if(r.normal_count>=1&&p.t>=c.nt&&p.t<=c.upperT&&p.s>=c.ns&&p.s<=c.upperS)return "normal";
  return "out";
 }
 const stat=a=>a.length?{n:a.length,answers:sum(a,r=>r.n),t:rnd(sum(a,r=>r.t)/a.length),s:rnd(sum(a,r=>r.s)/a.length),at:rnd(100*sum(a,r=>r.tm)/sum(a,r=>r.n)),as:rnd(sum(a,r=>r.earned)/sum(a,r=>r.n))}:{n:0};
 function group(a,p,c,mode){const g={easy:[],normal:[],hard:[],split:[],out:[]};for(const r of a)g[label(r,p?.get(r),c,mode)].push(r);return g}
 function match(g){const cells=[];for(const f of sets){const M=stat(g.normal.filter(r=>r.set_id===f)),H=stat(g.hard.filter(r=>r.set_id===f));if(M.n>=3&&H.n>=3)cells.push({set:f,n:M.n,h:H.n,dt:rnd(M.t-H.t),ds:rnd(M.s-H.s)})}return {cells,dt:cells.length?rnd(sum(cells,r=>r.dt)/cells.length):null,ds:cells.length?rnd(sum(cells,r=>r.ds)/cells.length):null,positive:cells.filter(r=>r.dt>0&&r.ds>0).length}}
 function summary(g){const v=Object.fromEntries(Object.entries(g).map(([k,a])=>[k,stat(a)]));v.normal_late=stat(g.normal.filter(r=>r.late));v.combined=stat([...g.normal,...g.split]);v.matched=match(g);v.mix=[1,2].map(n=>({split:n,t:rnd(((5-n)*v.normal.t+n*v.split.t)/5),s:rnd(((5-n)*v.normal.s+n*v.split.s)/5)}));return v}
 function ci(g){
 const sources=new Map;for(const [i,k] of ["easy","normal","hard"].entries())for(const r of g[k]){const a=sources.get(r.source_group)||Array(9).fill(0);a[i*3]++;a[i*3+1]+=r.t;a[i*3+2]+=r.s;sources.set(r.source_group,a)}
 const z=[...sources.values()],d=[[],[],[],[]];let seed=1986;for(let n=0;n<1500;n++){let a=Array(9).fill(0);for(let i=0;i<z.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const v=z[Math.floor(seed/4294967296*z.length)];for(let j=0;j<9;j++)a[j]+=v[j]}if(!a[0]||!a[3]||!a[6])continue;[a[1]/a[0]-a[4]/a[3],a[4]/a[3]-a[7]/a[6],a[2]/a[0]-a[5]/a[3],a[5]/a[3]-a[8]/a[6]].forEach((v,j)=>d[j].push(v))}return d.map(a=>{a.sort((x,y)=>x-y);return a.length?[rnd(a[Math.floor(.025*a.length)]),rnd(a[Math.floor(.975*a.length)])]:null})}
 // Threshold selection uses only earlier, whole-format-out predictions.
 const candidates=[];
 for(const ht of [.50,.55,.60,.65])for(const hs of [.68,.71,.74,.77])for(const nt of [.40,.46,.52,.58])for(const ns of [.72,.75,.78,.81]){
  const c={ht,hs,nt,ns,upperT:.80,upperS:.92},g=group(tr,oof,c),E=stat(g.easy),M=stat(g.normal),H=stat(g.hard),L=stat(g.normal.filter(r=>r.late)),m=match(g);if(Math.min(E.n,M.n,H.n)<15||L.n<6||m.cells.length<2)continue;
  const dt=Math.min(E.t-M.t,M.t-H.t,L.t-H.t,m.dt),ds=Math.min(E.s-M.s,M.s-H.s,L.s-H.s,m.ds);
  if(dt<3||ds<2)continue;
  const merit=Math.min(M.n,H.n)+.15*(M.n+H.n)+2*Math.min(12,dt)+4*Math.min(8,ds);
  candidates.push({c,merit:rnd(merit),dt:rnd(dt),ds:rnd(ds),train:{easy:E,normal:M,hard:H,normal_late:L,matched:m}});
 }
 candidates.sort((a,b)=>b.merit-a.merit);
 const evals=(c,mode)=>{const g=group(later,pred,c,mode),h=group(rows,lofo,c,mode),j=group(later,lofoTime,c,mode);return {later:summary(g),later_ci:ci(g),held:summary(h),held_ci:ci(h),held_later:summary(j),held_later_ci:ci(j)}};
 const alternatives=[{name:"preserve-fixed",c:fixed},{name:"preserve-stronger-normal",c:{...fixed,nt:.46,ns:.78,upperT:.80,upperS:.92}},...candidates.slice(0,3).map((v,i)=>({name:"train-selected-"+i,c:v.c,train:v.train}))];
 return {cohort:{n:rows.length,tr:tr.length,later:later.length,sets:sets.length},baseline:evals(fixed,"baseline"),candidates:alternatives.map(v=>({...v,...evals(v.c)})),feasible:candidates.length,frozen:(()=>{const m=fit(tr);return {t:m.t,m:m.m}})()};
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:300000});await client.connect();
 try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');const panel=await client.query(PANEL_SQL);const report=finalThresholdStudy(panel.rows,fitCandidate);await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2))}finally{await client.end()}
}
