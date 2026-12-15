/**
 * Contracts between the route handlers and the server modules behind them.
 * Types only - each module implements these exactly, so the pieces can be
 * built and tested independently.
 *
 *   src/lib/listings   searchListings, loadListingDetails, getProviderInfo
 *   src/lib/geo        checkProximity, getGeoCoverage
 *   src/lib/areas      resolveAreas
 *   src/lib/safety     assessArea
 *   src/lib/analysis   analyzeProperty
 *
 * Modules return unsigned data; the route handlers add the HMAC signatures.
 */
import type { SearchResponse } from "./api/contracts";
import type {
  AreaRef,
  LatLng,
  Listing,
  ListingArea,
  ListingGeo,
  PropertyAnalysis,
  ProviderId,
  SafetyAssessment,
  SearchListing,
  SearchParams,
} from "./types";

export type Unsigned<T> = Omit<T, "sig">;

// ---------------------------------------------------------------------------
// Listings
// ---------------------------------------------------------------------------

export interface ProviderInfo {
  id: ProviderId;
  /** Human-readable source name, e.g. "Realtor.com data (RapidAPI)". */
  label: string;
  /** True for the bundled sample data. */
  isDemo: boolean;
}

export type UnsignedSearchListing = Unsigned<SearchListing>;

export interface ListingSearchResult extends Omit<SearchResponse, "listings"> {
  listings: UnsignedSearchListing[];
}

export interface SearchOptions {
  /** Skip the short-lived search cache. */
  refresh?: boolean;
}

export interface ListingsModule {
  /** Which provider the current configuration selects. Never throws. */
  getProviderInfo(): ProviderInfo;
  /**
   * Listings of the requested types inside the radius and budget, each with
   * market context computed from the wider pool the search found.
   * Throws ApiError("bad_request") for an unknown ZIP and
   * ApiError("upstream_error" | "rate_limited" | "not_configured") when the source fails.
   */
  searchListings(params: SearchParams, options?: SearchOptions): Promise<ListingSearchResult>;
  /**
   * Fill in whatever the search result lacked (full description, all photos,
   * HOA, taxes). Returns the listing unchanged when nothing can be added.
   * Upstream failures must not throw: return the listing as-is.
   */
  loadListingDetails(listing: Listing): Promise<Listing>;
}

// ---------------------------------------------------------------------------
// Road / rail proximity
// ---------------------------------------------------------------------------

export interface GeoPoint {
  id: string;
  lat: number;
  lng: number;
}

export interface ProximityResult {
  /**
   * Keyed by point id. An id is absent only when no map source could answer
   * for it (the caller then treats the check as still pending and may retry).
   */
  results: Record<string, Unsigned<ListingGeo>>;
  warnings: string[];
}

export interface GeoCoverage {
  /** The bundled map extract, when one ships with the app. */
  bundled: { center: LatLng; radiusMiles: number; dataDate: string | null; attribution: string } | null;
  /** Whether the live fallback (Overpass) may be used. */
  overpassEnabled: boolean;
}

export interface GeoModule {
  checkProximity(points: GeoPoint[]): Promise<ProximityResult>;
  getGeoCoverage(): GeoCoverage;
}

// ---------------------------------------------------------------------------
// Municipality resolution
// ---------------------------------------------------------------------------

export interface AreaPoint extends GeoPoint {
  /** Postal city from the listing; the fallback when no municipality can be resolved. */
  city: string;
  state: string;
  zip: string;
  county?: string | null;
}

export type AreaResolution = Pick<ListingArea, "area" | "tractGeoid">;

export interface AreasResult {
  /** Keyed by point id. Every requested id is present. */
  results: Record<string, AreaResolution>;
  warnings: string[];
}

export interface AreasModule {
  resolveAreas(
    points: AreaPoint[],
    options?: {
      /** Epoch milliseconds after which unanswered lookups fall back to the postal city. */
      deadlineAt?: number;
      /** Runs `task` once the response has been sent, keeping the function alive for it where the platform allows. */
      afterResponse?: (task: () => Promise<unknown>) => void;
    },
  ): Promise<AreasResult>;
}

// ---------------------------------------------------------------------------
// Safety
// ---------------------------------------------------------------------------

export interface SafetyModule {
  assessArea(
    area: AreaRef,
    options?: {
      /** Research again instead of returning the stored assessment. */
      refresh?: boolean;
      /** With `refresh`: `assessedAt` of the assessment the caller has; a different stored one is returned as is. */
      replaces?: string;
      /** Epoch milliseconds by which the caller needs an answer (its own time limit). */
      deadlineAt?: number;
    },
  ): Promise<{ assessment: Unsigned<SafetyAssessment>; cached: boolean }>;
}

// ---------------------------------------------------------------------------
// Property analysis
// ---------------------------------------------------------------------------

export interface AnalysisInput {
  /** Search result for the property, with `listing` already detail-enriched. */
  item: UnsignedSearchListing;
  geo: Unsigned<ListingGeo> | null;
  area: AreaRef | null;
  safety: Unsigned<SafetyAssessment> | null;
}

export interface AnalysisModule {
  analyzeProperty(
    input: AnalysisInput,
    options?: {
      /** Epoch milliseconds by which the caller needs an answer (its own time limit). */
      deadlineAt?: number;
    },
  ): Promise<PropertyAnalysis>;
}
