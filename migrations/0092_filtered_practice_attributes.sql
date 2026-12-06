-- Versioned, private metadata for filtered Practice (#1992).
-- No serving path or grading changes. NULL means unknown; arrays and counts
-- describe the entries actually displayed, not reconstructed original boosters.
-- Call the bounded scorer after authoritative source trajectories are written.
-- The eventual publication/readiness gate must verify coverage before enabling.

CREATE TABLE IF NOT EXISTS draft_run_puzzle_filter_attributes (
  puzzle_id text NOT NULL REFERENCES draft_run_verified_puzzles(puzzle_id) ON DELETE CASCADE,
  attribute_version text NOT NULL,
  pack_size smallint,
  pack_common smallint,
  pack_uncommon smallint,
  pack_rare smallint,
  pack_mythic smallint,
  pack_names text[],
  pack_creatures smallint,
  pack_planeswalkers smallint,
  pack_nonbasic_lands smallint,
  trophy_name text,
  trophy_rarity text,
  trophy_types text[],
  prior_size smallint,
  prior_rare smallint,
  prior_mythic smallint,
  prior_names text[],
  prior_creatures smallint,
  first_rarity text,
  source_event_type text,
  premier_record text,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(puzzle_id,attribute_version),
  CHECK (pack_size IS NULL OR pack_size>0),
  CHECK (prior_size IS NULL OR prior_size>=0),
  CHECK (source_event_type IS NULL OR source_event_type IN ('PremierDraft','TradDraft')),
  CHECK (premier_record IS NULL OR (source_event_type='PremierDraft' AND premier_record IN ('7-0','7-1','7-2')))
);

CREATE INDEX IF NOT EXISTS filtered_practice_pack_rarity_idx ON draft_run_puzzle_filter_attributes(attribute_version,pack_rare,pack_mythic,puzzle_id);

CREATE INDEX IF NOT EXISTS filtered_practice_record_idx ON draft_run_puzzle_filter_attributes(attribute_version,premier_record,puzzle_id) WHERE premier_record IS NOT NULL;

CREATE INDEX IF NOT EXISTS filtered_practice_trophy_name_idx ON draft_run_puzzle_filter_attributes(attribute_version,trophy_name,puzzle_id);

CREATE INDEX IF NOT EXISTS filtered_practice_pack_names_idx ON draft_run_puzzle_filter_attributes USING gin(pack_names);

CREATE INDEX IF NOT EXISTS filtered_practice_prior_names_idx ON draft_run_puzzle_filter_attributes USING gin(prior_names);

CREATE OR REPLACE FUNCTION pack1_filter_card_types(line text)
RETURNS text[] LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $fn$
  WITH faces AS (
    SELECT face,ARRAY(SELECT DISTINCT word FROM regexp_split_to_table(split_part(face,' — ',1),'[[:space:]]+') AS words(word)
      WHERE word IN ('Artifact','Battle','Creature','Enchantment','Instant','Kindred','Land','Planeswalker','Sorcery','Tribal','Dungeon','Conspiracy','Phenomenon','Plane','Scheme','Vanguard')
      ORDER BY word) AS types
    FROM regexp_split_to_table(line,' // ') AS parts(face)
  )
  SELECT CASE WHEN count(*)>0 AND bool_and(cardinality(types)>0)
    THEN ARRAY(SELECT DISTINCT t FROM faces CROSS JOIN LATERAL unnest(types) AS u(t) ORDER BY t) END
  FROM faces
$fn$;

CREATE OR REPLACE FUNCTION pack1_filter_card_group(cards jsonb,expected int)
RETURNS TABLE(n smallint,commons smallint,uncommons smallint,rares smallint,mythics smallint,names text[],creatures smallint,planeswalkers smallint,nonbasic_lands smallint)
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $fn$
  WITH facts AS (
    SELECT c->>'rarity' AS rarity,nullif(c->>'name','') AS name,
      pack1_filter_card_types(c->>'type_line') AS types,
      EXISTS(SELECT 1 FROM regexp_split_to_table(c->>'type_line',' // ') AS parts(face)
        WHERE 'Land'=ANY(pack1_filter_card_types(face)) AND NOT ('Basic'=ANY(regexp_split_to_array(split_part(face,' — ',1),'[[:space:]]+')))) AS nonbasic
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(cards)='array' THEN cards ELSE '[]'::jsonb END) AS card(c)
  ), stats AS (
    SELECT count(*)::smallint AS n,
      count(*) FILTER(WHERE rarity IN ('common','uncommon','rare','mythic','special','bonus'))=count(*) AS rarity_known,
      count(name)=count(*) AS names_known,count(types)=count(*) AS types_known,
      count(*) FILTER(WHERE rarity='common')::smallint AS commons,
      count(*) FILTER(WHERE rarity='uncommon')::smallint AS uncommons,
      count(*) FILTER(WHERE rarity='rare')::smallint AS rares,
      count(*) FILTER(WHERE rarity='mythic')::smallint AS mythics,
      coalesce(array_agg(DISTINCT name ORDER BY name) FILTER(WHERE name IS NOT NULL),'{}'::text[]) AS names,
      count(*) FILTER(WHERE 'Creature'=ANY(types))::smallint AS creatures,
      count(*) FILTER(WHERE 'Planeswalker'=ANY(types))::smallint AS planeswalkers,
      count(*) FILTER(WHERE nonbasic)::smallint AS nonbasic_lands
    FROM facts
  ), checked AS (
    SELECT *,coalesce(jsonb_typeof(cards)='array' AND n=expected,false) AS valid FROM stats
  )
  SELECT CASE WHEN valid THEN n END,
    CASE WHEN valid AND rarity_known THEN commons END,CASE WHEN valid AND rarity_known THEN uncommons END,
    CASE WHEN valid AND rarity_known THEN rares END,CASE WHEN valid AND rarity_known THEN mythics END,
    CASE WHEN valid AND names_known THEN names END,CASE WHEN valid AND types_known THEN creatures END,
    CASE WHEN valid AND types_known THEN planeswalkers END,CASE WHEN valid AND types_known THEN nonbasic_lands END
  FROM checked
$fn$;

CREATE OR REPLACE FUNCTION pack1_score_filtered_practice_attributes(ids text[])
RETURNS integer LANGUAGE sql VOLATILE AS $fn$
  WITH selected AS MATERIALIZED (
    SELECT p.puzzle_id,p.set_id,p.corpus_version,p.source_draft_hash,p.source_snapshot_id,p.payload,p.candidate_count,p.pick_number,
      CASE WHEN p.source_snapshot_id IS NOT NULL THEN st.event_type ELSE lt.event_type END AS event_type,
      CASE WHEN p.source_snapshot_id IS NOT NULL THEN st.wins ELSE lt.wins END AS wins,
      CASE WHEN p.source_snapshot_id IS NOT NULL THEN st.losses ELSE lt.losses END AS losses
    FROM draft_run_verified_puzzles p
    LEFT JOIN corpus_source_snapshot_trajectories st ON st.source_snapshot_id=p.source_snapshot_id AND st.source_draft_hash=p.source_draft_hash AND st.qualified AND st.included
    LEFT JOIN corpus_trophy_trajectories lt ON p.source_snapshot_id IS NULL AND lt.set_id=p.set_id AND lt.corpus_version=p.corpus_version AND lt.source_draft_hash=p.source_draft_hash AND lt.qualified AND lt.included
    WHERE p.puzzle_id=ANY(ids) AND p.pack_number=1
  ), incoming AS (
    SELECT p.puzzle_id,'filtered-practice-v1'::text AS attribute_version,
      a.n AS pack_size,a.commons AS pack_common,a.uncommons AS pack_uncommon,a.rares AS pack_rare,a.mythics AS pack_mythic,
      a.names AS pack_names,a.creatures AS pack_creatures,a.planeswalkers AS pack_planeswalkers,a.nonbasic_lands AS pack_nonbasic_lands,
      nullif(target.card->>'name','') AS trophy_name,
      CASE WHEN target.card->>'rarity' IN ('common','uncommon','rare','mythic','special','bonus') THEN target.card->>'rarity' END AS trophy_rarity,
      pack1_filter_card_types(target.card->>'type_line') AS trophy_types,
      b.n AS prior_size,b.rares AS prior_rare,b.mythics AS prior_mythic,b.names AS prior_names,b.creatures AS prior_creatures,
      CASE WHEN b.n>0 AND p.payload->'prior_picks'->0->>'rarity' IN ('common','uncommon','rare','mythic','special','bonus')
        THEN p.payload->'prior_picks'->0->>'rarity' END AS first_rarity,
      CASE WHEN p.event_type IN ('PremierDraft','TradDraft') THEN p.event_type END AS source_event_type,
      CASE WHEN p.event_type='PremierDraft' AND p.wins=7 AND p.losses BETWEEN 0 AND 2 THEN '7-'||p.losses::text END AS premier_record
    FROM selected p
    CROSS JOIN LATERAL pack1_filter_card_group(p.payload->'candidates',p.candidate_count) a
    CROSS JOIN LATERAL pack1_filter_card_group(p.payload->'prior_picks',p.pick_number-1) b
    CROSS JOIN LATERAL (
      SELECT CASE WHEN a.n IS NOT NULL AND count(*)=1 THEN jsonb_agg(c)->0 END AS card
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.payload->'candidates')='array' THEN p.payload->'candidates' ELSE '[]'::jsonb END) AS card(c)
      WHERE c->>'id'=p.payload->>'historical_pick_id'
    ) target
  ), written AS (
    INSERT INTO draft_run_puzzle_filter_attributes AS current(puzzle_id,attribute_version,pack_size,pack_common,pack_uncommon,pack_rare,pack_mythic,pack_names,pack_creatures,pack_planeswalkers,pack_nonbasic_lands,trophy_name,trophy_rarity,trophy_types,prior_size,prior_rare,prior_mythic,prior_names,prior_creatures,first_rarity,source_event_type,premier_record)
    SELECT puzzle_id,attribute_version,pack_size,pack_common,pack_uncommon,pack_rare,pack_mythic,pack_names,pack_creatures,pack_planeswalkers,pack_nonbasic_lands,trophy_name,trophy_rarity,trophy_types,prior_size,prior_rare,prior_mythic,prior_names,prior_creatures,first_rarity,source_event_type,premier_record FROM incoming
    ON CONFLICT(puzzle_id,attribute_version) DO UPDATE SET
      pack_size=excluded.pack_size,
      pack_common=excluded.pack_common,
      pack_uncommon=excluded.pack_uncommon,
      pack_rare=excluded.pack_rare,
      pack_mythic=excluded.pack_mythic,
      pack_names=excluded.pack_names,
      pack_creatures=excluded.pack_creatures,
      pack_planeswalkers=excluded.pack_planeswalkers,
      pack_nonbasic_lands=excluded.pack_nonbasic_lands,
      trophy_name=excluded.trophy_name,
      trophy_rarity=excluded.trophy_rarity,
      trophy_types=excluded.trophy_types,
      prior_size=excluded.prior_size,
      prior_rare=excluded.prior_rare,
      prior_mythic=excluded.prior_mythic,
      prior_names=excluded.prior_names,
      prior_creatures=excluded.prior_creatures,
      first_rarity=excluded.first_rarity,
      source_event_type=excluded.source_event_type,
      premier_record=excluded.premier_record,
      computed_at=now()
    WHERE ROW(current.pack_size,current.pack_common,current.pack_uncommon,current.pack_rare,current.pack_mythic,current.pack_names,current.pack_creatures,current.pack_planeswalkers,current.pack_nonbasic_lands,current.trophy_name,current.trophy_rarity,current.trophy_types,current.prior_size,current.prior_rare,current.prior_mythic,current.prior_names,current.prior_creatures,current.first_rarity,current.source_event_type,current.premier_record)
       IS DISTINCT FROM ROW(excluded.pack_size,excluded.pack_common,excluded.pack_uncommon,excluded.pack_rare,excluded.pack_mythic,excluded.pack_names,excluded.pack_creatures,excluded.pack_planeswalkers,excluded.pack_nonbasic_lands,excluded.trophy_name,excluded.trophy_rarity,excluded.trophy_types,excluded.prior_size,excluded.prior_rare,excluded.prior_mythic,excluded.prior_names,excluded.prior_creatures,excluded.first_rarity,excluded.source_event_type,excluded.premier_record)
    RETURNING 1
  )
  SELECT count(*)::integer FROM written
$fn$;
