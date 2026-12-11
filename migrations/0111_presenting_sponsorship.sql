-- Additive; does not enable delivery or book any campaign.
ALTER TABLE public.pack1_sponsorship_campaigns ADD COLUMN presentation jsonb;
-- statement
ALTER TABLE public.pack1_sponsorship_campaigns
  DROP CONSTRAINT pack1_sponsorship_campaigns_inventory_check,
  ADD CONSTRAINT pack1_sponsorship_inventory_v2 CHECK(
    cardinality(inventory) BETWEEN 1 AND 9 AND array_ndims(inventory)=1
    AND array_position(inventory,NULL) IS NULL
    AND inventory <@ ARRAY['home_banner','format_home:mixed','daily_result:mixed','format_home:powered-cube','daily_result:powered-cube','format_home:latest','daily_result:latest','presenting_home','leaderboard']::text[]),
  ADD CONSTRAINT pack1_presenting_sponsorship_scope CHECK(
    CASE WHEN presentation IS NULL THEN NOT ('presenting_home'=ANY(inventory) OR 'leaderboard'=ANY(inventory))
    ELSE jsonb_typeof(presentation)='object'
      AND coalesce(presentation->>'variant','')='presenting-v1'
      AND coalesce(presentation->>'desktop_banner_path','') ~ '^/assets/sponsors/[a-z0-9][a-z0-9_-]{0,110}\.(png|webp|jpg|jpeg)$'
      AND coalesce(presentation->>'mobile_banner_path','') ~ '^/assets/sponsors/[a-z0-9][a-z0-9_-]{0,110}\.(png|webp|jpg|jpeg)$'
      AND inventory @> ARRAY['home_banner','format_home:mixed','daily_result:mixed','format_home:powered-cube','daily_result:powered-cube','format_home:latest','daily_result:latest','presenting_home']::text[]
    END),
  ADD CONSTRAINT pack1_sponsorship_presenting_home_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'presenting_home'=ANY(inventory)),
  ADD CONSTRAINT pack1_sponsorship_leaderboard_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'leaderboard'=ANY(inventory));
