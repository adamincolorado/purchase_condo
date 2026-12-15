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
  vi.unstubAllEnvs();
  setStoreForTests(undefined);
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

  it.each(["unavailable", "sample"] as const)("does not trust a cached entry whose method is %s", async (method) => {
    await store.set(keys.safety(area.key), unsigned({ method, score: 12 }));
    const result = await assessArea(area);
    expect(result.cached).toBe(false);
    expect(research).toHaveBeenCalledTimes(1);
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
    expect(research).toHaveBeenCalledWith(area);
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

  it("propagates a research failure, caches nothing and keeps the reservation", async () => {
    research.mockRejectedValueOnce(new ApiError("ai_refused", "no"));
    await expect(assessArea(area)).rejects.toMatchObject({ code: "ai_refused" });
    expect(await store.get(keys.safety(area.key))).toBeNull();
    expect(await dailyBudgetUsed("safety")).toBe(1);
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

  // src/lib/safety/index.ts: the unscored TTL is a fixed 30 days, so with SAFETY_CACHE_DAYS below 30 an area that could
  // not be scored is cached LONGER than a scored one, contradicting "retried sooner than scored ones".
  it.fails("never caches an unscored assessment longer than a scored one, whatever SAFETY_CACHE_DAYS is", async () => {
    vi.stubEnv("SAFETY_CACHE_DAYS", "7");
    const setSpy = vi.spyOn(store, "set");
    await assessArea(makeAreaRef({ key: "oh|lake|scored" }));
    research.mockImplementation(async () => unsigned({ score: null, grade: null }));
    await assessArea(makeAreaRef({ key: "oh|lake|unscored" }));
    const ttl = (key: string) => setSpy.mock.calls.find(([k]) => k === keys.safety(key))![2] as number;
    expect(ttl("oh|lake|unscored")).toBeLessThanOrEqual(ttl("oh|lake|scored"));
  });
});
