'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Sprout } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import {
  loadOpenGrowthOpportunities,
  opportunitiesHeadline,
  opportunityQuestion,
  topPickSummary,
  type GrowthOpportunityRow,
} from '@/lib/growth/opportunity-display';

interface GrowthOpportunitiesCardProps {
  siteId: string;
}

type CardState =
  | { kind: 'loading' }
  | { kind: 'no_gsc' }
  | { kind: 'waiting' }
  | { kind: 'error' }
  | { kind: 'ready'; total: number; top: GrowthOpportunityRow | null };

/**
 * Dashboard card for the town finder: how many towns people already search
 * for the business in without a page, and the best one to act on.
 */
export function GrowthOpportunitiesCard({ siteId }: GrowthOpportunitiesCardProps) {
  const [state, setState] = useState<CardState>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const supabase = createClient();
      const [{ data: site }, result] = await Promise.all([
        supabase.from('sites').select('settings').eq('id', siteId).single(),
        loadOpenGrowthOpportunities(supabase, siteId, 1),
      ]);
      if (cancelled) return;

      const settings = (site?.settings || {}) as { gsc_connected?: boolean; gsc_property_url?: string; gsc_last_synced_at?: string };
      const gscConnected = !!(settings.gsc_connected || settings.gsc_property_url);

      if (result.status === 'ready' && result.total > 0) {
        setState({ kind: 'ready', total: result.total, top: result.opportunities[0] ?? null });
      } else if (!gscConnected) {
        setState({ kind: 'no_gsc' });
      } else if (result.status === 'notReady' || !settings.gsc_last_synced_at) {
        setState({ kind: 'waiting' });
      } else if (result.status === 'error') {
        console.error('[growth-opportunities-card]', result.message);
        setState({ kind: 'error' });
      } else {
        setState({ kind: 'ready', total: 0, top: null });
      }
    }
    load().catch((err) => {
      console.error('[growth-opportunities-card]', err);
      if (!cancelled) setState({ kind: 'error' });
    });
    return () => {
      cancelled = true;
    };
  }, [siteId]);

  const pageHref = `/dashboard/sites/${siteId}/growth-opportunities`;
  const hasOpen = state.kind === 'ready' && state.total > 0;

  return (
    <Card
      className={`transition-colors ${hasOpen ? 'border-[#00ef99]/40 ring-2 ring-[#00ef99]/10' : 'hover:border-[#00ef99]/20'}`}
    >
      <CardHeader>
        <div className="flex items-center gap-2">
          <div className="w-10 h-10 rounded-lg bg-emerald-100 flex items-center justify-center">
            <Sprout className="h-5 w-5 text-emerald-600" />
          </div>
          <div>
            <h3 className="font-semibold">Growth Opportunities</h3>
            <p className="text-sm text-gray-500">
              {state.kind === 'loading'
                ? 'Loading...'
                : state.kind === 'ready'
                  ? opportunitiesHeadline(state.total)
                  : 'Towns to add from your searches'}
            </p>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="text-sm text-gray-600 mb-4 space-y-1">
          {state.kind === 'loading' && <div className="h-10 bg-gray-100 rounded animate-pulse" />}
          {state.kind === 'no_gsc' && (
            <p>Connect Google Search Console to find towns where people already search for you.</p>
          )}
          {state.kind === 'waiting' && (
            <p>Opportunities show up after the next weekly search data sync.</p>
          )}
          {state.kind === 'error' && <p>Couldn&apos;t load opportunities right now.</p>}
          {state.kind === 'ready' && state.top && (
            <>
              <p className="font-medium text-gray-900">{topPickSummary(state.top)}</p>
              <p>{opportunityQuestion(state.top)}</p>
            </>
          )}
          {state.kind === 'ready' && !state.top && (
            <p>No new towns to add. We check your Google searches every week.</p>
          )}
        </div>
        <Button variant="outline" size="sm" asChild>
          {state.kind === 'no_gsc' ? (
            <Link href={`/dashboard/sites/${siteId}/settings/search-performance`}>Connect Search Console</Link>
          ) : (
            <Link href={pageHref}>View Opportunities</Link>
          )}
        </Button>
      </CardContent>
    </Card>
  );
}
