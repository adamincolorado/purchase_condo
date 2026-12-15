/**
 * Market context for a listing, computed from the other listings the same
 * search found (the "pool") plus recent sales. Pure functions: no I/O.
 *
 * The AI analysis leans on these numbers to judge "is this a good deal", so
 * they are deliberately conservative: a statistic is null rather than
 * computed from too few data points to mean anything.
 */
import { sha256Hex } from "../signing";
import type { CompSummary, Listing, ListingMarketContext, ListingStatus, MarketStats } from "../types";
import { stableStringify } from "../util/stable";
import { haversineMiles, roundMiles } from "./geo";
import type { SoldComp } from "./source";

/** Same-city stats need at least this many pool listings in the city. */
export const MIN_SAME_CITY = 4;
/** A $/sqft percentile needs at least this many pool listings with a known size. */
export const MIN_PERCENTILE_SAMPLE = 5;
export const MAX_COMPS = 6;

// ---------------------------------------------------------------------------
// Basic statistics
// ---------------------------------------------------------------------------

/** Linear-interpolated quantile of an ascending array; null when empty. */
export function quantile(sorted: readonly number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const pos = (sorted.length - 1) * q;
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (pos - lower);
}

function sortedValues(values: readonly (number | null)[]): number[] {
  return values.filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
}

export function median(values: readonly (number | null)[]): number | null {
  return quantile(sortedValues(values), 0.5);
}

function round(value: number | null, decimals = 0): number | null {
  if (value === null) return null;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function pricePerSqft(listing: Pick<Listing, "price" | "sqft">): number | null {
  if (!listing.sqft || listing.sqft <= 0 || listing.price <= 0) return null;
  return round(listing.price / listing.sqft, 2);
}

export function computeMarketStats(listings: readonly Listing[]): MarketStats {
  const ppsf = sortedValues(listings.map(pricePerSqft));
  return {
    sampleSize: listings.length,
    medianPrice: round(median(listings.map((l) => l.price))),
    medianPricePerSqft: round(quantile(ppsf, 0.5), 2),
    p25PricePerSqft: round(quantile(ppsf, 0.25), 2),
    p75PricePerSqft: round(quantile(ppsf, 0.75), 2),
    medianSqft: round(median(listings.map((l) => l.sqft))),
    medianHoaFeeMonthly: round(median(listings.map((l) => l.hoaFeeMonthly))),
    medianYearBuilt: round(median(listings.map((l) => l.yearBuilt))),
    medianDaysOnMarket: round(median(listings.map((l) => l.daysOnMarket))),
  };
}

/**
 * Mid-rank percentile (0-100) of `value` among `population`, which must
 * include the value itself. Ties count half, so identical values land in the
 * middle instead of all reading as "cheapest".
 */
export function percentileRank(value: number, population: readonly number[]): number | null {
  if (population.length === 0) return null;
  let below = 0;
  let equal = 0;
  for (const v of population) {
    if (v < value) below += 1;
    else if (v === value) equal += 1;
  }
  return Math.round(((below + equal / 2) / population.length) * 100);
}

// ---------------------------------------------------------------------------
// Comparables
// ---------------------------------------------------------------------------

interface CompCandidate {
  summary: Omit<CompSummary, "distanceMiles">;
  location: Listing["location"];
  propertyType: Listing["propertyType"];
}

const ACTIVE_STATUSES: ReadonlySet<ListingStatus> = new Set(["for_sale", "coming_soon"]);

function addressLine(line: string, unit: string | null): string {
  if (!unit) return line;
  // Many sources already fold the unit into the street line.
  return line.toLowerCase().includes(unit.toLowerCase()) ? line : `${line} ${unit}`;
}

function fromListing(l: Listing): CompCandidate {
  return {
    location: l.location,
    propertyType: l.propertyType,
    summary: {
      id: l.id,
      address: addressLine(l.address.line, l.address.unit),
      city: l.address.city,
      status: "active",
      price: l.price,
      sqft: l.sqft,
      pricePerSqft: pricePerSqft(l),
      beds: l.beds,
      baths: l.baths,
      yearBuilt: l.yearBuilt,
      hoaFeeMonthly: l.hoaFeeMonthly,
      propertyType: l.propertyType,
      soldDate: null,
    },
  };
}

function fromSold(s: SoldComp): CompCandidate {
  return {
    location: s.location,
    propertyType: s.propertyType,
    summary: {
      id: s.id,
      address: s.address,
      city: s.city,
      status: "sold",
      price: s.price,
      sqft: s.sqft,
      pricePerSqft: pricePerSqft(s),
      beds: s.beds,
      baths: s.baths,
      yearBuilt: s.yearBuilt,
      hoaFeeMonthly: s.hoaFeeMonthly,
      propertyType: s.propertyType,
      soldDate: s.soldDate,
    },
  };
}

/**
 * Dissimilarity of a candidate to the subject; lower is more similar. Weights
 * are in "miles-equivalent" so the terms are comparable: a unit 30% larger
 * costs about as much as one 1.5 miles farther away, and anything outside the
 * +/-30% size window is pushed behind every in-window candidate that is not
 * wildly far away. Unknown values cost a fixed amount, so a fully described
 * comp beats an otherwise equal one with gaps.
 */
export function compDistanceScore(
  subject: Pick<Listing, "sqft" | "beds" | "yearBuilt" | "propertyType">,
  candidate: Pick<CompSummary, "sqft" | "beds" | "yearBuilt" | "propertyType">,
  miles: number,
): number {
  let score = miles;

  if (subject.sqft && candidate.sqft) {
    const relative = Math.abs(candidate.sqft - subject.sqft) / subject.sqft;
    score += relative * 5 + (relative > 0.3 ? 3 : 0);
  } else {
    score += 1.5;
  }

  if (subject.beds !== null && candidate.beds !== null) score += Math.abs(subject.beds - candidate.beds) * 0.75;
  else score += 0.5;

  if (subject.propertyType !== candidate.propertyType) score += 1;

  if (subject.yearBuilt !== null && candidate.yearBuilt !== null) {
    score += Math.min(2, (Math.abs(subject.yearBuilt - candidate.yearBuilt) / 10) * 0.5);
  } else {
    score += 0.5;
  }

  return score;
}

function rankComps(subject: Listing, candidates: readonly CompCandidate[], limit: number): CompSummary[] {
  const seen = new Set<string>([subject.id]);
  const scored: { comp: CompSummary; score: number }[] = [];
  for (const c of candidates) {
    if (seen.has(c.summary.id)) continue;
    seen.add(c.summary.id);
    const miles = haversineMiles(subject.location, c.location);
    const comp: CompSummary = { ...c.summary, distanceMiles: roundMiles(miles) };
    scored.push({ comp, score: compDistanceScore(subject, comp, miles) });
  }
  scored.sort((a, b) => a.score - b.score || a.comp.id.localeCompare(b.comp.id));
  return scored.slice(0, limit).map((s) => s.comp);
}

// ---------------------------------------------------------------------------
// Market context
// ---------------------------------------------------------------------------

function cityKey(listing: Pick<Listing, "address">): string {
  return `${listing.address.city.trim().toLowerCase()}|${listing.address.state.trim().toLowerCase()}`;
}

/**
 * Prepare the per-search aggregates once, then build each listing's context.
 * `pool` is every comparable listing the search found (any budget, active or
 * under contract); `sold` are recent sales from the same area.
 */
export function createMarketContextBuilder(
  pool: readonly Listing[],
  sold: readonly SoldComp[],
): (listing: Listing) => ListingMarketContext {
  const poolStats = computeMarketStats(pool);
  const poolPpsf = pool.map(pricePerSqft).filter((v): v is number => v !== null);

  const byCity = new Map<string, Listing[]>();
  for (const l of pool) {
    const key = cityKey(l);
    const list = byCity.get(key);
    if (list) list.push(l);
    else byCity.set(key, [l]);
  }
  const cityStats = new Map<string, MarketStats>();
  for (const [key, list] of byCity) {
    if (list.length >= MIN_SAME_CITY) cityStats.set(key, computeMarketStats(list));
  }

  const candidates: CompCandidate[] = [
    ...pool.filter((l) => ACTIVE_STATUSES.has(l.status)).map(fromListing),
    ...sold.map(fromSold),
  ];

  return (listing) => {
    const ppsf = pricePerSqft(listing);
    // The subject is normally in the pool already; add it when it is not, so
    // the rank is always "among the pool including this listing".
    const inPool = pool.some((l) => l.id === listing.id);
    const population = ppsf !== null && !inPool ? [...poolPpsf, ppsf] : poolPpsf;
    return {
      pricePerSqft: ppsf,
      pool: poolStats,
      sameCity: cityStats.get(cityKey(listing)) ?? null,
      pricePerSqftPercentile:
        ppsf !== null && population.length >= MIN_PERCENTILE_SAMPLE ? percentileRank(ppsf, population) : null,
      comps: rankComps(listing, candidates, MAX_COMPS),
    };
  };
}

/** Convenience for a single listing; prefer the builder when there are many. */
export function buildMarketContext(
  listing: Listing,
  pool: readonly Listing[],
  sold: readonly SoldComp[] = [],
): ListingMarketContext {
  return createMarketContextBuilder(pool, sold)(listing);
}

// ---------------------------------------------------------------------------
// Fingerprint
// ---------------------------------------------------------------------------

const FINGERPRINT_VERSION = 1;

/**
 * Hash of the search-time facts an analysis depends on. A cached analysis is
 * stale when the listing's fingerprint changes.
 *
 * Only fields a search reports are included, and nothing that changes on its
 * own (fetchedAt, daysOnMarket) or that detail enrichment adds (description,
 * full photo list, taxes). `photoCount` is the source's reported total, which
 * enrichment never rewrites, so loading the full photo set does not mark an
 * analysis stale but the seller adding photos does.
 *
 * Compute it from the search result. Enrichment only fills fields the search
 * left null, so for a listing whose HOA was unknown at search time the
 * enriched copy hashes differently: compare against SearchListing.fingerprint,
 * never against a hash of an enriched listing.
 */
export function listingFingerprint(listing: Listing): string {
  return sha256Hex(
    stableStringify({
      v: FINGERPRINT_VERSION,
      id: listing.id,
      price: listing.price,
      status: listing.status,
      sqft: listing.sqft,
      beds: listing.beds,
      baths: listing.baths,
      hoaFeeMonthly: listing.hoaFeeMonthly,
      yearBuilt: listing.yearBuilt,
      photoCount: listing.photoCount,
    }),
  );
}
