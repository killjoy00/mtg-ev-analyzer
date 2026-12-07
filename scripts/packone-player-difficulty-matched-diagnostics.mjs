#!/usr/bin/env node
// #1986 matched-format, source-cluster bootstrap. Exploratory fixed cohort,
// conditional on observed formats/cells; no claim of new-format significance.
import {Client} from 'pg';
import {PANEL_SQL} from './packone-player-difficulty-continuum.mjs';
import {fitCandidate} from './packone-player-difficulty-replay-study.mjs';
export function matchedDiagnostics(input,fitCandidate){
 const sum=(a,f)=>a.reduce((s,r)=>s+f(r),0),rnd=x=>+x.toFixed(2);
 const rows=input.map(o=>{const r=Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==="string"&&!["set_id","env"].includes(k)?Number(v):v]));r.logfind=Math.log(Math.max(.001,r.findability)/Math.max(.001,1-r.findability));r.altmax/=100;r.altmin/=100;r.altq=r.alt_expected*r.logfind;r.round=r.pick_number-(r.set_id==="powered-cube"?1:0);r.late=r.round>=6;r.t=100*r.tm/r.n;r.s=r.earned/r.n;return r}).filter(r=>r.round>=1&&r.round<=8);
 const train=rows.filter(r=>r.period===0&&r.source_period===0),later=rows.filter(r=>r.period>0&&r.period===r.source_period),sets=[...new Set(rows.map(r=>r.set_id))];
 const fit=a=>fitCandidate(a.map(r=>({...r,altmax:r.altmax*100,altmin:r.altmin*100,period:0,source_period:0})));
 const chron=fit(train),held=new Map,heldEarly=new Map;
 for(const f of sets){held.set(f,fit(rows.filter(r=>r.set_id!==f)));heldEarly.set(f,fit(train.filter(r=>r.set_id!==f)))}
 function label(r,p,baseline){if(r.rating<50)return r.late?"out":"easy";if(r.rating<65)return "split";
 if(baseline){if(r.rating>=80&&r.late&&r.hard_count>=2)return "hard";return r.rating<80&&r.normal_count>=1?"normal":"out"}
 if(r.late&&r.hard_count>=2&&!r.near_tie&&r.downside>0&&p.t<=.55&&p.s<=.74)return "hard";
 return r.normal_count>=1&&p.t>=.40&&p.t<=.76&&p.s>=.75&&p.s<=.89?"normal":"out"}
 function test(a,pred,baseline,lateOnly,min){
 const groups=new Map;
 for(const r of a){const b=label(r,pred(r),baseline);if(!["normal","hard"].includes(b)||lateOnly&&!r.late)continue;const cell=groups.get(r.set_id)||{normal:[],hard:[]};cell[b].push(r);groups.set(r.set_id,cell)}
 const cells=[...groups].filter(([_,g])=>g.normal.length>=min&&g.hard.length>=min).map(([f,g])=>({f,g}));
 const stat=g=>({n:g.length,t:sum(g,r=>r.t)/g.length,s:sum(g,r=>r.s)/g.length});
 const diffs=cells.map(({f,g})=>{const m=stat(g.normal),h=stat(g.hard);return {set:f,normal:m.n,hard:h.n,dt:rnd(m.t-h.t),ds:rnd(m.s-h.s)}});
 if(!cells.length)return {cells:[]};
 const indexed=cells.map(({g})=>{const sources=new Map;for(const [i,b] of ["normal","hard"].entries())for(const r of g[b]){const v=sources.get(r.source_group)||[0,0,0,0,0,0];v[i*3]++;v[i*3+1]+=r.t;v[i*3+2]+=r.s;sources.set(r.source_group,v)}return [...sources.values()]});
 let seed=1986003;const rnd01=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296),bT=[],bS=[];let valid=0;
 for(let rep=0;rep<4000;rep++){let dt=0,ds=0,ok=true;for(const z of indexed){const a=[0,0,0,0,0,0];for(let i=0;i<z.length;i++){const v=z[Math.floor(rnd01()*z.length)];for(let j=0;j<6;j++)a[j]+=v[j]}if(!a[0]||!a[3]){ok=false;break}dt+=a[1]/a[0]-a[4]/a[3];ds+=a[2]/a[0]-a[5]/a[3]}if(ok){valid++;bT.push(dt/cells.length);bS.push(ds/cells.length)}}
 const ci=a=>{a.sort((x,y)=>x-y);return [rnd(a[Math.floor(.025*a.length)]),rnd(a[Math.floor(.975*a.length)])]};
 return {cells:diffs,t:rnd(sum(diffs,v=>v.dt)/cells.length),s:rnd(sum(diffs,v=>v.ds)/cells.length),tCI:ci(bT),sCI:ci(bS),valid,coveredNormal:sum(diffs,d=>d.normal),coveredHard:sum(diffs,d=>d.hard)};
 }
 const pred=r=>chron.predict(r),lofo=r=>held.get(r.set_id).predict(r),cold=r=>heldEarly.get(r.set_id).predict(r);
 return {chrono:{baseline:test(later,pred,true,false,3),candidate:test(later,pred,false,false,3),late:test(later,pred,false,true,3)},held:{baseline:test(rows,lofo,true,false,3),candidate:test(rows,lofo,false,false,3),late:test(rows,lofo,false,true,3),min5:test(rows,lofo,false,false,5)},heldChron:{candidate:test(later,cold,false,false,3),late:test(later,cold,false,true,3)}};
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
 const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:300000});await client.connect();
 try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');const panel=await client.query(PANEL_SQL);const report=matchedDiagnostics(panel.rows,fitCandidate);await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2))}finally{await client.end()}
}
