/**
 * Growth Opportunities — reading and wording for the dashboard.
 * ----------------------------------------------------------------------------
 * The town finder (town-opportunities-store.ts) writes ranked rows to
 * growth_opportunities after each Search Console sync. This module reads the
 * open ones for the dashboard card and the Growth Opportunities page, and turns
 * the numbers into plain words ("Sulphur: 180 searches, you rank #15").
 *
 * Reads go through the browser Supabase client, so the table's RLS policy
 * (user_can_access_site) decides who can see a site's opportunities.
 *
 * The table comes from migration 073. Until it is applied, every read fails;
 * that is reported as `notReady` rather than an error so the dashboard shows
 * "waiting for the first sync" instead of breaking.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

export interface GrowthOpportunityQuery {
  query: string;
  impressions: number;
  clicks: number;
  position: number;
  page_url?: string | null;
}

/** The columns of a growth_opportunities row the dashboard uses. */
export interface GrowthOpportunityRow {
  id: string;
  town_name: string;
  town_state: string | null;
  town_slug: string;
  action: 'add_town' | 'add_page' | string;
  suggested_url: string;
  confidence: 'high' | 'medium' | string;
  rank: number;
  impressions: number;
  clicks: number;
  avg_position: number | null;
  best_position: number | null;
  query_count: number;
  top_queries: GrowthOpportunityQuery[] | null;
  services: Array<{ name: string; impressions: number }> | null;
  distance_miles: number | null;
  reason: string | null;
  data_window_start: string | null;
  data_window_end: string | null;
  detected_at: string;
}

export const GROWTH_OPPORTUNITY_COLUMNS =
  'id, town_name, town_state, town_slug, action, suggested_url, confidence, rank, impressions, clicks, avg_position, best_position, query_count, top_queries, services, distance_miles, reason, data_window_start, data_window_end, detected_at';

export type GrowthOpportunitiesLoad =
  | { status: 'ready'; total: number; opportunities: GrowthOpportunityRow[] }
  | { status: 'notReady' }
  | { status: 'error'; message: string };

interface PgErrorLike {
  code?: string | null;
  message?: string | null;
}

/**
 * True when the error means the growth_opportunities table isn't there yet
 * (migration 073 not applied): Postgres 42P01, or PostgREST's PGRST205 /
 * "schema cache" answer.
 */
export function isMissingTableError(error: PgErrorLike | null | undefined): boolean {
  if (!error) return false;
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  const msg = (error.message || '').toLowerCase();
  return (
    msg.includes('growth_opportunities') &&
    (msg.includes('does not exist') || msg.includes('schema cache') || msg.includes('could not find'))
  );
}

/**
 * Open opportunities for a site, best first. `limit` caps the rows returned;
 * `total` is always the full open count.
 */
export async function loadOpenGrowthOpportunities(
  supabase: SupabaseClient,
  siteId: string,
  limit?: number,
): Promise<GrowthOpportunitiesLoad> {
  let query = supabase
    .from('growth_opportunities')
    .select(GROWTH_OPPORTUNITY_COLUMNS, { count: 'exact' })
    .eq('site_id', siteId)
    .eq('status', 'open')
    .order('rank', { ascending: true });
  if (limit !== undefined) query = query.limit(limit);

  const { data, error, count } = await query;
  if (error) {
    if (isMissingTableError(error)) return { status: 'notReady' };
    return { status: 'error', message: error.message || 'Could not load growth opportunities' };
  }
  const opportunities = ((data || []) as unknown as GrowthOpportunityRow[]).map(normalizeRow);
  return { status: 'ready', total: count ?? opportunities.length, opportunities };
}

/** Supabase returns numeric columns as strings; make them numbers. */
export function normalizeRow(row: GrowthOpportunityRow): GrowthOpportunityRow {
  const num = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  return {
    ...row,
    rank: num(row.rank) ?? 0,
    impressions: num(row.impressions) ?? 0,
    clicks: num(row.clicks) ?? 0,
    avg_position: num(row.avg_position),
    best_position: num(row.best_position),
    query_count: num(row.query_count) ?? 0,
    distance_miles: num(row.distance_miles),
    top_queries: Array.isArray(row.top_queries) ? row.top_queries : [],
    services: Array.isArray(row.services) ? row.services : [],
  };
}

// ─── Wording ────────────────────────────────────────────────────────────────

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/** "3 growth opportunities" / "All caught up". */
export function opportunitiesHeadline(total: number): string {
  return total > 0 ? plural(total, 'growth opportunity', 'growth opportunities') : 'All caught up';
}

/** Google position as a whole-number rank: 15.4 → "#15". Null when unknown. */
export function formatRank(position: number | null | undefined): string | null {
  if (position === null || position === undefined || !Number.isFinite(position) || position <= 0) return null;
  return `#${Math.max(1, Math.round(position))}`;
}

/** "Sulphur: 180 searches, you rank #15." */
export function topPickSummary(o: Pick<GrowthOpportunityRow, 'town_name' | 'impressions' | 'avg_position'>): string {
  const rank = formatRank(o.avg_position);
  const searches = plural(o.impressions, 'search', 'searches');
  return rank ? `${o.town_name}: ${searches}, you rank ${rank}.` : `${o.town_name}: ${searches}.`;
}

/**
 * The question to put to the owner. A town that isn't in the service areas yet
 * asks whether they work there; one that is already served only lacks a page.
 */
export function opportunityQuestion(o: Pick<GrowthOpportunityRow, 'town_name' | 'action'>): string {
  return o.action === 'add_page'
    ? `You already serve ${o.town_name}. Add a page for it?`
    : `Do you service ${o.town_name}?`;
}

/** "Sulphur, LA" */
export function townLabel(o: Pick<GrowthOpportunityRow, 'town_name' | 'town_state'>): string {
  return o.town_state ? `${o.town_name}, ${o.town_state}` : o.town_name;
}

/** "Nov 15 – Dec 12, 2026" for the data window, or null when unknown. */
export function dataWindowLabel(start: string | null, end: string | null): string | null {
  if (!start || !end) return null;
  const s = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return null;
  const md = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${md(s)} – ${md(e)}, ${e.getUTCFullYear()}`;
}
