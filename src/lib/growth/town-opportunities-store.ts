/**
 * Growth Opportunities — load, detect, save.
 * ----------------------------------------------------------------------------
 * Runs after each Search Console sync (weekly job and Sync Now). Loads the
 * site's synced searches and every town it knows (service areas, the stored v6
 * site plan, GBP locations, the Primary Market), confirms a few unknown words
 * with Google's geocoder, runs the pure engine (town-opportunities.ts) and
 * saves the ranked list to growth_opportunities.
 *
 * Saving keeps the owner's status: a dismissed or accepted town stays that way
 * while its numbers refresh. Open rows that no longer qualify are removed.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServiceAreaDB, SiteSettings, StoredSitePlan } from '@/types/database';
import { citySlug } from '@/lib/onboarding/site-plan';
import {
  detectTownOpportunities,
  unverifiedCandidates,
  type SiteTown,
  type TownOpportunity,
  type TownOpportunityInput,
  type VerifiedPlace,
} from './town-opportunities';
import { geocodeTown, milesBetween } from './geocode-town';

/** Most new words confirmed with the geocoder per site per run (cached words are free). */
export const MAX_GEOCODE_LOOKUPS_PER_RUN = 10;
/** Reuse a geocoder answer for this long. */
export const GEOCODE_CACHE_DAYS = 90;

export type TownOpportunityRefreshResult =
  | { siteId: string; ok: true; found: number; geocoded: number }
  | { siteId: string; ok: false; skipped: string };

type PlanCity = StoredSitePlan['cities'][number];

/** Every town the site knows, as SiteTown entries for the engine. */
export function buildSiteTowns(args: {
  plan: StoredSitePlan | null | undefined;
  serviceAreas: Pick<ServiceAreaDB, 'name' | 'state' | 'distance_miles' | 'is_anchor'>[];
  locations: Array<{ city: string | null; state: string | null }>;
  primaryMarket: { city: string; state: string };
}): SiteTown[] {
  const towns: SiteTown[] = [];
  // Same test as isV6Plan() in site-plan-store (not imported: that module pulls in the admin client).
  const v6 = (args.plan?.version ?? 0) >= 6;
  const planBySlug = new Map<string, PlanCity>();
  if (v6 && args.plan) for (const c of args.plan.cities) planBySlug.set(c.slug || citySlug(c.city), c);

  if (v6 && args.plan) {
    for (const c of args.plan.cities) {
      towns.push({
        name: c.city,
        state: c.state || null,
        inServiceArea: false,
        hasPage: !!c.has_page || c.treatment === 'primary_market' || c.treatment === 'promoted',
        excluded: c.treatment === 'excluded',
        proximityCovered: c.treatment === 'proximity_covered',
        distanceMiles: c.distance_from_primary_market,
      });
    }
  }

  for (const a of args.serviceAreas) {
    const planned = planBySlug.get(citySlug(a.name));
    towns.push({
      name: a.name,
      state: a.state,
      inServiceArea: true,
      // v6 plan is the source of truth for which town pages exist. Sites without
      // one (never planned, or v5) treat every service area as having a page,
      // the same fallback the routing code uses.
      hasPage: planned ? !!planned.has_page : !v6 || !!a.is_anchor,
      distanceMiles: a.distance_miles,
    });
  }

  // A town with its own GBP is a /locations/ page.
  for (const l of args.locations) {
    if (l.city) towns.push({ name: l.city, state: l.state, inServiceArea: true, hasPage: true, distanceMiles: null });
  }

  if (args.primaryMarket.city) {
    towns.push({ name: args.primaryMarket.city, state: args.primaryMarket.state || null, inServiceArea: true, hasPage: true, distanceMiles: 0 });
  }
  return towns;
}

/** Map engine output to growth_opportunities rows (no status: inserts default to open, updates keep it). */
export function toOpportunityRecords(
  siteId: string,
  opportunities: TownOpportunity[],
  meta: { detectedAt: string; windowStart: string | null; windowEnd: string | null },
) {
  return opportunities.map((o, i) => ({
    site_id: siteId,
    kind: 'town',
    town_name: o.townName,
    town_state: o.townState,
    town_slug: o.townSlug,
    action: o.action,
    suggested_url: o.suggestedUrl,
    source: o.source,
    confidence: o.confidence,
    confidence_score: o.confidenceScore,
    impact_score: o.impactScore,
    rank_score: o.rankScore,
    rank: i + 1,
    impressions: o.impressions,
    clicks: o.clicks,
    avg_position: o.avgPosition,
    best_position: o.bestPosition,
    query_count: o.queryCount,
    top_queries: o.topQueries,
    services: o.services,
    distance_miles: o.distanceMiles,
    latitude: o.latitude,
    longitude: o.longitude,
    reason: o.reason,
    data_window_start: meta.windowStart,
    data_window_end: meta.windowEnd,
    detected_at: meta.detectedAt,
  }));
}

async function loadGeocodeCache(supabase: SupabaseClient, keys: string[]): Promise<Map<string, Omit<VerifiedPlace, 'distanceMiles'> | null>> {
  const out = new Map<string, Omit<VerifiedPlace, 'distanceMiles'> | null>();
  if (keys.length === 0) return out;
  const since = new Date(Date.now() - GEOCODE_CACHE_DAYS * 86400000).toISOString();
  const { data, error } = await supabase
    .from('town_geocode_cache')
    .select('key, result')
    .in('key', keys)
    .gte('checked_at', since);
  if (error) {
    console.error('Failed to read town geocode cache:', error);
    return out;
  }
  for (const row of data || []) out.set(row.key as string, (row.result as Omit<VerifiedPlace, 'distanceMiles'> | null) ?? null);
  return out;
}

/**
 * Find, rank and save the missing-town opportunities for one site.
 * Never throws for missing data; returns ok:false with the reason instead.
 */
export async function refreshTownOpportunities(
  supabase: SupabaseClient,
  siteId: string,
  opts: { apiKey?: string | null; fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<TownOpportunityRefreshResult> {
  const [siteRes, rowsRes, areasRes, locRes, svcRes, catRes, brandRes] = await Promise.all([
    supabase.from('sites').select('id, name, settings').eq('id', siteId).maybeSingle(),
    supabase.from('gsc_queries').select('query, page_url, clicks, impressions, position, date_range_start, date_range_end').eq('site_id', siteId),
    supabase.from('service_areas').select('name, state, distance_miles, is_anchor, latitude, longitude').eq('site_id', siteId),
    supabase.from('locations').select('city, state, latitude, longitude, is_primary').eq('site_id', siteId),
    supabase.from('services').select('name').eq('site_id', siteId).eq('is_active', true),
    supabase.from('site_categories').select('gbp_categories(display_name)').eq('site_id', siteId),
    supabase.from('site_brands').select('name').eq('site_id', siteId),
  ]);
  const site = siteRes.data as { id: string; name: string | null; settings: SiteSettings | null } | null;
  if (!site) return { siteId, ok: false, skipped: 'Site not found' };
  const rows = (rowsRes.data || []) as Array<{ query: string; page_url: string | null; clicks: number; impressions: number; position: number; date_range_start: string | null; date_range_end: string | null }>;
  if (rows.length === 0) return { siteId, ok: false, skipped: 'No Search Console data synced yet' };

  const settings = (site.settings || {}) as SiteSettings;
  const plan = settings.site_plan ?? null;
  const areas = (areasRes.data || []) as Array<Pick<ServiceAreaDB, 'name' | 'state' | 'distance_miles' | 'is_anchor' | 'latitude' | 'longitude'>>;
  const locations = (locRes.data || []) as Array<{ city: string | null; state: string | null; latitude: number | null; longitude: number | null; is_primary: boolean | null }>;
  const primaryLoc = locations.find((l) => l.is_primary) || locations[0] || null;

  // Same order the planner uses: stored Primary Market, then the plan's, then the primary location.
  const primaryMarket = {
    city: settings.primary_market_city?.trim() || plan?.primary_market?.city || primaryLoc?.city || '',
    state: settings.primary_market_state || plan?.primary_market?.state || primaryLoc?.state || '',
  };
  if (!primaryMarket.city) return { siteId, ok: false, skipped: 'No Primary Market or location city' };

  // Where distances are measured from: the Primary Market's own service-area
  // pin, else the primary location's.
  const pmArea = areas.find((a) => citySlug(a.name) === citySlug(primaryMarket.city) && a.latitude != null && a.longitude != null);
  const origin =
    pmArea ? { lat: Number(pmArea.latitude), lng: Number(pmArea.longitude) }
    : primaryLoc?.latitude != null && primaryLoc?.longitude != null ? { lat: Number(primaryLoc.latitude), lng: Number(primaryLoc.longitude) }
    : null;

  const categoryNames = ((catRes.data || []) as Array<{ gbp_categories: { display_name: string } | { display_name: string }[] | null }>)
    .flatMap((c) => (Array.isArray(c.gbp_categories) ? c.gbp_categories : c.gbp_categories ? [c.gbp_categories] : []))
    .map((g) => g.display_name);
  const serviceNames = ((svcRes.data || []) as Array<{ name: string }>).map((s) => s.name);
  const brandNames = ((brandRes.data || []) as Array<{ name: string }>).map((b) => b.name);

  const input: TownOpportunityInput = {
    rows: rows.map((r) => ({ query: r.query, page_url: r.page_url, clicks: r.clicks || 0, impressions: r.impressions || 0, position: Number(r.position) || 0 })),
    primaryMarket,
    siteState: primaryLoc?.state || primaryMarket.state,
    towns: buildSiteTowns({ plan, serviceAreas: areas, locations, primaryMarket }),
    vocabulary: [...serviceNames, ...categoryNames, ...brandNames, site.name || ''],
    serviceNames,
    verifiedPlaces: {},
  };

  // Confirm unknown words: cached answers first, then up to N new lookups.
  const candidates = unverifiedCandidates(input);
  const cache = await loadGeocodeCache(supabase, candidates.map((c) => c.key));
  const verified: Record<string, VerifiedPlace | null> = {};
  const withDistance = (p: Omit<VerifiedPlace, 'distanceMiles'>): VerifiedPlace => ({
    ...p,
    distanceMiles: origin ? Math.round(milesBetween(origin, { lat: p.latitude, lng: p.longitude }) * 10) / 10 : null,
  });
  let geocoded = 0;
  const apiKey = opts.apiKey === undefined ? process.env.GOOGLE_PLACES_API_KEY : opts.apiKey;
  for (const c of candidates) {
    if (cache.has(c.key)) {
      const hit = cache.get(c.key) ?? null;
      verified[c.key] = hit ? withDistance(hit) : null;
      continue;
    }
    if (!apiKey || geocoded >= MAX_GEOCODE_LOOKUPS_PER_RUN) continue;
    geocoded++;
    const place = await geocodeTown(c.phrase, c.state, { apiKey, origin, fetchImpl: opts.fetchImpl });
    if (place === undefined) continue; // lookup failed: leave unverified, retry next run
    verified[c.key] = place;
    // Cache without the distance: it depends on which site is asking.
    const cached = place ? { name: place.name, state: place.state, latitude: place.latitude, longitude: place.longitude } : null;
    const { error } = await supabase
      .from('town_geocode_cache')
      .upsert({ key: c.key, result: cached, checked_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) console.error('Failed to cache town geocode:', error);
  }
  input.verifiedPlaces = verified;

  const opportunities = detectTownOpportunities(input);
  const detectedAt = (opts.now ?? new Date()).toISOString();
  const records = toOpportunityRecords(siteId, opportunities, {
    detectedAt,
    windowStart: rows[0]?.date_range_start ?? null,
    windowEnd: rows[0]?.date_range_end ?? null,
  });

  if (records.length > 0) {
    const { error } = await supabase
      .from('growth_opportunities')
      .upsert(records, { onConflict: 'site_id,kind,town_slug' });
    if (error) {
      console.error('Failed to save growth opportunities:', error);
      return { siteId, ok: false, skipped: `Failed to save opportunities: ${error.message}` };
    }
  }

  // Drop open rows that no longer qualify (dismissed/accepted rows are kept).
  const { error: cleanupError } = await supabase
    .from('growth_opportunities')
    .delete()
    .eq('site_id', siteId)
    .eq('kind', 'town')
    .eq('status', 'open')
    .lt('detected_at', detectedAt);
  if (cleanupError) console.error('Failed to clear old growth opportunities:', cleanupError);

  return { siteId, ok: true, found: opportunities.length, geocoded };
}
