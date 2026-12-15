import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileBackend } from "./file";
import { keys, setStoreForTests, Store, TTL, getStore, type StoreBackend } from "./index";
import { MemoryBackend } from "./memory";

let tempDir: string;
beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "condo-store-"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(tempDir, { recursive: true, force: true });
});

const backends: [string, () => StoreBackend][] = [
  ["MemoryBackend", () => new MemoryBackend()],
  ["FileBackend", () => new FileBackend(path.join(tempDir, "cache"))],
];

describe.each(backends)("Store over %s", (_name, make) => {
  it("get/set round trips JSON values", async () => {
    const store = new Store(make());
    const value = { a: 1, b: [1, 2, { c: null }], s: "é\n" };
    expect(await store.set("k:1", value)).toBe(true);
    expect(await store.get("k:1")).toEqual(value);
  });

  it("returns null for a missing key", async () => {
    expect(await new Store(make()).get("nope")).toBeNull();
  });

  it("overwrites", async () => {
    const store = new Store(make());
    await store.set("k", 1);
    await store.set("k", 2);
    expect(await store.get("k")).toBe(2);
  });

  it("deletes, and deleting a missing key is fine", async () => {
    const store = new Store(make());
    await store.set("k", "v");
    await store.delete("k");
    expect(await store.get("k")).toBeNull();
    await expect(store.delete("k")).resolves.toBeUndefined();
  });

  it("getMany lines results up with keys, nulls for misses", async () => {
    const store = new Store(make());
    await store.set("a", 1);
    await store.set("c", { x: 3 });
    expect(await store.getMany(["a", "b", "c"])).toEqual([1, null, { x: 3 }]);
    expect(await store.getMany([])).toEqual([]);
  });

  it("increment counts from 1 and the count reads back as a number", async () => {
    const store = new Store(make());
    expect(await store.increment("n", 60)).toBe(1);
    expect(await store.increment("n", 60)).toBe(2);
    expect(await store.get<number>("n")).toBe(2);
    expect(await store.increment("other", 60)).toBe(1);
  });

  it("increment loses no update when many callers race", async () => {
    const store = new Store(make());
    const counts = await Promise.all(Array.from({ length: 40 }, () => store.increment("race", 60)));
    expect([...counts].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    expect(await store.get<number>("race")).toBe(40);
  });

  it("a counter expires a fixed time after it was created", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-10T00:00:00Z"));
    const store = new Store(make());
    await store.increment("n", 100);
    vi.setSystemTime(new Date("2026-03-10T00:01:00Z"));
    expect(await store.increment("n", 100)).toBe(2);
    vi.setSystemTime(new Date("2026-03-10T00:01:41Z"));
    expect(await store.increment("n", 100)).toBe(1);
  });

  it("acquire gives a lock to exactly one of many racing callers", async () => {
    const store = new Store(make());
    const results = await Promise.all(Array.from({ length: 20 }, () => store.acquire("lock:x", 60)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.acquire("lock:x", 60)).toBe(false);
    expect(await store.acquire("lock:y", 60)).toBe(true);
  });

  it("acquire stores the holder's name, readable with get while the lock is held", async () => {
    const store = new Store(make());
    expect(await store.acquire("lock:named", 60, "request-1")).toBe(true);
    expect(await store.get<string>("lock:named")).toBe("request-1");
    // A second caller does not replace the holder.
    expect(await store.acquire("lock:named", 60, "request-2")).toBe(false);
    expect(await store.get<string>("lock:named")).toBe("request-1");
    await store.delete("lock:named");
    expect(await store.get("lock:named")).toBeNull();
  });

  it("acquire stores a string even when no holder is given", async () => {
    const store = new Store(make());
    expect(await store.acquire("lock:anon", 60)).toBe(true);
    expect(typeof (await store.get<string>("lock:anon"))).toBe("string");
  });

  it("a lock can be taken again after release or expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-10T00:00:00Z"));
    const store = new Store(make());
    expect(await store.acquire("lock:x", 30)).toBe(true);
    await store.delete("lock:x");
    expect(await store.acquire("lock:x", 30)).toBe(true);
    expect(await store.acquire("lock:x", 30)).toBe(false);
    vi.setSystemTime(new Date("2026-03-10T00:00:31Z"));
    expect(await store.acquire("lock:x", 30)).toBe(true);
  });

  it("expires entries after their TTL", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const store = new Store(make());
    await store.set("k", "v", 60);
    await store.set("forever", "v");
    vi.advanceTimersByTime(59_000);
    expect(await store.get("k")).toBe("v");
    vi.advanceTimersByTime(1_000);
    expect(await store.get("k")).toBeNull();
    expect(await store.get("forever")).toBe("v");
  });

  it("stores large values through the gzip path and reads them back", async () => {
    const backend = make();
    const store = new Store(backend);
    const big = { rows: Array.from({ length: 5_000 }, (_, i) => ({ i, text: "lorem ipsum dolor" })) };
    expect(JSON.stringify(big).length).toBeGreaterThan(32_000);
    expect(await store.set("big", big)).toBe(true);
    const raw = await backend.get("big");
    expect(raw?.startsWith("gz1:")).toBe(true);
    expect(raw!.length).toBeLessThan(JSON.stringify(big).length / 4);
    expect(await store.get("big")).toEqual(big);
  });

  it("keeps small values uncompressed", async () => {
    const backend = make();
    await new Store(backend).set("small", { a: 1 });
    expect(await backend.get("small")).toBe('{"a":1}');
  });

  it("refuses values still too large after compression, without touching the backend", async () => {
    const backend = make();
    const setSpy = vi.spyOn(backend, "set");
    const store = new Store(backend);
    // Random-looking data does not compress, so base64 of it exceeds the cap.
    const noise = Array.from({ length: 700_000 }, () => Math.random().toString(36).slice(2, 4)).join("");
    expect(await store.set("huge", { noise })).toBe(false);
    expect(setSpy).not.toHaveBeenCalled();
    expect(await store.get("huge")).toBeNull();
  });

  it("refuses values JSON cannot represent", async () => {
    const store = new Store(make());
    expect(await store.set("k", undefined)).toBe(false);
    expect(await store.set("k", () => 1)).toBe(false);
  });

  it("treats corrupted stored data as a miss", async () => {
    const backend = make();
    const store = new Store(backend);
    await backend.set("bad-json", "{not json");
    await backend.set("bad-gzip", "gz1:!!!not-base64-gzip!!!");
    await backend.set("truncated-gzip", "gz1:" + gzipSync("[1,2,3]").subarray(0, 8).toString("base64"));
    expect(await store.get("bad-json")).toBeNull();
    expect(await store.get("bad-gzip")).toBeNull();
    expect(await store.get("truncated-gzip")).toBeNull();
    expect(await store.getMany(["bad-json", "bad-gzip"])).toEqual([null, null]);
  });

  it("reports kind and persistence of the backend", () => {
    const backend = make();
    const store = new Store(backend);
    expect(store.kind).toBe(backend.kind);
    expect(store.persistent).toBe(backend.kind === "file");
  });
});

describe("Store error handling", () => {
  function failingBackend(): StoreBackend {
    const fail = async () => {
      throw new Error("backend down");
    };
    return { kind: "redis", persistent: true, get: fail, getMany: fail, set: fail, delete: fail, increment: fail, setIfAbsent: fail };
  }

  it("does NOT swallow errors from the counter and the lock, which guard paid work", async () => {
    const store = new Store(failingBackend());
    await expect(store.increment("budget", 60)).rejects.toThrow("backend down");
    await expect(store.acquire("lock", 60)).rejects.toThrow("backend down");
  });

  it("swallows backend errors: reads are misses, writes report false", async () => {
    const store = new Store(failingBackend());
    expect(await store.get("k")).toBeNull();
    expect(await store.getMany(["a", "b"])).toEqual([null, null]);
    expect(await store.set("k", 1)).toBe(false);
    await expect(store.delete("k")).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledTimes(4);
  });

  it("does not leak the value into logs", async () => {
    const store = new Store(failingBackend());
    await store.set("k", { secret: "hunter2" });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("hunter2");
  });

  it("getMany tolerates a backend returning fewer values than keys", async () => {
    const backend: StoreBackend = {
      kind: "memory",
      persistent: false,
      get: async () => null,
      getMany: async () => ["1"],
      set: async () => {},
      delete: async () => {},
      increment: async () => 1,
      setIfAbsent: async () => true,
    };
    expect(await new Store(backend).getMany(["a", "b", "c"])).toEqual([1, null, null]);
  });
});

describe("FileBackend specifics", () => {
  it("creates its directory lazily and writes one file per key without temp leftovers", async () => {
    const dir = path.join(tempDir, "nested", "cache");
    const backend = new FileBackend(dir);
    await backend.set("analysis:v1:abc", "1");
    await backend.set("geo:v1:1,2", "2");
    const files = await readdir(dir);
    expect(files).toHaveLength(2);
    expect(files.every((f) => f.endsWith(".json"))).toBe(true);
    expect(files.some((f) => f.startsWith("analysis-"))).toBe(true);
  });

  it("survives a new instance over the same directory (persistence)", async () => {
    const dir = path.join(tempDir, "p");
    await new Store(new FileBackend(dir)).set("k", { v: 1 });
    expect(await new Store(new FileBackend(dir)).get("k")).toEqual({ v: 1 });
  });

  it("treats a corrupt entry file as a miss", async () => {
    const dir = path.join(tempDir, "c");
    const backend = new FileBackend(dir);
    await backend.set("k", "1");
    const [file] = await readdir(dir);
    await writeFile(path.join(dir, file), "{{{", "utf8");
    expect(await backend.get("k")).toBeNull();
  });

  it("does not return an entry whose stored key differs (hash collision guard)", async () => {
    const dir = path.join(tempDir, "k");
    const backend = new FileBackend(dir);
    await backend.set("k", "1");
    const [file] = await readdir(dir);
    await writeFile(path.join(dir, file), JSON.stringify({ key: "other", value: "x", expiresAt: null }), "utf8");
    expect(await backend.get("k")).toBeNull();
  });

  it("removes an expired entry's file on read", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const dir = path.join(tempDir, "e");
    const backend = new FileBackend(dir);
    await backend.set("k", "v", 1);
    vi.setSystemTime(5_000);
    expect(await backend.get("k")).toBeNull();
    expect(await readdir(dir)).toEqual([]);
  });

  it("propagates non-ENOENT read errors (surfaced as a miss by Store)", async () => {
    const dir = path.join(tempDir, "d");
    const backend = new FileBackend(dir);
    await backend.set("k", "1");
    const [file] = await readdir(dir);
    // Replace the file with a directory: readFile fails with EISDIR, not ENOENT.
    await rm(path.join(dir, file));
    await mkdir(path.join(dir, file));
    await expect(backend.get("k")).rejects.toThrow();
    expect(await new Store(backend).get("k")).toBeNull();
  });
});

describe("MemoryBackend specifics", () => {
  it("ttl of 0 means no expiry", async () => {
    vi.useFakeTimers();
    const backend = new MemoryBackend();
    await backend.set("k", "v", 0);
    vi.advanceTimersByTime(10 * TTL.year * 1000);
    expect(await backend.get("k")).toBe("v");
  });
});

describe("getStore / setStoreForTests", () => {
  afterEach(() => setStoreForTests(undefined));

  it("returns one process-wide store, memory-backed under test", () => {
    setStoreForTests(undefined);
    const store = getStore();
    expect(getStore()).toBe(store);
    expect(store.kind).toBe("memory");
  });

  it("can be replaced", () => {
    const replacement = new Store(new MemoryBackend());
    setStoreForTests(replacement);
    expect(getStore()).toBe(replacement);
  });
});

describe("keys", () => {
  it("rounds coordinates to 5 decimals so float noise shares an entry", () => {
    expect(keys.geo(41.724512, -81.245698)).toBe("geo:v1:41.72451,-81.24570");
    expect(keys.geo(41.7245121, -81.2456979)).toBe(keys.geo(41.7245124, -81.2456984));
    expect(keys.geo(41.72451, -81.24570)).not.toBe(keys.geo(41.72452, -81.24570));
  });

  it("uses distinct namespaces for geo and area at the same point", () => {
    expect(keys.area(1, 2)).toBe("area:v1:1.00000,2.00000");
    expect(keys.area(1, 2)).not.toBe(keys.geo(1, 2));
  });

  it("builds the other keys", () => {
    expect(keys.analysis("sample:1")).toBe("analysis:v1:sample:1");
    expect(keys.safety("oh|lake|x")).toBe("safety:v1:oh|lake|x");
    expect(keys.search("realtor", "abc")).toBe("search:v1:realtor:abc");
    expect(keys.listingDetails("realtor:9")).toBe("details:v1:realtor:9");
  });

  it("builds the lock outcome and safety memo keys, apart from the keys they relate to", () => {
    expect(keys.lockOutcome("analysis:realtor:9")).toBe("lock-outcome:v1:analysis:realtor:9");
    expect(keys.lockOutcome("analysis:realtor:9")).not.toBe(keys.lock("analysis:realtor:9"));
    expect(keys.safetyMemo("oh|lake|x")).toBe("safety-memo:v1:oh|lake|x");
    expect(keys.safetyMemo("oh|lake|x")).not.toBe(keys.safety("oh|lake|x"));
  });

  it("defines TTLs in seconds", () => {
    expect(TTL).toEqual({ day: 86_400, week: 604_800, year: 31_536_000 });
  });
});
