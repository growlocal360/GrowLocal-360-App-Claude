/**
 * Growth Opportunities — town finder (opportunity detection engine).
 * ----------------------------------------------------------------------------
 * Pure, deterministic: no database or network calls. Given a site's synced
 * Search Console rows and the towns the site already knows about, it finds the
 * towns people search for (e.g. "dryer repair sulphur la") that the site has no
 * page for, scores how sure we are that the word is really a town, and ranks
 * the towns by how much a page could win.
 *
 * Every opportunity points at the v6 address for a town WITHOUT its own GBP:
 * /service-areas/{city}/ (docs/architecture/growlocal360_master_prompt_v6.md).
 * Towns that already have a page (plain town page or a promoted /locations/
 * page) and the Primary Market (its page is the home page) are never surfaced.
 *
 * The store (town-opportunities-store.ts) loads the inputs, confirms unknown
 * words with Google's geocoder, and saves the ranked result per site.
 */

import { citySlug, townPageUrl, PROXIMITY_MILES } from '@/lib/onboarding/site-plan';

// ─── Defaults (tunable) ─────────────────────────────────────────────────────

/** A town needs at least this many impressions (28-day window) to be an opportunity. */
export const MIN_TOWN_IMPRESSIONS = 10;
/** Towns further than this from the Primary Market are treated as outside the business's reach. */
export const MAX_TOWN_DISTANCE_MILES = 60;
/** How many opportunities are kept per site (the dashboard card shows the top 3-5). */
export const MAX_OPPORTUNITIES_PER_SITE = 20;
/** How many top searches are kept per opportunity. */
export const TOP_QUERIES_PER_OPPORTUNITY = 5;
/** Confidence at or above this is "high"; at or above MEDIUM is "medium"; below MEDIUM is dropped. */
export const HIGH_CONFIDENCE = 0.75;
export const MEDIUM_CONFIDENCE = 0.5;

// ─── Types ──────────────────────────────────────────────────────────────────

export interface GscRowInput {
  query: string;
  page_url: string | null;
  clicks: number;
  impressions: number;
  position: number;
}

/** A town the site already knows about (service area, plan town, GBP location, Primary Market). */
export interface SiteTown {
  name: string;
  state: string | null;
  /** In the site's service-area list (service_areas table). */
  inServiceArea: boolean;
  /** A town page or location page exists for it. */
  hasPage: boolean;
  /** Owner or plan excluded it. Never surfaced. */
  excluded?: boolean;
  /** Within ~10 mi of the Primary Market (text-only unless marked priority). */
  proximityCovered?: boolean;
  distanceMiles: number | null;
}

/** A word/phrase confirmed by the geocoder as a real town. */
export interface VerifiedPlace {
  name: string;
  state: string | null;
  latitude: number;
  longitude: number;
  /** Miles from the Primary Market, when its coordinates are known. */
  distanceMiles: number | null;
}

export interface TownOpportunityInput {
  rows: GscRowInput[];
  primaryMarket: { city: string; state: string };
  /** Two-letter state the business is in (falls back to the Primary Market's). */
  siteState?: string | null;
  towns: SiteTown[];
  /**
   * Site words that are never a town: service names, GBP category names,
   * brand names, business name. Tokenized internally.
   */
  vocabulary: string[];
  /** Service names used to tag which services each town's searches ask for. */
  serviceNames?: string[];
  /**
   * Geocoder results for unknown candidates, keyed by candidateKey(). A null
   * value means "looked up, not a town". A missing key means "not looked up".
   */
  verifiedPlaces?: Record<string, VerifiedPlace | null>;
}

export type TownOpportunityAction =
  /** Town isn't in the service area yet: "Yes, I service this area" adds it and its page. */
  | 'add_town'
  /** Town is in the service area but is text-only on /service-areas/: give it its own page. */
  | 'add_page';

export type TownOpportunitySource = 'known_town' | 'geocoded' | 'state_hint';

export interface TownOpportunityQuery {
  query: string;
  impressions: number;
  clicks: number;
  position: number;
  page_url: string | null;
}

export interface TownOpportunity {
  townName: string;
  townState: string | null;
  townSlug: string;
  action: TownOpportunityAction;
  suggestedUrl: string;
  source: TownOpportunitySource;
  confidence: 'high' | 'medium';
  confidenceScore: number;
  impactScore: number;
  /** impactScore × confidenceScore — the ranking key. */
  rankScore: number;
  impressions: number;
  clicks: number;
  /** Impression-weighted average position. */
  avgPosition: number;
  bestPosition: number;
  queryCount: number;
  topQueries: TownOpportunityQuery[];
  services: Array<{ name: string; impressions: number }>;
  distanceMiles: number | null;
  latitude: number | null;
  longitude: number | null;
  reason: string;
}

// ─── Text helpers ───────────────────────────────────────────────────────────

/** Lowercase, drop apostrophes, turn every other non-letter/digit into a space. */
export function normalizeText(s: string): string {
  return (s || '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function tokenize(s: string): string[] {
  const n = normalizeText(s);
  return n ? n.split(' ') : [];
}

/** Normalized town name variants: "St. Martinville" also matches "saint martinville". */
export function townVariants(name: string): string[] {
  const base = normalizeText(name);
  if (!base) return [];
  const out = new Set<string>([base]);
  if (/^st /.test(base)) out.add(base.replace(/^st /, 'saint '));
  if (/^saint /.test(base)) out.add(base.replace(/^saint /, 'st '));
  if (/^mt /.test(base)) out.add(base.replace(/^mt /, 'mount '));
  if (/^mount /.test(base)) out.add(base.replace(/^mount /, 'mt '));
  if (/^ft /.test(base)) out.add(base.replace(/^ft /, 'fort '));
  if (/^fort /.test(base)) out.add(base.replace(/^fort /, 'ft '));
  return [...out];
}

/** Cache key for an unknown candidate: "sulphur|la". */
export function candidateKey(phrase: string, state: string | null): string {
  return `${normalizeText(phrase)}|${(state || '').toLowerCase()}`;
}

const STATES: Record<string, string> = {
  alabama: 'al', alaska: 'ak', arizona: 'az', arkansas: 'ar', california: 'ca', colorado: 'co',
  connecticut: 'ct', delaware: 'de', florida: 'fl', georgia: 'ga', hawaii: 'hi', idaho: 'id',
  illinois: 'il', indiana: 'in', iowa: 'ia', kansas: 'ks', kentucky: 'ky', louisiana: 'la',
  maine: 'me', maryland: 'md', massachusetts: 'ma', michigan: 'mi', minnesota: 'mn',
  mississippi: 'ms', missouri: 'mo', montana: 'mt', nebraska: 'ne', nevada: 'nv',
  'new hampshire': 'nh', 'new jersey': 'nj', 'new mexico': 'nm', 'new york': 'ny',
  'north carolina': 'nc', 'north dakota': 'nd', ohio: 'oh', oklahoma: 'ok', oregon: 'or',
  pennsylvania: 'pa', 'rhode island': 'ri', 'south carolina': 'sc', 'south dakota': 'sd',
  tennessee: 'tn', texas: 'tx', utah: 'ut', vermont: 'vt', virginia: 'va', washington: 'wa',
  'west virginia': 'wv', wisconsin: 'wi', wyoming: 'wy', 'district of columbia': 'dc',
};
const STATE_ABBRS = new Set(Object.values(STATES));

/** "Louisiana" / "LA" / "la" → "la"; unknown → null. */
export function stateAbbr(s: string | null | undefined): string | null {
  const n = normalizeText(s || '');
  if (!n) return null;
  if (STATE_ABBRS.has(n)) return n;
  return STATES[n] ?? null;
}

/**
 * Words that are never part of a town name in a home-service search: intent
 * and filler words, generic trade words, and common appliance / HVAC / plumbing
 * brands. Site-specific words (services, categories, brands, business name)
 * are added per site.
 */
const GENERIC_WORDS = new Set(
  `a an the and or of in on at to for from with without by near me my i you your our is are was be can do does
  how much what why when where who which best top good great cheap cheapest affordable low cost costs price prices
  pricing quote quotes estimate estimates free emergency 24 7 24 7 hour hours same day today now open local nearby
  around area areas closest close company companies business co llc inc contractor contractors service services
  repair repairs repairing fix fixing fixed install installs installation installer installers replace replacing
  replacement replacements clean cleaning cleaner cleaners maintenance tune up inspection inspections check
  technician technicians tech techs man men guy guys pro pros professional professionals expert experts
  specialist specialists reviews review rated rating ratings licensed insured certified authorized
  residential commercial home house houses apartment apartments office new old used parts part not no wont
  working work works broken leaking leak leaks noisy noise loud stopped stuck problem problems issue issues
  appliance appliances plumber plumbers plumbing electrician electricians electrical hvac ac air conditioning
  conditioner heating heater heat pump furnace roof roofing roofer roofers vent vents dryer dryers washer washers
  refrigerator refrigerators fridge fridges freezer freezers dishwasher dishwashers oven ovens stove stoves range
  ranges microwave microwaves cooktop ice maker garage door doors window windows water sewer drain drains duct ducts
  county parish city town township village state usa us
  ge lg samsung whirlpool maytag kenmore frigidaire bosch kitchenaid electrolux amana speed queen sub zero subzero
  viking thermador wolf miele jennair jenn haier hotpoint fisher paykel dacor monogram cafe carrier trane lennox
  rheem goodman ruud york bryant daikin mitsubishi american standard`.split(/\s+/).filter(Boolean)
);

// ─── Extraction ─────────────────────────────────────────────────────────────

export interface KnownTownEntry {
  town: SiteTown;
  variants: string[][]; // token arrays
}

function indexOfSeq(tokens: string[], seq: string[], from = 0): number {
  outer: for (let i = from; i + seq.length <= tokens.length; i++) {
    for (let j = 0; j < seq.length; j++) if (tokens[i + j] !== seq[j]) continue outer;
    return i;
  }
  return -1;
}

export interface TownMention {
  kind: 'known' | 'candidate';
  /** Known: the SiteTown. */
  town?: SiteTown;
  /** Candidate: the leftover phrase (normalized) and any state named in the search. */
  phrase?: string;
  stateHint?: string | null;
}

/**
 * Find which town a search is about. Known towns are matched first, longest
 * name first, at word boundaries ("lake charles" wins over "charles"). If no
 * known town matches, the search is stripped of site and generic words; a
 * single leftover run of 1-3 words is returned as a candidate town.
 * Searches about two or more places, or with no leftover, return [].
 */
export function findTownMentions(
  query: string,
  known: KnownTownEntry[],
  stopWords: Set<string>,
  siteState: string | null,
): TownMention[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];

  // Known towns: longest variants first, each token used once.
  const used = new Array(tokens.length).fill(false);
  const hits: TownMention[] = [];
  const seen = new Set<SiteTown>();
  const ordered = known
    .flatMap((k) => k.variants.map((v) => ({ k, v })))
    .sort((a, b) => b.v.length - a.v.length || b.v.join(' ').length - a.v.join(' ').length);
  for (const { k, v } of ordered) {
    if (seen.has(k.town)) continue;
    let at = indexOfSeq(tokens, v);
    while (at >= 0 && used.slice(at, at + v.length).some(Boolean)) at = indexOfSeq(tokens, v, at + 1);
    if (at < 0) continue;
    for (let i = at; i < at + v.length; i++) used[i] = true;
    seen.add(k.town);
    hits.push({ kind: 'known', town: k.town });
  }
  if (hits.length > 0) return hits;

  // Unknown: strip zips, numbers, state names, site + generic words.
  let stateHint: string | null = null;
  const keep: boolean[] = tokens.map(() => true);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    // Two-word state names ("new york", "north carolina").
    if (i + 1 < tokens.length && STATES[`${t} ${tokens[i + 1]}`]) {
      stateHint = STATES[`${t} ${tokens[i + 1]}`];
      keep[i] = keep[i + 1] = false;
      i++;
      continue;
    }
    if (STATES[t]) {
      stateHint = STATES[t];
      keep[i] = false;
      continue;
    }
    // A two-letter abbreviation counts only when it's the site's own state
    // ("sulphur la"), since many collide with ordinary words (in, me, or, oh).
    if (siteState && t === siteState && tokens[i - 1] !== 'near') {
      stateHint = t;
      keep[i] = false;
      continue;
    }
    if (/\d/.test(t) || t.length < 2 || stopWords.has(t) || GENERIC_WORDS.has(t)) keep[i] = false;
  }

  const runs: string[][] = [];
  let cur: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (keep[i]) cur.push(tokens[i]);
    else if (cur.length) {
      runs.push(cur);
      cur = [];
    }
  }
  if (cur.length) runs.push(cur);
  if (runs.length !== 1) return [];
  const run = runs[0];
  if (run.length > 3) return [];
  const phrase = run.join(' ');
  if (phrase.replace(/ /g, '').length < 4) return [];
  return [{ kind: 'candidate', phrase, stateHint }];
}

/**
 * One entry per town slug. Several sources can describe one town (service
 * area + plan + GBP location): what any of them knows wins (has a page,
 * excluded, in the service area).
 */
export function mergeTowns(towns: SiteTown[]): Map<string, SiteTown> {
  const bySlug = new Map<string, SiteTown>();
  for (const t of towns) {
    const s = citySlug(t.name || '');
    if (!s) continue;
    const prev = bySlug.get(s);
    if (!prev) {
      bySlug.set(s, { ...t });
      continue;
    }
    bySlug.set(s, {
      ...prev,
      state: prev.state || t.state,
      inServiceArea: prev.inServiceArea || t.inServiceArea,
      hasPage: prev.hasPage || t.hasPage,
      excluded: prev.excluded || t.excluded,
      proximityCovered: prev.proximityCovered || t.proximityCovered,
      distanceMiles: prev.distanceMiles ?? t.distanceMiles,
    });
  }
  return bySlug;
}

function buildKnownIndex(towns: SiteTown[]): KnownTownEntry[] {
  return towns
    .filter((t) => normalizeText(t.name))
    .map((town) => ({ town, variants: townVariants(town.name).map((v) => v.split(' ')) }));
}

function buildStopWords(vocabulary: string[], towns: SiteTown[], primaryMarket: string): Set<string> {
  const townTokens = new Set<string>([...towns.map((t) => t.name), primaryMarket].flatMap(tokenize));
  const stop = new Set<string>();
  for (const word of vocabulary.flatMap(tokenize)) {
    if (word.length >= 2 && !townTokens.has(word)) stop.add(word);
  }
  return stop;
}

/**
 * Unknown candidate phrases worth confirming with the geocoder, most
 * impressions first. The store looks up the first N and passes the answers
 * back as `verifiedPlaces`.
 */
export function unverifiedCandidates(input: TownOpportunityInput): Array<{ key: string; phrase: string; state: string | null; impressions: number }> {
  const siteState = stateAbbr(input.siteState) ?? stateAbbr(input.primaryMarket.state);
  const known = buildKnownIndex([...mergeTowns(input.towns).values()]);
  const stop = buildStopWords(input.vocabulary, input.towns, input.primaryMarket.city);
  const byKey = new Map<string, { key: string; phrase: string; state: string | null; impressions: number }>();
  for (const row of input.rows) {
    for (const m of findTownMentions(row.query, known, stop, siteState)) {
      if (m.kind !== 'candidate' || !m.phrase) continue;
      const state = m.stateHint ?? siteState;
      const key = candidateKey(m.phrase, state);
      if (input.verifiedPlaces && key in input.verifiedPlaces) continue;
      const e = byKey.get(key) ?? { key, phrase: m.phrase, state, impressions: 0 };
      e.impressions += row.impressions || 0;
      byKey.set(key, e);
    }
  }
  return [...byKey.values()].filter((c) => c.impressions >= MIN_TOWN_IMPRESSIONS).sort((a, b) => b.impressions - a.impressions);
}

// ─── Scoring ────────────────────────────────────────────────────────────────

/**
 * How much a dedicated page could move a town's searches, by current average
 * position. Already top 3: little to gain. Page 2-3: the sweet spot. Deeper
 * than that, Google barely connects the site to the town yet.
 */
export function positionFactor(avgPosition: number): number {
  if (!avgPosition || avgPosition <= 3) return 0.3;
  if (avgPosition <= 10) return 0.7;
  if (avgPosition <= 20) return 1;
  if (avgPosition <= 50) return 0.8;
  return 0.5;
}

export function impactScore(impressions: number, clicks: number, avgPosition: number): number {
  return Math.round((impressions * positionFactor(avgPosition) + clicks * 3) * 10) / 10;
}

/** Path part of a GSC page URL, normalized ("https://x.com/Service-Areas/Sulphur/" → "service-areas/sulphur"). */
function pagePath(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).pathname.toLowerCase().replace(/^\/+|\/+$/g, '');
  } catch {
    return url.toLowerCase().replace(/^https?:\/\/[^/]+/, '').replace(/^\/+|\/+$/g, '');
  }
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

interface Bucket {
  townName: string;
  townState: string | null;
  slug: string;
  source: TownOpportunitySource;
  site: SiteTown | null;
  place: VerifiedPlace | null;
  rows: GscRowInput[];
}

/**
 * Detect, score and rank missing-town opportunities for one site.
 */
export function detectTownOpportunities(input: TownOpportunityInput): TownOpportunity[] {
  const siteState = stateAbbr(input.siteState) ?? stateAbbr(input.primaryMarket.state);
  const pmSlug = citySlug(input.primaryMarket.city || '');
  const knownBySlug = mergeTowns(input.towns);
  const known = buildKnownIndex([...knownBySlug.values()]);
  const stop = buildStopWords(input.vocabulary, input.towns, input.primaryMarket.city);
  const verified = input.verifiedPlaces || {};
  const buckets = new Map<string, Bucket>();
  const add = (slug: string, init: () => Omit<Bucket, 'rows'>, row: GscRowInput) => {
    let b = buckets.get(slug);
    if (!b) {
      b = { ...init(), rows: [] };
      buckets.set(slug, b);
    }
    b.rows.push(row);
  };

  for (const row of input.rows) {
    const mentions = findTownMentions(row.query, known, stop, siteState);
    // A search naming two places doesn't tell us which one the searcher wants.
    if (mentions.length !== 1) continue;
    const m = mentions[0];
    if (m.kind === 'known' && m.town) {
      const slug = citySlug(m.town.name);
      const site = knownBySlug.get(slug) ?? m.town;
      add(slug, () => ({ townName: m.town!.name, townState: m.town!.state, slug, source: 'known_town', site, place: null }), row);
      continue;
    }
    if (m.kind === 'candidate' && m.phrase) {
      const state = m.stateHint ?? siteState;
      const key = candidateKey(m.phrase, state);
      const place = verified[key];
      if (place === null) continue; // looked up: not a town
      if (place) {
        const slug = citySlug(place.name);
        // The geocoder may resolve a variant ("st martinville") to a known town.
        const site = knownBySlug.get(slug) ?? null;
        add(slug, () => ({ townName: place.name, townState: place.state, slug, source: site ? 'known_town' : 'geocoded', site, place }), row);
        continue;
      }
      // Not looked up. Only a search that names the state is good enough to keep.
      if (!m.stateHint) continue;
      const name = m.phrase.replace(/\b[a-z]/g, (c) => c.toUpperCase());
      const slug = citySlug(name);
      const site = knownBySlug.get(slug) ?? null;
      add(slug, () => ({ townName: name, townState: m.stateHint ?? null, slug, source: site ? 'known_town' : 'state_hint', site, place: null }), row);
    }
  }

  const serviceMatchers = (input.serviceNames || [])
    .map((name) => ({ name, tokens: tokenize(name).filter((t) => !['repair', 'repairs', 'service', 'services', 'and', 'installation', 'replacement'].includes(t)) }))
    .filter((s) => s.tokens.length > 0);

  const out: TownOpportunity[] = [];
  for (const b of buckets.values()) {
    if (b.slug === pmSlug || !b.slug) continue; // the home page is the Primary Market's page
    const site = b.site;
    if (site?.excluded) continue;

    // Already has a page: the plan says so, or Google is already sending these
    // searches to the town's own page.
    const ownPaths = new Set([`service-areas/${b.slug}`, `locations/${b.slug}`]);
    const landsOnOwnPage = b.rows.some((r) => {
      const p = pagePath(r.page_url);
      return !!p && [...ownPaths].some((own) => p === own || p.startsWith(`${own}/`));
    });
    if (site?.hasPage || landsOnOwnPage) continue;

    const distanceMiles = site?.distanceMiles ?? b.place?.distanceMiles ?? null;
    if (distanceMiles != null && distanceMiles > MAX_TOWN_DISTANCE_MILES) continue;
    // A confirmed town in another state with no known distance is too uncertain.
    const townState = stateAbbr(b.townState);
    if (!site && distanceMiles == null && townState && siteState && townState !== siteState) continue;

    let impressions = 0;
    let clicks = 0;
    let weightedPos = 0;
    let bestPosition = Infinity;
    const queries = new Map<string, TownOpportunityQuery>();
    const services = new Map<string, number>();
    for (const r of b.rows) {
      const imp = r.impressions || 0;
      impressions += imp;
      clicks += r.clicks || 0;
      weightedPos += (r.position || 0) * imp;
      if (r.position && r.position < bestPosition) bestPosition = r.position;
      // gsc_queries stores one row per query + landing page; merge pages per query.
      const q = queries.get(r.query);
      if (!q) queries.set(r.query, { query: r.query, impressions: imp, clicks: r.clicks || 0, position: r.position || 0, page_url: r.page_url });
      else {
        const total = q.impressions + imp;
        q.position = total > 0 ? (q.position * q.impressions + (r.position || 0) * imp) / total : q.position;
        if (imp > q.impressions) q.page_url = r.page_url;
        q.impressions = total;
        q.clicks += r.clicks || 0;
      }
      const qTokens = new Set(tokenize(r.query));
      for (const s of serviceMatchers) {
        if (s.tokens.every((t) => qTokens.has(t))) services.set(s.name, (services.get(s.name) || 0) + imp);
      }
    }
    if (impressions < MIN_TOWN_IMPRESSIONS) continue;
    const avgPosition = impressions > 0 ? weightedPos / impressions : 0;

    let confidence = b.source === 'known_town' ? 0.9 : b.source === 'geocoded' ? 0.8 : 0.5;
    if (queries.size >= 3) confidence += 0.05;
    if (services.size > 0) confidence += 0.05;
    confidence = Math.min(1, round2(confidence));
    if (confidence < MEDIUM_CONFIDENCE) continue;

    const impact = impactScore(impressions, clicks, avgPosition);
    const action: TownOpportunityAction = site?.inServiceArea ? 'add_page' : 'add_town';
    const proximity = site?.proximityCovered || (distanceMiles != null && distanceMiles <= PROXIMITY_MILES);
    const topQueries = [...queries.values()]
      .sort((a, b2) => b2.impressions - a.impressions)
      .slice(0, TOP_QUERIES_PER_OPPORTUNITY)
      .map((q) => ({ ...q, position: round1(q.position) }));

    const label = b.townState ? `${b.townName}, ${b.townState.toUpperCase()}` : b.townName;
    const reasonParts = [
      `${label} showed up in ${queries.size} search${queries.size === 1 ? '' : 'es'} (${impressions} impressions, average position ${round1(avgPosition)}) and the site has no page for it.`,
      action === 'add_town' ? 'It is not in the service area yet.' : 'It is in the service area but only listed as text.',
    ];
    if (proximity) reasonParts.push(`It is within ${PROXIMITY_MILES} miles of ${input.primaryMarket.city}, so a page needs the priority toggle.`);
    if (b.source === 'state_hint') reasonParts.push('The town name was not confirmed on a map.');

    out.push({
      townName: b.townName,
      townState: b.townState ? b.townState.toUpperCase() : null,
      townSlug: b.slug,
      action,
      suggestedUrl: townPageUrl(b.townName),
      source: b.source,
      confidence: confidence >= HIGH_CONFIDENCE ? 'high' : 'medium',
      confidenceScore: confidence,
      impactScore: impact,
      rankScore: round1(impact * confidence),
      impressions,
      clicks,
      avgPosition: round1(avgPosition),
      bestPosition: Number.isFinite(bestPosition) ? round1(bestPosition) : 0,
      queryCount: queries.size,
      topQueries,
      services: [...services.entries()].sort((a, c) => c[1] - a[1]).map(([name, imp]) => ({ name, impressions: imp })),
      distanceMiles: distanceMiles != null ? round1(distanceMiles) : null,
      latitude: b.place?.latitude ?? null,
      longitude: b.place?.longitude ?? null,
      reason: reasonParts.join(' '),
    });
  }

  return out
    .sort((a, b) => b.rankScore - a.rankScore || b.impressions - a.impressions || a.townSlug.localeCompare(b.townSlug))
    .slice(0, MAX_OPPORTUNITIES_PER_SITE);
}
