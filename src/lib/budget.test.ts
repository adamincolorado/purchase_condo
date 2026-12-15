import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api/server";
import { dailyBudgetUsed, reserveDailyBudget } from "./budget";
import { MemoryBackend } from "./store/memory";
import { setStoreForTests, Store } from "./store";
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
});
