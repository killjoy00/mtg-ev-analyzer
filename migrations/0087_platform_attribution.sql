-- Additive only. No historical inference, rewriting, or identifier collection.
-- Older gateways and writers retain default unknown. completion_accepted_at is
-- deliberately NULL for historical completions and is independent of repair time.
ALTER TABLE draft_run_sessions
  ADD COLUMN IF NOT EXISTS start_platform text NOT NULL DEFAULT 'unknown' CHECK (start_platform IN ('web','ios','android','unknown')),
  ADD COLUMN IF NOT EXISTS start_attribution_recorded_at timestamptz,
  ADD COLUMN IF NOT EXISTS start_native_transport boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS completion_platform text NOT NULL DEFAULT 'unknown' CHECK (completion_platform IN ('web','ios','android','unknown')),
  ADD COLUMN IF NOT EXISTS completion_native_transport boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS completion_accepted_at timestamptz;

ALTER TABLE game_results
  ADD COLUMN IF NOT EXISTS completion_platform text NOT NULL DEFAULT 'unknown' CHECK (completion_platform IN ('web','ios','android','unknown')),
  ADD COLUMN IF NOT EXISTS completion_native_transport boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS completion_accepted_at timestamptz;

-- statement
-- At most one observation per existing run, platform and Pacific date. No
-- device or additional player identifier. Account/run deletion cascades.
CREATE TABLE IF NOT EXISTS draft_run_resume_observations (
  session_id uuid NOT NULL REFERENCES draft_run_sessions(id) ON DELETE CASCADE,
  resume_day date NOT NULL,
  platform text NOT NULL CHECK(platform IN ('web','ios','android','native_unknown','unknown')),
  first_resumed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(session_id,resume_day,platform)
);
-- statement
CREATE INDEX IF NOT EXISTS draft_run_resume_day_idx ON draft_run_resume_observations(resume_day,session_id);

-- statement
-- Membership-only opportunity at the start/final acceptance snapshot. This
-- neither authorizes nor records a rendered ad, consent, viewability or click.
-- Existing rows remain unknown; no historical entitlement reconstruction.
ALTER TABLE draft_run_sessions
  ADD COLUMN IF NOT EXISTS start_sponsor_eligibility text NOT NULL DEFAULT 'unknown' CHECK(start_sponsor_eligibility IN ('eligible','ad_free','blocked','unknown')),
  ADD COLUMN IF NOT EXISTS completion_sponsor_eligibility text NOT NULL DEFAULT 'unknown' CHECK(completion_sponsor_eligibility IN ('eligible','ad_free','blocked','unknown'));
-- statement
-- Mirror the stricter cardCommerceAllowed(accountAdvertisingStatus(...))
-- rule. Inputs use the current reviewed Patreon policy from the worker.
-- Unknown new entitlement providers fail closed until explicitly reviewed.
CREATE OR REPLACE FUNCTION pack1_sponsor_membership_state(p_player uuid,p_campaign text,p_tiers text[],p_policy_valid boolean)
RETURNS text LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN (WITH identity AS (
    SELECT a.auth_user_id FROM players p LEFT JOIN account_links a ON a.player_id=p.id WHERE p.id=p_player
  ), grants AS (
    SELECT count(DISTINCT eg.capability) FILTER(WHERE eg.capability IN ('custom_corpus','unlimited_cube_practice')) n_elite,
      coalesce(bool_or(eg.provider='apple-app-store'),false) apple_active,
      coalesce(bool_or(eg.provider NOT IN ('patreon','apple-app-store')),false) other_active
    FROM entitlement_grants eg JOIN identity i USING(auth_user_id)
    WHERE eg.revoked_at IS NULL AND (eg.expires_at IS NULL OR eg.expires_at>now())
  ), membership AS (
    SELECT pa.* FROM provider_accounts pa JOIN identity i USING(auth_user_id) WHERE pa.provider='patreon'
  )
  SELECT CASE
    WHEN NOT EXISTS(SELECT 1 FROM identity) THEN 'unknown'
    WHEN (SELECT apple_active OR n_elite=2 FROM grants) THEN 'ad_free'
    WHEN EXISTS(SELECT 1 FROM membership m
      WHERE p_policy_valid AND m.provider_campaign_id=p_campaign
        AND coalesce(m.membership_status,'')<>'declined_patron'
        AND coalesce(m.last_charge_status,'') !~* 'declined|refunded|fraud|deleted'
        AND (m.membership_status IN ('active_patron','former_patron') OR m.is_free_trial OR m.is_gifted)
        AND m.tier_ids ?| p_tiers) THEN 'ad_free'
    WHEN (SELECT other_active FROM grants) THEN 'blocked'
    WHEN EXISTS(SELECT 1 FROM membership m WHERE NOT p_policy_valid
      OR m.last_synced_at IS NULL OR m.last_synced_at>now()
      OR m.last_synced_at<=now()-interval '3 hours' OR m.sync_requested_at IS NOT NULL) THEN 'blocked'
    WHEN EXISTS(SELECT 1 FROM provider_accounts pa JOIN identity i USING(auth_user_id) WHERE pa.provider<>'patreon') THEN 'blocked'
    ELSE 'eligible'
  END);
EXCEPTION WHEN OTHERS THEN
  -- Optional measurement must not break gameplay if the membership probe
  -- encounters an unexpected state. Unknown is never sellable inventory.
  RETURN 'unknown';
END;
$$;

-- statement
-- The existing merge_pack1_player copies a guest result to its target and
-- deletes the source before moving the run. Its older result INSERT does not
-- include attribution columns. Copy the authoritative, already-recorded stamp
-- to the matching target result in the same identity-move transaction.
-- This works with the existing creator merge guard and does not change scoring,
-- deduplication, or the merge routine's concurrency/locking contract.
CREATE OR REPLACE FUNCTION pack1_preserve_merged_result_attribution()
RETURNS trigger LANGUAGE plpgsql AS $platform_merge$
BEGIN
  UPDATE game_results
  SET completion_platform=NEW.completion_platform,
      completion_native_transport=NEW.completion_native_transport,
      completion_accepted_at=NEW.completion_accepted_at
  WHERE player_id=NEW.player_id
    AND mode='draft_run'
    AND client_result_id='draft-run:'||NEW.id::text
    AND completion_accepted_at IS NULL;
  RETURN NEW;
END;
$platform_merge$;
-- statement
DROP TRIGGER IF EXISTS draft_run_merged_result_attribution ON draft_run_sessions;
-- statement
CREATE TRIGGER draft_run_merged_result_attribution
AFTER UPDATE OF player_id ON draft_run_sessions
FOR EACH ROW
WHEN (OLD.player_id IS DISTINCT FROM NEW.player_id AND NEW.completion_accepted_at IS NOT NULL)
EXECUTE FUNCTION pack1_preserve_merged_result_attribution();
