-- Isolated Play subscription persistence. Only server-verified observations may
-- call this function. No checkout, provider credentials or ingress is enabled.
CREATE SEQUENCE IF NOT EXISTS pack1_google_play_observation_seq AS bigint;

-- A random, versioned account reference is not a credential. No HMAC key is
-- required to resolve an existing purchase. The ref is stable for the account.
CREATE TABLE IF NOT EXISTS google_play_account_refs (
  ref text PRIMARY KEY CHECK(ref ~ '^pa01[0-9a-f]{32}

CREATE TABLE IF NOT EXISTS google_play_subscription_entitlements (
  token_fingerprint text PRIMARY KEY CHECK(token_fingerprint ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid NOT NULL,
  account_binding text NOT NULL CHECK(account_binding ~ '^pa01[0-9a-f]{32}
  encrypted_token text NOT NULL CHECK(length(encrypted_token) BETWEEN 32 AND 8192),
  linked_token_fingerprint text CHECK(linked_token_fingerprint ~ '^[0-9a-f]{64}$'),
  superseded_by text CHECK(superseded_by ~ '^[0-9a-f]{64}$'),
  environment text NOT NULL CHECK(environment IN ('Production','Sandbox')),
  status text NOT NULL CHECK(status IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')),
  starts_at timestamptz,
  expires_at timestamptz,
  auto_renew_enabled boolean NOT NULL,
  acknowledged boolean NOT NULL,
  last_observation_id bigint NOT NULL CHECK(last_observation_id>0),
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(account_binding,auth_user_id) REFERENCES google_play_account_refs(ref,auth_user_id),
  CHECK(linked_token_fingerprint IS DISTINCT FROM token_fingerprint),
  CHECK(superseded_by IS DISTINCT FROM token_fingerprint)
);
CREATE INDEX IF NOT EXISTS google_play_subscription_account_idx
  ON google_play_subscription_entitlements(auth_user_id,status,expires_at DESC);
CREATE INDEX IF NOT EXISTS google_play_subscription_ack_idx
  ON google_play_subscription_entitlements(updated_at)
  WHERE NOT acknowledged AND superseded_by IS NULL AND status IN ('active','grace_period','canceled');

-- Allocate observation IDs before starting the provider read, not from client
-- input or wall-clock ordering across worker instances. A retry re-reads Google.
-- Lock the account (shared with deletion), then both token keys in a stable order.
-- The token locks serialize FIRST claims even when no row exists yet.
CREATE OR REPLACE FUNCTION pack1_apply_google_play_subscription_state(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_linked_token_fingerprint text,p_environment text,
  p_status text,p_starts_at timestamptz,p_expires_at timestamptz,
  p_auto_renew_enabled boolean,p_acknowledged boolean,
  p_observation_id bigint,p_observed_at timestamptz)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  predecessor google_play_subscription_entitlements%ROWTYPE;
  grant_active boolean;
  completed_purchase boolean;
  lock_key text;
  current_time_at_apply timestamptz;
BEGIN
  -- License-test grants need a separate, explicitly reviewed isolation policy.
  IF p_environment IS DISTINCT FROM 'Production' THEN
    RETURN QUERY SELECT false,'test_not_enabled'::text; RETURN;
  END IF;
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^pa01[0-9a-f]{32}
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR (p_linked_token_fingerprint IS NOT NULL AND
      (p_linked_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_linked_token_fingerprint=p_token_fingerprint))
    OR p_observation_id IS NULL OR p_observation_id<=0 OR p_observed_at IS NULL
    OR p_auto_renew_enabled IS NULL OR p_acknowledged IS NULL OR p_status IS NULL
    OR p_status NOT IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')
    OR (p_status IN ('active','grace_period','canceled') AND (p_starts_at IS NULL OR p_expires_at IS NULL)) THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;

  IF NOT EXISTS(SELECT 1 FROM google_play_account_refs WHERE ref=p_account_binding AND auth_user_id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
  END IF;

  FOR lock_key IN
    SELECT DISTINCT fingerprint FROM unnest(ARRAY[p_token_fingerprint,p_linked_token_fingerprint]) AS u(fingerprint)
    WHERE fingerprint IS NOT NULL ORDER BY fingerprint
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;

  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF existing.superseded_by IS NOT NULL THEN
      RETURN QUERY SELECT false,'superseded'::text; RETURN;
    END IF;
    IF existing.last_observation_id>=p_observation_id THEN
      RETURN QUERY SELECT false,'stale'::text; RETURN;
    END IF;
    IF existing.linked_token_fingerprint IS DISTINCT FROM p_linked_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  IF p_linked_token_fingerprint IS NOT NULL THEN
    SELECT * INTO predecessor FROM google_play_subscription_entitlements
      WHERE token_fingerprint=p_linked_token_fingerprint FOR UPDATE;
    -- Never infer ownership of an unseen prior token. Resolve it using Google
    -- and the original account binding before retrying the replacement.
    IF NOT FOUND THEN RETURN QUERY SELECT false,'linked_unresolved'::text; RETURN; END IF;
    IF predecessor.auth_user_id<>p_auth_user_id OR predecessor.account_binding<>p_account_binding
      OR predecessor.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF predecessor.superseded_by IS NOT NULL AND predecessor.superseded_by<>p_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  current_time_at_apply=clock_timestamp();
  IF p_starts_at IS NOT NULL AND p_starts_at>current_time_at_apply+interval '5 minutes' THEN
    RETURN QUERY SELECT false,'clock_skew'::text; RETURN;
  END IF;
  grant_active=p_status IN ('active','grace_period','canceled') AND p_expires_at IS NOT NULL AND p_expires_at>current_time_at_apply;
  completed_purchase=p_status NOT IN ('pending','pending_canceled') AND p_starts_at IS NOT NULL;

  INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,
    encrypted_token,linked_token_fingerprint,environment,status,starts_at,expires_at,auto_renew_enabled,
    acknowledged,last_observation_id,observed_at,updated_at)
  VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,p_encrypted_token,p_linked_token_fingerprint,
    p_environment,p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,p_acknowledged,
    p_observation_id,p_observed_at,current_time_at_apply)
  ON CONFLICT(token_fingerprint) DO UPDATE SET encrypted_token=excluded.encrypted_token,
    status=excluded.status,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
    auto_renew_enabled=excluded.auto_renew_enabled,
    acknowledged=google_play_subscription_entitlements.acknowledged OR excluded.acknowledged,
    last_observation_id=excluded.last_observation_id,observed_at=excluded.observed_at,updated_at=excluded.updated_at;

  IF p_linked_token_fingerprint IS NOT NULL AND completed_purchase THEN
    UPDATE google_play_subscription_entitlements SET superseded_by=p_token_fingerprint,updated_at=current_time_at_apply
      WHERE token_fingerprint=p_linked_token_fingerprint;
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_linked_token_fingerprint AND revoked_at IS NULL;
  END IF;
  IF grant_active THEN
    INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at,revoked_at)
      SELECT p_auth_user_id,capability,'google-play',p_token_fingerprint,p_expires_at,NULL
      FROM (VALUES ('unlimited_cube_practice'),('custom_corpus')) AS capabilities(capability)
      ON CONFLICT(auth_user_id,capability,provider,provider_reference)
        DO UPDATE SET expires_at=excluded.expires_at,revoked_at=NULL;
  ELSE
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_token_fingerprint AND revoked_at IS NULL;
  END IF;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;
),
  auth_user_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(ref,auth_user_id)
);

CREATE OR REPLACE FUNCTION pack1_issue_google_play_account_ref(p_auth_user_id uuid,p_candidate text)
RETURNS text LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE result text;
BEGIN
  IF p_auth_user_id IS NULL OR p_candidate IS NULL OR p_candidate !~ '^pa01[0-9a-f]{32}

CREATE TABLE IF NOT EXISTS google_play_subscription_entitlements (
  token_fingerprint text PRIMARY KEY CHECK(token_fingerprint ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid NOT NULL,
  account_binding text NOT NULL CHECK(account_binding ~ '^[0-9a-f]{64}$'),
  encrypted_token text NOT NULL CHECK(length(encrypted_token) BETWEEN 32 AND 8192),
  linked_token_fingerprint text CHECK(linked_token_fingerprint ~ '^[0-9a-f]{64}$'),
  superseded_by text CHECK(superseded_by ~ '^[0-9a-f]{64}$'),
  environment text NOT NULL CHECK(environment IN ('Production','Sandbox')),
  status text NOT NULL CHECK(status IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')),
  starts_at timestamptz,
  expires_at timestamptz,
  auto_renew_enabled boolean NOT NULL,
  acknowledged boolean NOT NULL,
  last_observation_id bigint NOT NULL CHECK(last_observation_id>0),
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(linked_token_fingerprint IS DISTINCT FROM token_fingerprint),
  CHECK(superseded_by IS DISTINCT FROM token_fingerprint)
);
CREATE INDEX IF NOT EXISTS google_play_subscription_account_idx
  ON google_play_subscription_entitlements(auth_user_id,status,expires_at DESC);
CREATE INDEX IF NOT EXISTS google_play_subscription_ack_idx
  ON google_play_subscription_entitlements(updated_at)
  WHERE NOT acknowledged AND superseded_by IS NULL AND status IN ('active','grace_period','canceled');

-- Allocate observation IDs before starting the provider read, not from client
-- input or wall-clock ordering across worker instances. A retry re-reads Google.
-- Lock the account (shared with deletion), then both token keys in a stable order.
-- The token locks serialize FIRST claims even when no row exists yet.
CREATE OR REPLACE FUNCTION pack1_apply_google_play_subscription_state(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_linked_token_fingerprint text,p_environment text,
  p_status text,p_starts_at timestamptz,p_expires_at timestamptz,
  p_auto_renew_enabled boolean,p_acknowledged boolean,
  p_observation_id bigint,p_observed_at timestamptz)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  predecessor google_play_subscription_entitlements%ROWTYPE;
  grant_active boolean;
  completed_purchase boolean;
  lock_key text;
  current_time_at_apply timestamptz;
BEGIN
  -- License-test grants need a separate, explicitly reviewed isolation policy.
  IF p_environment IS DISTINCT FROM 'Production' THEN
    RETURN QUERY SELECT false,'test_not_enabled'::text; RETURN;
  END IF;
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^[0-9a-f]{64}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR (p_linked_token_fingerprint IS NOT NULL AND
      (p_linked_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_linked_token_fingerprint=p_token_fingerprint))
    OR p_observation_id IS NULL OR p_observation_id<=0 OR p_observed_at IS NULL
    OR p_auto_renew_enabled IS NULL OR p_acknowledged IS NULL OR p_status IS NULL
    OR p_status NOT IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')
    OR (p_status IN ('active','grace_period','canceled') AND (p_starts_at IS NULL OR p_expires_at IS NULL)) THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;

  FOR lock_key IN
    SELECT DISTINCT fingerprint FROM unnest(ARRAY[p_token_fingerprint,p_linked_token_fingerprint]) AS u(fingerprint)
    WHERE fingerprint IS NOT NULL ORDER BY fingerprint
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;

  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF existing.superseded_by IS NOT NULL THEN
      RETURN QUERY SELECT false,'superseded'::text; RETURN;
    END IF;
    IF existing.last_observation_id>=p_observation_id THEN
      RETURN QUERY SELECT false,'stale'::text; RETURN;
    END IF;
    IF existing.linked_token_fingerprint IS DISTINCT FROM p_linked_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  IF p_linked_token_fingerprint IS NOT NULL THEN
    SELECT * INTO predecessor FROM google_play_subscription_entitlements
      WHERE token_fingerprint=p_linked_token_fingerprint FOR UPDATE;
    -- Never infer ownership of an unseen prior token. Resolve it using Google
    -- and the original account binding before retrying the replacement.
    IF NOT FOUND THEN RETURN QUERY SELECT false,'linked_unresolved'::text; RETURN; END IF;
    IF predecessor.auth_user_id<>p_auth_user_id OR predecessor.account_binding<>p_account_binding
      OR predecessor.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF predecessor.superseded_by IS NOT NULL AND predecessor.superseded_by<>p_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  current_time_at_apply=clock_timestamp();
  IF p_starts_at IS NOT NULL AND p_starts_at>current_time_at_apply THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  grant_active=p_status IN ('active','grace_period','canceled') AND p_expires_at IS NOT NULL AND p_expires_at>current_time_at_apply;
  completed_purchase=p_status NOT IN ('pending','pending_canceled') AND p_starts_at IS NOT NULL;

  INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,
    encrypted_token,linked_token_fingerprint,environment,status,starts_at,expires_at,auto_renew_enabled,
    acknowledged,last_observation_id,observed_at,updated_at)
  VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,p_encrypted_token,p_linked_token_fingerprint,
    p_environment,p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,p_acknowledged,
    p_observation_id,p_observed_at,current_time_at_apply)
  ON CONFLICT(token_fingerprint) DO UPDATE SET encrypted_token=excluded.encrypted_token,
    status=excluded.status,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
    auto_renew_enabled=excluded.auto_renew_enabled,
    acknowledged=google_play_subscription_entitlements.acknowledged OR excluded.acknowledged,
    last_observation_id=excluded.last_observation_id,observed_at=excluded.observed_at,updated_at=excluded.updated_at;

  IF p_linked_token_fingerprint IS NOT NULL AND completed_purchase THEN
    UPDATE google_play_subscription_entitlements SET superseded_by=p_token_fingerprint,updated_at=current_time_at_apply
      WHERE token_fingerprint=p_linked_token_fingerprint;
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_linked_token_fingerprint AND revoked_at IS NULL;
  END IF;
  IF grant_active THEN
    INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at,revoked_at)
      SELECT p_auth_user_id,capability,'google-play',p_token_fingerprint,p_expires_at,NULL
      FROM (VALUES ('unlimited_cube_practice'),('custom_corpus')) AS capabilities(capability)
      ON CONFLICT(auth_user_id,capability,provider,provider_reference)
        DO UPDATE SET expires_at=excluded.expires_at,revoked_at=NULL;
  ELSE
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_token_fingerprint AND revoked_at IS NULL;
  END IF;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;
 THEN RETURN NULL; END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN RETURN NULL; END IF;
  INSERT INTO google_play_account_refs(ref,auth_user_id) VALUES(p_candidate,p_auth_user_id)
    ON CONFLICT(auth_user_id) DO NOTHING;
  SELECT ref INTO result FROM google_play_account_refs WHERE auth_user_id=p_auth_user_id;
  RETURN result;
END
$pack1$;

CREATE TABLE IF NOT EXISTS google_play_subscription_entitlements (
  token_fingerprint text PRIMARY KEY CHECK(token_fingerprint ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid NOT NULL,
  account_binding text NOT NULL CHECK(account_binding ~ '^[0-9a-f]{64}$'),
  encrypted_token text NOT NULL CHECK(length(encrypted_token) BETWEEN 32 AND 8192),
  linked_token_fingerprint text CHECK(linked_token_fingerprint ~ '^[0-9a-f]{64}$'),
  superseded_by text CHECK(superseded_by ~ '^[0-9a-f]{64}$'),
  environment text NOT NULL CHECK(environment IN ('Production','Sandbox')),
  status text NOT NULL CHECK(status IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')),
  starts_at timestamptz,
  expires_at timestamptz,
  auto_renew_enabled boolean NOT NULL,
  acknowledged boolean NOT NULL,
  last_observation_id bigint NOT NULL CHECK(last_observation_id>0),
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(linked_token_fingerprint IS DISTINCT FROM token_fingerprint),
  CHECK(superseded_by IS DISTINCT FROM token_fingerprint)
);
CREATE INDEX IF NOT EXISTS google_play_subscription_account_idx
  ON google_play_subscription_entitlements(auth_user_id,status,expires_at DESC);
CREATE INDEX IF NOT EXISTS google_play_subscription_ack_idx
  ON google_play_subscription_entitlements(updated_at)
  WHERE NOT acknowledged AND superseded_by IS NULL AND status IN ('active','grace_period','canceled');

-- Allocate observation IDs before starting the provider read, not from client
-- input or wall-clock ordering across worker instances. A retry re-reads Google.
-- Lock the account (shared with deletion), then both token keys in a stable order.
-- The token locks serialize FIRST claims even when no row exists yet.
CREATE OR REPLACE FUNCTION pack1_apply_google_play_subscription_state(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_linked_token_fingerprint text,p_environment text,
  p_status text,p_starts_at timestamptz,p_expires_at timestamptz,
  p_auto_renew_enabled boolean,p_acknowledged boolean,
  p_observation_id bigint,p_observed_at timestamptz)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  predecessor google_play_subscription_entitlements%ROWTYPE;
  grant_active boolean;
  completed_purchase boolean;
  lock_key text;
  current_time_at_apply timestamptz;
BEGIN
  -- License-test grants need a separate, explicitly reviewed isolation policy.
  IF p_environment IS DISTINCT FROM 'Production' THEN
    RETURN QUERY SELECT false,'test_not_enabled'::text; RETURN;
  END IF;
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^[0-9a-f]{64}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR (p_linked_token_fingerprint IS NOT NULL AND
      (p_linked_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_linked_token_fingerprint=p_token_fingerprint))
    OR p_observation_id IS NULL OR p_observation_id<=0 OR p_observed_at IS NULL
    OR p_auto_renew_enabled IS NULL OR p_acknowledged IS NULL OR p_status IS NULL
    OR p_status NOT IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')
    OR (p_status IN ('active','grace_period','canceled') AND (p_starts_at IS NULL OR p_expires_at IS NULL)) THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;

  FOR lock_key IN
    SELECT DISTINCT fingerprint FROM unnest(ARRAY[p_token_fingerprint,p_linked_token_fingerprint]) AS u(fingerprint)
    WHERE fingerprint IS NOT NULL ORDER BY fingerprint
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;

  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF existing.superseded_by IS NOT NULL THEN
      RETURN QUERY SELECT false,'superseded'::text; RETURN;
    END IF;
    IF existing.last_observation_id>=p_observation_id THEN
      RETURN QUERY SELECT false,'stale'::text; RETURN;
    END IF;
    IF existing.linked_token_fingerprint IS DISTINCT FROM p_linked_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  IF p_linked_token_fingerprint IS NOT NULL THEN
    SELECT * INTO predecessor FROM google_play_subscription_entitlements
      WHERE token_fingerprint=p_linked_token_fingerprint FOR UPDATE;
    -- Never infer ownership of an unseen prior token. Resolve it using Google
    -- and the original account binding before retrying the replacement.
    IF NOT FOUND THEN RETURN QUERY SELECT false,'linked_unresolved'::text; RETURN; END IF;
    IF predecessor.auth_user_id<>p_auth_user_id OR predecessor.account_binding<>p_account_binding
      OR predecessor.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF predecessor.superseded_by IS NOT NULL AND predecessor.superseded_by<>p_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  current_time_at_apply=clock_timestamp();
  IF p_starts_at IS NOT NULL AND p_starts_at>current_time_at_apply THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  grant_active=p_status IN ('active','grace_period','canceled') AND p_expires_at IS NOT NULL AND p_expires_at>current_time_at_apply;
  completed_purchase=p_status NOT IN ('pending','pending_canceled') AND p_starts_at IS NOT NULL;

  INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,
    encrypted_token,linked_token_fingerprint,environment,status,starts_at,expires_at,auto_renew_enabled,
    acknowledged,last_observation_id,observed_at,updated_at)
  VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,p_encrypted_token,p_linked_token_fingerprint,
    p_environment,p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,p_acknowledged,
    p_observation_id,p_observed_at,current_time_at_apply)
  ON CONFLICT(token_fingerprint) DO UPDATE SET encrypted_token=excluded.encrypted_token,
    status=excluded.status,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
    auto_renew_enabled=excluded.auto_renew_enabled,
    acknowledged=google_play_subscription_entitlements.acknowledged OR excluded.acknowledged,
    last_observation_id=excluded.last_observation_id,observed_at=excluded.observed_at,updated_at=excluded.updated_at;

  IF p_linked_token_fingerprint IS NOT NULL AND completed_purchase THEN
    UPDATE google_play_subscription_entitlements SET superseded_by=p_token_fingerprint,updated_at=current_time_at_apply
      WHERE token_fingerprint=p_linked_token_fingerprint;
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_linked_token_fingerprint AND revoked_at IS NULL;
  END IF;
  IF grant_active THEN
    INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at,revoked_at)
      SELECT p_auth_user_id,capability,'google-play',p_token_fingerprint,p_expires_at,NULL
      FROM (VALUES ('unlimited_cube_practice'),('custom_corpus')) AS capabilities(capability)
      ON CONFLICT(auth_user_id,capability,provider,provider_reference)
        DO UPDATE SET expires_at=excluded.expires_at,revoked_at=NULL;
  ELSE
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_token_fingerprint AND revoked_at IS NULL;
  END IF;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;
),
  encrypted_token text NOT NULL CHECK(length(encrypted_token) BETWEEN 32 AND 8192),
  linked_token_fingerprint text CHECK(linked_token_fingerprint ~ '^[0-9a-f]{64}$'),
  superseded_by text CHECK(superseded_by ~ '^[0-9a-f]{64}$'),
  environment text NOT NULL CHECK(environment IN ('Production','Sandbox')),
  status text NOT NULL CHECK(status IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')),
  starts_at timestamptz,
  expires_at timestamptz,
  auto_renew_enabled boolean NOT NULL,
  acknowledged boolean NOT NULL,
  last_observation_id bigint NOT NULL CHECK(last_observation_id>0),
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(linked_token_fingerprint IS DISTINCT FROM token_fingerprint),
  CHECK(superseded_by IS DISTINCT FROM token_fingerprint)
);
CREATE INDEX IF NOT EXISTS google_play_subscription_account_idx
  ON google_play_subscription_entitlements(auth_user_id,status,expires_at DESC);
CREATE INDEX IF NOT EXISTS google_play_subscription_ack_idx
  ON google_play_subscription_entitlements(updated_at)
  WHERE NOT acknowledged AND superseded_by IS NULL AND status IN ('active','grace_period','canceled');

-- Allocate observation IDs before starting the provider read, not from client
-- input or wall-clock ordering across worker instances. A retry re-reads Google.
-- Lock the account (shared with deletion), then both token keys in a stable order.
-- The token locks serialize FIRST claims even when no row exists yet.
CREATE OR REPLACE FUNCTION pack1_apply_google_play_subscription_state(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_linked_token_fingerprint text,p_environment text,
  p_status text,p_starts_at timestamptz,p_expires_at timestamptz,
  p_auto_renew_enabled boolean,p_acknowledged boolean,
  p_observation_id bigint,p_observed_at timestamptz)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  predecessor google_play_subscription_entitlements%ROWTYPE;
  grant_active boolean;
  completed_purchase boolean;
  lock_key text;
  current_time_at_apply timestamptz;
BEGIN
  -- License-test grants need a separate, explicitly reviewed isolation policy.
  IF p_environment IS DISTINCT FROM 'Production' THEN
    RETURN QUERY SELECT false,'test_not_enabled'::text; RETURN;
  END IF;
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^[0-9a-f]{64}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR (p_linked_token_fingerprint IS NOT NULL AND
      (p_linked_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_linked_token_fingerprint=p_token_fingerprint))
    OR p_observation_id IS NULL OR p_observation_id<=0 OR p_observed_at IS NULL
    OR p_auto_renew_enabled IS NULL OR p_acknowledged IS NULL OR p_status IS NULL
    OR p_status NOT IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')
    OR (p_status IN ('active','grace_period','canceled') AND (p_starts_at IS NULL OR p_expires_at IS NULL)) THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;

  FOR lock_key IN
    SELECT DISTINCT fingerprint FROM unnest(ARRAY[p_token_fingerprint,p_linked_token_fingerprint]) AS u(fingerprint)
    WHERE fingerprint IS NOT NULL ORDER BY fingerprint
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;

  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF existing.superseded_by IS NOT NULL THEN
      RETURN QUERY SELECT false,'superseded'::text; RETURN;
    END IF;
    IF existing.last_observation_id>=p_observation_id THEN
      RETURN QUERY SELECT false,'stale'::text; RETURN;
    END IF;
    IF existing.linked_token_fingerprint IS DISTINCT FROM p_linked_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  IF p_linked_token_fingerprint IS NOT NULL THEN
    SELECT * INTO predecessor FROM google_play_subscription_entitlements
      WHERE token_fingerprint=p_linked_token_fingerprint FOR UPDATE;
    -- Never infer ownership of an unseen prior token. Resolve it using Google
    -- and the original account binding before retrying the replacement.
    IF NOT FOUND THEN RETURN QUERY SELECT false,'linked_unresolved'::text; RETURN; END IF;
    IF predecessor.auth_user_id<>p_auth_user_id OR predecessor.account_binding<>p_account_binding
      OR predecessor.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF predecessor.superseded_by IS NOT NULL AND predecessor.superseded_by<>p_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  current_time_at_apply=clock_timestamp();
  IF p_starts_at IS NOT NULL AND p_starts_at>current_time_at_apply THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  grant_active=p_status IN ('active','grace_period','canceled') AND p_expires_at IS NOT NULL AND p_expires_at>current_time_at_apply;
  completed_purchase=p_status NOT IN ('pending','pending_canceled') AND p_starts_at IS NOT NULL;

  INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,
    encrypted_token,linked_token_fingerprint,environment,status,starts_at,expires_at,auto_renew_enabled,
    acknowledged,last_observation_id,observed_at,updated_at)
  VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,p_encrypted_token,p_linked_token_fingerprint,
    p_environment,p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,p_acknowledged,
    p_observation_id,p_observed_at,current_time_at_apply)
  ON CONFLICT(token_fingerprint) DO UPDATE SET encrypted_token=excluded.encrypted_token,
    status=excluded.status,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
    auto_renew_enabled=excluded.auto_renew_enabled,
    acknowledged=google_play_subscription_entitlements.acknowledged OR excluded.acknowledged,
    last_observation_id=excluded.last_observation_id,observed_at=excluded.observed_at,updated_at=excluded.updated_at;

  IF p_linked_token_fingerprint IS NOT NULL AND completed_purchase THEN
    UPDATE google_play_subscription_entitlements SET superseded_by=p_token_fingerprint,updated_at=current_time_at_apply
      WHERE token_fingerprint=p_linked_token_fingerprint;
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_linked_token_fingerprint AND revoked_at IS NULL;
  END IF;
  IF grant_active THEN
    INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at,revoked_at)
      SELECT p_auth_user_id,capability,'google-play',p_token_fingerprint,p_expires_at,NULL
      FROM (VALUES ('unlimited_cube_practice'),('custom_corpus')) AS capabilities(capability)
      ON CONFLICT(auth_user_id,capability,provider,provider_reference)
        DO UPDATE SET expires_at=excluded.expires_at,revoked_at=NULL;
  ELSE
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_token_fingerprint AND revoked_at IS NULL;
  END IF;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;
),
  auth_user_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(ref,auth_user_id)
);

CREATE OR REPLACE FUNCTION pack1_issue_google_play_account_ref(p_auth_user_id uuid,p_candidate text)
RETURNS text LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE result text;
BEGIN
  IF p_auth_user_id IS NULL OR p_candidate IS NULL OR p_candidate !~ '^pa01[0-9a-f]{32}

CREATE TABLE IF NOT EXISTS google_play_subscription_entitlements (
  token_fingerprint text PRIMARY KEY CHECK(token_fingerprint ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid NOT NULL,
  account_binding text NOT NULL CHECK(account_binding ~ '^[0-9a-f]{64}$'),
  encrypted_token text NOT NULL CHECK(length(encrypted_token) BETWEEN 32 AND 8192),
  linked_token_fingerprint text CHECK(linked_token_fingerprint ~ '^[0-9a-f]{64}$'),
  superseded_by text CHECK(superseded_by ~ '^[0-9a-f]{64}$'),
  environment text NOT NULL CHECK(environment IN ('Production','Sandbox')),
  status text NOT NULL CHECK(status IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')),
  starts_at timestamptz,
  expires_at timestamptz,
  auto_renew_enabled boolean NOT NULL,
  acknowledged boolean NOT NULL,
  last_observation_id bigint NOT NULL CHECK(last_observation_id>0),
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(linked_token_fingerprint IS DISTINCT FROM token_fingerprint),
  CHECK(superseded_by IS DISTINCT FROM token_fingerprint)
);
CREATE INDEX IF NOT EXISTS google_play_subscription_account_idx
  ON google_play_subscription_entitlements(auth_user_id,status,expires_at DESC);
CREATE INDEX IF NOT EXISTS google_play_subscription_ack_idx
  ON google_play_subscription_entitlements(updated_at)
  WHERE NOT acknowledged AND superseded_by IS NULL AND status IN ('active','grace_period','canceled');

-- Allocate observation IDs before starting the provider read, not from client
-- input or wall-clock ordering across worker instances. A retry re-reads Google.
-- Lock the account (shared with deletion), then both token keys in a stable order.
-- The token locks serialize FIRST claims even when no row exists yet.
CREATE OR REPLACE FUNCTION pack1_apply_google_play_subscription_state(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_linked_token_fingerprint text,p_environment text,
  p_status text,p_starts_at timestamptz,p_expires_at timestamptz,
  p_auto_renew_enabled boolean,p_acknowledged boolean,
  p_observation_id bigint,p_observed_at timestamptz)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  predecessor google_play_subscription_entitlements%ROWTYPE;
  grant_active boolean;
  completed_purchase boolean;
  lock_key text;
  current_time_at_apply timestamptz;
BEGIN
  -- License-test grants need a separate, explicitly reviewed isolation policy.
  IF p_environment IS DISTINCT FROM 'Production' THEN
    RETURN QUERY SELECT false,'test_not_enabled'::text; RETURN;
  END IF;
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^[0-9a-f]{64}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR (p_linked_token_fingerprint IS NOT NULL AND
      (p_linked_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_linked_token_fingerprint=p_token_fingerprint))
    OR p_observation_id IS NULL OR p_observation_id<=0 OR p_observed_at IS NULL
    OR p_auto_renew_enabled IS NULL OR p_acknowledged IS NULL OR p_status IS NULL
    OR p_status NOT IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')
    OR (p_status IN ('active','grace_period','canceled') AND (p_starts_at IS NULL OR p_expires_at IS NULL)) THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;

  FOR lock_key IN
    SELECT DISTINCT fingerprint FROM unnest(ARRAY[p_token_fingerprint,p_linked_token_fingerprint]) AS u(fingerprint)
    WHERE fingerprint IS NOT NULL ORDER BY fingerprint
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;

  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF existing.superseded_by IS NOT NULL THEN
      RETURN QUERY SELECT false,'superseded'::text; RETURN;
    END IF;
    IF existing.last_observation_id>=p_observation_id THEN
      RETURN QUERY SELECT false,'stale'::text; RETURN;
    END IF;
    IF existing.linked_token_fingerprint IS DISTINCT FROM p_linked_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  IF p_linked_token_fingerprint IS NOT NULL THEN
    SELECT * INTO predecessor FROM google_play_subscription_entitlements
      WHERE token_fingerprint=p_linked_token_fingerprint FOR UPDATE;
    -- Never infer ownership of an unseen prior token. Resolve it using Google
    -- and the original account binding before retrying the replacement.
    IF NOT FOUND THEN RETURN QUERY SELECT false,'linked_unresolved'::text; RETURN; END IF;
    IF predecessor.auth_user_id<>p_auth_user_id OR predecessor.account_binding<>p_account_binding
      OR predecessor.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF predecessor.superseded_by IS NOT NULL AND predecessor.superseded_by<>p_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  current_time_at_apply=clock_timestamp();
  IF p_starts_at IS NOT NULL AND p_starts_at>current_time_at_apply THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  grant_active=p_status IN ('active','grace_period','canceled') AND p_expires_at IS NOT NULL AND p_expires_at>current_time_at_apply;
  completed_purchase=p_status NOT IN ('pending','pending_canceled') AND p_starts_at IS NOT NULL;

  INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,
    encrypted_token,linked_token_fingerprint,environment,status,starts_at,expires_at,auto_renew_enabled,
    acknowledged,last_observation_id,observed_at,updated_at)
  VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,p_encrypted_token,p_linked_token_fingerprint,
    p_environment,p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,p_acknowledged,
    p_observation_id,p_observed_at,current_time_at_apply)
  ON CONFLICT(token_fingerprint) DO UPDATE SET encrypted_token=excluded.encrypted_token,
    status=excluded.status,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
    auto_renew_enabled=excluded.auto_renew_enabled,
    acknowledged=google_play_subscription_entitlements.acknowledged OR excluded.acknowledged,
    last_observation_id=excluded.last_observation_id,observed_at=excluded.observed_at,updated_at=excluded.updated_at;

  IF p_linked_token_fingerprint IS NOT NULL AND completed_purchase THEN
    UPDATE google_play_subscription_entitlements SET superseded_by=p_token_fingerprint,updated_at=current_time_at_apply
      WHERE token_fingerprint=p_linked_token_fingerprint;
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_linked_token_fingerprint AND revoked_at IS NULL;
  END IF;
  IF grant_active THEN
    INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at,revoked_at)
      SELECT p_auth_user_id,capability,'google-play',p_token_fingerprint,p_expires_at,NULL
      FROM (VALUES ('unlimited_cube_practice'),('custom_corpus')) AS capabilities(capability)
      ON CONFLICT(auth_user_id,capability,provider,provider_reference)
        DO UPDATE SET expires_at=excluded.expires_at,revoked_at=NULL;
  ELSE
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_token_fingerprint AND revoked_at IS NULL;
  END IF;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;
 THEN RETURN NULL; END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN RETURN NULL; END IF;
  INSERT INTO google_play_account_refs(ref,auth_user_id) VALUES(p_candidate,p_auth_user_id)
    ON CONFLICT(auth_user_id) DO NOTHING;
  SELECT ref INTO result FROM google_play_account_refs WHERE auth_user_id=p_auth_user_id;
  RETURN result;
END
$pack1$;

CREATE TABLE IF NOT EXISTS google_play_subscription_entitlements (
  token_fingerprint text PRIMARY KEY CHECK(token_fingerprint ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid NOT NULL,
  account_binding text NOT NULL CHECK(account_binding ~ '^[0-9a-f]{64}$'),
  encrypted_token text NOT NULL CHECK(length(encrypted_token) BETWEEN 32 AND 8192),
  linked_token_fingerprint text CHECK(linked_token_fingerprint ~ '^[0-9a-f]{64}$'),
  superseded_by text CHECK(superseded_by ~ '^[0-9a-f]{64}$'),
  environment text NOT NULL CHECK(environment IN ('Production','Sandbox')),
  status text NOT NULL CHECK(status IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')),
  starts_at timestamptz,
  expires_at timestamptz,
  auto_renew_enabled boolean NOT NULL,
  acknowledged boolean NOT NULL,
  last_observation_id bigint NOT NULL CHECK(last_observation_id>0),
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(linked_token_fingerprint IS DISTINCT FROM token_fingerprint),
  CHECK(superseded_by IS DISTINCT FROM token_fingerprint)
);
CREATE INDEX IF NOT EXISTS google_play_subscription_account_idx
  ON google_play_subscription_entitlements(auth_user_id,status,expires_at DESC);
CREATE INDEX IF NOT EXISTS google_play_subscription_ack_idx
  ON google_play_subscription_entitlements(updated_at)
  WHERE NOT acknowledged AND superseded_by IS NULL AND status IN ('active','grace_period','canceled');

-- Allocate observation IDs before starting the provider read, not from client
-- input or wall-clock ordering across worker instances. A retry re-reads Google.
-- Lock the account (shared with deletion), then both token keys in a stable order.
-- The token locks serialize FIRST claims even when no row exists yet.
CREATE OR REPLACE FUNCTION pack1_apply_google_play_subscription_state(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_linked_token_fingerprint text,p_environment text,
  p_status text,p_starts_at timestamptz,p_expires_at timestamptz,
  p_auto_renew_enabled boolean,p_acknowledged boolean,
  p_observation_id bigint,p_observed_at timestamptz)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  predecessor google_play_subscription_entitlements%ROWTYPE;
  grant_active boolean;
  completed_purchase boolean;
  lock_key text;
  current_time_at_apply timestamptz;
BEGIN
  -- License-test grants need a separate, explicitly reviewed isolation policy.
  IF p_environment IS DISTINCT FROM 'Production' THEN
    RETURN QUERY SELECT false,'test_not_enabled'::text; RETURN;
  END IF;
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^[0-9a-f]{64}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR (p_linked_token_fingerprint IS NOT NULL AND
      (p_linked_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_linked_token_fingerprint=p_token_fingerprint))
    OR p_observation_id IS NULL OR p_observation_id<=0 OR p_observed_at IS NULL
    OR p_auto_renew_enabled IS NULL OR p_acknowledged IS NULL OR p_status IS NULL
    OR p_status NOT IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')
    OR (p_status IN ('active','grace_period','canceled') AND (p_starts_at IS NULL OR p_expires_at IS NULL)) THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;

  FOR lock_key IN
    SELECT DISTINCT fingerprint FROM unnest(ARRAY[p_token_fingerprint,p_linked_token_fingerprint]) AS u(fingerprint)
    WHERE fingerprint IS NOT NULL ORDER BY fingerprint
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;

  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF existing.superseded_by IS NOT NULL THEN
      RETURN QUERY SELECT false,'superseded'::text; RETURN;
    END IF;
    IF existing.last_observation_id>=p_observation_id THEN
      RETURN QUERY SELECT false,'stale'::text; RETURN;
    END IF;
    IF existing.linked_token_fingerprint IS DISTINCT FROM p_linked_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  IF p_linked_token_fingerprint IS NOT NULL THEN
    SELECT * INTO predecessor FROM google_play_subscription_entitlements
      WHERE token_fingerprint=p_linked_token_fingerprint FOR UPDATE;
    -- Never infer ownership of an unseen prior token. Resolve it using Google
    -- and the original account binding before retrying the replacement.
    IF NOT FOUND THEN RETURN QUERY SELECT false,'linked_unresolved'::text; RETURN; END IF;
    IF predecessor.auth_user_id<>p_auth_user_id OR predecessor.account_binding<>p_account_binding
      OR predecessor.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF predecessor.superseded_by IS NOT NULL AND predecessor.superseded_by<>p_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  current_time_at_apply=clock_timestamp();
  IF p_starts_at IS NOT NULL AND p_starts_at>current_time_at_apply THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  grant_active=p_status IN ('active','grace_period','canceled') AND p_expires_at IS NOT NULL AND p_expires_at>current_time_at_apply;
  completed_purchase=p_status NOT IN ('pending','pending_canceled') AND p_starts_at IS NOT NULL;

  INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,
    encrypted_token,linked_token_fingerprint,environment,status,starts_at,expires_at,auto_renew_enabled,
    acknowledged,last_observation_id,observed_at,updated_at)
  VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,p_encrypted_token,p_linked_token_fingerprint,
    p_environment,p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,p_acknowledged,
    p_observation_id,p_observed_at,current_time_at_apply)
  ON CONFLICT(token_fingerprint) DO UPDATE SET encrypted_token=excluded.encrypted_token,
    status=excluded.status,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
    auto_renew_enabled=excluded.auto_renew_enabled,
    acknowledged=google_play_subscription_entitlements.acknowledged OR excluded.acknowledged,
    last_observation_id=excluded.last_observation_id,observed_at=excluded.observed_at,updated_at=excluded.updated_at;

  IF p_linked_token_fingerprint IS NOT NULL AND completed_purchase THEN
    UPDATE google_play_subscription_entitlements SET superseded_by=p_token_fingerprint,updated_at=current_time_at_apply
      WHERE token_fingerprint=p_linked_token_fingerprint;
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_linked_token_fingerprint AND revoked_at IS NULL;
  END IF;
  IF grant_active THEN
    INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at,revoked_at)
      SELECT p_auth_user_id,capability,'google-play',p_token_fingerprint,p_expires_at,NULL
      FROM (VALUES ('unlimited_cube_practice'),('custom_corpus')) AS capabilities(capability)
      ON CONFLICT(auth_user_id,capability,provider,provider_reference)
        DO UPDATE SET expires_at=excluded.expires_at,revoked_at=NULL;
  ELSE
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_token_fingerprint AND revoked_at IS NULL;
  END IF;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;

    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR (p_linked_token_fingerprint IS NOT NULL AND
      (p_linked_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_linked_token_fingerprint=p_token_fingerprint))
    OR p_observation_id IS NULL OR p_observation_id<=0 OR p_observed_at IS NULL
    OR p_auto_renew_enabled IS NULL OR p_acknowledged IS NULL OR p_status IS NULL
    OR p_status NOT IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')
    OR (p_status IN ('active','grace_period','canceled') AND (p_starts_at IS NULL OR p_expires_at IS NULL)) THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;

  FOR lock_key IN
    SELECT DISTINCT fingerprint FROM unnest(ARRAY[p_token_fingerprint,p_linked_token_fingerprint]) AS u(fingerprint)
    WHERE fingerprint IS NOT NULL ORDER BY fingerprint
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;

  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF existing.superseded_by IS NOT NULL THEN
      RETURN QUERY SELECT false,'superseded'::text; RETURN;
    END IF;
    IF existing.last_observation_id>=p_observation_id THEN
      RETURN QUERY SELECT false,'stale'::text; RETURN;
    END IF;
    IF existing.linked_token_fingerprint IS DISTINCT FROM p_linked_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  IF p_linked_token_fingerprint IS NOT NULL THEN
    SELECT * INTO predecessor FROM google_play_subscription_entitlements
      WHERE token_fingerprint=p_linked_token_fingerprint FOR UPDATE;
    -- Never infer ownership of an unseen prior token. Resolve it using Google
    -- and the original account binding before retrying the replacement.
    IF NOT FOUND THEN RETURN QUERY SELECT false,'linked_unresolved'::text; RETURN; END IF;
    IF predecessor.auth_user_id<>p_auth_user_id OR predecessor.account_binding<>p_account_binding
      OR predecessor.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF predecessor.superseded_by IS NOT NULL AND predecessor.superseded_by<>p_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  current_time_at_apply=clock_timestamp();
  IF p_starts_at IS NOT NULL AND p_starts_at>current_time_at_apply THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  grant_active=p_status IN ('active','grace_period','canceled') AND p_expires_at IS NOT NULL AND p_expires_at>current_time_at_apply;
  completed_purchase=p_status NOT IN ('pending','pending_canceled') AND p_starts_at IS NOT NULL;

  INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,
    encrypted_token,linked_token_fingerprint,environment,status,starts_at,expires_at,auto_renew_enabled,
    acknowledged,last_observation_id,observed_at,updated_at)
  VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,p_encrypted_token,p_linked_token_fingerprint,
    p_environment,p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,p_acknowledged,
    p_observation_id,p_observed_at,current_time_at_apply)
  ON CONFLICT(token_fingerprint) DO UPDATE SET encrypted_token=excluded.encrypted_token,
    status=excluded.status,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
    auto_renew_enabled=excluded.auto_renew_enabled,
    acknowledged=google_play_subscription_entitlements.acknowledged OR excluded.acknowledged,
    last_observation_id=excluded.last_observation_id,observed_at=excluded.observed_at,updated_at=excluded.updated_at;

  IF p_linked_token_fingerprint IS NOT NULL AND completed_purchase THEN
    UPDATE google_play_subscription_entitlements SET superseded_by=p_token_fingerprint,updated_at=current_time_at_apply
      WHERE token_fingerprint=p_linked_token_fingerprint;
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_linked_token_fingerprint AND revoked_at IS NULL;
  END IF;
  IF grant_active THEN
    INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at,revoked_at)
      SELECT p_auth_user_id,capability,'google-play',p_token_fingerprint,p_expires_at,NULL
      FROM (VALUES ('unlimited_cube_practice'),('custom_corpus')) AS capabilities(capability)
      ON CONFLICT(auth_user_id,capability,provider,provider_reference)
        DO UPDATE SET expires_at=excluded.expires_at,revoked_at=NULL;
  ELSE
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_token_fingerprint AND revoked_at IS NULL;
  END IF;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;
),
  auth_user_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(ref,auth_user_id)
);

CREATE OR REPLACE FUNCTION pack1_issue_google_play_account_ref(p_auth_user_id uuid,p_candidate text)
RETURNS text LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE result text;
BEGIN
  IF p_auth_user_id IS NULL OR p_candidate IS NULL OR p_candidate !~ '^pa01[0-9a-f]{32}

CREATE TABLE IF NOT EXISTS google_play_subscription_entitlements (
  token_fingerprint text PRIMARY KEY CHECK(token_fingerprint ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid NOT NULL,
  account_binding text NOT NULL CHECK(account_binding ~ '^[0-9a-f]{64}$'),
  encrypted_token text NOT NULL CHECK(length(encrypted_token) BETWEEN 32 AND 8192),
  linked_token_fingerprint text CHECK(linked_token_fingerprint ~ '^[0-9a-f]{64}$'),
  superseded_by text CHECK(superseded_by ~ '^[0-9a-f]{64}$'),
  environment text NOT NULL CHECK(environment IN ('Production','Sandbox')),
  status text NOT NULL CHECK(status IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')),
  starts_at timestamptz,
  expires_at timestamptz,
  auto_renew_enabled boolean NOT NULL,
  acknowledged boolean NOT NULL,
  last_observation_id bigint NOT NULL CHECK(last_observation_id>0),
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(linked_token_fingerprint IS DISTINCT FROM token_fingerprint),
  CHECK(superseded_by IS DISTINCT FROM token_fingerprint)
);
CREATE INDEX IF NOT EXISTS google_play_subscription_account_idx
  ON google_play_subscription_entitlements(auth_user_id,status,expires_at DESC);
CREATE INDEX IF NOT EXISTS google_play_subscription_ack_idx
  ON google_play_subscription_entitlements(updated_at)
  WHERE NOT acknowledged AND superseded_by IS NULL AND status IN ('active','grace_period','canceled');

-- Allocate observation IDs before starting the provider read, not from client
-- input or wall-clock ordering across worker instances. A retry re-reads Google.
-- Lock the account (shared with deletion), then both token keys in a stable order.
-- The token locks serialize FIRST claims even when no row exists yet.
CREATE OR REPLACE FUNCTION pack1_apply_google_play_subscription_state(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_linked_token_fingerprint text,p_environment text,
  p_status text,p_starts_at timestamptz,p_expires_at timestamptz,
  p_auto_renew_enabled boolean,p_acknowledged boolean,
  p_observation_id bigint,p_observed_at timestamptz)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  predecessor google_play_subscription_entitlements%ROWTYPE;
  grant_active boolean;
  completed_purchase boolean;
  lock_key text;
  current_time_at_apply timestamptz;
BEGIN
  -- License-test grants need a separate, explicitly reviewed isolation policy.
  IF p_environment IS DISTINCT FROM 'Production' THEN
    RETURN QUERY SELECT false,'test_not_enabled'::text; RETURN;
  END IF;
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^[0-9a-f]{64}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR (p_linked_token_fingerprint IS NOT NULL AND
      (p_linked_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_linked_token_fingerprint=p_token_fingerprint))
    OR p_observation_id IS NULL OR p_observation_id<=0 OR p_observed_at IS NULL
    OR p_auto_renew_enabled IS NULL OR p_acknowledged IS NULL OR p_status IS NULL
    OR p_status NOT IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')
    OR (p_status IN ('active','grace_period','canceled') AND (p_starts_at IS NULL OR p_expires_at IS NULL)) THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;

  FOR lock_key IN
    SELECT DISTINCT fingerprint FROM unnest(ARRAY[p_token_fingerprint,p_linked_token_fingerprint]) AS u(fingerprint)
    WHERE fingerprint IS NOT NULL ORDER BY fingerprint
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;

  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF existing.superseded_by IS NOT NULL THEN
      RETURN QUERY SELECT false,'superseded'::text; RETURN;
    END IF;
    IF existing.last_observation_id>=p_observation_id THEN
      RETURN QUERY SELECT false,'stale'::text; RETURN;
    END IF;
    IF existing.linked_token_fingerprint IS DISTINCT FROM p_linked_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  IF p_linked_token_fingerprint IS NOT NULL THEN
    SELECT * INTO predecessor FROM google_play_subscription_entitlements
      WHERE token_fingerprint=p_linked_token_fingerprint FOR UPDATE;
    -- Never infer ownership of an unseen prior token. Resolve it using Google
    -- and the original account binding before retrying the replacement.
    IF NOT FOUND THEN RETURN QUERY SELECT false,'linked_unresolved'::text; RETURN; END IF;
    IF predecessor.auth_user_id<>p_auth_user_id OR predecessor.account_binding<>p_account_binding
      OR predecessor.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF predecessor.superseded_by IS NOT NULL AND predecessor.superseded_by<>p_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  current_time_at_apply=clock_timestamp();
  IF p_starts_at IS NOT NULL AND p_starts_at>current_time_at_apply THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  grant_active=p_status IN ('active','grace_period','canceled') AND p_expires_at IS NOT NULL AND p_expires_at>current_time_at_apply;
  completed_purchase=p_status NOT IN ('pending','pending_canceled') AND p_starts_at IS NOT NULL;

  INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,
    encrypted_token,linked_token_fingerprint,environment,status,starts_at,expires_at,auto_renew_enabled,
    acknowledged,last_observation_id,observed_at,updated_at)
  VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,p_encrypted_token,p_linked_token_fingerprint,
    p_environment,p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,p_acknowledged,
    p_observation_id,p_observed_at,current_time_at_apply)
  ON CONFLICT(token_fingerprint) DO UPDATE SET encrypted_token=excluded.encrypted_token,
    status=excluded.status,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
    auto_renew_enabled=excluded.auto_renew_enabled,
    acknowledged=google_play_subscription_entitlements.acknowledged OR excluded.acknowledged,
    last_observation_id=excluded.last_observation_id,observed_at=excluded.observed_at,updated_at=excluded.updated_at;

  IF p_linked_token_fingerprint IS NOT NULL AND completed_purchase THEN
    UPDATE google_play_subscription_entitlements SET superseded_by=p_token_fingerprint,updated_at=current_time_at_apply
      WHERE token_fingerprint=p_linked_token_fingerprint;
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_linked_token_fingerprint AND revoked_at IS NULL;
  END IF;
  IF grant_active THEN
    INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at,revoked_at)
      SELECT p_auth_user_id,capability,'google-play',p_token_fingerprint,p_expires_at,NULL
      FROM (VALUES ('unlimited_cube_practice'),('custom_corpus')) AS capabilities(capability)
      ON CONFLICT(auth_user_id,capability,provider,provider_reference)
        DO UPDATE SET expires_at=excluded.expires_at,revoked_at=NULL;
  ELSE
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_token_fingerprint AND revoked_at IS NULL;
  END IF;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;
 THEN RETURN NULL; END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN RETURN NULL; END IF;
  INSERT INTO google_play_account_refs(ref,auth_user_id) VALUES(p_candidate,p_auth_user_id)
    ON CONFLICT(auth_user_id) DO NOTHING;
  SELECT ref INTO result FROM google_play_account_refs WHERE auth_user_id=p_auth_user_id;
  RETURN result;
END
$pack1$;

CREATE TABLE IF NOT EXISTS google_play_subscription_entitlements (
  token_fingerprint text PRIMARY KEY CHECK(token_fingerprint ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid NOT NULL,
  account_binding text NOT NULL CHECK(account_binding ~ '^[0-9a-f]{64}$'),
  encrypted_token text NOT NULL CHECK(length(encrypted_token) BETWEEN 32 AND 8192),
  linked_token_fingerprint text CHECK(linked_token_fingerprint ~ '^[0-9a-f]{64}$'),
  superseded_by text CHECK(superseded_by ~ '^[0-9a-f]{64}$'),
  environment text NOT NULL CHECK(environment IN ('Production','Sandbox')),
  status text NOT NULL CHECK(status IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')),
  starts_at timestamptz,
  expires_at timestamptz,
  auto_renew_enabled boolean NOT NULL,
  acknowledged boolean NOT NULL,
  last_observation_id bigint NOT NULL CHECK(last_observation_id>0),
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(linked_token_fingerprint IS DISTINCT FROM token_fingerprint),
  CHECK(superseded_by IS DISTINCT FROM token_fingerprint)
);
CREATE INDEX IF NOT EXISTS google_play_subscription_account_idx
  ON google_play_subscription_entitlements(auth_user_id,status,expires_at DESC);
CREATE INDEX IF NOT EXISTS google_play_subscription_ack_idx
  ON google_play_subscription_entitlements(updated_at)
  WHERE NOT acknowledged AND superseded_by IS NULL AND status IN ('active','grace_period','canceled');

-- Allocate observation IDs before starting the provider read, not from client
-- input or wall-clock ordering across worker instances. A retry re-reads Google.
-- Lock the account (shared with deletion), then both token keys in a stable order.
-- The token locks serialize FIRST claims even when no row exists yet.
CREATE OR REPLACE FUNCTION pack1_apply_google_play_subscription_state(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_linked_token_fingerprint text,p_environment text,
  p_status text,p_starts_at timestamptz,p_expires_at timestamptz,
  p_auto_renew_enabled boolean,p_acknowledged boolean,
  p_observation_id bigint,p_observed_at timestamptz)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  predecessor google_play_subscription_entitlements%ROWTYPE;
  grant_active boolean;
  completed_purchase boolean;
  lock_key text;
  current_time_at_apply timestamptz;
BEGIN
  -- License-test grants need a separate, explicitly reviewed isolation policy.
  IF p_environment IS DISTINCT FROM 'Production' THEN
    RETURN QUERY SELECT false,'test_not_enabled'::text; RETURN;
  END IF;
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^[0-9a-f]{64}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR (p_linked_token_fingerprint IS NOT NULL AND
      (p_linked_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_linked_token_fingerprint=p_token_fingerprint))
    OR p_observation_id IS NULL OR p_observation_id<=0 OR p_observed_at IS NULL
    OR p_auto_renew_enabled IS NULL OR p_acknowledged IS NULL OR p_status IS NULL
    OR p_status NOT IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')
    OR (p_status IN ('active','grace_period','canceled') AND (p_starts_at IS NULL OR p_expires_at IS NULL)) THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;

  FOR lock_key IN
    SELECT DISTINCT fingerprint FROM unnest(ARRAY[p_token_fingerprint,p_linked_token_fingerprint]) AS u(fingerprint)
    WHERE fingerprint IS NOT NULL ORDER BY fingerprint
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;

  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF existing.superseded_by IS NOT NULL THEN
      RETURN QUERY SELECT false,'superseded'::text; RETURN;
    END IF;
    IF existing.last_observation_id>=p_observation_id THEN
      RETURN QUERY SELECT false,'stale'::text; RETURN;
    END IF;
    IF existing.linked_token_fingerprint IS DISTINCT FROM p_linked_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  IF p_linked_token_fingerprint IS NOT NULL THEN
    SELECT * INTO predecessor FROM google_play_subscription_entitlements
      WHERE token_fingerprint=p_linked_token_fingerprint FOR UPDATE;
    -- Never infer ownership of an unseen prior token. Resolve it using Google
    -- and the original account binding before retrying the replacement.
    IF NOT FOUND THEN RETURN QUERY SELECT false,'linked_unresolved'::text; RETURN; END IF;
    IF predecessor.auth_user_id<>p_auth_user_id OR predecessor.account_binding<>p_account_binding
      OR predecessor.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF predecessor.superseded_by IS NOT NULL AND predecessor.superseded_by<>p_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  current_time_at_apply=clock_timestamp();
  IF p_starts_at IS NOT NULL AND p_starts_at>current_time_at_apply THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  grant_active=p_status IN ('active','grace_period','canceled') AND p_expires_at IS NOT NULL AND p_expires_at>current_time_at_apply;
  completed_purchase=p_status NOT IN ('pending','pending_canceled') AND p_starts_at IS NOT NULL;

  INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,
    encrypted_token,linked_token_fingerprint,environment,status,starts_at,expires_at,auto_renew_enabled,
    acknowledged,last_observation_id,observed_at,updated_at)
  VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,p_encrypted_token,p_linked_token_fingerprint,
    p_environment,p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,p_acknowledged,
    p_observation_id,p_observed_at,current_time_at_apply)
  ON CONFLICT(token_fingerprint) DO UPDATE SET encrypted_token=excluded.encrypted_token,
    status=excluded.status,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
    auto_renew_enabled=excluded.auto_renew_enabled,
    acknowledged=google_play_subscription_entitlements.acknowledged OR excluded.acknowledged,
    last_observation_id=excluded.last_observation_id,observed_at=excluded.observed_at,updated_at=excluded.updated_at;

  IF p_linked_token_fingerprint IS NOT NULL AND completed_purchase THEN
    UPDATE google_play_subscription_entitlements SET superseded_by=p_token_fingerprint,updated_at=current_time_at_apply
      WHERE token_fingerprint=p_linked_token_fingerprint;
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_linked_token_fingerprint AND revoked_at IS NULL;
  END IF;
  IF grant_active THEN
    INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at,revoked_at)
      SELECT p_auth_user_id,capability,'google-play',p_token_fingerprint,p_expires_at,NULL
      FROM (VALUES ('unlimited_cube_practice'),('custom_corpus')) AS capabilities(capability)
      ON CONFLICT(auth_user_id,capability,provider,provider_reference)
        DO UPDATE SET expires_at=excluded.expires_at,revoked_at=NULL;
  ELSE
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_token_fingerprint AND revoked_at IS NULL;
  END IF;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;
),
  encrypted_token text NOT NULL CHECK(length(encrypted_token) BETWEEN 32 AND 8192),
  linked_token_fingerprint text CHECK(linked_token_fingerprint ~ '^[0-9a-f]{64}$'),
  superseded_by text CHECK(superseded_by ~ '^[0-9a-f]{64}$'),
  environment text NOT NULL CHECK(environment IN ('Production','Sandbox')),
  status text NOT NULL CHECK(status IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')),
  starts_at timestamptz,
  expires_at timestamptz,
  auto_renew_enabled boolean NOT NULL,
  acknowledged boolean NOT NULL,
  last_observation_id bigint NOT NULL CHECK(last_observation_id>0),
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(linked_token_fingerprint IS DISTINCT FROM token_fingerprint),
  CHECK(superseded_by IS DISTINCT FROM token_fingerprint)
);
CREATE INDEX IF NOT EXISTS google_play_subscription_account_idx
  ON google_play_subscription_entitlements(auth_user_id,status,expires_at DESC);
CREATE INDEX IF NOT EXISTS google_play_subscription_ack_idx
  ON google_play_subscription_entitlements(updated_at)
  WHERE NOT acknowledged AND superseded_by IS NULL AND status IN ('active','grace_period','canceled');

-- Allocate observation IDs before starting the provider read, not from client
-- input or wall-clock ordering across worker instances. A retry re-reads Google.
-- Lock the account (shared with deletion), then both token keys in a stable order.
-- The token locks serialize FIRST claims even when no row exists yet.
CREATE OR REPLACE FUNCTION pack1_apply_google_play_subscription_state(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_linked_token_fingerprint text,p_environment text,
  p_status text,p_starts_at timestamptz,p_expires_at timestamptz,
  p_auto_renew_enabled boolean,p_acknowledged boolean,
  p_observation_id bigint,p_observed_at timestamptz)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  predecessor google_play_subscription_entitlements%ROWTYPE;
  grant_active boolean;
  completed_purchase boolean;
  lock_key text;
  current_time_at_apply timestamptz;
BEGIN
  -- License-test grants need a separate, explicitly reviewed isolation policy.
  IF p_environment IS DISTINCT FROM 'Production' THEN
    RETURN QUERY SELECT false,'test_not_enabled'::text; RETURN;
  END IF;
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^[0-9a-f]{64}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR (p_linked_token_fingerprint IS NOT NULL AND
      (p_linked_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_linked_token_fingerprint=p_token_fingerprint))
    OR p_observation_id IS NULL OR p_observation_id<=0 OR p_observed_at IS NULL
    OR p_auto_renew_enabled IS NULL OR p_acknowledged IS NULL OR p_status IS NULL
    OR p_status NOT IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')
    OR (p_status IN ('active','grace_period','canceled') AND (p_starts_at IS NULL OR p_expires_at IS NULL)) THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;

  FOR lock_key IN
    SELECT DISTINCT fingerprint FROM unnest(ARRAY[p_token_fingerprint,p_linked_token_fingerprint]) AS u(fingerprint)
    WHERE fingerprint IS NOT NULL ORDER BY fingerprint
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;

  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF existing.superseded_by IS NOT NULL THEN
      RETURN QUERY SELECT false,'superseded'::text; RETURN;
    END IF;
    IF existing.last_observation_id>=p_observation_id THEN
      RETURN QUERY SELECT false,'stale'::text; RETURN;
    END IF;
    IF existing.linked_token_fingerprint IS DISTINCT FROM p_linked_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  IF p_linked_token_fingerprint IS NOT NULL THEN
    SELECT * INTO predecessor FROM google_play_subscription_entitlements
      WHERE token_fingerprint=p_linked_token_fingerprint FOR UPDATE;
    -- Never infer ownership of an unseen prior token. Resolve it using Google
    -- and the original account binding before retrying the replacement.
    IF NOT FOUND THEN RETURN QUERY SELECT false,'linked_unresolved'::text; RETURN; END IF;
    IF predecessor.auth_user_id<>p_auth_user_id OR predecessor.account_binding<>p_account_binding
      OR predecessor.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF predecessor.superseded_by IS NOT NULL AND predecessor.superseded_by<>p_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  current_time_at_apply=clock_timestamp();
  IF p_starts_at IS NOT NULL AND p_starts_at>current_time_at_apply THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  grant_active=p_status IN ('active','grace_period','canceled') AND p_expires_at IS NOT NULL AND p_expires_at>current_time_at_apply;
  completed_purchase=p_status NOT IN ('pending','pending_canceled') AND p_starts_at IS NOT NULL;

  INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,
    encrypted_token,linked_token_fingerprint,environment,status,starts_at,expires_at,auto_renew_enabled,
    acknowledged,last_observation_id,observed_at,updated_at)
  VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,p_encrypted_token,p_linked_token_fingerprint,
    p_environment,p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,p_acknowledged,
    p_observation_id,p_observed_at,current_time_at_apply)
  ON CONFLICT(token_fingerprint) DO UPDATE SET encrypted_token=excluded.encrypted_token,
    status=excluded.status,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
    auto_renew_enabled=excluded.auto_renew_enabled,
    acknowledged=google_play_subscription_entitlements.acknowledged OR excluded.acknowledged,
    last_observation_id=excluded.last_observation_id,observed_at=excluded.observed_at,updated_at=excluded.updated_at;

  IF p_linked_token_fingerprint IS NOT NULL AND completed_purchase THEN
    UPDATE google_play_subscription_entitlements SET superseded_by=p_token_fingerprint,updated_at=current_time_at_apply
      WHERE token_fingerprint=p_linked_token_fingerprint;
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_linked_token_fingerprint AND revoked_at IS NULL;
  END IF;
  IF grant_active THEN
    INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at,revoked_at)
      SELECT p_auth_user_id,capability,'google-play',p_token_fingerprint,p_expires_at,NULL
      FROM (VALUES ('unlimited_cube_practice'),('custom_corpus')) AS capabilities(capability)
      ON CONFLICT(auth_user_id,capability,provider,provider_reference)
        DO UPDATE SET expires_at=excluded.expires_at,revoked_at=NULL;
  ELSE
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_token_fingerprint AND revoked_at IS NULL;
  END IF;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;
),
  auth_user_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(ref,auth_user_id)
);

CREATE OR REPLACE FUNCTION pack1_issue_google_play_account_ref(p_auth_user_id uuid,p_candidate text)
RETURNS text LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE result text;
BEGIN
  IF p_auth_user_id IS NULL OR p_candidate IS NULL OR p_candidate !~ '^pa01[0-9a-f]{32}

CREATE TABLE IF NOT EXISTS google_play_subscription_entitlements (
  token_fingerprint text PRIMARY KEY CHECK(token_fingerprint ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid NOT NULL,
  account_binding text NOT NULL CHECK(account_binding ~ '^[0-9a-f]{64}$'),
  encrypted_token text NOT NULL CHECK(length(encrypted_token) BETWEEN 32 AND 8192),
  linked_token_fingerprint text CHECK(linked_token_fingerprint ~ '^[0-9a-f]{64}$'),
  superseded_by text CHECK(superseded_by ~ '^[0-9a-f]{64}$'),
  environment text NOT NULL CHECK(environment IN ('Production','Sandbox')),
  status text NOT NULL CHECK(status IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')),
  starts_at timestamptz,
  expires_at timestamptz,
  auto_renew_enabled boolean NOT NULL,
  acknowledged boolean NOT NULL,
  last_observation_id bigint NOT NULL CHECK(last_observation_id>0),
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(linked_token_fingerprint IS DISTINCT FROM token_fingerprint),
  CHECK(superseded_by IS DISTINCT FROM token_fingerprint)
);
CREATE INDEX IF NOT EXISTS google_play_subscription_account_idx
  ON google_play_subscription_entitlements(auth_user_id,status,expires_at DESC);
CREATE INDEX IF NOT EXISTS google_play_subscription_ack_idx
  ON google_play_subscription_entitlements(updated_at)
  WHERE NOT acknowledged AND superseded_by IS NULL AND status IN ('active','grace_period','canceled');

-- Allocate observation IDs before starting the provider read, not from client
-- input or wall-clock ordering across worker instances. A retry re-reads Google.
-- Lock the account (shared with deletion), then both token keys in a stable order.
-- The token locks serialize FIRST claims even when no row exists yet.
CREATE OR REPLACE FUNCTION pack1_apply_google_play_subscription_state(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_linked_token_fingerprint text,p_environment text,
  p_status text,p_starts_at timestamptz,p_expires_at timestamptz,
  p_auto_renew_enabled boolean,p_acknowledged boolean,
  p_observation_id bigint,p_observed_at timestamptz)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  predecessor google_play_subscription_entitlements%ROWTYPE;
  grant_active boolean;
  completed_purchase boolean;
  lock_key text;
  current_time_at_apply timestamptz;
BEGIN
  -- License-test grants need a separate, explicitly reviewed isolation policy.
  IF p_environment IS DISTINCT FROM 'Production' THEN
    RETURN QUERY SELECT false,'test_not_enabled'::text; RETURN;
  END IF;
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^[0-9a-f]{64}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR (p_linked_token_fingerprint IS NOT NULL AND
      (p_linked_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_linked_token_fingerprint=p_token_fingerprint))
    OR p_observation_id IS NULL OR p_observation_id<=0 OR p_observed_at IS NULL
    OR p_auto_renew_enabled IS NULL OR p_acknowledged IS NULL OR p_status IS NULL
    OR p_status NOT IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')
    OR (p_status IN ('active','grace_period','canceled') AND (p_starts_at IS NULL OR p_expires_at IS NULL)) THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;

  FOR lock_key IN
    SELECT DISTINCT fingerprint FROM unnest(ARRAY[p_token_fingerprint,p_linked_token_fingerprint]) AS u(fingerprint)
    WHERE fingerprint IS NOT NULL ORDER BY fingerprint
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;

  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF existing.superseded_by IS NOT NULL THEN
      RETURN QUERY SELECT false,'superseded'::text; RETURN;
    END IF;
    IF existing.last_observation_id>=p_observation_id THEN
      RETURN QUERY SELECT false,'stale'::text; RETURN;
    END IF;
    IF existing.linked_token_fingerprint IS DISTINCT FROM p_linked_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  IF p_linked_token_fingerprint IS NOT NULL THEN
    SELECT * INTO predecessor FROM google_play_subscription_entitlements
      WHERE token_fingerprint=p_linked_token_fingerprint FOR UPDATE;
    -- Never infer ownership of an unseen prior token. Resolve it using Google
    -- and the original account binding before retrying the replacement.
    IF NOT FOUND THEN RETURN QUERY SELECT false,'linked_unresolved'::text; RETURN; END IF;
    IF predecessor.auth_user_id<>p_auth_user_id OR predecessor.account_binding<>p_account_binding
      OR predecessor.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF predecessor.superseded_by IS NOT NULL AND predecessor.superseded_by<>p_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  current_time_at_apply=clock_timestamp();
  IF p_starts_at IS NOT NULL AND p_starts_at>current_time_at_apply THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  grant_active=p_status IN ('active','grace_period','canceled') AND p_expires_at IS NOT NULL AND p_expires_at>current_time_at_apply;
  completed_purchase=p_status NOT IN ('pending','pending_canceled') AND p_starts_at IS NOT NULL;

  INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,
    encrypted_token,linked_token_fingerprint,environment,status,starts_at,expires_at,auto_renew_enabled,
    acknowledged,last_observation_id,observed_at,updated_at)
  VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,p_encrypted_token,p_linked_token_fingerprint,
    p_environment,p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,p_acknowledged,
    p_observation_id,p_observed_at,current_time_at_apply)
  ON CONFLICT(token_fingerprint) DO UPDATE SET encrypted_token=excluded.encrypted_token,
    status=excluded.status,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
    auto_renew_enabled=excluded.auto_renew_enabled,
    acknowledged=google_play_subscription_entitlements.acknowledged OR excluded.acknowledged,
    last_observation_id=excluded.last_observation_id,observed_at=excluded.observed_at,updated_at=excluded.updated_at;

  IF p_linked_token_fingerprint IS NOT NULL AND completed_purchase THEN
    UPDATE google_play_subscription_entitlements SET superseded_by=p_token_fingerprint,updated_at=current_time_at_apply
      WHERE token_fingerprint=p_linked_token_fingerprint;
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_linked_token_fingerprint AND revoked_at IS NULL;
  END IF;
  IF grant_active THEN
    INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at,revoked_at)
      SELECT p_auth_user_id,capability,'google-play',p_token_fingerprint,p_expires_at,NULL
      FROM (VALUES ('unlimited_cube_practice'),('custom_corpus')) AS capabilities(capability)
      ON CONFLICT(auth_user_id,capability,provider,provider_reference)
        DO UPDATE SET expires_at=excluded.expires_at,revoked_at=NULL;
  ELSE
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_token_fingerprint AND revoked_at IS NULL;
  END IF;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;
 THEN RETURN NULL; END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN RETURN NULL; END IF;
  INSERT INTO google_play_account_refs(ref,auth_user_id) VALUES(p_candidate,p_auth_user_id)
    ON CONFLICT(auth_user_id) DO NOTHING;
  SELECT ref INTO result FROM google_play_account_refs WHERE auth_user_id=p_auth_user_id;
  RETURN result;
END
$pack1$;

CREATE TABLE IF NOT EXISTS google_play_subscription_entitlements (
  token_fingerprint text PRIMARY KEY CHECK(token_fingerprint ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid NOT NULL,
  account_binding text NOT NULL CHECK(account_binding ~ '^[0-9a-f]{64}$'),
  encrypted_token text NOT NULL CHECK(length(encrypted_token) BETWEEN 32 AND 8192),
  linked_token_fingerprint text CHECK(linked_token_fingerprint ~ '^[0-9a-f]{64}$'),
  superseded_by text CHECK(superseded_by ~ '^[0-9a-f]{64}$'),
  environment text NOT NULL CHECK(environment IN ('Production','Sandbox')),
  status text NOT NULL CHECK(status IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')),
  starts_at timestamptz,
  expires_at timestamptz,
  auto_renew_enabled boolean NOT NULL,
  acknowledged boolean NOT NULL,
  last_observation_id bigint NOT NULL CHECK(last_observation_id>0),
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(linked_token_fingerprint IS DISTINCT FROM token_fingerprint),
  CHECK(superseded_by IS DISTINCT FROM token_fingerprint)
);
CREATE INDEX IF NOT EXISTS google_play_subscription_account_idx
  ON google_play_subscription_entitlements(auth_user_id,status,expires_at DESC);
CREATE INDEX IF NOT EXISTS google_play_subscription_ack_idx
  ON google_play_subscription_entitlements(updated_at)
  WHERE NOT acknowledged AND superseded_by IS NULL AND status IN ('active','grace_period','canceled');

-- Allocate observation IDs before starting the provider read, not from client
-- input or wall-clock ordering across worker instances. A retry re-reads Google.
-- Lock the account (shared with deletion), then both token keys in a stable order.
-- The token locks serialize FIRST claims even when no row exists yet.
CREATE OR REPLACE FUNCTION pack1_apply_google_play_subscription_state(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_linked_token_fingerprint text,p_environment text,
  p_status text,p_starts_at timestamptz,p_expires_at timestamptz,
  p_auto_renew_enabled boolean,p_acknowledged boolean,
  p_observation_id bigint,p_observed_at timestamptz)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  predecessor google_play_subscription_entitlements%ROWTYPE;
  grant_active boolean;
  completed_purchase boolean;
  lock_key text;
  current_time_at_apply timestamptz;
BEGIN
  -- License-test grants need a separate, explicitly reviewed isolation policy.
  IF p_environment IS DISTINCT FROM 'Production' THEN
    RETURN QUERY SELECT false,'test_not_enabled'::text; RETURN;
  END IF;
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^[0-9a-f]{64}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR (p_linked_token_fingerprint IS NOT NULL AND
      (p_linked_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_linked_token_fingerprint=p_token_fingerprint))
    OR p_observation_id IS NULL OR p_observation_id<=0 OR p_observed_at IS NULL
    OR p_auto_renew_enabled IS NULL OR p_acknowledged IS NULL OR p_status IS NULL
    OR p_status NOT IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled')
    OR (p_status IN ('active','grace_period','canceled') AND (p_starts_at IS NULL OR p_expires_at IS NULL)) THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;

  FOR lock_key IN
    SELECT DISTINCT fingerprint FROM unnest(ARRAY[p_token_fingerprint,p_linked_token_fingerprint]) AS u(fingerprint)
    WHERE fingerprint IS NOT NULL ORDER BY fingerprint
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;

  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF existing.superseded_by IS NOT NULL THEN
      RETURN QUERY SELECT false,'superseded'::text; RETURN;
    END IF;
    IF existing.last_observation_id>=p_observation_id THEN
      RETURN QUERY SELECT false,'stale'::text; RETURN;
    END IF;
    IF existing.linked_token_fingerprint IS DISTINCT FROM p_linked_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  IF p_linked_token_fingerprint IS NOT NULL THEN
    SELECT * INTO predecessor FROM google_play_subscription_entitlements
      WHERE token_fingerprint=p_linked_token_fingerprint FOR UPDATE;
    -- Never infer ownership of an unseen prior token. Resolve it using Google
    -- and the original account binding before retrying the replacement.
    IF NOT FOUND THEN RETURN QUERY SELECT false,'linked_unresolved'::text; RETURN; END IF;
    IF predecessor.auth_user_id<>p_auth_user_id OR predecessor.account_binding<>p_account_binding
      OR predecessor.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF predecessor.superseded_by IS NOT NULL AND predecessor.superseded_by<>p_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  END IF;

  current_time_at_apply=clock_timestamp();
  IF p_starts_at IS NOT NULL AND p_starts_at>current_time_at_apply THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  grant_active=p_status IN ('active','grace_period','canceled') AND p_expires_at IS NOT NULL AND p_expires_at>current_time_at_apply;
  completed_purchase=p_status NOT IN ('pending','pending_canceled') AND p_starts_at IS NOT NULL;

  INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,
    encrypted_token,linked_token_fingerprint,environment,status,starts_at,expires_at,auto_renew_enabled,
    acknowledged,last_observation_id,observed_at,updated_at)
  VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,p_encrypted_token,p_linked_token_fingerprint,
    p_environment,p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,p_acknowledged,
    p_observation_id,p_observed_at,current_time_at_apply)
  ON CONFLICT(token_fingerprint) DO UPDATE SET encrypted_token=excluded.encrypted_token,
    status=excluded.status,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
    auto_renew_enabled=excluded.auto_renew_enabled,
    acknowledged=google_play_subscription_entitlements.acknowledged OR excluded.acknowledged,
    last_observation_id=excluded.last_observation_id,observed_at=excluded.observed_at,updated_at=excluded.updated_at;

  IF p_linked_token_fingerprint IS NOT NULL AND completed_purchase THEN
    UPDATE google_play_subscription_entitlements SET superseded_by=p_token_fingerprint,updated_at=current_time_at_apply
      WHERE token_fingerprint=p_linked_token_fingerprint;
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_linked_token_fingerprint AND revoked_at IS NULL;
  END IF;
  IF grant_active THEN
    INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at,revoked_at)
      SELECT p_auth_user_id,capability,'google-play',p_token_fingerprint,p_expires_at,NULL
      FROM (VALUES ('unlimited_cube_practice'),('custom_corpus')) AS capabilities(capability)
      ON CONFLICT(auth_user_id,capability,provider,provider_reference)
        DO UPDATE SET expires_at=excluded.expires_at,revoked_at=NULL;
  ELSE
    UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,current_time_at_apply)
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_token_fingerprint AND revoked_at IS NULL;
  END IF;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;
