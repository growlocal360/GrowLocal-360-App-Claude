import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { verifySiteAccess } from '@/lib/auth/permissions';
import { createAdminClient } from '@/lib/supabase/admin';
import { revalidateSite } from '@/lib/sites/revalidate';
import { isV6Plan, cityTreatmentByName } from '@/lib/sites/site-plan-store';
import { townIntroKey, primaryCategoryNameForSite } from '@/lib/sites/town-intro';
import type { SiteSettings } from '@/types/database';

type Params = { params: Promise<{ siteId: string; areaId: string }> };

async function load(siteId: string, areaId: string) {
  const admin = createAdminClient();
  const [{ data: area }, { data: site }] = await Promise.all([
    admin
      .from('service_areas')
      .select('id, name, slug, state, h1, body_copy, meta_title, meta_description')
      .eq('id', areaId)
      .eq('site_id', siteId)
      .maybeSingle(),
    admin.from('sites').select('settings').eq('id', siteId).single(),
  ]);
  return { admin, area, settings: (site?.settings || {}) as SiteSettings };
}

// GET - Everything the town page shows that can be edited, plus the defaults
// the page falls back to so the editor can show them as placeholders.
export async function GET(_request: NextRequest, { params }: Params) {
  const { siteId, areaId } = await params;
  const supabase = await createClient();
  const access = await verifySiteAccess(supabase, siteId);
  if (access.error) return NextResponse.json({ error: access.error }, { status: access.status });

  const { area, settings } = await load(siteId, areaId);
  if (!area) return NextResponse.json({ error: 'Service area not found' }, { status: 404 });

  const primaryCategoryName = await primaryCategoryNameForSite(siteId, settings);
  const intro = settings.city_page_intros?.[townIntroKey(primaryCategoryName, area.slug)] || '';

  // Does this town currently get a page? Old (pre-v6) plans render every town.
  const plan = settings.site_plan ?? null;
  let pagePath: string | null = `/service-areas/${area.slug}/`;
  if (isV6Plan(plan) && plan) {
    const c = cityTreatmentByName(plan).get(area.name.trim().toLowerCase());
    pagePath = c?.has_page && c.page_url && c.page_url !== '/' ? c.page_url : null;
  }

  const areaLabel = area.state ? `${area.name}, ${area.state}` : area.name;
  return NextResponse.json({
    area: { ...area, intro },
    pagePath,
    defaults: { h1: `${primaryCategoryName} in ${areaLabel}` },
  });
}

// PATCH - Save the town page's text. Regenerating the town overwrites these.
export async function PATCH(request: NextRequest, { params }: Params) {
  const { siteId, areaId } = await params;
  const supabase = await createClient();
  const access = await verifySiteAccess(supabase, siteId);
  if (access.error) return NextResponse.json({ error: access.error }, { status: access.status });

  const body = (await request.json().catch(() => ({}))) as {
    h1?: string;
    intro?: string;
    bodyCopy?: string;
    metaTitle?: string;
    metaDescription?: string;
  };
  const clean = (v: unknown, max: number) =>
    typeof v === 'string' ? v.trim().slice(0, max) || null : undefined;

  const { admin, area, settings } = await load(siteId, areaId);
  if (!area) return NextResponse.json({ error: 'Service area not found' }, { status: 404 });

  const update: Record<string, string | null> = {};
  const h1 = clean(body.h1, 120);
  const bodyCopy = clean(body.bodyCopy, 6000);
  const metaTitle = clean(body.metaTitle, 70);
  const metaDescription = clean(body.metaDescription, 200);
  if (h1 !== undefined) update.h1 = h1;
  if (bodyCopy !== undefined) update.body_copy = bodyCopy;
  if (metaTitle !== undefined) update.meta_title = metaTitle;
  if (metaDescription !== undefined) update.meta_description = metaDescription;

  if (Object.keys(update).length) {
    const { error } = await admin
      .from('service_areas')
      .update({ ...update, updated_at: new Date().toISOString() })
      .eq('id', areaId)
      .eq('site_id', siteId);
    if (error) {
      console.error('Failed to update service area content:', error);
      return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
    }
  }

  const intro = clean(body.intro, 600);
  if (intro !== undefined) {
    const key = townIntroKey(await primaryCategoryNameForSite(siteId, settings), area.slug);
    // Re-read settings right before writing so a concurrent settings change is not lost.
    const { data: latest } = await admin.from('sites').select('settings').eq('id', siteId).single();
    const current = (latest?.settings || {}) as SiteSettings;
    const intros = { ...(current.city_page_intros || {}) };
    if (intro) intros[key] = intro;
    else delete intros[key];
    const { error } = await admin
      .from('sites')
      .update({ settings: { ...current, city_page_intros: intros } })
      .eq('id', siteId);
    if (error) {
      console.error('Failed to save town intro:', error);
      return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
    }
  }

  await revalidateSite(siteId);
  return NextResponse.json({ success: true });
}
