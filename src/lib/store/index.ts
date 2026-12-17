/**
 * Small key-value cache used for everything that should only be computed or
 * paid for once: property analyses, area safety assessments, road/rail
 * proximity results, municipality lookups and recent listing searches.
 *
 * Backends, in order of preference:
 *   1. Upstash Redis (REST)  - when KV_REST_API_URL / KV_REST_API_TOKEN are set (Vercel)
 *   2. JSON files in .data/  - local development and self-hosting
 *   3. In-memory map         - last resort on serverless without Redis; not durable
 *
 * As a cache it is an optimization, never a source of truth: read/write
 * failures are logged and treated as a miss so the pipeline keeps working.
 *
 * The two exceptions are `increment` and `acquire`, which guard paid work
 * (spend counters and "only one analysis of this property at a time"). They
 * report backend failures to the caller, who must then refuse the paid call.
 *
 * Server-only.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import { getConfig, hasPersistentRedis } from "../config";
import { errorMessage } from "../util/async";
import { FileBackend } from "./file";
import { MemoryBackend } from "./memory";
import { RedisBackend } from "./redis";

export type StoreKind = "redis" | "file" | "memory";

/** Minimal backend contract: opaque string values with an optional TTL. */
export interface StoreBackend {
  readonly kind: StoreKind;
  /** True when values survive across requests and server instances. */
  readonly persistent: boolean;
  get(key: string): Promise<string | null>;
  getMany(keys: string[]): Promise<(string | null)[]>;
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<void>;
  /** Atomically add 1 to a counter and return the new value; a new counter expires after `ttlSeconds`. */
  increment(key: string, ttlSeconds: number): Promise<number>;
  /** Store `value` only if the key does not exist yet; true when this call created it. */
  setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean>;
}

/** Values larger than this are gzip-compressed before storage. */
const COMPRESS_OVER_BYTES = 32_000;
/** Upstash's free tier rejects requests over 1 MB; stay well below it. */
const MAX_STORED_BYTES = 900_000;
const GZIP_PREFIX = "gz1:";

type Encoded = { ok: true; value: string } | { ok: false; reason: string };

function encode(value: unknown): Encoded {
  const json = JSON.stringify(value);
  if (json === undefined) return { ok: false, reason: "is not serializable" };
  const encoded =
    json.length > COMPRESS_OVER_BYTES ? GZIP_PREFIX + gzipSync(Buffer.from(json, "utf8")).toString("base64") : json;
  return encoded.length > MAX_STORED_BYTES
    ? { ok: false, reason: "is too large to cache" }
    : { ok: true, value: encoded };
}

function decode<T>(raw: string | null): T | null {
  if (raw === null || raw === undefined) return null;
  try {
    const json = raw.startsWith(GZIP_PREFIX)
      ? gunzipSync(Buffer.from(raw.slice(GZIP_PREFIX.length), "base64")).toString("utf8")
      : raw;
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

export class Store {
  constructor(private readonly backend: StoreBackend) {}

  get kind(): StoreKind {
    return this.backend.kind;
  }

  get persistent(): boolean {
    return this.backend.persistent;
  }

  async get<T>(key: string): Promise<T | null> {
    try {
      return decode<T>(await this.backend.get(key));
    } catch (error) {
      console.warn(`[store] get ${key} failed: ${errorMessage(error)}`);
      return null;
    }
  }

  /** Results line up with `keys`; misses and failures are null. */
  async getMany<T>(keys: string[]): Promise<(T | null)[]> {
    if (keys.length === 0) return [];
    try {
      const raw = await this.backend.getMany(keys);
      return keys.map((_, i) => decode<T>(raw[i] ?? null));
    } catch (error) {
      console.warn(`[store] getMany (${keys.length} keys) failed: ${errorMessage(error)}`);
      return keys.map(() => null);
    }
  }

  /** Returns false when the value could not be stored (too large or backend error). */
  async set(key: string, value: unknown, ttlSeconds?: number): Promise<boolean> {
    const encoded = encode(value);
    if (!encoded.ok) {
      console.warn(`[store] value for ${key} ${encoded.reason}; skipping`);
      return false;
    }
    try {
      await this.backend.set(key, encoded.value, ttlSeconds);
      return true;
    } catch (error) {
      console.warn(`[store] set ${key} failed: ${errorMessage(error)}`);
      return false;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await this.backend.delete(key);
    } catch (error) {
      console.warn(`[store] delete ${key} failed: ${errorMessage(error)}`);
    }
  }

  /**
   * Atomic counter: adds 1 and returns the new count. Unlike the cache
   * methods this rejects when the backend fails, because its callers enforce
   * spend limits and must not treat "could not count" as "nothing used yet".
   */
  async increment(key: string, ttlSeconds: number): Promise<number> {
    return this.backend.increment(key, ttlSeconds);
  }

  /**
   * Take a lock that expires on its own after `ttlSeconds`. False means
   * another request holds it. Rejects when the backend fails, for the same
   * reason as `increment`. Release with `delete`.
   *
   * `holder` names the request taking the lock; while it is held, `get` on
   * the same key returns that name.
   */
  async acquire(key: string, ttlSeconds: number, holder: string = String(Date.now())): Promise<boolean> {
    return this.backend.setIfAbsent(key, JSON.stringify(holder), ttlSeconds);
  }
}

const globalForStore = globalThis as unknown as { __condoScoutStore?: Store };

function createBackend(): StoreBackend {
  const config = getConfig();
  if (hasPersistentRedis(config)) {
    return new RedisBackend(config.redisUrl!, config.redisToken!);
  }
  if (!config.isVercel && process.env.NODE_ENV !== "test" && process.env.STORE !== "memory") {
    return new FileBackend(process.env.STORE_DIR ?? ".data/cache");
  }
  return new MemoryBackend();
}

/** Process-wide store instance. */
export function getStore(): Store {
  if (!globalForStore.__condoScoutStore) {
    globalForStore.__condoScoutStore = new Store(createBackend());
  }
  return globalForStore.__condoScoutStore;
}

/** Test hook: replace (or clear) the process-wide store. */
export function setStoreForTests(store: Store | undefined): void {
  globalForStore.__condoScoutStore = store;
}

/** Round a coordinate to ~1 m so tiny float differences share a cache entry. */
function coordKey(lat: number, lng: number): string {
  return `${lat.toFixed(5)},${lng.toFixed(5)}`;
}

/**
 * Cache key builders. Bump the version segment whenever the stored shape or
 * the logic that produced it changes, so old entries are ignored.
 */
export const keys = {
  analysis: (listingId: string) => `analysis:v1:${listingId}`,
  safety: (areaKey: string) => `safety:v1:${areaKey}`,
  geo: (lat: number, lng: number) => `geo:v1:${coordKey(lat, lng)}`,
  area: (lat: number, lng: number) => `area:v1:${coordKey(lat, lng)}`,
  /** `variant` separates results that differ by something other than the search itself (the realtor's list). */
  search: (provider: string, paramsHash: string, variant?: string) =>
    `search:v1:${provider}:${paramsHash}${variant ? `:${variant}` : ""}`,
  listingDetails: (listingId: string) => `details:v1:${listingId}`,
  /** One realtor's shared list, under a hash of its link (the link itself is a credential and is never a key). */
  realtorList: (linkKey: string) => `realtor-list:v1:${linkKey}`,
  /** Short-lived photo links for that list: `scope` is "all" (small photos of every property) or one property's id. */
  realtorPhotos: (linkKey: string, scope: string) => `realtor-photos:v1:${linkKey}:${scope}`,
  /** Held while one request does paid work for `what` (e.g. "analysis:<listing id>"). */
  lock: (what: string) => `lock:v1:${what}`,
  /** How the last holder of that lock failed, for the requests that were waiting on it. */
  lockOutcome: (what: string) => `lock-outcome:v1:${what}`,
  /** Paid research findings, kept until they have been turned into a stored assessment. */
  safetyMemo: (areaKey: string) => `safety-memo:v1:${areaKey}`,
};

export const TTL = {
  day: 86_400,
  week: 7 * 86_400,
  year: 365 * 86_400,
};
