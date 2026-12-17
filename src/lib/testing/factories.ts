/**
 * Typed builders for test data. Every factory returns a complete, valid object
 * and accepts a partial override, so a test only spells out what it cares about.
 * Signatures are placeholders ("sig"): sign with withSignature() where a test
 * needs a real one.
 */
import { vi } from "vitest";
import type { BetaMessage, BetaStreamParams, MessageRunner, RunOptions } from "../ai/client";
import type {
  AreaRef,
  Listing,
  ListingArea,
  ListingGeo,
  ListingMarketContext,
  MarketStats,
  NearbyFeature,
  FilterSettings,
  SafetyAssessment,
  SearchListing,
} from "../types";

export function makeListing(overrides: Partial<Listing> = {}): Listing {
  return {
    id: "sample:1",
    source: "sample",
    sourceId: "1",
    url: null,
    status: "for_sale",
    address: {
      line: "123 Main St",
      unit: null,
      city: "Painesville",
      state: "OH",
      zip: "44077",
      county: "Lake",
      neighborhood: null,
    },
    location: { lat: 41.7245, lng: -81.2456 },
    distanceMiles: 1.5,
    price: 199_000,
    propertyType: "condo",
    rawPropertyType: "condos",
    beds: 2,
    baths: 1.5,
    sqft: 1_000,
    lotSqft: null,
    yearBuilt: 1998,
    stories: 2,
    garageSpaces: 1,
    hoaFeeMonthly: 250,
    taxAnnual: 3_200,
    listDate: "2026-01-15",
    daysOnMarket: 30,
    priceReduction: null,
    description: null,
    features: [],
    photos: [],
    photoCount: 0,
    detailsComplete: true,
    brokerage: null,
    fetchedAt: "2026-02-14T12:00:00.000Z",
    ...overrides,
  };
}

export function makeMarketStats(overrides: Partial<MarketStats> = {}): MarketStats {
  return {
    sampleSize: 10,
    medianPrice: 200_000,
    medianPricePerSqft: 200,
    p25PricePerSqft: 170,
    p75PricePerSqft: 230,
    medianSqft: 1_000,
    medianHoaFeeMonthly: 250,
    medianYearBuilt: 1995,
    medianDaysOnMarket: 40,
    ...overrides,
  };
}

export function makeMarketContext(overrides: Partial<ListingMarketContext> = {}): ListingMarketContext {
  return {
    pricePerSqft: 199,
    pool: makeMarketStats(),
    sameCity: null,
    pricePerSqftPercentile: 45,
    comps: [],
    ...overrides,
  };
}

export function makeSearchListing(
  overrides: Partial<Listing> = {},
  extra: Partial<Omit<SearchListing, "listing">> = {},
): SearchListing {
  return {
    listing: makeListing(overrides),
    market: makeMarketContext(),
    fingerprint: "fingerprint",
    sig: "sig",
    ...extra,
  };
}

export function makeAreaRef(overrides: Partial<AreaRef> = {}): AreaRef {
  return {
    key: "oh|lake|painesville-city",
    name: "Painesville (city)",
    kind: "city",
    county: "Lake County",
    state: "OH",
    source: "census",
    ...overrides,
  };
}

export function makeListingArea(overrides: Partial<ListingArea> = {}, area: Partial<AreaRef> = {}): ListingArea {
  return {
    listingId: "sample:1",
    location: { lat: 41.7245, lng: -81.2456 },
    area: makeAreaRef(area),
    tractGeoid: null,
    sig: "sig",
    ...overrides,
  };
}

export function makeFeature(overrides: Partial<NearbyFeature> = {}): NearbyFeature {
  return {
    kind: "motorway",
    name: null,
    ref: "I 90",
    distanceFt: 300,
    nearestPoint: { lat: 41.73, lng: -81.24 },
    osmId: null,
    detail: null,
    ...overrides,
  };
}

export function makeGeo(overrides: Partial<ListingGeo> = {}): ListingGeo {
  return {
    listingId: "sample:1",
    location: { lat: 41.7245, lng: -81.2456 },
    roads: {},
    rail: null,
    searchRadiusFt: 3_300,
    source: "sample",
    dataDate: null,
    checkedAt: "2026-02-14T12:00:00.000Z",
    sig: "sig",
    ...overrides,
  };
}

export function makeAssessment(overrides: Partial<SafetyAssessment> = {}): SafetyAssessment {
  const area = overrides.area ?? makeAreaRef();
  return {
    areaKey: area.key,
    area,
    score: 70,
    grade: "B",
    violentCrimePer100k: 200,
    propertyCrimePer100k: 1_500,
    violentVsNational: 0.5,
    propertyVsNational: 0.7,
    dataYear: 2024,
    summary: "Below the national average for reported crime.",
    concerns: [],
    positives: [],
    hotspots: [],
    sources: [],
    confidence: "medium",
    method: "sample",
    model: null,
    assessedAt: "2026-02-14T12:00:00.000Z",
    sig: "sig",
    ...overrides,
  };
}

export function makeFilterSettings(overrides: Partial<FilterSettings> = {}): FilterSettings {
  return {
    minSafetyScore: 50,
    highwayBufferFt: 500,
    roadClasses: ["motorway", "trunk", "primary"],
    railBufferFt: 2_000,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Environment and AI-runner helpers
// ---------------------------------------------------------------------------

/** Every environment variable the app reads; tests blank them so the shell cannot leak in. */
const APP_ENV_NAMES = [
  "ANTHROPIC_API_KEY",
  "ANALYSIS_MODEL",
  "ANALYSIS_EFFORT",
  "SAFETY_MODEL",
  "SAFETY_EFFORT",
  "RAPIDAPI_KEY",
  "RAPIDAPI_HOST",
  "LISTINGS_PROVIDER",
  "KV_REST_API_URL",
  "KV_REST_API_TOKEN",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "REDIS_URL",
  "KV_URL",
  "BUILD_TIME",
  "REALTOR_LIST_URLS",
  "REALTOR_LIST_REFRESH_HOURS",
  "APP_PASSWORD",
  "APP_SECRET",
  "OVERPASS_URLS",
  "GEO_SOURCE",
  "MAX_PHOTOS_PER_LISTING",
  "PHOTO_MAX_EDGE_PX",
  "MAX_ANALYSES_PER_RUN",
  "MAX_ANALYSES_PER_DAY",
  "MAX_SAFETY_RESEARCH_PER_DAY",
  "ANALYZE_CONCURRENCY",
  "SEARCH_CACHE_HOURS",
  "SAFETY_CACHE_DAYS",
  "HTTP_USER_AGENT",
  "VERCEL",
  "ALLOW_UNSAVED_RESULTS",
  "LISTINGS_SOLD_COMPS",
  "STORE",
  "STORE_DIR",
] as const;

/** Blank every app setting (blank counts as unset). Pair with vi.unstubAllEnvs() in afterEach. */
export function clearAppEnv(): void {
  for (const name of APP_ENV_NAMES) vi.stubEnv(name, "");
}

export function makeUsage(overrides: Record<string, unknown> = {}): BetaMessage["usage"] {
  return {
    input_tokens: 100,
    output_tokens: 50,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    server_tool_use: null,
    ...overrides,
  } as unknown as BetaMessage["usage"];
}

/** A BetaMessage-shaped object; `content` blocks are passed through untouched. */
export function makeMessage(content: unknown[], overrides: Record<string, unknown> = {}): BetaMessage {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-test-model",
    content,
    stop_reason: "end_turn",
    stop_sequence: null,
    stop_details: null,
    usage: makeUsage(),
    ...overrides,
  } as unknown as BetaMessage;
}

export function textMessage(text: string, overrides: Record<string, unknown> = {}): BetaMessage {
  return makeMessage([{ type: "text", text }], overrides);
}

export type ScriptedReply = BetaMessage | Error | ((body: BetaStreamParams) => BetaMessage | Promise<BetaMessage>);

/**
 * A fake MessageRunner that answers from a script, one entry per call, and
 * records a deep copy of every request body (so later mutation cannot hide
 * what was really sent) and the options it was given.
 */
export function scriptedRunner(script: ScriptedReply[]): {
  run: MessageRunner;
  calls: BetaStreamParams[];
  options: (RunOptions | undefined)[];
} {
  const calls: BetaStreamParams[] = [];
  const options: (RunOptions | undefined)[] = [];
  let next = 0;
  const run: MessageRunner = async (body, opts) => {
    calls.push(structuredClone(body));
    options.push(opts);
    const reply = script[next++];
    if (reply === undefined) throw new Error(`scriptedRunner: unexpected call #${next}`);
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply(body) : reply;
  };
  return { run, calls, options };
}
