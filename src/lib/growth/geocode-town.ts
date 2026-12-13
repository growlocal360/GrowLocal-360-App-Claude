/**
 * Confirm that a word from a search ("sulphur") is a real town, using Google's
 * Geocoding API (the same GOOGLE_PLACES_API_KEY the rank scanner geocodes with).
 * Only answers that are a town-level place AND whose name matches the word count:
 * "whirlpool, LA" must not turn into some street or parish.
 */

import { normalizeText, townVariants, stateAbbr, type VerifiedPlace } from './town-opportunities';

/** Place types that mean "a town" (or a named part of one). */
const TOWN_TYPES = new Set([
  'locality',
  'sublocality',
  'sublocality_level_1',
  'neighborhood',
  'administrative_area_level_3',
  'postal_town',
  'colloquial_area',
]);

interface GeocodeComponent {
  long_name: string;
  short_name: string;
  types: string[];
}
interface GeocodeResult {
  types?: string[];
  partial_match?: boolean;
  address_components?: GeocodeComponent[];
  geometry?: { location?: { lat: number; lng: number } };
}
export interface GeocodeResponse {
  status?: string;
  results?: GeocodeResult[];
}

/** Haversine distance in miles. */
export function milesBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 3959;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/**
 * Read a geocoder answer for `phrase`. Returns the town, or null when the
 * answer isn't a town whose name matches the phrase.
 */
export function parseTownGeocode(
  phrase: string,
  response: GeocodeResponse,
  origin: { lat: number; lng: number } | null,
): VerifiedPlace | null {
  if (response.status && response.status !== 'OK') return null;
  const want = new Set(townVariants(phrase));
  for (const r of response.results || []) {
    if (r.partial_match) continue;
    if (!(r.types || []).some((t) => TOWN_TYPES.has(t))) continue;
    const comps = r.address_components || [];
    const town = comps.find((c) => c.types.some((t) => TOWN_TYPES.has(t)) && townVariants(c.long_name).some((v) => want.has(v)));
    const loc = r.geometry?.location;
    if (!town || !loc) continue;
    const state = comps.find((c) => c.types.includes('administrative_area_level_1'));
    return {
      name: town.long_name,
      state: stateAbbr(state?.short_name)?.toUpperCase() ?? null,
      latitude: loc.lat,
      longitude: loc.lng,
      distanceMiles: origin ? Math.round(milesBetween(origin, { lat: loc.lat, lng: loc.lng }) * 10) / 10 : null,
    };
  }
  return null;
}

/**
 * Look a phrase up. Returns:
 *   - the town when Google confirms it,
 *   - null when Google answered and it isn't a town,
 *   - undefined when the lookup itself failed (don't cache; try next week).
 */
export async function geocodeTown(
  phrase: string,
  state: string | null,
  opts: { apiKey: string; origin: { lat: number; lng: number } | null; fetchImpl?: typeof fetch },
): Promise<VerifiedPlace | null | undefined> {
  const doFetch = opts.fetchImpl ?? fetch;
  const address = [normalizeText(phrase), state ? state.toUpperCase() : null].filter(Boolean).join(', ');
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&components=country:US&key=${opts.apiKey}`;
  try {
    const res = await doFetch(url);
    if (!res.ok) return undefined;
    const json = (await res.json()) as GeocodeResponse;
    if (json.status === 'ZERO_RESULTS') return null;
    if (json.status && json.status !== 'OK') return undefined;
    return parseTownGeocode(phrase, json, opts.origin);
  } catch {
    return undefined;
  }
}
