-- Growth Opportunities: towns a site's Search Console data shows demand for but
-- the site has no page for. Written by the weekly Search Console sync (and Sync
-- Now) via src/lib/growth/town-opportunities-store.ts; read by the dashboard.
-- One row per site + town. Refreshing updates the numbers but keeps the
-- owner's status (dismissed / accepted); open rows that no longer qualify are
-- removed.
CREATE TABLE IF NOT EXISTS growth_opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'town',                 -- room for other kinds later (e.g. service-in-town)
  status text NOT NULL DEFAULT 'open',               -- open | dismissed | accepted
  town_name text NOT NULL,
  town_state text,
  town_slug text NOT NULL,
  action text NOT NULL,                              -- add_town | add_page
  suggested_url text NOT NULL,                       -- always /service-areas/{city}/ (town without its own GBP)
  source text NOT NULL,                              -- known_town | geocoded | state_hint
  confidence text NOT NULL,                          -- high | medium
  confidence_score numeric NOT NULL,
  impact_score numeric NOT NULL,
  rank_score numeric NOT NULL,
  rank int NOT NULL,
  impressions int NOT NULL DEFAULT 0,
  clicks int NOT NULL DEFAULT 0,
  avg_position numeric,
  best_position numeric,
  query_count int NOT NULL DEFAULT 0,
  top_queries jsonb NOT NULL DEFAULT '[]'::jsonb,    -- [{query,impressions,clicks,position,page_url}]
  services jsonb NOT NULL DEFAULT '[]'::jsonb,       -- [{name,impressions}]
  distance_miles numeric,
  latitude double precision,
  longitude double precision,
  reason text,
  data_window_start date,
  data_window_end date,
  first_detected_at timestamptz NOT NULL DEFAULT now(),
  detected_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, kind, town_slug)
);
CREATE INDEX IF NOT EXISTS idx_growth_opportunities_site_rank
  ON growth_opportunities (site_id, status, rank);

ALTER TABLE growth_opportunities ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Members can read growth opportunities for their sites" ON growth_opportunities;
CREATE POLICY "Members can read growth opportunities for their sites" ON growth_opportunities
  FOR SELECT TO authenticated USING (public.user_can_access_site(site_id));

-- Geocoder answers for words found in searches ("sulphur|la" → a town, or not a
-- town). Shared across sites (place names aren't private) so each word is looked
-- up at most once per 90 days. Server-only: RLS on, no policies.
CREATE TABLE IF NOT EXISTS town_geocode_cache (
  key text PRIMARY KEY,
  result jsonb,                                      -- VerifiedPlace minus distance, or null = not a town
  checked_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE town_geocode_cache ENABLE ROW LEVEL SECURITY;
