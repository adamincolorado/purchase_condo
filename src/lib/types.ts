/**
 * Shared domain types. Imported by both server and client code, so this file
 * must stay free of runtime imports.
 *
 * Pipeline, in order:
 *   search listings -> resolve municipality -> safety filter -> highway filter
 *   -> rail filter -> AI analysis (once per property) -> ranked results
 */

// ---------------------------------------------------------------------------
// Basics
// ---------------------------------------------------------------------------

export interface LatLng {
  lat: number;
  lng: number;
}

/** Which listings search is in use. `sample` is the bundled demo data set. */
export type ProviderId = "realtor" | "sample";

/**
 * Where one listing came from: the search provider, or (`onehome`) the list a
 * realtor shared through the OneHome client portal, for a property the search
 * provider does not have.
 */
export type ListingSourceId = ProviderId | "onehome";

export type PropertyType =
  | "condo"
  | "apartment"
  | "coop"
  | "townhouse"
  | "single_family"
  | "multi_family"
  | "mobile"
  | "land"
  | "other";

export interface SearchParams {
  /** 5-digit US ZIP code; the search is centered on its centroid. */
  zip: string;
  radiusMiles: number;
  minPrice: number;
  maxPrice: number;
  propertyTypes: PropertyType[];
}

// ---------------------------------------------------------------------------
// Listings
// ---------------------------------------------------------------------------

export interface ListingAddress {
  /** Street line without unit, e.g. "123 Main St". */
  line: string;
  unit: string | null;
  /** Postal city as the listing source reports it (not necessarily the municipality). */
  city: string;
  /** Two-letter state code. */
  state: string;
  zip: string;
  county: string | null;
  neighborhood: string | null;
}

export type ListingStatus = "for_sale" | "pending" | "contingent" | "coming_soon" | "other";

/** One event from a listing's history at the source ("Listed", "Price Changed", "Sold", ...). */
export interface ListingEvent {
  /** ISO date (YYYY-MM-DD). */
  date: string;
  /** The source's own name for the event. */
  event: string;
  /** Asking or sale price at that event, in dollars. */
  price: number | null;
}

/** An automated value estimate published by the listing source. Not an appraisal. */
export interface ValueEstimate {
  /** Dollars: the estimate, or the middle one when several providers are quoted. */
  value: number;
  /** Lowest and highest bound across the providers, when given. */
  low: number | null;
  high: number | null;
  /** How many estimate providers the figures summarize. */
  providers: number;
}

/** Marks a property the buyer's realtor put on the list they shared. */
export interface RealtorPick {
  /** The realtor's name for the list, when the portal gives one. */
  list: string | null;
  /** MLS number of the realtor's listing, for talking to the realtor about it. */
  mlsNumber: string | null;
}

export interface Listing {
  /** `${source}:${sourceId}` - stable across searches. */
  id: string;
  source: ListingSourceId;
  sourceId: string;
  /** Public listing page, when the source provides one. */
  url: string | null;
  status: ListingStatus;
  address: ListingAddress;
  location: LatLng;
  /** Straight-line miles from the search center. */
  distanceMiles: number;
  price: number;
  propertyType: PropertyType;
  /** The source's own type string, kept for display and debugging. */
  rawPropertyType: string | null;
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  lotSqft: number | null;
  yearBuilt: number | null;
  stories: number | null;
  garageSpaces: number | null;
  hoaFeeMonthly: number | null;
  taxAnnual: number | null;
  /** ISO date (YYYY-MM-DD) the listing went on the market. */
  listDate: string | null;
  daysOnMarket: number | null;
  /** Dollar amount of the most recent price cut, when known. */
  priceReduction: number | null;
  description: string | null;
  /** Short feature tags from the source ("garage", "central_air", ...). */
  features: string[];
  /** Photo URLs at the best resolution the source offers, in listing order. */
  photos: string[];
  /** Total photos the source reports; can exceed `photos.length` before details are loaded. */
  photoCount: number;
  /** False when a provider detail call can still add description / photos / HOA. */
  detailsComplete: boolean;
  /**
   * Set when the search response carried a cut-down copy of the listing to
   * stay under the response size limit (see listings/fit.ts). Such a listing
   * is only analyzed once its full details have been loaded again.
   */
  trimmed?: boolean;
  brokerage: string | null;
  /** ISO timestamp of when this snapshot was fetched from the source. */
  fetchedAt: string;

  // The fields below are optional: a source may not have them, and listings
  // saved before they existed do not carry them.

  /** The last recorded sale before this listing. */
  lastSoldDate?: string | null;
  lastSoldPrice?: number | null;
  /** The source's automated estimate of the property's value. */
  valueEstimate?: ValueEstimate | null;
  /** Listing and sale events at the source, newest first. Comes with the details. */
  history?: ListingEvent[];
  /**
   * The listing's own data sheet as "Category: item; item" lines (what the
   * association fee covers, heating, parking, flood rating, ...). Comes with
   * the details. Typed by the listing agent, so it is quoted, never obeyed.
   */
  dataSheet?: string[];
  /** Things a buyer should see up front: "55+ community", "Foreclosure", "Short sale", "New construction". */
  notices?: string[];
  /**
   * What the source says each photo shows ("kitchen", "bathroom", ...), in
   * the order of `photos`; null where it does not say. Used to choose which
   * photos an analysis looks at when the listing has more than it can take.
   */
  photoLabels?: (string | null)[];
  /**
   * Where the server downloads each photo from when that is not the address
   * in `photos`: same order, same length. Only on the copy of a listing that
   * is handed to an analysis, for sources whose download links are short-lived
   * (the realtor's portal). Never sent to the browser and never stored.
   */
  photoSources?: string[];
  /**
   * Set when the property is on the realtor's shared list and still for sale
   * there. Decided by each search from the list as it is then, so it is read
   * from the search's copy of a listing, never from a stored analysis.
   */
  realtorPick?: RealtorPick;
}

// ---------------------------------------------------------------------------
// Market context (comps computed from the listings found in the same search)
// ---------------------------------------------------------------------------

export interface CompSummary {
  id: string;
  address: string;
  city: string;
  status: "active" | "sold";
  price: number;
  sqft: number | null;
  pricePerSqft: number | null;
  beds: number | null;
  baths: number | null;
  yearBuilt: number | null;
  hoaFeeMonthly: number | null;
  propertyType: PropertyType;
  /** Miles from the subject listing. */
  distanceMiles: number;
  /** ISO date, sold comps only. */
  soldDate: string | null;
}

export interface MarketStats {
  sampleSize: number;
  medianPrice: number | null;
  medianPricePerSqft: number | null;
  p25PricePerSqft: number | null;
  p75PricePerSqft: number | null;
  medianSqft: number | null;
  medianHoaFeeMonthly: number | null;
  medianYearBuilt: number | null;
  medianDaysOnMarket: number | null;
}

export interface ListingMarketContext {
  pricePerSqft: number | null;
  /** Every comparable listing the search found (wider than the budget band when the source allows). */
  pool: MarketStats;
  /** Same postal city only; null when there are too few to be meaningful. */
  sameCity: MarketStats | null;
  /** 0-100 position of this listing's $/sqft within the pool (low = cheap per sqft). */
  pricePerSqftPercentile: number | null;
  /** Most similar nearby listings, best match first. */
  comps: CompSummary[];
}

/** One search result: the listing, its market context and an integrity signature. */
export interface SearchListing {
  listing: Listing;
  market: ListingMarketContext;
  /** Hash of the fields that matter to an analysis; changes when price/photos/size change. */
  fingerprint: string;
  /** HMAC over listing + market + fingerprint, issued by /api/search. */
  sig: string;
}

// ---------------------------------------------------------------------------
// Road / rail proximity
// ---------------------------------------------------------------------------

/** OpenStreetMap road classes we treat as "highway or major roadway" candidates. */
export type RoadClass = "motorway" | "trunk" | "primary" | "secondary";

export const ROAD_CLASSES: readonly RoadClass[] = ["motorway", "trunk", "primary", "secondary"];

export interface NearbyFeature {
  kind: RoadClass | "rail";
  /** Street or line name, e.g. "Mentor Avenue". */
  name: string | null;
  /** Route reference, e.g. "I 90" or "US 20". */
  ref: string | null;
  distanceFt: number;
  /** Closest point on the feature. */
  nearestPoint: LatLng;
  /** OpenStreetMap way id when known. */
  osmId: string | null;
  /** Extra context, e.g. rail usage ("main line") or operator. */
  detail: string | null;
}

export interface ListingGeo {
  listingId: string;
  location: LatLng;
  /** Nearest road of each class within `searchRadiusFt`; a missing key means none in range. */
  roads: Partial<Record<RoadClass, NearbyFeature>>;
  /** Nearest in-service rail line within `searchRadiusFt`, or null when none in range. */
  rail: NearbyFeature | null;
  /** Features farther away than this were not looked for. */
  searchRadiusFt: number;
  source: "bundled" | "overpass" | "sample";
  /** Date of the underlying map data when known (ISO date). */
  dataDate: string | null;
  checkedAt: string;
  sig: string;
}

// ---------------------------------------------------------------------------
// Municipality + safety
// ---------------------------------------------------------------------------

export type AreaKind =
  | "city"
  | "village"
  | "township"
  | "town"
  | "borough"
  | "cdp"
  | "unincorporated"
  | "postal_city";

export interface AreaRef {
  /** Stable key, e.g. "oh|lake|painesville-city". */
  key: string;
  /** Display name, e.g. "Painesville (city)" or "Concord Township". */
  name: string;
  kind: AreaKind;
  /** Full county name ready to display, e.g. "Lake County" (never just "Lake"). */
  county: string | null;
  state: string;
  /**
   * `census` = real municipality from the Census Bureau; `listing` = fallback to
   * the postal city; `sample` = fictional demo area.
   */
  source: "census" | "listing" | "sample";
}

export interface ListingArea {
  listingId: string;
  /** The coordinate that was resolved; lets later stages check it matches the listing. */
  location: LatLng;
  area: AreaRef;
  tractGeoid: string | null;
  sig: string;
}

export type SafetyGrade = "A" | "B" | "C" | "D" | "F";

export interface SafetySource {
  title: string;
  url: string;
}

/**
 * Crime-based safety assessment of one municipality. Built only from reported
 * crime statistics - never from demographics.
 */
export interface SafetyAssessment {
  areaKey: string;
  area: AreaRef;
  /** 0-100, higher is safer; 50 is roughly the US average. Null when it could not be assessed. */
  score: number | null;
  grade: SafetyGrade | null;
  violentCrimePer100k: number | null;
  propertyCrimePer100k: number | null;
  /** Area rate divided by the national rate (1.0 = national average). */
  violentVsNational: number | null;
  propertyVsNational: number | null;
  dataYear: number | null;
  summary: string;
  concerns: string[];
  positives: string[];
  /** Named parts of the area with notably more crime, when sources support it. */
  hotspots: string[];
  sources: SafetySource[];
  confidence: "high" | "medium" | "low";
  method: "ai_web_research" | "sample" | "unavailable";
  model: string | null;
  assessedAt: string;
  sig: string;
}

/** Per-area manual decision that wins over the computed score. */
export type SafetyOverride = "allow" | "block";

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

export interface FilterSettings {
  /** Areas scoring below this are blocked. */
  minSafetyScore: number;
  /** Listings closer than this to a selected road class are removed. */
  highwayBufferFt: number;
  roadClasses: RoadClass[];
  /** Listings closer than this to a rail line are removed. */
  railBufferFt: number;
}

export type ExclusionReason =
  | {
      stage: "safety";
      areaKey: string;
      areaName: string;
      score: number | null;
      grade: SafetyGrade | null;
      /** True when a manual "block" override caused the exclusion. */
      manual: boolean;
    }
  | { stage: "highway"; feature: NearbyFeature; bufferFt: number }
  | { stage: "rail"; feature: NearbyFeature; bufferFt: number };

export type PendingCheck = "area" | "safety" | "geo";

export interface FilterOutcome {
  listingId: string;
  /** True once any check says the listing should be removed. */
  excluded: boolean;
  /** Every reason that applies, in pipeline order (safety, highway, rail). */
  reasons: ExclusionReason[];
  /** Checks that have not produced a result yet. */
  pending: PendingCheck[];
  /** Non-blocking notes, e.g. "safety could not be assessed". */
  warnings: string[];
}

export interface Funnel {
  found: number;
  removedBySafety: number;
  removedByHighway: number;
  removedByRail: number;
  /** Passed every completed check and has nothing pending. */
  eligible: number;
  /** Not excluded yet but still waiting on at least one check. */
  pending: number;
}

// ---------------------------------------------------------------------------
// AI analysis
// ---------------------------------------------------------------------------

export interface StrengthsWeaknesses {
  /** Neighborhood, access, surroundings. */
  location: string[];
  /** The building / complex / association as a whole. */
  property: string[];
  /** The unit itself. */
  unit: string[];
}

export type DealRating = "excellent" | "good" | "fair" | "weak" | "poor";
export type RoomCondition = "poor" | "fair" | "good" | "excellent";
export type FinishLevel = "needs_work" | "dated" | "average" | "updated" | "renovated";
export type PhotoCoverage = "none" | "limited" | "adequate" | "thorough";

export interface RoomReview {
  /** e.g. "Kitchen", "Primary bathroom", "Exterior". */
  room: string;
  condition: RoomCondition;
  notes: string;
  /** 1-based numbers of the photos the notes are based on. */
  photoRefs: number[];
}

export interface AnalysisResult {
  headline: string;
  summary: string;
  deal: {
    /** 0-100, higher is a better deal. */
    score: number;
    rating: DealRating;
    fairValueLow: number;
    fairValueHigh: number;
    reasoning: string;
    negotiation: string;
  };
  photoReview: {
    /** 0-100 condition of what the photos show; null when there were no photos to judge. */
    conditionScore: number | null;
    finishLevel: FinishLevel;
    overview: string;
    rooms: RoomReview[];
    redFlags: string[];
    /** Things a buyer would expect to see that no photo shows. */
    notShown: string[];
    coverage: PhotoCoverage;
  };
  strengths: StrengthsWeaknesses;
  weaknesses: StrengthsWeaknesses;
  scores: {
    location: number;
    property: number;
    unit: number;
    /** Blend computed by the app: 35% deal, 25% unit, 20% property, 20% location. */
    overall: number;
  };
  questionsToAsk: string[];
  confidence: "high" | "medium" | "low";
}

export interface AnalysisUsage {
  inputTokens: number;
  outputTokens: number;
  /** Rough dollar cost from public list prices; null when the model's price is unknown. */
  estimatedCostUsd: number | null;
}

export interface PropertyAnalysis {
  listingId: string;
  /** Fingerprint of the listing snapshot that was analyzed. */
  fingerprint: string;
  /** The (detail-enriched) listing snapshot the model saw. */
  listing: Listing;
  result: AnalysisResult;
  /** Photo URLs actually sent to the model, in the order they were numbered. */
  photoUrls: string[];
  /** Photos that were chosen for the model but could not be downloaded. */
  photosFailed?: number;
  /** Longest edge, in pixels, of the largest photo the model saw; null when it saw none. */
  photoLargestEdgePx?: number | null;
  model: string;
  effort: string;
  promptVersion: string;
  usage: AnalysisUsage;
  analyzedAt: string;
  method: "claude" | "sample";
}

// ---------------------------------------------------------------------------
// App status
// ---------------------------------------------------------------------------

export interface AppStatus {
  provider: {
    id: ProviderId;
    label: string;
    /** True when the bundled sample data is in use (no listings API key configured). */
    isDemo: boolean;
  };
  ai: {
    /** An AI key is present. */
    configured: boolean;
    model: string;
    /**
     * Set when a key is present but new analyses would be refused right now:
     * the deployment has nowhere to save results, analyses are paused after
     * repeated failures, or the day's allowance is used up. The text says
     * what to do.
     */
    blockedReason: string | null;
    /** For a reason that lifts by itself (a pause, the daily allowance): in how many seconds. */
    recheckAfterSeconds?: number | null;
  };
  store: {
    kind: "redis" | "file" | "memory";
    /** False means cached analyses can vanish between requests. */
    persistent: boolean;
  };
  auth: {
    /** True when APP_PASSWORD protects the app. */
    enabled: boolean;
  };
  limits: {
    maxPhotosPerListing: number;
    maxAnalysesPerRun: number;
    analyzeConcurrency: number;
  };
  defaults: {
    search: SearchParams;
    filters: FilterSettings;
  };
  /** Setup problems worth showing to the user. */
  warnings: string[];
}
