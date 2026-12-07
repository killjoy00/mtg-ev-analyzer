-- Private bounded batch writers and atomic per-set publication (#1992).
-- Publication writes facts/decks (offline, pinned inputs), then refreshes each
-- set for a serving snapshot: validate, compute strength cutoffs, build the
-- match matrix and search values, and only then mark the set ready.
CREATE OR REPLACE FUNCTION pack1_write_filtered_practice_facts(selected_set text,metadata_digest text,strength_digest text,records jsonb)
RETURNS integer LANGUAGE plpgsql VOLATILE AS $fn$
DECLARE n integer; fact_keys text[]; set_cols text; new_cols text; old_cols text; prepared jsonb;
BEGIN
 IF selected_set IS NULL OR selected_set !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR metadata_digest IS NULL OR metadata_digest !~ '^[a-f0-9]{64}$'
    OR (strength_digest IS NOT NULL AND strength_digest !~ '^[a-f0-9]{64}$')
    OR jsonb_typeof(records) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid filtered Practice fact batch'; END IF;
 IF jsonb_array_length(records)>2000 THEN RAISE EXCEPTION 'Filtered Practice batch exceeds 2000'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('filtered-practice:'||selected_set,0));
 SELECT array_agg(attname::text COLLATE "C" ORDER BY attname::text COLLATE "C") INTO fact_keys FROM pg_attribute
 WHERE attrelid='draft_run_filtered_practice_facts'::regclass AND attnum>0 AND NOT attisdropped
   AND attname NOT IN ('attribute_version','metadata_sha256','strength_version','strength_sha256');
 -- Each record carries exactly the derived keys. A renamed or missing key must
 -- fail here rather than silently store NULL.
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(records) x
   WHERE jsonb_typeof(x)<>'object' OR ARRAY(SELECT k FROM jsonb_object_keys(x) k ORDER BY k COLLATE "C")<>fact_keys) THEN
   RAISE EXCEPTION 'Filtered Practice fact records do not match the fact schema'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(records) x LEFT JOIN draft_run_verified_puzzles p ON p.puzzle_id=x->>'puzzle_id'
   WHERE p.puzzle_id IS NULL OR p.set_id IS DISTINCT FROM selected_set OR p.pack_number IS DISTINCT FROM 1) THEN
   RAISE EXCEPTION 'Fact batch includes a puzzle outside its set or Pack 1'; END IF;
 SELECT coalesce(jsonb_agg(x||jsonb_build_object('attribute_version','filtered-practice-facts-v3','metadata_sha256',metadata_digest,
   'strength_version',CASE WHEN strength_digest IS NOT NULL THEN 'gih-shrunk-400-v1' END,'strength_sha256',strength_digest)),'[]'::jsonb)
 INTO prepared FROM jsonb_array_elements(records) x;
 SELECT string_agg(quote_ident(c),',' ORDER BY c),string_agg('excluded.'||quote_ident(c),',' ORDER BY c),string_agg('old.'||quote_ident(c),',' ORDER BY c)
 INTO set_cols,new_cols,old_cols
 FROM unnest(array_remove(fact_keys,'puzzle_id')||ARRAY['metadata_sha256','strength_version','strength_sha256']) c;
 EXECUTE format($q$WITH incoming AS (SELECT * FROM jsonb_populate_recordset(NULL::draft_run_filtered_practice_facts,$1)),
   written AS (INSERT INTO draft_run_filtered_practice_facts AS old SELECT * FROM incoming
     ON CONFLICT(puzzle_id,attribute_version) DO UPDATE SET (%1$s)=ROW(%2$s) WHERE ROW(%3$s) IS DISTINCT FROM ROW(%2$s) RETURNING 1)
   SELECT count(*)::int FROM written$q$,set_cols,new_cols,old_cols) INTO n USING prepared;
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
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(records) x WHERE jsonb_typeof(x)<>'object'
   OR ARRAY(SELECT k FROM jsonb_object_keys(x) k ORDER BY k COLLATE "C")<>ARRAY['deck_names','main_colors','source_draft_hash','source_event_type','splash_colors']) THEN
   RAISE EXCEPTION 'Filtered Practice deck records do not match the deck schema'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('filtered-practice:'||selected_set,0));
 WITH incoming AS (
   SELECT selected_set AS set_id,source_draft_hash,source_event_type,'filtered-practice-facts-v3'::text attribute_version,catalog_digest AS catalog_sha256,deck_names,main_colors,splash_colors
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

-- Columns that complete processing always fills. NULL here means missing or
-- wrong card metadata, an unidentified trophy pick or a bad record: fix the
-- inputs. Missing trophy decks, unrated cards and unknown records are genuine
-- historical gaps; they are allowed and only leave affected picks out of those filters.
CREATE OR REPLACE FUNCTION pack1_filtered_practice_required_columns()
RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $fn$
 SELECT ARRAY['pack_size','pack_common','pack_uncommon','pack_rare','pack_mythic','pack_special','pack_names','pack_creatures',
  'pack_planeswalkers','pack_nonbasic_lands','trophy_name','trophy_rarity','trophy_types','prior_size','prior_rare','prior_mythic',
  'prior_names','prior_creatures','source_event_type','pack_multicolor','pack_colorless','pack_color_spells','pack_cheap_spells',
  'pack_expensive_spells','pack_nonland_spells','pack_creature_types','trophy_colors','trophy_mana_value','prior_colors',
  'prior_multicolor','prior_cheap_creature','prior_expensive_spell','strength_sha256']
$fn$;

CREATE OR REPLACE FUNCTION pack1_refresh_filtered_practice_set(snapshot bigint,expected_revision bigint,selected_set text,metadata_digest text,strength_digest text,catalog_digest text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE AS $fn$
DECLARE current_revision bigint; dv text; total integer; eligible integer; rated integer; groups integer; invalid integer; built integer; deck_gaps integer; gaps jsonb; draft_picks integer;
BEGIN
 IF selected_set IS NULL OR metadata_digest IS NULL OR metadata_digest !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid filtered Practice readiness scope'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('filtered-practice:'||selected_set,0));
 SELECT revision INTO current_revision FROM draft_run_serving_revision WHERE singleton FOR SHARE;
 IF current_revision IS DISTINCT FROM expected_revision THEN RAISE EXCEPTION 'Filtered Practice serving revision changed' USING ERRCODE='40001'; END IF;
 SELECT difficulty_version INTO dv FROM draft_run_serving_snapshots WHERE id=snapshot AND revision=expected_revision;
 IF dv IS NULL THEN RAISE EXCEPTION 'Unknown filtered Practice serving snapshot'; END IF;
 DELETE FROM draft_run_filtered_practice_ready WHERE snapshot_id=snapshot AND set_id=selected_set;
 -- Every pick has current facts (same pinned inputs), a rating, selection
 -- features and an explicit deck row (possibly a recorded gap).
 WITH scoped AS MATERIALIZED (
   SELECT puzzle_id,set_id,source_draft_hash FROM draft_run_serving_inventory
   WHERE snapshot_id=snapshot AND set_id=selected_set
 )
 SELECT count(*)::int,count(a.pack_top3_strength)::int,
   count(*) FILTER(WHERE a.puzzle_id IS NULL OR a.metadata_sha256 IS DISTINCT FROM metadata_digest
     OR a.strength_sha256 IS DISTINCT FROM strength_digest OR r.puzzle_id IS NULL OR f.puzzle_id IS NULL
     OR (a.source_event_type IS NOT NULL AND (d.source_draft_hash IS NULL OR d.catalog_sha256 IS DISTINCT FROM catalog_digest)))::int,
   count(*) FILTER(WHERE d.source_draft_hash IS NOT NULL AND d.deck_names IS NULL)::int
 INTO total,rated,invalid,deck_gaps
 FROM scoped i
 LEFT JOIN draft_run_filtered_practice_facts a ON a.puzzle_id=i.puzzle_id COLLATE "default" AND a.attribute_version='filtered-practice-facts-v3'
 LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=i.puzzle_id COLLATE "default" AND r.difficulty_version=dv
 LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=i.puzzle_id COLLATE "default" AND f.feature_version='stakes-v1'
 LEFT JOIN draft_run_filtered_practice_decks d ON d.set_id=i.set_id AND d.source_draft_hash=i.source_draft_hash AND d.source_event_type=a.source_event_type AND d.attribute_version='filtered-practice-facts-v3';
 IF total=0 OR invalid>0 THEN RAISE EXCEPTION 'Incomplete or stale filtered Practice attributes' USING DETAIL=format('%s of %s picks lack current facts, ratings, features or deck rows',invalid,total); END IF;
 -- Incomplete processing blocks the set; report which facts are missing.
 EXECUTE (SELECT 'SELECT jsonb_strip_nulls(jsonb_build_object('||string_agg(format('%L,nullif(count(*) FILTER(WHERE a.%I IS NULL),0)',c,c),',')||
     ',''first_rarity'',nullif(count(*) FILTER(WHERE a.prior_size>0 AND a.first_rarity IS NULL),0)))'||
     ' FROM draft_run_serving_inventory i JOIN draft_run_filtered_practice_facts a ON a.puzzle_id=i.puzzle_id COLLATE "default" AND a.attribute_version=''filtered-practice-facts-v3'''||
     ' WHERE i.snapshot_id=$1 AND i.set_id=$2'
   FROM unnest(pack1_filtered_practice_required_columns()) c)
 INTO gaps USING snapshot,selected_set;
 IF gaps<>'{}'::jsonb THEN RAISE EXCEPTION 'Filtered Practice processing is incomplete for %',selected_set USING DETAIL=gaps::text; END IF;
 -- Tied values share their midpoint rank; empty lower quintiles have NULL
 -- cutoffs. Unrated offers remain unknown.
 DELETE FROM draft_run_filtered_practice_cutoffs WHERE snapshot_id=snapshot AND set_id=selected_set AND attribute_version='filtered-practice-facts-v3';
 WITH grouped AS (
   SELECT a.source_event_type,i.pick_number,a.pack_top3_strength AS strength,count(*)::bigint AS ties
   FROM draft_run_serving_inventory i JOIN draft_run_filtered_practice_facts a ON a.puzzle_id=i.puzzle_id COLLATE "default" AND a.attribute_version='filtered-practice-facts-v3'
   WHERE i.snapshot_id=snapshot AND i.set_id=selected_set AND pack1_filtered_practice_eligible_pick(i.set_id,i.pick_number)
     AND a.source_event_type IS NOT NULL AND a.pack_top3_strength IS NOT NULL AND a.strength_sha256 IS NOT NULL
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
 SELECT snapshot,selected_set,source_event_type,pick_number,'filtered-practice-facts-v3',strength_digest,max(cohort)::int,
   max(strength) FILTER(WHERE quintile<=1),max(strength) FILTER(WHERE quintile<=2),max(strength) FILTER(WHERE quintile<=3),max(strength) FILTER(WHERE quintile<=4)
 FROM quintiles GROUP BY source_event_type,pick_number;
 GET DIAGNOSTICS groups=ROW_COUNT;
 SELECT count(*)::int INTO eligible FROM draft_run_serving_inventory
 WHERE snapshot_id=snapshot AND set_id=selected_set AND pack1_filtered_practice_eligible_pick(set_id,pick_number);
 built:=pack1_build_filtered_practice_matrix(snapshot,selected_set,dv);
 IF built IS DISTINCT FROM eligible OR eligible=0 THEN RAISE EXCEPTION 'Filtered Practice matrix is incomplete for %',selected_set USING DETAIL=format('%s of %s eligible picks',built,eligible); END IF;
 DELETE FROM draft_run_filtered_practice_values WHERE snapshot_id=snapshot AND set_id=selected_set;
 INSERT INTO draft_run_filtered_practice_values(snapshot_id,set_id,kind,value,picks)
 SELECT snapshot,selected_set,kind,value,count(*)::int FROM (
   SELECT DISTINCT m.puzzle_id,'card'::text AS kind,v AS value
   FROM draft_run_filtered_practice_matrix m
   JOIN draft_run_filtered_practice_facts a ON a.puzzle_id=m.puzzle_id AND a.attribute_version='filtered-practice-facts-v3'
   LEFT JOIN draft_run_filtered_practice_decks d ON d.set_id=m.set_id AND d.source_draft_hash=m.source_draft_hash AND d.source_event_type=m.source_event_type AND d.attribute_version='filtered-practice-facts-v3'
   CROSS JOIN LATERAL unnest(a.pack_names||a.prior_names||coalesce(d.deck_names,'{}'::text[])) v
   WHERE m.snapshot_id=snapshot AND m.set_id=selected_set
   UNION ALL
   SELECT DISTINCT m.puzzle_id,'creature-type',v
   FROM draft_run_filtered_practice_matrix m
   JOIN draft_run_filtered_practice_facts a ON a.puzzle_id=m.puzzle_id AND a.attribute_version='filtered-practice-facts-v3'
   CROSS JOIN LATERAL unnest(a.pack_creature_types) v
   WHERE m.snapshot_id=snapshot AND m.set_id=selected_set
 ) x GROUP BY kind,value;
 -- The most picks any one draft has bounds how many matching picks requests
 -- must read to be sure of eight different drafts.
 SELECT max(n)::int INTO draft_picks FROM (SELECT count(*) n FROM draft_run_filtered_practice_matrix WHERE snapshot_id=snapshot AND set_id=selected_set GROUP BY source_key) x;
 INSERT INTO draft_run_filtered_practice_ready(snapshot_id,set_id,attribute_version,revision,layout_sha256,metadata_sha256,strength_sha256,catalog_sha256,scored_picks,matrix_picks,strength_rated_picks,deck_gap_picks,max_draft_picks)
 VALUES(snapshot,selected_set,'filtered-practice-facts-v3',expected_revision,pack1_filtered_practice_layout(),metadata_digest,strength_digest,catalog_digest,total,built,rated,deck_gaps,draft_picks);
 RETURN jsonb_build_object('scoredPicks',total,'matrixPicks',built,'strengthRatedPicks',rated,'deckGapPicks',deck_gaps,'maxDraftPicks',draft_picks,'cutoffGroups',groups,'layout',pack1_filtered_practice_layout());
END
$fn$;

-- Publication hook for a new serving snapshot: facts are per pick, so a new
-- snapshot only needs cutoffs, the matrix and values rebuilt from the stored
-- facts' own pinned digests. Each set succeeds or fails independently.
CREATE OR REPLACE FUNCTION pack1_refresh_filtered_practice_snapshot(snapshot bigint,expected_revision bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE AS $fn$
DECLARE s record; result jsonb:='{}'::jsonb; outcome jsonb;
BEGIN
 FOR s IN
   SELECT i.set_id,count(DISTINCT a.metadata_sha256) AS metadata_versions,min(a.metadata_sha256) AS metadata_sha256,
     count(DISTINCT a.strength_sha256) AS strength_versions,min(a.strength_sha256) AS strength_sha256,
     count(DISTINCT d.catalog_sha256) AS catalog_versions,min(d.catalog_sha256) AS catalog_sha256
   FROM draft_run_serving_inventory i
   LEFT JOIN draft_run_filtered_practice_facts a ON a.puzzle_id=i.puzzle_id COLLATE "default" AND a.attribute_version='filtered-practice-facts-v3'
   LEFT JOIN draft_run_filtered_practice_decks d ON d.set_id=i.set_id AND d.source_draft_hash=i.source_draft_hash AND d.source_event_type=a.source_event_type AND d.attribute_version='filtered-practice-facts-v3'
   WHERE i.snapshot_id=snapshot GROUP BY i.set_id ORDER BY i.set_id
 LOOP
   IF s.metadata_versions<>1 OR s.strength_versions>1 OR s.catalog_versions>1 THEN
     result:=result||jsonb_build_object(s.set_id,jsonb_build_object('error','Facts are missing or come from mixed inputs; rescore this set.'));
     CONTINUE;
   END IF;
   BEGIN
     outcome:=pack1_refresh_filtered_practice_set(snapshot,expected_revision,s.set_id,s.metadata_sha256,s.strength_sha256,s.catalog_sha256);
   EXCEPTION WHEN OTHERS THEN
     outcome:=jsonb_build_object('error',SQLERRM);
   END;
   result:=result||jsonb_build_object(s.set_id,outcome);
 END LOOP;
 RETURN result;
END
$fn$;
