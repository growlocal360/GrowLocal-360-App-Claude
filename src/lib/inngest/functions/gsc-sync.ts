import { inngest } from '@/lib/inngest/client';
import { createAdminClient } from '@/lib/supabase/admin';
import { syncGscForSite, type GscSyncResult } from '@/lib/google/gsc-sync';
import { refreshTownOpportunities, type TownOpportunityRefreshResult } from '@/lib/growth/town-opportunities-store';

/**
 * Weekly, Monday 1:00 ET: refresh Search Console data for every active site
 * that has a property selected, using the site's saved Google connection
 * (the same one the monthly report uses). Runs before rank tracking (3:00)
 * and the weekly digest (8:00) so both see fresh search data.
 *
 * After each site syncs, its Growth Opportunities (towns people search for
 * that the site has no page for) are re-detected from the fresh data.
 */
export const gscSyncWeekly = inngest.createFunction(
  { id: 'gsc-sync-weekly', name: 'Search Console sync (weekly)', concurrency: { limit: 2 } },
  { cron: 'TZ=America/New_York 0 1 * * 1' },
  async ({ step }) => {
    const supabase = createAdminClient();
    const siteIds = await step.run('list-sites', async () => {
      const { data } = await supabase
        .from('sites')
        .select('id')
        .eq('status', 'active')
        .not('settings->>gsc_property_url', 'is', null);
      return (data || []).map((s) => s.id as string);
    });

    const results: GscSyncResult[] = [];
    const opportunities: TownOpportunityRefreshResult[] = [];
    for (const siteId of siteIds) {
      const result = await step.run(`sync-${siteId}`, async (): Promise<GscSyncResult> => {
        try {
          return await syncGscForSite(supabase, siteId);
        } catch (e) {
          return { siteId, ok: false, skipped: e instanceof Error ? e.message : String(e) };
        }
      });
      results.push(result);
      if (!result.ok) continue;
      opportunities.push(
        await step.run(`opportunities-${siteId}`, async (): Promise<TownOpportunityRefreshResult> => {
          try {
            return await refreshTownOpportunities(supabase, siteId);
          } catch (e) {
            return { siteId, ok: false, skipped: e instanceof Error ? e.message : String(e) };
          }
        })
      );
    }

    return {
      sites: results.length,
      synced: results.filter((r) => r.ok).length,
      needsReconnect: results.filter((r) => !r.ok && r.authError).map((r) => r.siteId),
      opportunitySites: opportunities.filter((o) => o.ok).length,
      results,
      opportunities,
    };
  }
);
