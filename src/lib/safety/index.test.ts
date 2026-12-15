import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/server";
import { dailyBudgetUsed } from "../budget";
import { SAMPLE_AREAS } from "../sample/areas";
import { MemoryBackend } from "../store/memory";
import { keys, setStoreForTests, Store, TTL } from "../store";
import { clearAppEnv, makeAreaRef, makeAssessment } from "../testing/factories";
import type { Unsigned } from "../modules";
import type { SafetyAssessment } from "../types";
import { assessArea } from "./index";
import { researchAreaSafety } from "./research";

vi.mock("./research", () => ({ researchAreaSafety: vi.fn() }));

const research = vi.mocked(researchAreaSafety);
const area = makeAreaRef();

function unsigned(overrides: Partial<SafetyAssessment> = {}): Unsigned<SafetyAssessment> {
  const { sig: _sig, ...rest } = makeAssessment({ method: "ai_web_research", model: "m", ...overrides });
  void _sig;
  return rest;
}

let store: Store;

beforeEach(() => {
  clearAppEnv();
  vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
  store = new Store(new MemoryBackend());
  setStoreForTests(store);
  research.mockReset();
  research.mockImplementation(async () => unsigned());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  setStoreForTests(undefined);
  vi.restoreAllMocks();
});

describe("assessArea: demo areas", () => {
  it("returns an invented sample assessment without touching the cache, budget or model", async () => {
    const getSpy = vi.spyOn(store, "get");
    const setSpy = vi.spyOn(store, "set");
    const demo = SAMPLE_AREAS.mapleRidge;
    const { assessment, cached } = await assessArea(demo);
    expect(cached).toBe(false);
    expect(assessment.method).toBe("sample");
    expect(assessment.areaKey).toBe(demo.key);
    expect(research).not.toHaveBeenCalled();
    expect(getSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();
    expect(await dailyBudgetUsed("safety")).toBe(0);
  });

  it("ignores a cached entry for a demo key, with or without refresh", async () => {
    const demo = SAMPLE_AREAS.oldDepot;
    await store.set(keys.safety(demo.key), unsigned({ areaKey: demo.key, area: demo, score: 99 }));
    for (const refresh of [false, true]) {
      const { assessment, cached } = await assessArea(demo, { refresh });
      expect(cached).toBe(false);
      expect(assessment.method).toBe("sample");
      expect(assessment.score).not.toBe(99);
    }
  });

  it("works with no AI key too", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const { assessment } = await assessArea(SAMPLE_AREAS.harborview);
    expect(assessment.method).toBe("sample");
  });
});

describe("assessArea: cache", () => {
  it("returns a cached ai_web_research assessment without researching or reserving budget", async () => {
    const stored = unsigned({ score: 61 });
    await store.set(keys.safety(area.key), stored);
    const result = await assessArea(area);
    expect(result.cached).toBe(true);
    expect(result.assessment).toEqual(stored);
    expect(research).not.toHaveBeenCalled();
    expect(await dailyBudgetUsed("safety")).toBe(0);
  });

  it("returns a cache hit even when no AI key is configured", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    await store.set(keys.safety(area.key), unsigned({ score: 61 }));
    expect((await assessArea(area)).cached).toBe(true);
  });

  it("does not trust a cached entry whose method is sample (demo figures never stand in for a real area)", async () => {
    await store.set(keys.safety(area.key), unsigned({ method: "sample", score: 12 }));
    const result = await assessArea(area);
    expect(result.cached).toBe(false);
    expect(research).toHaveBeenCalledTimes(1);
  });

  it("returns a remembered failed attempt (method unavailable) instead of paying for the research again", async () => {
    const failed = unsigned({ method: "unavailable", score: null, grade: null, model: null, summary: "did not finish" });
    await store.set(keys.safety(area.key), failed);
    const result = await assessArea(area);
    expect(result.cached).toBe(true);
    expect(result.assessment).toEqual(failed);
    expect(research).not.toHaveBeenCalled();
    expect(await dailyBudgetUsed("safety")).toBe(0);
  });

  it("does not trust a cached entry for a different area key", async () => {
    await store.set(keys.safety(area.key), unsigned({ areaKey: "oh|lake|somewhere-else" }));
    expect((await assessArea(area)).cached).toBe(false);
    expect(research).toHaveBeenCalledTimes(1);
  });

  it("refresh skips the cache and researches again", async () => {
    await store.set(keys.safety(area.key), unsigned({ score: 61 }));
    research.mockImplementation(async () => unsigned({ score: 33 }));
    const result = await assessArea(area, { refresh: true });
    expect(result.cached).toBe(false);
    expect(result.assessment.score).toBe(33);
    // The fresh result replaces the cached one.
    expect((await assessArea(area)).assessment.score).toBe(33);
  });

  it("refresh replaces the assessment the caller has; if that one is already replaced, the newer one is returned unpaid", async () => {
    const original = unsigned({ score: 61, assessedAt: "2026-03-01T10:00:00.000Z" });
    await store.set(keys.safety(area.key), original);
    research.mockImplementation(async () => unsigned({ score: 33, assessedAt: "2026-03-02T10:00:00.000Z" }));

    // "Replace the one from March 1": it is the stored one, so the research runs.
    const replaced = await assessArea(area, { refresh: true, replaces: original.assessedAt });
    expect(replaced.cached).toBe(false);
    expect(replaced.assessment.score).toBe(33);
    expect(research).toHaveBeenCalledTimes(1);

    // The same request again (a retry, or another tab still showing March 1): the stored one is newer, so no second research.
    const retried = await assessArea(area, { refresh: true, replaces: original.assessedAt });
    expect(retried.cached).toBe(true);
    expect(retried.assessment.assessedAt).toBe("2026-03-02T10:00:00.000Z");
    expect(research).toHaveBeenCalledTimes(1);
    expect(await dailyBudgetUsed("safety")).toBe(1);
  });

  it("refresh with nothing stored researches, whatever the caller says it has", async () => {
    const result = await assessArea(area, { refresh: true, replaces: "2026-03-01T10:00:00.000Z" });
    expect(result.cached).toBe(false);
    expect(research).toHaveBeenCalledTimes(1);
  });

  it("stores a researched assessment so the second call is a cache hit", async () => {
    expect((await assessArea(area)).cached).toBe(false);
    expect((await assessArea(area)).cached).toBe(true);
    expect(research).toHaveBeenCalledTimes(1);
  });

  it("treats a corrupt cache entry as a miss", async () => {
    await store.set(keys.safety(area.key), "not an assessment");
    expect((await assessArea(area)).cached).toBe(false);
  });
});

describe("assessArea: no AI key", () => {
  beforeEach(() => vi.stubEnv("ANTHROPIC_API_KEY", ""));

  it("returns an unavailable assessment instead of throwing", async () => {
    const result = await assessArea(area);
    expect(result.cached).toBe(false);
    expect(result.assessment).toMatchObject({
      areaKey: area.key,
      area,
      score: null,
      grade: null,
      method: "unavailable",
      model: null,
      confidence: "low",
    });
    expect(result.assessment.summary).toMatch(/no AI key/i);
    expect(result.assessment.summary).toMatch(/not blocked/i);
  });

  it("neither researches, reserves budget nor caches", async () => {
    const setSpy = vi.spyOn(store, "set");
    await assessArea(area);
    expect(research).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();
    expect(await dailyBudgetUsed("safety")).toBe(0);
  });
});

describe("assessArea: research", () => {
  it("reserves the daily budget before the research starts", async () => {
    let usedWhenResearchStarted = -1;
    research.mockImplementation(async () => {
      usedWhenResearchStarted = await dailyBudgetUsed("safety");
      return unsigned();
    });
    await assessArea(area);
    expect(usedWhenResearchStarted).toBe(1);
    expect(research).toHaveBeenCalledWith(area, { deadlineAt: expect.any(Number) });
  });

  it("gives the research the caller's deadline, less a margin for saving and answering", async () => {
    const deadlineAt = Date.now() + 200_000;
    await assessArea(area, { deadlineAt });
    expect(research).toHaveBeenCalledWith(area, { deadlineAt: deadlineAt - 10_000 });
  });

  it("does not start (or pay for) research that cannot finish before the deadline", async () => {
    const error = await assessArea(area, { deadlineAt: Date.now() + 60_000 }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("rate_limited");
    expect(research).not.toHaveBeenCalled();
    expect(await dailyBudgetUsed("safety")).toBe(0);
  });

  it("runs the research once when two requests for the same area arrive together", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    research.mockImplementation(async () => {
      await gate;
      return unsigned({ score: 70 });
    });
    const both = Promise.all([assessArea(area), assessArea(area)]);
    await vi.waitFor(() => expect(research).toHaveBeenCalledTimes(1));
    release();
    const [a, b] = await both;
    expect(a.assessment.score).toBe(70);
    expect(b.assessment.score).toBe(70);
    expect(research).toHaveBeenCalledTimes(1);
    expect(await dailyBudgetUsed("safety")).toBe(1);
  });

  it("waits for another server instance that is already researching the area and returns its result", async () => {
    vi.useFakeTimers();
    // Another instance holds the lock and stores its result a little later.
    expect(await store.acquire(keys.lock(`safety:${area.key}`), 300)).toBe(true);
    const theirs = unsigned({ score: 58 });
    const pending = assessArea(area, { deadlineAt: Date.now() + 250_000 });
    await vi.advanceTimersByTimeAsync(4_000);
    await store.set(keys.safety(area.key), theirs);
    await vi.advanceTimersByTimeAsync(4_000);
    const result = await pending;
    expect(result.cached).toBe(true);
    expect(result.assessment).toEqual(theirs);
    expect(research).not.toHaveBeenCalled();
    expect(await dailyBudgetUsed("safety")).toBe(0);
  });

  it("asks the browser to come back when the other instance is still busy near the deadline", async () => {
    vi.useFakeTimers();
    expect(await store.acquire(keys.lock(`safety:${area.key}`), 300)).toBe(true);
    const pending = assessArea(area, { deadlineAt: Date.now() + 40_000 }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(40_000);
    const error = await pending;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("rate_limited");
    expect(error.retryAfterSeconds).toBeGreaterThan(0);
    expect(research).not.toHaveBeenCalled();
  });

  it("refuses with not_configured, without researching, once the day's budget is spent", async () => {
    vi.stubEnv("MAX_SAFETY_RESEARCH_PER_DAY", "1");
    await assessArea(makeAreaRef({ key: "oh|lake|a" }));
    const error = await assessArea(makeAreaRef({ key: "oh|lake|b" })).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("not_configured");
    expect(research).toHaveBeenCalledTimes(1);
  });

  it("does not spend budget on a cache hit", async () => {
    vi.stubEnv("MAX_SAFETY_RESEARCH_PER_DAY", "1");
    await assessArea(area);
    await assessArea(area);
    await assessArea(area);
    expect(await dailyBudgetUsed("safety")).toBe(1);
  });

  it.each(["upstream_error", "rate_limited", "not_configured"] as const)(
    "propagates a passing failure (%s), caches nothing and keeps the reservation",
    async (code) => {
      research.mockRejectedValueOnce(new ApiError(code, "try later"));
      await expect(assessArea(area)).rejects.toMatchObject({ code });
      expect(await store.get(keys.safety(area.key))).toBeNull();
      expect(await dailyBudgetUsed("safety")).toBe(1);
      // The lock is released, so the next request can try again.
      expect((await assessArea(area)).assessment.method).toBe("ai_web_research");
    },
  );

  it.each(["ai_error", "ai_refused"] as const)(
    "remembers research that was paid for but produced nothing (%s) as an unscored assessment",
    async (code) => {
      const setSpy = vi.spyOn(store, "set");
      research.mockRejectedValueOnce(new ApiError(code, "The model ran out of time."));
      const first = await assessArea(area);
      expect(first.cached).toBe(false);
      expect(first.assessment).toMatchObject({ areaKey: area.key, method: "unavailable", score: null, grade: null, model: null });
      expect(first.assessment.summary).toContain("The model ran out of time.");
      expect(first.assessment.summary).toMatch(/Research again/);
      expect(first.assessment.summary).toMatch(/not blocked/i);
      // Kept for six hours, far shorter than a real assessment.
      const call = setSpy.mock.calls.find(([key]) => key === keys.safety(area.key))!;
      expect(call[2]).toBe(6 * 3600);

      // The next search does not pay for the same failure again...
      const second = await assessArea(area);
      expect(second.cached).toBe(true);
      expect(second.assessment).toEqual(first.assessment);
      expect(research).toHaveBeenCalledTimes(1);
      expect(await dailyBudgetUsed("safety")).toBe(1);

      // ...but "Research again" does try, and a good result replaces the remembered failure.
      const third = await assessArea(area, { refresh: true, replaces: first.assessment.assessedAt });
      expect(third.cached).toBe(false);
      expect(third.assessment.method).toBe("ai_web_research");
      expect(research).toHaveBeenCalledTimes(2);
      expect((await assessArea(area)).assessment.method).toBe("ai_web_research");
    },
  );

  it("does not swallow an unexpected error", async () => {
    research.mockRejectedValueOnce(new TypeError("boom"));
    await expect(assessArea(area)).rejects.toThrow("boom");
    expect(await store.get(keys.safety(area.key))).toBeNull();
  });

  it("caches a scored assessment for the configured number of days", async () => {
    vi.stubEnv("SAFETY_CACHE_DAYS", "100");
    const setSpy = vi.spyOn(store, "set");
    await assessArea(area);
    const call = setSpy.mock.calls.find(([key]) => key === keys.safety(area.key))!;
    expect(call[2]).toBe(100 * TTL.day);
  });

  it("caches an unscored assessment for a shorter time than a scored one (default settings)", async () => {
    const setSpy = vi.spyOn(store, "set");
    await assessArea(makeAreaRef({ key: "oh|lake|scored" }));
    research.mockImplementation(async () => unsigned({ score: null, grade: null }));
    await assessArea(makeAreaRef({ key: "oh|lake|unscored" }));
    const ttl = (key: string) => setSpy.mock.calls.find(([k]) => k === keys.safety(key))![2] as number;
    expect(ttl("oh|lake|unscored")).toBeLessThan(ttl("oh|lake|scored"));
    expect(ttl("oh|lake|unscored")).toBeGreaterThan(0);
  });

  it("never caches an unscored assessment longer than a scored one, whatever SAFETY_CACHE_DAYS is", async () => {
    vi.stubEnv("SAFETY_CACHE_DAYS", "7");
    const setSpy = vi.spyOn(store, "set");
    await assessArea(makeAreaRef({ key: "oh|lake|scored" }));
    research.mockImplementation(async () => unsigned({ score: null, grade: null }));
    await assessArea(makeAreaRef({ key: "oh|lake|unscored" }));
    const ttl = (key: string) => setSpy.mock.calls.find(([k]) => k === keys.safety(key))![2] as number;
    expect(ttl("oh|lake|unscored")).toBeLessThanOrEqual(ttl("oh|lake|scored"));
  });
});

describe("assessArea: a deployment with nowhere to save results", () => {
  beforeEach(() => vi.stubEnv("VERCEL", "1"));

  it("does not research on Vercel without Redis: the area is unscored and the reason says what to do", async () => {
    const setSpy = vi.spyOn(store, "set");
    const result = await assessArea(area);
    expect(result.cached).toBe(false);
    expect(result.assessment.method).toBe("unavailable");
    expect(result.assessment.summary).toMatch(/Upstash Redis/);
    expect(result.assessment.summary).toMatch(/not blocked/i);
    expect(research).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();
    expect(await dailyBudgetUsed("safety")).toBe(0);
  });

  it("researches when the owner has explicitly accepted unsaved results", async () => {
    vi.stubEnv("ALLOW_UNSAVED_RESULTS", "1");
    const result = await assessArea(area);
    expect(result.assessment.method).toBe("ai_web_research");
    expect(research).toHaveBeenCalledTimes(1);
  });

  it("still serves the demo areas", async () => {
    expect((await assessArea(SAMPLE_AREAS.harborview)).assessment.method).toBe("sample");
  });
});
