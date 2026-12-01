import { normalizeCategorySlug } from '@/lib/utils/slugify';
import { getCategoriesWithServices } from '@/lib/sites/get-services';
import type { SiteSettings } from '@/types/database';

/**
 * A town page's intro (the line under its H1) lives in
 * `site.settings.city_page_intros`, keyed `{primary-category-slug}/{town-slug}`.
 * The renderer, the generator and the dashboard editor must agree on that key,
 * so it is built in one place.
 */
export function townIntroKey(primaryCategoryName: string, townSlug: string): string {
  return `${normalizeCategorySlug(primaryCategoryName)}/${townSlug}`.toLowerCase();
}

/** The primary category name the town page renders with (same fallback chain). */
export async function primaryCategoryNameForSite(siteId: string, settings: SiteSettings | null): Promise<string> {
  const { categories } = await getCategoriesWithServices(siteId);
  const primary = categories.find((c) => c.is_primary) || categories[0];
  return primary?.gbp_category?.display_name || settings?.core_industry || 'Services';
}
