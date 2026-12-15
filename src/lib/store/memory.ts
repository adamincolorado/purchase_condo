import type { StoreBackend } from "./index";

interface Entry {
  value: string;
  expiresAt: number | null;
}

/** Per-process cache. On serverless it only lives as long as the instance does. */
export class MemoryBackend implements StoreBackend {
  readonly kind = "memory" as const;
  readonly persistent = false;
  private readonly entries = new Map<string, Entry>();

  /** Live entry for a key; expired entries are dropped. Synchronous, so check-then-write stays atomic. */
  private live(key: string): Entry | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry;
  }

  async get(key: string): Promise<string | null> {
    return this.live(key)?.value ?? null;
  }

  async getMany(keys: string[]): Promise<(string | null)[]> {
    return keys.map((key) => this.live(key)?.value ?? null);
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    this.entries.set(key, { value, expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null });
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key);
  }

  async increment(key: string, ttlSeconds: number): Promise<number> {
    const entry = this.live(key);
    const current = entry && /^-?\d+$/.test(entry.value) ? Number(entry.value) : 0;
    const next = current + 1;
    // The expiry is set when the counter is created and does not slide.
    this.entries.set(key, { value: String(next), expiresAt: entry ? entry.expiresAt : Date.now() + ttlSeconds * 1000 });
    return next;
  }

  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    if (this.live(key)) return false;
    this.entries.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
    return true;
  }
}
