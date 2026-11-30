-- Isolated Play subscription persistence. Only server-verified observations may
-- call this function. No checkout, provider credentials or ingress is enabled.
CREATE SEQUENCE IF NOT EXISTS pack1_google_play_observation_seq AS bigint;

-- A random, versioned account reference is not a credential. No HMAC key is
-- required to resolve an existing purchase. The ref is stable for the account.
CREATE TABLE IF NOT EXISTS google_play_account_refs (
  ref text PRIMARY KEY CHECK(ref ~ '^pa01[0-9a-f]{32}$'),
  auth_user_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(ref,auth_user_id)
);

-- Retain only opaque anti-reattachment evidence, without a Pack One account
-- identifier, recoverable purchase token, or cross-reference between tables.
-- Expired evidence is purged by a bounded maintenance sweep.
CREATE TABLE IF NOT EXISTS google_play_retired_refs (
  account_ref text PRIMARY KEY CHECK(account_ref ~ '^pa01[0-9a-f]{32}$'),
  retired_at timestamptz NOT NULL,
  purge_after timestamptz NOT NULL CHECK(purge_after>retired_at)
);
CREATE INDEX IF NOT EXISTS google_play_retired_refs_purge_idx ON google_play_retired_refs(purge_after);
CREATE TABLE IF NOT EXISTS google_play_retired_tokens (
  token_fingerprint text PRIMARY KEY CHECK(token_fingerprint ~ '^[0-9a-f]{64}$'),
  retired_at timestamptz NOT NULL,
  purge_after timestamptz NOT NULL CHECK(purge_after>retired_at)
);
CREATE INDEX IF NOT EXISTS google_play_retired_tokens_purge_idx ON google_play_retired_tokens(purge_after);

CREATE OR REPLACE FUNCTION pack1_issue_google_play_account_ref(p_auth_user_id uuid,p_candidate text)
RETURNS text LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE result text;
BEGIN
  IF p_auth_user_id IS NULL OR p_candidate IS NULL OR p_candidate !~ '^pa01[0-9a-f]{32}$' THEN RETURN NULL; END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM google_play_retired_refs WHERE account_ref=p_candidate) THEN RETURN NULL; END IF;
  INSERT INTO google_play_account_refs(ref,auth_user_id) VALUES(p_candidate,p_auth_user_id)
    ON CONFLICT(auth_user_id) DO NOTHING;
  SELECT ref INTO result FROM google_play_account_refs WHERE auth_user_id=p_auth_user_id;
  RETURN result;
END
$pack1$;

CREATE TABLE IF NOT EXISTS google_play_subscription_entitlements (
  token_fingerprint text PRIMARY KEY CHECK(token_fingerprint ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid NOT NULL,
  account_binding text NOT NULL CHECK(account_binding ~ '^pa01[0-9a-f]{32}$'),
  encrypted_token text NOT NULL CHECK(length(encrypted_token) BETWEEN 32 AND 8192),
  linked_token_fingerprint text CHECK(linked_token_fingerprint ~ '^[0-9a-f]{64}$'),
  superseded_by text CHECK(superseded_by ~ '^[0-9a-f]{64}$'),
  environment text NOT NULL CHECK(environment IN ('Production','Sandbox')),
  status text NOT NULL CHECK(status IN ('pending','active','paused','grace_period','on_hold','canceled','expired','pending_canceled','ineligible')),
  review_code text CHECK(review_code IN ('PLAY_EXPIRED','PLAY_STATE','PLAY_PRODUCT','PLAY_METADATA','PLAY_TOKEN_UNQUERYABLE')),
  starts_at timestamptz,
  expires_at timestamptz,
  auto_renew_enabled boolean NOT NULL,
  acknowledged boolean NOT NULL,
  recovery_binding_pending boolean NOT NULL DEFAULT false,
  CHECK(NOT recovery_binding_pending OR NOT acknowledged),
  ack_lease_id uuid,
  ack_lease_until timestamptz,
  ack_attempts integer NOT NULL DEFAULT 0 CHECK(ack_attempts>=0),
  ack_review_at timestamptz,
  ack_next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ack_last_result text CHECK(ack_last_result IN
    ('acknowledged','retry_required','provider_failure','decrypt_failure','not_eligible','internal_failure')),
  CHECK((ack_lease_id IS NULL)=(ack_lease_until IS NULL)),
  apply_version bigint NOT NULL CHECK(apply_version>0),
  last_observation_id bigint NOT NULL CHECK(last_observation_id>0),
  confirmed_at timestamptz NOT NULL,
  terminal_at timestamptz,
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(account_binding,auth_user_id) REFERENCES google_play_account_refs(ref,auth_user_id),
  CHECK(linked_token_fingerprint IS DISTINCT FROM token_fingerprint),
  CHECK(superseded_by IS DISTINCT FROM token_fingerprint)
);
CREATE INDEX IF NOT EXISTS google_play_subscription_account_idx
  ON google_play_subscription_entitlements(auth_user_id,status,expires_at DESC);
-- Refresh paid periods before expiry and other nonterminal states periodically.
CREATE INDEX IF NOT EXISTS google_play_subscription_refresh_idx
  ON google_play_subscription_entitlements(updated_at,expires_at,token_fingerprint)
  WHERE superseded_by IS NULL AND terminal_at IS NULL;
CREATE INDEX IF NOT EXISTS google_play_subscription_ack_idx
  ON google_play_subscription_entitlements(ack_next_attempt_at,token_fingerprint)
  WHERE NOT acknowledged AND superseded_by IS NULL AND terminal_at IS NULL AND ack_review_at IS NULL
    AND status IN ('active','grace_period','canceled');

-- A durable retry is not an entitlement or acknowledgement authorization.
-- Only server-verified token ownership (or a previously persisted purchase)
-- may enqueue work. The queue stores encrypted tokens and safe reason codes.
CREATE TABLE IF NOT EXISTS google_play_reconcile_queue (
  token_fingerprint text PRIMARY KEY CHECK(token_fingerprint ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid NOT NULL,
  account_binding text NOT NULL CHECK(account_binding ~ '^pa01[0-9a-f]{32}$'),
  encrypted_token text NOT NULL CHECK(length(encrypted_token) BETWEEN 32 AND 8192),
  reason text NOT NULL CHECK(reason IN ('observation_conflict','provider_retry','linked_unresolved','clock_skew','chain_mismatch','voided_purchase','due_refresh')),
  enqueue_version bigint NOT NULL DEFAULT 1 CHECK(enqueue_version>0),
  lease_id uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
  dead_lettered_at timestamptz,
  last_result text CHECK(last_result IN ('retry_required','provider_failure','decrypt_failure','apply_refused','internal_failure')),
  CHECK((lease_id IS NULL)=(lease_until IS NULL)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(account_binding,auth_user_id) REFERENCES google_play_account_refs(ref,auth_user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS google_play_reconcile_due_idx
  ON google_play_reconcile_queue(next_attempt_at,token_fingerprint) WHERE dead_lettered_at IS NULL;

-- Only hashes of known subscription renewal order IDs are retained.
-- A token can have multiple orders, so the token hash is not the dedup key.
-- Account retirement removes these rows through the FK, and maintenance
-- prunes the remaining rows 35 days after first discovery.
CREATE TABLE IF NOT EXISTS google_play_voided_orders (
  order_fingerprint text PRIMARY KEY CHECK(order_fingerprint ~ '^[0-9a-f]{64}$'),
  token_fingerprint text NOT NULL REFERENCES google_play_subscription_entitlements(token_fingerprint) ON DELETE CASCADE,
  first_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS google_play_voided_orders_token_idx ON google_play_voided_orders(token_fingerprint);
CREATE INDEX IF NOT EXISTS google_play_voided_orders_seen_idx ON google_play_voided_orders(first_seen_at);
CREATE TABLE IF NOT EXISTS google_play_voided_cursor (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  last_complete_ms bigint CHECK(last_complete_ms>=0),
  lease_id uuid,
  lease_until timestamptz,
  CHECK((lease_id IS NULL)=(lease_until IS NULL))
);
INSERT INTO google_play_voided_cursor(singleton) VALUES(true) ON CONFLICT(singleton) DO NOTHING;

CREATE OR REPLACE FUNCTION pack1_queue_google_play_reconciliation(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_reason text)
RETURNS boolean LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  stored_token text;
  affected integer;
BEGIN
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^pa01[0-9a-f]{32}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR p_reason IS NULL OR p_reason NOT IN ('observation_conflict','provider_retry','linked_unresolved','clock_skew','chain_mismatch','voided_purchase','due_refresh') THEN
    RETURN false;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM google_play_account_refs WHERE ref=p_account_binding AND auth_user_id=p_auth_user_id) THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||p_token_fingerprint,0));
  IF EXISTS(SELECT 1 FROM google_play_retired_tokens WHERE token_fingerprint=p_token_fingerprint) THEN RETURN false; END IF;
  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding
      OR existing.environment<>'Production' OR existing.terminal_at IS NOT NULL OR existing.superseded_by IS NOT NULL THEN
      RETURN false;
    END IF;
    stored_token=existing.encrypted_token;
  ELSE
    stored_token=p_encrypted_token;
  END IF;
  INSERT INTO google_play_reconcile_queue(token_fingerprint,auth_user_id,account_binding,encrypted_token,reason)
    VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,stored_token,p_reason)
  ON CONFLICT(token_fingerprint) DO UPDATE SET
    reason=excluded.reason,encrypted_token=excluded.encrypted_token,
    enqueue_version=google_play_reconcile_queue.enqueue_version+1,updated_at=clock_timestamp(),
    -- A new verified signal reopens dead-lettered work as a fresh episode.
    -- Otherwise a renewal or refund after a long provider outage is accepted
    -- (and acknowledged to Pub/Sub) but never processed.
    attempts=CASE WHEN google_play_reconcile_queue.dead_lettered_at IS NULL THEN google_play_reconcile_queue.attempts ELSE 0 END,
    created_at=CASE WHEN google_play_reconcile_queue.dead_lettered_at IS NULL THEN google_play_reconcile_queue.created_at ELSE clock_timestamp() END,
    dead_lettered_at=NULL,
    next_attempt_at=CASE WHEN google_play_reconcile_queue.dead_lettered_at IS NULL
      THEN LEAST(google_play_reconcile_queue.next_attempt_at,excluded.next_attempt_at) ELSE excluded.next_attempt_at END
  WHERE google_play_reconcile_queue.auth_user_id=excluded.auth_user_id
    AND google_play_reconcile_queue.account_binding=excluded.account_binding;
  GET DIAGNOSTICS affected=ROW_COUNT;
  RETURN affected=1;
END
$pack1$;

-- Claim one due row atomically. Separate workers cannot claim the same row
-- before its lease expires; a crashed worker leaves durable work behind.
-- No grant changes or external provider calls are performed in this function.
CREATE OR REPLACE FUNCTION pack1_claim_google_play_reconciliation(p_lease_id uuid)
RETURNS TABLE(token_fingerprint text,auth_user_id uuid,account_binding text,
  encrypted_token text,enqueue_version text)
LANGUAGE sql VOLATILE AS $pack1$
  WITH due AS (
    SELECT q.token_fingerprint FROM google_play_reconcile_queue q
    WHERE p_lease_id IS NOT NULL AND q.dead_lettered_at IS NULL AND q.next_attempt_at<=clock_timestamp()
      AND (q.lease_until IS NULL OR q.lease_until<=clock_timestamp())
    ORDER BY q.next_attempt_at,q.token_fingerprint
    LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE google_play_reconcile_queue q SET
    lease_id=p_lease_id,lease_until=clock_timestamp()+interval '5 minutes',
    attempts=LEAST(q.attempts::bigint+1,2147483647)::integer,updated_at=clock_timestamp()
  FROM due WHERE q.token_fingerprint=due.token_fingerprint
  RETURNING q.token_fingerprint,q.auth_user_id,q.account_binding,
    q.encrypted_token,q.enqueue_version::text
$pack1$;

-- Fence completion by both lease and enqueue version. An old worker cannot
-- delete a newer request or release another worker's lease. A concurrent enqueue
-- survives successful completion and is eligible for a fresh read.
CREATE OR REPLACE FUNCTION pack1_finish_google_play_reconciliation(
  p_token_fingerprint text,p_lease_id uuid,p_enqueue_version bigint,p_result text)
RETURNS text LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_reconcile_queue%ROWTYPE;
  finished_at timestamptz;
BEGIN
  IF p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_lease_id IS NULL OR p_enqueue_version IS NULL OR p_enqueue_version<=0
    OR p_result IS NULL OR p_result NOT IN
      ('complete','retry_required','provider_failure','decrypt_failure','apply_refused','internal_failure') THEN
    RETURN 'invalid';
  END IF;
  SELECT * INTO existing FROM google_play_reconcile_queue q
    WHERE q.token_fingerprint=p_token_fingerprint FOR UPDATE;
  finished_at=clock_timestamp();
  IF NOT FOUND OR existing.lease_id IS DISTINCT FROM p_lease_id
    OR existing.lease_until IS NULL OR existing.lease_until<=finished_at THEN
    RETURN 'lease_lost';
  END IF;
  IF existing.enqueue_version<>p_enqueue_version THEN
    UPDATE google_play_reconcile_queue SET lease_id=NULL,lease_until=NULL,
      next_attempt_at=finished_at,updated_at=finished_at
      WHERE token_fingerprint=p_token_fingerprint;
    RETURN 'newer_request';
  END IF;
  IF p_result='complete' THEN
    DELETE FROM google_play_reconcile_queue WHERE token_fingerprint=p_token_fingerprint;
    RETURN 'completed';
  END IF;
  -- Keep unresolved work visible, but do not let permanently broken tokens
  -- consume all renewal capacity. A later successful independently verified
  -- apply clears this inert record; operators can explicitly reopen a case.
  IF existing.attempts>=20 OR existing.created_at<finished_at-interval '24 hours' THEN
    UPDATE google_play_reconcile_queue SET lease_id=NULL,lease_until=NULL,
      last_result=p_result,updated_at=finished_at,dead_lettered_at=finished_at
      WHERE token_fingerprint=p_token_fingerprint;
    RETURN 'dead_lettered';
  END IF;
  -- Back off from 15 seconds to a maximum of 15 minutes.
  UPDATE google_play_reconcile_queue SET lease_id=NULL,lease_until=NULL,
    last_result=p_result,updated_at=finished_at,
    next_attempt_at=finished_at+make_interval(secs=>LEAST(900,15*(2^LEAST(GREATEST(existing.attempts-1,0),6)))::double precision)
    WHERE token_fingerprint=p_token_fingerprint;
  RETURN 'rescheduled';
END
$pack1$;

-- The expected version is a per-token compare-and-set precondition, not a
-- provider event ordinal. Conflicting reads must fetch fresh provider state.
-- The audit sequence is allocated only after successful CAS and confirmation.
-- Lock the account (shared with deletion), then both token keys in a stable order.
-- The token locks serialize FIRST claims even when no row exists yet.
CREATE OR REPLACE FUNCTION pack1_apply_google_play_subscription_state(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_linked_token_fingerprint text,p_environment text,
  p_status text,p_starts_at timestamptz,p_expires_at timestamptz,
  p_auto_renew_enabled boolean,p_acknowledged boolean,
  p_expected_version bigint,p_observed_at timestamptz,p_confirmed boolean)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  predecessor google_play_subscription_entitlements%ROWTYPE;
  grant_active boolean;
  completed_purchase boolean;
  lock_key text;
  current_time_at_apply timestamptz;
  observation_id bigint;
BEGIN
  -- License-test grants need a separate, explicitly reviewed isolation policy.
  IF p_environment IS DISTINCT FROM 'Production' THEN
    RETURN QUERY SELECT false,'test_not_enabled'::text; RETURN;
  END IF;
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^pa01[0-9a-f]{32}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_encrypted_token IS NULL OR length(p_encrypted_token) NOT BETWEEN 32 AND 8192
    OR (p_linked_token_fingerprint IS NOT NULL AND
      (p_linked_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_linked_token_fingerprint=p_token_fingerprint))
    OR p_expected_version IS NULL OR p_expected_version<0 OR p_observed_at IS NULL OR p_confirmed IS NULL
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

  IF EXISTS(SELECT 1 FROM google_play_retired_refs WHERE account_ref=p_account_binding)
    OR EXISTS(SELECT 1 FROM google_play_retired_tokens WHERE token_fingerprint=p_token_fingerprint
      OR token_fingerprint=p_linked_token_fingerprint) THEN
    RETURN QUERY SELECT false,'retired_purchase'::text; RETURN;
  END IF;
  IF EXISTS(SELECT 1 FROM google_play_reconcile_queue WHERE token_fingerprint=p_token_fingerprint
    AND (auth_user_id<>p_auth_user_id OR account_binding<>p_account_binding)) THEN
    RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
  END IF;
  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND THEN
    IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>p_environment THEN
      RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
    END IF;
    IF existing.superseded_by IS NOT NULL THEN
      RETURN QUERY SELECT false,'superseded'::text; RETURN;
    END IF;
    IF existing.apply_version<>p_expected_version THEN
      RETURN QUERY SELECT false,'conflict'::text; RETURN;
    END IF;
    IF existing.terminal_at IS NOT NULL AND existing.status IS DISTINCT FROM p_status THEN
      RETURN QUERY SELECT false,'terminal'::text; RETURN;
    END IF;
    IF existing.linked_token_fingerprint IS DISTINCT FROM p_linked_token_fingerprint THEN
      RETURN QUERY SELECT false,'chain_mismatch'::text; RETURN;
    END IF;
  ELSIF p_expected_version<>0 THEN
    RETURN QUERY SELECT false,'conflict'::text; RETURN;
  END IF;

  IF NOT p_confirmed AND (existing.token_fingerprint IS NULL OR existing.status IS DISTINCT FROM p_status
    OR existing.starts_at IS DISTINCT FROM p_starts_at OR existing.expires_at IS DISTINCT FROM p_expires_at) THEN
    RETURN QUERY SELECT false,'confirmation_required'::text; RETURN;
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
  observation_id=nextval('pack1_google_play_observation_seq');

  INSERT INTO google_play_subscription_entitlements(token_fingerprint,auth_user_id,account_binding,
    encrypted_token,linked_token_fingerprint,environment,status,starts_at,expires_at,auto_renew_enabled,
    acknowledged,apply_version,last_observation_id,confirmed_at,terminal_at,observed_at,updated_at)
  VALUES(p_token_fingerprint,p_auth_user_id,p_account_binding,p_encrypted_token,p_linked_token_fingerprint,
    p_environment,p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,p_acknowledged,
    p_expected_version+1,observation_id,current_time_at_apply,
    CASE WHEN p_status IN ('expired','pending_canceled') THEN current_time_at_apply END,p_observed_at,current_time_at_apply)
  ON CONFLICT(token_fingerprint) DO UPDATE SET encrypted_token=excluded.encrypted_token,
    status=excluded.status,review_code=NULL,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
    auto_renew_enabled=excluded.auto_renew_enabled,
    acknowledged=google_play_subscription_entitlements.acknowledged OR excluded.acknowledged,
    recovery_binding_pending=google_play_subscription_entitlements.recovery_binding_pending AND NOT excluded.acknowledged,
    ack_review_at=CASE WHEN excluded.acknowledged THEN NULL ELSE google_play_subscription_entitlements.ack_review_at END,
    apply_version=excluded.apply_version,last_observation_id=excluded.last_observation_id,
    confirmed_at=CASE WHEN p_confirmed THEN excluded.confirmed_at ELSE google_play_subscription_entitlements.confirmed_at END,
    terminal_at=COALESCE(google_play_subscription_entitlements.terminal_at,excluded.terminal_at),
    observed_at=excluded.observed_at,updated_at=excluded.updated_at;

  IF p_linked_token_fingerprint IS NOT NULL AND completed_purchase THEN
    UPDATE google_play_subscription_entitlements SET superseded_by=p_token_fingerprint,
      apply_version=apply_version+1,terminal_at=COALESCE(terminal_at,current_time_at_apply),updated_at=current_time_at_apply
      WHERE token_fingerprint=p_linked_token_fingerprint AND superseded_by IS NULL;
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
  DELETE FROM google_play_reconcile_queue WHERE token_fingerprint=p_token_fingerprint AND auth_user_id=p_auth_user_id AND dead_lettered_at IS NOT NULL;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;

-- Deny-only path for a previously verified token when a provider-confirmed
-- non-entitling/unsupported response cannot be safely used for a normal apply.
-- Never create an entitlement row, grant access, replace a token, or mutate
-- ownership, acknowledgement, encryption or other-provider grants.
CREATE OR REPLACE FUNCTION pack1_deny_google_play_subscription_state(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_status text,p_review_code text,p_expected_version bigint,
  p_observed_at timestamptz,p_confirmed boolean)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  applied_at timestamptz;
BEGIN
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^pa01[0-9a-f]{32}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_expected_version IS NULL OR p_expected_version<=0 OR p_observed_at IS NULL
    OR p_status IS NULL OR p_status NOT IN ('pending','paused','on_hold','expired','pending_canceled','ineligible')
    OR p_review_code IS NULL OR p_review_code NOT IN ('PLAY_EXPIRED','PLAY_STATE','PLAY_PRODUCT','PLAY_METADATA','PLAY_TOKEN_UNQUERYABLE')
    OR ((p_review_code IN ('PLAY_EXPIRED','PLAY_TOKEN_UNQUERYABLE')) IS DISTINCT FROM (p_status='expired'))
    OR (p_review_code='PLAY_STATE' AND p_status<>'ineligible')
    OR (p_status='ineligible' AND p_review_code NOT IN ('PLAY_STATE','PLAY_PRODUCT')) THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF p_confirmed IS DISTINCT FROM true THEN
    RETURN QUERY SELECT false,'confirmation_required'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM google_play_account_refs WHERE ref=p_account_binding AND auth_user_id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||p_token_fingerprint,0));
  SELECT * INTO existing FROM google_play_subscription_entitlements WHERE token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT false,'conflict'::text; RETURN; END IF;
  IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding OR existing.environment<>'Production' THEN
    RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
  END IF;
  IF existing.superseded_by IS NOT NULL THEN RETURN QUERY SELECT false,'superseded'::text; RETURN; END IF;
  IF existing.apply_version<>p_expected_version THEN RETURN QUERY SELECT false,'conflict'::text; RETURN; END IF;
  IF existing.terminal_at IS NOT NULL AND existing.status IS DISTINCT FROM p_status THEN RETURN QUERY SELECT false,'terminal'::text; RETURN; END IF;
  applied_at=clock_timestamp();
  UPDATE google_play_subscription_entitlements SET status=p_status,review_code=p_review_code,
    apply_version=apply_version+1,last_observation_id=nextval('pack1_google_play_observation_seq'),
    terminal_at=CASE WHEN p_status IN ('expired','pending_canceled') THEN COALESCE(terminal_at,applied_at) ELSE terminal_at END,
    confirmed_at=applied_at,observed_at=p_observed_at,updated_at=applied_at
    WHERE token_fingerprint=p_token_fingerprint;
  UPDATE entitlement_grants SET revoked_at=COALESCE(revoked_at,applied_at)
    WHERE auth_user_id=p_auth_user_id AND provider='google-play'
      AND provider_reference=p_token_fingerprint AND revoked_at IS NULL;
  DELETE FROM google_play_reconcile_queue WHERE token_fingerprint=p_token_fingerprint AND auth_user_id=p_auth_user_id AND dead_lettered_at IS NOT NULL;
  RETURN QUERY SELECT true,'applied'::text;
END
$pack1$;

-- An unacknowledged, durably granted subscription is itself durable work.
-- A targeted claim supports inline processing immediately after verification;
-- the untargeted path is the retry backstop. Never acknowledge a pending token.
CREATE OR REPLACE FUNCTION pack1_claim_google_play_ack(p_lease_id uuid,p_token_fingerprint text)
RETURNS TABLE(token_fingerprint text,auth_user_id uuid,account_binding text,encrypted_token text)
LANGUAGE sql VOLATILE AS $pack1$
  WITH due AS (
    SELECT e.token_fingerprint FROM google_play_subscription_entitlements e
    WHERE p_lease_id IS NOT NULL
      AND (p_token_fingerprint IS NULL OR e.token_fingerprint=p_token_fingerprint)
      AND e.environment='Production' AND NOT e.acknowledged
      AND e.superseded_by IS NULL AND e.terminal_at IS NULL AND e.review_code IS NULL AND e.ack_review_at IS NULL
      AND e.status IN ('active','grace_period','canceled') AND e.expires_at>clock_timestamp()
      AND e.ack_next_attempt_at<=clock_timestamp()
      AND (e.ack_lease_until IS NULL OR e.ack_lease_until<=clock_timestamp())
    ORDER BY e.ack_next_attempt_at,e.token_fingerprint LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE google_play_subscription_entitlements e SET
    ack_lease_id=p_lease_id,ack_lease_until=clock_timestamp()+interval '5 minutes',
    ack_attempts=LEAST(e.ack_attempts::bigint+1,2147483647)::integer
  FROM due WHERE e.token_fingerprint=due.token_fingerprint
  RETURNING e.token_fingerprint,e.auth_user_id,e.account_binding,e.encrypted_token
$pack1$;

-- The worker calls this immediately before a provider mutation. Require the
-- exact version just observed and durably applied, a current lease, a live
-- account, and both current provider-scoped grants. The account deletion
-- lock serializes this check against deletion start. A remote POST already
-- in flight cannot be made atomic with a local database transaction.
CREATE OR REPLACE FUNCTION pack1_check_google_play_ack(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_lease_id uuid,p_expected_version bigint)
RETURNS text LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  checked_at timestamptz;
BEGIN
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_token_fingerprint IS NULL
    OR p_lease_id IS NULL OR p_expected_version IS NULL OR p_expected_version<=0 THEN
    RETURN 'not_eligible';
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links WHERE auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" WHERE id=p_auth_user_id) THEN
    RETURN 'not_eligible';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||p_token_fingerprint,0));
  SELECT * INTO existing FROM google_play_subscription_entitlements e
    WHERE e.token_fingerprint=p_token_fingerprint FOR UPDATE;
  checked_at=clock_timestamp();
  IF NOT FOUND OR existing.ack_lease_id IS DISTINCT FROM p_lease_id
    OR existing.ack_lease_until IS NULL OR existing.ack_lease_until<=checked_at THEN
    RETURN 'lease_lost';
  END IF;
  IF existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding
    OR existing.environment<>'Production' OR existing.superseded_by IS NOT NULL
    OR existing.terminal_at IS NOT NULL OR existing.review_code IS NOT NULL OR existing.ack_review_at IS NOT NULL
    OR existing.status NOT IN ('active','grace_period','canceled')
    OR existing.expires_at IS NULL OR existing.expires_at<=checked_at THEN
    RETURN 'not_eligible';
  END IF;
  IF existing.acknowledged THEN RETURN 'acknowledged'; END IF;
  IF existing.apply_version<>p_expected_version THEN RETURN 'conflict'; END IF;
  IF (SELECT count(DISTINCT capability) FROM entitlement_grants
      WHERE auth_user_id=p_auth_user_id AND provider='google-play'
        AND provider_reference=p_token_fingerprint AND revoked_at IS NULL
        AND expires_at>checked_at AND capability IN ('unlimited_cube_practice','custom_corpus'))<>2 THEN
    RETURN 'not_eligible';
  END IF;
  RETURN CASE WHEN existing.recovery_binding_pending THEN 'ready_resubscription' ELSE 'ready' END;
END
$pack1$;

-- A successful acknowledgement is a monotonic fact, not a grant. It cannot
-- create access, revive a subscription or recreate a deleted account. Only
-- the worker owning the current lease can record completion or reschedule.
CREATE OR REPLACE FUNCTION pack1_finish_google_play_ack(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,p_lease_id uuid,p_result text)
RETURNS text LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  finished_at timestamptz;
BEGIN
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_token_fingerprint IS NULL
    OR p_lease_id IS NULL OR p_result IS NULL OR p_result NOT IN
      ('acknowledged','retry_required','provider_failure','decrypt_failure','not_eligible','internal_failure') THEN
    RETURN 'invalid';
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id) THEN RETURN 'lease_lost'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||p_token_fingerprint,0));
  SELECT * INTO existing FROM google_play_subscription_entitlements e
    WHERE e.token_fingerprint=p_token_fingerprint FOR UPDATE;
  finished_at=clock_timestamp();
  IF NOT FOUND OR existing.auth_user_id<>p_auth_user_id OR existing.account_binding<>p_account_binding
    OR existing.environment<>'Production' OR existing.ack_lease_id IS DISTINCT FROM p_lease_id
    OR existing.ack_lease_until IS NULL OR existing.ack_lease_until<=finished_at THEN
    RETURN 'lease_lost';
  END IF;
  IF (p_result='acknowledged' OR existing.acknowledged) AND NOT existing.recovery_binding_pending THEN
    UPDATE google_play_subscription_entitlements SET acknowledged=true,
      ack_lease_id=NULL,ack_lease_until=NULL,ack_last_result='acknowledged',ack_review_at=NULL,
      apply_version=apply_version+CASE WHEN acknowledged THEN 0 ELSE 1 END
      WHERE token_fingerprint=p_token_fingerprint;
    RETURN 'completed';
  END IF;
  -- A recovered purchase with no direct identifier must not loop forever.
  -- Ordinary acknowledgements keep retrying (backing off to 15 minutes) for
  -- most of Google's three-day window, which starts when the purchase is
  -- granted (startTime), not when a pending row was first seen. Never
  -- synthesize proof of acknowledgement; keep unresolved rows visible.
  IF (existing.recovery_binding_pending AND existing.ack_attempts>=20)
    OR COALESCE(existing.starts_at,existing.created_at)<finished_at-interval '60 hours' THEN
    UPDATE google_play_subscription_entitlements SET ack_lease_id=NULL,ack_lease_until=NULL,
      ack_review_at=finished_at,ack_last_result=CASE WHEN p_result='acknowledged' THEN 'retry_required' ELSE p_result END
      WHERE token_fingerprint=p_token_fingerprint;
    RETURN 'dead_lettered';
  END IF;
  -- Short retry delays; scheduler and age alerts remain mandatory.
  UPDATE google_play_subscription_entitlements SET ack_lease_id=NULL,ack_lease_until=NULL,
    ack_last_result=CASE WHEN p_result='acknowledged' THEN 'retry_required' ELSE p_result END,
    ack_next_attempt_at=finished_at+make_interval(secs=>LEAST(900,5*(2^LEAST(GREATEST(existing.ack_attempts-1,0),8)))::double precision)
    WHERE token_fingerprint=p_token_fingerprint;
  RETURN 'rescheduled';
END
$pack1$;

-- The deletion operation must already be durable. Use its shared identity
-- lock, retire known references and tokens, then remove all Google Play
-- account data in ONE transaction. An interrupted call leaves either the
-- pre-cleanup data or the complete retirement record, never a gap. No remote
-- subscription cancellation is implied or performed.
CREATE OR REPLACE FUNCTION pack1_retire_google_play_account(p_auth_user_id uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  retired timestamptz;
  ref_purge timestamptz;
  lock_key text;
BEGIN
  IF p_auth_user_id IS NULL OR pack1_identity_attachment_allowed(p_auth_user_id) THEN RETURN false; END IF;
  -- The attachment helper holds the account lock. Acquire token locks in
  -- the same order as apply/queue so a concurrent claim cannot cross deletion.
  FOR lock_key IN
    SELECT token_fingerprint FROM google_play_subscription_entitlements WHERE auth_user_id=p_auth_user_id
    UNION
    SELECT token_fingerprint FROM google_play_reconcile_queue WHERE auth_user_id=p_auth_user_id
    ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;
  retired=clock_timestamp();
  SELECT GREATEST(retired,COALESCE(MAX(expires_at),retired))+interval '60 days' INTO ref_purge
    FROM google_play_subscription_entitlements WHERE auth_user_id=p_auth_user_id;
  INSERT INTO google_play_retired_refs(account_ref,retired_at,purge_after)
    SELECT ref,retired,ref_purge FROM google_play_account_refs WHERE auth_user_id=p_auth_user_id
    ON CONFLICT(account_ref) DO UPDATE SET purge_after=GREATEST(google_play_retired_refs.purge_after,excluded.purge_after);
  INSERT INTO google_play_retired_tokens(token_fingerprint,retired_at,purge_after)
    SELECT token_fingerprint,retired,GREATEST(retired,COALESCE(expires_at,retired))+interval '60 days'
      FROM google_play_subscription_entitlements WHERE auth_user_id=p_auth_user_id
    ON CONFLICT(token_fingerprint) DO UPDATE SET purge_after=GREATEST(google_play_retired_tokens.purge_after,excluded.purge_after);
  INSERT INTO google_play_retired_tokens(token_fingerprint,retired_at,purge_after)
    SELECT token_fingerprint,retired,retired+interval '60 days'
      FROM google_play_reconcile_queue WHERE auth_user_id=p_auth_user_id
    ON CONFLICT(token_fingerprint) DO NOTHING;
  DELETE FROM google_play_reconcile_queue WHERE auth_user_id=p_auth_user_id;
  DELETE FROM google_play_subscription_entitlements WHERE auth_user_id=p_auth_user_id;
  DELETE FROM google_play_account_refs WHERE auth_user_id=p_auth_user_id;
  DELETE FROM entitlement_grants WHERE auth_user_id=p_auth_user_id AND provider='google-play';
  RETURN true;
END
$pack1$;

-- A bounded, idempotent privacy maintenance operation; scheduler wiring is
-- required before launch. Never infer a right to claim from expired evidence.
CREATE OR REPLACE FUNCTION pack1_sweep_google_play_retired(p_limit integer DEFAULT 200)
RETURNS integer LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  refs_deleted integer;
  tokens_deleted integer;
  orders_deleted integer;
  bounded_limit integer=LEAST(500,GREATEST(1,COALESCE(p_limit,200)));
BEGIN
  DELETE FROM google_play_retired_refs WHERE account_ref IN (
    SELECT account_ref FROM google_play_retired_refs WHERE purge_after<=clock_timestamp()
      ORDER BY purge_after,account_ref LIMIT bounded_limit FOR UPDATE SKIP LOCKED
  );
  GET DIAGNOSTICS refs_deleted=ROW_COUNT;
  DELETE FROM google_play_retired_tokens WHERE token_fingerprint IN (
    SELECT token_fingerprint FROM google_play_retired_tokens WHERE purge_after<=clock_timestamp()
      ORDER BY purge_after,token_fingerprint LIMIT bounded_limit FOR UPDATE SKIP LOCKED
  );
  GET DIAGNOSTICS tokens_deleted=ROW_COUNT;
  DELETE FROM google_play_voided_orders WHERE order_fingerprint IN (
    SELECT order_fingerprint FROM google_play_voided_orders WHERE first_seen_at<=clock_timestamp()-interval '35 days'
      ORDER BY first_seen_at,order_fingerprint LIMIT bounded_limit FOR UPDATE SKIP LOCKED
  );
  GET DIAGNOSTICS orders_deleted=ROW_COUNT;
  RETURN refs_deleted+tokens_deleted+orders_deleted;
END
$pack1$;

-- Resolve historical ownership for a server-read, unacknowledged Play Store
-- resubscription. A historical token is only a lookup key for a locally
-- recorded, confirmed expired purchase; do not query Google with that token.
-- When both historical fields are supplied, both must prove the same owner.
-- This function is evidence resolution only: it grants no entitlements,
-- creates no purchase binding, and authorizes no provider mutation.
CREATE OR REPLACE FUNCTION pack1_resolve_google_play_resubscription(
  p_expired_ref text,p_expired_token_fingerprint text,p_current_token_fingerprint text DEFAULT NULL)
RETURNS TABLE(auth_user_id uuid,account_binding text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  owner_id uuid;
  binding text;
BEGIN
  IF (p_expired_ref IS NULL AND p_expired_token_fingerprint IS NULL)
    OR (p_expired_ref IS NOT NULL AND p_expired_ref !~ '^pa01[0-9a-f]{32}$')
    OR (p_expired_token_fingerprint IS NOT NULL AND p_expired_token_fingerprint !~ '^[0-9a-f]{64}$') THEN
    RETURN;
  END IF;
  IF p_expired_ref IS NOT NULL THEN
    SELECT r.auth_user_id INTO owner_id FROM google_play_account_refs r WHERE r.ref=p_expired_ref;
  ELSE
    SELECT e.auth_user_id INTO owner_id FROM google_play_subscription_entitlements e
      WHERE e.token_fingerprint=p_expired_token_fingerprint;
  END IF;
  IF owner_id IS NULL OR NOT pack1_identity_attachment_allowed(owner_id)
    OR NOT EXISTS(SELECT 1 FROM account_links a WHERE a.auth_user_id=owner_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" u WHERE u.id=owner_id) THEN RETURN; END IF;
  -- Match the lock order used by subscription apply and account retirement.
  IF p_expired_token_fingerprint IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||p_expired_token_fingerprint,0));
  END IF;
  SELECT r.ref INTO binding FROM google_play_account_refs r WHERE r.auth_user_id=owner_id;
  IF binding IS NULL OR (p_expired_ref IS NOT NULL AND binding<>p_expired_ref)
    OR EXISTS(SELECT 1 FROM google_play_retired_refs r WHERE r.account_ref=binding) THEN RETURN; END IF;
  IF p_expired_token_fingerprint IS NOT NULL THEN
    IF EXISTS(SELECT 1 FROM google_play_retired_tokens r WHERE r.token_fingerprint=p_expired_token_fingerprint)
      OR NOT EXISTS(SELECT 1 FROM google_play_subscription_entitlements e
        WHERE e.token_fingerprint=p_expired_token_fingerprint AND e.auth_user_id=owner_id
          AND e.account_binding=binding AND e.environment='Production' AND e.status='expired'
          AND e.terminal_at IS NOT NULL
          AND (e.superseded_by IS NULL OR e.superseded_by=p_current_token_fingerprint)) THEN RETURN; END IF;
  END IF;
  RETURN QUERY SELECT owner_id,binding;
END
$pack1$;

-- Historical account evidence is only trusted after two matching server reads.
-- Recheck it atomically with the existing apply CAS under the account lock and
-- all relevant token locks. Never attach an acknowledged unbound purchase.
CREATE OR REPLACE FUNCTION pack1_apply_google_play_resubscription(
  p_auth_user_id uuid,p_account_binding text,p_token_fingerprint text,
  p_encrypted_token text,p_linked_token_fingerprint text,p_status text,
  p_starts_at timestamptz,p_expires_at timestamptz,p_auto_renew_enabled boolean,
  p_expected_version bigint,p_observed_at timestamptz,
  p_expired_ref text,p_expired_token_fingerprint text)
RETURNS TABLE(applied boolean,outcome text)
LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  lock_key text;
  existing google_play_subscription_entitlements%ROWTYPE;
  result record;
BEGIN
  IF p_auth_user_id IS NULL OR p_account_binding IS NULL OR p_account_binding !~ '^pa01[0-9a-f]{32}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$'
    OR (p_expired_ref IS NULL AND p_expired_token_fingerprint IS NULL)
    OR (p_expired_ref IS NOT NULL AND p_expired_ref<>p_account_binding)
    OR (p_expired_token_fingerprint IS NOT NULL AND
      (p_expired_token_fingerprint !~ '^[0-9a-f]{64}$' OR p_expired_token_fingerprint=p_token_fingerprint))
    OR p_status IS NULL OR p_status NOT IN ('active','grace_period','canceled')
    OR p_expires_at IS NULL OR p_expires_at<=clock_timestamp() THEN
    RETURN QUERY SELECT false,'invalid'::text; RETURN;
  END IF;
  IF NOT pack1_identity_attachment_allowed(p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM account_links a WHERE a.auth_user_id=p_auth_user_id)
    OR NOT EXISTS(SELECT 1 FROM neon_auth."user" u WHERE u.id=p_auth_user_id) THEN
    RETURN QUERY SELECT false,'account_unavailable'::text; RETURN;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM google_play_account_refs r WHERE r.ref=p_account_binding AND r.auth_user_id=p_auth_user_id)
    OR EXISTS(SELECT 1 FROM google_play_retired_refs r WHERE r.account_ref=p_account_binding) THEN
    RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
  END IF;
  FOR lock_key IN
    SELECT DISTINCT fingerprint FROM unnest(ARRAY[p_token_fingerprint,p_linked_token_fingerprint,p_expired_token_fingerprint]) AS u(fingerprint)
      WHERE fingerprint IS NOT NULL ORDER BY fingerprint
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||lock_key,0));
  END LOOP;
  IF p_expired_token_fingerprint IS NOT NULL AND (
    EXISTS(SELECT 1 FROM google_play_retired_tokens r WHERE r.token_fingerprint=p_expired_token_fingerprint)
    OR NOT EXISTS(SELECT 1 FROM google_play_subscription_entitlements e
      WHERE e.token_fingerprint=p_expired_token_fingerprint AND e.auth_user_id=p_auth_user_id
        AND e.account_binding=p_account_binding AND e.environment='Production'
        AND e.status='expired' AND e.terminal_at IS NOT NULL
        AND (e.superseded_by IS NULL OR e.superseded_by=p_token_fingerprint))) THEN
    RETURN QUERY SELECT false,'account_mismatch'::text; RETURN;
  END IF;
  SELECT * INTO existing FROM google_play_subscription_entitlements e WHERE e.token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF FOUND AND (existing.acknowledged OR NOT existing.recovery_binding_pending) THEN
    -- A direct binding or acknowledgement has already been applied. Never
    -- overwrite it with an older historical-only snapshot.
    RETURN QUERY SELECT false,'conflict'::text; RETURN;
  END IF;
  SELECT * INTO result FROM pack1_apply_google_play_subscription_state(
    p_auth_user_id,p_account_binding,p_token_fingerprint,p_encrypted_token,p_linked_token_fingerprint,
    'Production',p_status,p_starts_at,p_expires_at,p_auto_renew_enabled,false,
    p_expected_version,p_observed_at,true);
  IF result.applied THEN
    UPDATE google_play_subscription_entitlements SET recovery_binding_pending=true
      WHERE token_fingerprint=p_token_fingerprint;
  END IF;
  RETURN QUERY SELECT result.applied,result.outcome;
END
$pack1$;

-- Only an existing production token may be discovered this way. The queue
-- function rechecks the account deletion guard and ownership under locks.
CREATE OR REPLACE FUNCTION pack1_queue_known_google_play_refresh(p_token_fingerprint text)
RETURNS boolean LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
BEGIN
  SELECT * INTO existing FROM google_play_subscription_entitlements e WHERE e.token_fingerprint=p_token_fingerprint;
  IF NOT FOUND OR existing.environment<>'Production' OR existing.terminal_at IS NOT NULL
    OR existing.superseded_by IS NOT NULL THEN RETURN false; END IF;
  RETURN pack1_queue_google_play_reconciliation(existing.auth_user_id,existing.account_binding,
    existing.token_fingerprint,existing.encrypted_token,'due_refresh');
END
$pack1$;

-- Atomic discovery/dedup/enqueue. A voided order is a signal for a fresh v2
-- read, never proof that the current subscription entitlement was revoked.
-- Unrelated in-app purchases and unknown/retired tokens are ignored.
CREATE OR REPLACE FUNCTION pack1_record_google_play_voided_order(p_order_fingerprint text,p_token_fingerprint text)
RETURNS text LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  existing google_play_subscription_entitlements%ROWTYPE;
  owner_id uuid;
  other_token text;
  inserted integer;
BEGIN
  IF p_order_fingerprint IS NULL OR p_order_fingerprint !~ '^[0-9a-f]{64}$'
    OR p_token_fingerprint IS NULL OR p_token_fingerprint !~ '^[0-9a-f]{64}$' THEN RETURN 'invalid'; END IF;
  SELECT e.auth_user_id INTO owner_id FROM google_play_subscription_entitlements e WHERE e.token_fingerprint=p_token_fingerprint;
  IF NOT FOUND OR NOT pack1_identity_attachment_allowed(owner_id) THEN RETURN 'ignored'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('packone:google-play:'||p_token_fingerprint,0));
  SELECT * INTO existing FROM google_play_subscription_entitlements e WHERE e.token_fingerprint=p_token_fingerprint FOR UPDATE;
  IF NOT FOUND OR existing.auth_user_id<>owner_id OR existing.environment<>'Production'
    OR existing.terminal_at IS NOT NULL OR existing.superseded_by IS NOT NULL THEN RETURN 'ignored'; END IF;
  INSERT INTO google_play_voided_orders(order_fingerprint,token_fingerprint)
    VALUES(p_order_fingerprint,p_token_fingerprint) ON CONFLICT(order_fingerprint) DO NOTHING;
  GET DIAGNOSTICS inserted=ROW_COUNT;
  IF inserted=0 THEN
    SELECT o.token_fingerprint INTO other_token FROM google_play_voided_orders o WHERE o.order_fingerprint=p_order_fingerprint;
    RETURN CASE WHEN other_token=p_token_fingerprint THEN 'duplicate' ELSE 'order_conflict' END;
  END IF;
  IF NOT pack1_queue_google_play_reconciliation(owner_id,existing.account_binding,
      p_token_fingerprint,existing.encrypted_token,'voided_purchase') THEN
    DELETE FROM google_play_voided_orders WHERE order_fingerprint=p_order_fingerprint;
    RETURN 'ignored';
  END IF;
  RETURN 'queued';
END
$pack1$;

CREATE OR REPLACE FUNCTION pack1_claim_google_play_voided_scan(p_lease_id uuid)
RETURNS TABLE(last_complete_ms text) LANGUAGE sql VOLATILE AS $pack1$
  UPDATE google_play_voided_cursor c SET lease_id=p_lease_id,
    lease_until=clock_timestamp()+interval '5 minutes'
  WHERE c.singleton AND p_lease_id IS NOT NULL
    AND (c.lease_until IS NULL OR c.lease_until<=clock_timestamp())
  RETURNING c.last_complete_ms::text
$pack1$;

-- A failed, incomplete, or expired scan cannot advance the watermark.
-- Never use voidedTimeMillis as the cursor: Google's time filter is based
-- on when its system saw the void. A null end releases the lease for retry.
CREATE OR REPLACE FUNCTION pack1_finish_google_play_voided_scan(p_lease_id uuid,p_end_ms bigint)
RETURNS boolean LANGUAGE plpgsql VOLATILE AS $pack1$
DECLARE
  affected integer;
BEGIN
  IF p_lease_id IS NULL OR (p_end_ms IS NOT NULL AND
    (p_end_ms<0 OR p_end_ms>floor(extract(epoch from clock_timestamp())*1000)::bigint)) THEN RETURN false; END IF;
  UPDATE google_play_voided_cursor c SET lease_id=NULL,lease_until=NULL,
    last_complete_ms=COALESCE(p_end_ms,c.last_complete_ms)
  WHERE c.singleton AND c.lease_id=p_lease_id AND c.lease_until>clock_timestamp()
    AND (p_end_ms IS NULL OR c.last_complete_ms IS NULL OR p_end_ms>=c.last_complete_ms);
  GET DIAGNOSTICS affected=ROW_COUNT;
  RETURN affected=1;
END
$pack1$;

-- Match the existing private receipt functions. All calls use the server DB role.
REVOKE ALL ON google_play_account_refs,google_play_retired_refs,google_play_retired_tokens,google_play_subscription_entitlements,google_play_reconcile_queue,google_play_voided_orders,google_play_voided_cursor FROM PUBLIC;
REVOKE ALL ON SEQUENCE pack1_google_play_observation_seq FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_issue_google_play_account_ref(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_queue_google_play_reconciliation(uuid,text,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_claim_google_play_reconciliation(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_finish_google_play_reconciliation(text,uuid,bigint,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_apply_google_play_subscription_state(uuid,text,text,text,text,text,text,timestamptz,timestamptz,boolean,boolean,bigint,timestamptz,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_deny_google_play_subscription_state(uuid,text,text,text,text,bigint,timestamptz,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_claim_google_play_ack(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_check_google_play_ack(uuid,text,text,uuid,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_finish_google_play_ack(uuid,text,text,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_retire_google_play_account(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_sweep_google_play_retired(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_resolve_google_play_resubscription(text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_apply_google_play_resubscription(uuid,text,text,text,text,text,timestamptz,timestamptz,boolean,bigint,timestamptz,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_queue_known_google_play_refresh(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_record_google_play_voided_order(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_claim_google_play_voided_scan(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION pack1_finish_google_play_voided_scan(uuid,bigint) FROM PUBLIC;
