-- A close marker also records events with no eligible finishers. Keep no
-- display names here. Account deletion removes the player's own history.
CREATE TABLE IF NOT EXISTS public.pack1_flashback_closures (
  event_id uuid PRIMARY KEY REFERENCES public.pack1_flashback_events(id),
  closed_at timestamptz NOT NULL DEFAULT now()
);
-- statement
CREATE TABLE IF NOT EXISTS public.pack1_flashback_standings (
  event_id uuid NOT NULL REFERENCES public.pack1_flashback_closures(event_id),
  player_id uuid NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  rank integer NOT NULL CHECK(rank>0),
  score numeric(4,1) NOT NULL CHECK(score BETWEEN 0 AND 100),
  days smallint NOT NULL CHECK(days BETWEEN 1 AND 28),
  PRIMARY KEY(player_id,event_id)
);
-- statement
CREATE INDEX IF NOT EXISTS pack1_flashback_finish_idx ON public.pack1_flashback_standings(event_id,rank);
-- statement
REVOKE ALL ON public.pack1_flashback_closures,public.pack1_flashback_standings FROM PUBLIC;
