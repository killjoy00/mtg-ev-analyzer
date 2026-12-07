// #1986 sampled operational replay; not a counterfactual outcome estimate.
// Existing composition and set-plan shape, decision/source reuse protection,
// clear-Easy preference, no Hard fallback. Sampled universe may understate availability.
export function environmentReplay(inventory,sets,days=120,seeds=[1986,1987,1988]){
 const groups=new Map,initialS=new Map,initialD=new Map,initialE=new Map,regular=sets.filter(x=>x!=="powered-cube"),latest=regular[0];
 const decision=v=>v.source+":"+v.set+":"+v.round;
 for(const x of inventory){const sample=(typeof x.sample==="string"?JSON.parse(x.sample):x.sample).map(v=>({source:v[0],card:v[1],clear:v[2],t:+v[3]/10,s:+v[4]/10,d:+v[5],sd:+v[6],ed:+v[7],set:x.set_id,round:+x.round,slot:x.slot}));
  if(sample.length!==+x.n)throw Error("Inventory count mismatch");
  groups.set([x.arm,x.env,x.set_id,x.round,x.slot].join(":"),sample);
  for(const v of sample){initialS.set(v.source,Math.max(initialS.get(v.source)??-100,v.sd));initialD.set(decision(v),Math.max(initialD.get(decision(v))??-100,v.d));if(v.card)initialE.set(v.card,Math.max(initialE.get(v.card)??-100,v.ed));}
 }
 function one(arm,seed){
  let x=seed>>>0;const random=()=>((x=(Math.imul(x,1664525)+1013904223)>>>0)/4294967296),shuffle=a=>{a=[...a];for(let i=a.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a},pick=a=>a[Math.floor(random()*a.length)],weighted=a=>{let w=random()*a.reduce((s,_,i)=>s+2**(-i/4),0);for(let i=0;i<a.length;i++){w-=2**(-i/4);if(w<0)return a[i]}return a.at(-1)};
  const lastS=new Map(initialS),lastD=new Map(initialD),lastE=new Map(initialE);
  const stats=Object.fromEntries(["mixed","latest","powered-cube"].map(e=>[e,{runs:0,failures:0,exact:0,fallback:0,minPool:Infinity,draws:0,unique:new Set,buckets:{easy:[0,0,0],normal:[0,0,0],hard:[0,0,0],split:[0,0,0]},hardRounds:{},failureReasons:{},maxSourceReuse:0,reuseViolations:0,sourceUses:new Map}]));
  for(let day=0;day<days;day++)for(const env of ["mixed","latest","powered-cube"]){
   const z=stats[env],hard=pick(arm==="baseline"?[6,7,8]:[2,3,4,5,6,7,8]),easy=shuffle([1,2,3,4,5].filter(i=>i!==hard)).slice(0,2),ns=random()<.5?1:2,medium=shuffle([...Array(ns).fill("split"),...Array(5-ns).fill("normal")]),shape=Array.from({length:8},(_,i)=>i+1===hard?"hard":easy.includes(i+1)?"easy":medium.shift());
   const plan=env==="latest"?Array(8).fill(latest):env==="powered-cube"?Array(8).fill("powered-cube"):[latest,latest,...Array.from({length:4},()=>weighted(regular.slice(1,4))),...Array.from({length:2},()=>weighted(regular))];
   const pools=new Map,allowed=(set,i,b)=>{const key=[arm,env,set,i+1,b].join(":");if(!pools.has(key))pools.set(key,(groups.get(key)||[]).filter(v=>(lastS.get(v.source)??-100)<day-6&&(lastD.get(decision(v))??-100)<day-27));return pools.get(key)};
   // Complete exact assignment first. Then use only the legacy Easy/Split/
   // Normal fallback directions if needed. Hard can never silently become medium.
   const fallback={easy:["split","normal"],split:["normal"],normal:["split"],hard:[]},order=shuffle([0,1,2,3,4,5,6,7]),assign=new Map;
   function place(i,allow){if(i===plan.length)return true;for(const round of order){if(assign.has(round))continue;const types=[shape[round],...(allow?fallback[shape[round]]:[])];if(!types.some(b=>allowed(plan[i],round,b).length))continue;assign.set(round,plan[i]);if(place(i+1,allow))return true;assign.delete(round)}return false}
   let ok=place(0,false);if(!ok){assign.clear();ok=place(0,true)}if(!ok){z.failures++;z.failureReasons.assignment=(z.failureReasons.assignment||0)+1;continue}
   const used=new Set,selected=[];let f=0;
   for(let i=0;i<8;i++){const set=assign.get(i);let a=[],b=shape[i];for(const kind of [b,...fallback[b]]){a=allowed(set,i,kind).filter(v=>!used.has(v.source));if(a.length){b=kind;break}}if(!a.length){ok=false;const k=set+":"+(i+1)+":"+shape[i];z.failureReasons[k]=(z.failureReasons[k]||0)+1;break}if(b!==shape[i])f++;z.minPool=Math.min(z.minPool,a.length);
    if(b==="easy"&&env!=="powered-cube"){const clear=a.filter(v=>v.clear);if(clear.length){const fresh=clear.filter(v=>(lastE.get(v.card)??-100)<day-27);a=fresh.length?fresh:clear}}
    const v=pick(a);used.add(v.source);selected.push(v);
   }
   if(!ok){z.failures++;continue}
   z.runs++;if(!f)z.exact++;z.fallback+=f;
   for(const v of selected){if((lastS.get(v.source)??-100)>=day-6||(lastD.get(decision(v))??-100)>=day-27)z.reuseViolations++;lastS.set(v.source,day);lastD.set(decision(v),day);if(v.slot==="easy"&&env!=="powered-cube")lastE.set(v.card,day);z.unique.add(decision(v));z.sourceUses.set(v.source,(z.sourceUses.get(v.source)||0)+1);z.draws++;const b=z.buckets[v.slot];b[0]++;b[1]+=v.t;b[2]+=v.s;if(v.slot==="hard")z.hardRounds[v.round]=(z.hardRounds[v.round]||0)+1;}
  }
  return Object.fromEntries(Object.entries(stats).map(([k,z])=>[k,{...z,unique:z.unique.size,sourceUses:undefined,maxSourceReuse:Math.max(0,...z.sourceUses.values()),minPool:Number.isFinite(z.minPool)?z.minPool:null,buckets:Object.fromEntries(Object.entries(z.buckets).map(([b,v])=>[b,{picks:v[0],predT:v[0]?+(v[1]/v[0]).toFixed(1):null,predS:v[0]?+(v[2]/v[0]).toFixed(1):null}]))}]))
 }
 return {sets,days,seeds,groups:groups.size,report:Object.fromEntries(["baseline","combined"].map(arm=>[arm,seeds.map(seed=>({seed,env:one(arm,seed)}))]))};
}
