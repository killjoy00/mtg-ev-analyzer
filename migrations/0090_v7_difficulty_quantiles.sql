-- Issue #1863. Prepare v7 difficulty ratings for an approved candidate without
-- rewriting its payloads, scores, schedules, sessions or existing ratings.
-- gameplay-risk-v1 (owner decisions, 2026-12-04): four buckets from J's stored
-- probabilities and Map B grades only (no rebuild):
--   Hard    the highest predicted risk of a Pack One score below 50 (per format,
--           above the hard quantile of the eligible inventory); a pack with no
--           card below 50, or a forgiving near-tie, is never Hard;
--   Easy    otherwise, trophy findability above the easy quantile;
--   Medium  otherwise; Split when at least two credible choices earn 75+,
--           Normal when not.
-- Ratings encode the bucket: Easy 0-49, Medium Split 50-64, Medium Normal 65-79,
-- Hard 80-100, so the stored band (easy/medium/hard) is unchanged and the run
-- picker reads Split or Normal from the rating. The forecast and its fixed
-- coefficients are recorded with each format's cuts and never change.
-- Stage calls pack1_prepare_v7_difficulty per set once its Premier and Traditional
-- rows are present. The same call backfills an already-staged candidate.
CREATE TABLE IF NOT EXISTS draft_run_v7_difficulty_cuts (
  set_id text PRIMARY KEY,
  difficulty_version text NOT NULL CHECK (difficulty_version='gameplay-risk-v1'),
  policy jsonb NOT NULL,
  hard_risk double precision NOT NULL CHECK (hard_risk BETWEEN 0 AND 1),
  easy_findability double precision NOT NULL CHECK (easy_findability BETWEEN 0.12 AND 1),
  eligible integer NOT NULL CHECK (eligible>0)
);

CREATE OR REPLACE FUNCTION pack1_protect_v7_difficulty_cuts()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Record a new difficulty version to change difficulty cuts';
END;
$$;
CREATE OR REPLACE TRIGGER draft_run_v7_difficulty_cuts_immutable
BEFORE UPDATE OR DELETE ON draft_run_v7_difficulty_cuts
FOR EACH ROW EXECUTE FUNCTION pack1_protect_v7_difficulty_cuts();

-- Features of scripts/pool_aware_v7_difficulty_band_study.py pack_features, from
-- the stored payload: grades are the server's Map B awards (trophy 100).
CREATE OR REPLACE FUNCTION pack1_v7_gameplay_features(p jsonb,p_set text,policy jsonb,
  OUT expected double precision,OUT findability double precision,OUT downside double precision,
  OUT top_downside double precision,OUT good_choices integer,OUT near_tie boolean)
LANGUAGE sql IMMUTABLE STRICT AS $$
  WITH c AS (
    SELECT (e->>'model_probability')::double precision v,(e->>'id')=(p->>'historical_pick_id') trophy
    FROM jsonb_array_elements(p->'candidates') e
  ), t AS (SELECT sum(v) total,max(v) lead FROM c),
  k AS (SELECT (policy->'map_b_tau'->>CASE WHEN p_set='powered-cube' THEN 'powered-cube' ELSE 'regular' END)::double precision tau,
      (policy->>'credible_probability')::double precision cred,(policy->>'low_grade')::double precision low,
      (policy->>'split_grade')::double precision split,(policy->>'near_tie_grade')::double precision nt,
      (policy->>'near_tie_count')::int ntc,(policy->>'near_tie_mass')::double precision ntm),
  g AS (
    SELECT c.v,c.v/t.total pn,c.trophy,
      CASE WHEN c.trophy THEN 100 ELSE floor(95*power(least(1,c.v/t.lead),1/k.tau)+0.5) END grade
    FROM c,t,k WHERE t.total>0 AND t.lead>0
  )
  SELECT sum(g.pn*g.grade)/100,max(g.v) FILTER (WHERE g.trophy),
    coalesce(sum(g.pn) FILTER (WHERE g.grade<k.low),0),coalesce(max(g.pn) FILTER (WHERE g.grade<k.low),0),
    (count(*) FILTER (WHERE g.grade>=k.split AND g.pn>=k.cred))::int,
    count(*) FILTER (WHERE g.grade>=k.nt AND g.pn>=k.cred)>=k.ntc
      AND coalesce(sum(g.pn) FILTER (WHERE g.grade>=k.nt AND g.pn>=k.cred),0)>=k.ntm
  FROM g,k GROUP BY k.low,k.split,k.nt,k.cred,k.ntc,k.ntm;
$$;

-- Predicted chance of a Pack One score below 50 (logistic, fixed coefficients
-- fitted once on every format with Daily history). No card below 50: no risk.
CREATE OR REPLACE FUNCTION pack1_v7_gameplay_risk(f record,policy jsonb)
RETURNS double precision LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE x double precision[]; m jsonb := policy->'forecast'; z double precision; i int;
BEGIN
  IF f.downside<=0 THEN RETURN 0; END IF;
  x := ARRAY[f.expected,f.findability,f.downside,f.top_downside,f.good_choices::double precision];
  z := (m->'weights'->>0)::double precision;
  FOR i IN 1..5 LOOP
    z := z+(m->'weights'->>i)::double precision*(x[i]-(m->'mean'->>(i-1))::double precision)/(m->'std'->>(i-1))::double precision;
  END LOOP;
  RETURN 1/(1+exp(-z));
END;
$$;

-- The recorded rating of a v7 puzzle: NULL until its format's cuts exist.
CREATE OR REPLACE FUNCTION pack1_v7_difficulty_rating(p jsonb,p_set text)
RETURNS smallint LANGUAGE plpgsql STABLE STRICT AS $$
DECLARE c draft_run_v7_difficulty_cuts%ROWTYPE; f record; risk double precision; scaled double precision;
BEGIN
  SELECT * INTO c FROM draft_run_v7_difficulty_cuts WHERE set_id=p_set;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO f FROM pack1_v7_gameplay_features(p,p_set,c.policy);
  IF f.findability IS NULL THEN RETURN NULL; END IF;
  risk := pack1_v7_gameplay_risk(f,c.policy);
  scaled := least(1,risk/greatest(c.hard_risk,1e-9));
  IF risk>c.hard_risk AND f.downside>0 AND NOT f.near_tie THEN
    RETURN (80+least(20,floor(20*(risk-c.hard_risk)/greatest(1-c.hard_risk,1e-9)+0.5)))::smallint;
  ELSIF f.findability>c.easy_findability THEN
    RETURN greatest(0,least(49,floor(49*(1-f.findability)/greatest(1-c.easy_findability,1e-9)+0.5)))::smallint;
  ELSIF f.good_choices>=2 THEN
    RETURN (50+least(14,floor(14*scaled+0.5)))::smallint;
  END IF;
  RETURN (65+least(14,floor(14*scaled+0.5)))::smallint;
END;
$$;

CREATE OR REPLACE FUNCTION pack1_prepare_v7_difficulty(p_set text,p_policy jsonb)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE changed integer;
BEGIN
  -- Serialize initial cut calculation and retries. A recorded version never
  -- changes, including when exclusions or a component change later.
  IF p_set IS NULL OR p_policy IS NULL OR p_policy->>'version'<>'gameplay-risk-v1'
    OR jsonb_array_length(p_policy->'forecast'->'weights')<>6 OR jsonb_array_length(p_policy->'forecast'->'mean')<>5
    OR jsonb_array_length(p_policy->'forecast'->'std')<>5
    OR NOT (0<(p_policy->>'easy_quantile')::float8 AND (p_policy->>'easy_quantile')::float8<1
      AND 0<(p_policy->>'hard_quantile')::float8 AND (p_policy->>'hard_quantile')::float8<1) THEN
    RAISE EXCEPTION 'Invalid v7 difficulty policy';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pack1_prepare_v7_difficulty'),hashtext(p_set));
  IF EXISTS (SELECT 1 FROM draft_run_v7_difficulty_cuts WHERE set_id=p_set AND policy<>p_policy) THEN
    RAISE EXCEPTION 'Policy differs from the recorded difficulty version';
  END IF;

  INSERT INTO draft_run_v7_difficulty_cuts(set_id,difficulty_version,policy,hard_risk,easy_findability,eligible)
  SELECT p_set,'gameplay-risk-v1',p_policy,
    percentile_disc((p_policy->>'hard_quantile')::float8) WITHIN GROUP (ORDER BY pack1_v7_gameplay_risk(f,p_policy)),
    percentile_disc((p_policy->>'easy_quantile')::float8) WITHIN GROUP (ORDER BY f.findability),count(*)
  FROM draft_run_verified_puzzles p
  CROSS JOIN LATERAL pack1_v7_gameplay_features(p.payload,p.set_id,p_policy) f
  WHERE p.set_id=p_set AND p.corpus_version IN ('elite-trophy-colour-stage-v11','traditional-premier-v7-phase2-v1',
      'traditional-premier-v7-p1p6-v1','traditional-cube-p2p7-v7-v1')
    AND p.interesting AND p.pack_number=1 AND p.candidate_count>=4 AND f.findability>=0.12
    AND p.pick_number<=CASE WHEN p.set_id='powered-cube' THEN 11 ELSE 10 END
    AND NOT EXISTS (SELECT 1 FROM draft_run_v7_difficulty_cuts c WHERE c.set_id=p.set_id)
    AND NOT EXISTS (SELECT 1 FROM corpus_source_exclusions x WHERE x.set_id=p.set_id
      AND x.corpus_version=p.corpus_version AND x.source_draft_hash=p.source_draft_hash)
    AND NOT EXISTS (SELECT 1 FROM draft_run_pick_removal_members m JOIN draft_run_pick_removals q USING(decision_key)
      WHERE m.puzzle_id=p.puzzle_id AND q.removed)
  HAVING count(*)>0
  ON CONFLICT (set_id) DO NOTHING;

  INSERT INTO draft_run_puzzle_ratings(puzzle_id,difficulty_version,rating,top_two_ratio,target_support_ratio,findability)
  SELECT p.puzzle_id,'gameplay-risk-v1',pack1_v7_difficulty_rating(p.payload,p.set_id),
    r.top_two_ratio,r.target_support_ratio,r.findability
  FROM draft_run_verified_puzzles p
  JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version='support-ratio-v1'
  WHERE p.set_id=p_set AND p.corpus_version IN ('elite-trophy-colour-stage-v11','traditional-premier-v7-phase2-v1',
      'traditional-premier-v7-p1p6-v1','traditional-cube-p2p7-v7-v1')
    AND r.findability IS NOT NULL AND pack1_v7_difficulty_rating(p.payload,p.set_id) IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM draft_run_puzzle_ratings present WHERE present.puzzle_id=p.puzzle_id
      AND present.difficulty_version='gameplay-risk-v1')
  ON CONFLICT (puzzle_id,difficulty_version) DO NOTHING;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END;
$$;

CREATE OR REPLACE FUNCTION draft_run_rate_inserted_puzzle()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE f double precision := pack1_trophy_findability(NEW.payload); v smallint;
BEGIN
  INSERT INTO draft_run_puzzle_ratings(puzzle_id,difficulty_version,rating,top_two_ratio,target_support_ratio,findability)
    SELECT NEW.puzzle_id,'support-ratio-v1',r.*,f FROM draft_run_rate_v1(NEW.payload) r
    ON CONFLICT DO NOTHING;
  IF f IS NOT NULL AND NEW.corpus_version IN ('elite-trophy-colour-stage-v11','traditional-premier-v7-phase2-v1',
      'traditional-premier-v7-p1p6-v1','traditional-cube-p2p7-v7-v1') THEN
    v := pack1_v7_difficulty_rating(NEW.payload,NEW.set_id);
    IF v IS NOT NULL THEN
      INSERT INTO draft_run_puzzle_ratings(puzzle_id,difficulty_version,rating,top_two_ratio,target_support_ratio,findability)
      SELECT NEW.puzzle_id,'gameplay-risk-v1',v,r.top_two_ratio,r.target_support_ratio,f
      FROM draft_run_rate_v1(NEW.payload) r
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- The selector and readiness functions below derive from migration 0089.
CREATE OR REPLACE FUNCTION pack1_register_readiness_key(p_parent text,p_difficulty text,p_policy text,p_schema text)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE rev bigint; key_id bigint;
BEGIN
 -- All readiness writers take revision before job locks, matching invalidation.
 SELECT revision INTO rev FROM draft_run_serving_revision WHERE singleton FOR SHARE;
 IF p_schema<>'serving-cache-v1' OR p_difficulty NOT IN ('support-ratio-v1','gameplay-risk-v1') OR (p_difficulty='gameplay-risk-v1' AND p_parent<>'elite-trophy-colour-stage-v11')
  OR NOT EXISTS(SELECT 1 FROM draft_run_serving_policies WHERE policy_version=p_policy) THEN
  RAISE EXCEPTION 'Unsupported readiness cache key';
 END IF;
 INSERT INTO draft_run_readiness_keys(corpus_version,difficulty_version,serving_policy_version,cache_schema)
 VALUES(p_parent,p_difficulty,p_policy,p_schema) ON CONFLICT DO NOTHING;
 SELECT id INTO key_id FROM draft_run_readiness_keys WHERE corpus_version=p_parent
  AND difficulty_version=p_difficulty AND serving_policy_version=p_policy AND cache_schema=p_schema;
 PERFORM pack1_enqueue_readiness(rev);
 RETURN key_id;
END;
$$;

CREATE OR REPLACE FUNCTION pack1_build_serving_snapshot(p_parent_version text,p_difficulty text,p_policy_version text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  serving_policy draft_run_serving_policies%ROWTYPE;
  input_revision bigint;
  final_revision bigint;
  snapshot draft_run_serving_snapshots%ROWTYPE;
BEGIN
  SELECT * INTO serving_policy FROM draft_run_serving_policies WHERE policy_version=p_policy_version;
  IF p_difficulty NOT IN ('support-ratio-v1','gameplay-risk-v1') OR (p_difficulty='gameplay-risk-v1' AND p_parent_version<>'elite-trophy-colour-stage-v11') OR serving_policy.policy_version IS NULL THEN
    RAISE EXCEPTION 'Unsupported serving cache policy';
  END IF;
  SELECT revision INTO input_revision FROM draft_run_serving_revision WHERE singleton;
  SELECT * INTO snapshot FROM draft_run_serving_snapshots s
    WHERE s.corpus_version=p_parent_version AND s.difficulty_version=p_difficulty
      AND s.serving_policy_version=p_policy_version AND s.cache_schema='serving-cache-v1' AND s.revision=input_revision;
  IF NOT FOUND THEN
    -- No waiting herd of expensive aggregate queries. Other starts can retry
    -- briefly, then return a documented retryable 503 while a rebuild is active.
    IF NOT pg_try_advisory_xact_lock(516,1) THEN RETURN NULL; END IF;
    -- Fresh snapshots are intentional: recheck after winning the builder lock.
    SELECT revision INTO input_revision FROM draft_run_serving_revision WHERE singleton;
    SELECT * INTO snapshot FROM draft_run_serving_snapshots s
      WHERE s.corpus_version=p_parent_version AND s.difficulty_version=p_difficulty
        AND s.serving_policy_version=p_policy_version AND s.cache_schema='serving-cache-v1' AND s.revision=input_revision;
    IF NOT FOUND THEN
      INSERT INTO draft_run_serving_snapshots(corpus_version,difficulty_version,serving_policy_version,cache_schema,revision)
        VALUES(p_parent_version,p_difficulty,p_policy_version,'serving-cache-v1',input_revision) RETURNING * INTO snapshot;
      WITH active_parent_sets AS MATERIALIZED (
        SELECT e.set_id,e.active_snapshot_id,a.corpus_version active_corpus_version,
          a.schema_version active_schema_version,
          EXISTS(
            SELECT 1 FROM corpus_source_snapshots h
            WHERE h.set_id=e.set_id AND h.corpus_version=p_parent_version
              AND h.schema_version='historical-frozen'
          ) has_historical_parent,
          -- A first-class parent snapshot that the active one superseded is what
          -- the previous runtime served; it takes precedence over the baseline.
          EXISTS(
            SELECT 1 FROM corpus_source_snapshots f
            WHERE f.set_id=e.set_id AND f.corpus_version=p_parent_version
              AND f.schema_version<>'historical-frozen' AND f.superseded_by=e.active_snapshot_id
          ) superseded_first_class
        FROM draft_run_environment_policy e
        LEFT JOIN corpus_source_snapshots a ON a.source_snapshot_id=e.active_snapshot_id
        WHERE e.status='Live'
      ), live_components AS MATERIALIZED (
        SELECT c.set_id,c.component_version
        FROM corpus_components c
        WHERE c.parent_version=p_parent_version AND c.status='Live'
      )
      INSERT INTO draft_run_serving_inventory(snapshot_id,puzzle_id,set_id,pick_number,band,source_draft_hash)
      SELECT snapshot.id,p.puzzle_id,p.set_id,p.pick_number,r.band,p.source_draft_hash
      FROM draft_run_verified_puzzles p
      JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version=p_difficulty
      LEFT JOIN active_parent_sets e
        ON e.set_id=p.set_id AND p.corpus_version=p_parent_version
      LEFT JOIN live_components component
        ON component.set_id=p.set_id AND component.component_version=p.corpus_version
      WHERE p.interesting AND p.pack_number=1 AND (serving_policy.minimum_target_support_ratio IS NULL OR r.target_support_ratio>=serving_policy.minimum_target_support_ratio)
        AND (serving_policy.minimum_findability IS NULL OR r.findability>=serving_policy.minimum_findability)
        AND (serving_policy.minimum_candidates IS NULL OR p.candidate_count>=serving_policy.minimum_candidates)
        AND (
          (p.corpus_version=p_parent_version AND e.set_id IS NOT NULL AND (
            e.active_snapshot_id IS NULL OR e.active_snapshot_id=p.source_snapshot_id
            OR (p.source_snapshot_id IS NULL AND (
              e.active_schema_version='historical-frozen'
              OR (e.has_historical_parent AND NOT e.superseded_first_class AND e.active_corpus_version<>p.corpus_version)
            ))
            -- Cross-version bridge: the previous parent keeps serving the exact
            -- snapshot the active one superseded until its runtime is replaced.
            -- Same-version refreshes never qualify, so no set serves two snapshots.
            OR (p.source_snapshot_id IS NOT NULL AND e.active_corpus_version<>p.corpus_version
              AND EXISTS(
                SELECT 1 FROM corpus_source_snapshots previous
                WHERE previous.source_snapshot_id=p.source_snapshot_id AND previous.set_id=p.set_id
                  AND previous.superseded_by=e.active_snapshot_id
              ))
          ))
          OR (p.corpus_version<>p_parent_version AND component.component_version IS NOT NULL)
        )
        AND NOT EXISTS(SELECT 1 FROM draft_run_pick_removal_members m JOIN draft_run_pick_removals q USING(decision_key)
          WHERE m.puzzle_id=p.puzzle_id AND q.removed)
        AND NOT EXISTS(
          SELECT 1 FROM corpus_source_exclusions x
          WHERE x.set_id=p.set_id AND x.corpus_version=p.corpus_version
            AND x.source_draft_hash=p.source_draft_hash
        );
      SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY g.set_id,g.pick_number,g.band),'[]') INTO snapshot.groups
      FROM (SELECT set_id,pick_number,band,count(*)::int n,count(DISTINCT source_draft_hash)::int sources
        FROM draft_run_serving_inventory WHERE snapshot_id=snapshot.id GROUP BY set_id,pick_number,band) g;
      SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.set_id),'[]') INTO snapshot.metadata
      FROM (SELECT p.set_id,p.release_date::text,p.status,p.regular_run,p.set_name
        FROM draft_run_environment_policy p JOIN corpus_set_versions v ON v.set_id=p.set_id
        WHERE v.corpus_version=p_parent_version AND p.status='Live') m;
      SELECT revision INTO final_revision FROM draft_run_serving_revision WHERE singleton;
      IF final_revision<>input_revision THEN
        -- Roll back the entire partial build. Never publish mixed-revision data.
        RAISE EXCEPTION 'Serving inputs changed during rebuild' USING ERRCODE='40001';
      END IF;
      UPDATE draft_run_serving_snapshots SET metadata=snapshot.metadata,groups=snapshot.groups WHERE id=snapshot.id;
      -- Bound retained inventory to the newest two snapshots for this cache key.
      -- A superseded in-flight selection must fail its final revision check.
      DELETE FROM draft_run_serving_snapshots s WHERE s.corpus_version=p_parent_version
        AND s.difficulty_version=p_difficulty AND s.serving_policy_version=p_policy_version AND s.cache_schema='serving-cache-v1'
        AND s.id NOT IN (SELECT id FROM draft_run_serving_snapshots k WHERE k.corpus_version=p_parent_version
          AND k.difficulty_version=p_difficulty AND k.serving_policy_version=p_policy_version AND k.cache_schema='serving-cache-v1' ORDER BY id DESC LIMIT 2);
    END IF;
  END IF;
  RETURN jsonb_build_object('id',snapshot.id::text,'revision',snapshot.revision::text,'metadata',snapshot.metadata,'groups',snapshot.groups);
END;
$$;

CREATE OR REPLACE FUNCTION public.pack1_select_serving_run_v1(p_snapshot_id bigint, p_snapshot_revision bigint, p_parent_version text, p_difficulty_version text, p_policy_version text, p_plan jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  serving_policy draft_run_serving_policies%ROWTYPE;
  snapshot_row draft_run_serving_snapshots%ROWTYPE;
  current_revision bigint;
  round_index integer;
  window_start integer;
  window_end integer;
  desired_band text;
  chosen_band text;
  forced_set text;
  required_sets text[] := ARRAY[]::text[];
  selected_sources text[] := ARRAY[]::text[];
  selected_sets text[] := ARRAY[]::text[];
  available_sets text[];
  fresh_sets text[];
  different_sets text[];
  chosen_set text;
  chosen_count integer;
  chosen_offset integer;
  chosen_puzzle_id text;
  chosen_source text;
  chosen_metadata jsonb;
  round_delta jsonb;
  decrements jsonb := '{}'::jsonb;
  selected jsonb := '[]'::jsonb;
  set_random double precision;
  offset_random double precision;
  delta_key text;
  delta_value text;
BEGIN
  SELECT * INTO snapshot_row
  FROM draft_run_serving_snapshots s
  WHERE s.id=p_snapshot_id AND s.revision=p_snapshot_revision
    AND s.corpus_version=p_parent_version AND s.difficulty_version=p_difficulty_version
    AND s.serving_policy_version=p_policy_version AND s.cache_schema='serving-cache-v1';
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','snapshot_unavailable','draws_used',0); END IF;
  SELECT * INTO serving_policy FROM draft_run_serving_policies WHERE policy_version=p_policy_version;
  IF serving_policy.policy_version IS NULL THEN RETURN jsonb_build_object('ok',false,'error','snapshot_unavailable','draws_used',0); END IF;
  SELECT revision INTO current_revision FROM draft_run_serving_revision WHERE singleton;
  IF current_revision IS DISTINCT FROM p_snapshot_revision THEN
    RETURN jsonb_build_object('ok',false,'error','snapshot_changed','draws_used',0);
  END IF;
  IF jsonb_typeof(p_plan)<>'object'
     OR jsonb_array_length(COALESCE(p_plan->'groups','[]'::jsonb))=0
     OR jsonb_array_length(COALESCE(p_plan->'windows','[]'::jsonb))<>8
     OR jsonb_array_length(COALESCE(p_plan->'bands','[]'::jsonb))<>8
     OR jsonb_array_length(COALESCE(p_plan->'forced','[]'::jsonb))<>8
     OR jsonb_array_length(COALESCE(p_plan->'round_randoms','[]'::jsonb))<>8
     OR COALESCE(p_plan->>'selection_version','')<>'eight-pick-v4' THEN
    RETURN jsonb_build_object('ok',false,'error','invalid_plan','draws_used',0);
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_plan->'groups') AS g(set_id text,pick_number integer,band text,n integer)
    WHERE g.set_id IS NULL OR g.pick_number IS NULL OR g.band IS NULL OR g.n IS NULL OR g.n<0
       OR NOT EXISTS (
         SELECT 1 FROM jsonb_to_recordset(snapshot_row.groups) AS s(set_id text,pick_number integer,band text,n integer,sources integer)
         WHERE s.set_id=g.set_id AND s.pick_number=g.pick_number AND s.band=g.band AND s.n=g.n
       )
  ) THEN RETURN jsonb_build_object('ok',false,'error','invalid_plan','draws_used',0); END IF;
  SELECT COALESCE(array_agg(r.value ORDER BY r.ordinality),ARRAY[]::text[]) INTO required_sets
  FROM jsonb_array_elements_text(COALESCE(p_plan->'required','[]'::jsonb)) WITH ORDINALITY AS r(value,ordinality);
  FOR round_index IN 0..7 LOOP
    window_start := (p_plan->'windows'->round_index->>0)::integer;
    window_end := (p_plan->'windows'->round_index->>1)::integer;
    desired_band := p_plan->'bands'->>round_index;
    forced_set := NULLIF(p_plan->'forced'->>round_index,'');
    IF window_start IS NULL OR window_end IS NULL OR window_start>window_end OR desired_band NOT IN ('easy','medium','hard') THEN
      RETURN jsonb_build_object('ok',false,'error','invalid_plan','draws_used',round_index*2);
    END IF;
    chosen_band := desired_band;
    WITH effective AS (
      SELECT g.set_id,g.n-COALESCE((decrements->>(g.set_id||':'||g.pick_number||':'||g.band))::integer,0) n
      FROM jsonb_to_recordset(p_plan->'groups') AS g(set_id text,pick_number integer,band text,n integer)
      WHERE g.band=chosen_band AND g.pick_number BETWEEN window_start AND window_end
        AND ((forced_set IS NOT NULL AND g.set_id=forced_set) OR (forced_set IS NULL AND NOT (g.set_id=ANY(required_sets))))
    ), available AS (SELECT set_id,sum(n)::integer n FROM effective WHERE n>0 GROUP BY set_id)
    SELECT COALESCE(array_agg(set_id ORDER BY set_id COLLATE "C"),ARRAY[]::text[]) INTO available_sets FROM available;
    IF cardinality(available_sets)=0 AND desired_band='easy' THEN
      chosen_band := 'medium';
      WITH effective AS (
        SELECT g.set_id,g.n-COALESCE((decrements->>(g.set_id||':'||g.pick_number||':'||g.band))::integer,0) n
        FROM jsonb_to_recordset(p_plan->'groups') AS g(set_id text,pick_number integer,band text,n integer)
        WHERE g.band=chosen_band AND g.pick_number BETWEEN window_start AND window_end
          AND ((forced_set IS NOT NULL AND g.set_id=forced_set) OR (forced_set IS NULL AND NOT (g.set_id=ANY(required_sets))))
      ), available AS (SELECT set_id,sum(n)::integer n FROM effective WHERE n>0 GROUP BY set_id)
      SELECT COALESCE(array_agg(set_id ORDER BY set_id COLLATE "C"),ARRAY[]::text[]) INTO available_sets FROM available;
    END IF;
    IF cardinality(available_sets)=0 THEN
      RETURN jsonb_build_object('ok',false,'error','not_enough_verified_puzzles','round',round_index,'draws_used',round_index*2);
    END IF;
    IF forced_set IS NULL THEN
      SELECT COALESCE(array_agg(s ORDER BY s COLLATE "C"),ARRAY[]::text[]) INTO fresh_sets FROM unnest(available_sets) s WHERE NOT (s=ANY(selected_sets));
      IF cardinality(fresh_sets)>0 THEN available_sets:=fresh_sets;
      ELSE
        SELECT COALESCE(array_agg(s ORDER BY s COLLATE "C"),ARRAY[]::text[]) INTO different_sets FROM unnest(available_sets) s WHERE s IS DISTINCT FROM selected_sets[array_length(selected_sets,1)];
        IF cardinality(different_sets)>0 THEN available_sets:=different_sets; END IF;
      END IF;
    ELSE
      SELECT COALESCE(array_agg(s ORDER BY s COLLATE "C"),ARRAY[]::text[]) INTO different_sets FROM unnest(available_sets) s WHERE s IS DISTINCT FROM selected_sets[array_length(selected_sets,1)];
      IF cardinality(different_sets)>0 THEN available_sets:=different_sets; END IF;
    END IF;
    set_random := (p_plan->'round_randoms'->round_index->>'set')::double precision;
    offset_random := (p_plan->'round_randoms'->round_index->>'offset')::double precision;
    IF set_random<0 OR set_random>=1 OR offset_random<0 OR offset_random>=1 THEN
      RETURN jsonb_build_object('ok',false,'error','invalid_plan','draws_used',round_index*2);
    END IF;
    WITH weighted AS (
      SELECT a.set_id,a.ordinality,
        COALESCE((p_plan->'set_weights'->>a.set_id)::double precision,1.0) weight
      FROM unnest(available_sets) WITH ORDINALITY AS a(set_id,ordinality)
    ), cumulative AS (
      SELECT set_id,ordinality,
        sum(weight) OVER (ORDER BY ordinality ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) cumulative_weight,
        sum(weight) OVER (ORDER BY ordinality ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) total_weight
      FROM weighted
      WHERE weight>0
    )
    SELECT set_id INTO chosen_set
    FROM cumulative
    WHERE cumulative_weight>set_random*total_weight
    ORDER BY ordinality
    LIMIT 1;
    IF chosen_set IS NULL THEN
      RETURN jsonb_build_object('ok',false,'error','invalid_plan','round',round_index,'draws_used',round_index*2);
    END IF;
    WITH effective AS (
      SELECT g.n-COALESCE((decrements->>(g.set_id||':'||g.pick_number||':'||g.band))::integer,0) n
      FROM jsonb_to_recordset(p_plan->'groups') AS g(set_id text,pick_number integer,band text,n integer)
      WHERE g.set_id=chosen_set AND g.band=chosen_band AND g.pick_number BETWEEN window_start AND window_end
    ) SELECT COALESCE(sum(n) FILTER (WHERE n>0),0)::integer INTO chosen_count FROM effective;
    IF chosen_count<=0 THEN
      RETURN jsonb_build_object('ok',false,'error','not_enough_verified_puzzles','round',round_index,'draws_used',round_index*2+1);
    END IF;
    chosen_offset := floor(offset_random*chosen_count::double precision)::integer;
    -- Equality exposes the exact current-Practice pick to the ordered index.
    -- Keep the range path for any previously admitted wider window plan.
    IF window_start=window_end THEN
      SELECT i.puzzle_id,i.source_draft_hash
        INTO chosen_puzzle_id,chosen_source
      FROM draft_run_serving_inventory i
      WHERE i.snapshot_id=p_snapshot_id AND i.pick_number=window_start
        AND i.source_draft_hash<>ALL(selected_sources) AND i.set_id=chosen_set AND i.band=chosen_band
      ORDER BY i.puzzle_id COLLATE "C" LIMIT 1 OFFSET chosen_offset;
    ELSE
    SELECT i.puzzle_id,i.source_draft_hash
      INTO chosen_puzzle_id,chosen_source
    FROM draft_run_serving_inventory i
    WHERE i.snapshot_id=p_snapshot_id AND i.pick_number BETWEEN window_start AND window_end
      AND i.source_draft_hash<>ALL(selected_sources) AND i.set_id=chosen_set AND i.band=chosen_band
    ORDER BY i.puzzle_id COLLATE "C" LIMIT 1 OFFSET chosen_offset;
    END IF;

    SELECT to_jsonb(t) INTO chosen_metadata
    FROM (
      SELECT p.puzzle_id,p.set_id,p.corpus_version,p.source_draft_hash,p.pack_number,p.pick_number,p.candidate_count,
        p.consensus_top_gap,p.support_entropy,r.difficulty_version,r.rating,r.top_two_ratio,r.target_support_ratio,r.band,r.findability,
        p.puzzle_id selected_id
      FROM draft_run_verified_puzzles p
      JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version=p_difficulty_version
      WHERE p.puzzle_id=chosen_puzzle_id
        AND p.corpus_version IN (SELECT p_parent_version UNION SELECT c.component_version FROM corpus_components c WHERE c.parent_version=p_parent_version)
        AND (p.corpus_version=p_parent_version OR EXISTS(SELECT 1 FROM corpus_components c WHERE c.parent_version=p_parent_version AND c.component_version=p.corpus_version AND c.set_id=p.set_id))
        AND p.interesting AND p.pack_number=1 AND (serving_policy.minimum_target_support_ratio IS NULL OR r.target_support_ratio>=serving_policy.minimum_target_support_ratio)
        AND (serving_policy.minimum_findability IS NULL OR r.findability>=serving_policy.minimum_findability)
        AND (serving_policy.minimum_candidates IS NULL OR p.candidate_count>=serving_policy.minimum_candidates)
      LIMIT 1
    ) t;

    SELECT group_counts INTO round_delta
    FROM draft_run_serving_source_groups
    WHERE snapshot_id=p_snapshot_id AND source_draft_hash=chosen_source;
    IF round_delta IS NULL THEN
      -- Fail-safe compatibility path for a legacy/incomplete derived cache. It
      -- preserves the original broader raw-trajectory decrement semantics.
      WITH trajectory AS (
        SELECT p.set_id,p.pick_number,r.band
        FROM draft_run_verified_puzzles p
        JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version=p_difficulty_version
        WHERE p.source_draft_hash=chosen_source
          AND p.corpus_version IN (SELECT p_parent_version UNION SELECT c.component_version FROM corpus_components c WHERE c.parent_version=p_parent_version)
          AND (p.corpus_version=p_parent_version OR EXISTS(SELECT 1 FROM corpus_components c WHERE c.parent_version=p_parent_version AND c.component_version=p.corpus_version AND c.set_id=p.set_id))
          AND p.interesting AND p.pack_number=1 AND (serving_policy.minimum_target_support_ratio IS NULL OR r.target_support_ratio>=serving_policy.minimum_target_support_ratio)
        AND (serving_policy.minimum_findability IS NULL OR r.findability>=serving_policy.minimum_findability)
        AND (serving_policy.minimum_candidates IS NULL OR p.candidate_count>=serving_policy.minimum_candidates)
      )
      SELECT COALESCE(jsonb_object_agg(d.key,d.n),'{}'::jsonb) INTO round_delta
      FROM (
        SELECT t.set_id||':'||t.pick_number||':'||t.band key,count(*)::integer n
        FROM trajectory t
        GROUP BY t.set_id,t.pick_number,t.band
      ) d;
    END IF;
    IF chosen_puzzle_id IS NULL OR chosen_metadata IS NULL THEN
      RETURN jsonb_build_object('ok',false,'error','corpus_changed','round',round_index,'draws_used',round_index*2+2);
    END IF;
    selected:=selected||jsonb_build_array(chosen_metadata);selected_sources:=array_append(selected_sources,chosen_source);selected_sets:=array_append(selected_sets,chosen_set);
    FOR delta_key,delta_value IN SELECT e.key,e.value FROM jsonb_each_text(COALESCE(round_delta,'{}'::jsonb)) e LOOP
      decrements:=jsonb_set(decrements,ARRAY[delta_key],to_jsonb(COALESCE((decrements->>delta_key)::integer,0)+delta_value::integer),true);
    END LOOP;
  END LOOP;
  SELECT revision INTO current_revision FROM draft_run_serving_revision WHERE singleton;
  IF current_revision IS DISTINCT FROM p_snapshot_revision THEN
    RETURN jsonb_build_object('ok',false,'error','snapshot_changed','draws_used',16);
  END IF;
  RETURN jsonb_build_object('ok',true,'selections',selected,'draws_used',16);
END;
$function$;
