import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
// Read-only, bounded admin reporting. These routes are mounted only *after*
// account-session authentication and pack1_admins authorization in handleAdmin.
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {gameDateKey} from '../game-date.mjs';
import {PRODUCT_PLATFORM_EVENTS} from './platform-attribution.mjs';
import {ALL_INVENTORY} from './sponsorship-policy.mjs';
import {socialInventoryReport} from './social-sponsorship-report.mjs';

const datePattern=/^\d{4}-\d{2}-\d{2}$/;
const validDate=value=>datePattern.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
const rows=value=>value?.rows||[];
function dateRange(url,{days=30,maxDays=90}={}) {
  const today=gameDateKey(),fallback=new Date(today+'T12:00:00Z');
  fallback.setUTCDate(fallback.getUTCDate()-(days-1));
  const from=url.searchParams.get('from')||fallback.toISOString().slice(0,10),to=url.searchParams.get('to')||today;
  if(!validDate(from)||!validDate(to)||to<from||(Date.parse(to)-Date.parse(from))/86400000>=maxDays)
    throw Object.assign(Error('Choose a valid date range of up to '+maxDays+' days.'),{status:400});
  return {from,to};
}
async function timed(query,label,sql,params) {
  const start=Date.now();
  try {return await query(sql,params);}
  finally {console.info(JSON.stringify({event:'admin_query_timing',report:'dashboard',label,elapsed_ms:Date.now()-start}));}
}

// Daily observations and completed sessions are evaluated once over fourteen
// Pacific days. Weekly distinct players are DISTINCT over the whole week, not
// a sum of the daily counts (which double-counts returning people).
// Player activity counts sessions on every corpus version, so a corpus release
// does not erase the days before it from the trend or the week comparison.
export const ADMIN_TRENDS_SQL=`WITH
days AS (
  SELECT generate_series($1::date-13,$1::date,interval '1 day')::date report_day
), dimensions AS (
  SELECT 'day'::text kind,report_day::text label FROM days
  UNION ALL SELECT 'week','previous'
  UNION ALL SELECT 'week','current'
), observations AS MATERIALIZED (
  SELECT (o.first_seen_at AT TIME ZONE 'America/Los_Angeles')::date report_day,
    s.player_id,o.outcome,o.trophy_match
  FROM draft_run_decision_observations o
  JOIN draft_run_sessions s ON s.id=o.session_id
  JOIN players p ON p.id=s.player_id
  WHERE o.first_seen_at>= (($1::date-13)::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND o.first_seen_at< (($1::date+1)::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND (o.observed OR o.outcome='pick')
    AND s.practice_filters IS NULL AND NOT s.measurement_qa
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
), observation_metrics AS (
  SELECT d.kind,d.label,count(DISTINCT o.player_id)::int observed_players,
    count(*) FILTER(WHERE outcome='pick')::int answers,
    count(*) FILTER(WHERE outcome='pick' AND trophy_match)::int trophy_matches
  FROM observations o CROSS JOIN LATERAL (VALUES
    ('day',o.report_day::text),
    ('week',CASE WHEN o.report_day>$1::date-7 THEN 'current' ELSE 'previous' END)
  ) d(kind,label)
  GROUP BY d.kind,d.label
), sessions AS MATERIALIZED (
  SELECT coalesce(s.day,(s.created_at AT TIME ZONE 'America/Los_Angeles')::date) report_day,
    s.player_id,(s.day IS NOT NULL) daily
  FROM draft_run_sessions s JOIN players p ON p.id=s.player_id
  WHERE s.created_at>= (($1::date-15)::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND s.created_at< (($1::date+1)::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND s.practice_filters IS NULL AND NOT s.measurement_qa
    -- Only completed sessions contribute to completed_runs/daily_players/
    -- daily_completions. Filter now to use the narrow completion index.
    AND jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids)
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
), session_metrics AS (
  SELECT d.kind,d.label,
    count(*)::int completed_runs,
    count(DISTINCT s.player_id) FILTER(WHERE s.daily)::int daily_players,
    count(*) FILTER(WHERE s.daily)::int daily_completions
  FROM sessions s CROSS JOIN LATERAL (VALUES
    ('day',s.report_day::text),
    ('week',CASE WHEN s.report_day>$1::date-7 THEN 'current' ELSE 'previous' END)
  ) d(kind,label)
  WHERE s.report_day BETWEEN $1::date-13 AND $1::date
  GROUP BY d.kind,d.label
), custom_usage AS MATERIALIZED (
  -- Accepted/persisted completion dates are authoritative. A completed
  -- legacy row without either stamp uses its last update as an estimate.
  SELECT s.player_id,(s.created_at AT TIME ZONE 'America/Los_Angeles')::date start_day,
    (coalesce(s.completion_accepted_at,s.result_persisted_at,CASE WHEN jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) THEN s.updated_at END) AT TIME ZONE 'America/Los_Angeles')::date finish_day,
    jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) complete
  FROM draft_run_sessions s JOIN players p ON p.id=s.player_id
  WHERE s.practice_filters IS NOT NULL AND NOT s.measurement_qa
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND ((s.created_at>= (($1::date-13)::timestamp AT TIME ZONE 'America/Los_Angeles')
      AND s.created_at< (($1::date+1)::timestamp AT TIME ZONE 'America/Los_Angeles'))
      OR (coalesce(s.completion_accepted_at,s.result_persisted_at,CASE WHEN jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) THEN s.updated_at END)>= (($1::date-13)::timestamp AT TIME ZONE 'America/Los_Angeles')
      AND coalesce(s.completion_accepted_at,s.result_persisted_at,CASE WHEN jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) THEN s.updated_at END)< (($1::date+1)::timestamp AT TIME ZONE 'America/Los_Angeles')))
), custom_events AS (
  SELECT player_id,start_day report_day,'start' event_kind FROM custom_usage
  UNION ALL SELECT player_id,finish_day,'completion' FROM custom_usage WHERE complete
), custom_metrics AS (
  SELECT d.kind,d.label,count(*) FILTER(WHERE e.event_kind='start')::int custom_practice_started,
    count(*) FILTER(WHERE e.event_kind='completion')::int custom_practice_completed,
    count(DISTINCT e.player_id)::int custom_practice_players
  FROM custom_events e CROSS JOIN LATERAL (VALUES
    ('day',e.report_day::text),
    ('week',CASE WHEN e.report_day>$1::date-7 THEN 'current' ELSE 'previous' END)
  ) d(kind,label)
  WHERE e.report_day BETWEEN $1::date-13 AND $1::date
  GROUP BY d.kind,d.label
), accounts AS MATERIALIZED (
  SELECT ("createdAt" AT TIME ZONE 'America/Los_Angeles')::date report_day
  FROM neon_auth."user"
  WHERE "createdAt">= (($1::date-13)::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND "createdAt"< (($1::date+1)::timestamp AT TIME ZONE 'America/Los_Angeles')
), account_metrics AS (
  SELECT d.kind,d.label,count(*)::int new_accounts
  FROM accounts a CROSS JOIN LATERAL (VALUES
    ('day',a.report_day::text),
    ('week',CASE WHEN a.report_day>$1::date-7 THEN 'current' ELSE 'previous' END)
  ) d(kind,label)
  GROUP BY d.kind,d.label
)
SELECT d.kind,d.label,coalesce(o.observed_players,0) observed_players,
  coalesce(o.answers,0) answers,coalesce(o.trophy_matches,0) trophy_matches,
  coalesce(s.completed_runs,0) completed_runs,
  coalesce(s.daily_players,0) daily_players,coalesce(s.daily_completions,0) daily_completions,
  coalesce(a.new_accounts,0) new_accounts,
  coalesce(c.custom_practice_started,0) custom_practice_started,
  coalesce(c.custom_practice_completed,0) custom_practice_completed,
  coalesce(c.custom_practice_players,0) custom_practice_players
FROM dimensions d LEFT JOIN observation_metrics o USING(kind,label)
  LEFT JOIN session_metrics s USING(kind,label)
  LEFT JOIN account_metrics a USING(kind,label)
  LEFT JOIN custom_metrics c USING(kind,label)
ORDER BY d.kind,d.label`;

export const ADMIN_HEALTH_DAILIES_SQL=`SELECT expected.environment,
  (s.day IS NOT NULL AND jsonb_array_length(s.puzzle_ids)=8) scheduled,
  CASE WHEN s.day IS NOT NULL THEN jsonb_array_length(s.puzzle_ids) ELSE 0 END picks,
  s.selection_version
FROM (VALUES('mixed'),('powered-cube'),('latest')) expected(environment)
LEFT JOIN draft_run_schedules s ON s.day=$1::date AND s.environment=expected.environment
 AND s.corpus_version=$2
ORDER BY CASE expected.environment WHEN 'mixed' THEN 1 WHEN 'powered-cube' THEN 2 ELSE 3 END`;

export const ADMIN_HEALTH_SERVING_SQL=`SELECT rv.revision::text revision,
  snapshot.id IS NOT NULL cache_current,snapshot.id::text snapshot_id,
  (SELECT max(h.checked_at) FROM corpus_health_checks h
    WHERE h.corpus_version=$1 AND h.ready AND h.checked_at>now()-interval '7 days') recent_quality_check
FROM draft_run_serving_revision rv
LEFT JOIN LATERAL (
  SELECT id FROM draft_run_serving_snapshots s
  WHERE s.corpus_version=$1 AND s.difficulty_version='${DRAFT_RUN_DIFFICULTY_VERSION}'
    AND s.serving_policy_version=$2 AND s.cache_schema='serving-cache-v1'
    AND s.revision=rv.revision
  ORDER BY id DESC LIMIT 1
) snapshot ON true WHERE rv.singleton`;

export const ADMIN_HEALTH_ATTENTION_SQL=`SELECT
  (SELECT count(*)::int FROM creator_challenges WHERE status='failed'
    OR (status='retired' AND coalesce((publication_detail->>'live_verified')::boolean,false)=false)) failed_publications,
  (SELECT count(*)::int FROM draft_run_decision_reports WHERE review_status='open' AND reason='broken') urgent_reports`;

// A bounded, *advisory* watchlist. Each player/puzzle is represented once in
// the observation window; this is not the scoring model or serving policy.
export const ADMIN_QUALITY_SQL=`WITH candidate_views AS MATERIALIZED (
  SELECT o.puzzle_id,o.session_id,s.player_id,o.first_seen_at,o.revision,
    o.outcome,o.trophy_match,o.last_seen_at,s.updated_at,s.answers,s.puzzle_ids,
    v.set_id,v.pick_number,r.target_support_ratio,
    row_number() OVER(PARTITION BY s.player_id,o.puzzle_id
      ORDER BY o.first_seen_at,o.session_id,o.revision) encounter
  FROM draft_run_decision_observations o
  JOIN draft_run_sessions s ON s.id=o.session_id
  JOIN players p ON p.id=s.player_id
  JOIN draft_run_verified_puzzles v ON v.puzzle_id=o.puzzle_id
  LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=o.puzzle_id
    AND r.difficulty_version='${DRAFT_RUN_DIFFICULTY_VERSION}'
  WHERE o.first_seen_at>=now()-interval '30 days'
    AND s.corpus_version=$1 AND (o.observed OR o.outcome='pick') AND s.practice_filters IS NULL AND NOT s.measurement_qa
    AND NOT EXISTS (
      SELECT 1 FROM draft_run_sessions earlier
      JOIN draft_run_decision_observations prior ON prior.session_id=earlier.id
      WHERE earlier.player_id=s.player_id AND earlier.practice_filters IS NOT NULL
        AND prior.observed AND prior.puzzle_id=o.puzzle_id
        AND (prior.first_seen_at,prior.session_id,prior.revision)<(o.first_seen_at,o.session_id,o.revision)
    )
    AND NOT EXISTS (
      SELECT 1 FROM draft_run_sessions earlier WHERE earlier.player_id=s.player_id
        AND earlier.practice_filters IS NOT NULL AND earlier.created_at<s.created_at
        AND earlier.answers @> jsonb_build_array(jsonb_build_object('puzzle',jsonb_build_object('puzzle_id',o.puzzle_id)))
    )
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
), decision_metrics AS (
  SELECT puzzle_id,max(set_id) set_id,max(pick_number) pick_number,
    max(round(95*target_support_ratio)::int) implied_points,
    count(*)::int views,
    count(*) FILTER(WHERE outcome='pick')::int answers,
    count(*) FILTER(WHERE outcome='pick' AND trophy_match)::int matches,
    count(*) FILTER(WHERE first_seen_at<now()-interval '24 hours')::int mature_views,
    count(*) FILTER(WHERE outcome IS NULL
      AND jsonb_array_length(answers)<jsonb_array_length(puzzle_ids)
      AND greatest(updated_at,last_seen_at)<now()-interval '24 hours')::int likely_left
  FROM candidate_views
  WHERE encounter=1
  GROUP BY puzzle_id
), reports AS (
  SELECT puzzle_id,count(DISTINCT player_id)::int reporters,
    count(*) FILTER(WHERE reason='broken')::int broken_reports
  FROM draft_run_decision_reports
  WHERE review_status='open' AND corpus_version=$1
  GROUP BY puzzle_id
), ranked AS (
  SELECT m.*,coalesce(r.reporters,0) reporters,coalesce(r.broken_reports,0) broken_reports,
    round(100.0*m.matches/nullif(m.answers,0),1) trophy_match_pct,
    round(100.0*m.likely_left/nullif(m.mature_views,0),1) likely_left_pct,
    (m.answers>=12 AND m.implied_points>=80 AND m.matches*100.0/nullif(m.answers,0)<35) unexpected_choices,
    (m.mature_views>=12 AND m.likely_left>=4 AND m.likely_left*100.0/nullif(m.mature_views,0)>=25) high_abandonment,
    (coalesce(r.reporters,0)>=2 OR coalesce(r.broken_reports,0)>=2) repeated_reports
  FROM decision_metrics m LEFT JOIN reports r USING(puzzle_id)
)
SELECT puzzle_id,set_id,pick_number,implied_points,views,answers,matches,mature_views,
  likely_left,reporters,broken_reports,trophy_match_pct,likely_left_pct,
  unexpected_choices,high_abandonment,repeated_reports
FROM ranked
WHERE unexpected_choices OR high_abandonment OR repeated_reports
ORDER BY repeated_reports DESC,broken_reports DESC,unexpected_choices DESC,
  high_abandonment DESC,answers DESC,puzzle_id
LIMIT 20`;

// Acquisition touches are client-observed arrivals (not total clicks). Daily
// starts/completions are authoritative run rows with earliest observed source
// present *before* the run, on every corpus version. First-touch player counts
// are not signups.
export const ADMIN_CAMPAIGN_SQL=`WITH first_touch AS MATERIALIZED (
  SELECT DISTINCT ON (e.player_id) e.player_id,e.created_at,
    coalesce(nullif(e.event_props->>'source',''),'direct') source,
    coalesce(nullif(e.event_props->>'campaign',''),'(none)') campaign
  FROM analytics_events e
  WHERE e.event_name='acquisition_touch' AND e.player_id IS NOT NULL
  ORDER BY e.player_id,e.created_at,e.id
), arrivals AS (
  SELECT coalesce(nullif(event_props->>'source',''),'direct') source,
    coalesce(nullif(event_props->>'campaign',''),'(none)') campaign,
    count(*)::int tracked_arrivals,count(DISTINCT player_id)::int arriving_players
  FROM analytics_events
  WHERE event_name='acquisition_touch'
    AND created_at>=($1::date::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND created_at<(($2::date+1)::timestamp AT TIME ZONE 'America/Los_Angeles')
  GROUP BY 1,2
), daily_runs AS (
  SELECT coalesce(t.source,'direct') source,coalesce(t.campaign,'(none)') campaign,
    count(*)::int daily_starts,
    count(*) FILTER(WHERE (CASE WHEN s.score IS NOT NULL THEN true ELSE jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) END))::int daily_completions
  FROM draft_run_sessions s
  JOIN players p ON p.id=s.player_id
  LEFT JOIN first_touch t ON t.player_id=s.player_id AND t.created_at<=s.created_at
  WHERE s.day BETWEEN $1::date AND $2::date
    AND s.practice_filters IS NULL AND NOT s.measurement_qa
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS(SELECT 1 FROM account_links l JOIN pack1_admins a ON a.auth_user_id=l.auth_user_id WHERE l.player_id=s.player_id)
  GROUP BY 1,2
), first_players AS (
  SELECT t.source,t.campaign,count(*)::int new_tracked_players
  FROM first_touch t
  WHERE t.created_at>=($1::date::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND t.created_at<(($2::date+1)::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND NOT EXISTS(SELECT 1 FROM draft_run_sessions old WHERE old.player_id=t.player_id AND old.created_at<t.created_at)
    AND NOT EXISTS(SELECT 1 FROM game_results old WHERE old.player_id=t.player_id AND old.played_at<t.created_at)
  GROUP BY 1,2
), keys AS (
  SELECT source,campaign FROM arrivals UNION SELECT source,campaign FROM daily_runs
  UNION SELECT source,campaign FROM first_players
)
SELECT k.source,k.campaign,coalesce(a.tracked_arrivals,0) tracked_arrivals,
  coalesce(a.arriving_players,0) arriving_players,
  coalesce(d.daily_starts,0) daily_starts,coalesce(d.daily_completions,0) daily_completions,
  coalesce(n.new_tracked_players,0) new_tracked_players
FROM keys k LEFT JOIN arrivals a USING(source,campaign)
LEFT JOIN daily_runs d USING(source,campaign)
LEFT JOIN first_players n USING(source,campaign)
ORDER BY daily_completions DESC,daily_starts DESC,tracked_arrivals DESC,k.source,k.campaign
LIMIT 80`;

// Daily windows follow the scheduled Pacific game day. Non-Daily starts use
// created_at and completions use the immutable acceptance timestamp, with an
// explicit persistence-time fallback for legacy rows. A started cohort can
// finish after the window; its eventual completion rate is not a ratio of
// independent start and completion volumes.
const PLATFORM_SCOPES=new Set(['daily','practice','shared','creator','all']);
// Final-pick acceptance assigns the score in the same optimistic UPDATE as
// the final answer. Prefer that compact authoritative completion fact; the
// exact answer-count fallback retains legacy/unscored complete runs (and
// synthetic fixtures). This avoids detoasting every completed answer history.
// The reviewed production-sized clone had zero scored/partial mismatches.
// Keep historical attribution and all other Admin report definitions unchanged.
const PLATFORM_SCOPE_CTE=`WITH bounds AS (
  SELECT ($1::date::timestamp AT TIME ZONE 'America/Los_Angeles') lo,
    (($2::date+1)::timestamp AT TIME ZONE 'America/Los_Angeles') hi
), resume_window AS MATERIALIZED (
  SELECT session_id,resume_day,platform FROM draft_run_resume_observations
  WHERE resume_day BETWEEN $1::date AND $2::date
), candidate_runs AS MATERIALIZED (
  SELECT s.id,s.player_id,s.environment,s.day,
    CASE WHEN s.day IS NOT NULL THEN 'daily'
         WHEN s.creator_challenge_id IS NOT NULL THEN 'creator'
         WHEN s.challenge_id IS NOT NULL THEN 'shared' ELSE 'practice' END run_scope,
    CASE WHEN s.day IS NULL AND s.creator_challenge_id IS NULL AND s.challenge_id IS NULL
      AND jsonb_array_length(s.custom_set_ids)>0 THEN 'custom' ELSE s.environment END report_format,
    coalesce(a.auth_user_id::text,'guest:'||s.player_id::text) person_id,
    (CASE WHEN s.score IS NOT NULL THEN true ELSE jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) END) complete,
    s.start_attribution_recorded_at,s.completion_accepted_at,
    coalesce(s.day,(s.created_at AT TIME ZONE 'America/Los_Angeles')::date) start_day,
    coalesce(s.day,(coalesce(s.completion_accepted_at,s.result_persisted_at) AT TIME ZONE 'America/Los_Angeles')::date) finish_day,
    CASE WHEN s.start_platform='unknown' AND s.start_native_transport THEN 'native_unknown' ELSE s.start_platform END start_platform,
    CASE WHEN s.completion_platform='unknown' AND s.completion_native_transport THEN 'native_unknown' ELSE s.completion_platform END completion_platform,
    CASE WHEN s.day IS NOT NULL THEN true ELSE s.created_at>=b.lo AND s.created_at<b.hi END started_in_window,
    CASE WHEN s.day IS NOT NULL THEN true ELSE
      coalesce(coalesce(s.completion_accepted_at,s.result_persisted_at)>=b.lo AND coalesce(s.completion_accepted_at,s.result_persisted_at)<b.hi,false) END finished_in_window,
    s.day IS NULL AND s.completion_accepted_at IS NULL AND s.result_persisted_at IS NOT NULL legacy_finish_time,
    s.day IS NULL AND s.completion_accepted_at IS NULL AND s.result_persisted_at IS NULL unplaced_finish_time
  FROM draft_run_sessions s JOIN players p ON p.id=s.player_id
  LEFT JOIN account_links a ON a.player_id=s.player_id CROSS JOIN bounds b
  WHERE (
    ($3 IN ('daily','all') AND s.day BETWEEN $1::date AND $2::date)
    OR ($3<>'daily' AND s.day IS NULL AND (
      (s.created_at>=b.lo AND s.created_at<b.hi)
      OR (s.completion_accepted_at>=b.lo AND s.completion_accepted_at<b.hi)
      OR (s.completion_accepted_at IS NULL AND s.result_persisted_at>=b.lo AND s.result_persisted_at<b.hi)
      OR EXISTS(SELECT 1 FROM resume_window r WHERE r.session_id=s.id)
    ))
  )
    AND s.practice_filters IS NULL AND NOT s.measurement_qa
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS (SELECT 1 FROM account_links l JOIN pack1_admins admin ON admin.auth_user_id=l.auth_user_id WHERE l.player_id=s.player_id)
), scoped_runs AS MATERIALIZED (
  SELECT * FROM candidate_runs WHERE $3='all' OR run_scope=$3
)`;
const PLATFORM_EVENTS=`, platform_events AS (
  SELECT id session_id,report_format environment,player_id,person_id,start_platform platform,'start' event_kind,complete,false legacy_finish_time,unplaced_finish_time,start_attribution_recorded_at IS NOT NULL stamped
  FROM scoped_runs WHERE started_in_window
  UNION ALL
  SELECT id,report_format,player_id,person_id,completion_platform,'completion',true,legacy_finish_time,false,completion_accepted_at IS NOT NULL
  FROM scoped_runs WHERE complete AND finished_in_window
  UNION ALL
  SELECT s.id,s.report_format,s.player_id,s.person_id,r.platform,'resume',s.complete,false,false,true
  FROM scoped_runs s JOIN resume_window r ON r.session_id=s.id
)`;
const PLATFORM_TOTALS=`SELECT coalesce(environment,'all') environment,coalesce(platform,'all') platform,
  count(*) FILTER(WHERE event_kind='start')::int run_starts,
  count(*) FILTER(WHERE event_kind='completion')::int run_completions,
  count(DISTINCT session_id) FILTER(WHERE event_kind='resume')::int observed_resumed_runs,
  count(*) FILTER(WHERE event_kind='start' AND stamped)::int instrumented_starts,
  count(*) FILTER(WHERE event_kind='completion' AND stamped)::int instrumented_completions,
  count(*) FILTER(WHERE event_kind='start' AND complete)::int completed_start_cohort,
  count(*) FILTER(WHERE event_kind='completion' AND legacy_finish_time)::int legacy_timed_completions,
  count(*) FILTER(WHERE event_kind='start' AND complete AND unplaced_finish_time)::int unplaced_completed_starts,
  count(DISTINCT player_id) FILTER(WHERE event_kind='completion')::int completing_player_ids,
  count(DISTINCT person_id) FILTER(WHERE event_kind='completion')::int completing_linked_or_guest_identities,
  count(DISTINCT player_id)::int active_player_ids
FROM platform_events
GROUP BY GROUPING SETS ((environment,platform),(environment),(platform),())
ORDER BY environment,platform`;
export const ADMIN_PLATFORM_SQL=PLATFORM_SCOPE_CTE+PLATFORM_EVENTS+'\n'+PLATFORM_TOTALS;

// Distinct active IDs and returning finishers are recomputed for each calendar
// period. Partial weeks/months cover only the requested dates. "Returning"
// means a prior completed Daily, not a causal effect of platform choice.
export const ADMIN_PLATFORM_TRENDS_SQL=PLATFORM_SCOPE_CTE+`, activity AS (
  SELECT report_format environment,player_id,person_id,start_platform platform,start_day report_day,'start' kind FROM scoped_runs WHERE started_in_window
  UNION ALL SELECT report_format,player_id,person_id,completion_platform,finish_day,'completion' FROM scoped_runs WHERE complete AND finished_in_window
  UNION ALL SELECT s.report_format,s.player_id,s.person_id,r.platform,r.resume_day,'resume' FROM scoped_runs s JOIN resume_window r ON r.session_id=s.id
), relevant AS MATERIALIZED (
  SELECT DISTINCT person_id FROM activity
), first_daily AS (
  SELECT r.person_id,min(s.day) first_day FROM draft_run_sessions s JOIN players p ON p.id=s.player_id
  LEFT JOIN account_links a ON a.player_id=s.player_id
  JOIN relevant r ON r.person_id=coalesce(a.auth_user_id::text,'guest:'||s.player_id::text)
  WHERE s.day IS NOT NULL AND (CASE WHEN s.score IS NOT NULL THEN true ELSE jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) END)
    AND s.practice_filters IS NULL AND NOT s.measurement_qa AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS(SELECT 1 FROM pack1_admins admin WHERE admin.auth_user_id=a.auth_user_id)
  GROUP BY r.person_id
), periods AS (
  SELECT a.*,d.kind period,d.report_start,greatest(d.report_start,$1::date) covered_start
  FROM activity a CROSS JOIN LATERAL (VALUES
    ('day',a.report_day),('week',date_trunc('week',a.report_day::timestamp)::date),
    ('month',date_trunc('month',a.report_day::timestamp)::date)) d(kind,report_start)
), counts AS (
  SELECT period,report_start::text period_start,coalesce(environment,'all') environment,coalesce(platform,'all') platform,
    count(*) FILTER(WHERE p.kind='start')::int starts,count(*) FILTER(WHERE p.kind='completion')::int completions,
    count(DISTINCT player_id)::int active_player_ids,count(DISTINCT person_id)::int active_identities,
    count(DISTINCT player_id) FILTER(WHERE p.kind='completion')::int completing_player_ids,
    count(DISTINCT person_id) FILTER(WHERE p.kind='completion' AND f.first_day<p.covered_start)::int returning_daily_identities
  FROM periods p LEFT JOIN first_daily f USING(person_id)
  GROUP BY GROUPING SETS ((period,report_start,environment,platform),(period,report_start,environment),(period,report_start,platform),(period,report_start))
)
SELECT * FROM counts ORDER BY period,period_start,environment,platform`;

// First stored stamp is evidence, not an asserted deployment timestamp.
export const ADMIN_ATTRIBUTION_COVERAGE_SQL=`SELECT
  (SELECT min(start_attribution_recorded_at)::text FROM draft_run_sessions WHERE practice_filters IS NULL AND start_attribution_recorded_at IS NOT NULL) first_start_stamp,
  (SELECT min(completion_accepted_at)::text FROM draft_run_sessions WHERE practice_filters IS NULL AND completion_accepted_at IS NOT NULL) first_completion_stamp,
  (SELECT min(r.first_resumed_at)::text FROM draft_run_resume_observations r JOIN draft_run_sessions s ON s.id=r.session_id WHERE s.practice_filters IS NULL) first_resume_stamp`;

// Only completions in the requested window contribute. The transition matrix
// counts runs; adoption counts existing linked-account or guest identities.
// Unknown never implies a platform and "only" means only among observed known
// transports, not a claim about other devices or browsing.
const PLATFORM_DETAILS=`, completing AS MATERIALIZED (
  SELECT report_format environment,person_id,start_platform,completion_platform
  FROM scoped_runs WHERE complete AND finished_in_window
), transitions AS (
  SELECT coalesce(environment,'all') environment,start_platform,completion_platform,count(*)::int completions
  FROM completing GROUP BY GROUPING SETS ((environment,start_platform,completion_platform),(start_platform,completion_platform))
), identities AS (
  SELECT coalesce(environment,'all') environment,person_id,
    bool_or(completion_platform='web') web,
    bool_or(completion_platform IN ('ios','android','native_unknown')) native,
    bool_or(completion_platform='ios') ios,bool_or(completion_platform='android') android,
    bool_or(completion_platform='native_unknown') native_os_unknown,
    bool_or(completion_platform='unknown') unknown
  FROM completing GROUP BY GROUPING SETS ((environment,person_id),(person_id))
), adoption AS (
  SELECT environment,count(*)::int total_identities,
    count(*) FILTER(WHERE web AND NOT native)::int web_only_observed,
    count(*) FILTER(WHERE native AND NOT web)::int native_only_observed,
    count(*) FILTER(WHERE web AND native)::int web_and_native,
    count(*) FILTER(WHERE NOT web AND NOT native)::int unknown_only,
    count(*) FILTER(WHERE ios AND android)::int ios_and_android,
    count(*) FILTER(WHERE ios AND NOT android AND NOT web AND NOT native_os_unknown)::int ios_only_observed,
    count(*) FILTER(WHERE android AND NOT ios AND NOT web AND NOT native_os_unknown)::int android_only_observed,
    count(*) FILTER(WHERE unknown)::int with_unknown
  FROM identities GROUP BY environment
)`;
const PLATFORM_BREAKDOWN=`SELECT coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY environment,start_platform,completion_platform) FROM transitions t),'[]'::jsonb)::text transitions,
  coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY environment) FROM adoption a),'[]'::jsonb)::text adoption`;

export const ADMIN_PLATFORM_DETAILS_SQL=PLATFORM_SCOPE_CTE+PLATFORM_DETAILS+'\n'+PLATFORM_BREAKDOWN;
export const ADMIN_PLATFORM_OVERVIEW_SQL=PLATFORM_SCOPE_CTE+PLATFORM_EVENTS+PLATFORM_DETAILS+`,
  totals AS (${PLATFORM_TOTALS}), breakdown AS (${PLATFORM_BREAKDOWN})
  SELECT (SELECT json_agg(t ORDER BY t.environment,t.platform) FROM totals t)::text platform_rows,
    transitions,adoption FROM breakdown`;

// First-Daily acquisition and retention are gameplay cohorts, NOT installs,
// traffic sources or account sign-ups. Compute each identity's history before
// the window filter. A first day with multiple transport categories gets a
// single mixed/uncertain bucket rather than an arbitrary timestamp tie-break.
export const ADMIN_PLATFORM_COHORT_SQL=`WITH eligible_daily AS MATERIALIZED (
  SELECT coalesce(a.auth_user_id::text,'guest:'||s.player_id::text) person_id,s.day,
    (CASE WHEN s.score IS NOT NULL THEN true ELSE jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) END) complete,
    CASE WHEN s.start_platform='unknown' AND s.start_native_transport THEN 'native_unknown' ELSE s.start_platform END start_platform,
    CASE WHEN s.completion_platform='unknown' AND s.completion_native_transport THEN 'native_unknown' ELSE s.completion_platform END completion_platform
  FROM draft_run_sessions s JOIN players p ON p.id=s.player_id
  LEFT JOIN account_links a ON a.player_id=s.player_id
  WHERE s.day IS NOT NULL AND s.day<=$3::date
    AND s.practice_filters IS NULL AND NOT s.measurement_qa
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS(SELECT 1 FROM account_links l JOIN pack1_admins admin ON admin.auth_user_id=l.auth_user_id WHERE l.player_id=s.player_id)
), identity_days AS (
  SELECT person_id,day,bool_or(complete) complete,
    CASE WHEN count(DISTINCT start_platform)>1 THEN 'mixed' ELSE min(start_platform) END start_platform,
    CASE WHEN count(DISTINCT completion_platform) FILTER(WHERE complete)>1 THEN 'mixed'
         ELSE min(completion_platform) FILTER(WHERE complete) END completion_platform
  FROM eligible_daily GROUP BY person_id,day
), histories AS (
  SELECT person_id,min(day) first_start,min(day) FILTER(WHERE complete) first_completion,
    (array_agg(start_platform ORDER BY day))[1] first_start_platform,
    (array_agg(completion_platform ORDER BY day) FILTER(WHERE complete))[1] first_completion_platform,
    array_agg(day ORDER BY day) FILTER(WHERE complete) completed_days
  FROM identity_days GROUP BY person_id
), cohorts AS (
  SELECT 'first_start' kind,first_start_platform platform,first_start cohort_day,
    coalesce(first_completion BETWEEN first_start AND first_start+6,false) converted,
    false next_return,false week_return,false three_in_seven,false exact7,false exact14,false exact30,false return14,false return30,false seven_in_30,false fifteen_in_30
  FROM histories WHERE first_start BETWEEN $1::date AND $2::date
  UNION ALL
  SELECT 'first_completion',first_completion_platform,first_completion,false,
    first_completion+1=ANY(completed_days),
    EXISTS(SELECT 1 FROM unnest(completed_days) d(day) WHERE d.day BETWEEN first_completion+1 AND first_completion+7),
    (SELECT count(*) FROM unnest(completed_days) d(day) WHERE d.day BETWEEN first_completion AND first_completion+6)>=3,
    first_completion+7=ANY(completed_days),first_completion+14=ANY(completed_days),first_completion+30=ANY(completed_days),
    EXISTS(SELECT 1 FROM unnest(completed_days) d(day) WHERE d.day BETWEEN first_completion+1 AND first_completion+14),
    EXISTS(SELECT 1 FROM unnest(completed_days) d(day) WHERE d.day BETWEEN first_completion+1 AND first_completion+30),
    (SELECT count(*) FROM unnest(completed_days) d(day) WHERE d.day BETWEEN first_completion AND first_completion+29)>=7,
    (SELECT count(*) FROM unnest(completed_days) d(day) WHERE d.day BETWEEN first_completion AND first_completion+29)>=15
  FROM histories WHERE first_completion BETWEEN $1::date AND $2::date
)
SELECT kind,coalesce(platform,'all') platform,count(*)::int cohort_people,
  count(*) FILTER(WHERE kind='first_start' AND cohort_day+6<$3::date)::int conversion_mature,
  count(*) FILTER(WHERE kind='first_start' AND cohort_day+6<$3::date AND converted)::int conversion_completed,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+1<$3::date)::int next_day_mature,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+1<$3::date AND next_return)::int next_day_returned,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+7<$3::date)::int seven_day_mature,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+7<$3::date AND week_return)::int seven_day_returned,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+6<$3::date)::int three_in_seven_mature,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+6<$3::date AND three_in_seven)::int three_in_seven_reached,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+7<$3::date AND exact7)::int exact7_returned,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+14<$3::date)::int fourteen_day_mature,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+14<$3::date AND exact14)::int exact14_returned,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+14<$3::date AND return14)::int fourteen_day_returned,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+30<$3::date)::int thirty_day_mature,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+30<$3::date AND exact30)::int exact30_returned,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+30<$3::date AND return30)::int thirty_day_returned,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+29<$3::date)::int activity30_mature,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+29<$3::date AND seven_in_30)::int seven_in_30_reached,
  count(*) FILTER(WHERE kind='first_completion' AND cohort_day+29<$3::date AND fifteen_in_30)::int fifteen_in_30_reached
FROM cohorts GROUP BY GROUPING SETS ((kind,platform),(kind)) ORDER BY kind,platform`;

// Existing membership UI markers are client telemetry, not payment receipts.
// Distinguish older client-declared context from server-stamped transport.
// First offer per existing identity in the selected window anchors a mature
// seven-day observation, not a causal or new-paid-subscriber conversion.
export const ADMIN_MEMBERSHIP_PLATFORM_SQL=`WITH bounds AS (
  SELECT ($1::date::timestamp AT TIME ZONE 'America/Los_Angeles') lo,
    (($2::date+1)::timestamp AT TIME ZONE 'America/Los_Angeles') hi
), eligible AS MATERIALIZED (
  SELECT p.id player_id,a.auth_user_id,coalesce(a.auth_user_id::text,'guest:'||p.id::text) person_id
  FROM players p LEFT JOIN account_links a ON a.player_id=p.id
  WHERE NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS(SELECT 1 FROM draft_run_sessions s WHERE s.player_id=p.id AND s.measurement_qa)
    AND NOT EXISTS(SELECT 1 FROM pack1_admins admin WHERE admin.auth_user_id=a.auth_user_id)
), event_pool AS MATERIALIZED (
  SELECT e.id,e.created_at,p.person_id,e.event_name,
    CASE WHEN e.event_props->>'attribution_platform' IN ('web','ios','android','native_unknown','unknown') THEN e.event_props->>'attribution_platform'
      WHEN e.event_props->>'context' IN ('web','ios','android') THEN e.event_props->>'context' ELSE 'unknown' END platform,
    CASE WHEN e.event_props->>'attribution_platform' IN ('web','ios','android','native_unknown','unknown') THEN 'gateway'
      WHEN e.event_props->>'context' IN ('web','ios','android') THEN 'legacy_declared' ELSE 'unknown' END basis,
    e.created_at<b.hi in_window
  FROM analytics_events e JOIN eligible p USING(player_id) CROSS JOIN bounds b
  WHERE e.created_at>=b.lo AND e.created_at<least(b.hi+interval '7 days',now())
    AND (e.event_name IN ('membership_offer_viewed','membership_purchase_clicked','membership_checkout_started','membership_connection_started',
      'membership_connection_succeeded','membership_restore_started','membership_verification_succeeded','membership_purchase_cancelled','membership_purchase_failed')
      OR (e.event_name='elite_activated' AND e.event_props->>'provider'='patreon'))
), stages AS (
  SELECT coalesce(platform,'all') platform,coalesce(basis,'all') basis,
    count(DISTINCT person_id) FILTER(WHERE event_name='membership_offer_viewed')::int offer_people,
    count(DISTINCT person_id) FILTER(WHERE event_name='membership_purchase_clicked')::int click_people,
    count(DISTINCT person_id) FILTER(WHERE event_name='membership_checkout_started')::int checkout_people,
    count(DISTINCT person_id) FILTER(WHERE event_name='membership_connection_started')::int connection_people,
    count(DISTINCT person_id) FILTER(WHERE event_name='membership_connection_succeeded')::int connected_people,
    count(DISTINCT person_id) FILTER(WHERE event_name='membership_restore_started')::int restore_people,
    count(DISTINCT person_id) FILTER(WHERE event_name='membership_verification_succeeded')::int verification_people,
    count(DISTINCT person_id) FILTER(WHERE event_name='membership_purchase_cancelled')::int cancelled_people,
    count(DISTINCT person_id) FILTER(WHERE event_name='membership_purchase_failed')::int failed_people
  FROM event_pool WHERE in_window AND event_name<>'elite_activated'
  GROUP BY GROUPING SETS ((platform,basis),())
), first_offers AS MATERIALIZED (
  SELECT DISTINCT ON (person_id) person_id,created_at,platform,basis
  FROM event_pool WHERE in_window AND event_name='membership_offer_viewed'
  ORDER BY person_id,created_at,id
), followup_events AS MATERIALIZED (
  SELECT person_id,created_at,event_name FROM event_pool WHERE event_name<>'membership_offer_viewed'
  UNION ALL
  SELECT p.person_id,a.created_at,'apple_production_chain_observed'
  FROM apple_subscription_entitlements a JOIN eligible p USING(auth_user_id) CROSS JOIN bounds b
  WHERE a.environment='Production' AND a.created_at>=b.lo AND a.created_at<least(b.hi+interval '7 days',now())
  UNION ALL
  SELECT p.person_id,g.created_at,'play_production_token_observed'
  FROM google_play_subscription_entitlements g JOIN eligible p USING(auth_user_id) CROSS JOIN bounds b
  WHERE g.environment='Production' AND g.created_at>=b.lo AND g.created_at<least(b.hi+interval '7 days',now())
), flags AS (
  SELECT f.person_id,f.platform,f.basis,f.created_at+interval '7 days'<=now() mature,
    bool_or(e.event_name='membership_purchase_clicked') clicked,
    bool_or(e.event_name IN ('membership_checkout_started','membership_connection_started')) attempted,
    bool_or(e.event_name='membership_verification_succeeded') verification_marker,
    bool_or(e.event_name='elite_activated') patreon_activation,
    bool_or(e.event_name='apple_production_chain_observed') apple_observation,
    bool_or(e.event_name='play_production_token_observed') play_observation,
    bool_or(e.event_name IN ('elite_activated','apple_production_chain_observed','play_production_token_observed')) any_provider_observation
  FROM first_offers f LEFT JOIN followup_events e ON e.person_id=f.person_id AND e.created_at>=f.created_at AND e.created_at<f.created_at+interval '7 days'
  GROUP BY f.person_id,f.platform,f.basis,f.created_at
), followups AS (
  SELECT coalesce(platform,'all') platform,coalesce(basis,'all') basis,
    count(*)::int offer_cohort,count(*) FILTER(WHERE mature)::int mature,
    count(*) FILTER(WHERE mature AND clicked)::int clicked,
    count(*) FILTER(WHERE mature AND attempted)::int attempted,
    count(*) FILTER(WHERE mature AND verification_marker)::int verification_marker,
    count(*) FILTER(WHERE mature AND patreon_activation)::int patreon_activation,
    count(*) FILTER(WHERE mature AND apple_observation)::int apple_observation,
    count(*) FILTER(WHERE mature AND play_observation)::int play_observation,
    count(*) FILTER(WHERE mature AND any_provider_observation)::int any_provider_observation
  FROM flags GROUP BY GROUPING SETS ((platform,basis),())
)
SELECT coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY basis,platform) FROM stages s),'[]'::jsonb)::text stages,
  coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY basis,platform) FROM followups f),'[]'::jsonb)::text followups`;

// Membership-eligible placement proxies only. Start != home impression and
// final acceptance != results render. Retain unknown platform/eligibility.
// No per-player, sponsor or device records leave the database.
// A checked placement is evidence from the existing serving endpoint, not
// a game start, completion, actual ad impression, or projected inventory.
// Deduplicate repeat checks within player/placement/platform/Pacific day.
// A changing membership decision within that bucket is conservatively blocked.
export const ADMIN_SPONSOR_INVENTORY_SQL=`WITH checks AS MATERIALIZED (
  SELECT e.player_id,coalesce(a.auth_user_id::text,'guest:'||e.player_id::text) person_id,
    (e.created_at AT TIME ZONE 'America/Los_Angeles')::date observed_day,
    CASE WHEN e.event_props->>'placement' IN ('home_banner','presenting_home','leaderboard') THEN e.event_props->>'placement'
      WHEN e.event_props->>'placement' LIKE 'format_home:%' THEN 'format_home'
      ELSE 'result' END stage,
    CASE WHEN e.event_props->>'placement' IN ('home_banner','presenting_home','leaderboard') THEN 'hub'
      ELSE split_part(e.event_props->>'placement',':',2) END environment,
    e.event_props->>'platform' platform,e.event_props->>'eligibility' eligibility
  FROM analytics_events e JOIN players p ON p.id=e.player_id LEFT JOIN account_links a ON a.player_id=e.player_id
  WHERE e.event_name='sponsor_placement_checked' AND coalesce(e.event_props->>'observation','visit')='visit'
    AND e.created_at>=($1::date::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND e.created_at<(($2::date+1)::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND e.event_props->>'placement' IN (${ALL_INVENTORY.map(slot=>"'"+slot+"'").join(',')})
    AND e.event_props->>'platform' IN ('web','ios','android','native_unknown','unknown')
    AND e.event_props->>'eligibility' IN ('eligible','ad_free','blocked','unknown')
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS(SELECT 1 FROM draft_run_sessions s WHERE s.player_id=p.id AND s.measurement_qa)
    AND NOT EXISTS(SELECT 1 FROM account_links l JOIN pack1_admins admin ON admin.auth_user_id=l.auth_user_id WHERE l.player_id=p.id)
), opportunities AS (
  SELECT player_id,person_id,observed_day,stage,environment,platform,
    CASE WHEN count(DISTINCT eligibility)>1 THEN 'blocked' ELSE min(eligibility) END eligibility
  FROM checks GROUP BY player_id,person_id,observed_day,stage,environment,platform
)
SELECT stage,coalesce(environment,'all') environment,coalesce(platform,'all') platform,
  count(*)::int opportunities,count(DISTINCT observed_day)::int observed_days,
  count(DISTINCT player_id)::int player_ids,count(DISTINCT person_id)::int identities,
  count(*) FILTER(WHERE eligibility='eligible')::int membership_eligible,
  count(DISTINCT person_id) FILTER(WHERE eligibility='eligible')::int eligible_identities,
  count(DISTINCT player_id) FILTER(WHERE eligibility='eligible')::int eligible_player_ids,
  count(*) FILTER(WHERE eligibility='ad_free')::int ad_free,
  count(*) FILTER(WHERE eligibility='blocked')::int blocked,
  count(*) FILTER(WHERE eligibility='unknown')::int unknown
FROM opportunities GROUP BY GROUPING SETS ((stage,environment,platform),(stage,environment),(stage,platform),(stage))
ORDER BY stage,environment,platform`;

// Only observed result-placement eligibility, not total inventory. Require
// checks on every day of the fixed past window, reconciled states and a
// large cohort. No granular external output or inferred missing observations.
export function sponsorShareablePlanning(rows,from,to,today=gameDateKey()) {
  const days=(Date.parse(to)-Date.parse(from))/86400000+1;
  const totals=rows.filter(r=>r.stage==='result'&&r.environment==='all'&&r.platform==='all');
  const total=totals[0];
  const validCount=value=>(typeof value==='number'||typeof value==='string'&&/^\d+$/.test(value))&&Number.isSafeInteger(Number(value))&&Number(value)>=0;
  const fields=['opportunities','observed_days','membership_eligible','eligible_identities','ad_free','unknown','blocked'];
  if(!validDate(from)||!validDate(to)||!validDate(today)||to>=today||days!==30||totals.length!==1||
     !fields.every(k=>validCount(total[k]))||Number(total.observed_days)!==30||Number(total.eligible_identities)<20||
     Number(total.eligible_identities)>Number(total.membership_eligible)||
     Number(total.unknown)!==0||Number(total.blocked)!==0||
     Number(total.opportunities)!==Number(total.membership_eligible)+Number(total.ad_free))
    return {available:false,reason:'Requires observed result-placement checks on all 30 completed days, reconciled eligibility and at least 20 eligible identities. No extrapolation.'};
  return {available:true,from,to,eligible_result_placement_checks:Number(total.membership_eligible),
    definition:'Observed membership-eligible result placement player-day/platform/format buckets only; not all completions, unique impressions, or guaranteed delivery. External use requires owner review of fixed, non-overlapping periods.'};
}

// Existing interaction telemetry only: gateway-derived platform, never infer
// a historical platform from context. These counts are not account signups,
// installs, purchases, or unique people. The Admin report is internal.
export const ADMIN_PRODUCT_PLATFORM_SQL=`WITH product_events AS (
  SELECT e.event_name,e.player_id,
    CASE WHEN e.event_props->>'attribution_platform' IN ('web','ios','android','native_unknown','unknown')
      THEN e.event_props->>'attribution_platform' ELSE 'unknown' END platform,
    e.event_props->>'attribution_platform' IN ('web','ios','android','native_unknown','unknown') stamped
  FROM analytics_events e JOIN players p ON p.id=e.player_id
  WHERE e.created_at>=($1::date::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND e.created_at<(($2::date+1)::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND e.event_name IN (${PRODUCT_PLATFORM_EVENTS.map(name=>"'"+name+"'").join(',')},'account_claimed','elite_activated')
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS(SELECT 1 FROM draft_run_sessions s WHERE s.player_id=p.id AND s.measurement_qa)
    AND NOT EXISTS(SELECT 1 FROM account_links l JOIN pack1_admins a ON a.auth_user_id=l.auth_user_id WHERE l.player_id=p.id)
)
SELECT event_name,coalesce(platform,'all') platform,count(*)::int events,
  count(DISTINCT player_id)::int player_ids,count(*) FILTER(WHERE stamped)::int stamped_events
FROM product_events GROUP BY GROUPING SETS ((event_name,platform),(event_name)) ORDER BY event_name,platform`;

// Existing authenticated linkage only. Compare the same accounts over
// fourteen fully elapsed game days on each side of first observed native
// completion. The anchor day is excluded, and all-platform totals retain
// unknown completions. This is descriptive, not install attribution or causal.
export const ADMIN_NATIVE_ADOPTION_SQL=`WITH completed AS MATERIALIZED (
  SELECT a.auth_user_id,s.day,
    CASE WHEN s.completion_platform='unknown' AND s.completion_native_transport THEN 'native_unknown' ELSE s.completion_platform END platform
  FROM draft_run_sessions s JOIN account_links a ON a.player_id=s.player_id JOIN players p ON p.id=s.player_id
  WHERE s.day IS NOT NULL AND s.day<$3::date AND (CASE WHEN s.score IS NOT NULL THEN true ELSE jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) END)
    AND s.practice_filters IS NULL AND NOT s.measurement_qa AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS(SELECT 1 FROM pack1_admins admin WHERE admin.auth_user_id=a.auth_user_id)
), first_native AS (
  SELECT auth_user_id,min(day) FILTER(WHERE platform IN ('ios','android','native_unknown')) anchor_day
  FROM completed GROUP BY auth_user_id
), matched AS (
  SELECT f.auth_user_id,f.anchor_day,
    count(*) FILTER(WHERE c.day<f.anchor_day)::int before_total,
    count(*) FILTER(WHERE c.day>f.anchor_day)::int after_total,
    count(*) FILTER(WHERE c.day<f.anchor_day AND c.platform='web')::int before_web,
    count(*) FILTER(WHERE c.day>f.anchor_day AND c.platform='web')::int after_web,
    count(*) FILTER(WHERE c.day>f.anchor_day AND c.platform IN ('ios','android','native_unknown'))::int after_native,
    count(*) FILTER(WHERE c.day<f.anchor_day AND c.platform='unknown')::int before_unknown,
    count(*) FILTER(WHERE c.day>f.anchor_day AND c.platform='unknown')::int after_unknown
  FROM first_native f JOIN completed c ON c.auth_user_id=f.auth_user_id AND c.day BETWEEN f.anchor_day-14 AND f.anchor_day+14 AND c.day<>f.anchor_day
  WHERE f.anchor_day BETWEEN $1::date AND $2::date AND f.anchor_day+14<$3::date
  GROUP BY f.auth_user_id,f.anchor_day
  HAVING count(*) FILTER(WHERE c.day<f.anchor_day AND c.platform='web')>0
)
SELECT count(*)::int matched_accounts,coalesce(sum(before_total),0)::int before_total,
  coalesce(sum(after_total),0)::int after_total,coalesce(sum(before_web),0)::int before_web,
  coalesce(sum(after_web),0)::int after_web,coalesce(sum(after_native),0)::int after_native,
  coalesce(sum(before_unknown),0)::int before_unknown,coalesce(sum(after_unknown),0)::int after_unknown
FROM matched`;

// On-demand reports only. Keep raw session, visit and player IDs in Postgres.
export const TRAFFIC_SQL=`WITH events AS MATERIALIZED (
 SELECT e.player_id,pair.day, pair.day >= $1::date AS current_window,e.event_name name,
   e.event_props->>'visit' visit,e.event_props->>'session_id' session,coalesce(e.event_props->>'attribution_platform','unknown') platform,
   e.event_props->>'country' country,coalesce(nullif(e.event_props->>'source',''),nullif(e.event_props->>'referrer_host',''),'Direct or unknown') source,
   CASE WHEN e.event_name='active_seconds' AND e.event_props->>'duration' ~ '^[0-9]{1,3}$'
     THEN least(300,(e.event_props->>'duration')::int) END duration
 FROM analytics_events e JOIN players p ON p.id=e.player_id
 CROSS JOIN LATERAL (SELECT (e.created_at AT TIME ZONE 'America/Los_Angeles')::date AS day) pair
 WHERE e.created_at>=(($1::date-($2::date-$1::date+1))::timestamp AT TIME ZONE 'America/Los_Angeles')
   AND e.created_at<(($2::date+1)::timestamp AT TIME ZONE 'America/Los_Angeles')
   AND e.event_name IN ('page_view','acquisition_touch','game_completed','game_started','daily_started','daily_completed',
      'leaderboard_view','profile_view','archive_viewed','active_seconds','custom_practice_completed','sponsor_placement_checked')
   AND (e.event_name<>'sponsor_placement_checked' OR e.event_props->>'observation'='visit')
   AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
   AND NOT EXISTS(SELECT 1 FROM draft_run_sessions s WHERE s.player_id=p.id AND s.measurement_qa)
   AND NOT EXISTS(SELECT 1 FROM account_links l JOIN pack1_admins a ON a.auth_user_id=l.auth_user_id WHERE l.player_id=p.id)
), people AS (
 SELECT current_window,player_id,count(DISTINCT day) FILTER(WHERE name='page_view') visit_days,
 count(DISTINCT day) FILTER(WHERE name IN ('game_completed','custom_practice_completed')) play_days
 FROM events GROUP BY 1,2
), totals AS (
 SELECT current_window,count(*) FILTER(WHERE name='page_view') views,
 count(DISTINCT session) FILTER(WHERE name='page_view') sessions,
 count(DISTINCT (player_id,visit)) FILTER(WHERE name='sponsor_placement_checked') screen_visits,
 count(*) FILTER(WHERE name IN ('game_completed','custom_practice_completed')) games,
 count(*) FILTER(WHERE name IN ('game_completed','custom_practice_completed') AND (current_window,player_id) IN
   (SELECT current_window,player_id FROM people WHERE visit_days>0)) browser_games,
 count(*) FILTER(WHERE name='daily_started') starts,count(*) FILTER(WHERE name='daily_completed') finishes,
 count(*) FILTER(WHERE name='leaderboard_view') boards,count(*) FILTER(WHERE name='profile_view') profiles,
 count(*) FILTER(WHERE name='archive_viewed') archives,
 sum(duration)::float/nullif(count(DISTINCT session) FILTER(WHERE duration IS NOT NULL),0) seconds
 FROM events GROUP BY 1
), periods AS (
 SELECT * FROM totals JOIN (
 SELECT current_window,count(*) FILTER(WHERE visit_days>0) visitors,count(*) FILTER(WHERE visit_days>1) repeat_visitors,
 count(*) FILTER(WHERE play_days>0) players,avg(nullif(play_days,0)) days_played,
 sum(play_days)::float/($2::date-$1::date+1) avg_daily FROM people GROUP BY 1
 ) a USING(current_window)
), breakdown AS (
 SELECT kind,label,count(*) n FROM events CROSS JOIN LATERAL (VALUES
 ('platform',CASE WHEN name='page_view' THEN platform END),
 ('country',CASE WHEN name='page_view' THEN country END),
 ('source',CASE WHEN name='acquisition_touch' THEN source END)) b(kind,label)
 WHERE current_window AND label IS NOT NULL GROUP BY 1,2
 HAVING kind='platform' OR count(DISTINCT player_id)>=10
), ranked_breakdown AS (
 SELECT kind,label,n,row_number() OVER (PARTITION BY kind ORDER BY n DESC,label) rn FROM breakdown
), daily AS (
 SELECT day::text AS day,count(*) FILTER(WHERE name='page_view') views,
 count(DISTINCT player_id) FILTER(WHERE name IN ('game_completed','custom_practice_completed')) players
 FROM events WHERE current_window GROUP BY 1
)
SELECT (SELECT jsonb_agg(periods) FROM periods) periods,
 (SELECT jsonb_agg(daily ORDER BY day) FROM daily) daily,
 (SELECT jsonb_agg(jsonb_build_object('kind',kind,'label',label,'n',n) ORDER BY kind,n DESC,label) FROM ranked_breakdown WHERE rn<=10) breakdown`;

export const VISITS_SQL=`WITH visits AS (
 SELECT e.player_id,e.event_props->>'visit' visit,e.event_props->>'placement' slot,e.event_props->>'platform' platform,
 min((e.created_at AT TIME ZONE 'America/Los_Angeles')::date) FILTER(WHERE e.event_props->>'observation'='visit') AS day,
 bool_and(e.event_props->>'eligibility'='eligible') eligible,
 bool_or(e.event_props->>'observation'='visible') visible
 FROM analytics_events e JOIN players p ON p.id=e.player_id
 WHERE e.created_at>=($1::date::timestamp AT TIME ZONE 'America/Los_Angeles')
 AND e.created_at<(($2::date+1)::timestamp AT TIME ZONE 'America/Los_Angeles')
 AND e.event_name='sponsor_placement_checked' AND e.event_props->>'visit' IS NOT NULL
 AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
 AND NOT EXISTS(SELECT 1 FROM draft_run_sessions s WHERE s.player_id=p.id AND s.measurement_qa)
 AND NOT EXISTS(SELECT 1 FROM account_links l JOIN pack1_admins a ON a.auth_user_id=l.auth_user_id WHERE l.player_id=p.id)
 GROUP BY 1,2,3,4
), counts AS (
 SELECT slot,coalesce(platform,'all') platform,day,count(*)::int checks,
 count(*) FILTER(WHERE eligible)::int gross,count(*) FILTER(WHERE eligible AND visible)::int visible,
 count(DISTINCT player_id) FILTER(WHERE eligible)::int reach,
 count(DISTINCT (player_id,day)) FILTER(WHERE eligible)::int player_days,count(DISTINCT day)::int days
 FROM visits WHERE day IS NOT NULL GROUP BY GROUPING SETS ((slot,platform),(slot),(slot,platform,day),(slot,day))
), future AS (
 SELECT slot,count(DISTINCT d)::int reserved FROM jsonb_array_elements_text($3::jsonb) AS slots(slot)
 CROSS JOIN generate_series(1,30) d
 JOIN pack1_sponsorship_campaigns c ON c.state='scheduled'
 AND c.starts_at<(((now() AT TIME ZONE 'America/Los_Angeles')::date+d+1)::timestamp AT TIME ZONE 'America/Los_Angeles')
 AND c.ends_at>(((now() AT TIME ZONE 'America/Los_Angeles')::date+d)::timestamp AT TIME ZONE 'America/Los_Angeles')
 WHERE slot=ANY(c.inventory) GROUP BY 1
)
SELECT coalesce(c.slot,f.slot) slot,coalesce(c.platform,'all') platform,
 c.checks,c.gross,c.visible,c.reach,c.player_days,c.days,coalesce(f.reserved,0)::int reserved,
 CASE WHEN c.slot IS NULL THEN '[]'::jsonb ELSE
   (SELECT jsonb_agg(jsonb_build_object('day',a.day,'reach',a.reach,'gross',a.gross,'visible',a.visible) ORDER BY a.day)
   FROM counts a WHERE a.day IS NOT NULL AND a.slot=c.slot AND a.platform=c.platform) END daily
 FROM (SELECT * FROM counts WHERE day IS NULL) c FULL OUTER JOIN future f USING(slot)`;

export async function handleDashboardAdmin(request,query) {
  const url=new URL(request.url),path=url.pathname;
  if(request.method!=='GET')throw Object.assign(Error('Method not allowed.'),{status:405});
  if(path==='/v1/admin/overview/trends') {
    const day=gameDateKey(),data=await timed(query,'trends',ADMIN_TRENDS_SQL,[day]);
    const found=rows(data);
    return {generated_at:new Date().toISOString(),day,corpus_scope:'all',
      daily:found.filter(x=>x.kind==='day'),weekly:found.filter(x=>x.kind==='week')};
  }
  if(path==='/v1/admin/overview/sponsor-inventory') {
    const {from,to}=dateRange(url,{days:30,maxDays:90});
    if(to>gameDateKey())throw Object.assign(Error('Choose dates no later than today.'),{status:400});
    if(url.searchParams.get('detail')==='traffic'){
      const [traffic,visits]=await Promise.all([timed(query,'traffic',TRAFFIC_SQL,[from,to]),
        timed(query,'passive_visits',VISITS_SQL,[from,to,JSON.stringify(ALL_INVENTORY)])]);
      const parse=v=>(typeof v==='string'?JSON.parse(v):v)||[];
      const summary=rows(traffic)[0];
      return {from,to,internal_only:true,traffic:{periods:parse(summary.periods),daily:parse(summary.daily),breakdown:parse(summary.breakdown)},
        visits:rows(visits).map(r=>({...r,daily:parse(r.daily)}))};
    }
    const [inventory,social]=await Promise.all([timed(query,'sponsor_inventory',ADMIN_SPONSOR_INVENTORY_SQL,[from,to]),socialInventoryReport({from,to})]);
    const data=rows(inventory);
    return {social,generated_at:new Date().toISOString(),from,to,rows:data,internal_only:true,
      planning:sponsorShareablePlanning(data,from,to),
      measured_in_app_slots:ALL_INVENTORY,
      definitions:{presenting_home:'Observed eligibility check of the presenting-partner header; shared across all Dailies',
        leaderboard:'Observed eligibility check of the shared leaderboard attribution, independent of Daily format',
        home_banner:'Observed eligibility check of the Daily home banner',
        format_home:'Observed eligibility check of a format-specific Daily home placement',
        result:'Observed eligibility check of an owned completed Daily result placement, not final pick',
        eligible:'Membership decision on passive and direct placement requests, one checked player-day/platform/placement bucket. Mixed states are blocked. Not consent or delivery.',
        unknown:'Unobserved placements are not inferred. Passive visits can be measured independently of direct delivery. Other ad providers are not measured here.',
        impressions:'Not measured here: use the separate campaign render, viewability and click report.'}};
  }
  if(path==='/v1/admin/overview/membership-platforms') {
    const {from,to}=dateRange(url,{days:30,maxDays:90});
    if(to>gameDateKey())throw Object.assign(Error('Choose dates no later than today.'),{status:400});
    const data=rows(await timed(query,'membership_platforms',ADMIN_MEMBERSHIP_PLATFORM_SQL,[from,to]))[0];
    const array=value=>{const parsed=typeof value==='string'?JSON.parse(value):value;if(!Array.isArray(parsed))throw Error('Missing membership report');return parsed;};
    return {generated_at:new Date().toISOString(),from,to,stages:array(data?.stages),followups:array(data?.followups),
      definitions:{stages:'Distinct existing identities reporting each UI stage, independently; not payments or sequential conversion',
        attribution:'Gateway transport stamped on new membership events; older client-declared context remains separate',
        followups:'One first offer per identity in window; later observed events within seven days, mature offers only, any platform',
        provider_observations:'Patreon Elite grant transitions and first stored server observations of Apple Production chains and Google Play Production tokens; may be reactivations, restores, replacements or inactive subscriptions; not new paid purchases',
        exclusions:'QA and staff; Apple and Google Play Sandbox excluded; no inferred linkage'}};
  }
  if(path==='/v1/admin/overview/platform-cohorts') {
    const {from,to}=dateRange(url,{days:30,maxDays:366}),today=gameDateKey();
    if(to>today)throw Object.assign(Error('Choose dates no later than today.'),{status:400});
    const data=await timed(query,'platform_cohorts',ADMIN_PLATFORM_COHORT_SQL,[from,to,today]);
    return {generated_at:new Date().toISOString(),from,to,as_of_day:today,corpus_scope:'all',rows:rows(data),
      definitions:{acquisition:'First recorded Daily start, not install or signup; conversion by the end of its seventh Pacific game day',
        retention:'First completed Daily day, then completed play on any platform on day +1, days +1 through +7, or at least three distinct days including first day through +6',
        platform:'Single platform category per first day; multiple categories are mixed/uncertain; unknown is retained',
        maturity:'Only completed follow-up windows enter denominators; the current Pacific day is not mature',
        identity:'Existing linked account or guest player ID; no inferred links'}};
  }
  if(path==='/v1/admin/overview/platform-trends') {
    const {from,to}=dateRange(url,{days:14,maxDays:366});
    const scope=url.searchParams.get('scope')||'daily';
    if(!PLATFORM_SCOPES.has(scope)||to>gameDateKey())throw Object.assign(Error('Choose a valid date range and run type.'),{status:400});
    const [data,coverage,product,adoption]=await Promise.all([timed(query,'platform_trends',ADMIN_PLATFORM_TRENDS_SQL,[from,to,scope]),timed(query,'platform_coverage',ADMIN_ATTRIBUTION_COVERAGE_SQL,[]),timed(query,'product_platform',ADMIN_PRODUCT_PLATFORM_SQL,[from,to]),scope==='daily'?timed(query,'native_adoption',ADMIN_NATIVE_ADOPTION_SQL,[from,to,gameDateKey()]):Promise.resolve({rows:[]})]);
    return {from,to,scope,rows:rows(data),coverage:rows(coverage)[0]||{},product_events:rows(product),native_adoption:rows(adoption)[0]||null,
      definitions:{periods:'Pacific calendar days, Monday-based weeks, and months, clipped to range',
        active:'Distinct existing player IDs with start, finish or observed resume; not total site visitors',
        returning:'Completing identity whose first completed Daily precedes the covered period; not causal platform retention'}};
  }
  if(path==='/v1/admin/overview/platforms') {
    const {from,to}=dateRange(url,{days:14,maxDays:366});
    const scope=url.searchParams.get('scope')||'daily';
    if(to>gameDateKey())throw Object.assign(Error('Choose dates no later than today.'),{status:400});
    if(!PLATFORM_SCOPES.has(scope))throw Object.assign(Error('Choose a valid run type.'),{status:400});
    const params=[from,to,scope];
    const details=rows(await timed(query,'platforms',ADMIN_PLATFORM_OVERVIEW_SQL,params))[0];
    const array=value=>{const parsed=typeof value==='string'?JSON.parse(value):value;if(!Array.isArray(parsed))throw Error('Missing platform detail');return parsed;};
    return {generated_at:new Date().toISOString(),from,to,corpus_scope:'all',
      scope,rows:array(details?.platform_rows).map(row=>typeof details.platform_rows==='string'?Object.fromEntries(Object.entries(row).map(([k,v])=>[k,v==null?v:String(v)])):row),transitions:array(details?.transitions),adoption:array(details?.adoption),
      definitions:{date:'Daily: Pacific game date. Other runs: Pacific start or acceptance date; legacy persisted date fallback.',
        completion_rate:'eventual completed runs in the selected start cohort / starts',
        adoption:'existing linked account or guest IDs with completed runs; observed known transports only',
        resume:'distinct unfinished runs with an accepted visible decision after at least 30 minutes of recorded inactivity; no historical backfill',
        inventory:'completed runs only; eligibility, rendering and impressions are not measured'}};
  }
  if(path==='/v1/admin/overview/health') {
    const day=gameDateKey();
    const [dailies,serving,attention]=await Promise.all([
      timed(query,'health_dailies',ADMIN_HEALTH_DAILIES_SQL,[day,DRAFT_RUN_CORPUS_VERSION]),
      timed(query,'health_serving',ADMIN_HEALTH_SERVING_SQL,[DRAFT_RUN_CORPUS_VERSION,SERVING_POLICY_VERSION]),
      timed(query,'health_attention',ADMIN_HEALTH_ATTENTION_SQL,[]),
    ]);
    return {generated_at:new Date().toISOString(),day,corpus_version:DRAFT_RUN_CORPUS_VERSION,
      dailies:rows(dailies),serving:rows(serving)[0]||{cache_current:false},attention:rows(attention)[0]||{}};
  }
  if(path==='/v1/admin/insights/quality-watch') {
    const data=await timed(query,'quality_watch',ADMIN_QUALITY_SQL,[DRAFT_RUN_CORPUS_VERSION]);
    return {generated_at:new Date().toISOString(),corpus_version:DRAFT_RUN_CORPUS_VERSION,
      window_days:30,min_answers:12,min_mature_views:12,rows:rows(data)};
  }
  if(path==='/v1/admin/campaign-performance') {
    const {from,to}=dateRange(url,{days:30,maxDays:90});
    const data=await timed(query,'campaign_performance',ADMIN_CAMPAIGN_SQL,[from,to]);
    return {generated_at:new Date().toISOString(),from,to,corpus_scope:'all',rows:rows(data)};
  }
  throw Object.assign(Error('Not found.'),{status:404});
}
