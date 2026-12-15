/**
 * Internal contract between the listings module and each data source.
 *
 * A source only fetches and normalizes. Everything that decides what the user
 * sees (radius, budget, type, status, dedupe, comps, caching) lives in the
 * shared search path, so every source is filtered by exactly the same rules
 * and a new source only has to implement this interface.
 */
import type { ProviderInfo } from "../modules";
import type { LatLng, Listing, PropertyType, SearchParams } from "../types";
import type { SearchCenter } from "./geo";

/** A normalized listing before the shared path places it relative to the search center. */
export type SourceListing = Omit<Listing, "location" | "distanceMiles"> & {
  /** Null when the source hides or lacks the coordinates. */
  location: LatLng | null;
};

/** A recent sale near the search area, used only as a comparable. */
export interface SoldComp {
  /** Same id scheme as listings, so a property is never its own comp. */
  id: string;
  /** Street line including the unit, for display. */
  address: string;
  city: string;
  price: number;
  sqft: number | null;
  beds: number | null;
  baths: number | null;
  yearBuilt: number | null;
  hoaFeeMonthly: number | null;
  propertyType: PropertyType;
  location: LatLng;
  /** ISO date (YYYY-MM-DD). */
  soldDate: string | null;
}

export interface PriceBand {
  min: number;
  max: number;
}

export interface SourceQuery {
  /** Normalized search parameters (deduplicated, sorted types). */
  params: SearchParams;
  center: SearchCenter;
  /**
   * The wider price band to fetch for the comp pool. The shared path cuts it
   * down to the budget for the result list.
   */
  poolBand: PriceBand;
}

export interface SourceBatch {
  /** Every candidate the source returned, in any order, possibly with duplicates. */
  listings: SourceListing[];
  soldComps: SoldComp[];
  warnings: string[];
}

export interface ListingSource {
  readonly info: ProviderInfo;
  search(query: SourceQuery): Promise<SourceBatch>;
  /** Must not throw: return the listing unchanged when nothing can be added. */
  loadDetails(listing: Listing): Promise<Listing>;
}
