#!/usr/bin/env node
// #1986 transfer to unseen regular sets; retain Cube-specific shared calibration.
// Independent regular-format leave-one-out, earlier-only fit for later unseen-set cells.
// Exploratory floor sensitivity and observed competing-good-choice validation.
import {Client} from 'pg';
import {FULL_CHOICE_SQL} from './packone-player-difficulty-full-choice-panel.mjs';
export function transferStudy(input,arm="context"){
 const sum=(a,f)=>a.reduce((s,x)=>s+f(x),0),rnd=(v,d=1)=>Number.isFinite(v)?+v.toFixed(d):null;
 const parse=x=>typeof x==="string"?JSON.parse(x):x;
 const col=s=>[...new Set((String(s||"").match(/\{[^}]+\}/g)||[]).flatMap(x=>[...x].filter(c=>"WUBRG".includes(c))))];
 const mv=s=>(String(s||"").match(/\{[^}]+\}/g)||[]).reduce((v,x)=>v+(/^\{\d+\}$/.test(x)?+x.slice(1,-1):x==="{X}"?0:x.startsWith("{2/")?2:1),0);
 const rows=input.map(o=>{
  const r=Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==="string"&&!["set_id","cells","cards","pool"].includes(k)?Number(v):v]));
  r.cells=parse(r.cells);r.round=r.pick_number-(r.set_id==="powered-cube"?1:0);r.late=r.round>=6;r.cube=+(r.set_id==="powered-cube");r.t=r.tm/r.n;r.s=r.earned/r.n/100;
  const pool=parse(r.pool),colors=Object.fromEntries([..."WUBRG"].map(c=>[c,sum(pool,x=>+col(x).includes(c))])),pmax=Math.max(1,...Object.values(colors)),stage=r.round/8;
  r.cards=parse(r.cards).map(([p,g,t,rarity,mana,type,cells])=>{
   const C=col(mana),R=String(rarity).toLowerCase(),T=String(type||"").toLowerCase(),fit=C.length?sum(C,c=>colors[c]/pmax)/C.length:0,l=Math.log(Math.max(1e-6,p)),rare=+(R==="rare"||R==="mythic"),uncommon=+(R==="uncommon"),creature=+T.includes("creature"),land=+T.includes("land"),spell=+(/instant|sorcery/.test(T)),off=+(C.length>0&&pool.length>0&&C.every(c=>!colors[c])),cmc=Math.min(10,mv(mana))/5;
   return {p:+p,g:g/100,t:!!t,cells,n:sum(cells,c=>+c[2]),x:[l,+t,g/100,l*l/20,r.findability*Number(t),r.expected*Number(t),rare,uncommon,creature,land,spell,fit,fit*stage,off,+(C.length>1),cmc,stage*l,stage*Number(t),r.cube*l,r.cube*Number(t),r.cube*rare,r.cube*land,r.cube*fit]};
  });
  if(sum(r.cards,c=>c.n)!==r.n||sum(r.cards,c=>c.t?c.n:0)!==r.tm||Math.round(100*sum(r.cards,c=>c.g*c.n))!==r.earned)throw Error("Card count / score mismatch");
  return r;
 });
 const specs={
  temperature:{fields:[0]},
  shape:{fields:[0,1,2,3,4,5]},
  context:{fields:Array.from({length:18},(_,i)=>i)},
  cube:{fields:Array.from({length:23},(_,i)=>i)},
  "context-all":{fields:Array.from({length:18},(_,i)=>i),all:true},
  "cube-all":{fields:Array.from({length:23},(_,i)=>i),all:true}
 };
 const sp=specs[arm];if(!sp)throw Error("Unknown arm");
 function aggregate(r,filter){const cells=r.cells.filter(filter);if(!cells.length)return null;const n=sum(cells,c=>+c[2]),tm=sum(cells,c=>+c[3]),earned=sum(cells,c=>+c[4]);const cards=r.cards.map(c=>({...c,cells:c.cells.filter(filter),n:sum(c.cells.filter(filter),x=>+x[2])}));return {...r,cells,cards,n,tm,earned,t:tm/n,s:earned/n/100}}
 const train=rows.map(r=>aggregate(r,c=>+c[1]===0)).filter(Boolean),later=rows.filter(r=>r.source_period>0).map(r=>aggregate(r,c=>+c[1]>0)).filter(Boolean),seenLater=rows.filter(r=>r.source_period===0).map(r=>aggregate(r,c=>+c[1]>0)).filter(Boolean);
 // Conditional logit, convex likelihood with L2 penalty. Center each
 // choice feature within the pack; invariant to choice-set constants.
 // Backtracking L-BFGS, analytic gradient; no gradient instability at high d.
 function fit(input){
  const a=input.filter(r=>sp.all||r.eligible),fields=sp.fields,d=fields.length,reg=.01,A=sum(a,r=>r.cards.length),N=sum(a,r=>r.n);
  const sd=new Float64Array(d);for(const r of a){const means=fields.map(k=>sum(r.cards,c=>c.x[k])/r.cards.length);for(const c of r.cards)for(let k=0;k<d;k++)sd[k]+=(c.x[fields[k]]-means[k])**2/A;}
  for(let k=0;k<d;k++)sd[k]=Math.max(.02,Math.sqrt(sd[k]));
  const pack=r=>{const m=fields.map(k=>sum(r.cards,c=>c.x[k])/r.cards.length),x=new Float64Array(r.cards.length*d);for(let j=0;j<r.cards.length;j++)for(let k=0;k<d;k++)x[j*d+k]=(r.cards[j].x[fields[k]]-m[k])/sd[k];return {x,n:r.n,y:r.cards.map(c=>c.n),length:r.cards.length}};
  const data=a.map(pack),dot=(a,b)=>{let z=0;for(let k=0;k<a.length;k++)z+=a[k]*b[k];return z},sub=(a,b)=>Float64Array.from(a,(v,k)=>v-b[k]),maxAbs=a=>Math.max(...a.map(Math.abs));
  function prob(x,w,len){const z=new Float64Array(len);let top=-Infinity;for(let j=0;j<len;j++){let v=0;for(let k=0;k<d;k++)v+=x[j*d+k]*w[k];z[j]=v;if(v>top)top=v}let tot=0;for(let j=0;j<len;j++){z[j]=Math.exp(z[j]-top);tot+=z[j]}for(let j=0;j<len;j++)z[j]/=tot;return z}
  function objective(w){let loss=0;const g=new Float64Array(d);for(const {x,n,y,length} of data){const p=prob(x,w,length);for(let j=0;j<length;j++){if(y[j])loss-=y[j]*Math.log(Math.max(1e-30,p[j]))/N;const e=(n*p[j]-y[j])/N;for(let k=0;k<d;k++)g[k]+=e*x[j*d+k]}}for(let k=0;k<d;k++){loss+=reg*w[k]*w[k]/2;g[k]+=reg*w[k]}return {loss,g}}
  let w=new Float64Array(d),v=objective(w),iterations=0;const hist=[];
  for(let i=0;i<65&&maxAbs(v.g)>1e-6;i++){
   let q=Float64Array.from(v.g),alpha=[];for(let j=hist.length-1;j>=0;j--){const h=hist[j];alpha[j]=h.rho*dot(h.s,q);for(let k=0;k<d;k++)q[k]-=alpha[j]*h.y[k]}
   const h=hist.at(-1),scale=h?dot(h.s,h.y)/Math.max(1e-16,dot(h.y,h.y)):1;let dir=Float64Array.from(q,x=>x*scale);
   for(let j=0;j<hist.length;j++){const h=hist[j],b=h.rho*dot(h.y,dir);for(let k=0;k<d;k++)dir[k]+=h.s[k]*(alpha[j]-b)}dir=dir.map(x=>-x);
   if(dot(dir,v.g)>=0)dir=v.g.map(x=>-x);
   let step=1,next,wn;for(let j=0;j<24;j++){wn=Float64Array.from(w,(x,k)=>x+step*dir[k]);next=objective(wn);if(next.loss<=v.loss+1e-4*step*dot(dir,v.g))break;step/=2;next=null}
   if(!next)break;const s=sub(wn,w),y=sub(next.g,v.g),sy=dot(s,y);if(sy>1e-12){hist.push({s,y,rho:1/sy});if(hist.length>8)hist.shift()}w=wn;v=next;iterations++;
  }
  const predict=r=>{const ps=prob(pack(r).x,w,r.cards.length);let t=0,s=0,bad=0,altGood=0,good=0,goodMass=0,top=0,entropy=0;for(let j=0;j<ps.length;j++){const c=r.cards[j],p=ps[j];if(c.t)t=p;else if(c.g>=.75)altGood=Math.max(altGood,p);s+=c.g*p;if(c.g<.50)bad+=p;if(c.g>=.75){goodMass+=p;if(p>=.15)good++}top=Math.max(top,p);entropy-=p*Math.log(Math.max(p,1e-30))}return {t,s,bad,altGood,good,goodMass,top,entropy,ps}};
  return {predict,diagnostics:{iterations,gradient:maxAbs(v.g),loss:v.loss,fields,sd:[...sd],w:[...w]}};
 }
 const fold=r=>r.source_group%5;
 function cross(a){const out=new Map,diagnostics=[];for(let f=0;f<5;f++){const m=fit(a.filter(r=>fold(r)!==f));diagnostics.push(m.diagnostics);for(const r of a.filter(r=>fold(r)===f))out.set(r,m.predict(r))}return {p:r=>out.get(r),diagnostics}}
 const full=cross(rows),m=fit(train),pLater=r=>m.predict(r);
 function stat(a){const n=sum(a,r=>r.n);return n?{puzzles:a.length,answers:n,t:rnd(100*sum(a,r=>r.tm)/n),s:rnd(sum(a,r=>r.earned)/n),pt:rnd(100*sum(a,r=>r.t)/a.length),ps:rnd(100*sum(a,r=>r.s)/a.length)}:{puzzles:0,answers:0,t:null,s:null,pt:null,ps:null}}
 function metric(a,p){const N=sum(a,r=>r.n);return {t_mae:rnd(100*sum(a,r=>Math.abs(p(r).t-r.t))/a.length,2),s_mae:rnd(100*sum(a,r=>Math.abs(p(r).s-r.s))/a.length,2),t_bias:rnd(100*sum(a,r=>r.n*(p(r).t-r.t))/N,2),s_bias:rnd(100*sum(a,r=>r.n*(p(r).s-r.s))/N,2),brier:rnd(sum(a,r=>r.tm*(1-p(r).t)**2+(r.n-r.tm)*p(r).t**2)/N,4),choice_logloss:rnd(-sum(a,r=>sum(r.cards,(c)=>c.n*Math.log(Math.max(1e-30,p(r).ps[r.cards.indexOf(c)]))))/N,4)}}
 const base={et:.65,es:.80,ht:.55,hs:.74,nt:.40,ns:.75,ut:.76,us:.89,splitT:.60,splitS:.78,splitAlt:.15,splitMode:"human",floor:.12,hardFrom:6,hardTo:8};
 function label(r,p,c){
  if(r.cards.length<4||r.findability<c.floor)return "ineligible";
  if(r.round<1||r.round>8)return "out";
  if(!r.late&&p.t>=c.et&&p.s>=c.es)return "easy";
  if(r.round>=c.hardFrom&&r.round<=c.hardTo&&p.t<=c.ht&&p.s<=c.hs)return "hard";
  if(p.t<=c.splitT&&p.s>=c.splitS&&(c.splitMode==="raw"?r.good>=2:p.t>=.15&&p.altGood>=c.splitAlt&&p.good>=2&&p.top<=.70))return "split";
  if(p.t>=c.nt&&p.t<=c.ut&&p.s>=c.ns&&p.s<=c.us)return "normal";
  return "out";
 }
 function group(a,p,c){const g={easy:[],normal:[],hard:[],split:[],out:[],ineligible:[]};for(const r of a)g[label(r,p(r),c)].push(r);return g}
 function summarize(g){return Object.fromEntries(Object.entries(g).map(([k,a])=>[k,stat(a)]))}
 function env(g){return Object.fromEntries(["mixed","latest","powered-cube"].map(e=>[e,Object.fromEntries(Object.entries(g).map(([k,a])=>[k,stat(a.map(r=>aggregate(r,c=>c[0]===e)).filter(Boolean))]))]))}
 function ci(g){const M=new Map;for(const [i,b] of ["easy","normal","hard"].entries())for(const r of g[b]){const v=M.get(r.source_group)||new Float64Array(18);let j=i*6;v[j]+=r.n;v[j+1]+=r.tm;v[j+2]+=r.earned;v[j+3]++;v[j+4]+=100*r.t;v[j+5]+=100*r.s;M.set(r.source_group,v)}const a=[...M.values()],d=Array.from({length:8},()=>[]);let seed=1986;for(let it=0;it<1200;it++){const v=new Float64Array(18);for(let i=0;i<a.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const x=a[Math.floor(seed/4294967296*a.length)];for(let j=0;j<18;j++)v[j]+=x[j]}if(!v[0]||!v[6]||!v[12])continue;const t=[0,6,12].map(i=>100*v[i+1]/v[i]),s=[0,6,12].map(i=>v[i+2]/v[i]),pt=[0,6,12].map(i=>v[i+4]/v[i+3]),ps=[0,6,12].map(i=>v[i+5]/v[i+3]);[t[0]-t[1],t[1]-t[2],s[0]-s[1],s[1]-s[2],pt[0]-pt[1],pt[1]-pt[2],ps[0]-ps[1],ps[1]-ps[2]].forEach((x,i)=>d[i].push(x))}return d.map(a=>{a.sort((x,y)=>x-y);return a.length?[rnd(a[Math.floor(.025*a.length)]),rnd(a[Math.floor(.975*a.length)])]:null})}

 // Evaluate each unseen regular format independently; Cube calibration is
 // learned on training Cube sources (Cube is a persistent distinct format).
 const regular=[...new Set(rows.filter(r=>!r.cube).map(r=>r.set_id))].sort(),out=new Map,coldLater=new Map,convergence=[];
 for(const f of regular){const held=rows.filter(r=>r.set_id===f),trainAll=rows.filter(r=>r.set_id!==f),early=train.filter(r=>r.set_id!==f),fa=fit(trainAll),fe=fit(early);convergence.push({set:f,all:fa.diagnostics.gradient,early:fe.diagnostics.gradient});for(const r of held)out.set(r,fa.predict(r));for(const r of later.filter(r=>r.set_id===f))coldLater.set(r,fe.predict(r))}
 const cold=rows.filter(r=>!r.cube),cl=later.filter(r=>!r.cube),coldP=r=>out.get(r),clP=r=>coldLater.get(r);
 const configs=[["fixed",base],["floor-09",{...base,floor:.09}],["floor-06",{...base,floor:.06}],["no-floor",{...base,floor:0}],["human-floor",{...base,floor:0,humanFloor:.15}]];
 function groups2(a,p,c){const g={easy:[],normal:[],hard:[],split:[],out:[],ineligible:[]};for(const r of a){const pred=p(r),b=c.humanFloor&&pred.t<c.humanFloor?"ineligible":label(r,pred,c);g[b].push(r)}return g}
 function splitDetail(a){const N=sum(a,r=>r.n),observed=a.map(r=>{const t=r.tm/r.n,alt=Math.max(0,...r.cards.filter(c=>!c.t&&c.g>=.75).map(c=>c.n/r.n)),high=sum(r.cards,c=>c.g>=.75?c.n/r.n:0),good=r.cards.filter(c=>c.g>=.75&&c.n/r.n>=.15).length;return {n:r.n,t,alt,high,good,competitive:t>=.15&&alt>=.15,plural:good>=2}});return {puzzles:a.length,answers:N,actualTopGoodAlternative:rnd(100*sum(observed,v=>v.n*v.alt)/N),actualHighGradeChoice:rnd(100*sum(observed,v=>v.n*v.high)/N),trophyAndAlternative15:rnd(100*sum(observed,v=>v.n*Number(v.competitive))/N),twoGoodChoices15:rnd(100*sum(observed,v=>v.n*Number(v.plural))/N)}}
 function result(a,p,c){const g=groups2(a,p,c);return {all:summarize(g),ci:ci(g),split:splitDetail(g.split),hardNewBelow12:stat(g.hard.filter(r=>r.findability<.12)),splitNewBelow12:stat(g.split.filter(r=>r.findability<.12))}}
 const original=rows.filter(r=>r.eligible&&r.rating>=50&&r.rating<65&&r.round>=1&&r.round<=8);
 const policies=configs.map(([name,c])=>({name,c,full:result(rows,full.p,c),later:result(later,pLater,c),unseen:result(cold,coldP,c),unseen_later:result(cl,clP,c)}));
 return {arm,cohort:{unseen:stat(cold),unseenLater:stat(cl)},convergence,errors:{unseen:metric(cold,coldP),unseenLater:metric(cl,clP)},originalSplit:splitDetail(original),policies};
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:300000});await client.connect();
 try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');const panel=await client.query(FULL_CHOICE_SQL);const report=transferStudy(panel.rows,process.argv[2]||'cube');await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2))}finally{await client.end()}
}
