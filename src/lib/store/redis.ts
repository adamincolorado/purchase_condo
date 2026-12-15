import { Redis } from "@upstash/redis";
import type { StoreBackend } from "./index";

/**
 * Upstash Redis over its REST API (works from serverless functions without a
 * connection pool). Values are stored as the opaque strings the Store hands
 * us, so automatic JSON (de)serialization is switched off.
 */
export class RedisBackend implements StoreBackend {
  readonly kind = "redis" as const;
  readonly persistent = true;
  private readonly redis: Redis;

  constructor(url: string, token: string) {
    this.redis = new Redis({ url, token, automaticDeserialization: false, enableTelemetry: false });
  }

  async get(key: string): Promise<string | null> {
    const value = await this.redis.get<string>(key);
    return typeof value === "string" ? value : null;
  }

  async getMany(keys: string[]): Promise<(string | null)[]> {
    if (keys.length === 0) return [];
    const out: (string | null)[] = [];
    // MGET in slices keeps each REST request comfortably small.
    for (let i = 0; i < keys.length; i += 50) {
      const slice = keys.slice(i, i + 50);
      const values = await this.redis.mget<(string | null)[]>(...slice);
      for (const value of values) out.push(typeof value === "string" ? value : null);
    }
    return out;
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (ttlSeconds && ttlSeconds > 0) {
      await this.redis.set(key, value, { ex: Math.ceil(ttlSeconds) });
    } else {
      await this.redis.set(key, value);
    }
  }

  async delete(key: string): Promise<void> {
    await this.redis.del(key);
  }

  async increment(key: string, ttlSeconds: number): Promise<number> {
    // MULTI/EXEC: one round trip, and no other command runs between the two.
    const [count] = await this.redis.multi().incr(key).expire(key, Math.max(1, Math.ceil(ttlSeconds))).exec();
    const raw: unknown = count;
    const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    // Anything but a positive whole number means the reply cannot be trusted as a count.
    if (!Number.isInteger(n) || n < 1) throw new Error("Redis did not return a count for INCR");
    return n;
  }

  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    const result = await this.redis.set(key, value, { nx: true, ex: Math.max(1, Math.ceil(ttlSeconds)) });
    return result === "OK";
  }
}
