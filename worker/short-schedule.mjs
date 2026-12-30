import {verifyNeonScheduleTrigger,neonTriggerInvocationHeader} from './neon-trigger.mjs';
import {launchWatcherRecoveryConfigured} from './launch-watcher-dispatch.mjs';

const names=new Set(['pack1-short-dispatch']);
const endpoint='https://api.github.com/repos/killjoy00/mtg-ev-analyzer/actions/workflows/short-campaigns.yml/dispatches';

// One server-side reservation per tick. Only already released campaigns can
// request work. The publisher checks eligibility again at claim time.
export const reserveTick=`WITH demand AS (
 SELECT c.name, EXISTS (
   SELECT 1 FROM public.pack1_short_posts p WHERE p.campaign=c.name AND (
     (p.state='planned' AND p.approved AND NOT p.held AND p.ai IS NOT NULL
      AND p.due<=now() AND p.due>now()-interval '90 minutes'
      AND p.due>coalesce((c.checks->>'resumeFrom')::timestamptz,'-infinity'::timestamptz)
      AND NOT (CASE WHEN p.channel='reply' THEN 'bluesky' ELSE p.channel END=ANY(c.paused))
      AND (p.parent IS NULL OR EXISTS (SELECT 1 FROM public.pack1_short_posts b
        WHERE b.delivery=p.parent AND b.campaign=p.campaign AND b.state='published')))
     OR (p.state='pending' AND (p.due>now()-interval '2 hours' OR
           p.checked<now()-interval '1 hour'))
     OR (p.state='sending' AND p.checked<now()-interval '2 hours')
     OR (p.state='published' AND p.channel NOT IN ('reply','discord')
       AND extract(minute from $1::text::timestamptz)::int IN (5,35)
       AND EXISTS(SELECT 1 FROM (VALUES(24),(168),(672)) a(age)
         WHERE p.actual+a.age*interval '1 hour'<=now()
         AND p.actual+a.age*interval '1 hour'>now()-interval '2 hours'
         AND NOT EXISTS(SELECT 1 FROM public.pack1_short_samples s WHERE s.delivery=p.delivery AND s.age=a.age)))
   )
 ) AS work
 FROM public.pack1_short_campaigns c WHERE c.enabled
), requested AS (
 SELECT d.name,d.work FROM demand d JOIN public.pack1_short_campaigns c USING(name)
 WHERE d.work OR (coalesce((c.checks->>'schedulerSeen')::timestamptz,'-infinity'::timestamptz)<now()-interval '6 hours'
   AND EXISTS(SELECT 1 FROM public.pack1_short_posts p WHERE p.campaign=d.name AND p.approved AND NOT p.held AND p.state='planned' AND p.due>now()))
)
UPDATE public.pack1_short_campaigns c
 SET checks=c.checks||jsonb_build_object('schedulerTick',$1::text,'schedulerWork',r.work)
 FROM requested r WHERE c.name=r.name AND c.enabled
 AND coalesce((c.checks->>'schedulerTick')::timestamptz,'-infinity'::timestamptz)<$1::text::timestamptz
 RETURNING CASE WHEN r.work THEN 'run' ELSE 'check' END AS mode`;

export async function dispatchShortSchedule(request,{query,readJson,env=process.env,now=Date.now(),fetcher=fetch}){
  if(request.method!=='POST'||!neonTriggerInvocationHeader(request))
    throw Object.assign(Error('Schedule required.'),{status:403});
  const trigger=verifyNeonScheduleTrigger(request,await readJson(request),{names});
  const time=Date.parse(trigger.scheduledAt);
  if(now-time>=5*60000||time>now+30000)return {action:'stale'};
  const tick=new Date(time).toISOString();
  if(!launchWatcherRecoveryConfigured(env))throw Error('Scheduler unavailable.');
  const {rows}=await query(reserveTick,[tick]);
  if(!rows.length)return {action:'idle'};
  const run=rows.some(r=>r.mode==='run');
  const response=await fetcher(endpoint,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{authorization:'Bearer '+env.PACK1_LAUNCH_WATCHER_GITHUB_TOKEN,accept:'application/vnd.github+json',
      'content-type':'application/json','x-github-api-version':'2022-11-28','user-agent':'pack1-short-scheduler'},
    body:JSON.stringify({ref:'main',inputs:{run:String(run),scheduler_tick:tick}}),
  }).catch(()=>null);
  if(![200,204].includes(response?.status))throw Error('Could not start scheduled processing.');
  return {action:'dispatched'};
}
