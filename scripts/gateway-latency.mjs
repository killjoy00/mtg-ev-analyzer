// Cloudflare retains every slow or failed request and samples other requests.
// Inverse-probability weights keep that policy from inflating the percentiles.
export const gameplayRoute=route=>/^draft_(?:start|view|pick|reroll|read|daily_status|shared_read|creator_challenge_read)$/.test(route||'')||route==='player_session';

function percentiles(events){
  const sorted=events.sort((a,b)=>a.duration_ms-b.duration_ms);
  const total=sorted.reduce((sum,event)=>sum+1/event.sample_rate,0);
  function rank(percent){
    // Require actual observations, not the expanded estimate.
    if(sorted.length<100/(100-percent))return null;
    const threshold=Math.ceil(total*percent/100);
    let cumulative=0;
    for(const event of sorted){
      cumulative+=1/event.sample_rate;
      if(cumulative>=threshold)return Math.round(event.duration_ms);
    }
    return null;
  }
  return {p95_ms:rank(95),p99_ms:rank(99)};
}

export function gatewayLatency(events){
  const buckets={gameplay:[],admin:[]},seen=new Set();
  for(const event of events){
    if(event.preflight||event.method==='OPTIONS'||![1,0.1].includes(event.sample_rate)
      ||!Number.isFinite(event.duration_ms)||event.duration_ms<0)continue;
    if(event.id&&seen.has(event.id))continue;
    if(event.id)seen.add(event.id);
    if(gameplayRoute(event.route))buckets.gameplay.push(event);
    else if(event.route?.startsWith('admin_'))buckets.admin.push(event);
  }
  return {gameplay:percentiles(buckets.gameplay),admin:percentiles(buckets.admin)};
}

// Only status bands go to the scheduled report. Do not publish measured values.
export function latencyHealth(events,slowMs){
  const band=value=>value===null?'insufficient':value>slowMs?'slow':'within_threshold';
  return Object.fromEntries(Object.entries(gatewayLatency(events)).map(([group,values])=>
    [group,{p95:band(values.p95_ms),p99:band(values.p99_ms)}]));
}
