import {handleSponsorshipAdmin} from './sponsorship-admin.mjs';
import {FLASHBACK_ADMIN_PATH,handleFlashbackAdmin} from './flashback-admin.mjs';
import {handleLabAdmin} from './lab-editorial.mjs';
import {youtubeReport} from './youtube-report.mjs';
import {accountSession} from './account-session.mjs';
import {acceptAdminInvitation,handleAdminTeam} from './admin-invitations.mjs';
import {handlePlayerReports} from './admin-player-reports.mjs';
import {handleCorpusAdmin} from './corpus-admin.mjs';
import {handleUserAdmin} from './user-admin.mjs';
import {handleCreatorChallengeAdmin} from './creator-challenges.mjs';
import {handleDashboardAdmin} from './admin-dashboard.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {gameDateKey} from '../game-date.mjs';
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
const jsonArray=value=>Array.isArray(value)?value:(typeof value==='string'?JSON.parse(value):[]);
const jsonObject=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:(typeof value==='string'?JSON.parse(value):{});
async function timedAdminQuery(query,report,label,sql,params) {
  const started=Date.now();
  try { return await query(sql,params); }
  finally { console.info(JSON.stringify({event:'admin_query_timing',report,label,elapsed_ms:Date.now()-started})); }
}
export function reportFilters(url,now=new Date()) {
  const defaultEnd=gameDateKey(now);
  const defaultStartDate=new Date(defaultEnd+'T12:00:00Z');defaultStartDate.setUTCDate(defaultStartDate.getUTCDate()-29);
  const end=url.searchParams.get('to')||defaultEnd;
  const start=url.searchParams.get('from')||defaultStartDate.toISOString().slice(0,10);
  const valid=x=>/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
  if(!valid(start)||!valid(end)||end<start||(Date.parse(end)-Date.parse(start))/86400000>365)fail('Choose a valid date range of at most one year.');
  const environment=url.searchParams.get('environment')||'all',type=url.searchParams.get('type')||'all',set=url.searchParams.get('set')||'all';
  const version=url.searchParams.get('version')||'all';
  const band=url.searchParams.get('difficulty')||'all',pick=url.searchParams.get('pick')||'all';
  const difficultyVersion=url.searchParams.get('difficulty_version')||(band==='all'?'all':'gameplay-risk-v1');
  if(!['all','legacy','support-ratio-v1','gameplay-risk-v1','player-practice-v1'].includes(difficultyVersion))fail('Invalid difficulty version.');
  // A band restriction is meaningful only within one scale. Legacy callers
  // without a version retain the existing gameplay-risk report default.
  const difficultyScope=difficultyVersion==='all'&&band!=='all'?'gameplay-risk-v1':difficultyVersion;
  if(!['all','mixed','powered-cube','latest'].includes(environment)||!['all','daily','practice','challenge'].includes(type)||!/^([a-z0-9-]{2,40}|all)$/.test(set)||!/^([a-z0-9-]{1,60}|all)$/.test(version))fail('Invalid report filter.');
  if(!['all','easy','medium','hard'].includes(band)||!['all',...Array.from({length:12},(_,i)=>String(i+1))].includes(pick))fail('Invalid difficulty or pick filter.');
  // Decision-quality reports default to the current parent corpus because the
  // model and ratings change with it. Player counts (Overview) pass corpus=all.
  const corpus=url.searchParams.get('corpus')||'current';
  if(!['current','all'].includes(corpus))fail('Invalid corpus filter.');
  const corpusVersion=corpus==='all'?'all':DRAFT_RUN_CORPUS_VERSION;
  return {start,end,environment,type,set,version,band,pick,corpus_version:corpusVersion,difficulty_version:difficultyScope,params:[start,end,environment,type,set,version,band,pick,corpusVersion,difficultyScope]};
}
// The serving floor is 20 model-implied points (see serving-quality.mjs).
// Use the *trophy card's* support relative to the top-supported card, not
// the player's actual awarded score or the top-two difficulty ratio.
const TROPHY_SUPPORT_BRACKET_SQL=`CASE
  WHEN support.target_support_ratio IS NULL THEN 'Unrated'
  WHEN floor(95*support.target_support_ratio+0.5) < 20 THEN 'Below 20'
  WHEN floor(95*support.target_support_ratio+0.5) < 40 THEN '20–39'
  WHEN floor(95*support.target_support_ratio+0.5) < 60 THEN '40–59'
  WHEN floor(95*support.target_support_ratio+0.5) < 80 THEN '60–79'
  ELSE '80–100'
END`;
const PACIFIC_RANGE_START="($1::date::timestamp AT TIME ZONE 'America/Los_Angeles')";
const PACIFIC_RANGE_END="(($2::date + 1)::timestamp AT TIME ZONE 'America/Los_Angeles')";
const SCOPE_FILTERS=` WHERE first_seen_at >= ${PACIFIC_RANGE_START} AND first_seen_at < ${PACIFIC_RANGE_END}
  AND ($3='all' OR environment=$3) AND ($4='all' OR run_type=$4) AND ($5='all' OR set_id=$5)
  AND ($6='all' OR selection_version=$6) AND ($7='all' OR band=$7) AND ($8='all' OR pick_number::text=$8)
  AND ($9='all' OR corpus_version=$9) AND ($10='all' OR difficulty_version=$10)`;
const SCOPE=`FROM draft_run_source_measurements${SCOPE_FILTERS}`;
const METRICS=`count(*)::int exposures,count(DISTINCT player_id)::int players,
  count(*) FILTER(WHERE outcome='pick')::int answers,
  count(*) FILTER(WHERE trophy_match)::int trophy_matches,
  round(100.0*count(*) FILTER(WHERE trophy_match)/nullif(count(*) FILTER(WHERE outcome='pick'),0),1) trophy_match_pct,
  round(avg(score),1) average_score,round(avg(score) FILTER(WHERE NOT trophy_match),1) average_partial_credit,
  count(*) FILTER(WHERE outcome='pick' AND NOT trophy_match)::int alternatives,
  count(*) FILTER(WHERE score<25)::int partial_0_24,
  count(*) FILTER(WHERE score BETWEEN 25 AND 49)::int partial_25_49,
  count(*) FILTER(WHERE score BETWEEN 50 AND 74)::int partial_50_74,
  count(*) FILTER(WHERE score BETWEEN 75 AND 95)::int partial_75_95,
  count(*) FILTER(WHERE outcome IN ('set','pack'))::int rerolls,
  round(100.0*count(*) FILTER(WHERE outcome IN ('set','pack'))/nullif(count(*),0),1) reroll_pct,
  count(*) FILTER(WHERE likely_abandoned)::int likely_abandoned,
  count(*) FILTER(WHERE first_seen_at<now()-interval '24 hours')::int mature_exposures,
  count(*) FILTER(WHERE outcome IS NULL AND NOT likely_abandoned)::int pending,
  count(active_ms) FILTER(WHERE outcome='pick')::int timed_answers,
  round((percentile_cont(.5) WITHIN GROUP(ORDER BY active_ms) FILTER(WHERE outcome='pick'))::numeric/1000,1) median_seconds,
  round((percentile_cont(.9) WITHIN GROUP(ORDER BY active_ms) FILTER(WHERE outcome='pick'))::numeric/1000,1) p90_seconds`;
// Apply the report filters first. The measurement view's correlated
// history lookups repeatedly decoded wide session answers for each decision.
// Use distinct player/puzzle keys and scan each relevant player's history
// once instead. Keep all earlier observed encounters (tuple order) and
// answer timestamps, even from other dates, corpora, QA sessions or Custom Practice.
// In the final scope only eligible non-QA observations/picks use the flag.
// Strictly earlier session creation also excludes the current session.
// The answers column is a JSON array; only a string puzzle_id matches the
// original nested JSON containment predicate. No stored cache is needed.
const ENCOUNTER_SCOPE=`WITH scoped_population AS MATERIALIZED (
    SELECT * FROM (
      SELECT o.*,s.player_id,s.environment,s.day,s.corpus_version,s.scoring_version,s.difficulty_version,s.selection_version,
        s.created_at session_created_at,
        CASE WHEN s.day IS NOT NULL THEN 'daily' WHEN s.challenge_id IS NOT NULL THEN 'challenge' ELSE 'practice' END run_type,
        jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) run_complete,
        s.measurement_qa OR p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)' is_qa,
        v.set_id,v.pick_number,CASE WHEN s.difficulty_version='player-practice-v1' THEN pr.rating ELSE r.rating END rating,
  CASE WHEN s.difficulty_version='player-practice-v1' THEN pr.band ELSE r.band END band,r.target_support_ratio<0.2 model_disagreement,
        o.outcome IS NULL AND jsonb_array_length(s.answers)<jsonb_array_length(s.puzzle_ids)
          AND greatest(o.last_seen_at,s.updated_at)<now()-interval '24 hours' likely_abandoned,
        coalesce(v.payload->>'source_event_type','PremierDraft') source_event_type
      FROM draft_run_decision_observations o
      JOIN draft_run_sessions s ON s.id=o.session_id
      JOIN players p ON p.id=s.player_id
      JOIN draft_run_verified_puzzles v ON v.puzzle_id=o.puzzle_id
      LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=o.puzzle_id AND r.difficulty_version=CASE WHEN s.difficulty_version='player-practice-v1' THEN 'gameplay-risk-v1' ELSE s.difficulty_version END
      LEFT JOIN LATERAL (
        SELECT item.receipt->>'band' band,
          floor((CASE item.receipt->>'band' WHEN 'easy' THEN 0 WHEN 'medium' THEN 50 WHEN 'hard' THEN 80 END)
            +(CASE item.receipt->>'band' WHEN 'easy' THEN 49 WHEN 'medium' THEN 29 WHEN 'hard' THEN 20 END)
             *(1-((item.receipt->>'t')::float8+(item.receipt->>'s')::float8)/2)+0.5)::smallint rating
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.difficulty_anchors->(o.round-1)->'history')='array'
          THEN s.difficulty_anchors->(o.round-1)->'history' ELSE '[]'::jsonb END) item(receipt)
        WHERE s.difficulty_version='player-practice-v1' AND item.receipt->>'version'=s.difficulty_version
          AND item.receipt->>'puzzleId'=o.puzzle_id AND item.receipt->>'band' IN ('easy','medium','hard')
        LIMIT 1
      ) pr ON true
      WHERE s.practice_filters IS NULL
    ) population${SCOPE_FILTERS}
  ), history_keys AS MATERIALIZED (
    SELECT player_id,puzzle_id,max(session_created_at) latest_session_created_at
    FROM scoped_population
    WHERE (observed OR outcome='pick') AND NOT is_qa
    GROUP BY player_id,puzzle_id
  ), relevant_players AS MATERIALIZED (
    SELECT player_id,max(latest_session_created_at) latest_session_created_at
    FROM history_keys GROUP BY player_id
  ), historical_sessions AS MATERIALIZED (
    SELECT ps.id,ps.player_id FROM relevant_players rp
    JOIN draft_run_sessions ps ON ps.player_id=rp.player_id
  ), earliest_observation AS MATERIALIZED (
    SELECT DISTINCT ON (k.player_id,k.puzzle_id) k.player_id,k.puzzle_id,
      prior.first_seen_at,prior.session_id,prior.revision
    FROM historical_sessions ps
    JOIN draft_run_decision_observations prior ON prior.session_id=ps.id
    JOIN history_keys k ON k.player_id=ps.player_id AND k.puzzle_id=prior.puzzle_id
    WHERE prior.observed
    ORDER BY k.player_id,k.puzzle_id,prior.first_seen_at,prior.session_id,prior.revision
  ), earliest_answer AS MATERIALIZED (
    SELECT old.player_id,entry.value#>>'{puzzle,puzzle_id}' puzzle_id,min(old.created_at) created_at
    FROM relevant_players rp
    JOIN draft_run_sessions old ON old.player_id=rp.player_id AND old.created_at<rp.latest_session_created_at
    CROSS JOIN LATERAL jsonb_array_elements(old.answers) entry(value)
    WHERE jsonb_typeof(entry.value#>'{puzzle,puzzle_id}')='string'
    GROUP BY old.player_id,entry.value#>>'{puzzle,puzzle_id}'
  ), scoped AS MATERIALIZED (
    SELECT d.*,
      NOT coalesce((p.first_seen_at,p.session_id,p.revision)<(d.first_seen_at,d.session_id,d.revision),false)
      AND NOT coalesce(a.created_at<d.session_created_at,false) first_encounter
    FROM scoped_population d
    LEFT JOIN earliest_observation p USING(player_id,puzzle_id)
    LEFT JOIN earliest_answer a USING(player_id,puzzle_id)
  ),
        primary_data AS MATERIALIZED (SELECT * FROM scoped WHERE (observed OR outcome='pick') AND NOT is_qa AND first_encounter)`;
const REVIEW_SQL=`chosen AS (SELECT puzzle_id,${METRICS},bool_or(model_disagreement) model_disagreement
      FROM primary_data GROUP BY puzzle_id HAVING count(*) FILTER(WHERE outcome='pick')>=5
      ORDER BY bool_or(model_disagreement) DESC,count(*) FILTER(WHERE outcome='pick') DESC,puzzle_id LIMIT 30)
      SELECT c.*,p.set_id,p.pick_number,p.payload->>'historical_pick_id' trophy_id
      FROM chosen c JOIN draft_run_verified_puzzles p USING(puzzle_id) ORDER BY c.model_disagreement DESC,c.answers DESC,c.puzzle_id`;

async function shareReport(query,filters){
  // The share funnel counts players, so it spans every corpus version:
  // a corpus release does not reset arrivals, starts or completions.
  const result=await timedAdminQuery(query,'measurements','share_funnel',`WITH arrivals AS (
          SELECT coalesce(l.auth_user_id::text,'guest:'||e.player_id::text) person_id,e.created_at,e.event_props->>'kind' kind
          FROM analytics_events e JOIN players p ON p.id=e.player_id
          LEFT JOIN account_links l ON l.player_id=p.id
          WHERE e.event_name='daily_share_arrival'
            AND NOT EXISTS(SELECT 1 FROM pack1_admins a WHERE a.auth_user_id=l.auth_user_id)
            AND e.created_at >= ${PACIFIC_RANGE_START} AND e.created_at < ${PACIFIC_RANGE_END}
            AND ($3='all' OR coalesce(e.event_props->>'set','mixed')=$3)
            AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
        ), starts AS (
          SELECT DISTINCT s.id::text run_id,s.player_id,coalesce(s.daily_account_id,l.auth_user_id) account_id,
            coalesce(s.daily_account_id::text,l.auth_user_id::text,'guest:'||s.player_id::text) person_id
          FROM analytics_events e
          JOIN draft_run_sessions s ON s.id::text=e.event_props->>'run_id'
          JOIN players p ON p.id=s.player_id
          LEFT JOIN account_links l ON l.player_id=p.id
          WHERE e.event_name='daily_started' AND e.player_id=s.player_id
            AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
            AND NOT EXISTS(SELECT 1 FROM pack1_admins a WHERE a.auth_user_id=coalesce(s.daily_account_id,l.auth_user_id)) AND e.event_props->>'source'='result_share'
            AND e.created_at >= ${PACIFIC_RANGE_START} AND e.created_at < ${PACIFIC_RANGE_END}
            AND ($3='all' OR e.event_props->>'set_id'=$3)
            AND s.practice_filters IS NULL AND NOT s.measurement_qa
        ), candidates AS (
          SELECT DISTINCT player_id,account_id,person_id FROM starts
        ), history AS MATERIALIZED (
          -- Look back across every Daily and format, including abandoned starts.
          SELECT DISTINCT c.person_id,s.id,s.day,s.created_at,
            jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) finished
          FROM candidates c JOIN draft_run_sessions s
            ON s.player_id=c.player_id OR s.daily_account_id=c.account_id
          JOIN players p ON p.id=s.player_id
          WHERE s.day IS NOT NULL AND s.practice_filters IS NULL AND NOT s.measurement_qa
            AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
        ), first_runs AS (
          SELECT DISTINCT ON(person_id) * FROM history ORDER BY person_id,created_at,id
        ), acquired AS (
          SELECT f.*, (now() AT TIME ZONE 'America/Los_Angeles')::date-f.day age_days,
            EXISTS(SELECT 1 FROM arrivals a WHERE a.person_id=f.person_id) visited,
            EXISTS(SELECT 1 FROM history h WHERE h.person_id=f.person_id AND h.finished AND h.day=f.day+1) next_day,
            EXISTS(SELECT 1 FROM history h WHERE h.person_id=f.person_id AND h.finished AND h.day BETWEEN f.day+1 AND f.day+7) within_week
          FROM first_runs f JOIN starts t ON t.run_id=f.id::text AND t.person_id=f.person_id
        ), acquisition AS (
          SELECT count(*)::int first_daily_players,
            count(*) FILTER(WHERE visited)::int converted_visitors,
            round(100.0*count(*) FILTER(WHERE visited)/nullif((SELECT count(DISTINCT person_id) FROM arrivals),0),1) first_daily_pct,
            count(*) FILTER(WHERE finished)::int first_daily_finishes,
            round(100.0*count(*) FILTER(WHERE finished)/nullif(count(*),0),1) first_finish_pct,
            count(*) FILTER(WHERE finished AND age_days>1)::int next_day_eligible,
            count(*) FILTER(WHERE finished AND age_days>1 AND next_day)::int next_day_returns,
            count(*) FILTER(WHERE finished AND age_days>7)::int week_eligible,
            count(*) FILTER(WHERE finished AND age_days>7 AND within_week)::int week_returns
          FROM acquired
        ), completed AS (
          SELECT DISTINCT e.event_props->>'run_id' run_id
          FROM analytics_events e
          JOIN starts s ON s.run_id=e.event_props->>'run_id' AND s.player_id=e.player_id
          WHERE e.event_name='daily_completed'
        ), web_finishers AS (
          SELECT DISTINCT s.player_id
          FROM draft_run_sessions s JOIN players p ON p.id=s.player_id
          WHERE s.day BETWEEN $1::date AND $2::date AND s.completion_platform='web'
            AND s.score IS NOT NULL AND s.result_persisted_at IS NOT NULL
            AND s.practice_filters IS NULL AND NOT s.measurement_qa AND ($3='all' OR s.environment=$3)
            AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
        ), sharers AS (
          SELECT count(DISTINCT e.player_id)::int people,
            count(*) FILTER(WHERE e.event_props->>'surface'='image' OR e.event_props->>'method'='native_file')::int image_shares
          FROM analytics_events e JOIN web_finishers f USING(player_id)
          WHERE e.event_name='daily_result_shared'
            AND e.created_at >= ${PACIFIC_RANGE_START} AND e.created_at < ${PACIFIC_RANGE_END}
            AND ($3='all' OR (coalesce(e.event_props->>'set','mixed')=$3
                 AND e.event_props->>'context' IS DISTINCT FROM 'daily_set'))
        ), paths AS (
          SELECT event_props->>'set' origin,event_props->>'share_scope' scope,
            event_props->>'destination_set' destination,count(*)::int attempts
          FROM analytics_events e JOIN players p ON p.id=e.player_id
          WHERE event_name='share_click' AND event_props->>'surface' IN ('app_daily_result','draft_run_result')
            AND e.created_at >= ${PACIFIC_RANGE_START} AND e.created_at < ${PACIFIC_RANGE_END}
            AND event_props->>'set' IN ('mixed','latest','powered-cube')
            AND event_props->>'destination_set' IN ('mixed','latest','powered-cube')
            AND event_props->>'share_scope' IN ('single','all_three')
            AND ($3='all' OR (event_props->>'set'=$3 AND event_props->>'share_scope'='single'))
            AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
          GROUP BY 1,2,3
        ), native_actions AS (
          SELECT count(*) FILTER(WHERE event_name='share_click' AND event_props->>'method'='share_sheet')::int attempts,
            count(*) FILTER(WHERE event_name='share_completed' AND event_props->>'method'='copy_button')::int copies,
            count(*) FILTER(WHERE event_name='share_completed' AND event_props->>'method'='share_sheet'
              AND event_props->>'attribution_platform'='ios')::int ios_shares,
            count(*) FILTER(WHERE event_name='share_click' AND event_props->>'method'='copy_button')::int copy_attempts,
            count(*) FILTER(WHERE event_name='share_outcome' AND event_props->>'outcome'='dismissed')::int dismissals,
            count(*) FILTER(WHERE event_name='share_outcome' AND event_props->>'outcome'='chooser_opened'
              AND event_props->>'attribution_platform'='android')::int chooser_opens,
            count(*) FILTER(WHERE event_name='share_outcome' AND event_props->>'outcome'='failed')::int failures,
            count(*) FILTER(WHERE event_name='share_outcome' AND event_props->>'outcome'='unconfirmed')::int unconfirmed,
            bool_or(event_props->>'share_scope' IN ('single','all_three')) has_outcomes
          FROM analytics_events e JOIN players p ON p.id=e.player_id
          WHERE e.event_name IN ('share_click','share_completed','share_outcome')
            AND e.created_at >= ${PACIFIC_RANGE_START} AND e.created_at < ${PACIFIC_RANGE_END}
            AND e.event_props->>'attribution_platform' IN ('ios','android','native_unknown')
            AND e.event_props->>'surface'='app_daily_result'
            AND ($3='all' OR (e.event_props->>'set'=$3 AND e.event_props->>'context'='daily_result'))
            AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
          HAVING count(*)>0
        )
        SELECT (SELECT count(*) FROM arrivals)::int arrivals,
          (SELECT count(DISTINCT person_id) FROM arrivals)::int visitors,
          acquisition.*,
          (SELECT jsonb_agg(paths ORDER BY origin,scope,destination) FROM paths) share_paths,
          (SELECT copy_attempts FROM native_actions) app_copy_attempts,
          (SELECT dismissals FROM native_actions WHERE has_outcomes) app_dismissals,
          (SELECT chooser_opens FROM native_actions WHERE has_outcomes) android_chooser_opens,
          (SELECT failures FROM native_actions WHERE has_outcomes) app_failures,
          (SELECT unconfirmed FROM native_actions WHERE has_outcomes) app_unconfirmed,
          (SELECT count(*) FROM starts)::int starts,
          (SELECT count(*) FROM starts s WHERE EXISTS(SELECT 1 FROM completed c WHERE c.run_id=s.run_id))::int completions,
          round(100.0*(SELECT count(*) FROM starts)/nullif((SELECT count(*) FROM arrivals),0),1) start_pct,
          round(100.0*(SELECT count(*) FROM starts s WHERE EXISTS(SELECT 1 FROM completed c WHERE c.run_id=s.run_id))/nullif((SELECT count(*) FROM starts),0),1) completion_pct,
          'web' AS share_cohort,
          (SELECT attempts FROM native_actions) app_share_attempts,
          (SELECT copies FROM native_actions) app_copies,
          (SELECT ios_shares FROM native_actions) ios_shares,
          (SELECT count(*)::int FROM web_finishers) finishers,(SELECT people FROM sharers) sharers,
          round(100.0*(SELECT people FROM sharers)/nullif((SELECT count(*) FROM web_finishers),0),1) share_pct,
          (SELECT image_shares FROM sharers) image_shares,
          (SELECT count(*) FROM arrivals WHERE kind='dated')::int dated_arrivals FROM acquisition`,
        [filters.start,filters.end,filters.environment]);
  const row=result.rows[0];
  if(row)row.share_paths=jsonArray(row.share_paths);
  return result;
}


// Each client generates one random key per decision, reused across retries.
// A confirmed recovery implies a failed first attempt even if its event was lost.
export const PICK_DELIVERY_SQL=`WITH decisions AS (
  SELECT e.player_id,e.event_props->>'context' attempt,
    bool_or(e.event_props->>'outcome' IN ('failed','recovered')) failed,
    bool_or(e.event_props->>'outcome'='recovered') recovered
  FROM analytics_events e JOIN players p ON p.id=e.player_id
  WHERE e.event_name='pick_delivery' AND e.created_at >= ${PACIFIC_RANGE_START} AND e.created_at < ${PACIFIC_RANGE_END}
    AND e.event_props->>'context' ~ '^[a-f0-9]{32}$'
    AND e.event_props->>'outcome' IN ('saved','failed','recovered')
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS(SELECT 1 FROM account_links l JOIN pack1_admins a ON a.auth_user_id=l.auth_user_id WHERE l.player_id=e.player_id)
  GROUP BY e.player_id,e.event_props->>'context'
)
SELECT count(*)::int picks,count(*) FILTER(WHERE failed)::int failures,count(*) FILTER(WHERE recovered)::int recovered,
  round(100.0*count(*) FILTER(WHERE failed)/nullif(count(*),0),2) failure_pct,
  round(100.0*count(*) FILTER(WHERE recovered)/nullif(count(*) FILTER(WHERE failed),0),2) recovery_pct
FROM decisions`;

// A submitted pick proves exposure, including older native clients without /view.
// Only a recorded view supplies foreground timing or abandoned exposure.
// Daily habits count completed Dailies on every corpus version, so a player's
// first Daily is their first-ever Daily and cohorts survive corpus releases.
const HABIT_METRICS_SQL=`WITH eligible_daily_sessions AS (
  SELECT s.id,s.player_id,coalesce(a.auth_user_id::text,'guest:'||s.player_id::text) person_id,s.day,s.created_at
  FROM draft_run_sessions s
  JOIN players p ON p.id=s.player_id
  LEFT JOIN account_links a ON a.player_id=s.player_id
  WHERE s.day IS NOT NULL
    AND jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids)
    AND s.practice_filters IS NULL AND NOT s.measurement_qa
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS (
      SELECT 1 FROM account_links admin_link JOIN pack1_admins admin ON admin.auth_user_id=admin_link.auth_user_id
      WHERE admin_link.player_id=s.player_id
    )
), completed_days AS (
  SELECT person_id,(min(player_id::text))::uuid player_id,day,min(created_at) completed_at
  FROM eligible_daily_sessions GROUP BY person_id,day
), first_daily AS (
  SELECT person_id,(min(player_id::text))::uuid player_id,min(day) first_day
  FROM completed_days GROUP BY person_id
), cohort_first_daily AS (
  -- Attribution only contributes to the requested first-Daily cohort.
  SELECT person_id,player_id,first_day FROM first_daily
  WHERE first_day BETWEEN $1::date AND $2::date
), first_touch AS (
  SELECT DISTINCT ON (e.player_id) e.player_id,e.created_at,
    coalesce(nullif(e.event_props->>'source',''),'direct') source,
    nullif(e.event_props->>'campaign','') campaign
  FROM analytics_events e
  JOIN cohort_first_daily f ON f.player_id=e.player_id
  WHERE e.event_name='acquisition_touch' AND e.player_id IS NOT NULL
  ORDER BY e.player_id,e.created_at,e.id
), tracking_start AS (
  SELECT min(created_at) started_at FROM analytics_events WHERE event_name='acquisition_touch'
), first_activity AS MATERIALIZED (
  SELECT f.player_id,least(
    coalesce((SELECT min(s.created_at) FROM draft_run_sessions s WHERE s.player_id=f.player_id),'infinity'::timestamptz),
    coalesce((SELECT min(e.created_at) FROM analytics_events e WHERE e.player_id=f.player_id AND e.event_name<>'acquisition_touch'),'infinity'::timestamptz),
    coalesce((SELECT min(g.played_at) FROM game_results g WHERE g.player_id=f.player_id),'infinity'::timestamptz),
    coalesce((SELECT min(sc.created_at) FROM scores sc WHERE sc.player_id=f.player_id),'infinity'::timestamptz)
  ) first_activity
  FROM cohort_first_daily f
), attribution AS MATERIALIZED (
  SELECT f.person_id,f.player_id,
    CASE
      WHEN tracking.started_at IS NOT NULL AND activity.first_activity<tracking.started_at THEN 'pre_tracking'
      WHEN touch.player_id IS NOT NULL THEN touch.source
      ELSE 'direct'
    END source,
    CASE
      WHEN tracking.started_at IS NOT NULL AND activity.first_activity<tracking.started_at THEN '(none)'
      ELSE coalesce(touch.campaign,'(none)')
    END campaign
  FROM cohort_first_daily f
  LEFT JOIN first_touch touch ON touch.player_id=f.player_id
  LEFT JOIN first_activity activity ON activity.player_id=f.player_id
  CROSS JOIN tracking_start tracking
), cohort_completed_days AS MATERIALIZED (
  -- Retention is reported only for first-Daily cohorts in the requested range.
  -- Materialize the person's distinct completed days once instead of scanning
  -- the full completed_days CTE repeatedly for every rate denominator.
  -- Carry the unique first-Daily cohort date into the materialized days
  -- snapshot so retention flags need no second per-person join/CTE scan.
  SELECT d.person_id,d.day,f.first_day FROM completed_days d
  JOIN cohort_first_daily f USING(person_id)
), cohort_flags AS MATERIALIZED (
  SELECT d.person_id,
    bool_or(d.day=d.first_day+1) next_day_return,
    bool_or(d.day BETWEEN d.first_day+1 AND d.first_day+7) seven_day_return,
    (count(*) FILTER(WHERE d.day BETWEEN d.first_day AND d.first_day+6)>=3) three_in_seven
  FROM cohort_completed_days d
  GROUP BY d.person_id
), ever_three_in_seven AS MATERIALIZED (
  -- The third completed day in a seven-day span proves 3-in-7 ever reached.
  SELECT DISTINCT person_id FROM (
    SELECT person_id,day,lag(day,2) OVER(PARTITION BY person_id ORDER BY day) third_day
    FROM cohort_completed_days
  ) reached WHERE third_day>=day-6
), cohorts AS (
  SELECT f.person_id,f.first_day,a.source,a.campaign,
    flags.next_day_return,flags.seven_day_return,flags.three_in_seven,
    (ever.person_id IS NOT NULL) ever_three_in_seven
  -- These three CTEs contain exactly one row per same first-Daily cohort
  -- person: attribution is derived from f; cohort_flags is derived from
  -- completed days joined to f (including each person's first Daily).
  -- PostgreSQL grossly underestimates the cohort cardinality and chooses
  -- quadratic nested-loop rescans for ordinary INNER JOINs. FULL JOINs are
  -- equivalent over these proven-identical key sets while forcing a
  -- non-quadratic hash/merge plan. The cohort date predicate is already
  -- applied when building cohort_first_daily.
  FROM cohort_first_daily f
  FULL JOIN attribution a USING(person_id)
  FULL JOIN cohort_flags flags USING(person_id)
  LEFT JOIN ever_three_in_seven ever USING(person_id)
), today AS (
  SELECT (now() AT TIME ZONE 'America/Los_Angeles')::date AS current_day
), cohort_summary AS (
  SELECT source,campaign,count(*)::int cohort_people,
    count(*) FILTER(WHERE first_day+1<today.current_day)::int next_day_mature,
    count(*) FILTER(WHERE first_day+1<today.current_day AND next_day_return)::int next_day_returned,
    count(*) FILTER(WHERE first_day+1>=today.current_day)::int next_day_immature,
    round(100.0*count(*) FILTER(WHERE first_day+1<today.current_day AND next_day_return)/nullif(count(*) FILTER(WHERE first_day+1<today.current_day),0),1) next_day_rate,
    count(*) FILTER(WHERE first_day+7<today.current_day)::int seven_day_mature,
    count(*) FILTER(WHERE first_day+7<today.current_day AND seven_day_return)::int seven_day_returned,
    count(*) FILTER(WHERE first_day+7>=today.current_day)::int seven_day_immature,
    round(100.0*count(*) FILTER(WHERE first_day+7<today.current_day AND seven_day_return)/nullif(count(*) FILTER(WHERE first_day+7<today.current_day),0),1) seven_day_rate,
    count(*) FILTER(WHERE first_day+6<today.current_day)::int three_in_seven_mature,
    count(*) FILTER(WHERE first_day+6<today.current_day AND three_in_seven)::int three_in_seven_reached,
    count(*) FILTER(WHERE first_day+6>=today.current_day)::int three_in_seven_immature,
    round(100.0*count(*) FILTER(WHERE first_day+6<today.current_day AND three_in_seven)/nullif(count(*) FILTER(WHERE first_day+6<today.current_day),0),1) three_in_seven_rate,
    count(*) FILTER(WHERE ever_three_in_seven)::int ever_three_in_seven_people,
    round(100.0*count(*) FILTER(WHERE ever_three_in_seven)/nullif(count(*),0),1) ever_three_in_seven_rate
  FROM cohorts CROSS JOIN today
  GROUP BY source,campaign ORDER BY source,campaign
), report_days AS (
  SELECT generate_series($1::date,$2::date,interval '1 day')::date AS date_key
), daily_counts AS (
  -- Every completed day contributes to just seven trailing-day windows.
  SELECT d.person_id,d.day+offsets.n AS date_key,count(*)::int completed_days
  FROM completed_days d
  CROSS JOIN generate_series(0,6) offsets(n)
  WHERE d.day BETWEEN $1::date-6 AND $2::date
    AND d.day+offsets.n BETWEEN $1::date AND $2::date
  GROUP BY d.person_id,d.day+offsets.n
), daily_health AS (
  SELECT r.date_key::text AS "day",
    count(health.person_id) FILTER(WHERE health.completed_days>=3)::int people
  FROM report_days r
  LEFT JOIN daily_counts health ON health.date_key=r.date_key
  GROUP BY r.date_key ORDER BY r.date_key
)
SELECT
  coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.source,c.campaign) FROM cohort_summary c),'[]'::jsonb) cohorts,
  coalesce((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.day) FROM daily_health h),'[]'::jsonb) daily_health`;

// Identical all-corpus Daily eligibility and linked-identity contract as Habits.
// Complete Pacific dates only; prior calendar week determines returning status.
export const AUDIENCE_METRICS_SQL=`WITH eligible_daily_sessions AS (
  SELECT s.id,s.player_id,coalesce(a.auth_user_id::text,'guest:'||s.player_id::text) person_id,s.day,s.created_at
  FROM draft_run_sessions s
  JOIN players p ON p.id=s.player_id
  LEFT JOIN account_links a ON a.player_id=s.player_id
  WHERE s.day IS NOT NULL
    AND jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids)
    AND s.practice_filters IS NULL AND NOT s.measurement_qa
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS (
      SELECT 1 FROM account_links admin_link JOIN pack1_admins admin ON admin.auth_user_id=admin_link.auth_user_id
      WHERE admin_link.player_id=s.player_id
    )
), completed_days AS (
  SELECT person_id,(min(player_id::text))::uuid player_id,day,min(created_at) completed_at
  FROM eligible_daily_sessions GROUP BY person_id,day
), first_daily AS (
  SELECT person_id,(min(player_id::text))::uuid player_id,min(day) first_day
  FROM completed_days GROUP BY person_id
), bounds AS (
  SELECT $1::date from_day,least($2::date,(now() AT TIME ZONE 'America/Los_Angeles')::date-1) last_day,
    (now() AT TIME ZONE 'America/Los_Angeles')::date-1 observed_through
), week_keys AS (
  SELECT w::date week_start,greatest(w::date,b.from_day) covered_from,least(w::date+6,b.last_day) covered_to
  FROM bounds b CROSS JOIN LATERAL generate_series(date_trunc('week',b.from_day::timestamp),date_trunc('week',b.last_day::timestamp),interval '7 days') w
  WHERE b.last_day>=b.from_day
), weekly_seen AS MATERIALIZED (
  SELECT d.person_id,date_trunc('week',d.day::timestamp)::date week_start,
    count(*) FILTER(WHERE d.day>=b.from_day)::int active_days
  FROM completed_days d CROSS JOIN bounds b
  WHERE d.day BETWEEN date_trunc('week',b.from_day::timestamp)::date-7 AND b.last_day
  GROUP BY d.person_id,date_trunc('week',d.day::timestamp)::date
), weekly_history AS (
  SELECT *,lag(week_start) OVER(PARTITION BY person_id ORDER BY week_start) previous_week FROM weekly_seen
), weekly_summary AS (
  SELECT k.week_start::text week_start,k.covered_from::text covered_from,k.covered_to::text covered_to,
    count(h.person_id)::int players,
    count(h.person_id) FILTER(WHERE f.first_day BETWEEN k.week_start AND k.week_start+6)::int new_players,
    count(h.person_id) FILTER(WHERE f.first_day<k.week_start AND h.previous_week=k.week_start-7)::int retained_players,
    count(h.person_id) FILTER(WHERE f.first_day<k.week_start AND h.previous_week IS DISTINCT FROM k.week_start-7)::int reactivated_players,
    count(h.person_id) FILTER(WHERE h.active_days=1)::int days_1,
    count(h.person_id) FILTER(WHERE h.active_days=2)::int days_2,
    count(h.person_id) FILTER(WHERE h.active_days=3)::int days_3,
    count(h.person_id) FILTER(WHERE h.active_days>=4)::int days_4_plus
  FROM week_keys k LEFT JOIN weekly_history h ON h.week_start=k.week_start AND h.active_days>0
  LEFT JOIN first_daily f ON f.person_id=h.person_id
  GROUP BY k.week_start,k.covered_from,k.covered_to
), cohort_members AS MATERIALIZED (
  SELECT f.person_id,f.first_day FROM first_daily f CROSS JOIN bounds b WHERE f.first_day BETWEEN b.from_day AND b.last_day
), cohort_followup AS (
  SELECT f.person_id,f.first_day,
    bool_or(d.day BETWEEN f.first_day+7 AND f.first_day+13) w1,
    bool_or(d.day BETWEEN f.first_day+14 AND f.first_day+20) w2,
    bool_or(d.day BETWEEN f.first_day+21 AND f.first_day+27) w3,
    bool_or(d.day BETWEEN f.first_day+28 AND f.first_day+34) w4
  FROM cohort_members f LEFT JOIN completed_days d ON d.person_id=f.person_id AND d.day BETWEEN f.first_day+7 AND f.first_day+34
  GROUP BY f.person_id,f.first_day
), cohort_summary AS (
  SELECT date_trunc('week',f.first_day::timestamp)::date::text week_start,count(*)::int players,
    count(*) FILTER(WHERE f.first_day+13<=b.observed_through)::int w1_mature,
    count(*) FILTER(WHERE f.first_day+13<=b.observed_through AND f.w1)::int w1_returned,
    count(*) FILTER(WHERE f.first_day+20<=b.observed_through)::int w2_mature,
    count(*) FILTER(WHERE f.first_day+20<=b.observed_through AND f.w2)::int w2_returned,
    count(*) FILTER(WHERE f.first_day+27<=b.observed_through)::int w3_mature,
    count(*) FILTER(WHERE f.first_day+27<=b.observed_through AND f.w3)::int w3_returned,
    count(*) FILTER(WHERE f.first_day+34<=b.observed_through)::int w4_mature,
    count(*) FILTER(WHERE f.first_day+34<=b.observed_through AND f.w4)::int w4_returned
  FROM cohort_followup f CROSS JOIN bounds b GROUP BY date_trunc('week',f.first_day::timestamp)::date
)
SELECT coalesce((SELECT jsonb_agg(to_jsonb(w) ORDER BY w.week_start) FROM weekly_summary w),'[]'::jsonb) weekly,
  coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.week_start) FROM cohort_summary c),'[]'::jsonb) cohorts`;

// Read-only account follow-up; source evidence precedes registration.
export const REGISTRATION_ACTIVATION_SQL=`WITH bounds AS (
  SELECT $1::date from_day,$2::date to_day,(now() AT TIME ZONE 'America/Los_Angeles')::date today
), registrations AS MATERIALIZED (
  SELECT u.id,u."createdAt" registered_at,(u."createdAt" AT TIME ZONE 'America/Los_Angeles')::date signup_day
  FROM neon_auth."user" u CROSS JOIN bounds b
  WHERE u."createdAt">=(b.from_day::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND u."createdAt"<((least(b.to_day,b.today-1)+1)::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND NOT EXISTS(SELECT 1 FROM pack1_admins a WHERE a.auth_user_id=u.id)
    AND NOT coalesce(u.name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS(SELECT 1 FROM account_links l JOIN players p ON p.id=l.player_id
      WHERE l.auth_user_id=u.id AND coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false))
), linked AS MATERIALIZED (
  SELECT r.id auth_user_id,a.player_id FROM registrations r JOIN account_links a ON a.auth_user_id=r.id
), first_daily AS (
  SELECT l.auth_user_id,min(s.day) first_day
  FROM linked l JOIN draft_run_sessions s ON s.player_id=l.player_id
  WHERE s.day IS NOT NULL AND s.practice_filters IS NULL AND NOT s.measurement_qa
    AND jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids)
  GROUP BY l.auth_user_id
), linked_accounts AS (
  SELECT DISTINCT auth_user_id FROM linked
), first_touch AS (
  SELECT DISTINCT ON (l.auth_user_id) l.auth_user_id,coalesce(nullif(e.event_props->>'source',''),'direct') source
  FROM linked l JOIN registrations r ON r.id=l.auth_user_id
  JOIN analytics_events e ON e.player_id=l.player_id AND e.event_name='acquisition_touch' AND e.created_at<=r.registered_at
  ORDER BY l.auth_user_id,e.created_at,e.id
), classified AS (
  SELECT coalesce(t.source,'unknown') source,r.signup_day,r.signup_day+7<b.today mature,
    a.auth_user_id IS NOT NULL linked,f.first_day
  FROM registrations r CROSS JOIN bounds b LEFT JOIN linked_accounts a ON a.auth_user_id=r.id
  LEFT JOIN first_daily f ON f.auth_user_id=r.id LEFT JOIN first_touch t ON t.auth_user_id=r.id
)
SELECT source,count(*)::int registrations,
  count(*) FILTER(WHERE mature)::int mature,
  count(*) FILTER(WHERE mature AND NOT linked)::int unlinked,
  count(*) FILTER(WHERE mature AND linked AND first_day<signup_day)::int previously_played,
  count(*) FILTER(WHERE mature AND linked AND first_day=signup_day)::int same_day,
  count(*) FILTER(WHERE mature AND linked AND first_day BETWEEN signup_day+1 AND signup_day+7)::int later_in_week,
  count(*) FILTER(WHERE mature AND linked AND (first_day IS NULL OR first_day>signup_day+7))::int no_observed_first_daily
FROM classified GROUP BY GROUPING SETS ((source),()) ORDER BY source NULLS FIRST`;

// Closed game dates only; immutable version-matched selection receipts.
export const DAILY_PREDICTION_REPORT_CTES=`, prediction_candidates AS MATERIALIZED (
  SELECT p.environment,p.day,p.round,p.puzzle_id,p.score,p.trophy_match,
    s.player_selection->>'model_version' model_version,s.player_selection->>'policy_version' policy_version,
    s.player_selection->>'model_hash' model_hash,s.player_selection->>'calendar_hash' calendar_hash,
    s.player_selection->'rounds'->(p.round-1) receipt
  FROM primary_data p
  LEFT JOIN draft_run_schedules s ON s.day=p.day AND s.environment=p.environment
    AND s.corpus_version=p.corpus_version AND s.scoring_version=p.scoring_version
    AND s.selection_version=p.selection_version AND s.difficulty_version=p.difficulty_version
    AND s.puzzle_ids->>(p.round-1)=p.puzzle_id AND s.player_selection->>'strategy'='player'
  WHERE p.run_type='daily' AND p.outcome='pick' AND p.score BETWEEN 0 AND 100 AND p.trophy_match IS NOT NULL
    AND p.day<(now() AT TIME ZONE 'America/Los_Angeles')::date AND p.round BETWEEN 1 AND 8
    AND NOT EXISTS(SELECT 1 FROM account_links a JOIN pack1_admins admin ON admin.auth_user_id=a.auth_user_id WHERE a.player_id=p.player_id)
), prediction_values AS (
  SELECT *,CASE WHEN jsonb_typeof(receipt->'predicted_trophy')='number' THEN (receipt->>'predicted_trophy')::numeric END predicted_trophy,
    CASE WHEN jsonb_typeof(receipt->'predicted_score')='number' THEN (receipt->>'predicted_score')::numeric END predicted_score
  FROM prediction_candidates
  WHERE receipt->>'puzzle_id'=puzzle_id AND receipt->>'round'=round::text
    AND nullif(model_version,'') IS NOT NULL AND nullif(policy_version,'') IS NOT NULL
    AND nullif(model_hash,'') IS NOT NULL AND nullif(calendar_hash,'') IS NOT NULL
    AND receipt->>'served_slot' IN ('easy','normal','split','hard','medium')
), prediction_matched AS MATERIALIZED (
  SELECT * FROM prediction_values WHERE predicted_trophy BETWEEN 0 AND 1 AND predicted_score BETWEEN predicted_trophy AND 1
), prediction_groups AS (
  SELECT environment,receipt->>'served_slot' slot,model_version,policy_version,model_hash,calendar_hash,count(*)::int answers,
    count(DISTINCT (day,puzzle_id))::int puzzles,round(avg(predicted_trophy)*100,1) expected_trophy_pct,
    round(100.0*count(*) FILTER(WHERE trophy_match)/nullif(count(*),0),1) measured_trophy_pct,
    round(avg(predicted_score)*100,1) expected_grade,round(avg(score),1) measured_grade
  FROM prediction_matched GROUP BY environment,receipt->>'served_slot',model_version,policy_version,model_hash,calendar_hash
)`;


async function account(request,query) {
  let auth;
  try {auth=await accountSession(request,query,{allowLegacy:true});}
  catch(error){fail(error.message,error.status||401);}
  return auth.user_id;
}
export async function handleAdmin(request,query,readJson) {
  const url=new URL(request.url),id=await account(request,query);
  if(url.pathname==='/v1/admin/invitations/accept')
    return acceptAdminInvitation(request,query,readJson,id);
  const member=await query('SELECT role FROM pack1_admins WHERE auth_user_id=$1::uuid',[id]);
  const role=member.rows[0]?.role;
  if(!role)fail('This account does not have administrator access.',403);
  if(url.pathname==='/v1/admin/access'&&request.method==='GET')return {ok:true,role,...(role==='owner'&&process.env.PACK1_SPONSORSHIP_ADMIN_ENABLED==='1'?{sponsorships:true}:{})};
  if(/^\/v1\/admin\/sponsorships(?:\/[a-f0-9-]{36}(?:\/report)?)?$/.test(url.pathname)) {
    if(process.env.PACK1_SPONSORSHIP_ADMIN_ENABLED!=='1')fail('Not found.',404);
    return handleSponsorshipAdmin(request,query,readJson,id,role);
  }
  if(url.pathname===FLASHBACK_ADMIN_PATH||url.pathname.startsWith(FLASHBACK_ADMIN_PATH+'/'))return handleFlashbackAdmin(request,query,readJson,id,role);
  if(url.pathname==='/v1/admin/lab'||url.pathname==='/v1/admin/lab/review')return handleLabAdmin(request,query,readJson,id,role);
  if(url.pathname.startsWith('/v1/admin/team'))
    return handleAdminTeam(request,query,readJson,id,role);
  if(url.pathname.startsWith('/v1/admin/users'))return handleUserAdmin(request,query,url,{readJson,adminAuthUserId:id});
  if(url.pathname.startsWith('/v1/admin/corpus'))return handleCorpusAdmin(request,query,readJson,id);
  if(url.pathname.startsWith('/v1/admin/creator-challenges'))return handleCreatorChallengeAdmin(request,query,readJson,id);
  if(url.pathname.startsWith('/v1/admin/player-reports'))return handlePlayerReports(request,query,readJson,id);
  if(request.method!=='GET')fail('Method not allowed.',405);
  if(url.pathname.startsWith('/v1/admin/overview/')||url.pathname==='/v1/admin/insights/quality-watch'||url.pathname==='/v1/admin/campaign-performance')
    return handleDashboardAdmin(request,query);
  if(url.pathname==='/v1/admin/youtube')
    return youtubeReport().catch(error=>({configured:true,error:String(error?.message||'YouTube results are unavailable.')}));
  const filters=reportFilters(url);
  if(url.pathname==='/v1/admin/measurements/habits') {
    const habitMetrics=await timedAdminQuery(query,'measurements_habits','habit_metrics',HABIT_METRICS_SQL,[filters.start,filters.end]);
    const habit=habitMetrics.rows[0]||{};
    let audience,activation;
    if(url.searchParams.get('audience')==='1'){
      // Optional, bounded aggregate only on Players. Existing consumers and older
      // API releases continue to use the unchanged habits response.
      if((Date.parse(filters.end)-Date.parse(filters.start))/86400000<90){
        try {
          const result=await timedAdminQuery(query,'measurements_habits','weekly_audience',AUDIENCE_METRICS_SQL,[filters.start,filters.end]);
          const row=result.rows[0];
          audience=row?{weekly:jsonArray(row.weekly),cohorts:jsonArray(row.cohorts)}:null;
        }catch{audience=null;}
      }else audience=null;
    }
    if(url.searchParams.get('activation')==='1'){
      if((Date.parse(filters.end)-Date.parse(filters.start))/86400000<90){
        try{activation=(await timedAdminQuery(query,'measurements_habits','registration_activation',REGISTRATION_ACTIVATION_SQL,[filters.start,filters.end])).rows;}
        catch{activation=null;}
      }else activation=null;
    }
    return {generated_at:new Date().toISOString(),corpus_scope:'all',filters:{start:filters.start,end:filters.end,corpus_scope:'all'},
      habit_metrics:{cohorts:jsonArray(habit.cohorts),daily_health:jsonArray(habit.daily_health),...(audience!==undefined?{audience}:{}),...(activation!==undefined?{activation}:{})}};
  }
  if(url.pathname==='/v1/admin/measurements/reviews') {
    const reviews=await timedAdminQuery(query,'measurements_reviews','reviews',`${ENCOUNTER_SCOPE}, ${REVIEW_SQL}`,filters.params);
    return {generated_at:new Date().toISOString(),corpus_version:filters.corpus_version,filters:{...filters,params:undefined},reviews:reviews.rows};
  }
  if(url.pathname==='/v1/admin/measurements') {
    const section=url.searchParams.get('section');
    if(section==='sharing'){
      const result=await shareReport(query,filters);
      return {generated_at:new Date().toISOString(),share_funnel:result.rows[0]};
    }
    if(section==='pick_delivery'){
      const result=await timedAdminQuery(query,'measurements','pick_delivery',PICK_DELIVERY_SQL,[filters.start,filters.end]);
      return {generated_at:new Date().toISOString(),pick_delivery:result.rows[0]};
    }
    const insights=section==='insights';
    const includeCalibration=url.searchParams.get('calibration')==='1'&&(Date.parse(filters.end)-Date.parse(filters.start))/86400000<90;
    const [aggregates,options,shareFunnel]=await Promise.all([
      timedAdminQuery(query,'measurements','core_aggregates',`${ENCOUNTER_SCOPE},
        coverage AS (SELECT count(*)::int recorded,count(*) FILTER(WHERE is_qa)::int qa_excluded,
          count(*) FILTER(WHERE NOT observed AND outcome IS DISTINCT FROM 'pick' AND NOT is_qa)::int unobserved_excluded,
          count(*) FILTER(WHERE NOT observed AND outcome='pick' AND NOT is_qa AND first_encounter)::int answered_without_view,
          count(*) FILTER(WHERE (observed OR outcome='pick') AND NOT is_qa AND NOT first_encounter)::int repeats_excluded,
          min(first_seen_at) collection_started FROM scoped),
        summary AS (SELECT ${METRICS},count(DISTINCT session_id)::int runs,
          count(DISTINCT session_id) FILTER(WHERE run_complete)::int completed_runs FROM primary_data),
        grouped AS (SELECT dimension,label,CASE WHEN dimension IN ('difficulty','environment_difficulty') THEN primary_data.difficulty_version END difficulty_version,${METRICS} FROM primary_data
          LEFT JOIN draft_run_puzzle_ratings support
            ON support.puzzle_id=primary_data.puzzle_id AND support.difficulty_version='support-ratio-v1'
          CROSS JOIN LATERAL (VALUES ('difficulty',coalesce(primary_data.band,'unrated')),('set',set_id),('pick',pick_number::text),
          ('round',round::text),('environment',primary_data.environment),('environment_difficulty',primary_data.environment||' / '||coalesce(primary_data.band,'unrated')),('source_event',source_event_type),('trophy_support',${TROPHY_SUPPORT_BRACKET_SQL}),
          ('version',selection_version||' / '||scoring_version||' / '||primary_data.difficulty_version)) dimensions(dimension,label)
          GROUP BY dimension,label,CASE WHEN dimension IN ('difficulty','environment_difficulty') THEN primary_data.difficulty_version END)
        ${includeCalibration?DAILY_PREDICTION_REPORT_CTES:''}
        ${insights?', reviews AS (WITH '+REVIEW_SQL+')':''}
        SELECT row_to_json(coverage) coverage,row_to_json(summary) summary,
          coalesce((SELECT json_agg(to_jsonb(g) ORDER BY g.dimension,g.difficulty_version,g.label) FROM grouped g),'[]'::json) groups
        ${includeCalibration?`,json_build_object('eligible_answers',(SELECT count(*)::int FROM prediction_candidates),'matched_answers',(SELECT count(*)::int FROM prediction_matched),'rows',coalesce((SELECT json_agg(to_jsonb(p) ORDER BY p.environment,p.slot,p.model_hash,p.calendar_hash) FROM prediction_groups p),'[]'::json)) calibration`:''}
        ${insights?`,coalesce((SELECT json_agg(r ORDER BY r.model_disagreement DESC,r.answers DESC,r.puzzle_id) FROM reviews r),'[]'::json) reviews`:''}
        FROM coverage CROSS JOIN summary`,filters.params),
      timedAdminQuery(query,'measurements','set_options','SELECT set_id FROM draft_run_environment_policy ORDER BY set_id'),
      insights?null:shareReport(query,filters)
    ]);
    return {generated_at:new Date().toISOString(),corpus_version:filters.corpus_version,filters:{...filters,params:undefined},coverage:jsonObject(aggregates.rows[0]?.coverage),summary:jsonObject(aggregates.rows[0]?.summary),...(insights?{reviews:jsonArray(aggregates.rows[0]?.reviews)}:{share_funnel:shareFunnel.rows[0]}),
      groups:jsonArray(aggregates.rows[0]?.groups),...(includeCalibration&&aggregates.rows[0]?.calibration!=null?{calibration:jsonObject(aggregates.rows[0].calibration)}:{}),sets:options.rows.map(r=>r.set_id),reviews_deferred:!insights,habit_metrics_deferred:true,
      definitions:{scope:'Decision and review metrics are scoped to sessions on the current parent corpus unless corpus=all is requested, because the model and ratings change with each corpus. Historical measurements remain stored. Result-share and Daily habit metrics count players on every corpus version, so corpus releases do not reset them.',primary:'First recorded encounter per player and puzzle in the selected corpus; viewed on web/native or confirmed by a submitted pick; QA excluded. Timing requires a recorded view.',abandonment:'Unfinished run with an open viewed decision and no activity for 24 hours. A return removes this classification.',timing:'Client-reported foreground time; missing for reloads, multiple tabs, old clients, or invalid timing. This is not a trusted gameplay score.',sample:'Fewer than 30 answers is an early signal, not a calibrated difficulty estimate.',review:'Decisions with at least five first-encounter answers; model disagreement first, then sample size.',habit_person:'Habit metrics count linked accounts as one person after identity merges; guests remain one browser/player identity.',habit_completion:'A Daily day is one or more completed Mixed, Powered Cube, or Latest Set sessions on the stored Pacific Daily date. Multiple Dailies on one date count once.',habit_exclusions:'All habit metrics exclude measurement-QA sessions, QA-pattern display names, and players linked to Pack One admin accounts.',habit_maturity:'Next-day, 7-day, and 3-in-7 rates include only cohorts whose full measurement window has closed; immature cohort counts are shown separately.',habit_attribution:'First touch is the earliest acquisition event for the merged player. Earlier product activity is pre_tracking; missing post-launch attribution is direct. Campaign is (none) when absent.',habit_ever:'Ever 3-in-7 is a lifetime observed status as of report generation, not a fixed-horizon cohort rate. Daily health counts people with 3+ distinct Daily days in each trailing seven-day window.'}};
  }
  const match=url.pathname.match(/^\/v1\/admin\/decisions\/([a-f0-9]{32})$/);
  if(match) {
    const [p,choices]=await Promise.all([
      query('SELECT payload FROM draft_run_verified_puzzles WHERE puzzle_id=$1',[match[1]]),
      query(`SELECT selected_id,count(*)::int answers,round(avg(score),1) average_score ${SCOPE}
        AND (observed OR outcome='pick') AND NOT is_qa AND first_encounter AND outcome='pick' AND puzzle_id=$11 GROUP BY selected_id ORDER BY count(*) DESC`,[...filters.params,match[1]])
    ]);
    if(!p.rows[0])fail('Decision not found.',404);
    return {puzzle:typeof p.rows[0].payload==='string'?JSON.parse(p.rows[0].payload):p.rows[0].payload,choices:choices.rows};
  }
  fail('Not found.',404);
}
