-- Add optional, explicit social scope only to the presenting-partner
-- contract. Existing exclusive presenting-home reservations serialize all
-- such campaigns. No campaign is booked and no delivery switch is changed.
ALTER TABLE public.pack1_sponsorship_campaigns ADD CONSTRAINT pack1_presenting_social_scope CHECK (
  CASE WHEN presentation IS NULL OR NOT (presentation ? 'social_channels') THEN true
  WHEN jsonb_typeof(presentation->'social_channels') <> 'array' THEN false
  ELSE (presentation->'social_channels') <@ '["bluesky","youtube"]'::jsonb
    AND jsonb_array_length(presentation->'social_channels') =
      ((CASE WHEN presentation->'social_channels' ? 'bluesky' THEN 1 ELSE 0 END) +
       (CASE WHEN presentation->'social_channels' ? 'youtube' THEN 1 ELSE 0 END))
  END
);
