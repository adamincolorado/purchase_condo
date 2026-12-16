/**
 * Server-side configuration, read from environment variables.
 * Never import this from a client component.
 */
import type { ProviderId } from "./types";

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() !== "" ? value.trim() : undefined;
}

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = env(name);
  // Whole numbers only: "1e3" or "12abc" fall back instead of being truncated.
  if (!raw || !/^-?\d+$/.test(raw)) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

function effortEnv(name: string, fallback: Effort): Effort {
  const raw = env(name);
  return raw && (EFFORTS as readonly string[]).includes(raw) ? (raw as Effort) : fallback;
}

export interface ServerConfig {
  anthropicApiKey: string | undefined;
  /** Model for the per-property analysis. */
  analysisModel: string;
  analysisEffort: Effort;
  /** Model for the per-area safety research. */
  safetyModel: string;
  safetyEffort: Effort;
  rapidApiKey: string | undefined;
  /**
   * RapidAPI gateway host of the listings API ("<listing>.p.rapidapi.com").
   * A setting because the marketplace carries this API under several listings.
   */
  rapidApiHost: string;
  /** What RAPIDAPI_HOST held when it was not usable (the default host is used instead). */
  rapidApiHostRejected: string | undefined;
  /** Explicit provider choice; undefined = pick the first configured one. */
  listingsProvider: ProviderId | undefined;
  redisUrl: string | undefined;
  redisToken: string | undefined;
  appPassword: string | undefined;
  appSecret: string | undefined;
  overpassUrls: string[];
  geoSource: "auto" | "bundled" | "overpass";
  maxPhotosPerListing: number;
  photoMaxEdgePx: number;
  maxAnalysesPerRun: number;
  /** Hard server-side ceilings per UTC day, as a backstop against runaway spend. */
  maxAnalysesPerDay: number;
  maxSafetyResearchPerDay: number;
  analyzeConcurrency: number;
  searchCacheHours: number;
  safetyCacheDays: number;
  /** Contact string sent as User-Agent to public map/census APIs, per their usage policies. */
  userAgent: string;
  isVercel: boolean;
  /**
   * Allow paid AI calls on a deployment that cannot save their results
   * (Vercel without Redis). Off by default: without storage every search pays
   * for the same research and analyses again.
   */
  allowUnsavedResults: boolean;
}

const DEFAULT_OVERPASS_URLS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];

/** "Realty in US" by Api Dojo: the listing the request and response handling was written for. */
export const DEFAULT_RAPIDAPI_HOST = "realty-in-us.p.rapidapi.com";

/**
 * RAPIDAPI_HOST, if it names a RapidAPI gateway host. Nothing else is
 * accepted: the API key goes to this host, so a typo must not send it to
 * some other site. A pasted "https://" prefix or trailing path is ignored.
 */
function rapidApiHost(): { host: string; rejected?: string } {
  const raw = env("RAPIDAPI_HOST");
  if (!raw) return { host: DEFAULT_RAPIDAPI_HOST };
  const host = raw.toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#].*$/, "");
  if (/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.p\.rapidapi\.com$/.test(host)) return { host };
  return { host: DEFAULT_RAPIDAPI_HOST, rejected: raw };
}

export function getConfig(): ServerConfig {
  const provider = env("LISTINGS_PROVIDER");
  const listingsHost = rapidApiHost();
  const geoSource = env("GEO_SOURCE");
  const overpass = (env("OVERPASS_URLS") ?? "")
    .split(",")
    .map((u) => u.trim())
    .filter((u) => u.startsWith("https://"));
  return {
    anthropicApiKey: env("ANTHROPIC_API_KEY"),
    analysisModel: env("ANALYSIS_MODEL") ?? "claude-opus-5-5",
    analysisEffort: effortEnv("ANALYSIS_EFFORT", "high"),
    safetyModel: env("SAFETY_MODEL") ?? env("ANALYSIS_MODEL") ?? "claude-opus-5-5",
    safetyEffort: effortEnv("SAFETY_EFFORT", "medium"),
    rapidApiKey: env("RAPIDAPI_KEY"),
    rapidApiHost: listingsHost.host,
    rapidApiHostRejected: listingsHost.rejected,
    listingsProvider: provider === "realtor" || provider === "sample" ? provider : undefined,
    // The Upstash integration on Vercel injects the KV_* names; a store created
    // directly at Upstash uses the UPSTASH_* names. Accept both.
    redisUrl: env("KV_REST_API_URL") ?? env("UPSTASH_REDIS_REST_URL"),
    redisToken: env("KV_REST_API_TOKEN") ?? env("UPSTASH_REDIS_REST_TOKEN"),
    appPassword: env("APP_PASSWORD"),
    appSecret: env("APP_SECRET"),
    // An override with no usable https entry falls back to the defaults.
    overpassUrls: overpass.length > 0 ? overpass : DEFAULT_OVERPASS_URLS,
    geoSource: geoSource === "bundled" || geoSource === "overpass" ? geoSource : "auto",
    maxPhotosPerListing: intEnv("MAX_PHOTOS_PER_LISTING", 24, 0, 40),
    photoMaxEdgePx: intEnv("PHOTO_MAX_EDGE_PX", 1280, 512, 2048),
    maxAnalysesPerRun: intEnv("MAX_ANALYSES_PER_RUN", 40, 1, 500),
    maxAnalysesPerDay: intEnv("MAX_ANALYSES_PER_DAY", 150, 1, 5000),
    maxSafetyResearchPerDay: intEnv("MAX_SAFETY_RESEARCH_PER_DAY", 40, 1, 1000),
    analyzeConcurrency: intEnv("ANALYZE_CONCURRENCY", 2, 1, 6),
    searchCacheHours: intEnv("SEARCH_CACHE_HOURS", 6, 0, 168),
    safetyCacheDays: intEnv("SAFETY_CACHE_DAYS", 180, 1, 730),
    userAgent: env("HTTP_USER_AGENT") ?? "condo-scout/1.0 (personal home-search tool)",
    isVercel: env("VERCEL") === "1",
    allowUnsavedResults: env("ALLOW_UNSAVED_RESULTS") === "1",
  };
}

export function hasAi(config: ServerConfig = getConfig()): boolean {
  return Boolean(config.anthropicApiKey);
}

export function hasPersistentRedis(config: ServerConfig = getConfig()): boolean {
  return Boolean(config.redisUrl && config.redisToken);
}
