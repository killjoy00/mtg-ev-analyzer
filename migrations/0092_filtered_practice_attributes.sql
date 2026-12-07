-- Filtered (Custom) Practice facts, per-snapshot match matrix and readiness (#1992).
-- Draft migration; isolated CI only until the owner approves a release.
CREATE TABLE IF NOT EXISTS draft_run_filtered_practice_facts (
 puzzle_id text NOT NULL REFERENCES draft_run_verified_puzzles(puzzle_id) ON DELETE CASCADE,
 attribute_version text NOT NULL,
 metadata_sha256 text NOT NULL CHECK(metadata_sha256 ~ '^[a-f0-9]{64}$'),
 strength_version text,
 strength_sha256 text CHECK(strength_sha256 ~ '^[a-f0-9]{64}$'),
 pack_size smallint,
 pack_common smallint,
 pack_uncommon smallint,
 pack_rare smallint,
 pack_mythic smallint,
 pack_special smallint,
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
 pack_multicolor smallint,
 pack_colorless smallint,
 pack_color_spells smallint[],
 pack_cheap_spells smallint,
 pack_expensive_spells smallint,
 pack_nonland_spells smallint,
 pack_creature_types text[],
 trophy_colors smallint,
 trophy_mana_value numeric,
 prior_colors smallint,
 prior_multicolor boolean,
 prior_cheap_creature boolean,
 prior_expensive_spell boolean,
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
 PRIMARY KEY(puzzle_id,attribute_version),
 CHECK((strength_version IS NULL)=(strength_sha256 IS NULL)),
 CHECK(pack_size>0), CHECK(prior_size>=0),
 CHECK(trophy_colors BETWEEN 0 AND 31), CHECK(prior_colors BETWEEN 0 AND 31),
 -- White, blue, black, red, green counts among the pack's nonland cards.
 CHECK(pack_color_spells IS NULL OR (array_ndims(pack_color_spells)=1 AND array_length(pack_color_spells,1)=5 AND array_position(pack_color_spells,NULL) IS NULL)),
 CHECK(source_event_type IN ('PremierDraft','TradDraft')),
 CHECK(premier_record IS NULL OR (source_event_type IS NOT DISTINCT FROM 'PremierDraft' AND premier_record IN ('7-0','7-1','7-2')))
);

CREATE TABLE IF NOT EXISTS draft_run_filtered_practice_decks (
 set_id text NOT NULL,
 source_draft_hash text NOT NULL,
 source_event_type text NOT NULL CHECK(source_event_type IN ('PremierDraft','TradDraft')),
 attribute_version text NOT NULL,
 catalog_sha256 text CHECK(catalog_sha256 ~ '^[a-f0-9]{64}$'),
 -- NULL deck_names/colors: no deck was recorded for this trophy (a genuine
 -- historical gap). Deck filters leave such picks out; other filters still work.
 deck_names text[],
 main_colors smallint CHECK(main_colors BETWEEN 0 AND 31),
 splash_colors smallint CHECK(splash_colors BETWEEN 0 AND 31),
 PRIMARY KEY(set_id,source_draft_hash,source_event_type,attribute_version)
);

CREATE TABLE IF NOT EXISTS draft_run_filtered_practice_cutoffs (
 snapshot_id bigint NOT NULL REFERENCES draft_run_serving_snapshots(id) ON DELETE CASCADE,
 set_id text NOT NULL,
 source_event_type text NOT NULL CHECK(source_event_type IN ('PremierDraft','TradDraft')),
 pick_number smallint NOT NULL CHECK(pick_number BETWEEN 1 AND 11),
 attribute_version text NOT NULL,
 strength_sha256 text NOT NULL CHECK(strength_sha256 ~ '^[a-f0-9]{64}$'),
 cohort_size integer NOT NULL CHECK(cohort_size>0),
 cutoff_1 numeric, cutoff_2 numeric, cutoff_3 numeric, cutoff_4 numeric,
 PRIMARY KEY(snapshot_id,set_id,source_event_type,pick_number,attribute_version)
);

-- The per-snapshot match matrix (draft_run_filtered_practice_matrix) is created
-- by the generated 0094, so its columns always follow the filter layout.

CREATE TABLE IF NOT EXISTS draft_run_filtered_practice_values (
 snapshot_id bigint NOT NULL REFERENCES draft_run_serving_snapshots(id) ON DELETE CASCADE,
 set_id text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('card','creature-type')),
 value text NOT NULL CHECK(length(value) BETWEEN 1 AND 256),
 picks integer NOT NULL CHECK(picks>0),
 PRIMARY KEY(snapshot_id,kind,set_id,value)
);

CREATE TABLE IF NOT EXISTS draft_run_filtered_practice_ready (
 snapshot_id bigint NOT NULL REFERENCES draft_run_serving_snapshots(id) ON DELETE CASCADE,
 set_id text NOT NULL,
 attribute_version text NOT NULL,
 revision bigint NOT NULL,
 layout_sha256 text NOT NULL CHECK(layout_sha256 ~ '^[a-f0-9]{64}$'),
 metadata_sha256 text NOT NULL CHECK(metadata_sha256 ~ '^[a-f0-9]{64}$'),
 strength_sha256 text NOT NULL CHECK(strength_sha256 ~ '^[a-f0-9]{64}$'),
 catalog_sha256 text CHECK(catalog_sha256 ~ '^[a-f0-9]{64}$'),
 scored_picks integer NOT NULL CHECK(scored_picks>0),
 matrix_picks integer NOT NULL CHECK(matrix_picks BETWEEN 1 AND scored_picks),
 strength_rated_picks integer NOT NULL CHECK(strength_rated_picks BETWEEN 0 AND scored_picks),
 deck_gap_picks integer NOT NULL CHECK(deck_gap_picks BETWEEN 0 AND scored_picks),
 max_draft_picks integer NOT NULL CHECK(max_draft_picks BETWEEN 1 AND matrix_picks),
 PRIMARY KEY(snapshot_id,set_id,attribute_version)
);

CREATE INDEX IF NOT EXISTS filtered_practice_facts_pack_names_idx ON draft_run_filtered_practice_facts USING gin(pack_names);
CREATE INDEX IF NOT EXISTS filtered_practice_facts_prior_names_idx ON draft_run_filtered_practice_facts USING gin(prior_names);
CREATE INDEX IF NOT EXISTS filtered_practice_facts_creature_types_idx ON draft_run_filtered_practice_facts USING gin(pack_creature_types);
CREATE INDEX IF NOT EXISTS filtered_practice_decks_names_idx ON draft_run_filtered_practice_decks USING gin(deck_names);
CREATE INDEX IF NOT EXISTS filtered_practice_facts_trophy_name_idx ON draft_run_filtered_practice_facts(attribute_version,trophy_name);
