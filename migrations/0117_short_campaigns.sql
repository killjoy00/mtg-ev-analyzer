-- Private publishing queue. Never grant browser roles access to the underlying records.
CREATE TABLE IF NOT EXISTS public.pack1_short_campaigns (
  name text PRIMARY KEY,
  manifest_hash text NOT NULL CHECK (manifest_hash ~ '^[a-f0-9]{64}$'),
  buckets jsonb NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  paused text[] NOT NULL DEFAULT '{}',
  checks jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.pack1_short_posts (
  delivery text PRIMARY KEY,
  campaign text NOT NULL REFERENCES public.pack1_short_campaigns(name),
  clip text NOT NULL, title text NOT NULL, bucket smallint NOT NULL CHECK (bucket > 0),
  channel text NOT NULL CHECK(channel IN ('youtube','instagram','facebook','discord','tiktok','bluesky','reply')),
  caption text NOT NULL, description text, tracking text,
  media_hash text CHECK(media_hash ~ '^[a-f0-9]{64}$'), media_bytes integer,
  parent text REFERENCES public.pack1_short_posts(delivery),
  ai boolean, approved boolean NOT NULL DEFAULT false, held boolean NOT NULL DEFAULT false,
  due timestamptz NOT NULL, actual timestamptz, checked timestamptz,
  state text NOT NULL DEFAULT 'planned' CHECK(state IN ('planned','sending','pending','published','review','failed')),
  attempt uuid, provider_id text, link text, diagnostic text,
  UNIQUE(campaign,clip,channel),
  UNIQUE(channel,provider_id),
  CHECK ((channel='reply')=(parent IS NOT NULL)),
  CHECK (channel='reply' OR (media_hash IS NOT NULL AND media_bytes IS NOT NULL AND media_bytes>0)),
  CHECK (state<>'published' OR (actual IS NOT NULL AND provider_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS pack1_short_due ON public.pack1_short_posts(state,due);
CREATE TABLE IF NOT EXISTS public.pack1_short_samples (
  delivery text NOT NULL REFERENCES public.pack1_short_posts(delivery),
  age integer NOT NULL CHECK(age IN (24,168,672)),
  observed timestamptz NOT NULL, source text NOT NULL,
  views bigint CHECK(views>=0), likes bigint CHECK(likes>=0), comments bigint CHECK(comments>=0), shares bigint CHECK(shares>=0),
  reason text, PRIMARY KEY(delivery,age)
);
REVOKE ALL ON public.pack1_short_campaigns, public.pack1_short_posts, public.pack1_short_samples FROM PUBLIC;
ALTER TABLE public.pack1_short_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pack1_short_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pack1_short_samples ENABLE ROW LEVEL SECURITY;
