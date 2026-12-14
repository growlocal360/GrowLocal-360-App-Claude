import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  dataWindowLabel,
  formatRank,
  isMissingTableError,
  loadOpenGrowthOpportunities,
  normalizeRow,
  opportunitiesHeadline,
  opportunityQuestion,
  topPickSummary,
  townLabel,
  type GrowthOpportunityRow,
} from './opportunity-display';

function row(over: Partial<GrowthOpportunityRow> = {}): GrowthOpportunityRow {
  return {
    id: 'o1',
    town_name: 'Sulphur',
    town_state: 'LA',
    town_slug: 'sulphur',
    action: 'add_town',
    suggested_url: '/service-areas/sulphur/',
    confidence: 'high',
    rank: 1,
    impressions: 180,
    clicks: 2,
    avg_position: 15.4,
    best_position: 8,
    query_count: 4,
    top_queries: [],
    services: [],
    distance_miles: 12.3,
    reason: null,
    data_window_start: '2026-11-15',
    data_window_end: '2026-12-12',
    detected_at: '2026-12-14T07:00:00Z',
    ...over,
  };
}

/** Records the query chain and resolves with a canned answer. */
function fakeSupabase(answer: { data: unknown; error: unknown; count?: number | null }) {
  const calls: Array<[string, unknown[]]> = [];
  const builder: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'order', 'limit']) {
    builder[m] = (...args: unknown[]) => {
      calls.push([m, args]);
      return builder;
    };
  }
  builder.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(answer).then(resolve, reject);
  const client = {
    from: (table: string) => {
      calls.push(['from', [table]]);
      return builder;
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

describe('wording', () => {
  it('headline counts open opportunities or says all caught up', () => {
    expect(opportunitiesHeadline(3)).toBe('3 growth opportunities');
    expect(opportunitiesHeadline(1)).toBe('1 growth opportunity');
    expect(opportunitiesHeadline(0)).toBe('All caught up');
  });

  it('rounds Google position to a whole rank', () => {
    expect(formatRank(15.4)).toBe('#15');
    expect(formatRank(15.6)).toBe('#16');
    expect(formatRank(0.6)).toBe('#1');
    expect(formatRank(null)).toBeNull();
    expect(formatRank(0)).toBeNull();
  });

  it('summarizes the top pick in plain words', () => {
    expect(topPickSummary(row())).toBe('Sulphur: 180 searches, you rank #15.');
    expect(topPickSummary(row({ impressions: 1, avg_position: null }))).toBe('Sulphur: 1 search.');
    expect(topPickSummary(row({ impressions: 1200 }))).toBe('Sulphur: 1,200 searches, you rank #15.');
  });

  it('asks whether they service a new town, or offers a page for a served one', () => {
    expect(opportunityQuestion(row())).toBe('Do you service Sulphur?');
    expect(opportunityQuestion(row({ action: 'add_page' }))).toBe('You already serve Sulphur. Add a page for it?');
  });

  it('labels the town and the data window', () => {
    expect(townLabel(row())).toBe('Sulphur, LA');
    expect(townLabel(row({ town_state: null }))).toBe('Sulphur');
    expect(dataWindowLabel('2026-11-15', '2026-12-12')).toBe('Nov 15 – Dec 12, 2026');
    expect(dataWindowLabel(null, '2026-12-12')).toBeNull();
  });
});

describe('isMissingTableError', () => {
  it('spots a table that has not been created yet', () => {
    expect(isMissingTableError({ code: '42P01', message: 'relation "growth_opportunities" does not exist' })).toBe(true);
    expect(isMissingTableError({ code: 'PGRST205', message: "Could not find the table 'public.growth_opportunities' in the schema cache" })).toBe(true);
    expect(isMissingTableError({ message: "Could not find the table 'public.growth_opportunities' in the schema cache" })).toBe(true);
  });

  it('leaves other errors alone', () => {
    expect(isMissingTableError(null)).toBe(false);
    expect(isMissingTableError({ code: '42501', message: 'permission denied for table growth_opportunities' })).toBe(false);
    expect(isMissingTableError({ code: 'PGRST301', message: 'JWT expired' })).toBe(false);
  });
});

describe('normalizeRow', () => {
  it('turns numeric strings into numbers and nulls into empty lists', () => {
    const r = normalizeRow(row({
      avg_position: '15.4' as unknown as number,
      distance_miles: null,
      top_queries: null,
      services: null,
    }));
    expect(r.avg_position).toBe(15.4);
    expect(r.distance_miles).toBeNull();
    expect(r.top_queries).toEqual([]);
    expect(r.services).toEqual([]);
  });
});

describe('loadOpenGrowthOpportunities', () => {
  it('reads open rows for the site, best first, with the full count', async () => {
    const { client, calls } = fakeSupabase({ data: [row()], error: null, count: 3 });
    const res = await loadOpenGrowthOpportunities(client, 'site-1', 1);
    expect(res).toMatchObject({ status: 'ready', total: 3 });
    if (res.status === 'ready') expect(res.opportunities[0].town_name).toBe('Sulphur');
    expect(calls).toContainEqual(['from', ['growth_opportunities']]);
    expect(calls).toContainEqual(['eq', ['site_id', 'site-1']]);
    expect(calls).toContainEqual(['eq', ['status', 'open']]);
    expect(calls).toContainEqual(['order', ['rank', { ascending: true }]]);
    expect(calls).toContainEqual(['limit', [1]]);
  });

  it('reports notReady when migration 073 has not been applied', async () => {
    const { client } = fakeSupabase({ data: null, error: { code: 'PGRST205', message: 'schema cache' }, count: null });
    expect(await loadOpenGrowthOpportunities(client, 'site-1')).toEqual({ status: 'notReady' });
  });

  it('passes other errors through', async () => {
    const { client } = fakeSupabase({ data: null, error: { code: 'XX000', message: 'boom' }, count: null });
    expect(await loadOpenGrowthOpportunities(client, 'site-1')).toEqual({ status: 'error', message: 'boom' });
  });

  it('returns an empty list when nothing is open', async () => {
    const { client, calls } = fakeSupabase({ data: [], error: null, count: 0 });
    expect(await loadOpenGrowthOpportunities(client, 'site-1')).toEqual({ status: 'ready', total: 0, opportunities: [] });
    expect(calls.some(([m]) => m === 'limit')).toBe(false);
  });
});
