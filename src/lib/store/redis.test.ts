import { beforeEach, describe, expect, it, vi } from "vitest";

const redisMock = vi.hoisted(() => ({
  ctor: vi.fn(),
  get: vi.fn(),
  mget: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  incr: vi.fn(),
  expire: vi.fn(),
  exec: vi.fn(),
}));

vi.mock("@upstash/redis", () => ({
  Redis: class {
    constructor(options: unknown) {
      redisMock.ctor(options);
    }
    get = redisMock.get;
    mget = redisMock.mget;
    set = redisMock.set;
    del = redisMock.del;
    multi() {
      const tx = {
        incr: (key: string) => {
          redisMock.incr(key);
          return tx;
        },
        expire: (key: string, seconds: number) => {
          redisMock.expire(key, seconds);
          return tx;
        },
        exec: redisMock.exec,
      };
      return tx;
    }
  },
}));

import { RedisBackend } from "./redis";

beforeEach(() => {
  for (const fn of Object.values(redisMock)) fn.mockReset();
});

describe("RedisBackend (Upstash client mocked)", () => {
  it("disables automatic deserialization and telemetry", () => {
    new RedisBackend("https://redis.test", "tok");
    expect(redisMock.ctor).toHaveBeenCalledWith({
      url: "https://redis.test",
      token: "tok",
      automaticDeserialization: false,
      enableTelemetry: false,
    });
  });

  it("is persistent and reports its kind", () => {
    const backend = new RedisBackend("u", "t");
    expect([backend.kind, backend.persistent]).toEqual(["redis", true]);
  });

  it("get returns strings and maps everything else to null", async () => {
    const backend = new RedisBackend("u", "t");
    redisMock.get.mockResolvedValueOnce("v").mockResolvedValueOnce(null).mockResolvedValueOnce(5);
    expect(await backend.get("a")).toBe("v");
    expect(await backend.get("b")).toBeNull();
    expect(await backend.get("c")).toBeNull();
  });

  it("set uses EX with rounded-up TTL, and no expiry otherwise", async () => {
    const backend = new RedisBackend("u", "t");
    await backend.set("k", "v", 10.2);
    expect(redisMock.set).toHaveBeenLastCalledWith("k", "v", { ex: 11 });
    await backend.set("k", "v");
    expect(redisMock.set).toHaveBeenLastCalledWith("k", "v");
    await backend.set("k", "v", 0);
    expect(redisMock.set).toHaveBeenLastCalledWith("k", "v");
  });

  it("delete calls DEL", async () => {
    await new RedisBackend("u", "t").delete("k");
    expect(redisMock.del).toHaveBeenCalledWith("k");
  });

  it("getMany slices MGET into batches of 50 and keeps order", async () => {
    const backend = new RedisBackend("u", "t");
    const keys = Array.from({ length: 120 }, (_, i) => `k${i}`);
    redisMock.mget.mockImplementation(async (...slice: string[]) => slice.map((k) => (k === "k7" ? null : `v:${k}`)));
    const result = await backend.getMany(keys);
    expect(redisMock.mget).toHaveBeenCalledTimes(3);
    expect(redisMock.mget.mock.calls.map((c) => c.length)).toEqual([50, 50, 20]);
    expect(result).toHaveLength(120);
    expect(result[0]).toBe("v:k0");
    expect(result[7]).toBeNull();
    expect(result[119]).toBe("v:k119");
  });

  it("increment runs INCR and EXPIRE in one transaction and returns the count", async () => {
    const backend = new RedisBackend("u", "t");
    redisMock.exec.mockResolvedValueOnce([7, 1]);
    expect(await backend.increment("budget", 99.2)).toBe(7);
    expect(redisMock.incr).toHaveBeenCalledWith("budget");
    expect(redisMock.expire).toHaveBeenCalledWith("budget", 100);
    expect(redisMock.exec).toHaveBeenCalledTimes(1);
  });

  it("increment rejects when Redis fails or returns no number, so a spend limit cannot be skipped", async () => {
    const backend = new RedisBackend("u", "t");
    redisMock.exec.mockRejectedValueOnce(new Error("quota exceeded"));
    await expect(backend.increment("budget", 60)).rejects.toThrow("quota exceeded");
    redisMock.exec.mockResolvedValueOnce([null, 0]);
    await expect(backend.increment("budget", 60)).rejects.toThrow(/count/);
  });

  it("setIfAbsent uses SET NX EX and reports whether the key was created", async () => {
    const backend = new RedisBackend("u", "t");
    redisMock.set.mockResolvedValueOnce("OK").mockResolvedValueOnce(null);
    expect(await backend.setIfAbsent("lock", "1", 30.5)).toBe(true);
    expect(redisMock.set).toHaveBeenLastCalledWith("lock", "1", { nx: true, ex: 31 });
    expect(await backend.setIfAbsent("lock", "1", 30)).toBe(false);
  });

  it("getMany makes no request for no keys", async () => {
    expect(await new RedisBackend("u", "t").getMany([])).toEqual([]);
    expect(redisMock.mget).not.toHaveBeenCalled();
  });
});
