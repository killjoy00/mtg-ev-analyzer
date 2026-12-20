// Owner-only aggregate reporting. No raw player IDs or event histories.
const KINDS="'sponsor_eligible','sponsor_rendered','sponsor_viewable','sponsor_click'";
const stats="count(*) FILTER(WHERE event_name='sponsor_eligible')::int eligible,count(*) FILTER(WHERE event_name='sponsor_rendered')::int rendered,count(*) FILTER(WHERE event_name='sponsor_viewable')::int viewable,count(*) FILTER(WHERE event_name='sponsor_click')::int clicks,count(DISTINCT player_id) FILTER(WHERE event_name='sponsor_viewable')::int reached,count(DISTINCT player_id)::int measured_ids";
export const SPONSOR_REPORT_SQL="WITH events AS MATERIALIZED (SELECT e.event_name,e.player_id,e.event_props->>'revision' revision,e.event_props->>'placement' placement,e.event_props->>'platform' platform FROM analytics_events e WHERE e.event_name IN ("+KINDS+") AND e.event_props->>'campaign_id'=$1 AND e.player_id IS NOT NULL AND EXISTS(SELECT 1 FROM pack1_admins WHERE auth_user_id=$2::uuid AND role='owner')), totals AS (SELECT "+stats+" FROM events), detail AS (SELECT placement,platform,"+stats+" FROM events GROUP BY placement,platform), versions AS (SELECT revision,"+stats+" FROM events GROUP BY revision) SELECT (SELECT to_jsonb(totals) FROM totals) totals,coalesce((SELECT jsonb_agg(to_jsonb(detail) ORDER BY placement,platform) FROM detail),'[]'::jsonb) breakdown,coalesce((SELECT jsonb_agg(to_jsonb(versions)) FROM versions),'[]'::jsonb) versions";
const parse=x=>typeof x==='string'?JSON.parse(x):x;
const metrics=row=>{
  const eligible=Number(row.eligible),rendered=Number(row.rendered),viewable=Number(row.viewable),clicks=Number(row.clicks),reached=Number(row.reached),measured_ids=Number(row.measured_ids);
  return {eligible,rendered,viewable,clicks,reached,measured_ids,ctr_rendered:rendered?100*clicks/rendered:null};
};
export async function sponsorshipReport(query,id,owner){
  const row=(await query(SPONSOR_REPORT_SQL,[id,owner])).rows[0];
  const totals=metrics(parse(row.totals)),breakdown=parse(row.breakdown).map(r=>({placement:r.placement,platform:r.platform,...metrics(r)}));
  // Events carry the revision at issuance, including when artwork or links change.
  // A revision may also reflect edits to other campaign settings.
  const versions=(parse(row.versions)??[]).map(v=>({
    revision:Number.isSafeInteger(Number(v.revision))&&Number(v.revision)>0?Number(v.revision):null,...metrics(v)
  })).sort((a,b)=>a.revision-b.revision);
  const versions_suppressed=versions.some(v=>v.revision===null||!(v.measured_ids>=10));
  // External export is deliberately conservative: suppress all detailed rows
  // if any subgroup is small, to prevent totals-minus-rows disclosure.
  const shareable=totals.measured_ids>=10?{totals,versions:versions_suppressed?[]:versions,versions_suppressed,breakdown:breakdown.every(r=>r.measured_ids>=10)?breakdown:[],breakdown_suppressed:breakdown.some(r=>r.measured_ids<10)}:null;
  return {totals,breakdown,versions,shareable};
}
