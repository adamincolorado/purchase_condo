import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/server";
import { dailyBudgetUsed } from "../budget";
import type { AnalysisInput } from "../modules";
import { MemoryBackend } from "../store/memory";
import { setStoreForTests, Store } from "../store";
import { clearAppEnv, makeAreaRef, makeListing, makeMarketContext } from "../testing/factories";
import type { PropertyAnalysis } from "../types";
import { analyzeWithClaude } from "./claude";
import { analyzeProperty } from "./index";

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

  it("reserves the daily budget before calling the model, then returns its analysis", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    let usedAtCall = -1;
    claude.mockImplementation(async () => {
      usedAtCall = await dailyBudgetUsed("analysis");
      return fakeResult;
    });
    const subject = input("realtor");
    expect(await analyzeProperty(subject)).toBe(fakeResult);
    expect(usedAtCall).toBe(1);
    expect(claude).toHaveBeenCalledWith(subject, { deadlineAt: undefined });
  });

  it("passes the caller's deadline on to the model call", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    const subject = input("realtor");
    await analyzeProperty(subject, { deadlineAt: 1_900_000_000_000 });
    expect(claude).toHaveBeenCalledWith(subject, { deadlineAt: 1_900_000_000_000 });
  });

  it("refuses without calling the model once the day's budget is spent", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    await analyzeProperty(input("realtor"));
    const error = await analyzeProperty(input("realtor")).catch((e) => e);
    expect(error.code).toBe("not_configured");
    expect(error.message).toMatch(/MAX_ANALYSES_PER_DAY/);
    expect(claude).toHaveBeenCalledTimes(1);
  });

  it("propagates a failure from the model", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
    claude.mockRejectedValue(new ApiError("ai_refused", "declined"));
    await expect(analyzeProperty(input("realtor"))).rejects.toMatchObject({ code: "ai_refused" });
  });
});
