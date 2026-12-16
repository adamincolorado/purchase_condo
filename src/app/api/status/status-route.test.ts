import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StatusResponse } from "@/lib/api/contracts";
import { ApiError } from "@/lib/api/server";
import { noteAiFailure, reserveDailyBudget } from "@/lib/budget";
import { DEFAULT_FILTERS, DEFAULT_SEARCH } from "@/lib/defaults";
import { setStoreForTests, Store, type StoreBackend } from "@/lib/store";
import { MemoryBackend } from "@/lib/store/memory";
import { clearAppEnv } from "@/lib/testing/factories";
import { GET } from "./route";

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: vi.fn(async () => {}) }));

/** A backend that claims to be durable, standing in for Redis. */
class FakeRedis extends MemoryBackend {
  readonly kind = "redis" as unknown as "memory";
  readonly persistent = true as unknown as false;
}

async function status(): Promise<{ response: Response; body: StatusResponse; text: string }> {
  const response = await GET();
  const text = await response.text();
  return { response, body: JSON.parse(text) as StatusResponse, text };
}

const REDIS_WARNING = /Redis/;
const PASSWORD_WARNING = /APP_PASSWORD/;
const RAPID_WARNING = /RAPIDAPI_KEY/;
const AI_WARNING = /ANTHROPIC_API_KEY/;

beforeEach(() => {
  clearAppEnv();
  setStoreForTests(new Store(new MemoryBackend() as StoreBackend));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  setStoreForTests(undefined);
  vi.restoreAllMocks();
});

describe("GET /api/status: demo mode (no keys)", () => {
  it("reports the sample provider as demo, no AI, no auth, and no warnings", async () => {
    const { response, body } = await status();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.provider).toMatchObject({ id: "sample", isDemo: true });
    expect(body.provider.label).toMatch(/demo|sample/i);
    expect(body.ai.configured).toBe(false);
    expect(body.auth.enabled).toBe(false);
    expect(body.warnings).toEqual([]);
  });

  it("reports the store, limits and defaults", async () => {
    const { body } = await status();
    expect(body.store).toEqual({ kind: "memory", persistent: false });
    expect(body.limits).toEqual({ maxPhotosPerListing: 24, maxAnalysesPerRun: 40, analyzeConcurrency: 2 });
    expect(body.defaults).toEqual({ search: DEFAULT_SEARCH, filters: DEFAULT_FILTERS });
    expect(body.ai.model).toMatch(/^claude-/);
  });

  it("reflects configured limits and the analysis model", async () => {
    vi.stubEnv("MAX_PHOTOS_PER_LISTING", "10");
    vi.stubEnv("MAX_ANALYSES_PER_RUN", "7");
    vi.stubEnv("ANALYZE_CONCURRENCY", "3");
    vi.stubEnv("ANALYSIS_MODEL", "claude-sonnet-5-5");
    const { body } = await status();
    expect(body.limits).toEqual({ maxPhotosPerListing: 10, maxAnalysesPerRun: 7, analyzeConcurrency: 3 });
    expect(body.ai.model).toBe("claude-sonnet-5-5");
  });

  it("has no warning for demo mode on its own, even without an AI key", async () => {
    expect((await status()).body.warnings.some((w) => AI_WARNING.test(w))).toBe(false);
  });
});

describe("GET /api/status: warnings", () => {
  it("warns about a missing Redis store on Vercel", async () => {
    vi.stubEnv("VERCEL", "1");
    const { body } = await status();
    expect(body.warnings.filter((w) => REDIS_WARNING.test(w))).toHaveLength(1);
    // No keys, so nothing to protect with a password yet.
    expect(body.warnings.some((w) => PASSWORD_WARNING.test(w))).toBe(false);
  });

  it("does not warn about Redis when the store is durable", async () => {
    vi.stubEnv("VERCEL", "1");
    setStoreForTests(new Store(new FakeRedis()));
    const { body } = await status();
    expect(body.store.persistent).toBe(true);
    expect(body.warnings.some((w) => REDIS_WARNING.test(w))).toBe(false);
  });

  it("does not warn about Redis off Vercel (a memory store is fine locally)", async () => {
    expect((await status()).body.warnings.some((w) => REDIS_WARNING.test(w))).toBe(false);
  });

  it.each([
    ["an Anthropic key", { ANTHROPIC_API_KEY: "dummy-anthropic" }],
    ["a RapidAPI key", { RAPIDAPI_KEY: "dummy-rapid" }],
    ["both keys", { ANTHROPIC_API_KEY: "dummy-anthropic", RAPIDAPI_KEY: "dummy-rapid" }],
  ])("warns on Vercel with %s and no APP_PASSWORD", async (_name, env) => {
    vi.stubEnv("VERCEL", "1");
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const { body } = await status();
    expect(body.warnings.filter((w) => PASSWORD_WARNING.test(w))).toHaveLength(1);
    expect(body.auth.enabled).toBe(false);
  });

  it("does not warn about the password once APP_PASSWORD is set", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("ANTHROPIC_API_KEY", "dummy-anthropic");
    vi.stubEnv("APP_PASSWORD", "dummy-password");
    const { body } = await status();
    expect(body.warnings.some((w) => PASSWORD_WARNING.test(w))).toBe(false);
    expect(body.auth.enabled).toBe(true);
  });

  it("does not warn about the password off Vercel", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "dummy-anthropic");
    expect((await status()).body.warnings.some((w) => PASSWORD_WARNING.test(w))).toBe(false);
  });

  it("warns when RAPIDAPI_HOST is not a RapidAPI host, naming the host used instead", async () => {
    vi.stubEnv("RAPIDAPI_KEY", "key");
    vi.stubEnv("RAPIDAPI_HOST", "listings.example.com");
    const { body } = await status();
    const warning = body.warnings.find((w) => /RAPIDAPI_HOST/.test(w));
    expect(warning).toContain("listings.example.com");
    expect(warning).toContain("realty-in-us.p.rapidapi.com");
  });

  it("does not warn about a usable RAPIDAPI_HOST", async () => {
    vi.stubEnv("RAPIDAPI_KEY", "key");
    vi.stubEnv("RAPIDAPI_HOST", "realty-in-us4.p.rapidapi.com");
    expect((await status()).body.warnings.some((w) => /RAPIDAPI_HOST/.test(w))).toBe(false);
  });

  it("warns when LISTINGS_PROVIDER=realtor has no RAPIDAPI_KEY", async () => {
    vi.stubEnv("LISTINGS_PROVIDER", "realtor");
    const { body } = await status();
    expect(body.warnings.some((w) => RAPID_WARNING.test(w))).toBe(true);
    expect(body.provider.id).toBe("realtor");
    expect(body.provider.isDemo).toBe(false);
  });

  it("does not warn about RAPIDAPI_KEY when it is set", async () => {
    vi.stubEnv("LISTINGS_PROVIDER", "realtor");
    vi.stubEnv("RAPIDAPI_KEY", "dummy-rapid");
    vi.stubEnv("ANTHROPIC_API_KEY", "dummy-anthropic");
    const { body } = await status();
    expect(body.warnings).toEqual([]);
  });

  it("warns when a real provider has no AI key", async () => {
    vi.stubEnv("RAPIDAPI_KEY", "dummy-rapid");
    const { body } = await status();
    expect(body.provider).toMatchObject({ id: "realtor", isDemo: false });
    expect(body.ai.configured).toBe(false);
    expect(body.warnings.filter((w) => AI_WARNING.test(w))).toHaveLength(1);
  });

  it("does not warn about the AI key when it is set", async () => {
    vi.stubEnv("RAPIDAPI_KEY", "dummy-rapid");
    vi.stubEnv("ANTHROPIC_API_KEY", "dummy-anthropic");
    const { body } = await status();
    expect(body.ai.configured).toBe(true);
    expect(body.warnings.some((w) => AI_WARNING.test(w))).toBe(false);
  });

  it("an explicit LISTINGS_PROVIDER=sample stays demo even when a RapidAPI key exists", async () => {
    vi.stubEnv("LISTINGS_PROVIDER", "sample");
    vi.stubEnv("RAPIDAPI_KEY", "dummy-rapid");
    const { body } = await status();
    expect(body.provider).toMatchObject({ id: "sample", isDemo: true });
    expect(body.warnings.some((w) => AI_WARNING.test(w))).toBe(false);
  });

  it("collects several warnings at once, each as a distinct non-empty string", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("LISTINGS_PROVIDER", "realtor");
    const { body } = await status();
    expect(body.warnings.length).toBeGreaterThanOrEqual(3);
    expect(new Set(body.warnings).size).toBe(body.warnings.length);
    for (const warning of body.warnings) expect(warning.trim()).not.toBe("");
  });
});

describe("GET /api/status: a pause or a used-up allowance for analyses", () => {
  const realKeys = () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "dummy-anthropic");
    vi.stubEnv("RAPIDAPI_KEY", "dummy-rapid");
    vi.stubEnv("APP_PASSWORD", "dummy-password");
  };
  const failThreeTimes = async (kind: "analysis" | "safety" = "analysis") => {
    for (let i = 0; i < 3; i++) await noteAiFailure(kind, new ApiError("ai_error", "The model ran out of room."));
  };

  it("is null when nothing blocks analyses", async () => {
    realKeys();
    expect((await status()).body.ai.blockedReason).toBeNull();
  });

  it("reports the pause after three failed analyses in a row", async () => {
    realKeys();
    await failThreeTimes();
    const { body } = await status();
    expect(body.ai.configured).toBe(true);
    expect(body.ai.blockedReason).toMatch(/Property analysis is paused/);
    expect(body.ai.blockedReason).toContain("3 attempts in a row");
    expect(body.ai.blockedReason).toContain("The model ran out of room.");
    // The pause lifts by itself; the page is told when to ask again.
    expect(body.ai.recheckAfterSeconds).toBeGreaterThan(9 * 60);
    expect(body.ai.recheckAfterSeconds).toBeLessThanOrEqual(10 * 60);
  });

  it("does not report a pause that is below the threshold", async () => {
    realKeys();
    for (let i = 0; i < 2; i++) await noteAiFailure("analysis", new ApiError("ai_error", "x"));
    expect((await status()).body.ai.blockedReason).toBeNull();
  });

  it("does not report a pause of area safety research, which does not stop analyses", async () => {
    realKeys();
    await failThreeTimes("safety");
    expect((await status()).body.ai.blockedReason).toBeNull();
  });

  it("reports a used-up daily allowance of analyses", async () => {
    realKeys();
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    expect((await status()).body.ai.blockedReason).toBeNull();
    await reserveDailyBudget("analysis");
    const { body } = await status();
    expect(body.ai.blockedReason).toMatch(/Today's limit of 1 property analyses has been reached/);
    expect(body.ai.blockedReason).toContain("MAX_ANALYSES_PER_DAY");
    // Until midnight UTC.
    expect(body.ai.recheckAfterSeconds).toBeGreaterThan(0);
    expect(body.ai.recheckAfterSeconds).toBeLessThanOrEqual(24 * 3600);
  });

  it("puts a missing store ahead of a pause, and gives no time for it: it does not lift by itself", async () => {
    vi.stubEnv("VERCEL", "1");
    realKeys();
    await failThreeTimes();
    const { body } = await status();
    expect(body.ai.blockedReason).toMatch(/switched off/);
    expect(body.ai.recheckAfterSeconds).toBeNull();
  });

  it("stays null in demo mode (no RAPIDAPI_KEY), even when paused or used up", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "dummy-anthropic");
    vi.stubEnv("APP_PASSWORD", "dummy-password");
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    await reserveDailyBudget("analysis");
    await failThreeTimes();
    const { body } = await status();
    expect(body.provider.isDemo).toBe(true);
    expect(body.ai.blockedReason).toBeNull();
  });

  it("stays null without an AI key", async () => {
    vi.stubEnv("RAPIDAPI_KEY", "dummy-rapid");
    vi.stubEnv("APP_PASSWORD", "dummy-password");
    await failThreeTimes();
    expect((await status()).body.ai.blockedReason).toBeNull();
  });
});

describe("GET /api/status: paid AI calls with nowhere to save results", () => {
  const realKeys = () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "dummy-anthropic");
    vi.stubEnv("RAPIDAPI_KEY", "dummy-rapid");
    vi.stubEnv("APP_PASSWORD", "dummy-password");
  };

  it("reports why AI is switched off on Vercel without Redis, instead of a separate Redis warning", async () => {
    vi.stubEnv("VERCEL", "1");
    realKeys();
    const { body } = await status();
    expect(body.ai.configured).toBe(true);
    expect(body.ai.blockedReason).toMatch(/switched off/);
    expect(body.ai.blockedReason).toMatch(/Upstash Redis/);
    expect(body.ai.blockedReason).toMatch(/ALLOW_UNSAVED_RESULTS=1/);
    expect(body.warnings.some((w) => REDIS_WARNING.test(w))).toBe(false);
  });

  it("names a half-set Redis pair as the reason, without showing its address", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("KV_REST_API_URL", "https://half-set.upstash.io");
    realKeys();
    const { body, text } = await status();
    expect(body.ai.blockedReason).toMatch(/switched off/);
    expect(body.ai.blockedReason).toMatch(/KV_REST_API_URL is set but KV_REST_API_TOKEN is missing/);
    expect(body.store).toEqual({ kind: "memory", persistent: false });
    expect(text).not.toContain("half-set");
  });

  it("names a half-set Redis pair in the setup warning when AI is not the issue", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("KV_REST_API_TOKEN", "dummy-token-value");
    vi.stubEnv("RAPIDAPI_KEY", "dummy-rapid");
    vi.stubEnv("APP_PASSWORD", "dummy-password");
    const { body, text } = await status();
    const redis = body.warnings.filter((w) => /KV_REST_API/.test(w));
    expect(redis).toHaveLength(1);
    expect(redis[0]).toMatch(/KV_REST_API_TOKEN is set but KV_REST_API_URL is missing/);
    expect(redis[0]).toMatch(/nothing is remembered between visits/);
    expect(text).not.toContain("dummy-token-value");
  });

  it("is not blocked once ALLOW_UNSAVED_RESULTS is on, but warns what that costs", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("ALLOW_UNSAVED_RESULTS", "1");
    realKeys();
    const { body } = await status();
    expect(body.ai.blockedReason).toBeNull();
    const redis = body.warnings.filter((w) => REDIS_WARNING.test(w));
    expect(redis).toHaveLength(1);
    expect(redis[0]).toMatch(/ALLOW_UNSAVED_RESULTS is on/);
    expect(redis[0]).toMatch(/paid for again/);
  });

  it("is not blocked with a durable store, and has no Redis warning", async () => {
    vi.stubEnv("VERCEL", "1");
    realKeys();
    setStoreForTests(new Store(new FakeRedis()));
    const { body } = await status();
    expect(body.ai.blockedReason).toBeNull();
    expect(body.warnings).toEqual([]);
  });

  it("is not blocked off Vercel (results are kept in files or memory there)", async () => {
    realKeys();
    const { body } = await status();
    expect(body.ai.blockedReason).toBeNull();
    expect(body.warnings).toEqual([]);
  });

  it("is not reported in demo mode, where AI is never called", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("ANTHROPIC_API_KEY", "dummy-anthropic");
    vi.stubEnv("APP_PASSWORD", "dummy-password");
    const { body } = await status();
    expect(body.provider.isDemo).toBe(true);
    expect(body.ai.blockedReason).toBeNull();
    const redis = body.warnings.filter((w) => REDIS_WARNING.test(w));
    expect(redis).toHaveLength(1);
    expect(redis[0]).toMatch(/nothing is remembered between visits/);
  });

  it("is not reported without an AI key: the missing key is the problem to fix first", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("RAPIDAPI_KEY", "dummy-rapid");
    vi.stubEnv("APP_PASSWORD", "dummy-password");
    const { body } = await status();
    expect(body.ai.configured).toBe(false);
    expect(body.ai.blockedReason).toBeNull();
    expect(body.warnings.filter((w) => AI_WARNING.test(w))).toHaveLength(1);
    expect(body.warnings.filter((w) => REDIS_WARNING.test(w))).toHaveLength(1);
  });

  it("with ALLOW_UNSAVED_RESULTS but no AI key, the Redis warning stays the plain one", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("ALLOW_UNSAVED_RESULTS", "1");
    const { body } = await status();
    const redis = body.warnings.filter((w) => REDIS_WARNING.test(w));
    expect(redis).toHaveLength(1);
    expect(redis[0]).not.toMatch(/ALLOW_UNSAVED_RESULTS/);
  });
});

describe("GET /api/status: secrets", () => {
  it("never includes a secret value anywhere in the response", async () => {
    const secrets = {
      ANTHROPIC_API_KEY: "sk-ant-SECRET-anthropic-1234567890",
      RAPIDAPI_KEY: "SECRET-rapidapi-key-abcdef",
      APP_PASSWORD: "SECRET-password-hunter2",
      APP_SECRET: "SECRET-signing-secret-xyz",
      KV_REST_API_URL: "https://SECRET-redis.example.io",
      KV_REST_API_TOKEN: "SECRET-redis-token-777",
      UPSTASH_REDIS_REST_TOKEN: "SECRET-upstash-token-888",
    };
    for (const [name, value] of Object.entries(secrets)) vi.stubEnv(name, value);
    vi.stubEnv("VERCEL", "1");
    const { text, body } = await status();
    for (const value of Object.values(secrets)) expect(text).not.toContain(value);
    expect(text).not.toMatch(/SECRET/);
    expect(body.ai.configured).toBe(true);
    expect(body.auth.enabled).toBe(true);
  });

  it("exposes only booleans for the key and password settings", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "dummy-anthropic");
    vi.stubEnv("APP_PASSWORD", "dummy-password");
    const { body } = await status();
    expect(typeof body.ai.configured).toBe("boolean");
    expect(typeof body.auth.enabled).toBe("boolean");
    expect(Object.keys(body.ai).sort()).toEqual(["blockedReason", "configured", "model", "recheckAfterSeconds"]);
    expect(body.ai.blockedReason).toBeNull();
    expect(body.ai.recheckAfterSeconds).toBeNull();
    expect(Object.keys(body.auth)).toEqual(["enabled"]);
  });
});
