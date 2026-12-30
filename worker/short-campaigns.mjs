// Private data only. Never log a request, caption or provider response here.
const invalid=()=>{throw Object.assign(Error('Check the selection and refresh the campaign.'),{status:409});};
const parse=value=>typeof value==='string'?JSON.parse(value):value;
export const overviewSql=`SELECT jsonb_build_object(
 'name',c.name,'created_at',c.created_at,'enabled',c.enabled,'buckets',c.buckets,'paused',c.paused,'checks',c.checks,
 'posts',coalesce((SELECT jsonb_agg(jsonb_build_object(
    'id',p.delivery,'clip',p.clip,'title',p.title,'bucket',p.bucket,'channel',p.channel,'caption',p.caption,'description',p.description,
    'source',p.tracking,'due',p.due,'actual',p.actual,'link',p.link,'state',p.state,'ai',p.ai,'held',p.held,
    'approved',p.approved,'diagnostic',p.diagnostic,'checked',p.checked,'samples',
      coalesce((SELECT jsonb_agg(to_jsonb(s)-'delivery') FROM public.pack1_short_samples s WHERE s.delivery=p.delivery),'[]'::jsonb)
    ) ORDER BY p.due,p.channel) FROM public.pack1_short_posts p WHERE p.campaign=c.name),'[]'::jsonb)) AS report
 FROM public.pack1_short_campaigns c ORDER BY c.created_at DESC LIMIT 10`;

export async function changeShorts(query,b) {
  if (typeof b?.name!=='string'||!/^[a-z0-9-]{1,50}$/.test(b.name)) invalid();
  let r;
  if(b.action==='stop') {
    r=await query(`UPDATE public.pack1_short_campaigns SET enabled=false,
      checks=(checks-'schedulerWork')||jsonb_build_object('pausedAt',now())
      WHERE name=$1 AND enabled`,[b.name]);
  } else if(b.action==='resumeSchedule'&&typeof b.pausedAt==='string'&&Number.isFinite(Date.parse(b.pausedAt))){
    // An untouched import can never be started here. Bind to the exact stop
    // the owner saw and exclude anything that fell due while stopped.
    r=await query(`UPDATE public.pack1_short_campaigns SET enabled=true,
      checks=(checks-'pausedAt'-'schedulerSeen'-'schedulerBlocked'-'schedulerWork')||jsonb_build_object('resumeFrom',now())
      WHERE name=$1 AND NOT enabled AND checks->>'pausedAt'=$2`,[b.name,b.pausedAt]);
  } else if(['pause','resume'].includes(b.action)) {
    if(!['youtube','instagram','facebook','tiktok','bluesky','discord'].includes(b.channel)) invalid();
    r=await query(`UPDATE public.pack1_short_campaigns SET paused=CASE WHEN $3::boolean THEN array_append(array_remove(paused,$2::text),$2) ELSE array_remove(paused,$2::text) END WHERE name=$1`,[b.name,b.channel,b.action==='pause']);
  } else {
    if(typeof b.id!=='string'||!/^[a-z0-9-]{3,130}$/.test(b.id))invalid();
    const params=[b.name,b.id];
    const where=" WHERE campaign=$1 AND delivery=$2 AND state IN ('planned','failed')";
    if (b.action==='hold'||b.action==='unhold') {
      r=await query('UPDATE public.pack1_short_posts SET held=$3'+where,[...params,b.action==='hold']);
    } else if (b.action==='approve'&&typeof b.ai==='boolean'&&b.confirmed===true&&Number.isFinite(Date.parse(b.due))) {
      r=await query('UPDATE public.pack1_short_posts SET approved=true,ai=$3 WHERE campaign=$1 AND delivery=$2 AND state=\'planned\' AND NOT held AND due>now() AND due=$4::timestamptz',[...params,b.ai,b.due]);
    } else if (b.action==='retry') {
      r=await query("UPDATE public.pack1_short_posts SET state='planned',diagnostic=null,attempt=null,approved=false WHERE campaign=$1 AND delivery=$2 AND state='failed' AND provider_id IS NULL",params);
    } else if (b.action==='move'&&typeof b.due==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:00.000Z$/.test(b.due)&&Number.isFinite(Date.parse(b.due))) {
      r=await query('UPDATE public.pack1_short_posts SET due=$3::timestamptz,approved=false'+where+' AND $3::timestamptz>now()',[...params,b.due]);
    } else invalid();
  }
  if(Number(r.rowCount)!==1) invalid();
}

export async function shortCampaignRoute(request,{query,authAdmin,json,readJson}) {
  try {
    if(!['GET','POST'].includes(request.method)) return json({error:'Not found.'},404);
    const auth=await authAdmin(request,{mutation:request.method==='POST'});
    if(!(await query("SELECT 1 FROM pack1_admins WHERE auth_user_id=$1::uuid AND role='owner'",[auth.user_id])).rows.length)
      return json({error:'Owner access required.'},403);
    if(request.method==='POST')await changeShorts(query,await readJson(request,4096));
    const reports=(await query(overviewSql)).rows.map(x=>parse(x.report));
    return json({reports});
  } catch(e) {
    const status=[400,401,403,409,413,415].includes(e.status)?e.status:503;
    return json({error:status===409?'Refresh and check the current release time.':'Could not load or save the shorts schedule.'},status);
  }
}
