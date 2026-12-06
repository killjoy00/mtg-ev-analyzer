#!/usr/bin/env node
// #1986 final exploratory audit. Frozen V7, same day panel and source splits.
// No individual identities, puzzle IDs, or answers in report. No DB writes.
// Historical holdout has been examined before; do not claim confirmation.
import {Client} from 'pg';
import {environmentCalibration} from './packone-player-difficulty-environment-study.mjs';
import {DAY_CHOICE_SQL} from './packone-player-difficulty-day-choice-panel.mjs';
export const RELEASE_ORDER_SQL = `SELECT DISTINCT release_date::text release_date FROM draft_run_environment_policy WHERE set_id<>'powered-cube' AND regular_run AND release_date IS NOT NULL ORDER BY 1`;
export function finalModelAudit(input, mode='all', releaseDates=[]){
 if(mode==='rank'&&!releaseDates.length)throw Error('Historical release dates required');
 const sum=(a,f)=>a.reduce((s,r)=>s+f(r),0), rd=(v,d=2)=>Number.isFinite(v)?+v.toFixed(d):null, clip=(v,a,b)=>Math.max(a,Math.min(b,v));
 const metric=(a,p)=>{
  if(!a.length)return null;
  const N=sum(a,r=>r.n), hi=a.filter(r=>r.n>=50), H=sum(hi,r=>r.n), tnoise=r=>r.t*(1-r.t)/(r.n-1), snoise=r=>(sum(r.cards,c=>c.n*c.g*c.g)/r.n-r.s*r.s)/(r.n-1);
  const err=(k,n)=>H?rd(100*Math.sqrt(Math.max(0,sum(hi,r=>r.n*((p(r)[k]-r[k])**2-n(r)))/H))):null;
  return {cells:a.length,puzzles:new Set(a.map(r=>r.id)).size,answers:N,t:rd(100*sum(a,r=>r.tm)/N),s:rd(sum(a,r=>r.earned)/N),biasT:rd(100*sum(a,r=>r.n*(p(r).t-r.t))/N),biasS:rd(100*sum(a,r=>r.n*(p(r).s-r.s))/N),brier:rd(sum(a,r=>r.tm*(1-p(r).t)**2+(r.n-r.tm)*p(r).t**2)/N,5),scoreMSE:rd(10000*sum(a,r=>sum(r.cards,c=>c.n*(c.g-p(r).s)**2))/N),rmseT:err('t',tnoise),rmseS:err('s',snoise),logloss:p(a[0]).ps?rd(-sum(a,r=>sum(r.cards,(c)=>c.n*Math.log(Math.max(1e-30,p(r).ps[r.cards.indexOf(c)]))))/N,5):null};
 };
 const compare=(rows,p)=>({all:metric(rows,p),main:metric(rows.filter(r=>r.environment==='mixed'),p),latest:metric(rows.filter(r=>r.environment==='latest'),p),cube:metric(rows.filter(r=>r.environment==='powered-cube'),p)});
 const ageDays=r=>Math.round((Date.parse(r.day)-Date.parse(r.release))/86400000);
 const ageBands=[['0–60',0,60],['61–120',61,120],['121–365',121,365],['366–730',366,730],['731+',731,100000]];
 const mainGroups=(rows,p)=>{const a=rows.filter(r=>r.environment==='mixed'&&!r.cube);return {bands:Object.fromEntries(ageBands.map(([k,l,h])=>[k,metric(a.filter(r=>ageDays(r)>=l&&ageDays(r)<=h),p)])),sets:Object.fromEntries([...new Set(a.map(r=>r.set))].sort().map(k=>[k,metric(a.filter(r=>r.set===k),p)]))}};
 const overlap=(rows,p,key)=>{
  const bins=new Map;for(const r of rows.filter(r=>r.environment==='mixed'||r.environment==='latest')){const k=key(r),b=bins.get(k)||{mixed:[],latest:[]};b[r.environment].push(r);bins.set(k,b)}
  const comparable=[...bins.values()].filter(b=>b.mixed.length&&b.latest.length),stats=a=>{const n=sum(a,r=>r.n);return {n,t:100*sum(a,r=>r.tm)/n,s:sum(a,r=>r.earned)/n,pt:100*sum(a,r=>r.n*p(r).t)/n,ps:100*sum(a,r=>r.n*p(r).s)/n}};
  const pairs=comparable.map(b=>({a:stats(b.mixed),b:stats(b.latest)})),W=sum(pairs,v=>Math.min(v.a.n,v.b.n));if(!W)return null;
  const gap=k=>rd(sum(pairs,v=>Math.min(v.a.n,v.b.n)*(v.b[k]-v.a[k]))/W);
  return {groups:pairs.length,mainAnswers:sum(pairs,v=>v.a.n),latestAnswers:sum(pairs,v=>v.b.n),weight:W,actualT:gap('t'),actualS:gap('s'),predT:gap('pt'),predS:gap('ps'),unexplainedT:rd(gap('t')-gap('pt')),unexplainedS:rd(gap('s')-gap('ps'))};
 };
 const rankAudit=(rows,p)=>({rankGroups:Object.fromEntries(['mixed','latest'].map(e=>[e,Object.fromEntries([0,1,2,'3+'].map(k=>[k,metric(rows.filter(r=>r.environment===e&&(k==='3+'?r.rank>=3:r.rank===k)),p)]))])),sameSetWeek:overlap(rows,p,r=>r.set+':'+Math.floor((Date.parse(r.day)/86400000+3)/7)),samePuzzle:overlap(rows,p,r=>r.id)});
 const residuals=(rows,p)=>{
  const a=rows.filter(r=>r.n>=50);
  const group=(name,test)=>{const b=a.filter(test);if(b.length<10)return null;const N=sum(b,r=>r.n);return {name,cells:b.length,answers:N,biasT:rd(100*sum(b,r=>r.n*(p(r).t-r.t))/N),biasS:rd(100*sum(b,r=>r.n*(p(r).s-r.s))/N),absT:rd(100*sum(b,r=>r.n*Math.abs(p(r).t-r.t))/N),absS:rd(100*sum(b,r=>r.n*Math.abs(p(r).s-r.s))/N)}};
  const trophy=r=>r.cards.find(c=>c.t);
  const groups=[['rare/mythic trophy',r=>trophy(r).rare],['other trophy',r=>!trophy(r).rare],['trophy off-color',r=>trophy(r).off],['trophy not off-color',r=>!trophy(r).off],['trophy colorless',r=>trophy(r).colorless],['land trophy',r=>trophy(r).land],['rounds 1–3',r=>r.round<=3],['rounds 4–5',r=>r.round>=4&&r.round<=5],['rounds 6+',r=>r.round>=6],['raw trophy probability <.3',r=>r.find<.3],['raw trophy probability >=.3',r=>r.find>=.3],['alternative award >=80',r=>r.cards.some(c=>!c.t&&c.g>=.8)],['alternative award <80',r=>!r.cards.some(c=>!c.t&&c.g>=.8)],['Main',r=>r.environment==='mixed'],['Latest',r=>r.environment==='latest'],['Cube',r=>r.environment==='powered-cube']];
  const profile=b=>({cells:b.length,answers:sum(b,r=>r.n),biasT:rd(100*sum(b,r=>p(r).t-r.t)/b.length),biasS:rd(100*sum(b,r=>p(r).s-r.s)/b.length),rareTrophy:rd(100*sum(b,r=>trophy(r).rare)/b.length,1),offColorTrophy:rd(100*sum(b,r=>trophy(r).off)/b.length,1),lateRound:rd(100*sum(b,r=>+(r.round>=6))/b.length,1),strongAlternative:rd(100*sum(b,r=>+r.cards.some(c=>!c.t&&c.g>=.8))/b.length,1),main:rd(100*sum(b,r=>+(r.environment==='mixed'))/b.length,1),latest:rd(100*sum(b,r=>+(r.environment==='latest'))/b.length,1),cube:rd(100*sum(b,r=>+(r.environment==='powered-cube'))/b.length,1)});
  const tail=(key,sign)=>[...a].sort((x,y)=>sign*((p(y)[key]-y[key])-(p(x)[key]-x[key]))).slice(0,Math.max(1,Math.ceil(a.length*.1)));
  return {all:profile(a),groups:groups.map(([n,f])=>group(n,f)).filter(Boolean),tails:{overT:profile(tail('t',1)),underT:profile(tail('t',-1)),overS:profile(tail('s',1)),underS:profile(tail('s',-1))}};
 };
 const specs=[
  ['reference',{env:true,color:true}],['conservative-mana',{env:true,color:true,safeMana:true}],['no-mana',{env:true,color:true,noMana:true}],
  ['no-regular-age-or-env',{cubeDepth:true,color:true,noLatestColor:true}],['age-only',{age:true,color:true,noLatestColor:true}],['age-plus-env',{env:true,age:true,color:true}],
  ['no-shape',{env:true,color:true},[3,4,5]],['no-rarity',{env:true,color:true},[6,7,20]],['no-type',{env:true,color:true},[8,9,10,21]],
  ['no-depth-interactions',{env:true,color:true},[12,16,17,25,26,27,28,30]],['no-grade',{env:true,color:true},[2,5]],
  ['rank-only',{rank:true,cubeDepth:true,color:true,noLatestColor:true}],['rank-age',{rank:true,age:true,color:true,noLatestColor:true}],['rank-age-env',{rank:true,age:true,env:true,color:true}]
 ];
 function solve(A,b){const n=b.length;A=A.map((r,i)=>[...r,b[i]]);for(let k=0;k<n;k++){let m=k;for(let i=k+1;i<n;i++)if(Math.abs(A[i][k])>Math.abs(A[m][k]))m=i;[A[m],A[k]]=[A[k],A[m]];const d=A[k][k];if(Math.abs(d)<1e-12)throw Error('singular direct fit');for(let j=k;j<=n;j++)A[k][j]/=d;for(let i=0;i<n;i++)if(i!==k){const x=A[i][k];for(let j=k;j<=n;j++)A[i][j]-=x*A[k][j]}}return A.map(r=>r[n])}
 function directFeatures(r,context){const alt=r.cards.filter(c=>!c.t), a=sum(alt,c=>c.p*c.g)/Math.max(1e-10,sum(alt,c=>c.p)),lo=Math.min(...alt.map(c=>c.g)),hi=Math.max(...alt.map(c=>c.g)),l=Math.log(Math.max(.001,r.find)/Math.max(.001,1-r.find)),x=[l,r.expected,a,a*l,sum(r.cards,c=>c.g<.5?c.p:0),sum(alt,c=>c.g>=.2&&c.g<=.7?c.p:0),hi];if(context){const stage=r.round/8,latest=+(r.environment==='latest');x.push(stage,stage*l,stage*r.expected,+r.cube,+r.cube*stage,latest,latest*l,latest*r.expected,r.age,r.age*l,r.age*r.expected)}return {x,lo,hi}}
 function directFit(rows,context,all){const a=rows.filter(r=>all||r.eligible),F=a.map(r=>directFeatures(r,context)),d=F[0].x.length,mu=Array.from({length:d},(_,i)=>sum(F,r=>r.x[i])/F.length),sd=mu.map((m,i)=>Math.max(.002,Math.sqrt(sum(F,r=>(r.x[i]-m)**2)/F.length))),x=r=>[1,...r.x.map((v,i)=>(v-mu[i])/sd[i])],X=F.map(x),sig=z=>1/(1+Math.exp(-clip(z,-35,35)));
  const fit=target=>{const Y=a.map((r,i)=>{const n=target==='t'?r.n:r.n-r.tm;return [n,target==='t'?r.tm:clip((r.earned/100-r.tm-n*F[i].lo)/Math.max(.00001,F[i].hi-F[i].lo),0,n)]}),N=sum(Y,r=>r[0]),w=new Array(d+1).fill(0);
   for(let k=0;k<40;k++){const H=Array.from({length:d+1},()=>new Array(d+1).fill(0)),g=new Array(d+1).fill(0);for(let i=0;i<X.length;i++){const v=X[i],p=sig(v.reduce((s,z,j)=>s+z*w[j],0)),e=(Y[i][0]*p-Y[i][1])/N,h=Y[i][0]*p*(1-p)/N;for(let j=0;j<=d;j++){g[j]+=e*v[j];for(let l=0;l<=d;l++)H[j][l]+=h*v[j]*v[l]}}for(let j=0;j<=d;j++){H[j][j]+=j?.02:1e-8;if(j)g[j]+=.02*w[j]}const step=solve(H,g);for(let j=0;j<=d;j++)w[j]-=clip(step[j],-1,1);if(Math.max(...step.map(Math.abs))<1e-7)break}
   return f=>sig(x(f).reduce((s,z,j)=>s+z*w[j],0))};
  const t=fit('t'),m=fit('m');return r=>{const f=directFeatures(r,context),p=t(f);return {t:p,s:p+(1-p)*(f.lo+(f.hi-f.lo)*m(f))}}}
 function directAudit(rows,train,later,context,all){const p=new Map;for(let f=0;f<5;f++){const fit=directFit(rows.filter(r=>r.source%5!==f),context,all);for(const r of rows.filter(r=>r.source%5===f))p.set(r,fit(r))}const m=directFit(train,context,all);return {full:compare(rows,r=>p.get(r)),later:compare(later,m)}}
 const report={mode,models:{},direct:{},recency:{},residuals:{},rank:{}};
 for(const [name,spec,drop] of specs){
  if(mode==='rank'&&!['reference','age-only','rank-only','rank-age','rank-age-env'].includes(name))continue;
  if(mode!=='rank'&&name.startsWith('rank-'))continue;
  if(mode==='recency'&&!['reference','no-regular-age-or-env','age-only','age-plus-env'].includes(name))continue;
  if(mode==='ablation'&&['no-regular-age-or-env','age-only','age-plus-env'].includes(name))continue;
  environmentCalibration(input,name,{maxIter:150,cold:false,auditSpec:spec,releaseDates,dropFeatures:drop,onAudit:({rows,train,later,fullPredict,laterPredict,diagnostics})=>{
   const fp=new Map(rows.map(r=>[r,fullPredict(r)])),lp=new Map(later.map(r=>[r,laterPredict(r)])),p=r=>fp.get(r),q=r=>lp.get(r);
   report.models[name]={features:diagnostics.train.d,gradient:Math.max(diagnostics.train.gradient,...diagnostics.full.map(f=>f.gradient)),full:compare(rows,p),later:compare(later,q)};
   if(['reference','no-regular-age-or-env','age-only','age-plus-env'].includes(name))report.recency[name]={full:mainGroups(rows,p),later:mainGroups(later,q)};
   if(mode==='rank')report.rank[name]={full:rankAudit(rows,p),later:rankAudit(later,q)};
   if(name==='reference'){report.residuals={full:residuals(rows,p),later:residuals(later,q)};if(!['recency','rank'].includes(mode)){report.direct.prior=directAudit(rows,train,later,false,false);report.direct.all=directAudit(rows,train,later,false,true);report.direct.context=directAudit(rows,train,later,true,true)}}
  }});
 }
 return report;
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:55000});await client.connect();try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');const panel=await client.query(DAY_CHOICE_SQL);const mode=process.argv[2]||'all';const dates=mode==='rank'?(await client.query(RELEASE_ORDER_SQL)).rows.map(r=>r.release_date):[];const report=finalModelAudit(panel.rows,mode,dates);await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2))}finally{await client.end()}
}
