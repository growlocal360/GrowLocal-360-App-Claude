import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { refreshTownOpportunities } from './town-opportunities-store';

/**
 * Minimal stand-in for the Supabase query builder: every chain resolves to the
 * table's canned rows; writes are recorded.
 */
function fakeSupabase(tables: Record<string, unknown[]>) {
  const writes: Array<{ table: string; op: 'upsert' | 'delete'; payload?: unknown; filters: Array<[string, string, unknown]> }> = [];
  const from = (table: string) => {
    const filters: Array<[string, string, unknown]> = [];
    let op: 'select' | 'upsert' | 'delete' = 'select';
    let payload: unknown;
    const builder: Record<string, unknown> = {};
    const chain = (name: string) => (col?: string, val?: unknown) => {
      if (col !== undefined) filters.push([name, col, val]);
      return builder;
    };
    for (const m of ['select', 'eq', 'in', 'gte', 'lt', 'not', 'order', 'limit']) builder[m] = chain(m);
    builder.upsert = (p: unknown) => {
      op = 'upsert';
      payload = p;
      return builder;
    };
    builder.delete = () => {
      op = 'delete';
      return builder;
    };
    const result = () => {
      if (op !== 'select') {
        writes.push({ table, op, payload, filters });
        return { data: null, error: null };
      }
      return { data: tables[table] ?? [], error: null };
    };
    builder.maybeSingle = () => Promise.resolve({ data: (tables[table] ?? [])[0] ?? null, error: null });
    builder.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject);
    return builder;
  };
  return { client: { from } as unknown as SupabaseClient, writes };
}

const gsc = (query: string, impressions: number, position: number) => ({
  query,
  page_url: 'https://example.com/',
  clicks: 0,
  impressions,
  position,
  date_range_start: '2026-11-16',
  date_range_end: '2026-12-14',
});

describe('refreshTownOpportunities', () => {
  const tables = () => ({
    sites: [{ id: 'site-1', name: 'Kingdom Appliance Repair', settings: {
          primary_market_city: 'Lake Charles',
          primary_market_state: 'LA',
          travel_strategy: 'regional',
          site_plan: {
            version: 6,
            generated_at: '2026-12-01T00:00:00Z',
            travel_strategy: 'regional',
            primary_market: { city: 'Lake Charles', state: 'LA' },
            gbp_website_link_recommendation: '/',
            pages: [],
            cities: [
              { city: 'Lake Charles', state: 'LA', slug: 'lake-charles', treatment: 'primary_market', has_page: false, page_url: '/', distance_from_primary_market: 0, reason: '' },
              { city: 'Sulphur', state: 'LA', slug: 'sulphur', treatment: 'text_mention_only', has_page: false, page_url: null, distance_from_primary_market: 11, reason: '' },
            ],
            do_not_build: [],
          },
        },
      },
    ],
    gsc_queries: [gsc('dryer repair sulphur', 120, 14), gsc('washer repair westlake', 80, 19), gsc('appliance repair lake charles', 900, 4)],
    service_areas: [
      { name: 'Lake Charles', state: 'LA', distance_miles: 0, is_anchor: false, latitude: 30.2266, longitude: -93.2174 },
      { name: 'Sulphur', state: 'LA', distance_miles: 11, is_anchor: false, latitude: 30.236, longitude: -93.377 },
    ],
    locations: [{ city: 'Lake Charles', state: 'LA', latitude: 30.2266, longitude: -93.2174, is_primary: true }],
    services: [{ name: 'Dryer Repair' }, { name: 'Washer Repair' }],
    site_categories: [{ gbp_categories: { display_name: 'Appliance repair service' } }],
    site_brands: [],
    town_geocode_cache: [],
    growth_opportunities: [],
  });

  it('confirms new towns with the geocoder, then saves the ranked list and clears stale open rows', async () => {
    const { client, writes } = fakeSupabase(tables());
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      return {
        ok: true,
        json: async () => ({
          status: 'OK',
          results: [
            {
              types: ['locality', 'political'],
              address_components: [
                { long_name: 'Westlake', short_name: 'Westlake', types: ['locality', 'political'] },
                { long_name: 'Louisiana', short_name: 'LA', types: ['administrative_area_level_1', 'political'] },
              ],
              geometry: { location: { lat: 30.2421, lng: -93.2507 } },
            },
          ],
        }),
      };
    }) as unknown as typeof fetch;

    const res = await refreshTownOpportunities(client, 'site-1', { apiKey: 'test-key', fetchImpl, now: new Date('2026-12-14T06:00:00Z') });
    expect(res).toEqual({ siteId: 'site-1', ok: true, found: 2, geocoded: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('address=westlake%2C%20LA');

    const cacheWrite = writes.find((w) => w.table === 'town_geocode_cache');
    expect(cacheWrite?.payload).toMatchObject({ key: 'westlake|la', result: { name: 'Westlake', state: 'LA' } });

    const saved = writes.find((w) => w.table === 'growth_opportunities' && w.op === 'upsert')?.payload as Array<Record<string, unknown>>;
    expect(saved.map((r) => [r.town_name, r.action, r.suggested_url, r.rank])).toEqual([
      ['Sulphur', 'add_page', '/service-areas/sulphur/', 1],
      ['Westlake', 'add_town', '/service-areas/westlake/', 2],
    ]);
    expect(saved[1].distance_miles).toBeLessThan(5);

    const cleanup = writes.find((w) => w.table === 'growth_opportunities' && w.op === 'delete');
    expect(cleanup?.filters).toEqual([
      ['eq', 'site_id', 'site-1'],
      ['eq', 'kind', 'town'],
      ['eq', 'status', 'open'],
      ['lt', 'detected_at', '2026-12-14T06:00:00.000Z'],
    ]);
  });

  it('skips the geocoder without an API key and keeps only known towns', async () => {
    const { client, writes } = fakeSupabase(tables());
    const res = await refreshTownOpportunities(client, 'site-1', { apiKey: null });
    expect(res).toMatchObject({ ok: true, found: 1, geocoded: 0 });
    const saved = writes.find((w) => w.table === 'growth_opportunities' && w.op === 'upsert')?.payload as Array<Record<string, unknown>>;
    expect(saved.map((r) => r.town_name)).toEqual(['Sulphur']);
  });

  it('reports a site with no synced searches', async () => {
    const { client } = fakeSupabase({ ...tables(), gsc_queries: [] });
    expect(await refreshTownOpportunities(client, 'site-1', { apiKey: null })).toEqual({ siteId: 'site-1', ok: false, skipped: 'No Search Console data synced yet' });
  });
});
