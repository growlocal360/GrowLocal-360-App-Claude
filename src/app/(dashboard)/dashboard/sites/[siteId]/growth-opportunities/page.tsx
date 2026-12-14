'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ArrowLeft, AlertCircle, Sprout, Search, MapPin, Eye, MousePointerClick, TrendingUp } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import {
  dataWindowLabel,
  formatRank,
  loadOpenGrowthOpportunities,
  opportunitiesHeadline,
  opportunityQuestion,
  plural,
  townLabel,
  type GrowthOpportunityRow,
} from '@/lib/growth/opportunity-display';

type PageState =
  | { kind: 'loading' }
  | { kind: 'no_gsc' }
  | { kind: 'waiting' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; total: number; opportunities: GrowthOpportunityRow[] };

/**
 * Growth Opportunities: towns the site's Google searches show demand for but
 * that have no page yet, ranked by the town finder (best first).
 */
export default function GrowthOpportunitiesPage() {
  const params = useParams();
  const siteId = params.siteId as string;
  const [state, setState] = useState<PageState>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const supabase = createClient();
      const [{ data: site }, result] = await Promise.all([
        supabase.from('sites').select('settings').eq('id', siteId).single(),
        loadOpenGrowthOpportunities(supabase, siteId),
      ]);
      if (cancelled) return;

      const settings = (site?.settings || {}) as { gsc_connected?: boolean; gsc_property_url?: string; gsc_last_synced_at?: string };
      const gscConnected = !!(settings.gsc_connected || settings.gsc_property_url);

      if (result.status === 'ready' && result.total > 0) {
        setState({ kind: 'ready', total: result.total, opportunities: result.opportunities });
      } else if (!gscConnected) {
        setState({ kind: 'no_gsc' });
      } else if (result.status === 'notReady' || !settings.gsc_last_synced_at) {
        setState({ kind: 'waiting' });
      } else if (result.status === 'error') {
        setState({ kind: 'error', message: result.message });
      } else {
        setState({ kind: 'ready', total: 0, opportunities: [] });
      }
    }
    load().catch((err) => {
      if (!cancelled) setState({ kind: 'error', message: err instanceof Error ? err.message : 'Failed to load' });
    });
    return () => {
      cancelled = true;
    };
  }, [siteId]);

  if (state.kind === 'loading') {
    return (
      <div className="max-w-4xl mx-auto p-6">
        <div className="animate-pulse space-y-4">
          <div className="h-8 bg-gray-200 rounded w-1/3" />
          <div className="h-40 bg-gray-200 rounded" />
          <div className="h-40 bg-gray-200 rounded" />
        </div>
      </div>
    );
  }

  const windowLabel =
    state.kind === 'ready' && state.opportunities[0]
      ? dataWindowLabel(state.opportunities[0].data_window_start, state.opportunities[0].data_window_end)
      : null;

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-6">
      <Link
        href={`/dashboard/sites/${siteId}`}
        className="inline-flex items-center text-sm text-gray-500 hover:text-gray-900"
      >
        <ArrowLeft className="h-4 w-4 mr-1" />
        Back to Site
      </Link>

      <div>
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold text-gray-900">Growth Opportunities</h1>
          {state.kind === 'ready' && state.total > 0 && (
            <Badge variant="secondary" className="bg-emerald-50 text-emerald-700 border-emerald-200">
              {opportunitiesHeadline(state.total)}
            </Badge>
          )}
        </div>
        <p className="text-gray-500 mt-1">
          Towns where people already find you on Google but your site has no page for them yet. Best first.
        </p>
        {windowLabel && <p className="text-xs text-gray-400 mt-1">Based on Google searches from {windowLabel}.</p>}
      </div>

      {state.kind === 'error' && (
        <div className="flex items-center gap-2 p-4 bg-red-50 border border-red-200 rounded-lg text-red-700">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <p>Couldn&apos;t load opportunities: {state.message}</p>
        </div>
      )}

      {state.kind === 'no_gsc' && (
        <EmptyState
          title="Search Console isn't connected"
          body="Connect Google Search Console so we can see which towns people search for you in."
          action={
            <Button variant="outline" size="sm" asChild>
              <Link href={`/dashboard/sites/${siteId}/settings/search-performance`}>Connect Search Console</Link>
            </Button>
          }
        />
      )}

      {state.kind === 'waiting' && (
        <EmptyState
          title="Nothing to show yet"
          body="Opportunities show up after the next weekly search data sync."
        />
      )}

      {state.kind === 'ready' && state.total === 0 && (
        <EmptyState
          title="All caught up"
          body="No new towns to add right now. We check your Google searches every week."
        />
      )}

      {state.kind === 'ready' &&
        state.opportunities.map((o) => <OpportunityCard key={o.id} opportunity={o} />)}
    </div>
  );
}

function EmptyState({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="py-12 text-center">
        <Sprout className="h-12 w-12 text-gray-300 mx-auto mb-4" />
        <h3 className="font-medium text-gray-900 mb-1">{title}</h3>
        <p className="text-sm text-gray-500 mb-4">{body}</p>
        {action}
      </CardContent>
    </Card>
  );
}

function OpportunityCard({ opportunity: o }: { opportunity: GrowthOpportunityRow }) {
  const avgRank = formatRank(o.avg_position);
  const bestRank = formatRank(o.best_position);
  const queries = (o.top_queries || []).slice(0, 3);
  const services = (o.services || []).slice(0, 4);

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-medium text-gray-400">#{o.rank}</span>
              <h2 className="font-semibold text-lg">{townLabel(o)}</h2>
              {o.confidence === 'high' ? (
                <Badge variant="secondary" className="bg-emerald-50 text-emerald-700 border-emerald-200">Strong match</Badge>
              ) : (
                <Badge variant="outline" className="text-amber-700 border-amber-200">Possible match</Badge>
              )}
            </div>
            <p className="text-sm text-gray-600 mt-1">{opportunityQuestion(o)}</p>
          </div>
          <Button size="sm" disabled title="Coming soon" className="shrink-0">
            {o.action === 'add_page' ? 'Yes, add the page' : 'Yes, I service it'}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Stat icon={<Eye className="h-3.5 w-3.5" />} label="Searches" value={o.impressions.toLocaleString('en-US')} />
          <Stat icon={<TrendingUp className="h-3.5 w-3.5" />} label="Your rank" value={avgRank ?? 'Not ranked'} hint={bestRank && bestRank !== avgRank ? `Best ${bestRank}` : undefined} />
          <Stat icon={<MousePointerClick className="h-3.5 w-3.5" />} label="Clicks" value={o.clicks.toLocaleString('en-US')} />
          <Stat
            icon={<MapPin className="h-3.5 w-3.5" />}
            label="Distance"
            value={o.distance_miles !== null ? `${Math.round(o.distance_miles)} mi` : 'Unknown'}
          />
        </div>

        <div className="text-sm">
          <span className="text-gray-500">Suggested page: </span>
          <code className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-800">{o.suggested_url}</code>
        </div>

        {queries.length > 0 && (
          <div>
            <p className="text-xs font-medium text-gray-500 mb-1 flex items-center gap-1">
              <Search className="h-3.5 w-3.5" />
              Top searches ({plural(o.query_count, 'search', 'searches')} in all)
            </p>
            <ul className="space-y-1">
              {queries.map((q) => (
                <li key={q.query} className="flex justify-between gap-4 text-sm">
                  <span className="truncate">{q.query}</span>
                  <span className="text-gray-500 tabular-nums shrink-0">
                    {q.impressions.toLocaleString('en-US')} · {formatRank(q.position) ?? '–'}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {services.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {services.map((s) => (
              <Badge key={s.name} variant="outline" className="text-gray-600">
                {s.name}
              </Badge>
            ))}
          </div>
        )}

        {o.reason && <p className="text-xs text-gray-500">{o.reason}</p>}
      </CardContent>
    </Card>
  );
}

function Stat({ icon, label, value, hint }: { icon: React.ReactNode; label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border bg-gray-50/50 p-3">
      <p className="text-xs text-gray-500 flex items-center gap-1">
        {icon}
        {label}
      </p>
      <p className="text-lg font-semibold tabular-nums">{value}</p>
      {hint && <p className="text-xs text-gray-400">{hint}</p>}
    </div>
  );
}
