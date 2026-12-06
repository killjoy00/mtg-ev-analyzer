-- Private bounded batch writers and atomic per-set readiness (#1992).
-- The publication process must call these after authoritative trajectory writes.
-- Recompute only affected cutoffs; no per-puzzle rank rows or request-time payload scans.
CREATE OR REPLACE FUNCTION pack1_write_filtered_practice_facts(selected_set text,metadata_digest text,strength_digest text,records jsonb)
RETURNS integer LANGUAGE plpgsql VOLATILE AS $fn$
DECLARE n integer;
BEGIN
 IF selected_set IS NULL OR selected_set !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR metadata_digest IS NULL OR metadata_digest !~ '^[a-f0-9]{64}$'
    OR (strength_digest IS NOT NULL AND strength_digest !~ '^[a-f0-9]{64}$')
    OR jsonb_typeof(records) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid filtered Practice fact batch'; END IF;
 IF jsonb_array_length(records)>2000 THEN RAISE EXCEPTION 'Filtered Practice batch exceeds 2000'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('filtered-practice:'||selected_set,0));
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(records) AS x(puzzle_id text) LEFT JOIN draft_run_verified_puzzles p USING(puzzle_id)
   WHERE p.puzzle_id IS NULL OR p.set_id IS DISTINCT FROM selected_set OR p.pack_number IS DISTINCT FROM 1) THEN
   RAISE EXCEPTION 'Fact batch includes a puzzle outside its set or Pack 1'; END IF;
 WITH incoming AS (
   SELECT x.puzzle_id,'filtered-practice-facts-v2'::text attribute_version,metadata_digest AS metadata_sha256,
     CASE WHEN strength_digest IS NOT NULL THEN 'gih-shrunk-400-v1'::text END AS strength_version,strength_digest AS strength_sha256,
     x.pack_size,x.pack_common,x.pack_uncommon,x.pack_rare,x.pack_mythic,x.pack_special,x.pack_names,x.pack_creatures,x.pack_planeswalkers,x.pack_nonbasic_lands,x.trophy_name,x.trophy_rarity,x.trophy_types,x.prior_size,x.prior_rare,x.prior_mythic,x.prior_names,x.prior_creatures,x.first_rarity,x.source_event_type,x.premier_record,x.pack_multicolor,x.pack_colorless,x.pack_concentrated_colors,x.pack_cheap_spells,x.pack_expensive_spells,x.pack_nonland_spells,x.pack_creature_types,x.trophy_colors,x.trophy_mana_value,x.prior_colors,x.prior_multicolor,x.prior_cheap_creature,x.prior_expensive_spell,x.pack_best_strength,x.pack_top3_strength,x.pack_strength_gap,x.pack_strong_count,x.pack_exceptional_count,x.pack_strong_common,x.pack_weak_rare_strong_common,x.trophy_strongest,x.trophy_passed_stronger,x.first_exceptional
   FROM jsonb_to_recordset(records) AS x(puzzle_id text,pack_size smallint,pack_common smallint,pack_uncommon smallint,pack_rare smallint,pack_mythic smallint,pack_special smallint,pack_names text[],pack_creatures smallint,pack_planeswalkers smallint,pack_nonbasic_lands smallint,trophy_name text,trophy_rarity text,trophy_types text[],prior_size smallint,prior_rare smallint,prior_mythic smallint,prior_names text[],prior_creatures smallint,first_rarity text,source_event_type text,premier_record text,pack_multicolor smallint,pack_colorless smallint,pack_concentrated_colors smallint,pack_cheap_spells smallint,pack_expensive_spells smallint,pack_nonland_spells smallint,pack_creature_types text[],trophy_colors smallint,trophy_mana_value numeric,prior_colors smallint,prior_multicolor boolean,prior_cheap_creature boolean,prior_expensive_spell boolean,pack_best_strength double precision,pack_top3_strength numeric,pack_strength_gap double precision,pack_strong_count smallint,pack_exceptional_count smallint,pack_strong_common boolean,pack_weak_rare_strong_common boolean,trophy_strongest boolean,trophy_passed_stronger boolean,first_exceptional boolean)
 ), written AS (
   INSERT INTO draft_run_filtered_practice_facts AS old(puzzle_id,attribute_version,metadata_sha256,strength_version,strength_sha256,pack_size,pack_common,pack_uncommon,pack_rare,pack_mythic,pack_special,pack_names,pack_creatures,pack_planeswalkers,pack_nonbasic_lands,trophy_name,trophy_rarity,trophy_types,prior_size,prior_rare,prior_mythic,prior_names,prior_creatures,first_rarity,source_event_type,premier_record,pack_multicolor,pack_colorless,pack_concentrated_colors,pack_cheap_spells,pack_expensive_spells,pack_nonland_spells,pack_creature_types,trophy_colors,trophy_mana_value,prior_colors,prior_multicolor,prior_cheap_creature,prior_expensive_spell,pack_best_strength,pack_top3_strength,pack_strength_gap,pack_strong_count,pack_exceptional_count,pack_strong_common,pack_weak_rare_strong_common,trophy_strongest,trophy_passed_stronger,first_exceptional) SELECT * FROM incoming
   ON CONFLICT(puzzle_id,attribute_version) DO UPDATE SET metadata_sha256=excluded.metadata_sha256,
     strength_version=excluded.strength_version,
     strength_sha256=excluded.strength_sha256,
     pack_size=excluded.pack_size,
     pack_common=excluded.pack_common,
     pack_uncommon=excluded.pack_uncommon,
     pack_rare=excluded.pack_rare,
     pack_mythic=excluded.pack_mythic,
     pack_special=excluded.pack_special,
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
     pack_multicolor=excluded.pack_multicolor,
     pack_colorless=excluded.pack_colorless,
     pack_concentrated_colors=excluded.pack_concentrated_colors,
     pack_cheap_spells=excluded.pack_cheap_spells,
     pack_expensive_spells=excluded.pack_expensive_spells,
     pack_nonland_spells=excluded.pack_nonland_spells,
     pack_creature_types=excluded.pack_creature_types,
     trophy_colors=excluded.trophy_colors,
     trophy_mana_value=excluded.trophy_mana_value,
     prior_colors=excluded.prior_colors,
     prior_multicolor=excluded.prior_multicolor,
     prior_cheap_creature=excluded.prior_cheap_creature,
     prior_expensive_spell=excluded.prior_expensive_spell,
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
   WHERE ROW(old.metadata_sha256,old.strength_version,old.strength_sha256,old.pack_size,old.pack_common,old.pack_uncommon,old.pack_rare,old.pack_mythic,old.pack_special,old.pack_names,old.pack_creatures,old.pack_planeswalkers,old.pack_nonbasic_lands,old.trophy_name,old.trophy_rarity,old.trophy_types,old.prior_size,old.prior_rare,old.prior_mythic,old.prior_names,old.prior_creatures,old.first_rarity,old.source_event_type,old.premier_record,old.pack_multicolor,old.pack_colorless,old.pack_concentrated_colors,old.pack_cheap_spells,old.pack_expensive_spells,old.pack_nonland_spells,old.pack_creature_types,old.trophy_colors,old.trophy_mana_value,old.prior_colors,old.prior_multicolor,old.prior_cheap_creature,old.prior_expensive_spell,old.pack_best_strength,old.pack_top3_strength,old.pack_strength_gap,old.pack_strong_count,old.pack_exceptional_count,old.pack_strong_common,old.pack_weak_rare_strong_common,old.trophy_strongest,old.trophy_passed_stronger,old.first_exceptional) IS DISTINCT FROM ROW(excluded.metadata_sha256,excluded.strength_version,excluded.strength_sha256,excluded.pack_size,excluded.pack_common,excluded.pack_uncommon,excluded.pack_rare,excluded.pack_mythic,excluded.pack_special,excluded.pack_names,excluded.pack_creatures,excluded.pack_planeswalkers,excluded.pack_nonbasic_lands,excluded.trophy_name,excluded.trophy_rarity,excluded.trophy_types,excluded.prior_size,excluded.prior_rare,excluded.prior_mythic,excluded.prior_names,excluded.prior_creatures,excluded.first_rarity,excluded.source_event_type,excluded.premier_record,excluded.pack_multicolor,excluded.pack_colorless,excluded.pack_concentrated_colors,excluded.pack_cheap_spells,excluded.pack_expensive_spells,excluded.pack_nonland_spells,excluded.pack_creature_types,excluded.trophy_colors,excluded.trophy_mana_value,excluded.prior_colors,excluded.prior_multicolor,excluded.prior_cheap_creature,excluded.prior_expensive_spell,excluded.pack_best_strength,excluded.pack_top3_strength,excluded.pack_strength_gap,excluded.pack_strong_count,excluded.pack_exceptional_count,excluded.pack_strong_common,excluded.pack_weak_rare_strong_common,excluded.trophy_strongest,excluded.trophy_passed_stronger,excluded.first_exceptional)
   RETURNING 1
 ) SELECT count(*)::int INTO n FROM written;
 IF n>0 THEN DELETE FROM draft_run_filtered_practice_ready WHERE set_id=selected_set; END IF;
 RETURN n;
END
$fn$;

CREATE OR REPLACE FUNCTION pack1_write_filtered_practice_decks(selected_set text,catalog_digest text,records jsonb)
RETURNS integer LANGUAGE plpgsql VOLATILE AS $fn$
DECLARE n integer;
BEGIN
 IF selected_set IS NULL OR selected_set !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    OR (catalog_digest IS NOT NULL AND catalog_digest !~ '^[a-f0-9]{64}$')
    OR jsonb_typeof(records) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid filtered Practice deck batch'; END IF;
 IF jsonb_array_length(records)>2000 THEN RAISE EXCEPTION 'Filtered Practice deck batch exceeds 2000'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('filtered-practice:'||selected_set,0));
 WITH incoming AS (
   SELECT selected_set AS set_id,source_draft_hash,source_event_type,'filtered-practice-facts-v2'::text attribute_version,catalog_digest AS catalog_sha256,deck_names,main_colors,splash_colors
   FROM jsonb_to_recordset(records) AS x(source_draft_hash text,source_event_type text,deck_names text[],main_colors smallint,splash_colors smallint)
 ), written AS (
   INSERT INTO draft_run_filtered_practice_decks AS old(set_id,source_draft_hash,source_event_type,attribute_version,catalog_sha256,deck_names,main_colors,splash_colors)
   SELECT * FROM incoming
   ON CONFLICT(set_id,source_draft_hash,source_event_type,attribute_version) DO UPDATE SET catalog_sha256=excluded.catalog_sha256,deck_names=excluded.deck_names,main_colors=excluded.main_colors,splash_colors=excluded.splash_colors
   WHERE ROW(old.catalog_sha256,old.deck_names,old.main_colors,old.splash_colors) IS DISTINCT FROM ROW(excluded.catalog_sha256,excluded.deck_names,excluded.main_colors,excluded.splash_colors)
   RETURNING 1
 ) SELECT count(*)::int INTO n FROM written;
 IF n>0 THEN DELETE FROM draft_run_filtered_practice_ready WHERE set_id=selected_set; END IF;
 RETURN n;
END
$fn$;

CREATE OR REPLACE FUNCTION pack1_filter_strength_quintile(value numeric,cohort integer,c1 numeric,c2 numeric,c3 numeric,c4 numeric)
RETURNS smallint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $fn$
 SELECT CASE WHEN value IS NULL OR cohort IS NULL OR cohort<20 THEN NULL
  WHEN value<=c1 THEN 1 WHEN value<=c2 THEN 2 WHEN value<=c3 THEN 3 WHEN value<=c4 THEN 4 ELSE 5 END::smallint
$fn$;

CREATE OR REPLACE FUNCTION pack1_refresh_filtered_practice_set(snapshot bigint,expected_revision bigint,selected_set text,metadata_digest text,strength_digest text,catalog_digest text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE AS $fn$
DECLARE current_revision bigint; dv text; total integer; rated integer; groups integer; invalid integer;
BEGIN
 IF selected_set IS NULL OR metadata_digest IS NULL OR metadata_digest !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid filtered Practice readiness scope'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('filtered-practice:'||selected_set,0));
 SELECT revision INTO current_revision FROM draft_run_serving_revision WHERE singleton FOR SHARE;
 IF current_revision IS DISTINCT FROM expected_revision THEN RAISE EXCEPTION 'Filtered Practice serving revision changed' USING ERRCODE='40001'; END IF;
 SELECT difficulty_version INTO dv FROM draft_run_serving_snapshots WHERE id=snapshot AND revision=expected_revision;
 IF dv IS NULL THEN RAISE EXCEPTION 'Unknown filtered Practice serving snapshot'; END IF;
 -- Aggregate complete scope; avoid a pathological LIMIT 1 outer-join plan.
 WITH scoped AS MATERIALIZED (
   SELECT puzzle_id,set_id,source_draft_hash FROM draft_run_serving_inventory
   WHERE snapshot_id=snapshot AND set_id=selected_set
 )
 SELECT count(*)::int,count(a.pack_top3_strength)::int,
   count(*) FILTER(WHERE a.puzzle_id IS NULL OR a.metadata_sha256 IS DISTINCT FROM metadata_digest
     OR a.strength_sha256 IS DISTINCT FROM strength_digest OR r.puzzle_id IS NULL OR f.puzzle_id IS NULL
     OR (a.source_event_type IS NOT NULL AND (d.source_draft_hash IS NULL OR d.catalog_sha256 IS DISTINCT FROM catalog_digest)))::int
 INTO total,rated,invalid
 FROM scoped i
 LEFT JOIN draft_run_filtered_practice_facts a ON a.puzzle_id=i.puzzle_id COLLATE "default" AND a.attribute_version='filtered-practice-facts-v2'
 LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=i.puzzle_id COLLATE "default" AND r.difficulty_version=dv
 LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=i.puzzle_id COLLATE "default" AND f.feature_version='stakes-v1'
 LEFT JOIN draft_run_filtered_practice_decks d ON d.set_id=i.set_id AND d.source_draft_hash=i.source_draft_hash AND d.source_event_type=a.source_event_type AND d.attribute_version='filtered-practice-facts-v2';
 IF total=0 OR invalid>0 THEN RAISE EXCEPTION 'Incomplete or stale filtered Practice attributes'; END IF;
 -- Only the changed set is refreshed. Tied values share their midpoint rank;
 -- empty lower quintiles have NULL cutoffs. Unrated offers remain unknown.
 DELETE FROM draft_run_filtered_practice_cutoffs WHERE snapshot_id=snapshot AND set_id=selected_set AND attribute_version='filtered-practice-facts-v2';
 WITH grouped AS (
   SELECT a.source_event_type,i.pick_number,a.pack_top3_strength AS strength,count(*)::bigint AS ties
   FROM draft_run_serving_inventory i JOIN draft_run_filtered_practice_facts a ON a.puzzle_id=i.puzzle_id COLLATE "default" AND a.attribute_version='filtered-practice-facts-v2'
   WHERE i.snapshot_id=snapshot AND i.set_id=selected_set AND a.source_event_type IS NOT NULL AND a.pack_top3_strength IS NOT NULL AND a.strength_sha256 IS NOT NULL
   GROUP BY a.source_event_type,i.pick_number,a.pack_top3_strength
 ), ranks AS (
   SELECT *,sum(ties) OVER(PARTITION BY source_event_type,pick_number) AS cohort,
     coalesce(sum(ties) OVER(PARTITION BY source_event_type,pick_number ORDER BY strength ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS before_ties
   FROM grouped
 ), quintiles AS (
   SELECT *,CASE WHEN cohort>=20 THEN least(5,1+floor(5*(before_ties+ties/2.0)/cohort))::smallint END AS quintile
   FROM ranks
 )
 INSERT INTO draft_run_filtered_practice_cutoffs(snapshot_id,set_id,source_event_type,pick_number,attribute_version,strength_sha256,cohort_size,cutoff_1,cutoff_2,cutoff_3,cutoff_4)
 SELECT snapshot,selected_set,source_event_type,pick_number,'filtered-practice-facts-v2',strength_digest,max(cohort)::int,
   max(strength) FILTER(WHERE quintile<=1),max(strength) FILTER(WHERE quintile<=2),max(strength) FILTER(WHERE quintile<=3),max(strength) FILTER(WHERE quintile<=4)
 FROM quintiles GROUP BY source_event_type,pick_number;
 GET DIAGNOSTICS groups=ROW_COUNT;
 INSERT INTO draft_run_filtered_practice_ready(snapshot_id,set_id,attribute_version,revision,metadata_sha256,strength_sha256,catalog_sha256,scored_picks,strength_rated_picks)
 VALUES(snapshot,selected_set,'filtered-practice-facts-v2',expected_revision,metadata_digest,strength_digest,catalog_digest,total,rated)
 ON CONFLICT(snapshot_id,set_id,attribute_version) DO UPDATE SET revision=excluded.revision,metadata_sha256=excluded.metadata_sha256,strength_sha256=excluded.strength_sha256,catalog_sha256=excluded.catalog_sha256,scored_picks=excluded.scored_picks,strength_rated_picks=excluded.strength_rated_picks;
 RETURN jsonb_build_object('scoredPicks',total,'strengthRatedPicks',rated,'cutoffGroups',groups);
END
$fn$;
