/**
 * Listings module: find for-sale condos / apartments around a ZIP code and
 * attach market context. Implements `ListingsModule` from ../modules.
 *
 * Provider choice: LISTINGS_PROVIDER when set; otherwise "realtor" when
 * RAPIDAPI_KEY is set; otherwise the bundled sample data, so the app works
 * with no keys at all.
 *
 * Server-only.
 */
import { getConfig, type ServerConfig } from "../config";
import type { ListingSearchResult, ListingsModule, ProviderInfo, SearchOptions } from "../modules";
import { getStore, keys } from "../store";
import type { Listing, SearchParams } from "../types";
import { errorMessage } from "../util/async";
import { resolveCenter } from "./geo";
import { loadRealtorLists } from "./realtor-list";
import { loadPickDetails } from "./realtor-list/photos";
import { createRealtorSource } from "./realtor/source";
import { createSampleSource } from "./sample-source";
import { assembleSearchResult, normalizeParams, paramsHash, poolBandFor } from "./search";
import type { ListingSource } from "./source";

function selectSource(config: ServerConfig = getConfig()): ListingSource {
  const id = config.listingsProvider ?? (config.rapidApiKey ? "realtor" : "sample");
  return id === "realtor" ? createRealtorSource(config.rapidApiKey) : createSampleSource();
}

export function getProviderInfo(): ProviderInfo {
  try {
    return selectSource().info;
  } catch {
    // Selection only reads env vars and cannot really fail, but the contract says never throw.
    return createSampleSource().info;
  }
}

export async function searchListings(params: SearchParams, options: SearchOptions = {}): Promise<ListingSearchResult> {
  const config = getConfig();
  const source = selectSource(config);
  const normalized = normalizeParams(params);
  const center = resolveCenter(normalized.zip);

  // The realtor's list first: a new copy of it must not be answered from a search cached before it.
  const realtorLists = await loadRealtorLists({ demo: source.info.isDemo, refresh: options.refresh });

  const store = getStore();
  const cacheKey = keys.search(source.info.id, paramsHash(normalized), realtorLists?.stamp);
  // The demo data is local and instant: caching it would only serve stale rows after an update.
  const ttlSeconds = source.info.isDemo ? 0 : config.searchCacheHours * 3600;

  if (ttlSeconds > 0 && !options.refresh) {
    const cached = await store.get<ListingSearchResult>(cacheKey);
    if (cached) return { ...cached, cached: true };
  }

  const batch = await source.search({ params: normalized, center, poolBand: poolBandFor(normalized) });
  const result = assembleSearchResult({
    params: normalized,
    center,
    provider: source.info,
    batch,
    fetchedAt: new Date().toISOString(),
    realtorLists,
  });

  if (ttlSeconds > 0) await store.set(cacheKey, result, ttlSeconds);
  return result;
}

export async function loadListingDetails(given: Listing): Promise<Listing> {
  // Download links are only ever added here, for the analysis that is about to run; never taken from a caller.
  let listing = given;
  if (given.photoSources) {
    const { photoSources: _never, ...rest } = given;
    void _never;
    listing = rest;
  }
  try {
    // A property only the realtor's list has comes whole, except for its photos: links to those are fetched now.
    if (listing.source === "onehome") return await loadPickDetails(listing);
    const source = listing.source === "sample" ? createSampleSource() : createRealtorSource(getConfig().rapidApiKey);
    return await source.loadDetails(listing);
  } catch (error) {
    // Sources already fail soft; this guards the contract against anything unforeseen.
    console.warn(`[listings] loading details for ${listing.id} failed: ${errorMessage(error)}`);
    return listing;
  }
}

/** Satisfies the shared contract at compile time. */
export const listingsModule: ListingsModule = { getProviderInfo, searchListings, loadListingDetails };
