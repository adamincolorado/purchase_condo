import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api/server";
import { RequestRejectedError } from "./ai/client";
import {
  assertBudgetLeft,
  assertPaidCallsAllowed,
  dailyBudgetUsed,
  FAILURES_BEFORE_PAUSE,
  noteAiFailure,
  noteAiSuccess,
  paidCallRefusal,
  paidCallRefusalReason,
  paidCallsBlockedReason,
  reserveDailyBudget,
  type BudgetKind,
} from "./budget";
import { MemoryBackend } from "./store/memory";
import { setStoreForTests, Store, type StoreBackend } from "./store";
import { clearAppEnv } from "./testing/factories";

const DAY = new Date("2026-03-10T10:00:00Z");

beforeEach(() => {
  clearAppEnv();
  setStoreForTests(new Store(new MemoryBackend()));
});
afterEach(() => {
  vi.unstubAllEnvs();
  setStoreForTests(undefined);
});

describe("reserveDailyBudget", () => {
  it("counts each reservation", async () => {
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "5");
    expect(await dailyBudgetUsed("analysis", DAY)).toBe(0);
    await reserveDailyBudget("analysis", DAY);
    await reserveDailyBudget("analysis", DAY);
    expect(await dailyBudgetUsed("analysis", DAY)).toBe(2);
  });

  it("throws not_configured once the day's ceiling is reached, naming the env var", async () => {
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "2");
    await reserveDailyBudget("analysis", DAY);
    await reserveDailyBudget("analysis", DAY);
    const error = await reserveDailyBudget("analysis", DAY).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("not_configured");
    expect(error.message).toContain("MAX_ANALYSES_PER_DAY");
    expect(error.message).toContain("2");
    // A refused reservation does not consume anything.
    expect(await dailyBudgetUsed("analysis", DAY)).toBe(2);
  });

  it("uses the safety limit and variable for safety research", async () => {
    vi.stubEnv("MAX_SAFETY_RESEARCH_PER_DAY", "1");
    await reserveDailyBudget("safety", DAY);
    const error = await reserveDailyBudget("safety", DAY).catch((e) => e);
    expect(error.code).toBe("not_configured");
    expect(error.message).toContain("MAX_SAFETY_RESEARCH_PER_DAY");
  });

  it("keeps the two kinds separate", async () => {
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    vi.stubEnv("MAX_SAFETY_RESEARCH_PER_DAY", "1");
    await reserveDailyBudget("analysis", DAY);
    await expect(reserveDailyBudget("safety", DAY)).resolves.toBeUndefined();
    expect(await dailyBudgetUsed("safety", DAY)).toBe(1);
  });

  it("starts a fresh count on the next UTC day", async () => {
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    await reserveDailyBudget("analysis", DAY);
    const nextDay = new Date("2026-03-11T00:00:01Z");
    await expect(reserveDailyBudget("analysis", nextDay)).resolves.toBeUndefined();
    expect(await dailyBudgetUsed("analysis", DAY)).toBe(1);
    expect(await dailyBudgetUsed("analysis", nextDay)).toBe(1);
  });

  it("rolls over at midnight UTC, not local time", async () => {
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    await reserveDailyBudget("analysis", new Date("2026-03-10T23:59:59Z"));
    await expect(reserveDailyBudget("analysis", new Date("2026-03-10T23:59:59.500Z"))).rejects.toBeInstanceOf(ApiError);
    await expect(reserveDailyBudget("analysis", new Date("2026-03-11T00:00:00Z"))).resolves.toBeUndefined();
  });

  it("uses the default ceilings when nothing is configured", async () => {
    // Defaults: 150 analyses and 40 safety runs per day.
    for (let i = 0; i < 40; i++) await reserveDailyBudget("safety", DAY);
    await expect(reserveDailyBudget("safety", DAY)).rejects.toBeInstanceOf(ApiError);
  });

  it("holds the ceiling when many requests arrive at once", async () => {
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "5");
    const results = await Promise.allSettled(Array.from({ length: 30 }, () => reserveDailyBudget("analysis", DAY)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    expect(await dailyBudgetUsed("analysis", DAY)).toBe(5);
  });
});

describe("failing closed", () => {
  /** A store whose backend is down: reads look like misses, the counter rejects. */
  class DownBackend extends MemoryBackend implements StoreBackend {
    override readonly kind = "memory" as const;
    override async get(): Promise<string | null> {
      throw new Error("ECONNREFUSED");
    }
    override async increment(): Promise<number> {
      throw new Error("ECONNREFUSED");
    }
  }

  it("refuses the paid call when the counter cannot be updated", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    setStoreForTests(new Store(new DownBackend()));
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    for (let i = 0; i < 3; i++) {
      const error = await reserveDailyBudget("analysis", DAY).catch((e) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect(error.code).toBe("not_configured");
      expect(error.message).toMatch(/store could not be reached/);
      // The backend's own error text stays in the server log.
      expect(error.message).not.toContain("ECONNREFUSED");
    }
    vi.restoreAllMocks();
  });

  it("refuses paid calls on Vercel when nothing can be saved, and says how to fix it", async () => {
    vi.stubEnv("VERCEL", "1");
    const error = await reserveDailyBudget("safety", DAY).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("not_configured");
    expect(error.message).toMatch(/Upstash Redis/);
    expect(error.message).toContain("ALLOW_UNSAVED_RESULTS=1");
    expect(await dailyBudgetUsed("safety", DAY)).toBe(0);
  });

  it("says a store only counts once the deployment was built with it connected", async () => {
    vi.stubEnv("VERCEL", "1");
    const error = await reserveDailyBudget("analysis", DAY).catch((e) => e);
    expect(error.message).toMatch(/connect it to this project for the Production environment/);
    expect(error.message).toMatch(/redeploy/);
    expect(error.message).toMatch(/before it was built\./);
  });

  it("says when this deployment was built, so a store connected later is explained", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("BUILD_TIME", "2026-12-16T16:55:02.000Z");
    const error = await reserveDailyBudget("analysis", DAY).catch((e) => e);
    expect(error.message).toContain("before it was built (this one was built on Dec 16, 2026 at 16:55 UTC).");
  });

  it("leaves the build time out when it is unreadable", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("BUILD_TIME", "yesterday-ish");
    const error = await reserveDailyBudget("analysis", DAY).catch((e) => e);
    expect(error.message).toMatch(/before it was built\./);
    expect(error.message).not.toMatch(/this one was built/);
  });

  it("names a lone connection string as the problem", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("REDIS_URL", "rediss://default:pw@host.example.com:6379");
    const error = await reserveDailyBudget("analysis", DAY).catch((e) => e);
    expect(error.message).toMatch(/REDIS_URL is set, but not the store's REST address and token/);
    expect(error.message).toMatch(/Settings > Environment Variables and redeploy/);
    expect(error.message).not.toContain("host.example.com");
  });

  it("names what is wrong with the Redis settings when a store is half set up", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("KV_REST_API_URL", "https://half-set.upstash.io");
    const error = await reserveDailyBudget("analysis", DAY).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("not_configured");
    expect(error.message).toMatch(/KV_REST_API_URL is set but KV_REST_API_TOKEN is missing/);
    expect(error.message).toMatch(/Settings > Environment Variables/);
    expect(error.message).toContain("ALLOW_UNSAVED_RESULTS=1");
    // The usual advice would be wrong here: a store is already there.
    expect(error.message).not.toMatch(/Add Upstash Redis/);
    expect(error.message).not.toContain("half-set");
  });

  it("allows them on Vercel with the explicit override", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("ALLOW_UNSAVED_RESULTS", "1");
    await expect(reserveDailyBudget("safety", DAY)).resolves.toBeUndefined();
  });

  it("allows them off Vercel with an in-memory store (one long-lived process)", async () => {
    await expect(reserveDailyBudget("analysis", DAY)).resolves.toBeUndefined();
  });

  it("paidCallsBlockedReason depends on Vercel, persistence and the override", () => {
    const config = (isVercel: boolean, allowUnsavedResults = false) => ({ isVercel, allowUnsavedResults }) as never;
    expect(paidCallsBlockedReason(config(true), { persistent: false })).toMatch(/switched off/);
    expect(paidCallsBlockedReason(config(true), { persistent: true })).toBeNull();
    expect(paidCallsBlockedReason(config(true, true), { persistent: false })).toBeNull();
    expect(paidCallsBlockedReason(config(false), { persistent: false })).toBeNull();
  });
});

describe("the pause after repeated failures", () => {
  const MINUTE = 60_000;

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function fail(kind: BudgetKind, times: number, message = "answer was cut off", now: Date = DAY) {
    for (let i = 0; i < times; i++) await noteAiFailure(kind, new ApiError("ai_error", message), now);
  }

  it("waits for three failures in a row", async () => {
    expect(FAILURES_BEFORE_PAUSE).toBe(3);
    await fail("analysis", 2);
    await expect(reserveDailyBudget("analysis", DAY)).resolves.toBeUndefined();
    await expect(assertPaidCallsAllowed("analysis", DAY)).resolves.toBeUndefined();
    expect(await paidCallRefusalReason("analysis", DAY)).toBeNull();
  });

  it("pauses on the third failure and says so, with the number of attempts and the last failure", async () => {
    await fail("analysis", 2);
    await noteAiFailure("analysis", new ApiError("ai_error", "the model ran out of room"), DAY);

    const reserved = await reserveDailyBudget("analysis", DAY).catch((e) => e);
    expect(reserved).toBeInstanceOf(ApiError);
    expect(reserved.code).toBe("not_configured");
    expect(reserved.message).toMatch(/paused/);
    expect(reserved.message).toContain("3 attempts in a row");
    expect(reserved.message).toContain("the model ran out of room");

    const asserted = await assertPaidCallsAllowed("analysis", DAY).catch((e) => e);
    expect(asserted).toBeInstanceOf(ApiError);
    expect(asserted.code).toBe("not_configured");
    expect(asserted.message).toBe(reserved.message);

    expect(await paidCallRefusalReason("analysis", DAY)).toBe(reserved.message);
  });

  it("counts ai_error and ai_refused failures", async () => {
    await noteAiFailure("analysis", new ApiError("ai_error", "a"), DAY);
    await noteAiFailure("analysis", new ApiError("ai_refused", "b"), DAY);
    await noteAiFailure("analysis", new ApiError("ai_error", "c"), DAY);
    expect(await paidCallRefusalReason("analysis", DAY)).toMatch(/paused/);
  });

  it("counts a request the provider rejected", async () => {
    for (let i = 0; i < 3; i++) await noteAiFailure("analysis", new RequestRejectedError("rejected"), DAY);
    expect(await paidCallRefusalReason("analysis", DAY)).toMatch(/paused/);
  });

  it("does not count passing trouble, configuration problems or errors that are not ApiErrors", async () => {
    for (let i = 0; i < 2; i++) {
      await noteAiFailure("analysis", new ApiError("rate_limited", "slow down"), DAY);
      await noteAiFailure("analysis", new ApiError("upstream_error", "provider down"), DAY);
      await noteAiFailure("analysis", new ApiError("not_configured", "no key"), DAY);
      await noteAiFailure("analysis", new Error("plain"), DAY);
      await noteAiFailure("analysis", "a string", DAY);
    }
    expect(await paidCallRefusalReason("analysis", DAY)).toBeNull();
    // They also did not start a count: two real failures are still below the threshold.
    await fail("analysis", 2);
    expect(await paidCallRefusalReason("analysis", DAY)).toBeNull();
  });

  it("starts the count again after a success", async () => {
    await fail("analysis", 2);
    await noteAiSuccess("analysis");
    await fail("analysis", 2);
    expect(await paidCallRefusalReason("analysis", DAY)).toBeNull();
    await fail("analysis", 1);
    expect(await paidCallRefusalReason("analysis", DAY)).toMatch(/paused/);
  });

  it("keeps the kinds separate", async () => {
    await fail("analysis", 3);
    expect(await paidCallRefusalReason("analysis", DAY)).toMatch(/paused/);
    expect(await paidCallRefusalReason("safety", DAY)).toBeNull();
    await expect(reserveDailyBudget("safety", DAY)).resolves.toBeUndefined();
  });

  it("names the paused activity", async () => {
    await fail("safety", 3);
    expect(await paidCallRefusalReason("safety", DAY)).toMatch(/^Area safety research is paused/);
    await fail("analysis", 3);
    expect(await paidCallRefusalReason("analysis", DAY)).toMatch(/^Property analysis is paused/);
  });

  it("lasts about ten minutes and counts the minutes down", async () => {
    await fail("analysis", 3);
    expect(await paidCallRefusalReason("analysis", DAY)).toContain("about 10 more minutes");
    expect(await paidCallRefusalReason("analysis", new Date(DAY.getTime() + 5 * MINUTE))).toContain("about 5 more minutes");
    const nearEnd = await paidCallRefusalReason("analysis", new Date(DAY.getTime() + 9.5 * MINUTE));
    expect(nearEnd).toContain("about 1 more minute");
    expect(nearEnd).not.toContain("minutes");
  });

  it("ends by itself, and the count starts from zero afterwards", async () => {
    await fail("analysis", 3);
    const after = new Date(DAY.getTime() + 10 * MINUTE + 1);
    expect(await paidCallRefusalReason("analysis", after)).toBeNull();
    await expect(assertPaidCallsAllowed("analysis", after)).resolves.toBeUndefined();
    await expect(reserveDailyBudget("analysis", after)).resolves.toBeUndefined();
    // Two more failures are not enough to pause again.
    await fail("analysis", 2, "again", after);
    expect(await paidCallRefusalReason("analysis", after)).toBeNull();
    await fail("analysis", 1, "again", after);
    expect(await paidCallRefusalReason("analysis", after)).toMatch(/paused/);
  });

  it("checks the pause before counting, so a refused reservation uses nothing", async () => {
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "5");
    await reserveDailyBudget("analysis", DAY);
    await fail("analysis", 3);
    await expect(reserveDailyBudget("analysis", DAY)).rejects.toBeInstanceOf(ApiError);
    expect(await dailyBudgetUsed("analysis", DAY)).toBe(1);
  });

  it("never throws, even when the counter cannot be updated", async () => {
    class NoCounterBackend extends MemoryBackend implements StoreBackend {
      override readonly kind = "memory" as const;
      override async increment(): Promise<number> {
        throw new Error("ECONNREFUSED");
      }
    }
    setStoreForTests(new Store(new NoCounterBackend()));
    await expect(noteAiFailure("analysis", new ApiError("ai_error", "x"), DAY)).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalled();
  });
});

describe("assertBudgetLeft and paidCallRefusalReason", () => {
  it("passes when there is room and counts nothing", async () => {
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "2");
    await expect(assertBudgetLeft("analysis", DAY)).resolves.toBeUndefined();
    await expect(assertBudgetLeft("analysis", DAY)).resolves.toBeUndefined();
    expect(await dailyBudgetUsed("analysis", DAY)).toBe(0);
    expect(await paidCallRefusalReason("analysis", DAY)).toBeNull();
  });

  it("refuses with the daily limit message once the ceiling is used up, without counting anything", async () => {
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    await reserveDailyBudget("analysis", DAY);
    const error = await assertBudgetLeft("analysis", DAY).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("not_configured");
    expect(error.message).toMatch(/Today's limit of 1 property analyses has been reached/);
    expect(error.message).toContain("MAX_ANALYSES_PER_DAY");
    expect(await dailyBudgetUsed("analysis", DAY)).toBe(1);
    expect(await paidCallRefusalReason("analysis", DAY)).toBe(error.message);
  });

  it("assertPaidCallsAllowed ignores the day's ceiling", async () => {
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    await reserveDailyBudget("analysis", DAY);
    await expect(assertPaidCallsAllowed("analysis", DAY)).resolves.toBeUndefined();
  });

  it("is refused while paused even when there is room", async () => {
    for (let i = 0; i < 3; i++) await noteAiFailure("safety", new ApiError("ai_error", "x"), DAY);
    await expect(assertBudgetLeft("safety", DAY)).rejects.toMatchObject({ code: "not_configured", message: expect.stringMatching(/paused/) });
  });
});

describe("when a refusal lifts by itself", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const MINUTE = 60_000;
  const pause = async () => {
    for (let i = 0; i < 3; i++) await noteAiFailure("analysis", new ApiError("ai_error", "x"), DAY);
  };

  it("a pause says how many seconds are left, on every way of asking", async () => {
    await pause();
    const later = new Date(DAY.getTime() + 4 * MINUTE);
    expect(await paidCallRefusal("analysis", DAY)).toMatchObject({ retryAfterSeconds: 600 });
    expect(await paidCallRefusal("analysis", later)).toMatchObject({ retryAfterSeconds: 360 });
    for (const ask of [assertPaidCallsAllowed, assertBudgetLeft, reserveDailyBudget]) {
      const error = await ask("analysis", later).catch((e) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect(error.code).toBe("not_configured");
      expect(error.retryAfterSeconds).toBe(360);
    }
  });

  it("a used-up daily allowance says how long until midnight UTC", async () => {
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    await reserveDailyBudget("analysis", DAY);
    // DAY is 10:00 UTC: fourteen hours to go.
    expect(await paidCallRefusal("analysis", DAY)).toMatchObject({ retryAfterSeconds: 14 * 3600 });
    const refused = await reserveDailyBudget("analysis", DAY).catch((e) => e);
    expect(refused.retryAfterSeconds).toBe(14 * 3600);
    const asked = await assertBudgetLeft("analysis", DAY).catch((e) => e);
    expect(asked.retryAfterSeconds).toBe(14 * 3600);
    const lastSecond = new Date("2026-03-10T23:59:59.500Z");
    expect((await paidCallRefusal("analysis", lastSecond))?.retryAfterSeconds).toBe(1);
  });

  it("a deployment with nowhere to save results gives no time: it needs fixing", async () => {
    vi.stubEnv("VERCEL", "1");
    const refusal = await paidCallRefusal("analysis", DAY);
    expect(refusal?.reason).toMatch(/switched off/);
    expect(refusal).not.toHaveProperty("retryAfterSeconds");
    const error = await assertBudgetLeft("analysis", DAY).catch((e) => e);
    expect(error.retryAfterSeconds).toBeUndefined();
  });

  it("is null when nothing is refused, and the reason alone matches", async () => {
    expect(await paidCallRefusal("analysis", DAY)).toBeNull();
    await pause();
    expect(await paidCallRefusalReason("analysis", DAY)).toBe((await paidCallRefusal("analysis", DAY))?.reason);
  });
});
