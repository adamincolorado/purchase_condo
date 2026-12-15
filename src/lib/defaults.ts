import type { FilterSettings, SearchParams } from "./types";

/** Starting search: condos and apartments for sale near Painesville, OH. */
export const DEFAULT_SEARCH: SearchParams = {
  zip: "44077",
  radiusMiles: 10,
  minPrice: 150_000,
  maxPrice: 250_000,
  propertyTypes: ["condo", "apartment", "coop"],
};

export const DEFAULT_FILTERS: FilterSettings = {
  minSafetyScore: 50,
  highwayBufferFt: 500,
  roadClasses: ["motorway", "trunk", "primary"],
  railBufferFt: 2000,
};

/** Hard bounds applied to user input on both client and server. */
export const LIMITS = {
  radiusMiles: { min: 1, max: 50 },
  price: { min: 0, max: 50_000_000 },
  /** Upper bound of the buffer sliders; the geo engine searches at least this far. */
  bufferFt: { min: 0, max: 3000 },
  /** Features farther than this from a listing are not reported by the geo engine. */
  geoSearchRadiusFt: 3300,
} as const;

export const FEET_PER_METER = 3.280839895;
export const METERS_PER_MILE = 1609.344;
