-- Direct sponsorship inventory and owner audit records. No delivery is enabled.
-- One row per campaign; independent, partial exclusion constraints use built-in
-- range GiST operators (no btree_gist extension needed). They arbitrate
-- concurrent writes, not just an application-side preflight.
CREATE TABLE IF NOT EXISTS public.pack1_sponsorship_campaigns (
  id uuid PRIMARY KEY,
  revision integer NOT NULL DEFAULT 1 CHECK(revision>=1),
  state text NOT NULL CHECK(state IN ('draft','scheduled','paused','archived')),
  sponsor text NOT NULL CHECK(length(sponsor) BETWEEN 1 AND 80),
  message text NOT NULL CHECK(length(message)<=140),
  cta text NOT NULL CHECK(length(cta) BETWEEN 1 AND 40),
  destination text NOT NULL CHECK(length(destination)<=2048 AND destination ~ '^https://'),
  logo_path text NOT NULL CHECK(length(logo_path)<=65536 AND (logo_path ~ '^/assets/sponsors/[a-z0-9][a-z0-9_-]{0,110}\.(png|webp|jpg|jpeg)
  starts_at timestamptz(3) NOT NULL,
  ends_at timestamptz(3) NOT NULL,
  inventory text[] NOT NULL,
  price_cents integer NOT NULL CHECK(price_cents BETWEEN 0 AND 100000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(isfinite(starts_at) AND isfinite(ends_at) AND starts_at<ends_at),
  CHECK(cardinality(inventory) BETWEEN 1 AND 7 AND array_ndims(inventory)=1
    AND array_position(inventory,NULL) IS NULL
    AND inventory <@ ARRAY['home_banner','format_home:mixed','daily_result:mixed','format_home:powered-cube','daily_result:powered-cube','format_home:latest','daily_result:latest']::text[]),
  CONSTRAINT pack1_sponsorship_slot_1_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'home_banner'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_2_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'format_home:mixed'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_3_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'daily_result:mixed'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_4_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'format_home:powered-cube'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_5_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'daily_result:powered-cube'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_6_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'format_home:latest'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_7_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'daily_result:latest'=ANY(inventory))
);
-- statement
CREATE INDEX IF NOT EXISTS pack1_sponsorship_campaigns_updated_idx
  ON public.pack1_sponsorship_campaigns(updated_at DESC,id);
-- statement
CREATE TABLE IF NOT EXISTS public.pack1_sponsorship_campaign_events (
  campaign_id uuid NOT NULL REFERENCES public.pack1_sponsorship_campaigns(id),
  revision integer NOT NULL CHECK(revision>=1),
  action text NOT NULL CHECK(action IN ('create','update')),
  owner_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(campaign_id,revision)
);
-- statement
REVOKE ALL ON public.pack1_sponsorship_campaigns,public.pack1_sponsorship_campaign_events FROM PUBLIC;
 OR logo_path ~ '^data:image/png;base64,[A-Za-z0-9+/]+={0,2}
  starts_at timestamptz(3) NOT NULL,
  ends_at timestamptz(3) NOT NULL,
  inventory text[] NOT NULL,
  price_cents integer NOT NULL CHECK(price_cents BETWEEN 0 AND 100000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(isfinite(starts_at) AND isfinite(ends_at) AND starts_at<ends_at),
  CHECK(cardinality(inventory) BETWEEN 1 AND 7 AND array_ndims(inventory)=1
    AND array_position(inventory,NULL) IS NULL
    AND inventory <@ ARRAY['home_banner','format_home:mixed','daily_result:mixed','format_home:powered-cube','daily_result:powered-cube','format_home:latest','daily_result:latest']::text[]),
  CONSTRAINT pack1_sponsorship_slot_1_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'home_banner'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_2_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'format_home:mixed'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_3_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'daily_result:mixed'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_4_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'format_home:powered-cube'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_5_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'daily_result:powered-cube'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_6_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'format_home:latest'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_7_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'daily_result:latest'=ANY(inventory))
);
-- statement
CREATE INDEX IF NOT EXISTS pack1_sponsorship_campaigns_updated_idx
  ON public.pack1_sponsorship_campaigns(updated_at DESC,id);
-- statement
CREATE TABLE IF NOT EXISTS public.pack1_sponsorship_campaign_events (
  campaign_id uuid NOT NULL REFERENCES public.pack1_sponsorship_campaigns(id),
  revision integer NOT NULL CHECK(revision>=1),
  action text NOT NULL CHECK(action IN ('create','update')),
  owner_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(campaign_id,revision)
);
-- statement
REVOKE ALL ON public.pack1_sponsorship_campaigns,public.pack1_sponsorship_campaign_events FROM PUBLIC;
)),
  starts_at timestamptz(3) NOT NULL,
  ends_at timestamptz(3) NOT NULL,
  inventory text[] NOT NULL,
  price_cents integer NOT NULL CHECK(price_cents BETWEEN 0 AND 100000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(isfinite(starts_at) AND isfinite(ends_at) AND starts_at<ends_at),
  CHECK(cardinality(inventory) BETWEEN 1 AND 7 AND array_ndims(inventory)=1
    AND array_position(inventory,NULL) IS NULL
    AND inventory <@ ARRAY['home_banner','format_home:mixed','daily_result:mixed','format_home:powered-cube','daily_result:powered-cube','format_home:latest','daily_result:latest']::text[]),
  CONSTRAINT pack1_sponsorship_slot_1_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'home_banner'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_2_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'format_home:mixed'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_3_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'daily_result:mixed'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_4_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'format_home:powered-cube'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_5_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'daily_result:powered-cube'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_6_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'format_home:latest'=ANY(inventory)),
  CONSTRAINT pack1_sponsorship_slot_7_exclusive EXCLUDE USING gist
    (tstzrange(starts_at,ends_at,'[)') WITH &&)
    WHERE (state='scheduled' AND 'daily_result:latest'=ANY(inventory))
);
-- statement
CREATE INDEX IF NOT EXISTS pack1_sponsorship_campaigns_updated_idx
  ON public.pack1_sponsorship_campaigns(updated_at DESC,id);
-- statement
CREATE TABLE IF NOT EXISTS public.pack1_sponsorship_campaign_events (
  campaign_id uuid NOT NULL REFERENCES public.pack1_sponsorship_campaigns(id),
  revision integer NOT NULL CHECK(revision>=1),
  action text NOT NULL CHECK(action IN ('create','update')),
  owner_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(campaign_id,revision)
);
-- statement
REVOKE ALL ON public.pack1_sponsorship_campaigns,public.pack1_sponsorship_campaign_events FROM PUBLIC;

-- statement
-- Reuse existing gameplay analytics storage and deletion contract. A view ID
-- can contribute each event type once, including retried client writes.
CREATE UNIQUE INDEX IF NOT EXISTS analytics_sponsorship_view_event_uq
  ON public.analytics_events(event_name,(event_props->>'view_id'))
  WHERE event_name IN ('sponsor_eligible','sponsor_rendered','sponsor_viewable','sponsor_click');
-- statement
CREATE INDEX IF NOT EXISTS analytics_sponsorship_campaign_idx
  ON public.analytics_events((event_props->>'campaign_id'),created_at)
  WHERE event_name IN ('sponsor_eligible','sponsor_rendered','sponsor_viewable','sponsor_click');
