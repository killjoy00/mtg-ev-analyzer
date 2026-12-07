#!/usr/bin/env node
// #1986 complete persisted Daily population: source-held crossfit and
// forward temporal test. Earlier-only threshold selection; exploratory.
// No production writes or puzzle/person-level output.
import {Client} from 'pg';
import {SESSION_ANSWER_PANEL_SQL} from './packone-player-difficulty-session-answer-panel.mjs';
export function dailySlotCalibration(input){
 const sum=(a,f)=>a.reduce((s,r)=>s+f(r),0),rnd=(x,d=1)=>Number.isFinite(x)?+x.toFixed(d):null,sig=x=>1/(1+Math.exp(-Math.max(-35,Math.min(35,x))));
 const rows=input.map(o=>{const r=Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==="string"&&!["set_id","cells"].includes(k)?Number(v):v]));r.cells=typeof r.cells==="string"?JSON.parse(r.cells):r.cells;r.logfind=Math.log(Math.max(.001,r.findability)/Math.max(.001,1-r.findability));r.altmax/=100;r.altmin/=100;r.altq=r.alt_expected*r.logfind;r.round=r.pick_number-(r.set_id==="powered-cube"?1:0);r.late=r.round>=6;r.depth=r.round/8;r.depthExpected=r.depth*r.expected;r.depthFind=r.depth*r.logfind;r.cube=+(r.set_id==="powered-cube");r.t=r.tm/r.n;r.s=r.earned/r.n/100;return r});
 const fs=["logfind","expected","alt_expected","altq","downside","hard_mass","altmax"],shape=[...fs,"altmin","topdown","altprob","good","normal_mass"],stage=[...fs,"depth","depthExpected","depthFind","cube"];
 function fit(a,fields,target,sp){
 const d=fields.length,mu=fields.map(k=>sum(a,r=>r[k])/a.length),sd=fields.map((k,i)=>Math.max(.002,Math.sqrt(sum(a,r=>(r[k]-mu[i])**2)/a.length))),xs=a.map(r=>Float64Array.from([1,...fields.map((k,i)=>(r[k]-mu[i])/sd[i])])),ys=a.map(r=>{const n=target==="t"||target==="direct"?r.n:r.n-r.tm,y=target==="t"?r.tm:target==="direct"?r.earned/100:Math.max(0,Math.min(n,(r.earned/100-r.tm-n*r.altmin)/Math.max(.00001,r.altmax-r.altmin))),w=(sp.weight==="sqrt"?1/Math.sqrt(r.n):1)*(r.late?(sp.lateWeight||1):1);return [n*w,y*w]}),N=sum(ys,y=>y[0]),w=new Float64Array(d+1);
 for(let it=0;it<500;it++){const g=new Float64Array(d+1);for(let j=0;j<a.length;j++){let z=0;for(let k=0;k<=d;k++)z+=w[k]*xs[j][k];const e=(sig(z)*ys[j][0]-ys[j][1])/N;for(let k=0;k<=d;k++)g[k]+=e*xs[j][k]}for(let k=0;k<=d;k++)w[k]-=.18*(g[k]+(k?.02*w[k]:0))}
 return {fs:fields,mu,sd,w:Array.from(w),predict:r=>sig(w[0]+fields.reduce((v,k,i)=>v+w[i+1]*(r[k]-mu[i])/sd[i],0))};
 }
 function model(a,sp){
 const x=a.filter(r=>sp.all||r.eligible),fields=sp.shape==="stage"?stage:sp.shape==="shape"?shape:fs;
 const t=fit(x,fields,"t",sp),m=fit(x,fields,sp.direct?"direct":"m",sp);
 const predict=r=>{const p=t.predict(r),low=p+(1-p)*r.altmin,high=p+(1-p)*r.altmax,s=sp.direct?Math.max(low,Math.min(high,m.predict(r))):low+(high-low)*m.predict(r);return {t:p,s,miss:(s-p)/Math.max(1e-8,1-p)}};
 return {t,m,predict}
 }
 function aggregate(r,cells){if(!cells.length)return null;const n=sum(cells,c=>+c[2]),tm=sum(cells,c=>+c[3]),earned=sum(cells,c=>+c[4]);return {...r,cells,n,tm,earned,t:tm/n,s:earned/n/100}}
 const train=rows.map(r=>aggregate(r,r.cells.filter(c=>+c[1]===0))).filter(Boolean),later=rows.filter(r=>r.source_period>0).map(r=>aggregate(r,r.cells.filter(c=>+c[1]>0))).filter(Boolean),seenLater=rows.filter(r=>r.source_period===0).map(r=>aggregate(r,r.cells.filter(c=>+c[1]>0))).filter(Boolean);
 function cross(a,sp){const p=new Map;for(let i=0;i<5;i++){const m=model(a.filter(r=>r.source_group%5!==i),sp);for(const r of a.filter(r=>r.source_group%5===i))p.set(r,m.predict(r))}return r=>p.get(r)}
 const fixed={ht:.55,hs:.74,nt:.40,ns:.75,ut:.76,us:.89,hm:1};
 function label(r,p,c,slot=false,base=false){if(!r.eligible)return "ineligible";if(r.rating<50)return slot&&r.late?"out":"easy";if(r.rating<65)return "split";
 if(base){if(r.rating>=80&&(!slot||r.late)&&r.hard_count>=2)return "hard";if(r.rating<80&&r.normal_count>=1)return "normal";return "out"}
 if((!slot||r.late)&&r.hard_count>=2&&!r.near_tie&&r.downside>0&&p.t<=c.ht&&p.s<=c.hs&&p.miss<=c.hm)return "hard";
 if(r.normal_count>=1&&p.t>=c.nt&&p.t<=c.ut&&p.s>=c.ns&&p.s<=c.us)return "normal";return "out"}
 const stats=a=>{const N=sum(a,r=>r.n);return N?{puzzles:a.length,answers:N,t:rnd(100*sum(a,r=>r.tm)/N),s:rnd(sum(a,r=>r.earned)/N),pt:rnd(100*sum(a,r=>r.t)/a.length),ps:rnd(100*sum(a,r=>r.s)/a.length)}:{puzzles:0,answers:0,t:null,s:null,pt:null,ps:null}};
 function groups(a,p,c,slot,base=false){const g={easy:[],normal:[],hard:[],split:[],out:[],ineligible:[]};for(const r of a)g[label(r,p(r),c,slot,base)].push(r);return g}
 function compact(g){const out=Object.fromEntries(Object.entries(g).map(([k,a])=>[k,stats(a)]));out.lateNormal=stats(g.normal.filter(r=>r.late));out.pooled=stats([...g.normal,...g.split]);out.mix=[1,2].map(x=>({split:x,t:rnd(((5-x)*out.normal.pt+x*out.split.pt)/5),s:rnd(((5-x)*out.normal.ps+x*out.split.ps)/5)}));return out}
 function byEnv(g){return Object.fromEntries(["mixed","latest","powered-cube"].map(e=>[e,compact(Object.fromEntries(Object.entries(g).map(([k,a])=>[k,a.map(r=>aggregate(r,r.cells.filter(c=>c[0]===e))).filter(Boolean)])))]))}
 function gap(g){const E=stats(g.easy),M=stats(g.normal),H=stats(g.hard);return [E.t-M.t,M.t-H.t,E.s-M.s,M.s-H.s,E.pt-M.pt,M.pt-H.pt,E.ps-M.ps,M.ps-H.ps]}
 function ci(g){const sources=new Map;for(const [i,b] of ["easy","normal","hard"].entries())for(const r of g[b]){const v=sources.get(r.source_group)||new Float64Array(18);let j=i*6;v[j]+=r.n;v[j+1]+=r.tm;v[j+2]+=r.earned;v[j+3]++;v[j+4]+=100*r.t;v[j+5]+=100*r.s;sources.set(r.source_group,v)}const vals=[...sources.values()],d=Array.from({length:8},()=>[]);let seed=198601;for(let it=0;it<1000;it++){const a=new Float64Array(18);for(let i=0;i<vals.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const v=vals[Math.floor(seed/4294967296*vals.length)];for(let j=0;j<18;j++)a[j]+=v[j]}if(!a[0]||!a[6]||!a[12])continue;const t=[0,6,12].map(i=>100*a[i+1]/a[i]),s=[0,6,12].map(i=>a[i+2]/a[i]),pt=[0,6,12].map(i=>a[i+4]/a[i+3]),ps=[0,6,12].map(i=>a[i+5]/a[i+3]);[t[0]-t[1],t[1]-t[2],s[0]-s[1],s[1]-s[2],pt[0]-pt[1],pt[1]-pt[2],ps[0]-ps[1],ps[1]-ps[2]].forEach((v,i)=>d[i].push(v))}return d.map(a=>{a.sort((x,y)=>x-y);return a.length?[rnd(a[Math.floor(.025*a.length)]),rnd(a[Math.floor(.975*a.length)])]:null})}
 function choose(a,p){let best=null;
 for(const ht of [.50,.55,.60,.65])for(const hs of [.70,.72,.74,.76])for(const nt of [.35,.40,.45])for(const ns of [.72,.74,.75,.76])for(const hm of [1,.55,.65]){const c={ht,hs,nt,ns,ut:.78,us:.90,hm},g=groups(a,p,c,true),E=stats(g.easy),M=stats(g.normal),H=stats(g.hard),L=stats(g.normal.filter(r=>r.late));if(Math.min(M.puzzles,H.puzzles)<30||Math.min(M.answers,H.answers)<1500||L.puzzles<12)continue;const v=gap(g),t=Math.min(v[1],v[5],L.t-H.t,L.pt-H.pt),s=Math.min(v[3],v[7],L.s-H.s,L.ps-H.ps);if(t<2||s<1)continue;const objective=2*Math.min(t,15)+4*Math.min(s,8)+.025*(M.puzzles+H.puzzles);if(!best||objective>best.obj)best={c,obj:rnd(objective,3),gaps:v,lateGap:[rnd(L.t-H.t),rnd(L.s-H.s)],coverage:[M.puzzles,H.puzzles]}}
 return best}
 function errors(a,p){const n=sum(a,r=>r.n);return {t_mae:rnd(100*sum(a,r=>Math.abs(p(r).t-r.t))/a.length,2),s_mae:rnd(100*sum(a,r=>Math.abs(p(r).s-r.s))/a.length,2),t_bias:rnd(100*sum(a,r=>(p(r).t-r.t)*r.n)/n,2),s_bias:rnd(100*sum(a,r=>(p(r).s-r.s)*r.n)/n,2),brier:rnd(sum(a,r=>r.tm*(1-p(r).t)**2+(r.n-r.tm)*p(r).t**2)/n,4)}}
 const specs=[{name:"previous",shape:"miss"},{name:"all-history",shape:"miss",all:true},{name:"late-weight",shape:"miss",lateWeight:3},{name:"stage",shape:"stage"},{name:"shape",shape:"shape"},{name:"direct",shape:"miss",direct:true}];
 const result={cohort:{all:stats(rows),train:stats(train),later:stats(later),seenLater:stats(seenLater)},baseline:{all:compact(groups(rows,()=>null,fixed,false,true)),slots:compact(groups(rows,()=>null,fixed,true,true)),later:compact(groups(later,()=>null,fixed,true,true))},models:{}};
 for(const sp of specs){const p=cross(train,sp),m=model(train,sp),test=r=>m.predict(r),sel=choose(train,p),laterFixed=groups(later,test,fixed,true),allPred=cross(rows,sp),g=groups(rows,allPred,fixed,false),slots=groups(rows,allPred,fixed,true);
 const x={train_fixed:compact(groups(train,p,fixed,true)),selected:sel,later:compact(laterFixed),later_ci:ci(laterFixed),full:compact(g),full_ci:ci(g),slots:compact(slots),slots_ci:ci(slots),errors:errors(rows,allPred),lateErrors:errors(later.filter(r=>r.late),test),environment:byEnv(slots),laterEnv:byEnv(laterFixed)};
 if(sel){const j=groups(later,test,sel.c,true);x.laterSelected=compact(j);x.selectedCI=ci(j)}
 result.models[sp.name]=x;
 }
 return result;
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:300000});await client.connect();
 try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');const panel=await client.query(SESSION_ANSWER_PANEL_SQL);const report=dailySlotCalibration(panel.rows);await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2))}finally{await client.end()}
}
