import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { verifySiteAccess } from '@/lib/auth/permissions';
import { createAdminClient } from '@/lib/supabase/admin';
import { syncGscForSite } from '@/lib/google/gsc-sync';
import { refreshTownOpportunities } from '@/lib/growth/town-opportunities-store';

// POST - Sync GSC data for this site ("Sync Now")
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ siteId: string }> }
) {
  const { siteId } = await params;
  const supabase = await createClient();

  const access = await verifySiteAccess(supabase, siteId);
  if (access.error) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  // Prefer the signed-in user's fresh Google token; without one, the shared
  // sync falls back to the site's saved Google connection.
  const { data: { session } } = await supabase.auth.getSession();

  try {
    const result = await syncGscForSite(createAdminClient(), siteId, {
      accessToken: session?.provider_token || null,
    });

    if (!result.ok) {
      if (result.skipped === 'Site not found') {
        return NextResponse.json({ error: result.skipped }, { status: 404 });
      }
      if (result.authError) {
        return NextResponse.json(
          { error: 'Google token expired or lacks Search Console permission. Please re-authenticate.' },
          { status: 401 }
        );
      }
      const status = result.skipped.startsWith('No Search Console property') ? 400 : 500;
      const error = status === 400 ? 'No GSC property configured. Select a property first.' : result.skipped;
      return NextResponse.json({ error }, { status });
    }

    // Re-detect Growth Opportunities from the fresh data. A failure here never
    // fails the sync; the weekly job tries again.
    let opportunitiesFound: number | null = null;
    try {
      const opp = await refreshTownOpportunities(createAdminClient(), siteId);
      if (opp.ok) opportunitiesFound = opp.found;
      else console.warn('Growth opportunities skipped:', opp.skipped);
    } catch (e) {
      console.error('Growth opportunities refresh failed:', e);
    }

    return NextResponse.json({ success: true, queriesImported: result.queriesImported, opportunitiesFound });
  } catch (error) {
    console.error('GSC sync failed:', error);
    const message = error instanceof Error ? error.message : 'Sync failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
