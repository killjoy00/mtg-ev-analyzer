import {gameDateKey} from '../game-date.mjs';
import {DRAFT_RUN_CORPUS_VERSION,V5_CORPUS_VERSION,V6_CORPUS_VERSION} from '../draft-run.mjs';
import {seasonRatingPolicy} from './season-rating.mjs';

const num=value=>Number(value||0);
const textDate=value=>value==null?null:String(value).slice(0,10);

export const DRAFT_RUN_LEADERBOARD_ENVIRONMENTS=['mixed','powered-cube','latest'];

// Weekly scoring is unchanged. Season scoring uses all eligible Daily scores.
// The all-time board is retired: old links and installed apps get the season.
export const LEADERBOARD_BEST_OF=Object.freeze({week:3});

// v9 started standings from its own results. v10 changes only the colour model,
// so its standings continue from v9 rather than resetting (owner, 2026-10-29).
// Older corpora keep their unfiltered historical boards.
export const STANDINGS_LINEAGE=Object.freeze({
  [V5_CORPUS_VERSION]:Object.freeze([V5_CORPUS_VERSION]),
  [V6_CORPUS_VERSION]:Object.freeze([V5_CORPUS_VERSION,V6_CORPUS_VERSION]),
});
const lineageParameter=corpusVersion=>STANDINGS_LINEAGE[corpusVersion]?'{'+STANDINGS_LINEAGE[corpusVersion].join(',')+'}':null;

export function normalizeLeaderboardPeriod(value='daily') {
  return value==='month'||value==='all'?'season':value;
}

export function normalizeSeason(row) {
  if(!row)return null;
  return {
    id:String(row.id),
    set_id:String(row.set_id),
    name:String(row.set_name),
    set_release_date:textDate(row.set_release_date),
    start_date:textDate(row.start_date),
    end_date:textDate(row.end_date),
    established_by_day:textDate(row.established_by_day),
  };
}

export async function reconcilePersistedSeasons(query) {
  const result=await query(`SELECT id,set_id,set_name,set_release_date::text,start_date::text,end_date::text,established_by_day::text
    FROM pack1_reconcile_draft_run_seasons()`);
  return normalizeSeason(result.rows[0]);
}

export async function resolveCurrentSeason(query,{today=gameDateKey(),ensureSchedule=null}={}) {
  if(ensureSchedule) {
    try {
      await ensureSchedule(query,today,'latest');
    } catch(error) {
      if(Number(error?.status)!==503)throw error;
    }
  }
  return reconcilePersistedSeasons(query);
}

// Both the public board and the profile rank the entire eligible population.
// Only fixed SQL expressions are passed here. Policy values remain parameters.
const eligiblePlayer=`EXISTS (
          SELECT 1 FROM account_links a JOIN players owned ON owned.id=a.player_id
          WHERE a.player_id=scores.player_id
            AND owned.username_owned=true
            AND owned.public_identity_hidden_at IS NULL
        )`;
const ratingSql=(baseline,prior,penalty)=>`greatest(0,least(avg(score)::float8,
            (sum(score)::float8+${prior}*${baseline})/(count(*)+${prior}))
            -${penalty}/sqrt(count(*)+${prior}))`;

// Blocking a player hides their row after ranking. It never moves anyone up.
export async function draftRunLeaderboardRows(query,{start,end,environment,playerId=null,blockedByPlayerId=null,limit=100,corpusVersion=DRAFT_RUN_CORPUS_VERSION,bestOf=null,ratingPolicy=null}={}) {
  if(bestOf!==null&&ratingPolicy)throw new Error('Choose weekly or season scoring.');
  const result=await query(`WITH day_scores AS (
      SELECT player_id,score,row_number() OVER(PARTITION BY player_id ORDER BY score DESC,challenge_date) best_rank
      FROM scores
      WHERE mode='draft_run' AND set_id=$3
        AND ($7::text[] IS NULL OR details_json->>'corpus_version'=ANY($7::text[]))
        AND ${eligiblePlayer}
        AND challenge_date BETWEEN $1::date AND $2::date
    ), results AS (
      SELECT player_id,
        CASE WHEN $9::float8 IS NOT NULL THEN
          ${ratingSql('$9::float8','$10::float8','$11::float8')}
          WHEN $8::int IS NULL THEN round(avg(score),1)
          ELSE round(coalesce(sum(score) FILTER(WHERE best_rank<=$8::int),0)::numeric/$8::int,1) END score,
        round(avg(score),1) average_score,
        count(*) days
      FROM day_scores
      GROUP BY player_id
    ), ranked AS (
      SELECT rank() OVER(ORDER BY r.score DESC) rank,r.player_id,r.score,r.average_score,r.days,p.display_name,p.showcase_achievement,
        CASE WHEN p.profile_public AND p.username_owned
          AND p.public_identity_hidden_at IS NULL
          AND (SELECT count(*) FROM players x
            WHERE x.profile_public AND x.username_owned
              AND x.public_identity_hidden_at IS NULL
              AND lower(x.display_name)=lower(p.display_name))=1
          THEN p.profile_key END profile_key
      FROM results r
      JOIN players p ON p.id=r.player_id
        AND p.username_owned=true
        AND p.public_identity_hidden_at IS NULL
    )
    SELECT rank,player_id::text,score,average_score,days,display_name,showcase_achievement,profile_key
    FROM ranked
    WHERE ($4::uuid IS NULL OR player_id=$4::uuid)
      AND ($6::uuid IS NULL OR NOT EXISTS (
        SELECT 1 FROM public_identity_blocks b WHERE b.blocker_player_id=$6::uuid AND b.target_player_id=ranked.player_id
      ))
    ORDER BY score DESC,days DESC,display_name
    LIMIT $5::int`,[start,end,environment,playerId,limit,blockedByPlayerId,lineageParameter(corpusVersion),bestOf,
      ratingPolicy?.baseline??null,ratingPolicy?.prior_days??null,
      ratingPolicy?ratingPolicy.penalty_multiplier*ratingPolicy.variability:null]);
  return result.rows.map(row=>({
    ...row,
    rank:num(row.rank),
    // Old clients still receive their ranking value in score. Rank/order above
    // use the unrounded season rating, even when displayed values are equal.
    score:ratingPolicy?Number(num(row.score).toFixed(1)):num(row.score),
    average_score:num(row.average_score),
    ...(ratingPolicy?{rating:num(row.score)}:{}),
    days:num(row.days),
  }));
}

export async function currentSeasonForPlayer(query,playerId,{today=gameDateKey(),ensureSchedule=null}={}) {
  const season=await resolveCurrentSeason(query,{today,ensureSchedule});
  if(!season)return null;
  const policies=DRAFT_RUN_LEADERBOARD_ENVIRONMENTS.map(environment=>({
    environment,scoring:seasonRatingPolicy(environment,season.start_date),
  }));
  // The profile only needs the owner's standings. Skip public display-name
  // resolution and weekly sorting, but filter to the owner *after* ranking.
  const result=await query(`WITH policy AS (
      SELECT * FROM jsonb_to_recordset($3::jsonb)
        AS p(environment text,baseline float8,prior_days float8,penalty float8)
    ), results AS (
      SELECT scores.set_id,player_id,round(avg(score),1) average_score,count(*) days,
        ${ratingSql('p.baseline','p.prior_days','p.penalty')} rating
      FROM scores JOIN policy p ON p.environment=scores.set_id
      WHERE mode='draft_run' AND challenge_date BETWEEN $1::date AND $2::date
        AND ($5::text[] IS NULL OR details_json->>'corpus_version'=ANY($5::text[]))
        AND ${eligiblePlayer}
      GROUP BY scores.set_id,player_id,p.baseline,p.prior_days,p.penalty
    ), ranked AS (
      SELECT *,rank() OVER(PARTITION BY set_id ORDER BY rating DESC) rank FROM results
    )
    SELECT set_id,rank,rating,average_score,days FROM ranked WHERE player_id=$4::uuid`,
    [season.start_date,today,JSON.stringify(policies.map(({environment,scoring})=>({
      environment,baseline:scoring.baseline,prior_days:scoring.prior_days,
      penalty:scoring.penalty_multiplier*scoring.variability,
    }))),playerId,lineageParameter(DRAFT_RUN_CORPUS_VERSION)]);
  const standings=[];
  for(const {environment,scoring} of policies) {
    const row=result.rows.find(r=>r.set_id===environment);
    if(!row)continue;
    const rating=num(row.rating);
    standings.push({environment,rank:num(row.rank),average:Number(rating.toFixed(1)),rating,
      average_score:num(row.average_score),days:num(row.days),scoring});
  }
  return {...season,standings};
}


const PAST_RANKINGS_PAGE_SIZE=3;
const PAST_ENVIRONMENTS='{'+DRAFT_RUN_LEADERBOARD_ENVIRONMENTS.join(',')+'}';
function pastDate(value) {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+'T12:00:00Z');
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}

// Only completed Pacific game-date weeks and persisted closed seasons in which
// this account has a saved Draft Run score. Rank before filtering to the owner,
// using the existing board helper and the last stored Daily corpus in each
// period/environment. This is a reconstruction, not a frozen historical board.
export async function pastRankingsForPlayer(query,playerId,{period='season',before=null,today=gameDateKey()}={}) {
  if(!['season','week','flashback'].includes(period)||(before!==null&&(!pastDate(before)||before>today)))
    throw Object.assign(new Error('Invalid rankings period or date.'),{status:400});
  if(period==='flashback')return pastFlashbacks(query,playerId,today,before);
  const ownerEligible=`EXISTS (
    SELECT 1 FROM account_links a JOIN players p ON p.id=a.player_id
    WHERE a.player_id=$1::uuid AND p.username_owned=true AND p.public_identity_hidden_at IS NULL
  )`;
  const results=await query(period==='week'?`
    WITH played_weeks AS (
      SELECT DISTINCT date_trunc('week',challenge_date)::date start_date
      FROM scores
      WHERE player_id=$1::uuid AND mode='draft_run' AND set_id=ANY($4::text[])
        AND challenge_date<date_trunc('week',$2::date)::date
        AND ${ownerEligible}
    )
    SELECT start_date::text,(start_date+6)::text end_date,NULL::text name
    FROM played_weeks
    WHERE ($3::date IS NULL OR start_date<$3::date)
    ORDER BY start_date DESC LIMIT 4
  `:`
    SELECT s.start_date::text,s.end_date::text,s.set_name name
    FROM draft_run_seasons s
    WHERE s.end_date<$2::date AND ($3::date IS NULL OR s.start_date<$3::date)
      AND ${ownerEligible}
      AND EXISTS (
        SELECT 1 FROM scores x WHERE x.player_id=$1::uuid AND x.mode='draft_run'
          AND x.set_id=ANY($4::text[]) AND x.challenge_date BETWEEN s.start_date AND s.end_date
      )
    ORDER BY s.start_date DESC LIMIT 4
  `,[playerId,today,before,PAST_ENVIRONMENTS]);
  const windows=results.rows.slice(0,PAST_RANKINGS_PAGE_SIZE);
  const rows=[];
  // Limit concurrency to the three boards for one window; the lazy profile
  // request never adds these reads to ordinary profile hydration.
  for(const window of windows) {
    const start=textDate(window.start_date),end=textDate(window.end_date);
    const versions=await query(`SELECT DISTINCT ON (environment) environment,corpus_version
      FROM draft_run_schedules WHERE day BETWEEN $1::date AND $2::date
        AND environment=ANY($3::text[])
      ORDER BY environment,day DESC`,[start,end,PAST_ENVIRONMENTS]);
    const byEnvironment=new Map(versions.rows.map(row=>[row.environment,row.corpus_version]));
    const standings=await Promise.all(DRAFT_RUN_LEADERBOARD_ENVIRONMENTS.map(async environment=>{
      const corpusVersion=byEnvironment.get(environment);
      // A missing saved schedule cannot establish a historical corpus. Never
      // substitute today's corpus or invent a rank for an unavailable board.
      if(!corpusVersion)return {environment,rank:null,unavailable:true};
      const row=(await draftRunLeaderboardRows(query,{
        start,end,environment,playerId,limit:1,corpusVersion,
        ...(period==='week'?{bestOf:LEADERBOARD_BEST_OF.week}:{ratingPolicy:seasonRatingPolicy(environment,start)}),
      }))[0];
      return row?{environment,rank:row.rank,score:row.score,days:row.days}:{environment,rank:null};
    }));
    rows.push({start_date:start,end_date:end,name:window.name??null,standings});
  }
  return {period,rows,next_before:results.rows.length>PAST_RANKINGS_PAGE_SIZE?textDate(windows.at(-1).start_date):null};
}

// Use the same Pacific event window and best-three arithmetic for live
// standings and closeout. Each ranked first attempt belongs to one event,
// even across a Monday, season, or model change. Blocks hide rows after rank.
const eventRankingSql=`
  attempts AS (
    SELECT e.id AS event_id,player_id,score,
      row_number() OVER (PARTITION BY e.id,player_id ORDER BY score DESC,challenge_date) AS pick
    FROM events e JOIN scores ON challenge_date BETWEEN e.starts_on AND e.ends_on
    WHERE mode='draft_run' AND set_id='flashback' AND ${eligiblePlayer}
  ), totals AS (
    SELECT event_id,player_id,count(*) AS days,
      round(sum(score) FILTER (WHERE pick<=3)::numeric/3,1) AS score
    FROM attempts GROUP BY event_id,player_id
  ), ranked AS (
    SELECT *,rank() OVER (PARTITION BY event_id ORDER BY score DESC) AS rank FROM totals
  )`;

export async function flashbackRows(query,eventId,today,blockedByPlayerId=null) {
  const result=await query(`WITH events AS (
    SELECT id,starts_on,$2::date AS ends_on FROM public.pack1_flashback_events
    WHERE id=$1::uuid AND $2::date BETWEEN starts_on AND ends_on
  ), ${eventRankingSql}
  SELECT r.rank,r.score,r.days,p.display_name,p.showcase_achievement,
    CASE WHEN p.profile_public AND NOT EXISTS (
      SELECT 1 FROM players x WHERE x.id<>p.id AND x.profile_public AND x.username_owned
        AND x.public_identity_hidden_at IS NULL AND lower(x.display_name)=lower(p.display_name)
    ) THEN p.profile_key END AS profile_key
  FROM ranked r JOIN players p ON p.id=r.player_id
  WHERE NOT EXISTS (SELECT 1 FROM public_identity_blocks b
    WHERE b.blocker_player_id=$3::uuid AND b.target_player_id=r.player_id)
  ORDER BY r.rank,r.days DESC,p.display_name LIMIT 100`,[eventId,today,blockedByPlayerId]);
  return result.rows.map(r=>({...r,rank:num(r.rank),score:num(r.score),days:num(r.days)}));
}

// The scheduled Daily job retries every missing close, including after a
// missed day. Only the statement that wins the claim can write its snapshot.
export async function closeFlashbacks(query,today=gameDateKey()) {
  await query(`WITH claimed AS (
    INSERT INTO public.pack1_flashback_closures(event_id)
    SELECT id FROM public.pack1_flashback_events e WHERE ends_on<$1::date
      AND NOT EXISTS (SELECT 1 FROM public.pack1_flashback_closures c WHERE c.event_id=e.id)
    ORDER BY starts_on ON CONFLICT DO NOTHING RETURNING event_id
  ), events AS (
    SELECT id,starts_on,ends_on FROM public.pack1_flashback_events e JOIN claimed c ON c.event_id=e.id
  ), ${eventRankingSql}
  INSERT INTO public.pack1_flashback_standings(event_id,player_id,rank,score,days)
    SELECT event_id,player_id,rank,score,days FROM ranked`,[today]);
}

async function pastFlashbacks(query,playerId,today,before) {
  const result=await query(`SELECT e.short_name,e.starts_on::text,e.ends_on::text,s.rank,s.score,s.days
    FROM public.pack1_flashback_standings s JOIN public.pack1_flashback_events e ON e.id=s.event_id
    WHERE s.player_id=$1::uuid AND e.ends_on<$2::date AND ($3::date IS NULL OR e.starts_on<$3::date)
    ORDER BY e.starts_on DESC LIMIT 4`,[playerId,today,before]);
  const rows=result.rows.slice(0,PAST_RANKINGS_PAGE_SIZE).map(r=>({
    start_date:r.starts_on,end_date:r.ends_on,name:r.short_name,
    standings:[{environment:'flashback',rank:num(r.rank),score:num(r.score),days:num(r.days)}],
  }));
  return {period:'flashback',rows,next_before:result.rows.length>rows.length?rows.at(-1).start_date:null};
}
