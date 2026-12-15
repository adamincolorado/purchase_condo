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

  async get(key: string): Promise<string | null> {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry.value;
  }

  async getMany(keys: string[]): Promise<(string | null)[]> {
    return Promise.all(keys.map((key) => this.get(key)));
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    this.entries.set(key, { value, expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null });
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key);
  }
}
