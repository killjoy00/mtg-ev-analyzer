// #1986 shared serving-day recency features for the 43-feature candidate.
// Never used to alter V7 awards or the current 33-feature serving path.
export const RECENCY_FEATURE_NAMES=Object.freeze([
 'age_logp','age_trophy','age_stage_logp','age_stage_trophy',
 'rank_logp','rank_trophy','current_logp','current_trophy','previous_logp','previous_trophy',
]);
function isoDay(s){
 if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(s))throw Error('Expected ISO calendar date');
 const t=Date.parse(s+'T00:00:00Z');
 if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==s)throw Error('Invalid calendar date');
 return t;
}
export function releaseCalendar(dates){
 if(!Array.isArray(dates)||!dates.length)throw Error('Missing regular release calendar');
 for(const d of dates)isoDay(d);
 return [...new Set(dates)].sort();
}
export function rawRecency({setId,day,releaseDate,releaseDates}){
 const t=isoDay(day);
 if(setId==='powered-cube')return {ageDays:0,rank:null};
 const start=isoDay(releaseDate);
 if(start>t)throw Error('Regular set release is after scheduled day');
 if(!Array.isArray(releaseDates)||!releaseDates.includes(releaseDate))throw Error('Missing regular set release in calendar');
 // Calendar must have been validated with releaseCalendar by the caller.
 const rank=releaseDates.filter(d=>d>releaseDate&&d<=day).length;
 return {ageDays:(t-start)/86400000,rank};
}
export function recencyBounds(rows){
 const regular=rows.filter(r=>r.rank!==null);
 if(!regular.length||regular.some(r=>!Number.isInteger(r.ageDays)||r.ageDays<0||!Number.isInteger(r.rank)||r.rank<0))throw Error('Missing or invalid training recency');
 return {maxAgeDays:Math.max(...regular.map(r=>r.ageDays)),maxRank:Math.max(...regular.map(r=>r.rank))};
}
// Owner decision 2026-12-08 (#2018): Daily and Practice serving measure set age
// in whole calendar months (30 days per month), so every set's age changes
// together on the first of the month and prediction caches are reused within a
// month. rawRecency keeps exact day ages for research and training only.
export function monthAgeDays(day,releaseDate){
 const t=new Date(isoDay(day)),r=new Date(isoDay(releaseDate));
 const months=(t.getUTCFullYear()*12+t.getUTCMonth())-(r.getUTCFullYear()*12+r.getUTCMonth());
 if(months<0)throw Error('Regular set release is after scheduled day');
 return 30*months;
}
export function monthRecency(input){
 const raw=rawRecency(input);
 return raw.rank===null?raw:{ageDays:monthAgeDays(input.day,input.releaseDate),rank:raw.rank};
}
export function boundedRecency(raw,bounds=null){
 const {ageDays,rank}=raw;
 if(!Number.isInteger(ageDays)||ageDays<0||(rank!==null&&(!Number.isInteger(rank)||rank<0)))throw Error('Invalid raw recency');
 if(bounds&&(!Number.isInteger(bounds.maxAgeDays)||bounds.maxAgeDays<0||!Number.isInteger(bounds.maxRank)||bounds.maxRank<2))throw Error('Invalid training recency bounds');
 if(rank===null)return {age:0,rankLog:0,current:0,previous:0,ageDays:0,boundedRank:null};
 const days=bounds?Math.min(ageDays,bounds.maxAgeDays):ageDays,k=bounds?Math.min(rank,bounds.maxRank):rank;
 // Current/previous indicators use actual release rank, never the cap.
 return {age:Math.log1p(days/30),rankLog:Math.log1p(k),current:+(rank===0),previous:+(rank===1),ageDays:days,boundedRank:k};
}
export function recencyTerms(raw,logp,trophy,stage,bounds=null){
 const c=boundedRecency(raw,bounds);
 return [c.age*logp,c.age*trophy,c.age*stage*logp,c.age*stage*trophy,c.rankLog*logp,c.rankLog*trophy,c.current*logp,c.current*trophy,c.previous*logp,c.previous*trophy];
}
