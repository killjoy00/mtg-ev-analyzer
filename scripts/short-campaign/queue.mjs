import {randomUUID} from 'node:crypto';
import {digest} from './plan.mjs';

export const candidates=`SELECT p.*,parent.provider_id AS parent_id FROM public.pack1_short_posts p
  JOIN public.pack1_short_campaigns c ON c.name=p.campaign LEFT JOIN public.pack1_short_posts parent ON parent.delivery=p.parent
  WHERE c.enabled AND p.approved AND NOT p.held AND p.state='planned' AND p.due<=now() AND p.due>now()-interval '90 minutes'
   AND p.due>coalesce((c.checks->>'resumeFrom')::timestamptz,'-infinity'::timestamptz)
   AND p.ai IS NOT NULL AND NOT (CASE WHEN p.channel='reply' THEN 'bluesky' ELSE p.channel END = ANY(c.paused))
   AND (p.parent IS NULL OR parent.state='published')`;
export const claimSql=`UPDATE public.pack1_short_posts p SET state='sending',attempt=$2,checked=now()
  WHERE p.delivery=$1 AND p.state='planned' AND p.approved AND NOT p.held AND p.due=$3 AND p.ai=$4
  AND p.delivery IN (SELECT delivery FROM (${candidates}) ready) RETURNING delivery`;
export const writeSql=`UPDATE public.pack1_short_posts SET state=$3,provider_id=coalesce(provider_id,$4),link=$5,
  actual=$6,diagnostic=$7,checked=now() WHERE delivery=$1 AND attempt=$2 AND state IN ('sending','pending')
  AND (provider_id IS NULL OR provider_id=$4) RETURNING delivery`;
const time=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&Date.parse(value)<=Date.now()+60000;

export async function deliver(p,{query,media,provider,verifyRevision,live=false}) {
  if(!live)return 'preview';
  if(!p.approved||typeof p.ai!=='boolean'||p.held||p.state!=='planned'||!provider)return 'blocked';
  const bytes=p.parent?null:await media(p.media_hash);
  if(!p.parent&&(bytes.length!==p.media_bytes||digest(bytes)!==p.media_hash))throw Error('Media verification failed.');
  await provider.check(p);
  await verifyRevision();
  const id=randomUUID();
  if(!(await query(claimSql,[p.delivery,id,p.due,p.ai])).rows.length)return 'skipped';
  let result;
  try { result=await provider.send(p,bytes); }
  catch(e){result={state:e.refused===true?'failed':'review'};}
  return settle(query,p.delivery,id,result);
}
export async function settle(query,key,attempt,result){
  const ref=result?.id||null;
  const done=ref && result.state==='published' && time(result.at) && /^https:\/\//.test(result.link);
  const state=done?'published':ref&&result.state==='pending'?'pending':!ref&&result?.state==='failed'?'failed':'review';
  const reason=state==='failed'?'refused':state==='review'?'unconfirmed':null;
  if(!(await query(writeSql,[key,attempt,state,ref,done?result.link:null,done?result.at:null,reason])).rows.length)throw Error('Receipt not recorded.');
  return state;
}
export const dueSamples=`SELECT p.*,a.age FROM public.pack1_short_posts p CROSS JOIN (VALUES(24),(168),(672)) a(age)
 WHERE p.state='published' AND p.channel NOT IN ('reply','discord') AND p.actual+a.age*interval '1 hour'<=now()
 AND NOT EXISTS(SELECT 1 FROM public.pack1_short_samples s WHERE s.delivery=p.delivery AND s.age=a.age)
 ORDER BY p.actual+a.age*interval '1 hour' LIMIT 60`;
export const sampleSql=`INSERT INTO public.pack1_short_samples(delivery,age,observed,source,views,likes,comments,shares,reason)
 SELECT delivery,$2::int,$3::timestamptz,$4,$5,$6,$7,$8,$9 FROM public.pack1_short_posts
 WHERE delivery=$1 AND state='published' AND provider_id=$10 AND $3::timestamptz >= actual+$2::int*interval '1 hour'
 AND $3::timestamptz <= now()+interval '1 minute'
 ON CONFLICT DO NOTHING`;
export function counts(data) {
  return ['views','likes','comments','shares'].map(k=>{
    const n=data?.[k];
    return (typeof n==='number'||(typeof n==='string'&&/^\d+$/.test(n)))&&Number.isSafeInteger(Number(n))&&Number(n)>=0 ? Number(n):null;
  });
}
export async function snapshot(query,p,data,source,observed=new Date()) {
  const v=counts(data);
  const late=observed.getTime()-Date.parse(p.actual)>=(p.age+2)*3600000;
  const reason=late?'late':v.every(x=>x===null)?'unavailable':v.includes(null)?'partial':null;
  if(source!=='import'&&v.every(x=>x===null)&&!late)return false;
  return (await query(sampleSql,[p.delivery,p.age,observed.toISOString(),source,...v,reason,p.provider_id])).rowCount===1;
}
