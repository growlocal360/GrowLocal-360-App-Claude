import type { SupabaseClient } from '@supabase/supabase-js';
import { GSCClient, type GSCSearchAnalyticsRow } from '@/lib/google/gsc-client';
import { getStoredGoogleToken, isGoogleAuthError, GOOGLE_RECONNECT_MESSAGE } from '@/lib/google/stored-token';

/** How many days of Search Console data one sync pulls. */
export const GSC_SYNC_DAYS = 28;
/** Search Console caps a single request at 25,000 rows; we keep the existing 1,000. */
export const GSC_SYNC_ROW_LIMIT = 1000;
const INSERT_BATCH = 200;

export type GscSyncResult =
  | { siteId: string; ok: true; queriesImported: number }
  | { siteId: string; ok: false; skipped: string; authError?: boolean };

const isoDate = (d: Date) => d.toISOString().split('T')[0];

/** The date window a sync covers: the last GSC_SYNC_DAYS days, ending on `now`. */
export function gscSyncWindow(now: Date = new Date()): { start: string; end: string } {
  const end = new Date(now);
  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() - GSC_SYNC_DAYS);
  return { start: isoDate(start), end: isoDate(end) };
}

/** Turn Search Console rows (dimensions: query, page) into gsc_queries rows. */
export function toGscQueryRecords(
  siteId: string,
  rows: GSCSearchAnalyticsRow[],
  window: { start: string; end: string },
  fetchedAt: string
) {
  return rows.map((row) => ({
    site_id: siteId,
    query: row.keys[0],
    page_url: row.keys[1] || null,
    clicks: row.clicks,
    impressions: row.impressions,
    ctr: row.ctr,
    position: row.position,
    date_range_start: window.start,
    date_range_end: window.end,
    fetched_at: fetchedAt,
  }));
}

/**
 * Pull the latest Search Console data for one site into gsc_queries.
 *
 * Shared by the "Sync Now" button (which passes the signed-in user's Google
 * token) and the weekly background job (which passes nothing, so the site's
 * saved Google connection is used, the same one the monthly report uses).
 *
 * gsc_queries holds one snapshot per site: every reader (Search Performance
 * page, content generation) reads all of a site's rows without a date filter,
 * so older windows are removed once the new rows are safely written.
 */
export async function syncGscForSite(
  supabase: SupabaseClient,
  siteId: string,
  opts: { accessToken?: string | null; now?: Date } = {}
): Promise<GscSyncResult> {
  const { data: site, error: siteError } = await supabase
    .from('sites')
    .select('id, settings')
    .eq('id', siteId)
    .single();
  if (siteError || !site) return { siteId, ok: false, skipped: 'Site not found' };

  const settings = (site.settings || {}) as Record<string, unknown>;
  const propertyUrl = typeof settings.gsc_property_url === 'string' ? settings.gsc_property_url : null;
  if (!propertyUrl) return { siteId, ok: false, skipped: 'No Search Console property selected' };

  const token = opts.accessToken || (await getStoredGoogleToken(supabase, siteId));
  if (!token) return { siteId, ok: false, skipped: GOOGLE_RECONNECT_MESSAGE, authError: true };

  const window = gscSyncWindow(opts.now);
  let rows: GSCSearchAnalyticsRow[];
  try {
    rows = await new GSCClient(token).querySearchAnalytics(propertyUrl, {
      startDate: window.start,
      endDate: window.end,
      dimensions: ['query', 'page'],
      rowLimit: GSC_SYNC_ROW_LIMIT,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (isGoogleAuthError(message) || message.includes('403')) {
      return { siteId, ok: false, skipped: message, authError: true };
    }
    throw e;
  }

  const fetchedAt = new Date().toISOString();
  const records = toGscQueryRecords(siteId, rows, window, fetchedAt);
  let writeFailed = false;
  for (let i = 0; i < records.length; i += INSERT_BATCH) {
    const { error } = await supabase
      .from('gsc_queries')
      .upsert(records.slice(i, i + INSERT_BATCH), {
        onConflict: 'site_id,query,page_url,date_range_start,date_range_end',
      });
    if (error) {
      console.error('Failed to write GSC batch:', error);
      writeFailed = true;
    }
  }

  // Only clear the previous snapshot once the new one is fully written, so a
  // failed write never leaves the site with no search data.
  if (!writeFailed) {
    const { error: cleanupError } = await supabase
      .from('gsc_queries')
      .delete()
      .eq('site_id', siteId)
      .lt('fetched_at', fetchedAt);
    if (cleanupError) console.error('Failed to clear old GSC rows:', cleanupError);
  }

  if (writeFailed) return { siteId, ok: false, skipped: 'Some Search Console rows failed to save' };

  const { error: updateError } = await supabase
    .from('sites')
    .update({
      settings: { ...settings, gsc_last_synced_at: fetchedAt, gsc_connected: true },
    })
    .eq('id', siteId);
  if (updateError) console.error('Failed to update sync timestamp:', updateError);

  return { siteId, ok: true, queriesImported: rows.length };
}
