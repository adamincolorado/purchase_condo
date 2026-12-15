import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { StoreBackend } from "./index";

interface FileEntry {
  key: string;
  value: string;
  expiresAt: number | null;
}

/**
 * One JSON file per key under a local directory. Used for local development
 * and self-hosting, where the filesystem persists between requests.
 */
export class FileBackend implements StoreBackend {
  readonly kind = "file" as const;
  readonly persistent = true;
  private readonly dir: string;
  private ready: Promise<unknown> | undefined;
  /** Serializes read-modify-write operations within this process. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(dir: string) {
    this.dir = path.resolve(dir);
  }

  private ensureDir(): Promise<unknown> {
    this.ready ??= mkdir(this.dir, { recursive: true });
    return this.ready;
  }

  /** Keys contain ':' and other characters that are awkward in file names, so hash them. */
  private fileFor(key: string): string {
    const hash = createHash("sha256").update(key).digest("hex").slice(0, 40);
    const prefix = key.split(":")[0].replace(/[^a-z0-9_-]/gi, "").slice(0, 20) || "key";
    return path.join(this.dir, `${prefix}-${hash}.json`);
  }

  async get(key: string): Promise<string | null> {
    return (await this.readEntry(key))?.value ?? null;
  }

  async getMany(keys: string[]): Promise<(string | null)[]> {
    return Promise.all(keys.map((key) => this.get(key)));
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    await this.writeEntry({ key, value, expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null });
  }

  async delete(key: string): Promise<void> {
    await rm(this.fileFor(key), { force: true });
  }

  /** Run `work` after every earlier exclusive operation has finished (one process only). */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work, work);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** The live entry for a key. Unreadable files count as missing; expired ones are removed. */
  private async readEntry(key: string): Promise<FileEntry | null> {
    let raw: string;
    try {
      raw = await readFile(this.fileFor(key), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    let entry: FileEntry;
    try {
      entry = JSON.parse(raw) as FileEntry;
    } catch {
      return null;
    }
    if (entry.key !== key) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      await this.delete(key);
      return null;
    }
    return entry;
  }

  private async writeEntry(entry: FileEntry): Promise<void> {
    await this.ensureDir();
    const file = this.fileFor(entry.key);
    // Write to a temp file and rename so a concurrent reader never sees a half-written entry.
    const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(temp, JSON.stringify(entry), "utf8");
    await rename(temp, file);
  }

  increment(key: string, ttlSeconds: number): Promise<number> {
    return this.exclusive(async () => {
      const entry = await this.readEntry(key);
      const current = entry && /^-?\d+$/.test(entry.value) ? Number(entry.value) : 0;
      const next = current + 1;
      // The expiry is set when the counter is created and does not slide.
      await this.writeEntry({ key, value: String(next), expiresAt: entry ? entry.expiresAt : Date.now() + ttlSeconds * 1000 });
      return next;
    });
  }

  setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    return this.exclusive(async () => {
      if (await this.readEntry(key)) return false;
      await this.writeEntry({ key, value, expiresAt: Date.now() + ttlSeconds * 1000 });
      return true;
    });
  }
}
