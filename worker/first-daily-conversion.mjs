import {createHash} from 'node:crypto';

// How long a refresh or exact retry may repeat the answer for the same run.
export const FIRST_DAILY_WINDOW_HOURS=24;

// daily_completed is the authoritative completion event, but older events were
// removed when sources were retired. Check saved runs, results and scores too
// so an existing player never looks new.
export const FIRST_DAILY_SQL=`SELECT 1 first_daily
  FROM draft_run_sessions s JOIN players p ON p.id=s.player_id
  WHERE s.id=$1::uuid AND s.player_id=$2::uuid
    AND s.day IS NOT NULL AND s.practice_filters IS NULL
    AND s.challenge_id IS NULL AND s.creator_challenge_id IS NULL
    AND NOT s.measurement_qa AND s.completion_platform='web'
    AND s.result_persisted_at IS NOT NULL
    AND s.completion_accepted_at>now()-interval '${FIRST_DAILY_WINDOW_HOURS} hours'
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS(SELECT 1 FROM draft_run_sessions q WHERE q.player_id=p.id AND q.measurement_qa)
    AND NOT EXISTS(SELECT 1 FROM account_links l JOIN pack1_admins a ON a.auth_user_id=l.auth_user_id WHERE l.player_id=p.id)
    AND EXISTS(SELECT 1 FROM analytics_events e WHERE e.player_id=s.player_id
      AND e.event_name='daily_completed' AND e.event_props->>'run_id'=s.id::text)
    AND NOT EXISTS(SELECT 1 FROM analytics_events e WHERE e.player_id=s.player_id
      AND e.event_name='daily_completed' AND e.event_props->>'run_id' IS DISTINCT FROM s.id::text
      AND e.created_at<s.completion_accepted_at)
    AND NOT EXISTS(SELECT 1 FROM draft_run_sessions o
      WHERE (o.player_id=s.player_id OR o.daily_account_id=s.daily_account_id
          OR o.daily_account_id=(SELECT l.auth_user_id FROM account_links l WHERE l.player_id=s.player_id))
        AND o.id<>s.id AND o.day IS NOT NULL AND o.practice_filters IS NULL
        AND jsonb_array_length(o.answers)=jsonb_array_length(o.puzzle_ids)
        AND (coalesce(o.completion_accepted_at,'-infinity'::timestamptz),o.id)<(s.completion_accepted_at,s.id))
    AND NOT EXISTS(SELECT 1 FROM game_results g WHERE g.player_id=s.player_id AND g.is_daily
      AND g.client_result_id<>'draft-run:'||s.id::text AND g.played_at<s.completion_accepted_at)
    AND NOT EXISTS(SELECT 1 FROM scores c WHERE c.player_id=s.player_id AND c.created_at<s.completion_accepted_at)`;

// One-way and stable per run, so a repeat report is recognizably the same
// conversion without sending a Pack One run or player identifier.
export const conversionReference=runId=>createHash('sha256').update('pack-one-first-daily:'+runId).digest('hex').slice(0,32);

export async function firstDailyConversion(query,s,now=Date.now()) {
  if(!s.day||s.practice_filters!=null||s.measurement_qa===true||s.measurement_qa==='t'||s.completion_platform!=='web')return null;
  const accepted=new Date(s.completion_accepted_at||NaN).getTime();
  if(!(now-accepted<FIRST_DAILY_WINDOW_HOURS*3600000))return null;
  try {
    const result=await query(FIRST_DAILY_SQL,[s.id,s.player_id]);
    return result.rows[0]?conversionReference(s.id):null;
  } catch(error) {
    // Measurement must never block a finished Daily.
    console.error('First Daily check failed',error?.message);
    return null;
  }
}
