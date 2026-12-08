// #1986 shadow-only player-choice calibration. Not imported by live selection.
// The frozen V7 awards are inputs to this model, never modified by it.
import {mapBAward} from '../map-b.mjs';
import {RECENCY_FEATURE_NAMES,releaseCalendar,rawRecency,monthRecency,recencyTerms,boundedRecency} from './player-daily-recency.mjs';
export const PLAYER_CALIBRATION_VERSION='env-color-33';
export const PLAYER_POLICY_VERSION='combined-2-8';
export const RECENCY_CALIBRATION_VERSION='rank-age-env-43-clamped';
export const FEATURE_NAMES=Object.freeze([
 'logp','trophy','grade','logp_squared','find_trophy','expected_trophy',
 'rare','uncommon','creature','land','spell','fit','fit_stage','off',
 'multi','cmc','stage_logp','stage_trophy','cube_logp','cube_trophy',
 'cube_rare','cube_land','cube_fit','latest_logp','latest_trophy',
 'latest_stage_logp','latest_stage_trophy','cube_stage_logp','cube_stage_trophy',
 'colorless','colorless_stage','cube_colorless','latest_colorless',
]);
export const FEATURE_NAMES_43=Object.freeze([...FEATURE_NAMES.slice(0,27),...RECENCY_FEATURE_NAMES,...FEATURE_NAMES.slice(27)]);
export function legacyManaColors(s){
 return [...new Set((String(s||'').match(/\{[^}]+\}/g)||[]).flatMap(x=>[...x].filter(c=>'WUBRG'.includes(c))))];
}
export function legacyManaValue(s){
 return (String(s||'').match(/\{[^}]+\}/g)||[]).reduce((v,x)=>v+(/^\{\d+\}$/.test(x)?+x.slice(1,-1):x==='{X}'?0:x.startsWith('{2/')?2:1),0);
}
// Separate experimental parser. Do not substitute it into the frozen 33-feature fit.
export function conservativePrintedCost(cost,type=''){
 const raw=String(cost??''),complex=raw.includes('//')||String(type).includes('//');
 const symbols=[...raw.matchAll(/\{([^{}]+)\}/g)].map(x=>x[1]),land=/\bLand\b/i.test(String(type).split('—')[0]);
 if(complex||(!symbols.length&&!land))return {unknown:true,colors:[],required:[],mv:0,options:[]};
 if(!symbols.length)return {unknown:false,colors:[],required:[],mv:0,options:[]};
 const options=symbols.map(s=>s.split('/')),colors=[...new Set(options.flat().filter(s=>s.length===1&&'WUBRG'.includes(s)))];
 const required=[...new Set(options.filter(p=>p.length===1&&p[0].length===1&&'WUBRG'.includes(p[0])).map(p=>p[0]))];
 const mv=options.reduce((n,p)=>n+Math.max(...p.map(s=>/^\d+$/.test(s)?Number(s):['X','Y','Z'].includes(s)?0:1)),0);
 return {unknown:false,colors,required,mv,options};
}
export function validateFit(fit){
 if(fit?.d!==FEATURE_NAMES.length||fit.weights?.length!==fit.d||fit.sd?.length!==fit.d||
    [...fit.weights,...fit.sd].some(x=>!Number.isFinite(x))||fit.sd.some(x=>x<=0))
   throw Error('Invalid frozen player calibration fit');
 return fit;
}
// Keep the public Daily domain fixed. Practice opts into the same feature
// arithmetic at its actual round, including rounds 9 and 10.
export function playerFeatures(context){return playerFeaturesWithinDomain(context,8);}
function playerFeaturesWithinDomain({setId,pickNumber,environment,findability,expected,cards,pool=[]},maxRound){
 const cube=+(setId==='powered-cube'),latest=+(environment==='latest'),round=pickNumber-cube,stage=round/8;
 if(!['mixed','latest','powered-cube'].includes(environment)||Boolean(cube)!==(environment==='powered-cube')||
    !Number.isInteger(round)||round<1||round>maxRound||!Array.isArray(pool)||!Array.isArray(cards)||cards.length<1)
   throw Error('Invalid Daily calibration context');
 const colors=Object.fromEntries([... 'WUBRG'].map(c=>[c,pool.reduce((n,x)=>n+Number(legacyManaColors(x).includes(c)),0)]));
 const pmax=Math.max(1,...Object.values(colors));
 return cards.map(c=>{
  const {p,grade,trophy,rarity,manaCost,type}=c,C=legacyManaColors(manaCost),R=String(rarity||'').toLowerCase(),T=String(type||'').toLowerCase();
  const l=Math.log(Math.max(1e-6,p)),t=Number(trophy),rare=+(R==='rare'||R==='mythic'),uncommon=+(R==='uncommon'),creature=+T.includes('creature'),land=+T.includes('land'),spell=+(/instant|sorcery/.test(T));
  const fit=C.length?C.reduce((n,k)=>n+colors[k]/pmax,0)/C.length:.5,off=+(pool.length>0&&C.length>0&&C.every(k=>!colors[k])),cmc=Math.min(10,legacyManaValue(manaCost))/5,colorless=+(C.length===0);
  const x=[l,t,grade/100,l*l/20,findability*t,expected*t,rare,uncommon,creature,land,spell,fit,fit*stage,off,+(C.length>1),cmc,stage*l,stage*t,cube*l,cube*t,cube*rare,cube*land,cube*fit,latest*l,latest*t,latest*stage*l,latest*stage*t,cube*stage*l,cube*stage*t,colorless,colorless*stage,cube*colorless,latest*colorless];
  if(x.some(v=>!Number.isFinite(v)))throw Error('Nonfinite player calibration feature');
  return x;
 });
}
// Explicit separate candidate path; the 33-feature shadow stays unchanged
// until the new selector is integrated and tested.
export function validateRecencyFit(fit){
 if(fit?.d!==FEATURE_NAMES_43.length||fit.weights?.length!==fit.d||fit.sd?.length!==fit.d||
    [...fit.weights,...fit.sd].some(x=>!Number.isFinite(x))||fit.sd.some(x=>x<=0)||
    !fit.bounds)throw Error('Invalid frozen recency calibration fit');
 boundedRecency({ageDays:0,rank:0},fit.bounds);
 return fit;
}
export function playerFeatures43(context,raw,bounds){
 return recencyFeaturesWithinDomain(context,raw,bounds,8);
}
function recencyFeaturesWithinDomain(context,raw,bounds,maxRound){
 const xs=playerFeaturesWithinDomain(context,maxRound),stage=(context.pickNumber-Number(context.setId==='powered-cube'))/8;
 return xs.map(x=>[...x.slice(0,27),...recencyTerms(raw,x[0],x[1],stage,bounds),...x.slice(27)]);
}
export function classifyPlayerDaily({round,findability,candidateCount,t,s,altGood,good,top,goodMass}){
 if(!Number.isInteger(round)||round<1||round>8)return 'out';
 if(candidateCount<4||findability<.12)return 'ineligible';
 if([findability,t,s,altGood,good,top,goodMass].some(v=>!Number.isFinite(v)))throw Error('Invalid Daily prediction');
 if(round<=5&&t>=.65&&s>=.80)return 'easy';
 if(round>=2&&t>=.20&&t<=.55&&s<=.74)return 'hard';
 if(t>=.15&&t<=.55&&s>=.78&&altGood>=.20&&good>=2&&top<=.70&&goodMass>=.75)return 'split';
 if(t>=.40&&t<=.76&&s>=.75&&s<=.89)return 'normal';
 return 'out';
}
export function predictPlayerDaily(context,fit){
 validateFit(fit);
 return predictWithFeatures(context,fit,playerFeatures);
}
export function predictPlayerDailyRecency(context,fit){
 validateRecencyFit(fit);
 // Serving uses whole-month age (owner decision 2026-12-08).
 const raw=monthRecency({setId:context.setId,day:context.day,releaseDate:context.releaseDate,releaseDates:context.setId==='powered-cube'?[]:releaseCalendar(context.releaseDates)});
 return predictWithFeatures(context,fit,c=>playerFeatures43(c,raw,fit.bounds));
}
// Selection-only Practice prediction. Uses the same frozen coefficients,
// normalization, V7 awards, environment and whole-month recency features as
// Daily, but explicitly extends the feature domain and does not invoke Daily
// eligibility.
export function predictPlayerPracticeRecency(context,fit){
 validateRecencyFit(fit);
 const raw=monthRecency({setId:context.setId,day:context.day,releaseDate:context.releaseDate,releaseDates:context.setId==='powered-cube'?[]:releaseCalendar(context.releaseDates)});
 return predictWithFeatures(context,fit,c=>recencyFeaturesWithinDomain(c,raw,fit.bounds,10),null);
}
function predictWithFeatures({setId,pickNumber,environment,payload},fit,featureBuilder,classifier=classifyPlayerDaily){
 const raw=payload?.candidates,chosen=payload?.historical_pick_id;
 if(!Array.isArray(raw)||!raw.length||typeof chosen!=='string'||new Set(raw.map(c=>c.id)).size!==raw.length||
    raw.some(c=>typeof c.id!=='string'||c.model_probability==null||c.model_probability===''||!Number.isFinite(Number(c.model_probability))||Number(c.model_probability)<0||Number(c.model_probability)>1)||
    raw.filter(c=>c.id===chosen).length!==1)throw Error('Invalid candidate probabilities or trophy identity');
 const q=raw.map(c=>Number(c.model_probability)),total=q.reduce((a,b)=>a+b,0),leader=Math.max(...q);
 if(!(total>0))throw Error('Empty probability mass');
 const cards=raw.map((c,i)=>({id:c.id,p:q[i]/total,grade:c.id===chosen?100:mapBAward(q[i],leader,setId),trophy:c.id===chosen,rarity:c.rarity,manaCost:c.mana_cost,type:c.type_line}));
 const findability=q[raw.findIndex(c=>c.id===chosen)],expected=cards.reduce((n,c)=>n+c.p*c.grade/100,0);
 const pool=(payload.prior_picks??[]);if(!Array.isArray(pool))throw Error('Invalid prior picks');
 const xs=featureBuilder({setId,pickNumber,environment,findability,expected,cards,pool:pool.map(c=>c?.mana_cost)});
 const z=xs.map(x=>x.reduce((n,v,i)=>n+v*fit.weights[i]/fit.sd[i],0)),max=Math.max(...z),exp=z.map(v=>Math.exp(v-max)),denom=exp.reduce((a,b)=>a+b,0);
 const ps=exp.map(v=>v/denom);
 let t=0,s=0,altGood=0,good=0,goodMass=0,top=0;
 for(const [i,c] of cards.entries()){
  const p=ps[i];if(c.trophy)t=p;else if(c.grade>=75)altGood=Math.max(altGood,p);
  s+=p*c.grade/100;if(c.grade>=75){goodMass+=p;if(p>=.15)good++;}top=Math.max(top,p);
 }
 const round=pickNumber-(setId==='powered-cube'?1:0);
 const result={round,findability,candidateCount:cards.length,t,s,altGood,good,goodMass,top};
 return {...result,...(classifier?{slot:classifier(result)}:{}),cards:cards.map((c,i)=>({id:c.id,grade:c.grade,probability:ps[i]}))};
}
