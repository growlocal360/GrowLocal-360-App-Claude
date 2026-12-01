'use client';

/**
 * Google Maps embed for a city (Maps Embed API "place" mode draws the city
 * boundary for a locality query). Rendered under the lead form on city and
 * service-area pages. Free/unlimited on the Embed API; needs
 * NEXT_PUBLIC_GOOGLE_MAPS_KEY.
 */
export function PremiumCityMap({ city, state }: { city: string; state?: string | null }) {
  const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY;
  if (!key || !city) return null;
  const label = state ? `${city}, ${state}` : city;
  return (
    <div className="pm-asidemap">
      <iframe
        title={`Map of ${label}`}
        loading="lazy"
        referrerPolicy="no-referrer-when-downgrade"
        src={`https://www.google.com/maps/embed/v1/place?key=${key}&q=${encodeURIComponent(label)}`}
        allowFullScreen
      />
      <div className="pm-asidemap-cap">Serving {label}</div>
    </div>
  );
}

/**
 * Full-width map of the business, the Premium counterpart of the standard
 * template's EmbeddedMapSection: the GBP listing when we have its Place ID
 * (shows the listing, reviews and hours), otherwise the street address.
 */
export function PremiumMapSection({
  location,
}: {
  location: { gbp_place_id?: string | null; address_line1?: string | null; city?: string | null; state?: string | null; zip_code?: string | null } | null;
}) {
  const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY;
  if (!key || !location) return null;
  let query: string;
  if (location.gbp_place_id) {
    query = `place_id:${location.gbp_place_id}`;
  } else if (location.address_line1 || location.city) {
    query = encodeURIComponent(
      [location.address_line1, location.city, [location.state, location.zip_code].filter(Boolean).join(' ')].filter(Boolean).join(', ')
    );
  } else {
    return null;
  }
  const label = [location.city, location.state].filter(Boolean).join(', ');
  return (
    <div className="pm-mapsec">
      <iframe
        title={label ? `Map of ${label}` : 'Map'}
        loading="lazy"
        referrerPolicy="no-referrer-when-downgrade"
        src={`https://www.google.com/maps/embed/v1/place?key=${key}&q=${query}`}
        allowFullScreen
      />
    </div>
  );
}
