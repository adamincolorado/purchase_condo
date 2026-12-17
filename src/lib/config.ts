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
  /** What is wrong when Redis settings are present but no store can be used (shown to the owner). */
  redisProblem: string | undefined;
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
  /** When this build was made (ISO time), where the build recorded it. */
  builtAt: string | undefined;
  /**
   * Allow paid AI calls on a deployment that cannot save their results
   * (Vercel without Redis). Off by default: without storage every search pays
   * for the same research and analyses again.
   */
  allowUnsavedResults: boolean;
  /**
   * Links to the list(s) a realtor shared through the OneHome client portal.
   * Each link carries a personal access token: never log, echo or return one.
   */
  realtorListUrls: string[];
  /** How many entries of REALTOR_LIST_URLS are not usable OneHome links (a count only, never the text). */
  realtorListRejected: number;
  /** A saved copy of the realtor's list older than this is read again from the portal. */
  realtorListRefreshHours: number;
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

/** The client portal that realtors' shared lists come from. */
export const ONEHOME_PORTAL_HOST = "portal.onehome.com";

/**
 * REALTOR_LIST_URLS: one or more portal links, separated by spaces, commas or
 * line breaks (a link itself contains none of those). Only https links to the
 * portal that carry a token are accepted, because the token is sent on to the
 * portal's service: a mistyped entry must not send anything anywhere else.
 */
function realtorListLinks(): { urls: string[]; rejected: number } {
  const entries = (env("REALTOR_LIST_URLS") ?? "").split(/[\s,]+/).filter((entry) => entry !== "");
  const urls: string[] = [];
  let rejected = 0;
  for (const entry of entries) {
    let usable = false;
    try {
      const url = new URL(entry);
      usable = url.protocol === "https:" && url.hostname.toLowerCase() === ONEHOME_PORTAL_HOST && !!url.searchParams.get("token");
    } catch {
      // Counted below.
    }
    if (!usable) rejected += 1;
    else if (!urls.includes(entry)) urls.push(entry);
  }
  return { urls, rejected };
}

/**
 * The two documented names for the store's REST address and token: the
 * Upstash integration on Vercel injects the KV_* pair, a store created at
 * Upstash itself uses the UPSTASH_* pair.
 */
const REDIS_NAME_PAIRS = [
  ["KV_REST_API_URL", "KV_REST_API_TOKEN"],
  ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"],
] as const;

/** Names that hold a redis:// connection string, which this app cannot use by itself. */
const REDIS_CONNECTION_STRINGS = ["REDIS_URL", "KV_URL"] as const;

interface RedisPair {
  /** Name of the variable that holds the address. */
  name: string;
  url: string;
  token: string;
}

function httpsHost(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * The same address-and-token pair under other names. Vercel puts a prefix in
 * front when one is chosen while connecting the store, or when a name is
 * already taken ("STORAGE_KV_REST_API_URL", "USERS_REST_API_URL"). Only names
 * of those shapes count, and the bare "_REST_API" form (which other services
 * could use too) only with an address that is clearly a Redis REST endpoint.
 */
function prefixedRedisPairs(): RedisPair[] {
  const pairs = new Map<string, RedisPair>();
  for (const name of Object.keys(process.env).sort()) {
    if (!name.endsWith("_URL")) continue;
    const stem = name.slice(0, -"_URL".length);
    const sameFamily = /^.+_(?:KV_REST_API|UPSTASH_REDIS_REST)$/.test(stem);
    if (!sameFamily && !/^.+_REST_API$/.test(stem)) continue;
    const url = env(name);
    const token = env(`${stem}_TOKEN`);
    const host = url ? httpsHost(url) : null;
    if (!url || !token || !host) continue;
    if (!sameFamily && !/\.(?:upstash\.io|kv\.vercel-storage\.com)$/.test(host)) continue;
    // One store connected under two names is still one store.
    const key = `${url}\n${token}`;
    if (!pairs.has(key)) pairs.set(key, { name, url, token });
  }
  return [...pairs.values()];
}

/**
 * Where results are saved: the Redis REST address and token, or what stands
 * in the way. An address and its token always come from the same pair of
 * names, never one from each, so they belong to the same store.
 */
function redisSettings(): { url?: string; token?: string; problem?: string } {
  for (const [urlName, tokenName] of REDIS_NAME_PAIRS) {
    const url = env(urlName);
    const token = env(tokenName);
    if (url && token) return { url, token };
  }
  const prefixed = prefixedRedisPairs();
  if (prefixed.length === 1) return { url: prefixed[0].url, token: prefixed[0].token };
  if (prefixed.length > 1) {
    const names = prefixed.slice(0, 3).map((pair) => pair.name).join(", ");
    return {
      problem:
        `More than one Redis store is connected to this project (${names}${prefixed.length > 3 ? ", ..." : ""}), so the app cannot tell which to use. ` +
        "Set KV_REST_API_URL and KV_REST_API_TOKEN to the address and token of the one it should use.",
    };
  }
  for (const [urlName, tokenName] of REDIS_NAME_PAIRS) {
    if (env(urlName)) return { problem: `${urlName} is set but ${tokenName} is missing; the store needs both.` };
    if (env(tokenName)) return { problem: `${tokenName} is set but ${urlName} is missing; the store needs both.` };
  }
  // A connection string on its own: a Redis store of another kind, or one whose REST pair was removed.
  const connectionString = REDIS_CONNECTION_STRINGS.find((name) => env(name));
  if (connectionString) {
    return {
      problem:
        `${connectionString} is set, but not the store's REST address and token. The app reaches the store over REST and needs ` +
        'KV_REST_API_URL and KV_REST_API_TOKEN, which an "Upstash for Redis" store adds when it is connected to the project.',
    };
  }
  return {};
}

export function getConfig(): ServerConfig {
  const provider = env("LISTINGS_PROVIDER");
  const listingsHost = rapidApiHost();
  const redis = redisSettings();
  const geoSource = env("GEO_SOURCE");
  const realtorList = realtorListLinks();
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
    redisUrl: redis.url,
    redisToken: redis.token,
    redisProblem: redis.problem,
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
    // Written out in full: the build replaces exactly this expression with the time it ran (see next.config.ts).
    builtAt: process.env.BUILD_TIME?.trim() || undefined,
    allowUnsavedResults: env("ALLOW_UNSAVED_RESULTS") === "1",
    realtorListUrls: realtorList.urls,
    realtorListRejected: realtorList.rejected,
    realtorListRefreshHours: intEnv("REALTOR_LIST_REFRESH_HOURS", 48, 1, 336),
  };
}

export function hasAi(config: ServerConfig = getConfig()): boolean {
  return Boolean(config.anthropicApiKey);
}

export function hasPersistentRedis(config: ServerConfig = getConfig()): boolean {
  return Boolean(config.redisUrl && config.redisToken);
}
