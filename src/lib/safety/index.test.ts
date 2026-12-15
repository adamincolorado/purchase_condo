import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/server";
import { RequestRejectedError } from "../ai/client";
import { dailyBudgetUsed, noteAiFailure } from "../budget";
import { SAMPLE_AREAS } from "../sample/areas";
import { MemoryBackend } from "../store/memory";
import { keys, setStoreForTests, Store, TTL } from "../store";
import { clearAppEnv, makeAreaRef, makeAssessment } from "../testing/factories";
import type { Unsigned } from "../modules";
import type { SafetyAssessment } from "../types";
import { assessArea } from "./index";
import { researchAreaSafety, SAFETY_PROMPT_VERSION, type ResearchMemo } from "./research";

// Only the model calls are faked; the check on saved findings is the real one.
vi.mock("./research", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./research")>()),
  researchAreaSafety: vi.fn(),
}));

const research = vi.mocked(researchAreaSafety);
const area = makeAreaRef();

function unsigned(overrides: Partial<SafetyAssessment> = {}): Unsigned<SafetyAssessment> {
  const { sig: _sig, ...rest } = makeAssessment({ method: "ai_web_research", model: "m", ...overrides });
  void _sig;
  return rest;
}

/** Findings from an earlier attempt, as the research step stores them. */
function memoFor(forArea = area, overrides: Partial<ResearchMemo> = {}): ResearchMemo {
  return {
    areaKey: forArea.key,
    promptVersion: SAFETY_PROMPT_VERSION,
    memo: "Violent crime 150 per 100k (2024).",
    sources: [{ title: "FBI CDE", url: "https://fbi.example/cde" }],
    sourcesUnverified: false,
    model: "claude-test",
    usage: { inputTokens: 1_000, outputTokens: 300, webSearches: 2 },
    researchedAt: "2026-03-09T08:00:00.000Z",
    ...overrides,
  };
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
    expect(research).toHaveBeenCalledWith(area, {
      deadlineAt: expect.any(Number),
      savedMemo: null,
      saveMemo: expect.any(Function),
    });
  });

  it("gives the research the caller's deadline, less a margin for saving and answering", async () => {
    const deadlineAt = Date.now() + 200_000;
    await assessArea(area, { deadlineAt });
    expect(research).toHaveBeenCalledWith(area, expect.objectContaining({ deadlineAt: deadlineAt - 10_000 }));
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

describe("assessArea: saved research findings", () => {
  const memoKey = keys.safetyMemo(area.key);

  it("hands saved findings to the research and does not count another run", async () => {
    const saved = memoFor();
    await store.set(memoKey, saved);
    const before = await dailyBudgetUsed("safety");
    const result = await assessArea(area);
    expect(research).toHaveBeenCalledTimes(1);
    expect(research).toHaveBeenCalledWith(area, expect.objectContaining({ savedMemo: saved }));
    expect(await dailyBudgetUsed("safety")).toBe(before);
    expect(result.assessment.method).toBe("ai_web_research");
  });

  it("ignores stored findings that are for another prompt version or another area", async () => {
    await store.set(memoKey, memoFor(area, { promptVersion: "safety-v0" }));
    await assessArea(area);
    expect(research).toHaveBeenLastCalledWith(area, expect.objectContaining({ savedMemo: null }));
    expect(await dailyBudgetUsed("safety")).toBe(1);
  });

  it("needs only 45 seconds when findings are saved, where research needs 100", async () => {
    const deadlineAt = Date.now() + 60_000;
    const refused = await assessArea(area, { deadlineAt }).catch((e) => e);
    expect(refused).toMatchObject({ code: "rate_limited" });
    expect(research).not.toHaveBeenCalled();

    await store.set(memoKey, memoFor());
    const result = await assessArea(area, { deadlineAt });
    expect(result.assessment.method).toBe("ai_web_research");
    expect(research).toHaveBeenCalledTimes(1);
  });

  it("still refuses saved findings when even 45 seconds are not left", async () => {
    await store.set(memoKey, memoFor());
    const error = await assessArea(area, { deadlineAt: Date.now() + 40_000 }).catch((e) => e);
    expect(error).toMatchObject({ code: "rate_limited" });
    expect(research).not.toHaveBeenCalled();
    // Refusing costs nothing and leaves the findings for an attempt with more time.
    expect(await store.get(memoKey)).not.toBeNull();
  });

  it("gives the research a saveMemo that stores the findings under the area's memo key and resolves true", async () => {
    const found = memoFor(area, { memo: "Fresh findings." });
    let resolved: boolean | undefined;
    let storedWhileResearching: unknown = null;
    research.mockImplementation(async (_area, deps) => {
      resolved = await deps?.saveMemo?.(found);
      storedWhileResearching = await store.get(memoKey);
      return unsigned();
    });
    await assessArea(area);
    expect(resolved).toBe(true);
    expect(storedWhileResearching).toEqual(found);
  });

  it("deletes the findings once the assessment is stored", async () => {
    research.mockImplementation(async (_area, deps) => {
      await deps?.saveMemo?.(memoFor());
      return unsigned();
    });
    await assessArea(area);
    expect(await store.get(keys.safety(area.key))).not.toBeNull();
    expect(await store.get(memoKey)).toBeNull();
  });

  it("deletes saved findings that were used successfully", async () => {
    await store.set(memoKey, memoFor());
    await assessArea(area);
    expect(await store.get(memoKey)).toBeNull();
  });

  it("keeps the findings when the assessment itself could not be saved", async () => {
    const realSet = store.set.bind(store);
    vi.spyOn(store, "set").mockImplementation(async (key, value, ttl) =>
      key === keys.safety(area.key) ? false : realSet(key, value, ttl),
    );
    research.mockImplementation(async (_area, deps) => {
      await deps?.saveMemo?.(memoFor());
      return unsigned();
    });
    const result = await assessArea(area);
    expect(result.assessment.method).toBe("ai_web_research");
    expect(await store.get(keys.safety(area.key))).toBeNull();
    expect(await store.get(memoKey)).toEqual(memoFor());
  });

  it.each(["rate_limited", "upstream_error"] as const)(
    "keeps the findings and remembers nothing after passing trouble (%s)",
    async (code) => {
      await store.set(memoKey, memoFor());
      research.mockRejectedValueOnce(new ApiError(code, "try later"));
      await expect(assessArea(area)).rejects.toMatchObject({ code });
      expect(await store.get(memoKey)).toEqual(memoFor());
      expect(await store.get(keys.safety(area.key))).toBeNull();
    },
  );

  it.each(["ai_error", "ai_refused"] as const)("deletes the findings after a paid failure (%s) and remembers it as unavailable", async (code) => {
    await store.set(memoKey, memoFor());
    research.mockRejectedValueOnce(new ApiError(code, "The model ran out of room."));
    const result = await assessArea(area);
    expect(result.assessment.method).toBe("unavailable");
    expect(await store.get(memoKey)).toBeNull();
  });
});

describe("assessArea: a fresh look and saved findings", () => {
  const memoKey = keys.safetyMemo(area.key);
  const shown = "2026-03-09T08:00:00.000Z";

  it("never reuses the findings behind the assessment it replaces: it researches anew and counts the run", async () => {
    // They can linger when the store hiccuped while tidying up after that assessment.
    await store.set(keys.safety(area.key), unsigned({ score: 61, assessedAt: shown }));
    for (const researchedAt of [shown, "2026-03-09T07:59:00.000Z"]) {
      research.mockClear();
      await store.set(keys.safety(area.key), unsigned({ score: 61, assessedAt: shown }));
      await store.set(memoKey, memoFor(area, { researchedAt }));
      const before = await dailyBudgetUsed("safety");
      await assessArea(area, { refresh: true, replaces: shown });
      expect(research).toHaveBeenCalledWith(area, expect.objectContaining({ savedMemo: null }));
      expect(await dailyBudgetUsed("safety")).toBe(before + 1);
    }
  });

  it("does the same when the caller does not say which assessment it has", async () => {
    await store.set(keys.safety(area.key), unsigned({ score: 61, assessedAt: shown }));
    await store.set(memoKey, memoFor(area, { researchedAt: shown }));
    await assessArea(area, { refresh: true });
    expect(research).toHaveBeenCalledWith(area, expect.objectContaining({ savedMemo: null }));
  });

  it("reuses findings gathered since: an earlier fresh look that only failed at the last step", async () => {
    await store.set(keys.safety(area.key), unsigned({ score: 61, assessedAt: shown }));
    const newer = memoFor(area, { researchedAt: "2026-03-09T08:05:00.000Z" });
    await store.set(memoKey, newer);
    const before = await dailyBudgetUsed("safety");
    await assessArea(area, { refresh: true, replaces: shown });
    expect(research).toHaveBeenCalledWith(area, expect.objectContaining({ savedMemo: newer }));
    expect(await dailyBudgetUsed("safety")).toBe(before);
  });

  it("keeps the findings and the earlier assessment when the last step hits passing trouble", async () => {
    const good = unsigned({ score: 61, assessedAt: shown });
    await store.set(keys.safety(area.key), good);
    const found = memoFor(area, { researchedAt: "2026-03-09T08:05:00.000Z" });
    research.mockImplementationOnce(async (_area, deps) => {
      await deps?.saveMemo?.(found);
      throw new ApiError("upstream_error", "The AI provider had trouble. The research itself is saved.");
    });
    await expect(assessArea(area, { refresh: true, replaces: shown })).rejects.toMatchObject({ code: "upstream_error" });
    expect(await store.get(memoKey)).toEqual(found);
    expect(await store.get(keys.safety(area.key))).toEqual(good);
    // The retry finishes from the saved findings without another research run.
    const before = await dailyBudgetUsed("safety");
    const result = await assessArea(area, { refresh: true, replaces: shown });
    expect(research).toHaveBeenLastCalledWith(area, expect.objectContaining({ savedMemo: found }));
    expect(await dailyBudgetUsed("safety")).toBe(before);
    expect(result.cached).toBe(false);
    expect(await store.get(memoKey)).toBeNull();
  });
});

describe("assessArea: a failed fresh look", () => {
  it("keeps the good assessment and reports the failure next to it", async () => {
    const good = unsigned({ score: 61, assessedAt: "2026-03-01T10:00:00.000Z" });
    await store.set(keys.safety(area.key), good);
    research.mockRejectedValueOnce(new ApiError("ai_error", "ran out of room"));
    const error = await assessArea(area, { refresh: true }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("ai_error");
    expect(error.message).toMatch(/ran out of room/);
    expect(error.message.endsWith(`The earlier assessment of ${area.name} was kept.`)).toBe(true);
    expect(await store.get(keys.safety(area.key))).toEqual(good);
    expect((await assessArea(area)).assessment.score).toBe(61);
  });

  it("keeps the code for a refusal too", async () => {
    await store.set(keys.safety(area.key), unsigned({ score: 61 }));
    research.mockRejectedValueOnce(new ApiError("ai_refused", "declined"));
    await expect(assessArea(area, { refresh: true })).rejects.toMatchObject({ code: "ai_refused" });
  });

  it("remembers the failure as before when the stored assessment was itself an unavailable one", async () => {
    const earlier = unsigned({ method: "unavailable", score: null, grade: null, model: null, assessedAt: "2026-03-01T10:00:00.000Z" });
    await store.set(keys.safety(area.key), earlier);
    research.mockRejectedValueOnce(new ApiError("ai_error", "ran out of room"));
    const result = await assessArea(area, { refresh: true });
    expect(result.cached).toBe(false);
    expect(result.assessment.method).toBe("unavailable");
    expect(result.assessment.summary).toMatch(/ran out of room/);
    expect(result.assessment.assessedAt).not.toBe(earlier.assessedAt);
    expect(await store.get(keys.safety(area.key))).toEqual(result.assessment);
  });
});

describe("assessArea: a request the provider rejected", () => {
  it("propagates and is not remembered as an unavailable assessment", async () => {
    research.mockRejectedValueOnce(new RequestRejectedError("The provider rejected the request."));
    const error = await assessArea(area).catch((e) => e);
    expect(error).toBeInstanceOf(RequestRejectedError);
    expect(await store.get(keys.safety(area.key))).toBeNull();
  });

  it("keeps the saved findings, since nothing was generated", async () => {
    await store.set(keys.safetyMemo(area.key), memoFor());
    research.mockRejectedValueOnce(new RequestRejectedError("The provider rejected the request."));
    await expect(assessArea(area)).rejects.toBeInstanceOf(RequestRejectedError);
    expect(await store.get(keys.safetyMemo(area.key))).toEqual(memoFor());
  });
});

describe("assessArea: the pause after repeated failures", () => {
  const areaNamed = (name: string) => makeAreaRef({ key: `oh|lake|${name}`, name: `${name} (city)` });
  const fail = () => research.mockRejectedValueOnce(new ApiError("ai_error", "The model ran out of room."));

  it("pauses research after three paid failures in a row", async () => {
    for (const name of ["a", "b", "c"]) {
      fail();
      expect((await assessArea(areaNamed(name))).assessment.method).toBe("unavailable");
    }
    expect(research).toHaveBeenCalledTimes(3);
    const error = await assessArea(areaNamed("d")).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("not_configured");
    expect(error.message).toMatch(/paused/);
    expect(research).toHaveBeenCalledTimes(3);
  });

  it("counts refusals and (for a kept assessment) the failed fresh look as well", async () => {
    research.mockRejectedValueOnce(new ApiError("ai_refused", "declined"));
    await assessArea(areaNamed("a"));
    await store.set(keys.safety(areaNamed("b").key), unsigned({ areaKey: areaNamed("b").key, area: areaNamed("b") }));
    fail();
    await assessArea(areaNamed("b"), { refresh: true }).catch(() => {});
    fail();
    await assessArea(areaNamed("c"));
    await expect(assessArea(areaNamed("d"))).rejects.toMatchObject({ code: "not_configured" });
  });

  it("does not count passing trouble", async () => {
    for (const name of ["a", "b", "c", "d"]) {
      research.mockRejectedValueOnce(new ApiError("upstream_error", "down"));
      await expect(assessArea(areaNamed(name))).rejects.toMatchObject({ code: "upstream_error" });
    }
    expect((await assessArea(areaNamed("e"))).assessment.method).toBe("ai_web_research");
  });

  it("counts requests the provider rejected, since a setting that every request shares would fail them all", async () => {
    for (const name of ["a", "b", "c"]) {
      research.mockRejectedValueOnce(new RequestRejectedError("rejected"));
      await assessArea(areaNamed(name)).catch(() => {});
    }
    await expect(assessArea(areaNamed("d"))).rejects.toMatchObject({ code: "not_configured", message: expect.stringMatching(/paused/) });
    expect(research).toHaveBeenCalledTimes(3);
  });

  it("starts the count again after a success", async () => {
    fail();
    await assessArea(areaNamed("a"));
    fail();
    await assessArea(areaNamed("b"));
    await assessArea(areaNamed("c"));
    fail();
    await assessArea(areaNamed("d"));
    fail();
    await assessArea(areaNamed("e"));
    expect((await assessArea(areaNamed("f"))).assessment.method).toBe("ai_web_research");
    expect(research).toHaveBeenCalledTimes(6);
  });

  it("also refuses a call that has saved findings while paused", async () => {
    for (let i = 0; i < 3; i++) await noteAiFailure("safety", new ApiError("ai_error", "x"));
    await store.set(keys.safetyMemo(area.key), memoFor());
    const error = await assessArea(area).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("not_configured");
    expect(error.message).toMatch(/paused/);
    expect(research).not.toHaveBeenCalled();
  });

  it("lets a call with saved findings through once the day's ceiling is reached, and refuses one without", async () => {
    vi.stubEnv("MAX_SAFETY_RESEARCH_PER_DAY", "1");
    await assessArea(areaNamed("a"));
    expect(await dailyBudgetUsed("safety")).toBe(1);

    const withFindings = areaNamed("b");
    await store.set(keys.safetyMemo(withFindings.key), memoFor(withFindings));
    const finished = await assessArea(withFindings);
    expect(finished.assessment.method).toBe("ai_web_research");
    expect(research).toHaveBeenCalledTimes(2);
    expect(await dailyBudgetUsed("safety")).toBe(1);

    const error = await assessArea(areaNamed("c")).catch((e) => e);
    expect(error).toMatchObject({ code: "not_configured" });
    expect(error.message).toMatch(/Today's limit/);
    expect(research).toHaveBeenCalledTimes(2);
  });
});
