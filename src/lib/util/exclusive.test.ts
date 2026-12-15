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

  it("names the lock after its holder while the work runs", async () => {
    const gate = deferred<string>();
    let seen: unknown = null;
    const running = runExclusive({
      what: "analysis:named",
      readResult: async () => null,
      work: async () => {
        seen = await getStore().get(keys.lock("analysis:named"));
        return gate.promise;
      },
      waitUntil: FAR_FUTURE(),
      busyMessage: "busy",
      pollMs: 1,
    });
    await vi.waitFor(() => expect(typeof seen).toBe("string"));
    expect(typeof (await getStore().get(keys.lock("analysis:named")))).toBe("string");
    gate.resolve("done");
    await running;
  });

  describe("variants", () => {
    it("shares one run between calls with the same variant", async () => {
      const gate = deferred<string>();
      const work = vi.fn(() => gate.promise);
      const options = {
        what: "analysis:v-same",
        variant: "plain",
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

    it("does not share a promise between different variants: the second waits for the lock and then does its own work", async () => {
      const gate = deferred<string>();
      const firstWork = vi.fn(() => gate.promise);
      const secondWork = vi.fn(async () => "second");
      const secondRead = vi.fn(async () => null);
      const first = runExclusive({
        what: "analysis:v-diff",
        variant: "plain",
        readResult: async () => null,
        work: firstWork,
        waitUntil: FAR_FUTURE(),
        busyMessage: "busy",
        pollMs: 1,
      });
      await vi.waitFor(async () => expect(await lockIsHeld("analysis:v-diff")).toBe(true));
      const second = runExclusive({
        what: "analysis:v-diff",
        variant: "forced",
        readResult: secondRead,
        work: secondWork,
        waitUntil: FAR_FUTURE(),
        busyMessage: "busy",
        pollMs: 1,
      });
      await vi.waitFor(() => expect(secondRead.mock.calls.length).toBeGreaterThan(1));
      expect(secondWork).not.toHaveBeenCalled();
      gate.resolve("first");
      expect(await first).toEqual({ value: "first", ranHere: true });
      expect(await second).toEqual({ value: "second", ranHere: true });
      expect(firstWork).toHaveBeenCalledTimes(1);
      expect(secondWork).toHaveBeenCalledTimes(1);
      expect(await lockIsHeld("analysis:v-diff")).toBe(false);
    });
  });

  describe("sharing a failure", () => {
    it("records the holder's failure before releasing the lock, and the error still reaches its caller", async () => {
      const failure = new ApiError("ai_error", "boom", 7);
      let holderName: unknown = null;
      await expect(
        runExclusive({
          what: "analysis:fail",
          readResult: async () => null,
          work: async () => {
            holderName = await getStore().get(keys.lock("analysis:fail"));
            throw failure;
          },
          waitUntil: FAR_FUTURE(),
          busyMessage: "busy",
          pollMs: 1,
        }),
      ).rejects.toBe(failure);
      const before = Date.now();
      const outcome = await getStore().get<{ at: number }>(keys.lockOutcome("analysis:fail"));
      expect(outcome).toEqual({ holder: holderName, at: expect.any(Number), code: "ai_error", message: "boom", retryAfterSeconds: 7 });
      expect(Math.abs((outcome?.at ?? 0) - before)).toBeLessThan(5_000);
      expect(typeof holderName).toBe("string");
      expect(await lockIsHeld("analysis:fail")).toBe(false);
    });

    it("leaves out retryAfterSeconds when the error has none", async () => {
      await runExclusive({
        what: "analysis:fail-plain",
        readResult: async () => null,
        work: async () => {
          throw new ApiError("upstream_error", "down");
        },
        waitUntil: FAR_FUTURE(),
        busyMessage: "busy",
        pollMs: 1,
      }).catch(() => {});
      const outcome = await getStore().get<Record<string, unknown>>(keys.lockOutcome("analysis:fail-plain"));
      expect(outcome).toMatchObject({ code: "upstream_error", message: "down" });
      expect(outcome).not.toHaveProperty("retryAfterSeconds");
    });

    it("records a failure that is not an ApiError with the code internal and without its message", async () => {
      const boom = new Error("secret internals");
      await expect(
        runExclusive({
          what: "analysis:fail-raw",
          readResult: async () => null,
          work: async () => {
            throw boom;
          },
          waitUntil: FAR_FUTURE(),
          busyMessage: "busy",
          pollMs: 1,
        }),
      ).rejects.toBe(boom);
      const outcome = await getStore().get<{ code: string; message: string }>(keys.lockOutcome("analysis:fail-raw"));
      expect(outcome?.code).toBe("internal");
      expect(outcome?.message).not.toContain("secret internals");
      expect(await lockIsHeld("analysis:fail-raw")).toBe(false);
    });

    it("makes a request that waited for the holder report the holder's failure instead of running the work", async () => {
      const what = "analysis:waiter";
      await getStore().acquire(keys.lock(what), 60, "other-holder");
      const work = vi.fn(async () => "paid");
      const readResult = vi.fn(async () => null);
      const waiting = runExclusive({ what, readResult, work, waitUntil: FAR_FUTURE(), busyMessage: "busy", pollMs: 5 }).catch(
        (e: unknown) => e,
      );
      await vi.waitFor(() => expect(readResult).toHaveBeenCalled());
      await getStore().set(
        keys.lockOutcome(what),
        { holder: "other-holder", code: "ai_error", message: "boom", retryAfterSeconds: 7 },
        120,
      );
      await getStore().delete(keys.lock(what));
      const error = await waiting;
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ code: "ai_error", message: "boom", retryAfterSeconds: 7 });
      expect(work).not.toHaveBeenCalled();
      expect(await lockIsHeld(what)).toBe(false);
    });

    it("ignores a failure record when it never had to wait, however recent the record", async () => {
      const what = "analysis:stale";
      await getStore().set(keys.lockOutcome(what), { holder: "someone-else", at: Date.now() + 1_000, code: "ai_error", message: "old" }, 120);
      const work = vi.fn(async () => "paid");
      const result = await runExclusive({
        what,
        readResult: async () => null,
        work,
        waitUntil: FAR_FUTURE(),
        busyMessage: "busy",
        pollMs: 1,
      });
      expect(result).toEqual({ value: "paid", ranHere: true });
      expect(work).toHaveBeenCalledTimes(1);
    });

    it("ignores a failure from before it started waiting, by a holder it did not see", async () => {
      // For example the page's own retry a moment after a failure, while a third request holds the lock.
      const what = "analysis:other-record";
      await getStore().set(keys.lockOutcome(what), { holder: "holder-b", at: Date.now() - 2_000, code: "ai_error", message: "not ours" }, 120);
      await getStore().acquire(keys.lock(what), 60, "holder-a");
      const work = vi.fn(async () => "paid");
      const readResult = vi.fn(async () => null);
      const waiting = runExclusive({ what, readResult, work, waitUntil: FAR_FUTURE(), busyMessage: "busy", pollMs: 5 });
      await vi.waitFor(() => expect(readResult).toHaveBeenCalled());
      await getStore().delete(keys.lock(what));
      expect(await waiting).toEqual({ value: "paid", ranHere: true });
      expect(work).toHaveBeenCalledTimes(1);
    });

    it("ignores an undated failure record from another holder than the one it waited for", async () => {
      // The record format of an older deployment: only the holder's name can tie it to this request.
      const what = "analysis:undated-record";
      await getStore().acquire(keys.lock(what), 60, "holder-a");
      const work = vi.fn(async () => "paid");
      const readResult = vi.fn(async () => null);
      const waiting = runExclusive({ what, readResult, work, waitUntil: FAR_FUTURE(), busyMessage: "busy", pollMs: 5 });
      await vi.waitFor(() => expect(readResult).toHaveBeenCalled());
      await getStore().set(keys.lockOutcome(what), { holder: "holder-b", code: "ai_error", message: "not ours" }, 120);
      await getStore().delete(keys.lock(what));
      expect(await waiting).toEqual({ value: "paid", ranHere: true });
      expect(work).toHaveBeenCalledTimes(1);
    });

    it("reports a failure recorded while it waited, even by a request it never saw holding the lock", async () => {
      // The request it waited for ended, a third took the lock and failed between two looks.
      const what = "analysis:third-party";
      await getStore().acquire(keys.lock(what), 60, "holder-a");
      const work = vi.fn(async () => "paid");
      const readResult = vi.fn(async () => null);
      const waiting = runExclusive({ what, readResult, work, waitUntil: FAR_FUTURE(), busyMessage: "busy", pollMs: 5 }).catch(
        (e: unknown) => e,
      );
      await vi.waitFor(() => expect(readResult).toHaveBeenCalled());
      await getStore().set(keys.lockOutcome(what), { holder: "holder-c", at: Date.now(), code: "ai_error", message: "third party failed" }, 120);
      await getStore().delete(keys.lock(what));
      const error = await waiting;
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ code: "ai_error", message: "third party failed" });
      expect(work).not.toHaveBeenCalled();
    });

    it("reports the holder's failure even when the holder let go before it could be identified", async () => {
      const what = "analysis:gone-before-seen";
      const store = getStore();
      await store.acquire(keys.lock(what), 60, "holder-a");
      // Between this request's refused attempt and its look at the lock, the holder fails and releases it.
      const realGet = store.get.bind(store);
      let holderEnded = false;
      vi.spyOn(store, "get").mockImplementation(async (key: string) => {
        if (key === keys.lock(what) && !holderEnded) {
          holderEnded = true;
          await store.set(keys.lockOutcome(what), { holder: "holder-a", at: Date.now(), code: "ai_error", message: "boom" }, 120);
          await store.delete(keys.lock(what));
        }
        return realGet(key);
      });
      const work = vi.fn(async () => "paid");
      const error = await runExclusive({
        what,
        readResult: async () => null,
        work,
        waitUntil: FAR_FUTURE(),
        busyMessage: "busy",
        pollMs: 1,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ code: "ai_error", message: "boom" });
      expect(work).not.toHaveBeenCalled();
    });

    it("prefers a stored result over the failure of the holder it waited for", async () => {
      vi.useFakeTimers();
      try {
        const what = "analysis:result-wins";
        await getStore().acquire(keys.lock(what), 600, "other-holder");
        let reads = 0;
        const readResult = vi.fn(async () => {
          reads++;
          if (reads === 1) {
            // The other request ends; its failure record is written a moment later.
            await getStore().delete(keys.lock(what));
            return null;
          }
          return "stored by someone";
        });
        const work = vi.fn(async () => "paid");
        const promise = runExclusive({
          what,
          readResult,
          work,
          waitUntil: Date.now() + 60_000,
          busyMessage: "busy",
          pollMs: 1_000,
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(readResult).toHaveBeenCalledTimes(1);
        await getStore().set(keys.lockOutcome(what), { holder: "other-holder", code: "ai_error", message: "boom" }, 120);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await promise).toEqual({ value: "stored by someone", ranHere: false });
        expect(work).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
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
