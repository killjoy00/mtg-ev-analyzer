#!/usr/bin/env node
// #1986 Full Daily population, no minimum response count. Private read only.
// Source-isolated five-fold crossfit, pre-Nov18 training and new-source later test.
// Exact environment-specific counts, not puzzle membership proxies.
import {Client} from 'pg';
import {FULL_DAILY_PANEL_SQL} from './packone-player-difficulty-full-daily-panel.mjs';
export function fullDailyStudy(input){
 const sum=(a,f)=>a.reduce((s,r)=>s+f(r),0),rnd=(x,d=1)=>Number.isFinite(x)?+x.toFixed(d):null,sig=x=>1/(1+Math.exp(-Math.max(-35,Math.min(35,x))));
 const rows=input.map(o=>{const r=Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==="string"&&!["set_id","cells"].includes(k)?Number(v):v]));r.cells=typeof r.cells==="string"?JSON.parse(r.cells):r.cells;r.logfind=Math.log(Math.max(.001,r.findability)/Math.max(.001,1-r.findability));r.altmax/=100;r.altmin/=100;r.altq=r.alt_expected*r.logfind;r.round=r.pick_number-(r.set_id==="powered-cube"?1:0);r.eligible=r.findability>=.12;r.late=r.round>=6;r.t=r.tm/r.n;r.s=r.earned/r.n/100;return r});
 const features={minimal:["logfind","expected"],miss:["logfind","expected","alt_expected","altq","downside","hard_mass","altmax"]};
 function fit(a,fs,weight,target){
 const d=fs.length,mu=fs.map(k=>sum(a,r=>r[k])/a.length),sd=fs.map((k,i)=>Math.max(.002,Math.sqrt(sum(a,r=>(r[k]-mu[i])**2)/a.length))),xs=a.map(r=>Float64Array.from([1,...fs.map((k,i)=>(r[k]-mu[i])/sd[i])])),ys=a.map(r=>{const n=target==="t"?r.n:r.n-r.tm,y=target==="t"?r.tm:Math.max(0,Math.min(n,(r.earned/100-r.tm-n*r.altmin)/Math.max(.00001,r.altmax-r.altmin))),w=weight==="answer"?1:weight==="sqrt"?1/Math.sqrt(r.n):1/(20+r.n);return [n*w,y*w]}),N=sum(ys,y=>y[0]),w=new Float64Array(d+1);
 for(let it=0;it<500;it++){const g=new Float64Array(d+1);for(let j=0;j<a.length;j++){let z=0;for(let k=0;k<=d;k++)z+=w[k]*xs[j][k];const e=(sig(z)*ys[j][0]-ys[j][1])/N;for(let k=0;k<=d;k++)g[k]+=e*xs[j][k]}for(let k=0;k<=d;k++)w[k]-=.2*(g[k]+(k?.02*w[k]:0))}
 return {fs,mu,sd,w:Array.from(w),predict:r=>sig(w[0]+fs.reduce((v,k,i)=>v+w[i+1]*(r[k]-mu[i])/sd[i],0))};
 }
 function model(a,sp){const x=a.filter(r=>sp.floor==="all"||r.eligible),t=fit(x,features[sp.shape],sp.weight,"t"),m=fit(x,features[sp.shape],sp.weight,"m");return {t,m,predict:r=>{const p=t.predict(r);return {t:p,s:p+(1-p)*(r.altmin+m.predict(r)*(r.altmax-r.altmin))}}}}
 function aggregate(r,cells){if(!cells.length)return null;const n=sum(cells,c=>+c[2]),tm=sum(cells,c=>+c[3]),earned=sum(cells,c=>+c[4]);return {...r,n,tm,earned,t:tm/n,s:earned/n/100}}
 const train=rows.map(r=>aggregate(r,r.cells.filter(c=>+c[1]===0))).filter(Boolean);
 const later=rows.filter(r=>r.source_period>0).map(r=>aggregate(r,r.cells.filter(c=>+c[1]>0))).filter(Boolean);
 const seenLater=rows.filter(r=>r.source_period===0).map(r=>aggregate(r,r.cells.filter(c=>+c[1]>0))).filter(Boolean);
 const fold=r=>r.source_group%5;
 function cross(a,sp){const p=new Map;for(let i=0;i<5;i++){const m=model(a.filter(r=>fold(r)!==i),sp);for(const r of a.filter(r=>fold(r)===i))p.set(r.source_group+":"+r.pick_number+":"+r.set_id,m.predict(r))}return r=>p.get(r.source_group+":"+r.pick_number+":"+r.set_id)}
 // A source may have more than one event-specific equivalent at a pick.
 // Use object identity for OOF lookup rather than the source/pick key.
 function crossExact(a,sp){const p=new Map;for(let i=0;i<5;i++){const m=model(a.filter(r=>fold(r)!==i),sp);for(const r of a.filter(r=>fold(r)===i))p.set(r,m.predict(r))}return r=>p.get(r)}
 function label(r,p,c,slot=false,baseline=false){
  if(!r.eligible)return "below_floor";
  if(r.rating<50)return slot&&r.late?"out":"easy";
  if(r.rating<65)return "split";
  if(baseline){if(r.rating>=80&&(!slot||r.late)&&r.hard_count>=2)return "hard";if(r.rating<80&&r.normal_count>=1)return "normal";return "out"}
  if((!slot||r.late)&&r.hard_count>=2&&!r.near_tie&&r.downside>0&&p.t<=c.ht&&p.s<=c.hs)return "hard";
  if(r.normal_count>=1&&p.t>=c.nt&&p.t<=c.ut&&p.s>=c.ns&&p.s<=c.us)return "normal";
  return "out"
 }
 const fixed={ht:.55,hs:.74,nt:.40,ns:.75,ut:.76,us:.89};
 const stats=a=>{const N=sum(a,r=>r.n);return N?{puzzles:a.length,answers:N,t:rnd(100*sum(a,r=>r.tm)/N),s:rnd(sum(a,r=>r.earned)/N),pt:rnd(100*sum(a,r=>r.t)/a.length),ps:rnd(100*sum(a,r=>r.s)/a.length)}:{puzzles:0,answers:0,t:null,s:null,pt:null,ps:null}};
 function groups(a,p,c,slot,base=false){const g={easy:[],normal:[],hard:[],split:[],out:[],below_floor:[]};for(const r of a)g[label(r,p(r),c,slot,base)].push(r);return g}
 function compact(g){const out=Object.fromEntries(Object.entries(g).map(([k,a])=>[k,stats(a)]));out.pooled_medium=stats([...g.normal,...g.split]);out.planned_medium=[1,2].map(x=>({split:x,t:rnd(((5-x)*out.normal.pt+x*out.split.pt)/5),s:rnd(((5-x)*out.normal.ps+x*out.split.ps)/5)}));return out}
 function report(a,p,c,slot,base=false){const g=groups(a,p,c,slot,base),overall=compact(g),env={};for(const e of ["mixed","latest","powered-cube"]){const v=Object.fromEntries(Object.entries(g).map(([k,a])=>[k,a.map(r=>aggregate(r,r.cells.filter(c=>c[0]===e))).filter(Boolean)]));env[e]=compact(v)}return {overall,env,high_n:compact(Object.fromEntries(Object.entries(g).map(([k,a])=>[k,a.filter(r=>r.n>=50)]))),low_n:compact(Object.fromEntries(Object.entries(g).map(([k,a])=>[k,a.filter(r=>r.n<50)])))}}
 function gaps(g){const E=stats(g.easy),M=stats(g.normal),H=stats(g.hard);return [E.t-M.t,M.t-H.t,E.s-M.s,M.s-H.s,E.pt-M.pt,M.pt-H.pt,E.ps-M.ps,M.ps-H.ps]}
 function ci(g){const sources=new Map;for(const [i,b] of ["easy","normal","hard"].entries())for(const r of g[b]){const v=sources.get(r.source_group)||new Float64Array(18);let j=i*6;v[j]+=r.n;v[j+1]+=r.tm;v[j+2]+=r.earned;v[j+3]++;v[j+4]+=100*r.t;v[j+5]+=100*r.s;sources.set(r.source_group,v)}const vals=[...sources.values()],d=Array.from({length:8},()=>[]);let seed=198601;for(let it=0;it<1000;it++){const a=new Float64Array(18);for(let i=0;i<vals.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const v=vals[Math.floor(seed/4294967296*vals.length)];for(let j=0;j<18;j++)a[j]+=v[j]}if(!a[0]||!a[6]||!a[12])continue;const t=[0,6,12].map(i=>100*a[i+1]/a[i]),s=[0,6,12].map(i=>a[i+2]/a[i]),pt=[0,6,12].map(i=>a[i+4]/a[i+3]),ps=[0,6,12].map(i=>a[i+5]/a[i+3]);[t[0]-t[1],t[1]-t[2],s[0]-s[1],s[1]-s[2],pt[0]-pt[1],pt[1]-pt[2],ps[0]-ps[1],ps[1]-ps[2]].forEach((v,i)=>d[i].push(v))}return d.map(a=>{a.sort((x,y)=>x-y);return a.length?[rnd(a[Math.floor(.025*a.length)]),rnd(a[Math.floor(.975*a.length)])]:null})}
 function choose(a,p){
 let best=null;for(const ht of [.45,.50,.55,.60,.65])for(const hs of [.69,.72,.74,.76,.78])for(const nt of [.35,.40,.45,.50])for(const ns of [.70,.73,.75,.77,.79]){const c={ht,hs,nt,ns,ut:.80,us:.92},g=groups(a,p,c,true),E=stats(g.easy),M=stats(g.normal),H=stats(g.hard);if(Math.min(M.puzzles,H.puzzles)<25||Math.min(M.answers,H.answers)<1000)continue;const v=gaps(g);if(Math.min(v[0],v[1],v[4],v[5])<3||Math.min(v[2],v[3],v[6],v[7])<2)continue;
 const objective=Math.min(v[1],v[5],20)*2+Math.min(v[3],v[7],10)*4+.02*(M.puzzles+H.puzzles);
 if(!best||objective>best.objective)best={c,objective:rnd(objective,3),train:gaps(g),coverage:M.puzzles+H.puzzles};}
 return best;
 }
 function errors(a,p){const n=sum(a,r=>r.n);return {trophy_mae:rnd(100*sum(a,r=>Math.abs(p(r).t-r.t))/a.length,2),score_mae:rnd(100*sum(a,r=>Math.abs(p(r).s-r.s))/a.length,2),trophy_bias:rnd(100*sum(a,r=>(p(r).t-r.t)*r.n)/n,2),score_bias:rnd(100*sum(a,r=>(p(r).s-r.s)*r.n)/n,2),brier:rnd(sum(a,r=>r.tm*(1-p(r).t)**2+(r.n-r.tm)*p(r).t**2)/n,4)}}
 const specs=[{shape:"minimal",weight:"answer",floor:"eligible"},{shape:"miss",weight:"answer",floor:"eligible"},{shape:"miss",weight:"sqrt",floor:"eligible"},{shape:"miss",weight:"cap",floor:"eligible"},{shape:"miss",weight:"answer",floor:"all"},{shape:"miss",weight:"sqrt",floor:"all"},{shape:"miss",weight:"cap",floor:"all"}];
 const result={cohort:{all:stats(rows),train:stats(train),later:stats(later),seenLater:stats(seenLater)},baseline:{all:report(rows,()=>null,fixed,false,true),later:report(later,()=>null,fixed,true,true)},models:{}};
 for(const sp of specs){const key=[sp.shape,sp.weight,sp.floor].join("-"),p=crossExact(train,sp),m=model(train,sp),test=r=>m.predict(r),selected=choose(train,p);const g=groups(later,test,fixed,true);
 const x={train_fixed:compact(groups(train,p,fixed,true)),train_selection:selected,later_fixed:compact(g),later_ci:ci(g),error:errors(later.filter(r=>r.eligible),test)};
 if(selected){const j=groups(later,test,selected.c,true);x.later_selected=compact(j);x.selected_ci=ci(j)}
 result.models[key]=x;
 }
 // Full-history source-held folds for all puzzles, with fixed previously
 // specified thresholds. Selection is on the earlier cohort only, not all folds.
 const sp=specs[1],p=crossExact(rows,sp),m=model(train,sp),test=r=>m.predict(r);
 result.full_oof_fixed={all:report(rows,p,fixed,false),slots:report(rows,p,fixed,true),ci:ci(groups(rows,p,fixed,false)),slots_ci:ci(groups(rows,p,fixed,true)),error:errors(rows.filter(r=>r.eligible),p)};
 result.later_fixed_detail={all:report(later,test,fixed,false),slots:report(later,test,fixed,true),ci:ci(groups(later,test,fixed,false)),slots_ci:ci(groups(later,test,fixed,true))};
 return result;
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:300000});await client.connect();
 try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');const panel=await client.query(FULL_DAILY_PANEL_SQL);const report=fullDailyStudy(panel.rows);await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2))}finally{await client.end()}
}
