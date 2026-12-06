-- Private additional filtered Practice attributes. No live selection changes.
-- The publication gate must populate details and source decks and rank each
-- complete serving set before advertising the new filter version. Do not
-- rank a request's subset or recompute percentiles during player requests.

CREATE TABLE IF NOT EXISTS draft_run_puzzle_filter_details (
 puzzle_id text NOT NULL REFERENCES draft_run_verified_puzzles(puzzle_id) ON DELETE CASCADE,
 details_version text NOT NULL,
 metadata_sha256 text NOT NULL CHECK(metadata_sha256 ~ '^[a-f0-9]{64}$'),
 pack_multicolor smallint,
 pack_colorless smallint,
 pack_concentrated_colors smallint,
 pack_cheap_spells smallint,
 pack_expensive_spells smallint,
 pack_creature_types text[],
 trophy_colors smallint,
 trophy_mana_value numeric,
 prior_colors smallint,
 prior_multicolor boolean,
 prior_cheap_creature boolean,
 prior_expensive_spell boolean,
 trophy_off_color boolean,
 strength_version text,
 strength_sha256 text,
 pack_best_strength double precision,
 pack_top3_strength numeric,
 pack_strength_gap double precision,
 pack_strong_count smallint,
 pack_exceptional_count smallint,
 pack_strong_common boolean,
 pack_weak_rare_strong_common boolean,
 trophy_strongest boolean,
 trophy_passed_stronger boolean,
 first_exceptional boolean,
 PRIMARY KEY(puzzle_id,details_version),
 CHECK((strength_version IS NULL)=(strength_sha256 IS NULL)),
 CHECK(strength_sha256 IS NULL OR strength_sha256 ~ '^[a-f0-9]{64}$'),
 CHECK(trophy_colors BETWEEN 0 AND 31),
 CHECK(prior_colors BETWEEN 0 AND 31),
 CHECK(pack_concentrated_colors BETWEEN 0 AND 31)
);

CREATE INDEX IF NOT EXISTS filtered_practice_creature_types_idx ON draft_run_puzzle_filter_details USING gin(pack_creature_types);

CREATE TABLE IF NOT EXISTS draft_run_filter_source_decks (
 set_id text NOT NULL,
 source_draft_hash text NOT NULL,
 source_event_type text NOT NULL CHECK(source_event_type IN ('PremierDraft','TradDraft')),
 details_version text NOT NULL,
 catalog_sha256 text CHECK(catalog_sha256 ~ '^[a-f0-9]{64}$'),
 deck_names text[],
 deck_colors smallint CHECK(deck_colors BETWEEN 0 AND 31),
 PRIMARY KEY(set_id,source_draft_hash,source_event_type,details_version)
);

CREATE INDEX IF NOT EXISTS filtered_practice_deck_names_idx ON draft_run_filter_source_decks USING gin(deck_names);

CREATE TABLE IF NOT EXISTS draft_run_filter_strength_ranks (
 snapshot_id bigint NOT NULL REFERENCES draft_run_serving_snapshots(id) ON DELETE CASCADE,
 puzzle_id text NOT NULL REFERENCES draft_run_verified_puzzles(puzzle_id) ON DELETE CASCADE,
 details_version text NOT NULL,
 strength_sha256 text CHECK(strength_sha256 ~ '^[a-f0-9]{64}$'),
 cohort_size integer NOT NULL CHECK(cohort_size>=0),
 quintile smallint CHECK(quintile BETWEEN 1 AND 5),
 PRIMARY KEY(snapshot_id,puzzle_id,details_version)
);

CREATE INDEX IF NOT EXISTS filtered_practice_strength_rank_idx ON draft_run_filter_strength_ranks(snapshot_id,details_version,quintile,puzzle_id);

CREATE OR REPLACE FUNCTION pack1_write_filter_details(records jsonb)
RETURNS integer LANGUAGE sql VOLATILE AS $fn$
 WITH incoming AS (
   SELECT * FROM jsonb_to_recordset(records) AS x(puzzle_id text,details_version text,metadata_sha256 text,pack_multicolor smallint,pack_colorless smallint,pack_concentrated_colors smallint,pack_cheap_spells smallint,pack_expensive_spells smallint,pack_creature_types text[],trophy_colors smallint,trophy_mana_value numeric,prior_colors smallint,prior_multicolor boolean,prior_cheap_creature boolean,prior_expensive_spell boolean,trophy_off_color boolean,strength_version text,strength_sha256 text,pack_best_strength double precision,pack_top3_strength numeric,pack_strength_gap double precision,pack_strong_count smallint,pack_exceptional_count smallint,pack_strong_common boolean,pack_weak_rare_strong_common boolean,trophy_strongest boolean,trophy_passed_stronger boolean,first_exceptional boolean)
 ), written AS (
   INSERT INTO draft_run_puzzle_filter_details AS old(puzzle_id,details_version,metadata_sha256,pack_multicolor,pack_colorless,pack_concentrated_colors,pack_cheap_spells,pack_expensive_spells,pack_creature_types,trophy_colors,trophy_mana_value,prior_colors,prior_multicolor,prior_cheap_creature,prior_expensive_spell,trophy_off_color,strength_version,strength_sha256,pack_best_strength,pack_top3_strength,pack_strength_gap,pack_strong_count,pack_exceptional_count,pack_strong_common,pack_weak_rare_strong_common,trophy_strongest,trophy_passed_stronger,first_exceptional)
   SELECT * FROM incoming
   ON CONFLICT(puzzle_id,details_version) DO UPDATE SET
     metadata_sha256=excluded.metadata_sha256,
     pack_multicolor=excluded.pack_multicolor,
     pack_colorless=excluded.pack_colorless,
     pack_concentrated_colors=excluded.pack_concentrated_colors,
     pack_cheap_spells=excluded.pack_cheap_spells,
     pack_expensive_spells=excluded.pack_expensive_spells,
     pack_creature_types=excluded.pack_creature_types,
     trophy_colors=excluded.trophy_colors,
     trophy_mana_value=excluded.trophy_mana_value,
     prior_colors=excluded.prior_colors,
     prior_multicolor=excluded.prior_multicolor,
     prior_cheap_creature=excluded.prior_cheap_creature,
     prior_expensive_spell=excluded.prior_expensive_spell,
     trophy_off_color=excluded.trophy_off_color,
     strength_version=excluded.strength_version,
     strength_sha256=excluded.strength_sha256,
     pack_best_strength=excluded.pack_best_strength,
     pack_top3_strength=excluded.pack_top3_strength,
     pack_strength_gap=excluded.pack_strength_gap,
     pack_strong_count=excluded.pack_strong_count,
     pack_exceptional_count=excluded.pack_exceptional_count,
     pack_strong_common=excluded.pack_strong_common,
     pack_weak_rare_strong_common=excluded.pack_weak_rare_strong_common,
     trophy_strongest=excluded.trophy_strongest,
     trophy_passed_stronger=excluded.trophy_passed_stronger,
     first_exceptional=excluded.first_exceptional
   WHERE ROW(old.metadata_sha256,old.pack_multicolor,old.pack_colorless,old.pack_concentrated_colors,old.pack_cheap_spells,old.pack_expensive_spells,old.pack_creature_types,old.trophy_colors,old.trophy_mana_value,old.prior_colors,old.prior_multicolor,old.prior_cheap_creature,old.prior_expensive_spell,old.trophy_off_color,old.strength_version,old.strength_sha256,old.pack_best_strength,old.pack_top3_strength,old.pack_strength_gap,old.pack_strong_count,old.pack_exceptional_count,old.pack_strong_common,old.pack_weak_rare_strong_common,old.trophy_strongest,old.trophy_passed_stronger,old.first_exceptional)
      IS DISTINCT FROM ROW(excluded.metadata_sha256,excluded.pack_multicolor,excluded.pack_colorless,excluded.pack_concentrated_colors,excluded.pack_cheap_spells,excluded.pack_expensive_spells,excluded.pack_creature_types,excluded.trophy_colors,excluded.trophy_mana_value,excluded.prior_colors,excluded.prior_multicolor,excluded.prior_cheap_creature,excluded.prior_expensive_spell,excluded.trophy_off_color,excluded.strength_version,excluded.strength_sha256,excluded.pack_best_strength,excluded.pack_top3_strength,excluded.pack_strength_gap,excluded.pack_strong_count,excluded.pack_exceptional_count,excluded.pack_strong_common,excluded.pack_weak_rare_strong_common,excluded.trophy_strongest,excluded.trophy_passed_stronger,excluded.first_exceptional)
   RETURNING 1
 )
 SELECT count(*)::int FROM written
$fn$;

CREATE OR REPLACE FUNCTION pack1_write_filter_source_decks(records jsonb)
RETURNS integer LANGUAGE sql VOLATILE AS $fn$
 WITH incoming AS (
   SELECT * FROM jsonb_to_recordset(records) AS x(set_id text,source_draft_hash text,source_event_type text,details_version text,catalog_sha256 text,deck_names text[],deck_colors smallint)
 ), written AS (
   INSERT INTO draft_run_filter_source_decks AS old(set_id,source_draft_hash,source_event_type,details_version,catalog_sha256,deck_names,deck_colors)
   SELECT * FROM incoming
   ON CONFLICT(set_id,source_draft_hash,source_event_type,details_version) DO UPDATE SET
    catalog_sha256=excluded.catalog_sha256,deck_names=excluded.deck_names,deck_colors=excluded.deck_colors
   WHERE ROW(old.catalog_sha256,old.deck_names,old.deck_colors) IS DISTINCT FROM ROW(excluded.catalog_sha256,excluded.deck_names,excluded.deck_colors)
   RETURNING 1
 )
 SELECT count(*)::int FROM written
$fn$;

CREATE OR REPLACE FUNCTION pack1_rank_filter_strength(snapshot bigint,selected_set text)
RETURNS integer LANGUAGE plpgsql VOLATILE AS $fn$
DECLARE n integer;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM draft_run_serving_snapshots WHERE id=snapshot) THEN
   RAISE EXCEPTION 'Unknown serving snapshot';
 END IF;
 -- Ranking a partial set would corrupt percentiles. Require every serving
 -- row to have the base and extended attributes, even if a value is unknown.
 IF EXISTS(
   SELECT 1 FROM draft_run_serving_inventory i
   LEFT JOIN draft_run_puzzle_filter_attributes a ON a.puzzle_id=i.puzzle_id AND a.attribute_version='filtered-practice-v1'
   LEFT JOIN draft_run_puzzle_filter_details d ON d.puzzle_id=i.puzzle_id AND d.details_version='filtered-practice-details-v1'
   WHERE i.snapshot_id=snapshot AND i.set_id=selected_set
    AND (a.puzzle_id IS NULL OR d.puzzle_id IS NULL)
 ) THEN RAISE EXCEPTION 'Incomplete filtered Practice attributes'; END IF;
 IF (SELECT count(DISTINCT d.strength_sha256) FROM draft_run_serving_inventory i
     JOIN draft_run_puzzle_filter_details d ON d.puzzle_id=i.puzzle_id AND d.details_version='filtered-practice-details-v1'
     WHERE i.snapshot_id=snapshot AND i.set_id=selected_set)>1 THEN
   RAISE EXCEPTION 'Mixed card-strength table versions'; END IF;
 WITH eligible AS MATERIALIZED (
   SELECT i.puzzle_id,i.pick_number,a.source_event_type,d.strength_sha256,d.pack_top3_strength
   FROM draft_run_serving_inventory i
   JOIN draft_run_puzzle_filter_attributes a ON a.puzzle_id=i.puzzle_id AND a.attribute_version='filtered-practice-v1'
   JOIN draft_run_puzzle_filter_details d ON d.puzzle_id=i.puzzle_id AND d.details_version='filtered-practice-details-v1'
   WHERE i.snapshot_id=snapshot AND i.set_id=selected_set
 ), valid AS (
   SELECT *,count(*) OVER (PARTITION BY source_event_type,pick_number) AS cohort,
     rank() OVER (PARTITION BY source_event_type,pick_number ORDER BY pack_top3_strength) AS rank_start,
     count(*) OVER (PARTITION BY source_event_type,pick_number,pack_top3_strength) AS ties
   FROM eligible WHERE source_event_type IS NOT NULL AND pack_top3_strength IS NOT NULL AND strength_sha256 IS NOT NULL
 ), ranked AS (
   SELECT puzzle_id,cohort::int AS cohort_size,
     CASE WHEN cohort>=20 THEN least(5,1+floor(5*(rank_start-1+ties/2.0)/cohort))::smallint END AS quintile
   FROM valid
 ), written AS (
   INSERT INTO draft_run_filter_strength_ranks AS old(snapshot_id,puzzle_id,details_version,strength_sha256,cohort_size,quintile)
   SELECT snapshot,e.puzzle_id,'filtered-practice-details-v1',e.strength_sha256,coalesce(r.cohort_size,0),r.quintile
   FROM eligible e LEFT JOIN ranked r USING(puzzle_id)
   ON CONFLICT(snapshot_id,puzzle_id,details_version) DO UPDATE SET
     strength_sha256=excluded.strength_sha256,cohort_size=excluded.cohort_size,quintile=excluded.quintile
   WHERE ROW(old.strength_sha256,old.cohort_size,old.quintile) IS DISTINCT FROM ROW(excluded.strength_sha256,excluded.cohort_size,excluded.quintile)
   RETURNING 1
 ) SELECT count(*)::int INTO n FROM written;
 RETURN n;
END
$fn$;
