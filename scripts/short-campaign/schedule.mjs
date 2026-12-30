// A timestamp is only a correlation key. Authorization lives in the private
// queue and is consumed once. Never infer permission from workflow inputs.
export const consumeTick=`UPDATE public.pack1_short_campaigns
 SET checks=(checks-'schedulerWork')||jsonb_build_object('schedulerSeen',now(),'schedulerBlocked',$3::boolean)
 WHERE enabled AND checks->>'schedulerTick'=$1 AND checks ? 'schedulerWork'
   AND $1::text::timestamptz BETWEEN now()-interval '5 minutes' AND now()+interval '30 seconds'
   AND checks->>'schedulerWork'=($2::boolean)::text
 RETURNING name`;

export async function scheduledAccess({env,query,command}){
  const tick=env.SHORTS_SCHEDULER_TICK;
  if(!tick)return {live:command==='run'&&env.SHORTS_RELEASE_ENABLED==='true',names:null};
  if(env.GITHUB_EVENT_NAME!=='workflow_dispatch'||env.GITHUB_JOB!=='process'||
      env.GITHUB_RUN_ATTEMPT!=='1'||env.GITHUB_REF!=='refs/heads/main'||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(tick)||
      !['check','run'].includes(command))throw Error('Invalid schedule.');
  // Preserve an explicit repository stop. No variable is needed for the
  // dedicated, server-authorized path. Manual runs retain their own gate.
  const blocked=!!env.SHORTS_RELEASE_ENABLED&&env.SHORTS_RELEASE_ENABLED!=='true';
  const run=command==='run';
  const {rows}=await query(consumeTick,[tick,run,blocked]);
  if(!rows.length||blocked)throw Error('No current schedule authorization.');
  return {live:run,names:rows.map(r=>r.name)};
}
