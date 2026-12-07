#!/usr/bin/env node
// #1986: research only. Exact eight-round slot depths; OOF threshold selection.
// Do not emit puzzle-level records or mutate the production database.
import {Client} from 'pg';
import {PANEL_SQL} from './packone-player-difficulty-continuum.mjs';
export function slotStudy(input){
 const sum=(a,f)=>a.reduce((s,r)=>s+f(r),0),rnd=(x,d=1)=>Number(x.toFixed(d)),sig=x=>1/(1+Math.exp(-Math.max(-35,Math.min(35,x))));
 const rows=input.map(o=>{const r=Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==="string"&&!["set_id","env"].includes(k)?Number(v):v]));r.logfind=Math.log(Math.max(.001,r.findability)/Math.max(.001,1-r.findability));r.altmax/=100;r.altmin/=100;r.altq=r.alt_expected*r.logfind;r.round=r.pick_number-(r.set_id==="powered-cube"?1:0);r.late=r.round>=6;r.depth=r.round/8;r.depthExpected=r.depth*r.expected;r.depthFind=r.depth*r.logfind;r.t=100*r.tm/r.n;r.s=r.earned/r.n;return r;}).filter(r=>r.round>=1&&r.round<=8);
 const specs={minimal:["logfind","expected"],miss:["logfind","expected","alt_expected","altq","downside","hard_mass","altmax"],depth:["logfind","expected","alt_expected","altq","downside","hard_mass","altmax","depth","depthExpected","depthFind"]};
 function fit(a,fs,target,weight){
 const d=fs.length,mu=fs.map(k=>sum(a,r=>r[k])/a.length),sd=fs.map((k,i)=>Math.max(.002,Math.sqrt(sum(a,r=>(r[k]-mu[i])**2)/a.length))),xs=a.map(r=>Float64Array.from([1,...fs.map((k,i)=>(r[k]-mu[i])/sd[i])])),ys=a.map(r=>{const n=target==="t"?r.n:r.n-r.tm,y=target==="t"?r.tm:Math.max(0,Math.min(n,(r.earned/100-r.tm-n*r.altmin)/Math.max(.00001,r.altmax-r.altmin))),w=weight==="equal"?1/r.n:weight==="sqrt"?1/Math.sqrt(r.n):1;return [n*w,y*w]}),N=sum(ys,y=>y[0]),w=new Float64Array(d+1);
 for(let it=0;it<600;it++){const g=new Float64Array(d+1);for(let j=0;j<a.length;j++){let z=0;for(let k=0;k<=d;k++)z+=w[k]*xs[j][k];const e=(sig(z)*ys[j][0]-ys[j][1])/N;for(let k=0;k<=d;k++)g[k]+=e*xs[j][k]}for(let k=0;k<=d;k++)w[k]-=.2*(g[k]+(k?.02*w[k]:0))}
 return {fs,mu,sd,w:Array.from(w),predict:r=>{let z=w[0];for(let i=0;i<d;i++)z+=w[i+1]*(r[fs[i]]-mu[i])/sd[i];return sig(z)}};
 }
 function fitModel(a,fs,weight){const t=fit(a,fs,"t",weight),m=fit(a,fs,"m",weight);return {t:{fs:t.fs,mu:t.mu,sd:t.sd,w:t.w},m:{fs:m.fs,mu:m.mu,sd:m.sd,w:m.w},predict:r=>{const p=t.predict(r);return {t:p,s:p+(1-p)*(r.altmin+m.predict(r)*(r.altmax-r.altmin))}}}}
 const configs=[];for(const ht of [.45,.50,.55,.60])for(const hs of [.68,.71,.74])for(const nt of [.40,.48,.54])for(const ns of [.72,.75,.78])configs.push({ht,hs,nt,ns});
 const old={ht:.55,hs:.74,nt:.40,ns:.75};
 function label(r,p,c){if(!r.late&&p.t>=.65&&p.s>=.80)return "easy";if(r.late&&p.t<=c.ht&&p.s<=c.hs&&r.hard_count>=2&&r.downside>0&&!r.near_tie)return "hard";if(r.good>=2)return "split";if(p.t>=c.nt&&p.t<=.78&&p.s>=c.ns&&p.s<=.90&&r.normal_count>=1)return "normal";return "out"}
 function current(r){if(!r.late&&r.rating<50)return "easy";if(r.late&&r.rating>=80&&r.hard_count>=2)return "hard";if(r.rating>=50&&r.rating<65)return "split";if(r.rating>=65&&r.rating<80&&r.normal_count>=1)return "normal";return "out"}
 function stat(a){if(!a.length)return {n:0};const N=sum(a,r=>r.n);return {n:a.length,answers:N,t:rnd(sum(a,r=>r.t)/a.length),s:rnd(sum(a,r=>r.s)/a.length),at:rnd(100*sum(a,r=>r.tm)/N),as:rnd(sum(a,r=>r.earned)/N)}}
 function group(a,p,c){const g={easy:[],normal:[],hard:[],split:[],out:[]};for(const r of a)g[c?label(r,p.get(r),c):current(r)].push(r);return g}
 function summary(g){const a=Object.fromEntries(Object.entries(g).map(([k,v])=>[k,stat(v)]));a.normal_late=stat(g.normal.filter(r=>r.late));a.normal_early=stat(g.normal.filter(r=>!r.late));a.combined=stat([...g.normal,...g.split]);if(a.normal.n&&a.split.n)a.mix=[1,2].map(n=>({split:n,t:rnd(((5-n)*a.normal.t+n*a.split.t)/5),s:rnd(((5-n)*a.normal.s+n*a.split.s)/5)}));return a}
 function choose(a,p){let best=null;for(const c of configs){const g=group(a,p,c),E=stat(g.easy),M=stat(g.normal),H=stat(g.hard),L=stat(g.normal.filter(r=>r.late));if(Math.min(E.n,M.n,H.n)<15||L.n<8)continue;const gt=Math.min(E.t-M.t,M.t-H.t,L.t-H.t),gs=Math.min(E.s-M.s,M.s-H.s,L.s-H.s);if(gt<5||gs<3)continue;const merit=Math.min(M.n,H.n)+.2*(M.n+H.n)+Math.min(15,gt)+2*Math.min(10,gs);if(!best||merit>best.merit)best={c,merit:rnd(merit),gt:rnd(gt),gs:rnd(gs),train:summary(g)};}return best}
 function crossPred(a,fs,weight){const p=new Map;for(let fold=0;fold<4;fold++){const held=r=>r.source_group%4===fold,m=fitModel(a.filter(r=>!held(r)),fs,weight);for(const r of a.filter(held))p.set(r,m.predict(r));}return p}
 function ci(g){const sources=new Map;for(const [i,k] of ["easy","normal","hard"].entries())for(const r of g[k]){const v=sources.get(r.source_group)||new Float64Array(12);v[i*3]++;v[i*3+1]+=r.t;v[i*3+2]+=r.s;if(k==="normal"&&r.late){v[9]++;v[10]+=r.t;v[11]+=r.s}sources.set(r.source_group,v)}const groups=[...sources.values()],d=[[],[],[],[],[],[]];let seed=1986;for(let i=0;i<1200;i++){const a=new Float64Array(12);for(let j=0;j<groups.length;j++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const v=groups[Math.floor(seed/4294967296*groups.length)];for(let k=0;k<12;k++)a[k]+=v[k]}if(!a[0]||!a[3]||!a[6]||!a[9])continue;const x=[a[1]/a[0]-a[4]/a[3],a[4]/a[3]-a[7]/a[6],a[2]/a[0]-a[5]/a[3],a[5]/a[3]-a[8]/a[6],a[10]/a[9]-a[7]/a[6],a[11]/a[9]-a[8]/a[6]];for(let k=0;k<6;k++)d[k].push(x[k])}return d.map(a=>{a.sort((x,y)=>x-y);return a.length?[rnd(a[Math.floor(.025*a.length)]),rnd(a[Math.floor(.975*a.length)])]:null})}
 const tr=rows.filter(r=>r.period===0&&r.source_period===0),late=rows.filter(r=>r.period>0&&r.period===r.source_period),v=late.filter(r=>r.period===1),latest=late.filter(r=>r.period===2);
 const result={baseline:summary(group(late,null,null)),models:{}};
 // Test source-isolated threshold selection on OOF forecasts from training only.
 for(const [name,fs] of Object.entries(specs))for(const weight of ["answer","equal"]){const key=name+"-"+weight,m=fitModel(tr,fs,weight),p=new Map(rows.map(r=>[r,m.predict(r)])),oof=crossPred(tr,fs,weight),best=choose(tr,oof),fixed=group(late,p,old);result.models[key]={fixed:{chron:summary(fixed),ci:ci(fixed)},selected:best?{threshold:best.c,train:best.train,chron:summary(group(late,p,best.c)),ci:ci(group(late,p,best.c)),validation:summary(group(v,p,best.c)),latest:summary(group(latest,p,best.c)),model:{t:m.t,m:m.m}}:null}}
 return result;
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:300000});await client.connect();
 try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ ONLY');if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');const panel=await client.query(PANEL_SQL);const report=slotStudy(panel.rows);await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2))}finally{await client.end()}
}
