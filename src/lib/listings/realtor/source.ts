/**
 * Listing source backed by RapidAPI "Realty in US" (Realtor.com data).
 *
 * The search walks down a ladder of progressively simpler queries and stops
 * at the first one that returns listings in range:
 *
 *   1. radius search (`search_location`) with the property-type filter
 *   2. radius search without the type filter (types are filtered locally)
 *   3. one `postal_code` search per nearby ZIP code, capped
 *
 * Step 1, the sold-comps request and the detail request were checked against
 * the live API in December 2026 and worked as written; steps 2 and 3 have
 * only run against test doubles and stay as a safety net should the API
 * change.
 *
 * The happy path costs one request per 200 listings plus one for sold comps,
 * and one detail request per listing that is analyzed (it carries the full
 * photo set, so the photos endpoint is only asked when it does not). The
 * free plan allows 500 requests a month, so every later step only runs when
 * the earlier one demonstrably failed.
 */
import { ApiError } from "../../api/server";
import type { ProviderInfo } from "../../modules";
import { getStore, keys, TTL } from "../../store";
import type { Listing } from "../../types";
import { errorMessage, mapLimit } from "../../util/async";
import { haversineMiles, zipsAround, type SearchCenter } from "../geo";
import type { ListingSource, SoldComp, SourceBatch, SourceListing, SourceQuery } from "../source";
import { logUnexpectedShape, RealtorRejectedError, realtorFetch } from "./http";
import {
  daysSince,
  looksTruncated,
  parseDetailHome,
  parseSearchRow,
  parseSoldRow,
  readDetailHome,
  readPhotoList,
  readSearchEnvelope,
  realtorTypeFilter,
  type DetailPatch,
  type RowSkipReason,
} from "./parse";

export const REALTOR_INFO: ProviderInfo = {
  id: "realtor",
  label: "Realtor.com data (RapidAPI \"Realty in US\")",
  isDemo: false,
};

const LIST_PATH = "/properties/v3/list";
const DETAIL_PATH = "/properties/v3/detail";
const PHOTOS_PATH = "/properties/v3/get-photos";

export const PAGE_LIMIT = 200;
/** Pages per radius query. 600 rows covers any sane condo search around one ZIP. */
export const MAX_PAGES = 3;
/** Fallback: at most this many ZIP codes, nearest first, one page each. */
export const MAX_FALLBACK_ZIPS = 8;
/** The provider geocodes the ZIP itself; a little slack keeps edge listings that our centroid puts inside. */
const RADIUS_SLACK_MILES = 1;
/** ZIPs whose centroid is slightly outside the radius can still contain listings inside it. */
const ZIP_SLACK_MILES = 3;
const SOLD_LIMIT = 200;
const SOLD_WINDOW_DAYS = 183;
/** Bump when DetailPatch gains fields, so details saved in the old shape are fetched again. */
const DETAILS_CACHE_VERSION = 2;

type Location = { search_location: { radius: number; location: string } } | { postal_code: string };

interface PageResult {
  rows: unknown[];
  /** True when the page cap stopped the fetch while the source had more. */
  truncated: boolean;
  total: number | null;
}

interface Found {
  pages: PageResult[];
  parsed: Parsed;
  /** The location form that worked, reused for the sold-comps request. */
  location: Location;
  typeFilter: string[] | null;
}

type Attempt = { kind: "found"; found: Found } | { kind: "out_of_range" } | { kind: "empty" } | { kind: "rejected" };

interface Parsed {
  listings: SourceListing[];
  skipped: Record<RowSkipReason, number>;
}

function soldCompsEnabled(): boolean {
  return process.env.LISTINGS_SOLD_COMPS?.trim() !== "0";
}

function parseRows(rows: readonly unknown[], fetchedAt: Date): Parsed {
  const out: Parsed = { listings: [], skipped: { no_id: 0, no_price: 0, not_for_sale: 0 } };
  for (const row of rows) {
    const parsed = parseSearchRow(row, fetchedAt);
    if (parsed.ok) out.listings.push(parsed.listing);
    else out.skipped[parsed.reason] += 1;
  }
  return out;
}

function countInRadius(listings: readonly SourceListing[], center: SearchCenter, radiusMiles: number): number {
  return listings.filter((l) => l.location && haversineMiles(center, l.location) <= radiusMiles).length;
}

function isoDaysAgo(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
}

interface CachedDetails {
  v: number;
  /** Photo count the source reported when the details were fetched. */
  photoCount: number;
  /** Asking price and status of the listing the details were fetched for. */
  price: number;
  status: Listing["status"];
  patch: DetailPatch;
}

/**
 * Saved details go with the listing as it was when they were fetched: they
 * hold its price history and value estimate, so after a price or status
 * change (the usual reason to analyze a listing again) they are fetched anew.
 */
function stillCurrent(cached: CachedDetails, listing: Listing): boolean {
  return (
    cached.v === DETAILS_CACHE_VERSION &&
    cached.photoCount >= listing.photoCount &&
    cached.price === listing.price &&
    cached.status === listing.status
  );
}

/**
 * Merge detail fields into a listing. Never overwrites a value the search
 * already had, with two exceptions where the detail response knows better:
 * the value estimate (several providers with ranges instead of one figure)
 * and the bathroom count, when the detail states it exactly (its plain count
 * takes a half bath for a whole one, so that only fills a gap).
 */
export function applyDetails(listing: Listing, patch: DetailPatch): Listing {
  const description =
    patch.description && (!listing.description || patch.description.length > listing.description.length)
      ? patch.description
      : listing.description;
  const listDate = listing.listDate ?? patch.listDate;
  const morePhotos = patch.photos.length > listing.photos.length;
  return {
    ...listing,
    address: { ...listing.address, neighborhood: listing.address.neighborhood ?? patch.neighborhood },
    description,
    photos: morePhotos ? patch.photos : listing.photos,
    // Labels only make sense next to the photo list they were read with.
    ...(morePhotos ? { photoLabels: patch.photoLabels.length === patch.photos.length ? patch.photoLabels : [] } : {}),
    hoaFeeMonthly: listing.hoaFeeMonthly ?? patch.hoaFeeMonthly,
    taxAnnual: listing.taxAnnual ?? patch.taxAnnual,
    features: [...new Set([...listing.features, ...patch.features])],
    lotSqft: listing.lotSqft ?? patch.lotSqft,
    stories: listing.stories ?? patch.stories,
    garageSpaces: listing.garageSpaces ?? patch.garageSpaces,
    yearBuilt: listing.yearBuilt ?? patch.yearBuilt,
    baths: patch.bathsExact ? (patch.baths ?? listing.baths) : (listing.baths ?? patch.baths),
    listDate,
    daysOnMarket: listing.daysOnMarket ?? daysSince(listDate, new Date(listing.fetchedAt)),
    lastSoldDate: listing.lastSoldDate ?? patch.lastSoldDate,
    lastSoldPrice: listing.lastSoldPrice ?? patch.lastSoldPrice,
    valueEstimate: patch.valueEstimate ?? listing.valueEstimate ?? null,
    history: patch.history.length > 0 ? patch.history : (listing.history ?? []),
    dataSheet: patch.dataSheet.length > 0 ? patch.dataSheet : (listing.dataSheet ?? []),
    notices: [...new Set([...(listing.notices ?? []), ...patch.notices])],
  };
}

function emptyPatch(): DetailPatch {
  return {
    description: null,
    photos: [],
    photoLabels: [],
    hoaFeeMonthly: null,
    taxAnnual: null,
    features: [],
    lotSqft: null,
    stories: null,
    garageSpaces: null,
    yearBuilt: null,
    baths: null,
    bathsExact: false,
    listDate: null,
    neighborhood: null,
    lastSoldDate: null,
    lastSoldPrice: null,
    valueEstimate: null,
    history: [],
    dataSheet: [],
    notices: [],
  };
}

export function createRealtorSource(apiKey: string | undefined): ListingSource {
  function requireKey(): string {
    if (!apiKey) {
      throw new ApiError(
        "not_configured",
        'LISTINGS_PROVIDER is "realtor" but RAPIDAPI_KEY is not set. Add a RapidAPI key subscribed to the "Realty in US" API, or unset LISTINGS_PROVIDER to use the sample data.',
      );
    }
    return apiKey;
  }

  async function fetchPages(
    key: string,
    base: Record<string, unknown>,
    location: Location,
    typeFilter: string[] | null,
    maxPages: number,
  ): Promise<PageResult> {
    const rows: unknown[] = [];
    let total: number | null = null;
    for (let page = 0; page < maxPages; page += 1) {
      const body = {
        ...base,
        ...location,
        ...(typeFilter ? { type: typeFilter } : {}),
        limit: PAGE_LIMIT,
        offset: page * PAGE_LIMIT,
      };
      const response = await realtorFetch(key, { method: "POST", path: LIST_PATH, body });
      const envelope = readSearchEnvelope(response);
      if (envelope.kind === "rejected") throw new RealtorRejectedError(envelope.message, 200);
      if (envelope.kind === "unexpected") {
        logUnexpectedShape(LIST_PATH, response);
        throw new ApiError("upstream_error", "The listings source (Realty in US) returned data in an unexpected format.");
      }
      rows.push(...envelope.rows);
      total = envelope.total ?? total;
      const exhausted = envelope.rows.length < PAGE_LIMIT || (total !== null && rows.length >= total);
      if (exhausted) return { rows, truncated: false, total };
    }
    return { rows, truncated: true, total };
  }

  /** Last resort: one `postal_code` search per nearby ZIP, nearest first, capped. */
  async function searchByZip(
    key: string,
    base: Record<string, unknown>,
    center: SearchCenter,
    radiusMiles: number,
    typeFilter: string[] | null,
    now: Date,
    warnings: string[],
  ): Promise<Found> {
    const nearby = zipsAround(center.zip, radiusMiles + ZIP_SLACK_MILES);
    const zips = nearby.slice(0, MAX_FALLBACK_ZIPS).map((z) => z.zip);
    if (zips.length === 0) zips.push(center.zip);
    let rejected = 0;
    const pages = await mapLimit(zips, 2, async (zip): Promise<PageResult> => {
      try {
        return await fetchPages(key, base, { postal_code: zip }, typeFilter, 1);
      } catch (error) {
        if (!(error instanceof RealtorRejectedError)) throw error;
        rejected += 1;
        console.warn(`[listings:realtor] ZIP ${zip} search rejected: ${error.message}`);
        return { rows: [], truncated: false, total: null };
      }
    });
    if (rejected === zips.length) {
      throw new ApiError("upstream_error", "The listings source (Realty in US) rejected every search for this area.");
    }
    warnings.push(
      `The listings source's radius search returned nothing usable, so it was searched ZIP code by ZIP code instead (${zips.length} ZIP codes).`,
    );
    if (nearby.length > zips.length) {
      warnings.push(
        `To save API quota only the ${zips.length} ZIP codes nearest the center were searched; ${nearby.length - zips.length} more near the radius were skipped.`,
      );
    }
    return {
      pages,
      parsed: parseRows(
        pages.flatMap((p) => p.rows),
        now,
      ),
      // Sold comps follow the center ZIP only: one request, not one per ZIP.
      location: { postal_code: center.zip },
      typeFilter,
    };
  }

  async function search(query: SourceQuery): Promise<SourceBatch> {
    const key = requireKey();
    const { params, center, poolBand } = query;
    const now = new Date();
    const warnings: string[] = [];
    const requestedTypes = realtorTypeFilter(params.propertyTypes);
    const base = {
      status: ["for_sale"],
      sort: { direction: "desc", field: "list_date" },
      list_price: { min: poolBand.min, max: poolBand.max },
    };
    const radiusLocation: Location = {
      search_location: { radius: Math.ceil(params.radiusMiles + RADIUS_SLACK_MILES), location: center.zip },
    };

    const radiusAttempt = async (typeFilter: string[] | null): Promise<Attempt> => {
      try {
        const pages = await fetchPages(key, base, radiusLocation, typeFilter, MAX_PAGES);
        const parsed = parseRows(pages.rows, now);
        if (countInRadius(parsed.listings, center, params.radiusMiles) > 0) {
          return { kind: "found", found: { pages: [pages], parsed, location: radiusLocation, typeFilter } };
        }
        return { kind: pages.rows.length > 0 ? "out_of_range" : "empty" };
      } catch (error) {
        if (!(error instanceof RealtorRejectedError)) throw error;
        console.warn(`[listings:realtor] radius search rejected (type filter ${typeFilter ? "on" : "off"}): ${error.message}`);
        return { kind: "rejected" };
      }
    };

    let found: Found | null = null;
    // Set when the type filter was accepted (rows or an empty answer, not a rejection).
    let typeFilterAccepted = false;
    let first: Attempt | null = null;
    if (requestedTypes) {
      first = await radiusAttempt(requestedTypes);
      if (first.kind === "found") found = first.found;
      typeFilterAccepted = first.kind !== "rejected";
    }
    // Rows that all lie out of range mean the radius parameter was ignored;
    // repeating it without the type filter would only waste a request.
    if (!found && first?.kind !== "out_of_range") {
      const second = await radiusAttempt(null);
      if (second.kind === "found") found = second.found;
    }
    if (!found) {
      found = await searchByZip(key, base, center, params.radiusMiles, typeFilterAccepted ? requestedTypes : null, now, warnings);
    }

    const { pages, parsed, location, typeFilter } = found;
    if (requestedTypes && !typeFilter) {
      warnings.push(
        "The listings source returned nothing with the property-type filter applied, so all property types were fetched and filtered here instead. Fewer matching listings fit in one request this way, so results may be incomplete.",
      );
    }
    if (pages.some((p) => p.truncated)) {
      const fetched = pages.reduce((n, p) => n + p.rows.length, 0);
      const total = pages.length === 1 ? pages[0].total : null;
      warnings.push(
        `The listings source has more matches than this app fetches per search (${fetched}${total ? ` of about ${total}` : ""}); some listings in range may be missing. Narrow the radius or price range to see them all.`,
      );
    }
    const unusable = parsed.skipped.no_id + parsed.skipped.no_price;
    if (unusable > 0) {
      warnings.push(`${unusable} listing${unusable === 1 ? "" : "s"} from the source had no price or ID and ${unusable === 1 ? "was" : "were"} ignored.`);
    }

    const soldComps = soldCompsEnabled() ? await loadSoldComps(key, location, typeFilter, now, warnings) : [];
    return { listings: parsed.listings, soldComps, warnings };
  }

  /** One fail-soft request for recent sales. Never throws. */
  async function loadSoldComps(
    key: string,
    location: Location,
    typeFilter: string[] | null,
    now: Date,
    warnings: string[],
  ): Promise<SoldComp[]> {
    const unavailable = "Recent sales could not be loaded, so comparisons use active listings only.";
    try {
      // Only parameters already known to work in the main search plus the
      // status and sort documented for sold searches; the date window is
      // applied here rather than risk an unsupported `sold_date` filter.
      const response = await realtorFetch(key, {
        method: "POST",
        path: LIST_PATH,
        body: {
          status: ["sold"],
          sort: { direction: "desc", field: "sold_date" },
          ...location,
          ...(typeFilter ? { type: typeFilter } : {}),
          limit: SOLD_LIMIT,
          offset: 0,
        },
      });
      const envelope = readSearchEnvelope(response);
      if (envelope.kind !== "results") {
        if (envelope.kind === "unexpected") logUnexpectedShape(`${LIST_PATH} (sold)`, response);
        else console.warn(`[listings:realtor] sold search rejected: ${envelope.message}`);
        warnings.push(unavailable);
        return [];
      }
      const since = isoDaysAgo(now, SOLD_WINDOW_DAYS);
      const comps = envelope.rows
        .map((row) => parseSoldRow(row, now))
        .filter((c): c is SoldComp => c !== null && c.soldDate !== null && c.soldDate >= since);
      if (envelope.rows.length > 0 && comps.length === 0) {
        logUnexpectedShape(`${LIST_PATH} (sold rows without sold price/date)`, envelope.rows[0]);
      }
      return comps;
    } catch (error) {
      console.warn(`[listings:realtor] sold comps failed: ${errorMessage(error)}`);
      warnings.push(unavailable);
      return [];
    }
  }

  async function loadDetails(listing: Listing): Promise<Listing> {
    if (listing.source !== "realtor" || listing.detailsComplete || !apiKey) return listing;
    const store = getStore();
    const cacheKey = keys.listingDetails(listing.id);

    const cached = await store.get<CachedDetails>(cacheKey);
    if (cached && stillCurrent(cached, listing)) {
      return { ...applyDetails(listing, cached.patch), detailsComplete: true };
    }

    const needText = !listing.description || looksTruncated(listing.description);
    const needPhotos = listing.photos.length < listing.photoCount;
    if (!needText && !needPhotos) return { ...listing, detailsComplete: true };

    let patch = emptyPatch();
    let fetchedAny = false;
    let failed = false;

    if (needText) {
      try {
        const body = await realtorFetch(apiKey, {
          method: "GET",
          path: DETAIL_PATH,
          query: { property_id: listing.sourceId },
        });
        const home = readDetailHome(body);
        if (home) {
          patch = parseDetailHome(home);
          fetchedAny = true;
        } else {
          logUnexpectedShape(DETAIL_PATH, body);
          failed = true;
        }
      } catch (error) {
        console.warn(`[listings:realtor] detail for ${listing.id} failed: ${errorMessage(error)}`);
        failed = true;
      }
    }

    // The detail response usually carries the full photo set; only ask the
    // photos endpoint when it did not. A listing left without any description
    // is not analyzed (see /api/analyze), so its photos alone are not worth a
    // request of a small monthly quota.
    const stillNoText = failed && !listing.description;
    if (needPhotos && !stillNoText && Math.max(patch.photos.length, listing.photos.length) < listing.photoCount) {
      try {
        const body = await realtorFetch(apiKey, {
          method: "GET",
          path: PHOTOS_PATH,
          query: { property_id: listing.sourceId },
        });
        const photos = readPhotoList(body);
        if (photos) {
          if (photos.length > patch.photos.length) patch = { ...patch, photos, photoLabels: [] };
          fetchedAny = true;
        } else {
          logUnexpectedShape(PHOTOS_PATH, body);
          failed = true;
        }
      } catch (error) {
        console.warn(`[listings:realtor] photos for ${listing.id} failed: ${errorMessage(error)}`);
        failed = true;
      }
    }

    if (!fetchedAny) return listing;
    const merged = applyDetails(listing, patch);
    if (failed) return merged; // Partial: leave detailsComplete false so a later call can finish it.

    const entry: CachedDetails = { v: DETAILS_CACHE_VERSION, photoCount: listing.photoCount, price: listing.price, status: listing.status, patch };
    await store.set(cacheKey, entry, TTL.week);
    return { ...merged, detailsComplete: true };
  }

  return { info: REALTOR_INFO, search, loadDetails };
}
