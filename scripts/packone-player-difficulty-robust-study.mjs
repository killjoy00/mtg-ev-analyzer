#!/usr/bin/env node
// #1986 exploratory read-only joint target calibration and robust eligibility.
// Fixed retrospective cohort; never expose puzzle-level data.
import {Client} from 'pg';
import {PANEL_SQL} from './packone-player-difficulty-continuum.mjs';
export function robustStudy(input) {
 const sum=(a,f)=>a.reduce((s,r)=>s+f(r),0),rnd=(x,d=1)=>Number(x.toFixed(d)),sig=x=>1/(1+Math.exp(-Math.max(-35,Math.min(35,x))));
 const rows=input.map(o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==="string"&&!["set_id","env"].includes(k)?Number(v):v])));
 for(const r of rows){r.logfind=Math.log(Math.max(.001,r.findability)/Math.max(.001,1-r.findability));r.altmax/=100;r.altmin/=100;r.x2=r.logfind**2;r.e2=r.expected**2;r.int=r.logfind*r.expected;r.altq=r.alt_expected*r.logfind;r.misspen=1-r.alt_expected}
 const specs={minimal:["logfind","expected"],nonlinear:["logfind","expected","x2","e2","int"],miss:["logfind","expected","alt_expected","altq","downside","hard_mass","altmax"]};
 function fit(a,fs,target,reg=.02){
  const mu=fs.map(k=>sum(a,r=>r[k])/a.length),sd=fs.map((k,i)=>Math.max(.002,Math.sqrt(sum(a,r=>(r[k]-mu[i])**2)/a.length))),d=fs.length;
  const xs=a.map(r=>[1,...fs.map((k,i)=>(r[k]-mu[i])/sd[i])]),ys=a.map(r=>target==="t"?[r.n,r.tm]:target==="s"?[r.n,r.earned/100]:[r.n-r.tm,Math.max(0,Math.min(r.n-r.tm,(r.earned/100-r.tm-(r.n-r.tm)*r.altmin)/Math.max(.00001,r.altmax-r.altmin)))]),N=sum(ys,y=>y[0]),w=Array(d+1).fill(0);
  for(let it=0;it<600;it++){const g=Array(d+1).fill(0);for(let j=0;j<a.length;j++){let z=0;for(let k=0;k<=d;k++)z+=w[k]*xs[j][k];const e=(sig(z)*ys[j][0]-ys[j][1])/N;for(let k=0;k<=d;k++)g[k]+=e*xs[j][k]}for(let k=0;k<=d;k++)w[k]-=.2*(g[k]+(k?reg*w[k]:0))}
  return r=>sig(w[0]+sum(fs,(k)=>w[fs.indexOf(k)+1]*(r[k]-mu[fs.indexOf(k)])/sd[fs.indexOf(k)]));
 }
 function fitModel(a,fs,direct){const t=fit(a,fs,"t"),s=fit(a,fs,direct?"s":"a");return r=>{const v=t(r);return {t:v,s:direct?Math.max(v+(1-v)*r.altmin,Math.min(v+(1-v)*r.altmax,s(r))):v+(1-v)*(r.altmin+s(r)*(r.altmax-r.altmin))}}}
 function stat(a){return a.length?{n:a.length,t:rnd(100*sum(a,r=>r.tm/r.n)/a.length),s:rnd(sum(a,r=>r.earned/r.n)/a.length),at:rnd(100*sum(a,r=>r.tm)/sum(a,r=>r.n)),as:rnd(sum(a,r=>r.earned)/sum(a,r=>r.n))}:{n:0}}
 const hard=(r,p,c)=>r.hard_count>=2&&!r.near_tie&&r.downside>0&&p.t<=c.ht&&p.s<=c.hs&&(c.hshape===0||c.hshape===1&&r.good<2||c.hshape===2&&r.alt_expected<=.65);
 const classify=(r,p,c)=>{if(p.t>=.65&&p.s>=.80)return "easy";if(hard(r,p,c))return "hard";if(r.good>=2)return "split";if(r.normal_count>=1&&p.t>=c.nt&&p.t<=.76&&p.s>=c.ns&&p.s<=.89)return "normal";return "out"};
 const configs=[];for(const ht of [.35,.4,.45,.5,.55])for(const hs of [.65,.68,.71,.74])for(const nt of [.4,.48,.56])for(const ns of [.72,.75,.78,.80])for(const hshape of [0,1,2])configs.push({ht,hs,nt,ns,hshape});
 function group(a,p,c){const g={easy:[],normal:[],hard:[],split:[],out:[]};for(const r of a)g[classify(r,p.get(r),c)].push(r);return g}
 function choose(a,p,mode){let best=null;for(const c of configs){const g=group(a,p,c),E=stat(g.easy),M=stat(g.normal),H=stat(g.hard);if(Math.min(E.n,M.n,H.n)<(mode==="strong"?20:15))continue;const tg=Math.min(E.t-M.t,M.t-H.t),sg=Math.min(E.s-M.s,M.s-H.s);if(tg<8||sg<5)continue;if(mode==="strong"&&(H.t>45||H.s>70||M.s<76||M.t<50))continue;const merit=mode==="strong"?Math.min(M.n,H.n)+.15*(M.n+H.n)+.5*Math.min(tg,20)+2*Math.min(sg,12):M.n+H.n;if(!best||merit>best.merit)best={c,merit,tg:rnd(tg),sg:rnd(sg)};}return best}
 function summary(g){const out=Object.fromEntries(Object.entries(g).map(([k,v])=>[k,stat(v)]));out.combined=stat([...g.normal,...g.split]);return out}
 function ci(g){const sources=new Map();for(const k of ["easy","normal","hard"]){for(const r of g[k]){const v=sources.get(r.source_group)||[0,0,0,0,0,0,0,0,0],i=["easy","normal","hard"].indexOf(k)*3;v[i]++;v[i+1]+=100*r.tm/r.n;v[i+2]+=r.earned/r.n;sources.set(r.source_group,v)}}const groups=[...sources.values()],d=[[],[],[],[]];let seed=1986;for(let i=0;i<800;i++){const a=Array(9).fill(0);for(let j=0;j<groups.length;j++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const v=groups[Math.floor(seed/4294967296*groups.length)];for(let k=0;k<9;k++)a[k]+=v[k]}if(!a[0]||!a[3]||!a[6])continue;const x=[a[1]/a[0]-a[4]/a[3],a[4]/a[3]-a[7]/a[6],a[2]/a[0]-a[5]/a[3],a[5]/a[3]-a[8]/a[6]];for(let k=0;k<4;k++)d[k].push(x[k]);}return d.map(a=>{a.sort((x,y)=>x-y);return a.length?[rnd(a[Math.floor(.025*a.length)]),rnd(a[Math.floor(.975*a.length)])]:null})}
 const tr=rows.filter(r=>r.period===0&&r.source_period===0),v=rows.filter(r=>r.period===1&&r.source_period===1),t=rows.filter(r=>r.period===2&&r.source_period===2),late=[...v,...t];
 const result={};
 for(const [name,fs] of Object.entries(specs))for(const direct of [false,true]){const pred=fitModel(tr,fs,direct),p=new Map(rows.map(r=>[r,pred(r)])),key=name+(direct?"-direct":"-conditional");result[key]={error:[rnd(100*sum(late,r=>Math.abs(p.get(r).t-r.tm/r.n))/late.length,2),rnd(100*sum(late,r=>Math.abs(p.get(r).s-r.earned/r.n/100))/late.length,2)]};for(const mode of ["coverage","strong"]){const best=choose(tr,p,mode);if(!best){result[key][mode]=null;continue}const g=group(late,p,best.c);result[key][mode]={train:best,chron:summary(g),ci:ci(g),val:summary(group(v,p,best.c)),latest:summary(group(t,p,best.c))}}}
 return result
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:300000});await client.connect();
 try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ ONLY');if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');const panel=await client.query(PANEL_SQL);const report=robustStudy(panel.rows);await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2))}finally{await client.end()}
}
