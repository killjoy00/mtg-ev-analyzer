// #1986 privacy-preserving repeat-player inference, conditional on fixed
// out-of-fold classifications. Only aggregate results leave the database.
import {DAY_SEGMENT_SQL} from './packone-player-difficulty-day-segment-panel.mjs';
export const KEYED_DAY_SEGMENT_SQL=DAY_SEGMENT_SQL.replace("SELECT set_id,(SELECT min(e.release_date)","SELECT md5(panel.vid::text) audit_key,set_id,(SELECT min(e.release_date)");
export function personClusterSQL(labels){
 if(!Array.isArray(labels)||!labels.length||labels.some(x=>!/^[a-f0-9]{32}$/.test(x.key)||!['mixed','latest','powered-cube'].includes(x.env)||!/^\d{4}-\d{2}-\d{2}$/.test(x.day)||!['full','later'].includes(x.scope)||!['fixed','combined-2-8','combined-4-8'].includes(x.policy)||!['easy','normal','hard','split'].includes(x.bucket)))throw Error('Invalid audit labels');
 const json=JSON.stringify(labels.map(x=>[x.key,x.env,x.day,x.scope,x.policy,x.bucket]));
 const base=DAY_SEGMENT_SQL.slice(0,DAY_SEGMENT_SQL.indexOf("), f AS ("))+")";
 return base+`
, label_rows AS MATERIALIZED (
 SELECT x->>0 AS key,x->>1 AS env,(x->>2)::date AS play_day,x->>3 AS scope,x->>4 AS policy,x->>5 AS bucket
 FROM jsonb_array_elements($labels$${json}$labels$::jsonb) AS x
), per_person AS MATERIALIZED (
 SELECT l.scope,l.policy,r.person,l.env,l.bucket,count(*)::int n,count(*) filter(where r.trophy_match)::int tm,sum(g.grade)::int earned
 FROM ranked r JOIN label_rows l ON l.key=md5(r.vid::text) AND l.env=r.environment AND l.play_day=r.day
 JOIN gr g ON g.vid=r.vid AND g.id=r.selected_id
 WHERE r.rn=1 GROUP BY 1,2,3,4,5
), expanded AS MATERIALIZED (
 SELECT scope,policy,person,env,bucket,n,tm,earned FROM per_person
 UNION ALL
 SELECT scope,policy,person,'all',bucket,sum(n),sum(tm),sum(earned) FROM per_person GROUP BY 1,2,3,5
), totals AS (
 SELECT scope,policy,env,bucket,count(*) people,sum(n) n,sum(tm) tm,sum(earned) earned FROM expanded GROUP BY 1,2,3,4
), pairs AS (
 SELECT * FROM (VALUES ('easy','normal'),('normal','hard')) v(b1,b2)
), paired AS (
 SELECT a.scope,a.policy,a.env,a.bucket b1,b.bucket b2,count(*) paired_people,
 avg(100.0*a.tm/a.n-100.0*b.tm/b.n) paired_t,
 avg(1.0*a.earned/a.n-1.0*b.earned/b.n) paired_s,
 stddev_samp(100.0*a.tm/a.n-100.0*b.tm/b.n)/sqrt(count(*)::numeric) paired_t_se,
 stddev_samp(1.0*a.earned/a.n-1.0*b.earned/b.n)/sqrt(count(*)::numeric) paired_s_se
 FROM expanded a JOIN expanded b USING(scope,policy,env,person)
 JOIN pairs p ON a.bucket=p.b1 AND b.bucket=p.b2 GROUP BY 1,2,3,4,5
), contribution AS (
 SELECT a.scope,a.policy,a.env,p.b1,p.b2,a.person,
 sum((case when a.bucket=p.b1 then 1 else -1 end)*(100.0*a.tm-100.0*t.tm/t.n*a.n)/t.n) dt,
 sum((case when a.bucket=p.b1 then 1 else -1 end)*(a.earned-1.0*t.earned/t.n*a.n)/t.n) ds
 FROM expanded a JOIN totals t USING(scope,policy,env,bucket)
 JOIN pairs p ON a.bucket IN (p.b1,p.b2) GROUP BY 1,2,3,4,5,6
), variance AS (
 SELECT scope,policy,env,b1,b2,count(*) clusters,sum(dt*dt)*count(*)/nullif(count(*)-1,0) vt,sum(ds*ds)*count(*)/nullif(count(*)-1,0) vs FROM contribution GROUP BY 1,2,3,4,5
)
SELECT v.scope,v.policy,v.env,v.b1,v.b2,v.clusters,a.n n1,b.n n2,a.tm tm1,b.tm tm2,a.earned earned1,b.earned earned2,
 round(100.0*a.tm/a.n-100.0*b.tm/b.n,2) trophy_gap,
 round(1.0*a.earned/a.n-1.0*b.earned/b.n,2) score_gap,
 round(100.0*a.tm/a.n-100.0*b.tm/b.n-1.96*sqrt(v.vt),2) trophy_lo,
 round(100.0*a.tm/a.n-100.0*b.tm/b.n+1.96*sqrt(v.vt),2) trophy_hi,
 round(1.0*a.earned/a.n-1.0*b.earned/b.n-1.96*sqrt(v.vs),2) score_lo,
 round(1.0*a.earned/a.n-1.0*b.earned/b.n+1.96*sqrt(v.vs),2) score_hi,
 p.paired_people,round(p.paired_t,2) paired_t,round(p.paired_s,4) paired_s,
 round(p.paired_t-1.96*p.paired_t_se,2) paired_t_lo,round(p.paired_t+1.96*p.paired_t_se,2) paired_t_hi,
 round(p.paired_s-1.96*p.paired_s_se,2) paired_s_lo,round(p.paired_s+1.96*p.paired_s_se,2) paired_s_hi
 FROM variance v JOIN totals a ON a.scope=v.scope AND a.policy=v.policy AND a.env=v.env AND a.bucket=v.b1
 JOIN totals b ON b.scope=v.scope AND b.policy=v.policy AND b.env=v.env AND b.bucket=v.b2
 LEFT JOIN paired p ON p.scope=v.scope AND p.policy=v.policy AND p.env=v.env AND p.b1=v.b1 AND p.b2=v.b2
 ORDER BY v.policy,v.scope,v.env,v.b1`;
}
