// Owner-only aggregate reporting. No raw player IDs or event histories.
const KINDS="'sponsor_eligible','sponsor_rendered','sponsor_viewable','sponsor_click'";
const stats="count(*) FILTER(WHERE event_name='sponsor_eligible')::int eligible,count(*) FILTER(WHERE event_name='sponsor_rendered')::int rendered,count(*) FILTER(WHERE event_name='sponsor_viewable')::int viewable,count(*) FILTER(WHERE event_name='sponsor_click')::int clicks,count(DISTINCT player_id) FILTER(WHERE event_name='sponsor_viewable')::int reached,count(DISTINCT player_id)::int measured_ids";
export const SPONSOR_REPORT_SQL="WITH events AS MATERIALIZED (SELECT e.event_name,e.player_id,e.event_props->>'placement' placement,e.event_props->>'platform' platform FROM analytics_events e WHERE e.event_name IN ("+KINDS+") AND e.event_props->>'campaign_id'=$1 AND e.player_id IS NOT NULL AND EXISTS(SELECT 1 FROM pack1_admins WHERE auth_user_id=$2::uuid AND role='owner')), totals AS (SELECT "+stats+" FROM events), detail AS (SELECT placement,platform,"+stats+" FROM events GROUP BY placement,platform) SELECT (SELECT to_jsonb(totals) FROM totals) totals,coalesce((SELECT jsonb_agg(to_jsonb(detail) ORDER BY placement,platform) FROM detail),'[]'::jsonb) breakdown";
const parse=x=>typeof x==='string'?JSON.parse(x):x;
const metrics=row=>{
  const eligible=Number(row.eligible),rendered=Number(row.rendered),viewable=Number(row.viewable),clicks=Number(row.clicks),reached=Number(row.reached),measured_ids=Number(row.measured_ids);
  return {eligible,rendered,viewable,clicks,reached,measured_ids,ctr_rendered:rendered?100*clicks/rendered:null};
};
export async function sponsorshipReport(query,id,owner){
  const row=(await query(SPONSOR_REPORT_SQL,[id,owner])).rows[0];
  const totals=metrics(parse(row.totals)),breakdown=parse(row.breakdown).map(r=>({placement:r.placement,platform:r.platform,...metrics(r)}));
  // External export is deliberately conservative: suppress all detailed rows
  // if any subgroup is small, to prevent totals-minus-rows disclosure.
  const shareable=totals.measured_ids>=10?{totals,breakdown:breakdown.every(r=>r.measured_ids>=10)?breakdown:[],breakdown_suppressed:breakdown.some(r=>r.measured_ids<10)}:null;
  return {totals,breakdown,shareable};
}
