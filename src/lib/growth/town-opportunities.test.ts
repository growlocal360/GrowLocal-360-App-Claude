import { describe, it, expect } from 'vitest';
import {
  detectTownOpportunities,
  unverifiedCandidates,
  candidateKey,
  positionFactor,
  stateAbbr,
  townVariants,
  MIN_TOWN_IMPRESSIONS,
  type SiteTown,
  type TownOpportunityInput,
  type GscRowInput,
} from './town-opportunities';
import { parseTownGeocode, milesBetween } from './geocode-town';
import { buildSiteTowns, toOpportunityRecords } from './town-opportunities-store';

const row = (query: string, impressions: number, position: number, clicks = 0, page_url: string | null = 'https://example.com/'): GscRowInput => ({
  query,
  impressions,
  position,
  clicks,
  page_url,
});

const town = (name: string, over: Partial<SiteTown> = {}): SiteTown => ({
  name,
  state: 'LA',
  inServiceArea: true,
  hasPage: false,
  distanceMiles: 20,
  ...over,
});

// A Lake Charles appliance repair site.
const base = (over: Partial<TownOpportunityInput> = {}): TownOpportunityInput => ({
  rows: [],
  primaryMarket: { city: 'Lake Charles', state: 'LA' },
  siteState: 'LA',
  towns: [
    town('Lake Charles', { hasPage: true, distanceMiles: 0 }),
    town('Sulphur', { distanceMiles: 11 }), // in service area, text-only
    town('Moss Bluff', { distanceMiles: 9, proximityCovered: true }),
    town('Jennings', { hasPage: true, distanceMiles: 35 }), // already has a town page
    town('DeRidder', { excluded: true, distanceMiles: 48 }),
  ],
  vocabulary: ['Refrigerator Repair', 'Dryer Repair', 'Washer Repair', 'Appliance repair service', 'Whirlpool', 'Kingdom Appliance Repair'],
  serviceNames: ['Refrigerator Repair', 'Dryer Repair', 'Washer Repair'],
  ...over,
});

describe('town helpers', () => {
  it('reads state names and abbreviations', () => {
    expect(stateAbbr('Louisiana')).toBe('la');
    expect(stateAbbr('LA')).toBe('la');
    expect(stateAbbr('new york')).toBe('ny');
    expect(stateAbbr('nowhere')).toBeNull();
  });
  it('matches saint / st and fort / ft variants', () => {
    expect(townVariants('St. Martinville')).toEqual(expect.arrayContaining(['st martinville', 'saint martinville']));
    expect(townVariants('Fort Polk')).toEqual(expect.arrayContaining(['fort polk', 'ft polk']));
  });
  it('weights page 2 positions highest', () => {
    expect(positionFactor(2)).toBeLessThan(positionFactor(15));
    expect(positionFactor(15)).toBe(1);
    expect(positionFactor(80)).toBeLessThan(positionFactor(30));
  });
});

describe('detectTownOpportunities', () => {
  it('surfaces a text-only service-area town at /service-areas/{city}/', () => {
    const out = detectTownOpportunities(
      base({
        rows: [
          row('refrigerator repair sulphur la', 120, 14),
          row('dryer repair sulphur', 60, 18),
          row('appliance repair in sulphur louisiana', 40, 22, 1),
        ],
      })
    );
    expect(out).toHaveLength(1);
    const o = out[0];
    expect(o.townName).toBe('Sulphur');
    expect(o.action).toBe('add_page');
    expect(o.suggestedUrl).toBe('/service-areas/sulphur/');
    expect(o.source).toBe('known_town');
    expect(o.confidence).toBe('high');
    expect(o.impressions).toBe(220);
    expect(o.clicks).toBe(1);
    expect(o.queryCount).toBe(3);
    expect(o.avgPosition).toBeCloseTo((120 * 14 + 60 * 18 + 40 * 22) / 220, 1);
    expect(o.services.map((s) => s.name)).toEqual(['Refrigerator Repair', 'Dryer Repair']);
    expect(o.reason).toContain('only listed as text');
  });

  it('never surfaces the Primary Market, a town with a page, or an excluded town', () => {
    const out = detectTownOpportunities(
      base({
        rows: [
          row('appliance repair lake charles', 900, 4),
          row('washer repair jennings la', 80, 12),
          row('dryer repair deridder', 70, 15),
        ],
      })
    );
    expect(out).toEqual([]);
  });

  it('treats searches already landing on the town page as covered', () => {
    const out = detectTownOpportunities(
      base({ rows: [row('appliance repair sulphur', 100, 9, 2, 'https://example.com/service-areas/sulphur/')] })
    );
    expect(out).toEqual([]);
  });

  it('flags towns within 10 miles as needing the priority toggle', () => {
    const out = detectTownOpportunities(base({ rows: [row('dryer repair moss bluff', 50, 16)] }));
    expect(out[0].townName).toBe('Moss Bluff');
    expect(out[0].reason).toContain('priority toggle');
  });

  it('turns a geocoder-confirmed new town into an add_town opportunity', () => {
    const input = base({ rows: [row('washer repair westlake', 75, 19), row('westlake appliance repair', 30, 25)] });
    const cands = unverifiedCandidates(input);
    expect(cands).toEqual([{ key: 'westlake|la', phrase: 'westlake', state: 'la', impressions: 105 }]);
    const out = detectTownOpportunities({
      ...input,
      verifiedPlaces: { 'westlake|la': { name: 'Westlake', state: 'LA', latitude: 30.24, longitude: -93.25, distanceMiles: 4.5 } },
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ townName: 'Westlake', action: 'add_town', source: 'geocoded', suggestedUrl: '/service-areas/westlake/', confidence: 'high', distanceMiles: 4.5 });
  });

  it('drops words the geocoder says are not towns, and unconfirmed words with no state named', () => {
    const rows = [row('whirlpool cabrio washer', 300, 30), row('fridge humming loudly', 200, 40)];
    expect(unverifiedCandidates(base({ rows })).map((c) => c.key)).toEqual(['cabrio|la', 'humming loudly|la']);
    expect(detectTownOpportunities(base({ rows, verifiedPlaces: { [candidateKey('cabrio', 'la')]: null } }))).toEqual([]);
    expect(detectTownOpportunities(base({ rows }))).toEqual([]);
  });

  it('keeps an unconfirmed town only when the search names the state, at medium confidence', () => {
    const out2 = detectTownOpportunities(base({ rows: [row('dryer repair vinton la', 40, 21)] }));
    expect(out2).toHaveLength(1);
    expect(out2[0]).toMatchObject({ townName: 'Vinton', source: 'state_hint', confidence: 'medium', action: 'add_town' });
  });

  it('drops towns outside the reach of the business', () => {
    const input = base({ rows: [row('appliance repair houston', 500, 60)] });
    const out = detectTownOpportunities({
      ...input,
      verifiedPlaces: { 'houston|la': { name: 'Houston', state: 'TX', latitude: 29.76, longitude: -95.37, distanceMiles: 130 } },
    });
    expect(out).toEqual([]);
  });

  it('matches a known town before reading its name as a state (Iowa, LA)', () => {
    const out = detectTownOpportunities(base({ towns: [...base().towns, town('Iowa', { distanceMiles: 15 })], rows: [row('dryer repair iowa la', 40, 21)] }));
    expect(out[0]).toMatchObject({ townName: 'Iowa', action: 'add_page' });
  });

  it('skips searches that name two towns', () => {
    expect(detectTownOpportunities(base({ rows: [row('appliance repair sulphur to moss bluff', 90, 15)] }))).toEqual([]);
  });

  it('needs the minimum impressions', () => {
    expect(detectTownOpportunities(base({ rows: [row('dryer repair sulphur', MIN_TOWN_IMPRESSIONS - 1, 15)] }))).toEqual([]);
  });

  it('ranks by impact: more impressions on page 2 beat fewer near the top', () => {
    const out = detectTownOpportunities(
      base({
        towns: [...base().towns, town('Vinton', { distanceMiles: 25 }), town('Iowa', { distanceMiles: 15 })],
        rows: [row('dryer repair vinton', 200, 15), row('dryer repair iowa', 300, 2), row('dryer repair sulphur', 60, 18)],
      })
    );
    expect(out.map((o) => o.townName)).toEqual(['Vinton', 'Iowa', 'Sulphur']);
    expect(out[0].impactScore).toBe(200);
    expect(out[1].impactScore).toBe(90);
  });

  it('merges one query across several landing pages', () => {
    const out = detectTownOpportunities(
      base({ rows: [row('dryer repair sulphur', 40, 10, 0, 'https://example.com/'), row('dryer repair sulphur', 60, 20, 1, 'https://example.com/dryer-repair/')] })
    );
    expect(out[0].queryCount).toBe(1);
    expect(out[0].topQueries[0]).toEqual({ query: 'dryer repair sulphur', impressions: 100, clicks: 1, position: 16, page_url: 'https://example.com/dryer-repair/' });
  });
});

describe('geocoder answers', () => {
  const answer = (name: string, types = ['locality', 'political'], partial = false) => ({
    status: 'OK',
    results: [
      {
        types,
        partial_match: partial,
        address_components: [
          { long_name: name, short_name: name, types },
          { long_name: 'Louisiana', short_name: 'LA', types: ['administrative_area_level_1', 'political'] },
        ],
        geometry: { location: { lat: 30.24, lng: -93.25 } },
      },
    ],
  });
  it('accepts a town whose name matches', () => {
    const p = parseTownGeocode('westlake', answer('Westlake'), { lat: 30.2266, lng: -93.2174 });
    expect(p).toMatchObject({ name: 'Westlake', state: 'LA' });
    expect(p!.distanceMiles).toBeGreaterThan(0);
    expect(p!.distanceMiles).toBeLessThan(5);
  });
  it('rejects a different place, a partial match, or a non-town result', () => {
    expect(parseTownGeocode('cabrio', answer('Lake Charles'), null)).toBeNull();
    expect(parseTownGeocode('westlake', answer('Westlake', ['locality'], true), null)).toBeNull();
    expect(parseTownGeocode('calcasieu', answer('Calcasieu Parish', ['administrative_area_level_2']), null)).toBeNull();
    expect(parseTownGeocode('westlake', { status: 'ZERO_RESULTS', results: [] }, null)).toBeNull();
  });
  it('measures miles', () => {
    expect(milesBetween({ lat: 30.2266, lng: -93.2174 }, { lat: 30.2266, lng: -93.2174 })).toBe(0);
    expect(Math.round(milesBetween({ lat: 30.2266, lng: -93.2174 }, { lat: 29.7604, lng: -95.3698 }))).toBeGreaterThan(120);
  });
});

describe('store helpers', () => {
  it('builds site towns from a v6 plan, service areas and locations', () => {
    const towns = buildSiteTowns({
      plan: {
        version: 6,
        generated_at: '2026-12-01T00:00:00Z',
        travel_strategy: 'regional',
        primary_market: { city: 'Lake Charles', state: 'LA' },
        gbp_website_link_recommendation: '/',
        pages: [],
        cities: [
          { city: 'Sulphur', state: 'LA', slug: 'sulphur', treatment: 'text_mention_only', has_page: false, page_url: null, distance_from_primary_market: 11, reason: '' },
          { city: 'Jennings', state: 'LA', slug: 'jennings', treatment: 'plain_page', has_page: true, page_url: '/service-areas/jennings/', distance_from_primary_market: 35, reason: '' },
        ],
        do_not_build: [],
      },
      serviceAreas: [
        { name: 'Sulphur', state: 'LA', distance_miles: 11, is_anchor: false },
        { name: 'Jennings', state: 'LA', distance_miles: 35, is_anchor: false },
      ],
      locations: [{ city: 'Orange', state: 'TX' }],
      primaryMarket: { city: 'Lake Charles', state: 'LA' },
    });
    const sulphur = towns.filter((t) => t.name === 'Sulphur');
    expect(sulphur.some((t) => t.hasPage)).toBe(false);
    expect(sulphur.some((t) => t.inServiceArea)).toBe(true);
    expect(towns.find((t) => t.name === 'Orange')?.hasPage).toBe(true);
    expect(towns.find((t) => t.name === 'Lake Charles')?.hasPage).toBe(true);
  });

  it('treats every service area as having a page when the site has no v6 plan', () => {
    const towns = buildSiteTowns({
      plan: null,
      serviceAreas: [{ name: 'Sulphur', state: 'LA', distance_miles: 11, is_anchor: false }],
      locations: [],
      primaryMarket: { city: 'Lake Charles', state: 'LA' },
    });
    expect(towns.find((t) => t.name === 'Sulphur')?.hasPage).toBe(true);
  });

  it('numbers saved rows by rank and leaves status alone', () => {
    const out = detectTownOpportunities(base({ rows: [row('dryer repair sulphur', 60, 18)] }));
    const recs = toOpportunityRecords('site-1', out, { detectedAt: '2026-12-14T06:00:00.000Z', windowStart: '2026-11-16', windowEnd: '2026-12-14' });
    expect(recs[0]).toMatchObject({ site_id: 'site-1', kind: 'town', town_slug: 'sulphur', rank: 1, suggested_url: '/service-areas/sulphur/' });
    expect('status' in recs[0]).toBe(false);
  });
});
