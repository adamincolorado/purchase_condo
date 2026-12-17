/**
 * The provider-independent half of a search: turn whatever a source returned
 * into the result list, the comp pool and the skip counts.
 *
 * Sources are never trusted to have applied the radius, budget, type or
 * status filters correctly (several of those request parameters are
 * unverified for the real provider), so every rule is applied again here.
 */
import { sha256Hex } from "../signing";
import type { ListingSearchResult, ProviderInfo, UnsignedSearchListing } from "../modules";
import type { Listing, ListingStatus, PropertyType, SearchParams } from "../types";
import type { SearchResponse } from "../api/contracts";
import { stableStringify } from "../util/stable";
import { haversineMiles, roundMiles, type SearchCenter } from "./geo";
import { createMarketContextBuilder, listingFingerprint } from "./market";
import { summarizeRealtorLists, type RealtorLists } from "./realtor-list";
import { mergeRealtorPicks, type LeftOutRow } from "./realtor-list/merge";
import type { PriceBand, SoldComp, SourceBatch, SourceListing } from "./source";

/** The comp pool is fetched over this multiple of the budget band. */
export const POOL_MIN_FACTOR = 0.6;
export const POOL_MAX_FACTOR = 1.5;

const LISTABLE: ReadonlySet<ListingStatus> = new Set(["for_sale", "coming_soon"]);
const UNDER_CONTRACT: ReadonlySet<ListingStatus> = new Set(["pending", "contingent"]);

export type SkipCounts = SearchResponse["skipped"];

export function emptySkipCounts(): SkipCounts {
  return { noCoordinates: 0, outsideRadius: 0, wrongType: 0, outsideBudget: 0, underContract: 0 };
}

/** Canonical form, so equivalent searches share a cache entry. */
export function normalizeParams(params: SearchParams): SearchParams {
  const types = [...new Set(params.propertyTypes)].sort() as PropertyType[];
  return {
    zip: params.zip.trim(),
    radiusMiles: params.radiusMiles,
    minPrice: params.minPrice,
    maxPrice: params.maxPrice,
    propertyTypes: types,
  };
}

export function paramsHash(params: SearchParams): string {
  return sha256Hex(stableStringify(normalizeParams(params)));
}

export function poolBandFor(params: Pick<SearchParams, "minPrice" | "maxPrice">): PriceBand {
  return {
    min: Math.floor(params.minPrice * POOL_MIN_FACTOR),
    max: Math.ceil(params.maxPrice * POOL_MAX_FACTOR),
  };
}

function inBand(price: number, band: PriceBand): boolean {
  return price >= band.min && price <= band.max;
}

/**
 * Keep one row per id. Paged or per-ZIP fetches can return the same listing
 * twice; prefer the copy that can actually be placed on the map, then the one
 * with more detail.
 */
export function dedupeById(rows: readonly SourceListing[]): SourceListing[] {
  const byId = new Map<string, SourceListing>();
  const richness = (r: SourceListing) =>
    (r.location ? 1000 : 0) + (r.description ? 100 : 0) + r.photos.length;
  for (const row of rows) {
    const existing = byId.get(row.id);
    if (!existing || richness(row) > richness(existing)) byId.set(row.id, row);
  }
  return [...byId.values()];
}

export interface Partitioned {
  results: Listing[];
  pool: Listing[];
  skipped: SkipCounts;
  /** Every row behind `skipped`, with the rule that left it out. */
  leftOut: LeftOutRow<keyof SkipCounts>[];
}

/**
 * Sort candidates into results / pool / skipped. Each dropped row is counted
 * once, under the first rule it fails, in this order: coordinates, radius,
 * type, availability, budget, contract status.
 */
export function partitionListings(
  rows: readonly SourceListing[],
  params: SearchParams,
  center: SearchCenter,
): Partitioned {
  const skipped = emptySkipCounts();
  const leftOut: Partitioned["leftOut"] = [];
  const results: Listing[] = [];
  const pool: Listing[] = [];
  const types = new Set(params.propertyTypes);
  const band = poolBandFor(params);
  const skip = (row: SourceListing, reason: keyof SkipCounts) => {
    skipped[reason] += 1;
    leftOut.push({ row, reason });
  };

  for (const row of dedupeById(rows)) {
    if (!row.location) {
      skip(row, "noCoordinates");
      continue;
    }
    const miles = haversineMiles(center, row.location);
    if (miles > params.radiusMiles) {
      skip(row, "outsideRadius");
      continue;
    }
    if (!types.has(row.propertyType)) {
      skip(row, "wrongType");
      continue;
    }
    // Sold / off-market / unknown statuses are not buyable and not current
    // asking prices, so they are neither results nor pool. They are counted
    // with the under-contract rows: either way the unit is not available.
    if (!LISTABLE.has(row.status) && !UNDER_CONTRACT.has(row.status)) {
      skip(row, "underContract");
      continue;
    }
    const listing: Listing = { ...row, location: row.location, distanceMiles: roundMiles(miles) };
    if (!inBand(listing.price, band)) {
      skip(row, "outsideBudget");
      continue;
    }
    pool.push(listing);
    if (listing.price < params.minPrice || listing.price > params.maxPrice) {
      skip(row, "outsideBudget");
      continue;
    }
    if (UNDER_CONTRACT.has(listing.status)) {
      skip(row, "underContract");
      continue;
    }
    results.push(listing);
  }

  results.sort((a, b) => a.distanceMiles - b.distanceMiles || a.id.localeCompare(b.id));
  return { results, pool, skipped, leftOut };
}

/** Sold comps are held to the same radius, type and price band as the pool. */
export function filterSoldComps(sold: readonly SoldComp[], params: SearchParams, center: SearchCenter): SoldComp[] {
  const types = new Set(params.propertyTypes);
  const band = poolBandFor(params);
  const seen = new Set<string>();
  return sold.filter((s) => {
    if (seen.has(s.id)) return false;
    seen.add(s.id);
    return (
      types.has(s.propertyType) && inBand(s.price, band) && haversineMiles(center, s.location) <= params.radiusMiles
    );
  });
}

/**
 * Build the (unsigned, uncached) search result from one source batch.
 *
 * With a realtor's list, its for-sale properties are folded in after the
 * search's own rules have run: the ones the search found are marked, the
 * others are shown whatever the radius, budget or type, because the realtor
 * chose them knowingly. They get the same market context as every listing.
 */
export function assembleSearchResult(input: {
  params: SearchParams;
  center: SearchCenter;
  provider: ProviderInfo;
  batch: SourceBatch;
  fetchedAt: string;
  realtorLists?: RealtorLists | null;
}): ListingSearchResult {
  const { params, center, provider, batch, fetchedAt, realtorLists } = input;
  const partitioned = partitionListings(batch.listings, params, center);
  const { pool, skipped } = partitioned;
  const sold = filterSoldComps(batch.soldComps, params, center);
  const contextFor = createMarketContextBuilder(pool, sold);

  let results = partitioned.results;
  let realtorList: ListingSearchResult["realtorList"];
  if (realtorLists) {
    const merged = mergeRealtorPicks({
      results,
      leftOut: partitioned.leftOut,
      picks: realtorLists.picks,
      markOnly: realtorLists.markOnly,
      center,
    });
    results = merged.results;
    // A row shown after all is no longer one the search left out.
    for (const reason of merged.restored) skipped[reason] -= 1;
    realtorList = summarizeRealtorLists(realtorLists.totals, merged);
  }

  const listings: UnsignedSearchListing[] = results.map((listing) => ({
    listing,
    market: contextFor(listing),
    fingerprint: listingFingerprint(listing),
  }));

  return {
    params,
    center: { lat: center.lat, lng: center.lng, label: center.label },
    provider: { id: provider.id, label: provider.label, isDemo: provider.isDemo },
    listings,
    poolSize: pool.length,
    skipped,
    warnings: [...new Set(batch.warnings)],
    cached: false,
    fetchedAt,
    ...(realtorList ? { realtorList } : {}),
  };
}
