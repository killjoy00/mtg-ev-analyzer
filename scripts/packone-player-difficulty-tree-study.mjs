#!/usr/bin/env node
// #1986 fixed shallow nonlinear challenger; research only. No production writes.
import {Client} from 'pg';
import {PANEL_SQL} from './packone-player-difficulty-continuum.mjs';
export function treeStudy(input){
 const sum=(a,f)=>a.reduce((s,r)=>s+f(r),0),rnd=(x,d=1)=>+x.toFixed(d),clip=(x,l,h)=>Math.max(l,Math.min(h,x));
 const rows=input.map(o=>{const r=Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==="string"&&!["set_id","env"].includes(k)?Number(v):v]));r.round=r.pick_number-(r.set_id==="powered-cube"?1:0);r.late=r.round>=6;r.altmin/=100;r.altmax/=100;r.t=r.tm/r.n;r.s=r.earned/r.n/100;r.x=[r.findability,r.expected,r.alt_expected,r.downside,r.hard_mass,r.altmax,r.altmin,r.good,r.topdown,r.normal_count,r.hard_count,r.normal_mass,r.severe,r.continuous,r.altprob,r.round,Number(r.set_id==="powered-cube")];return r}).filter(r=>r.round>=1&&r.round<=8);
 // Shallow boosted regression stumps. Fixed 80 iterations, shrinkage .08,
 // 12 minimum rows per child; cuts at training-only feature deciles.
 function fit(a,target,weight,steps=80){
  const sizes=new Map;for(const r of a)sizes.set(r.set_id,(sizes.get(r.set_id)||0)+1);
  const W=a.map(r=>weight==="balanced"?1/Math.sqrt(sizes.get(r.set_id)):1),N=sum(W,x=>x),Y=a.map(r=>target==="t"?r.t:r.s);
  const mean=sum(Y,(y)=>0)+Y.reduce((z,y,i)=>z+W[i]*y,0)/N;
  const f=new Float64Array(a.length).fill(mean),stumps=[];
  const cuts=Array.from({length:a[0].x.length},(_,j)=>{const xs=a.map(r=>r.x[j]).sort((u,v)=>u-v);return [...new Set(Array.from({length:19},(_,i)=>xs[Math.floor((i+1)*xs.length/20)]))].map(c=>({j,c,inds:a.map((r,i)=>r.x[j]<=c?i:-1).filter(i=>i>=0)})).filter(c=>c.inds.length>=12&&a.length-c.inds.length>=12)}).flat();
  for(let step=0;step<steps;step++){const resid=Y.map((y,i)=>y-f[i]),tot=resid.reduce((z,y,i)=>z+y*W[i],0);let best=null;for(const c of cuts){let L=0,R=0;for(const i of c.inds){L+=W[i];R+=W[i]*resid[i]}const H=N-L;if(!L||!H)continue;const a=R/L,b=(tot-R)/H,gain=R*a+(tot-R)*b;if(!best||gain>best.gain)best={j:c.j,c:c.c,a,b,gain}}if(!best)break;for(let i=0;i<a.length;i++)f[i]+=.08*(a[i].x[best.j]<=best.c?best.a:best.b);stumps.push(best)}
  return {mean,stumps,predict:r=>clip(mean+sum(stumps,x=>.08*(r.x[x.j]<=x.c?x.a:x.b)),0,1)}
 }
 function joint(a,weight,steps){const t=fit(a,"t",weight,steps),s=fit(a,"s",weight,steps);return r=>{const p=t.predict(r),v=s.predict(r);return {t:p,s:clip(v,p+(1-p)*r.altmin,p+(1-p)*r.altmax)}}}
 const tr=rows.filter(r=>r.period===0&&r.source_period===0),later=rows.filter(r=>r.period>0&&r.period===r.source_period);
 const configs=[];for(const ht of [.45,.50,.55,.60])for(const hs of [.68,.71,.74,.77])for(const nt of [.40,.48,.54])for(const ns of [.72,.75,.78])configs.push({ht,hs,nt,ns});
 function label(r,p,c,keep){if(!r.late&&(keep?r.rating<50:p.t>=.65&&p.s>=.80))return "easy";if(keep&&r.rating<65)return r.rating>=50?"split":"out";if(r.late&&r.hard_count>=2&&r.downside>0&&!r.near_tie&&p.t<=c.ht&&p.s<=c.hs)return "hard";if(!keep&&r.good>=2)return "split";if(r.normal_count>=1&&p.t>=c.nt&&p.t<=.78&&p.s>=c.ns&&p.s<=.90)return "normal";return "out"}
 function group(a,p,c,keep){const g={easy:[],normal:[],hard:[],split:[],out:[]};for(const r of a)g[label(r,p.get(r),c,keep)].push(r);return g}
 function stat(a){return a.length?{n:a.length,t:rnd(100*sum(a,r=>r.t)/a.length),s:rnd(100*sum(a,r=>r.s)/a.length),at:rnd(100*sum(a,r=>r.tm)/sum(a,r=>r.n)),as:rnd(sum(a,r=>r.earned)/sum(a,r=>r.n))}:{n:0}}
 function summarize(g){const v=Object.fromEntries(Object.entries(g).map(([k,a])=>[k,stat(a)]));v.normal_late=stat(g.normal.filter(r=>r.late));v.combined=stat([...g.normal,...g.split]);return v}
 function choose(a,p,keep){let best=null;for(const c of configs){const g=group(a,p,c,keep),E=stat(g.easy),M=stat(g.normal),H=stat(g.hard),L=stat(g.normal.filter(r=>r.late));if(Math.min(E.n,M.n,H.n)<15||L.n<8)continue;const gt=Math.min(E.t-M.t,M.t-H.t,L.t-H.t),gs=Math.min(E.s-M.s,M.s-H.s,L.s-H.s);if(gt<5||gs<3)continue;const merit=Math.min(M.n,H.n)+.2*(M.n+H.n)+Math.min(15,gt)+2*Math.min(10,gs);if(!best||merit>best.merit)best={c,merit,gt:rnd(gt),gs:rnd(gs)}}return best}
 function ci(g){const sources=new Map;for(const [i,k] of ["easy","normal","hard"].entries())for(const r of g[k]){const v=sources.get(r.source_group)||new Float64Array(9);v[i*3]++;v[i*3+1]+=100*r.t;v[i*3+2]+=100*r.s;sources.set(r.source_group,v)}const groups=[...sources.values()],d=[[],[],[],[]];let seed=1986;for(let i=0;i<1000;i++){const a=new Float64Array(9);for(let j=0;j<groups.length;j++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const v=groups[Math.floor(seed/4294967296*groups.length)];for(let k=0;k<9;k++)a[k]+=v[k]}if(!a[0]||!a[3]||!a[6])continue;const x=[a[1]/a[0]-a[4]/a[3],a[4]/a[3]-a[7]/a[6],a[2]/a[0]-a[5]/a[3],a[5]/a[3]-a[8]/a[6]];for(let k=0;k<4;k++)d[k].push(x[k])}return d.map(a=>{a.sort((x,y)=>x-y);return a.length?[rnd(a[Math.floor(.025*a.length)]),rnd(a[Math.floor(.975*a.length)])]:null})}
 const folds=[...new Set(rows.map(r=>r.set_id))].sort(),report={};
 for(const weight of ["equal","balanced"]){const predict=joint(tr,weight,80),pred=new Map(rows.map(r=>[r,predict(r)])),oof=new Map,held=new Map;
  for(let f=0;f<4;f++){const train=tr.filter(r=>r.source_group%4!==f),v=tr.filter(r=>r.source_group%4===f),m=joint(train,weight,80);for(const r of v)oof.set(r,m(r))}
  // Hold out whole sets in 4 disjoint folds to keep the nonlinear challenger bounded.
  for(let f=0;f<4;f++){const ff=folds.filter((_,i)=>i%4===f),train=rows.filter(r=>!ff.includes(r.set_id)),v=rows.filter(r=>ff.includes(r.set_id)),m=joint(train,weight,80);for(const r of v)held.set(r,m(r))}
  for(const keep of [false,true]){const best=choose(tr,oof,keep),c=best?.c||{ht:.55,hs:.74,nt:.4,ns:.75},g=group(later,pred,c,keep),h=group(rows,held,c,keep);report[weight+(keep?"-preserve":"-broad")]={best,chron:summarize(g),ci:ci(g),held_exploratory:summarize(h),held_ci:ci(h),mae:[rnd(100*sum(later,r=>Math.abs(pred.get(r).t-r.t))/later.length,2),rnd(100*sum(later,r=>Math.abs(pred.get(r).s-r.s))/later.length,2)]}}
 }
 return report;
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:300000});await client.connect();
 try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');const panel=await client.query(PANEL_SQL);const report=treeStudy(panel.rows);await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2))}finally{await client.end()}
}
