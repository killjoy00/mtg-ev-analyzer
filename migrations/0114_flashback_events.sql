-- Issue 1808: Flashback Draft dates managed in Admin instead of a checked-in
-- file. Inclusive Pacific game days; at most one event on any day. Seeded with
-- the four owner-approved January 2027 events that 0113 shipped with.
CREATE TABLE IF NOT EXISTS public.pack1_flashback_events (
  id uuid PRIMARY KEY,
  revision integer NOT NULL DEFAULT 1 CHECK(revision>=1),
  set_id text NOT NULL CHECK(set_id ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  short_name text NOT NULL CHECK(length(short_name) BETWEEN 1 AND 40 AND short_name=btrim(short_name)),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(isfinite(starts_on) AND isfinite(ends_on) AND starts_on<=ends_on AND ends_on-starts_on<=27),
  CONSTRAINT pack1_flashback_events_one_per_day EXCLUDE USING gist
    (daterange(starts_on,ends_on,'[]') WITH &&)
);
-- statement
-- Serialize the low-volume write path so concurrent overlap checks cannot
-- deadlock; the exclusion constraint stays the final arbiter.
CREATE OR REPLACE FUNCTION public.pack1_lock_flashback_event_write()
RETURNS trigger LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $pack1$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pack1.flashback.event.write.v1',0));
  RETURN NULL;
END;
$pack1$;
-- statement
DROP TRIGGER IF EXISTS pack1_flashback_event_write_lock ON public.pack1_flashback_events;
-- statement
CREATE TRIGGER pack1_flashback_event_write_lock
BEFORE INSERT OR UPDATE OR DELETE ON public.pack1_flashback_events
FOR EACH STATEMENT EXECUTE FUNCTION public.pack1_lock_flashback_event_write();
-- statement
-- Who changed what. No foreign key, so a deleted event keeps its history.
CREATE TABLE IF NOT EXISTS public.pack1_flashback_event_changes (
  event_id uuid NOT NULL,
  revision integer NOT NULL CHECK(revision>=1),
  action text NOT NULL CHECK(action IN ('create','update','delete')),
  owner_id uuid,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(event_id,revision,action)
);
-- statement
REVOKE ALL ON public.pack1_flashback_events,public.pack1_flashback_event_changes FROM PUBLIC;
-- statement
INSERT INTO public.pack1_flashback_events(id,set_id,short_name,starts_on,ends_on) VALUES
  ('5a1f4e2c-0b7d-4c1e-9a3f-1808a0000001','tla','Avatar','2027-01-05','2027-01-11'),
  ('5a1f4e2c-0b7d-4c1e-9a3f-1808a0000002','dsk','Duskmourn','2027-01-12','2027-01-18'),
  ('5a1f4e2c-0b7d-4c1e-9a3f-1808a0000003','lci','The Lost Caverns of Ixalan','2027-01-19','2027-01-25'),
  ('5a1f4e2c-0b7d-4c1e-9a3f-1808a0000004','fin','Final Fantasy','2027-01-26','2027-02-01')
ON CONFLICT (id) DO NOTHING;
-- statement
INSERT INTO public.pack1_flashback_event_changes(event_id,revision,action,owner_id,snapshot)
SELECT id,revision,'create',NULL,to_jsonb(e) FROM public.pack1_flashback_events e
WHERE id::text LIKE '5a1f4e2c-0b7d-4c1e-9a3f-1808a000000_'
ON CONFLICT DO NOTHING;
