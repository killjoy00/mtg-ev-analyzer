#!/usr/bin/env node
// #1986 human-performance calibration only. Frozen V7 outputs and awards.
// Environment/day cells, source-held crossfit, earlier-only fits, cold Latest.
// All-history arms are preferred research population; legacy-eligible baseline
// retained for comparability. Fixed reference difficulty rules across fit arms.
// DM alpha=30 and traffic/early weighting are separate exploratory sensitivity.
import {conservativePrintedCost as printedCost} from '../worker/player-daily-calibration.mjs';
import {releaseCalendar,rawRecency,recencyBounds,recencyTerms} from '../worker/player-daily-recency.mjs';
import {DAY_CHOICE_SQL} from './packone-player-difficulty-day-choice-panel.mjs';
export function environmentCalibration(input,arm="env-age-color",opts={}){
 const sum=(a,f)=>a.reduce((s,r)=>s+f(r),0),rnd=(v,d=2)=>Number.isFinite(v)?+v.toFixed(d):null,parse=x=>typeof x==="string"?JSON.parse(x):x,clip=(v,a,b)=>Math.max(a,Math.min(b,v)),logit=p=>Math.log(clip(p,1e-6,1-1e-6)/(1-clip(p,1e-6,1-1e-6))),sig=x=>1/(1+Math.exp(-clip(x,-35,35)));
 const color=s=>[...new Set((String(s||"").match(/\{[^}]+\}/g)||[]).flatMap(x=>[...x].filter(c=>"WUBRG".includes(c))))];
 const mana=s=>(String(s||"").match(/\{[^}]+\}/g)||[]).reduce((v,x)=>v+(/^\{\d+\}$/.test(x)?+x.slice(1,-1):x==="{X}"?0:x.startsWith("{2/")?2:1),0);

 // Player-behavior covariates, not V7's mana scoring features.
 // Printed composite costs without face/layout rules are unknown; do not
 // sum them or commit the prior pool to both face colors. For alternative
 // payment symbols distinguish possible colors from mandatory prior colors.

 const spec=opts.auditSpec||({
  "baseline":{base:true,eligible:true},"baseline-all":{base:true},"env":{env:true},"age":{age:true},"env-age":{env:true,age:true},"env-age-color":{env:true,age:true,color:true},
  "env-color":{env:true,color:true},"env-color-conservative":{env:true,color:true,safeMana:true},"env-age-color-conservative":{env:true,age:true,color:true,safeMana:true},"env-color-no-mana":{env:true,color:true,noMana:true},"env-age-color-no-shape":{env:true,age:true,color:true,prune:true},
  "env-age-color-early25":{env:true,age:true,color:true,early:.25},
  "env-age-color-cap":{env:true,age:true,color:true,cap:true},
  "env-age-color-dm":{env:true,age:true,color:true,dm:30}
 }[arm]);if(!spec)throw Error("unknown arm "+arm);
 const rows=[],byPuzzle=new Map;
 const calendar=spec.rank?releaseCalendar(opts.releaseDates):null;
 if(opts.clampRecency&&(!spec.rank||!spec.age||!spec.env||spec.prune||spec.noMana||opts.dropFeatures))throw Error('Clamps require fixed rank+age+env recipe');
 for(const [id,o] of input.entries()){
  const r={id,key:o.audit_key??null,set:String(o.set_id),pick:+o.pick_number,source:+o.source_group,sourcePeriod:+o.source_period,eligible:o.eligible===true||o.eligible==="t"||o.eligible==="true"||o.eligible===1,find:+o.findability,expected:+o.expected,rating:+o.rating,release:o.release_date,cube:o.set_id==="powered-cube",round:+o.pick_number-(o.set_id==="powered-cube"?1:0),cells:parse(o.cells),cards:parse(o.cards)};
  const pool=parse(o.pool),colors=Object.fromEntries([..."WUBRG"].map(c=>[c,sum(pool,x=>+(spec.safeMana?printedCost(x).required:color(x)).includes(c))])),pmax=Math.max(1,...Object.values(colors)),stage=r.round/8;
  const baseCards=r.cards.map(([p,g,t,rarity,manaCost,type,counts])=>{
   const parsed=printedCost(manaCost,type),C=spec.safeMana?parsed.colors:color(manaCost),R=String(rarity).toLowerCase(),T=String(type||"").toLowerCase(),l=Math.log(Math.max(1e-6,+p)),rare=+(R==="rare"||R==="mythic"),uncommon=+(R==="uncommon"),creature=+T.includes("creature"),land=+T.includes("land"),spell=+(/instant|sorcery/.test(T)),fit=spec.safeMana?(parsed.unknown||!C.length?.5:sum(parsed.options.filter(p=>p.some(s=>s.length===1&&"WUBRG".includes(s))),p=>Math.max(...p.map(s=>s.length===1&&"WUBRG".includes(s)?colors[s]/pmax:.5)))/Math.max(1,parsed.options.filter(p=>p.some(s=>s.length===1&&"WUBRG".includes(s))).length)):C.length?sum(C,c=>colors[c]/pmax)/C.length:(spec.color?.5:0),off=+(pool.length>0&&(spec.safeMana?parsed.required.length>0&&parsed.required.every(c=>!colors[c]):C.length>0&&C.every(c=>!colors[c]))),cmc=spec.safeMana?(parsed.unknown?.5:Math.min(10,parsed.mv)/5):Math.min(10,mana(manaCost))/5,trophy=+!!t;
   return {p:+p,g:g/100,t:!!t,counts:new Map(counts.map(c=>[c[0]+":"+c[3],+c[2]])),l,trophy,rare,land,fit,colorless:+(C.length===0&&(!spec.safeMana||!parsed.unknown)),unknown:+parsed.unknown,off,x:[l,trophy,g/100,l*l/20,r.find*trophy,r.expected*trophy,rare,uncommon,creature,land,spell,fit,fit*stage,off,+(C.length>1),cmc,stage*l,stage*trophy,+r.cube*l,+r.cube*trophy,+r.cube*rare,+r.cube*land,+r.cube*fit]};
  });
  const cells=[];
  for(const [environment,period,n,tm,earned,bad,historic,day,coreN,coreTM,coreEarned] of r.cells){
   const latest=+(environment==="latest"),age=r.cube?0:Math.log1p(Math.max(0,(Date.parse(day)-Date.parse(r.release))/86400000)/30);
   if(!Number.isFinite(age))throw Error("missing release date for "+r.set);
   const raw=spec.rank?rawRecency({setId:r.set,day,releaseDate:r.release,releaseDates:calendar}):null;
   const rank=raw?.rank??null,ageDays=raw?.ageDays??(r.cube?0:Math.max(0,(Date.parse(day)-Date.parse(r.release))/86400000));
   const cards=baseCards.map(c=>{let x=[...c.x];if(spec.prune)x=x.filter((v,i)=>![3,4,5].includes(i));
    // Environment constants alone cancel within the softmax. All added terms
    // interact with card-specific attributes and are available before selection.
    if(spec.env)x.push(latest*c.l,latest*c.trophy,latest*stage*c.l,latest*stage*c.trophy);
    if(spec.rank&&spec.age)x.push(...recencyTerms(raw,c.l,c.trophy,stage));
    else if(spec.age)x.push(age*c.l,age*c.trophy,age*stage*c.l,age*stage*c.trophy);
    else if(spec.rank)x.push(...recencyTerms(raw,c.l,c.trophy,stage).slice(4));
    if(spec.env||spec.age||spec.cubeDepth)x.push(+r.cube*stage*c.l,+r.cube*stage*c.trophy);
    if(spec.color){x.push(c.colorless,c.colorless*stage,+r.cube*c.colorless);if(!spec.noLatestColor)x.push(latest*c.colorless);}
    if(spec.safeMana)x.push(c.unknown);
    if(spec.noMana)x=x.filter((v,i)=>![11,12,13,14,15,22,29,30,31,32].includes(i));
    if(opts.dropFeatures)x=x.filter((v,i)=>!opts.dropFeatures.includes(i));
    return {...c,n:c.counts.get(environment+":"+day)||0,x};
   });
   const a={...r,cards,environment,period:+period,n:+n,tm:+tm,earned:+earned,day,age,ageDays,rank,coreN:coreN==null?null:+coreN,coreTM:coreTM==null?null:+coreTM,coreEarned:coreEarned==null?null:+coreEarned,early:day<"2026-10-19",t:+tm/+n,s:+earned/+n/100};
   if(sum(cards,c=>c.n)!==a.n||sum(cards,c=>c.t?c.n:0)!==a.tm||Math.round(100*sum(cards,c=>c.n*c.g))!==a.earned)throw Error("cell reconciliation");
   rows.push(a);cells.push(a);
  }
  byPuzzle.set(id,cells);
 }
 // Test hook: expose the exact training feature builder before fitting, on synthetic fixtures only.
 if(opts.featuresOnly)return rows.map(r=>({environment:r.environment,day:r.day,features:r.cards.map(c=>c.x)}));
 function fit(input){
  const a=input.filter(r=>!spec.eligible||r.eligible),d=a[0].cards[0].x.length,reg=.01,A=sum(a,r=>r.cards.length),alpha=spec.dm;
  const bounds=spec.rank?recencyBounds(a):null;
  const weight=r=>(r.early&&spec.early!=null?spec.early:1)*(spec.cap?1/(1+(r.n-1)/50):1);
  const N=sum(a,r=>weight(r)*(alpha?r.n/(1+(r.n-1)/(alpha+1)):r.n));
  const sd=new Float64Array(d);
  for(const r of a){const m=Array.from({length:d},(_,k)=>sum(r.cards,c=>c.x[k])/r.cards.length);for(const c of r.cards)for(let k=0;k<d;k++)sd[k]+=(c.x[k]-m[k])**2/A}
  for(let k=0;k<d;k++)sd[k]=Math.max(.02,Math.sqrt(sd[k]));
  const pack=r=>{const m=Array.from({length:d},(_,k)=>sum(r.cards,c=>c.x[k])/r.cards.length),x=new Float64Array(r.cards.length*d);for(let j=0;j<r.cards.length;j++)for(let k=0;k<d;k++)x[j*d+k]=(r.cards[j].x[k]-m[k])/sd[k];return {x,n:r.n,y:r.cards.map(c=>c.n),len:r.cards.length,weight:weight(r)}};
  const data=a.map(pack),dot=(a,b)=>a.reduce((v,x,i)=>v+x*b[i],0),sub=(a,b)=>Float64Array.from(a,(v,k)=>v-b[k]),maxAbs=a=>Math.max(...a.map(Math.abs));
  function probs(x,w,len){const z=new Float64Array(len);let top=-Infinity;for(let j=0;j<len;j++){let l=0;for(let k=0;k<d;k++)l+=x[j*d+k]*w[k];z[j]=l;top=Math.max(top,l)}let tot=0;for(let j=0;j<len;j++){z[j]=Math.exp(z[j]-top);tot+=z[j]}for(let j=0;j<len;j++)z[j]/=tot;return z}
  // Stable log-gamma and digamma for the Dirichlet-multinomial sensitivity.
  function lg(x){let s=0;while(x<8){s-=Math.log(x);x++}const q=1/x;return s+(x-.5)*Math.log(x)-x+.9189385332046727+q/12-q**3/360+q**5/1260-q**7/1680}
  function dg(x){let s=0;while(x<8){s-=1/x;x++}const q=1/x;return s+Math.log(x)-q/2-q*q/12+q**4/120-q**6/252+q**8/240}
  function objective(w){let loss=0;const g=new Float64Array(d);for(const {x,n,y,len,weight} of data){const p=probs(x,w,len);let dprob,avg=0;if(alpha){dprob=new Float64Array(len);for(let j=0;j<len;j++)if(y[j]){const v=Math.max(1e-20,alpha*p[j]);loss-=weight*(lg(v+y[j])-lg(v))/N;dprob[j]=-alpha*(dg(v+y[j])-dg(v));avg+=p[j]*dprob[j]}}
   for(let j=0;j<len;j++){if(!alpha&&y[j])loss-=weight*y[j]*Math.log(Math.max(1e-30,p[j]))/N;const e=weight*(alpha?p[j]*(dprob[j]-avg):n*p[j]-y[j])/N;for(let k=0;k<d;k++)g[k]+=e*x[j*d+k]}}
   for(let k=0;k<d;k++){loss+=reg*w[k]*w[k]/2;g[k]+=reg*w[k]}return {loss,g}}
  let w=new Float64Array(d),v=objective(w),iterations=0;const hist=[];
  for(let i=0;i<(opts.maxIter||100)&&maxAbs(v.g)>1e-6;i++){let q=Float64Array.from(v.g),alphas=[];for(let j=hist.length-1;j>=0;j--){const h=hist[j];alphas[j]=h.rho*dot(h.s,q);for(let k=0;k<d;k++)q[k]-=alphas[j]*h.y[k]}
   const h=hist.at(-1),scale=h?dot(h.s,h.y)/Math.max(1e-16,dot(h.y,h.y)):1;let dir=Float64Array.from(q,x=>x*scale);for(let j=0;j<hist.length;j++){const h=hist[j],b=h.rho*dot(h.y,dir);for(let k=0;k<d;k++)dir[k]+=h.s[k]*(alphas[j]-b)}dir=dir.map(x=>-x);if(dot(dir,v.g)>=0)dir=v.g.map(x=>-x);
   let step=1,next,wn;for(let j=0;j<24;j++){wn=Float64Array.from(w,(x,k)=>x+step*dir[k]);next=objective(wn);if(next.loss<=v.loss+1e-4*step*dot(dir,v.g))break;step/=2;next=null}
   if(!next)break;const s=sub(wn,w),y=sub(next.g,v.g),sy=dot(s,y);if(sy>1e-12){hist.push({s,y,rho:1/sy});if(hist.length>8)hist.shift()}w=wn;v=next;iterations++;}
  const predict=(r,unbounded=false)=>{
   // Training features and coefficients are unchanged. Only out-of-range
   // inference covariates are capped using THIS fit's training bounds.
   const raw={ageDays:r.ageDays,rank:r.rank},outOfBounds=opts.clampRecency&&!unbounded&&r.rank!==null&&(r.ageDays>bounds.maxAgeDays||r.rank>bounds.maxRank);
   const row=outOfBounds?{...r,cards:r.cards.map(c=>({...c,x:[...c.x.slice(0,27),...recencyTerms(raw,c.l,c.trophy,r.round/8,bounds),...c.x.slice(37)]}))}:r;
   const ps=probs(pack(row).x,w,r.cards.length);let t=0,s=0,altGood=0,good=0,goodMass=0,top=0,bad=0;for(let j=0;j<ps.length;j++){const c=r.cards[j],p=ps[j];if(c.t)t=p;else if(c.g>=.75)altGood=Math.max(altGood,p);s+=p*c.g;if(c.g>=.75){goodMass+=p;if(p>=.15)good++}if(c.g<.5)bad+=p;top=Math.max(top,p)}return {t,s,altGood,good,goodMass,top,bad,ps}};
  return {predict,diagnostic:{d,iterations,gradient:maxAbs(v.g),weights:[...w],sd:[...sd],training:sum(a,r=>r.n),loss:v.loss,dm:alpha||null,bounds}};
 }
 function cross(a){const out=new Map,raw=new Map,diag=[];for(let f=0;f<5;f++){const m=fit(a.filter(r=>r.source%5!==f));diag.push(m.diagnostic);for(const r of a.filter(r=>r.source%5===f)){out.set(r,m.predict(r));if(opts.clampRecency)raw.set(r,m.predict(r,true));}}return {p:r=>out.get(r),raw:r=>raw.get(r),diag}}
 const train=rows.filter(r=>r.period===0),later=rows.filter(r=>r.sourcePeriod>0&&r.period>0),oldLater=rows.filter(r=>r.sourcePeriod===0&&r.period>0);
 if(opts.fitOnly){const fitted=fit(rows);return {arm,fit:fitted.diagnostic,puzzles:new Set(rows.map(r=>r.id)).size,cells:rows.length,answers:sum(rows,r=>r.n)};}
 const m=fit(train),pLater=r=>m.predict(r),full=cross(rows);
 if(opts.onAudit)return opts.onAudit({rows,train,later,fullPredict:full.p,laterPredict:pLater,diagnostics:{full:full.diag,train:m.diagnostic}});
 const stat=a=>{const N=sum(a,r=>r.n);return N?{puzzles:new Set(a.map(r=>r.id)).size,cells:a.length,answers:N,t:rnd(100*sum(a,r=>r.tm)/N,1),s:rnd(sum(a,r=>r.earned)/N,1)}:{puzzles:0,cells:0,answers:0,t:null,s:null}};
 function logisticCalibration(a,p){let b=0,k=1;for(let iter=0;iter<30;iter++){let g0=0,g1=0,h00=1e-6,h01=0,h11=1e-6;for(const r of a){const x=logit(p(r).t),q=sig(b+k*x),err=r.tm-r.n*q,w=r.n*q*(1-q);g0+=err;g1+=err*x;h00+=w;h01+=w*x;h11+=w*x*x}const det=h00*h11-h01*h01;if(det<=0)break;const d0=(h11*g0-h01*g1)/det,d1=(h00*g1-h01*g0)/det;b+=clip(d0,-2,2);k+=clip(d1,-2,2);if(Math.abs(d0)+Math.abs(d1)<1e-7)break;}return {intercept:rnd(b,3),slope:rnd(k,3)}}
 function metric(a,p){const N=sum(a,r=>r.n);if(!N)return null;const preds=new Map(a.map(r=>[r,p(r)])),pr=r=>preds.get(r),mp=sum(a,r=>r.n*pr(r).s)/N,ms=sum(a,r=>r.earned)/N/100,hi=a.filter(r=>r.n>=50),H=sum(hi,r=>r.n);
 const tnoise=r=>r.t*(1-r.t)/(r.n-1),snoise=r=>(sum(r.cards,c=>c.n*c.g*c.g)/r.n-r.s*r.s)/(r.n-1);
 const noise=(key,fun)=>H?rnd(100*Math.sqrt(Math.max(0,sum(hi,r=>r.n*((pr(r)[key]-r[key])**2-fun(r)))/H))):null;
 return {...stat(a),biasT:rnd(100*sum(a,r=>r.n*(pr(r).t-r.t))/N),biasS:rnd(100*sum(a,r=>r.n*(pr(r).s-r.s))/N),
  brier:rnd(sum(a,r=>r.tm*(1-pr(r).t)**2+(r.n-r.tm)*pr(r).t**2)/N,4),
  logloss:rnd(-sum(a,r=>sum(r.cards,c=>c.n*Math.log(Math.max(1e-30,pr(r).ps[r.cards.indexOf(c)]))))/N,4),
  scoreRMSE:rnd(100*Math.sqrt(sum(a,r=>sum(r.cards,c=>c.n*(c.g-pr(r).s)**2))/N)),
  trophyCalibration:logisticCalibration(a,pr),
  scoreSlope:rnd(sum(a,r=>r.n*(pr(r).s-mp)*(r.s-ms))/Math.max(1e-12,sum(a,r=>r.n*(pr(r).s-mp)**2)),3),
  wellSampled:stat(hi),noiseCorrectedT:noise("t",tnoise),noiseCorrectedS:noise("s",snoise)};
 }
 function breakdown(a,p){return {all:metric(a,p),recent:metric(a.filter(r=>!r.early),p),env:Object.fromEntries(["mixed","latest","powered-cube"].map(e=>[e,metric(a.filter(r=>r.environment===e),p)]))}}
 const policy={et:.65,es:.8,nt:.4,ns:.75,ut:.76,us:.89,ht:.55,hs:.74,floor:.12,from:6};
 function label(r,p,c){if(r.cards.length<4||r.find<c.floor)return "ineligible";if(r.round<1||r.round>8)return "out";if(r.round<=5&&p.t>=c.et&&p.s>=c.es)return "easy";if(r.round>=c.from&&p.t<=c.ht&&p.s<=c.hs&&p.t>=(c.humanFloor||0)&&(!c.missCap||(p.s-p.t)/Math.max(1e-8,1-p.t)<=c.missCap))return "hard";if(p.t>=.15&&p.t<=(c.strongSplit?.55:.6)&&p.s>=.78&&p.altGood>=(c.strongSplit?.20:.15)&&p.good>=2&&p.top<=.7&&(!c.strongSplit||p.goodMass>=.75))return "split";if(p.t>=c.nt&&p.t<=c.ut&&p.s>=c.ns&&p.s<=c.us)return "normal";return "out"}
 function classify(a,p,c){const g={easy:[],normal:[],hard:[],split:[],out:[],ineligible:[]};for(const r of a)g[label(r,p(r),c)].push(r);return g}
 const summarize=g=>Object.fromEntries(Object.entries(g).map(([k,a])=>[k,stat(a)]));

 // Pigeonhole bootstrap: independently resample whole source drafts and
 // environment-days; use the product of cluster multiplicities. Conditional
 // on fitted predictions and labels; not a substitute for player clustering
 // or for a fresh confirmatory sample.
 function clustered(g,reps=1200){
  const a=["easy","normal","hard"].flatMap((k,i)=>g[k].map(r=>({r,i})));
  if(["easy","normal","hard"].some(k=>!g[k].length))return null;
  const source=[...new Set(a.map(v=>v.r.source))],days=[...new Set(a.map(v=>v.r.environment+":"+v.r.day))],S=new Map(source.map((x,i)=>[x,i])),D=new Map(days.map((x,i)=>[x,i]));
  const rows=a.map(({r,i})=>[S.get(r.source),D.get(r.environment+":"+r.day),3*i,r.n,r.tm,r.earned]);
  let seed=198604;const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
  const ds=Array.from({length:4},()=>[]);
  for(let it=0;it<reps;it++){const sw=new Uint16Array(source.length),dw=new Uint16Array(days.length),v=new Float64Array(9);
   for(let j=0;j<sw.length;j++)sw[Math.floor(rand()*sw.length)]++;
   for(let j=0;j<dw.length;j++)dw[Math.floor(rand()*dw.length)]++;
   for(const [s,d,k,n,t,earned] of rows){const w=sw[s]*dw[d];v[k]+=w*n;v[k+1]+=w*t;v[k+2]+=w*earned;}
   if(!v[0]||!v[3]||!v[6])continue;
   const t=[0,3,6].map(k=>100*v[k+1]/v[k]),s=[0,3,6].map(k=>v[k+2]/v[k]);
   [t[0]-t[1],t[1]-t[2],s[0]-s[1],s[1]-s[2]].forEach((x,i)=>ds[i].push(x));
  }
  return {sources:source.length,environmentDays:days.length,valid:ds[0].length,gaps:ds.map(a=>{a.sort((x,y)=>x-y);return a.length?[rnd(a[Math.floor(.025*a.length)],1),rnd(a[Math.floor(.975*a.length)],1)]:null})};
 }
 function cohortGroup(g,core){return Object.fromEntries(Object.entries(g).map(([k,a])=>[k,a.filter(r=>r.coreN!=null).map(r=>({...r,n:core?r.coreN:r.n-r.coreN,tm:core?r.coreTM:r.tm-r.coreTM,earned:core?r.coreEarned:r.earned-r.coreEarned})).filter(r=>r.n>0)]))}
 function splitQuality(a){const N=sum(a,r=>r.n);if(!N)return null;return {goodMass:rnd(100*sum(a,r=>sum(r.cards,c=>c.g>=.75?c.n:0))/N,1),twoGoodChoices:rnd(100*sum(a,r=>r.n*Number(r.cards.filter(c=>c.g>=.75&&c.n/r.n>=.15).length>=2))/N,1)}}
 function deepReport(g){
  const sub=e=>Object.fromEntries(Object.entries(g).map(([k,a])=>[k,a.filter(r=>r.environment===e)]));
  return {cluster:clustered(g),envCluster:Object.fromEntries(["mixed","latest","powered-cube"].map(e=>[e,clustered(sub(e))])),
   cohorts:{core:summarize(cohortGroup(g,true)),occasional:summarize(cohortGroup(g,false))},
   splitQuality:splitQuality(g.split)};
 }
 function policyReport(a,p,c){const g=classify(a,p,c);return {all:summarize(g),env:Object.fromEntries(["mixed","latest","powered-cube"].map(e=>[e,summarize(Object.fromEntries(Object.entries(g).map(([k,a])=>[k,a.filter(r=>r.environment===e)])))])),hardBelow10:stat(g.hard.filter(r=>r.n>=50&&r.t<.10)),hardWellSampled:stat(g.hard.filter(r=>r.n>=50)),deep:opts.deep?deepReport(g):undefined}}
 const policies=[["fixed",policy],["rounds2-8",{...policy,from:2}],["rounds4-8",{...policy,from:4}],["human-floor-20",{...policy,floor:0,humanFloor:.2}],["raw-and-human-floor",{...policy,humanFloor:.2}],["rounds2-8-raw-human",{...policy,from:2,humanFloor:.2}],["rounds4-8-raw-human",{...policy,from:4,humanFloor:.2}],["rounds2-8-raw-human-miss55",{...policy,from:2,humanFloor:.2,missCap:.55}],["stronger-split",{...policy,strongSplit:true}],["combined-2-8",{...policy,from:2,humanFloor:.2,strongSplit:true}],["combined-4-8",{...policy,from:4,humanFloor:.2,strongSplit:true}]];
 const selected=opts.policyNames?policies.filter(([name])=>opts.policyNames.includes(name)):policies;
 const clampReport=(a,p,q)=>{const changed=a.filter(r=>Math.abs(p(r).t-q(r).t)>1e-12||Math.abs(p(r).s-q(r).s)>1e-12);return {cells:changed.length,answers:sum(changed,r=>r.n),sets:[...new Set(changed.map(r=>r.set))].sort(),maxTrophyDelta:Math.max(0,...changed.map(r=>100*Math.abs(p(r).t-q(r).t))),maxScoreDelta:Math.max(0,...changed.map(r=>100*Math.abs(p(r).s-q(r).s))),labelChanges:Object.fromEntries(selected.map(([k,c])=>[k,changed.filter(r=>label(r,p(r),c)!==label(r,q(r),c)).length]))}};
 const clampAudit=opts.clampRecency?{full:clampReport(rows,full.p,full.raw),later:clampReport(later,pLater,r=>m.predict(r,true))}:null;
 const fixedReports=selected.map(([name,c])=>({name,c,full:policyReport(rows,full.p,c),later:policyReport(later,pLater,c)}));
 const cold= later.filter(r=>r.environment==="latest"&&!r.cube),sets=[...new Set(cold.map(r=>r.set))].sort(),pred=new Map,coldDiag=[];
 if(opts.cold!==false)for(const set of sets){const f=fit(train.filter(r=>r.set!==set));coldDiag.push({set,gradient:f.diagnostic.gradient,training:f.diagnostic.training,latestTraining:sum(train.filter(r=>r.set!==set&&r.environment==='latest'),r=>r.n)});for(const r of cold.filter(r=>r.set===set))pred.set(r,f.predict(r))}
 const coldP=r=>pred.get(r);
 const match=[];for(const [id,cells] of byPuzzle){const a=cells.filter(r=>r.environment==="mixed"),b=cells.filter(r=>r.environment==="latest");if(a.length&&b.length)match.push({a:stat(a),b:stat(b)})}
 const auditLabels=opts.auditLabels?selected.flatMap(([policy,c])=>[...rows.map(r=>({r,scope:'full',p:full.p(r)})),...later.map(r=>({r,scope:'later',p:pLater(r)}))].map(({r,scope,p})=>({key:r.key,env:r.environment,day:r.day,scope,policy,bucket:label(r,p,c),n:r.n,tm:r.tm,earned:r.earned})).filter(x=>['easy','normal','hard','split'].includes(x.bucket))):undefined;
 return {arm,auditLabels,clampAudit,cohort:{all:stat(rows),early:stat(rows.filter(r=>r.early)),train:stat(train),later:stat(later),seenLater:stat(oldLater),matchedMainLatest:match.length,matchedTotals:{main:sum(match,r=>r.a.answers),latest:sum(match,r=>r.b.answers)}},
  diagnostics:{full:full.diag.map(x=>({d:x.d,gradient:x.gradient,iterations:x.iterations,bounds:x.bounds})),train:m.diagnostic,cold:coldDiag},
  metrics:{full:breakdown(rows,full.p),later:breakdown(later,pLater),coldLatest:opts.cold!==false?metric(cold,coldP):null},policies:fixedReports,
  coldPolicy:opts.cold!==false?policyReport(cold,coldP,policy):null};
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
 const {Client}=await import('pg');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:55000});await client.connect();
 try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');const panel=await client.query(DAY_CHOICE_SQL);const report=environmentCalibration(panel.rows,process.argv[2]||'env-age-color');await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2))}finally{await client.end()}
}
