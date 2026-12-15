/**
 * Request / response shapes of the JSON API. Shared by route handlers and the
 * browser client, so keep it free of server-only imports.
 *
 * The browser drives the pipeline one stage at a time:
 *
 *   GET  /api/status            what is configured
 *   POST /api/search            listings in range + market context     (signed)
 *   POST /api/areas             real municipality per listing          (signed)
 *   POST /api/safety            crime-based assessment of one area     (signed, cached)
 *   POST /api/geo               nearest highway / rail per listing     (signed, cached)
 *   POST /api/analyses          already-cached AI analyses by id
 *   POST /api/analyze           AI analysis of one property            (cached: runs once)
 */
import { z } from "zod";
import { LIMITS } from "../defaults";
import type {
  AppStatus,
  LatLng,
  ListingArea,
  ListingGeo,
  PropertyAnalysis,
  ProviderId,
  SafetyAssessment,
  SearchListing,
  SearchParams,
} from "../types";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type ApiErrorCode =
  | "bad_request"
  | "unauthorized"
  | "not_configured"
  | "invalid_signature"
  | "rate_limited"
  | "upstream_error"
  | "ai_refused"
  | "ai_error"
  | "internal";

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    /** Set with `rate_limited` when the upstream said how long to wait. */
    retryAfterSeconds?: number;
  };
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

const PROPERTY_TYPES = [
  "condo",
  "apartment",
  "coop",
  "townhouse",
  "single_family",
  "multi_family",
  "mobile",
  "land",
  "other",
] as const;

export const searchParamsSchema = z
  .object({
    zip: z.string().regex(/^\d{5}$/, "ZIP must be 5 digits"),
    radiusMiles: z.number().min(LIMITS.radiusMiles.min).max(LIMITS.radiusMiles.max),
    minPrice: z.number().int().min(LIMITS.price.min).max(LIMITS.price.max),
    maxPrice: z.number().int().min(LIMITS.price.min).max(LIMITS.price.max),
    propertyTypes: z
      .array(z.enum(PROPERTY_TYPES))
      .min(1)
      .max(PROPERTY_TYPES.length)
      .refine((types) => new Set(types).size === types.length, { message: "Property types must not repeat" }),
  })
  .refine((p) => p.maxPrice >= p.minPrice, { message: "Maximum price must be at least the minimum price" });

/** A signed object: validated structurally here, then by its HMAC in the route. */
const signedObject = z.looseObject({ sig: z.string().min(1) });

/**
 * Listing ids look like "realtor:1234567" or "sample:larkspur-commons-2b".
 * Starting with a letter or digit also rules out names such as "__proto__",
 * which matter because ids become object keys in responses.
 */
const listingIdSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9:._~-]*$/, "Not a listing id");

const pointSchema = z.object({
  id: listingIdSchema,
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

// ---------------------------------------------------------------------------
// /api/status
// ---------------------------------------------------------------------------

export type StatusResponse = AppStatus;

// ---------------------------------------------------------------------------
// /api/search
// ---------------------------------------------------------------------------

export const searchRequestSchema = z.object({
  params: searchParamsSchema,
  /** Skip the short-lived server cache and ask the listings source again. */
  refresh: z.boolean().optional(),
});
export type SearchRequest = z.infer<typeof searchRequestSchema>;

export interface SearchResponse {
  params: SearchParams;
  center: LatLng & { label: string };
  provider: { id: ProviderId; label: string; isDemo: boolean };
  /** Listings inside the radius, budget and type filters. */
  listings: SearchListing[];
  /** How many comparable listings (including out-of-budget ones) fed the market stats. */
  poolSize: number;
  /** Listings the source returned that are not in `listings`, by cause. */
  skipped: {
    noCoordinates: number;
    outsideRadius: number;
    wrongType: number;
    outsideBudget: number;
    /** Pending / contingent: already under contract, so not worth analyzing. */
    underContract: number;
  };
  warnings: string[];
  /** True when served from the short-lived server cache. */
  cached: boolean;
  fetchedAt: string;
}

// ---------------------------------------------------------------------------
// /api/areas
// ---------------------------------------------------------------------------

export const AREAS_BATCH_SIZE = 25;

export const areasRequestSchema = z.object({
  points: z
    .array(
      pointSchema.extend({
        city: z.string().max(120),
        state: z.string().max(40),
        zip: z.string().max(12),
        county: z.string().max(120).nullable().optional(),
      }),
    )
    .min(1)
    .max(AREAS_BATCH_SIZE),
});
export type AreasRequest = z.infer<typeof areasRequestSchema>;

export interface AreasResponse {
  /** Keyed by listing id. Every requested id is present (falls back to the postal city). */
  results: Record<string, ListingArea>;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// /api/safety
// ---------------------------------------------------------------------------

export const safetyRequestSchema = z.object({
  /** A signed ListingArea from /api/areas (any listing in the area will do). */
  area: signedObject,
  /** Ignore the cached assessment and research again. */
  refresh: z.boolean().optional(),
});
export type SafetyRequest = { area: ListingArea; refresh?: boolean };

export interface SafetyResponse {
  assessment: SafetyAssessment;
  cached: boolean;
}

// ---------------------------------------------------------------------------
// /api/geo
// ---------------------------------------------------------------------------

export const GEO_BATCH_SIZE = 100;

export const geoRequestSchema = z.object({
  points: z.array(pointSchema).min(1).max(GEO_BATCH_SIZE),
});
export type GeoRequest = z.infer<typeof geoRequestSchema>;

export interface GeoResponse {
  /** Keyed by listing id. */
  results: Record<string, ListingGeo>;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// /api/analyses  (cache lookup only - never calls the model)
// ---------------------------------------------------------------------------

export const ANALYSES_LOOKUP_MAX = 300;

export const analysesRequestSchema = z.object({
  ids: z.array(listingIdSchema).min(1).max(ANALYSES_LOOKUP_MAX),
});
export type AnalysesRequest = z.infer<typeof analysesRequestSchema>;

export interface AnalysesResponse {
  /** Keyed by listing id; ids without a cached analysis are absent. */
  analyses: Record<string, PropertyAnalysis>;
}

// ---------------------------------------------------------------------------
// /api/analyze
// ---------------------------------------------------------------------------

export const analyzeRequestSchema = z.object({
  item: signedObject,
  geo: signedObject.nullable(),
  area: signedObject.nullable(),
  safety: signedObject.nullable(),
  /** Re-run even when a cached analysis exists. */
  force: z.boolean().optional(),
});
export interface AnalyzeRequest {
  item: SearchListing;
  geo: ListingGeo | null;
  area: ListingArea | null;
  safety: SafetyAssessment | null;
  force?: boolean;
}

export interface AnalyzeResponse {
  analysis: PropertyAnalysis;
  /** True when an earlier analysis was returned instead of calling the model. */
  cached: boolean;
}

// ---------------------------------------------------------------------------
// /api/auth/login
// ---------------------------------------------------------------------------

export const loginRequestSchema = z.object({ password: z.string().min(1).max(500) });
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export interface LoginResponse {
  ok: true;
}
