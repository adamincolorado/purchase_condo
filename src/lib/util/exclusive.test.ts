import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/server";
import { getStore, keys, setStoreForTests, Store, type StoreBackend } from "../store";
import { MemoryBackend } from "../store/memory";
import { runExclusive } from "./exclusive";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const FAR_FUTURE = () => Date.now() + 60_000;

beforeEach(() => {
  setStoreForTests(new Store(new MemoryBackend()));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  setStoreForTests(undefined);
  vi.restoreAllMocks();
});

async function lockIsHeld(what: string): Promise<boolean> {
  // acquire succeeds only when the lock is free; give it back right away.
  const store = getStore();
  const free = await store.acquire(keys.lock(what), 60);
  if (free) await store.delete(keys.lock(what));
  return !free;
}

describe("runExclusive", () => {
  it("runs the work once when the lock is free and releases the lock", async () => {
    const work = vi.fn(async () => "paid");
    const readResult = vi.fn(async () => null);
    const result = await runExclusive({
      what: "analysis:a",
      readResult,
      work,
      waitUntil: FAR_FUTURE(),
      busyMessage: "busy",
      pollMs: 1,
    });
    expect(result).toEqual({ value: "paid", ranHere: true });
    expect(work).toHaveBeenCalledTimes(1);
    expect(await lockIsHeld("analysis:a")).toBe(false);
  });

  it("returns a result that appeared before the lock was taken without doing the work", async () => {
    const work = vi.fn(async () => "paid");
    const result = await runExclusive({
      what: "analysis:b",
      readResult: async () => "stored",
      work,
      waitUntil: FAR_FUTURE(),
      busyMessage: "busy",
      pollMs: 1,
    });
    expect(result).toEqual({ value: "stored", ranHere: false });
    expect(work).not.toHaveBeenCalled();
    expect(await lockIsHeld("analysis:b")).toBe(false);
  });

  it("propagates an error from the work and still releases the lock", async () => {
    const boom = new Error("model failed");
    await expect(
      runExclusive({
        what: "analysis:c",
        readResult: async () => null,
        work: async () => {
          throw boom;
        },
        waitUntil: FAR_FUTURE(),
        busyMessage: "busy",
        pollMs: 1,
      }),
    ).rejects.toBe(boom);
    expect(await lockIsHeld("analysis:c")).toBe(false);
  });

  it("holds the lock while the work runs", async () => {
    const gate = deferred<string>();
    const running = runExclusive({
      what: "analysis:held",
      readResult: async () => null,
      work: () => gate.promise,
      waitUntil: FAR_FUTURE(),
      busyMessage: "busy",
      pollMs: 1,
    });
    await vi.waitFor(async () => expect(await lockIsHeld("analysis:held")).toBe(true));
    gate.resolve("done");
    await running;
    expect(await lockIsHeld("analysis:held")).toBe(false);
  });

  it("shares one run between concurrent calls for the same thing in one process", async () => {
    const gate = deferred<string>();
    const work = vi.fn(() => gate.promise);
    const options = {
      what: "analysis:d",
      readResult: async () => null,
      work,
      waitUntil: FAR_FUTURE(),
      busyMessage: "busy",
      pollMs: 1,
    };
    const first = runExclusive(options);
    const second = runExclusive(options);
    gate.resolve("shared");
    expect(await first).toEqual({ value: "shared", ranHere: true });
    expect(await second).toEqual({ value: "shared", ranHere: true });
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("does not let different things block each other", async () => {
    const gate = deferred<string>();
    const slow = runExclusive({
      what: "analysis:slow",
      readResult: async () => null,
      work: () => gate.promise,
      waitUntil: FAR_FUTURE(),
      busyMessage: "busy",
      pollMs: 1,
    });
    const fast = await runExclusive({
      what: "analysis:fast",
      readResult: async () => null,
      work: async () => "quick",
      waitUntil: FAR_FUTURE(),
      busyMessage: "busy",
      pollMs: 1,
    });
    expect(fast).toEqual({ value: "quick", ranHere: true });
    gate.resolve("late");
    expect(await slow).toEqual({ value: "late", ranHere: true });
  });

  describe("when another instance holds the lock", () => {
    it("returns the result it stores meanwhile, without doing the work", async () => {
      await getStore().acquire(keys.lock("analysis:e"), 60);
      let reads = 0;
      const readResult = vi.fn(async () => (++reads >= 3 ? "from other" : null));
      const work = vi.fn(async () => "paid");
      const result = await runExclusive({
        what: "analysis:e",
        readResult,
        work,
        waitUntil: FAR_FUTURE(),
        busyMessage: "busy",
        pollMs: 1,
      });
      expect(result).toEqual({ value: "from other", ranHere: false });
      expect(readResult).toHaveBeenCalledTimes(3);
      expect(work).not.toHaveBeenCalled();
      // The other instance's lock is not ours to release.
      expect(await lockIsHeld("analysis:e")).toBe(true);
    });

    it("takes the lock and does the work once the lock is released and no result exists", async () => {
      await getStore().acquire(keys.lock("analysis:f"), 60);
      let reads = 0;
      const readResult = vi.fn(async () => {
        if (++reads === 2) await getStore().delete(keys.lock("analysis:f"));
        return null;
      });
      const work = vi.fn(async () => "paid");
      const result = await runExclusive({
        what: "analysis:f",
        readResult,
        work,
        waitUntil: FAR_FUTURE(),
        busyMessage: "busy",
        pollMs: 1,
      });
      expect(result).toEqual({ value: "paid", ranHere: true });
      expect(work).toHaveBeenCalledTimes(1);
      expect(await lockIsHeld("analysis:f")).toBe(false);
    });

    it("keeps polling on the poll interval (fake timers)", async () => {
      vi.useFakeTimers();
      try {
        await getStore().acquire(keys.lock("analysis:g"), 600);
        const readResult = vi.fn(async () => null);
        const work = vi.fn(async () => "paid");
        const promise = runExclusive({
          what: "analysis:g",
          readResult,
          work,
          waitUntil: Date.now() + 60_000,
          busyMessage: "busy",
          pollMs: 1_000,
        });
        const settled = vi.fn();
        void promise.then(settled, settled);
        await vi.advanceTimersByTimeAsync(0);
        expect(readResult).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(999);
        expect(readResult).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(readResult).toHaveBeenCalledTimes(2);
        await getStore().delete(keys.lock("analysis:g"));
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await promise).toEqual({ value: "paid", ranHere: true });
        expect(work).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("rejects with rate_limited, retry after 15 seconds and the busy message at waitUntil", async () => {
      await getStore().acquire(keys.lock("analysis:h"), 60);
      const work = vi.fn(async () => "paid");
      const error = await runExclusive({
        what: "analysis:h",
        readResult: async () => null,
        work,
        waitUntil: Date.now() + 20,
        busyMessage: "Another request is analyzing this listing.",
        pollMs: 5,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({
        code: "rate_limited",
        retryAfterSeconds: 15,
        message: "Another request is analyzing this listing.",
      });
      expect(work).not.toHaveBeenCalled();
    });
  });

  describe("when the store cannot take a lock", () => {
    it("rejects with not_configured and never does the work", async () => {
      const backend: StoreBackend = {
        kind: "memory",
        persistent: false,
        get: async () => null,
        getMany: async () => [],
        set: async () => {},
        delete: async () => {},
        increment: async () => 1,
        setIfAbsent: async () => {
          throw new Error("connection refused");
        },
      };
      setStoreForTests(new Store(backend));
      const work = vi.fn(async () => "paid");
      const readResult = vi.fn(async () => null);
      const error = await runExclusive({
        what: "analysis:i",
        readResult,
        work,
        waitUntil: FAR_FUTURE(),
        busyMessage: "busy",
        pollMs: 1,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("not_configured");
      expect(work).not.toHaveBeenCalled();
      expect(readResult).not.toHaveBeenCalled();
    });
  });
});
