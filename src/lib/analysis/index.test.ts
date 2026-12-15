import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/server";
import { dailyBudgetUsed, reserveDailyBudget } from "../budget";
import type { AnalysisInput } from "../modules";
import { MemoryBackend } from "../store/memory";
import { setStoreForTests, Store } from "../store";
import { clearAppEnv, makeAreaRef, makeListing, makeMarketContext } from "../testing/factories";
import type { PropertyAnalysis } from "../types";
import { analyzeWithClaude } from "./claude";
import { analyzeProperty, assertAnalysisCanStart } from "./index";

vi.mock("./claude", () => ({ analyzeWithClaude: vi.fn() }));
const claude = vi.mocked(analyzeWithClaude);

function input(source: "sample" | "realtor"): AnalysisInput {
  return {
    item: { listing: makeListing({ id: `${source}:1`, source, photos: ["/demo/photos/kitchen-a.svg", "/demo/photos/bath-a.svg", "/demo/photos/exterior-a.svg"] }), market: makeMarketContext(), fingerprint: "fp" },
    geo: null,
    area: makeAreaRef(),
    safety: null,
  };
}

const fakeResult = { method: "claude", listingId: "realtor:1" } as unknown as PropertyAnalysis;

beforeEach(() => {
  clearAppEnv();
  setStoreForTests(new Store(new MemoryBackend()));
  claude.mockReset();
  claude.mockResolvedValue(fakeResult);
});
afterEach(() => {
  vi.unstubAllEnvs();
  setStoreForTests(undefined);
});

describe("analyzeProperty: sample listings", () => {
  it("returns a rule-based sample analysis without touching the model or the budget, even with a key", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    const result = await analyzeProperty(input("sample"));
    expect(result.method).toBe("sample");
    expect(result.listingId).toBe("sample:1");
    expect(claude).not.toHaveBeenCalled();
    expect(await dailyBudgetUsed("analysis")).toBe(0);
  });

  it("works without any key", async () => {
    expect((await analyzeProperty(input("sample"))).method).toBe("sample");
  });

  it("does not spend budget even when the daily limit is already exhausted", async () => {
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    await analyzeProperty(input("sample"));
    await analyzeProperty(input("sample"));
    expect(await dailyBudgetUsed("analysis")).toBe(0);
  });

  it("limits the photos listed to MAX_PHOTOS_PER_LISTING", async () => {
    vi.stubEnv("MAX_PHOTOS_PER_LISTING", "2");
    expect((await analyzeProperty(input("sample"))).photoUrls).toHaveLength(2);
  });
});

describe("analyzeProperty: real listings", () => {
  it("throws not_configured when there is no AI key, without reserving budget or calling the model", async () => {
    const error = await analyzeProperty(input("realtor")).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("not_configured");
    expect(error.message).toMatch(/ANTHROPIC_API_KEY/);
    expect(claude).not.toHaveBeenCalled();
    expect(await dailyBudgetUsed("analysis")).toBe(0);
  });

  it("leaves reserving the daily budget to the last moment before the model request, then returns the analysis", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    let usedBeforeHook = -1;
    let usedAfterHook = -1;
    claude.mockImplementation(async (_input, deps) => {
      // Photos are loaded here, before anything is counted.
      usedBeforeHook = await dailyBudgetUsed("analysis");
      await deps?.beforeModelCall?.();
      usedAfterHook = await dailyBudgetUsed("analysis");
      return fakeResult;
    });
    const subject = input("realtor");
    expect(await analyzeProperty(subject)).toBe(fakeResult);
    expect(usedBeforeHook).toBe(0);
    expect(usedAfterHook).toBe(1);
    expect(claude).toHaveBeenCalledWith(subject, { deadlineAt: undefined, beforeModelCall: expect.any(Function) });
  });

  it("does not count an analysis that fails before the model request (photos took too long)", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    claude.mockRejectedValue(new ApiError("upstream_error", "Loading the listing and its photos took too long"));
    await expect(analyzeProperty(input("realtor"))).rejects.toMatchObject({ code: "upstream_error" });
    expect(await dailyBudgetUsed("analysis")).toBe(0);
  });

  it("passes the caller's deadline on to the model call", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    const subject = input("realtor");
    await analyzeProperty(subject, { deadlineAt: 1_900_000_000_000 });
    expect(claude).toHaveBeenCalledWith(subject, { deadlineAt: 1_900_000_000_000, beforeModelCall: expect.any(Function) });
  });

  it("refuses up front, before any photo is loaded, once the day's budget is spent", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    claude.mockImplementation(async (_input, deps) => {
      await deps?.beforeModelCall?.();
      return fakeResult;
    });
    await analyzeProperty(input("realtor"));
    const error = await analyzeProperty(input("realtor")).catch((e) => e);
    expect(error.code).toBe("not_configured");
    expect(error.message).toMatch(/MAX_ANALYSES_PER_DAY/);
    expect(claude).toHaveBeenCalledTimes(1);
  });

  it("still refuses at the model request when two analyses race for the last slot of the day", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    let release: () => void = () => {};
    const bothStarted = new Promise<void>((resolve) => (release = resolve));
    let started = 0;
    claude.mockImplementation(async (_input, deps) => {
      // Both pass the early check, then reach the model request together.
      if (++started === 2) release();
      await bothStarted;
      await deps?.beforeModelCall?.();
      return fakeResult;
    });
    const outcomes = await Promise.allSettled([analyzeProperty(input("realtor")), analyzeProperty(input("realtor"))]);
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    const refused = outcomes.find((o) => o.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ code: "not_configured" });
  });

  it("propagates a failure from the model", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    claude.mockRejectedValue(new ApiError("ai_refused", "declined"));
    await expect(analyzeProperty(input("realtor"))).rejects.toMatchObject({ code: "ai_refused" });
  });
});

describe("analyzeProperty: the pause after repeated failures", () => {
  beforeEach(() => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  /** Fails the way the real module does once the model request has gone out: the spend guard ran first. */
  async function failTimes(count: number, code: "ai_error" | "ai_refused" | "upstream_error" = "ai_error") {
    for (let i = 0; i < count; i++) {
      claude.mockImplementationOnce(async (_input, deps) => {
        await deps?.beforeModelCall?.();
        throw new ApiError(code, "The model ran out of room.");
      });
      await expect(analyzeProperty(input("realtor"))).rejects.toMatchObject({ code });
    }
  }

  it("pauses analyses after three AI failures in a row, refusing before the model code runs", async () => {
    await failTimes(3);
    expect(claude).toHaveBeenCalledTimes(3);
    const error = await analyzeProperty(input("realtor")).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("not_configured");
    expect(error.message).toMatch(/paused/);
    expect(error.message).toContain("The model ran out of room.");
    expect(claude).toHaveBeenCalledTimes(3);
  });

  it("counts refusals as well", async () => {
    await failTimes(3, "ai_refused");
    await expect(analyzeProperty(input("realtor"))).rejects.toMatchObject({ code: "not_configured" });
    expect(claude).toHaveBeenCalledTimes(3);
  });

  it("does not count upstream_error failures", async () => {
    await failTimes(5, "upstream_error");
    expect(await analyzeProperty(input("realtor"))).toBe(fakeResult);
    expect(claude).toHaveBeenCalledTimes(6);
  });

  it("starts the count again after a success", async () => {
    await failTimes(2);
    expect(await analyzeProperty(input("realtor"))).toBe(fakeResult);
    await failTimes(2);
    expect(await analyzeProperty(input("realtor"))).toBe(fakeResult);
    expect(claude).toHaveBeenCalledTimes(6);
  });

  it("does not pause demo listings", async () => {
    await failTimes(3);
    expect((await analyzeProperty(input("sample"))).method).toBe("sample");
  });

  it("does not count a failure from before the model request went out: nothing can have been charged", async () => {
    for (let i = 0; i < 5; i++) {
      // For example the photo loader failing: the spend guard never ran.
      claude.mockRejectedValueOnce(new ApiError("ai_error", "Could not analyze this listing: photos broke."));
      await expect(analyzeProperty(input("realtor"))).rejects.toMatchObject({ code: "ai_error" });
    }
    expect(await analyzeProperty(input("realtor"))).toBe(fakeResult);
    expect(await dailyBudgetUsed("analysis")).toBe(0);
  });
});

describe("assertAnalysisCanStart", () => {
  it("lets demo listings through without an AI key", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    await expect(assertAnalysisCanStart({ source: "sample" })).resolves.toBeUndefined();
  });

  it("refuses a real listing without an AI key", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    await expect(assertAnalysisCanStart({ source: "realtor" })).rejects.toMatchObject({ code: "not_configured" });
  });

  it("refuses a real listing when the day's allowance is used up, saying when it resets, and counts nothing", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    await expect(assertAnalysisCanStart({ source: "realtor" })).resolves.toBeUndefined();
    expect(await dailyBudgetUsed("analysis")).toBe(0);
    await reserveDailyBudget("analysis");
    const error = await assertAnalysisCanStart({ source: "realtor" }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("not_configured");
    expect(error.message).toMatch(/Today's limit/);
    expect(error.retryAfterSeconds).toBeGreaterThan(0);
    expect(error.retryAfterSeconds).toBeLessThanOrEqual(24 * 3600);
    expect(await dailyBudgetUsed("analysis")).toBe(1);
  });
});
