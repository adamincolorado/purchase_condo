import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_RAPIDAPI_HOST, getConfig, hasAi, hasPersistentRedis } from "./config";

const NAMES = [
  "ANTHROPIC_API_KEY", "ANALYSIS_MODEL", "ANALYSIS_EFFORT", "SAFETY_MODEL", "SAFETY_EFFORT", "RAPIDAPI_KEY", "RAPIDAPI_HOST",
  "LISTINGS_PROVIDER", "KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN",
  "APP_PASSWORD", "APP_SECRET", "OVERPASS_URLS", "GEO_SOURCE", "MAX_PHOTOS_PER_LISTING", "PHOTO_MAX_EDGE_PX",
  "MAX_ANALYSES_PER_RUN", "ANALYZE_CONCURRENCY", "SEARCH_CACHE_HOURS", "SAFETY_CACHE_DAYS", "HTTP_USER_AGENT", "VERCEL",
];
const saved = new Map<string, string | undefined>();

beforeEach(() => {
  for (const name of NAMES) {
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
});
afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("defaults", () => {
  it("applies documented defaults with an empty environment", () => {
    const c = getConfig();
    expect(c).toMatchObject({
      anthropicApiKey: undefined,
      rapidApiKey: undefined,
      listingsProvider: undefined,
      redisUrl: undefined,
      redisToken: undefined,
      appPassword: undefined,
      appSecret: undefined,
      analysisEffort: "high",
      safetyEffort: "medium",
      geoSource: "auto",
      maxPhotosPerListing: 24,
      photoMaxEdgePx: 1280,
      maxAnalysesPerRun: 40,
      analyzeConcurrency: 2,
      searchCacheHours: 6,
      safetyCacheDays: 180,
      isVercel: false,
      userAgent: "condo-scout/1.0 (personal home-search tool)",
    });
    expect(c.overpassUrls).toHaveLength(3);
    expect(c.overpassUrls.every((u) => u.startsWith("https://"))).toBe(true);
    expect(hasAi(c)).toBe(false);
    expect(hasPersistentRedis(c)).toBe(false);
  });

  it("safety model falls back to the analysis model, then the default", () => {
    expect(getConfig().safetyModel).toBe(getConfig().analysisModel);
    process.env.ANALYSIS_MODEL = "model-a";
    expect(getConfig()).toMatchObject({ analysisModel: "model-a", safetyModel: "model-a" });
    process.env.SAFETY_MODEL = "model-b";
    expect(getConfig()).toMatchObject({ analysisModel: "model-a", safetyModel: "model-b" });
  });
});

describe("string env values", () => {
  it("trims whitespace and treats blank as unset", () => {
    process.env.APP_PASSWORD = "  secret \n";
    process.env.RAPIDAPI_KEY = "   ";
    const c = getConfig();
    expect(c.appPassword).toBe("secret");
    expect(c.rapidApiKey).toBeUndefined();
  });

  it("hasAi follows the Anthropic key", () => {
    process.env.ANTHROPIC_API_KEY = "k";
    expect(hasAi()).toBe(true);
  });

  it("validates enumerated values", () => {
    process.env.LISTINGS_PROVIDER = "zillow";
    process.env.GEO_SOURCE = "magic";
    expect(getConfig()).toMatchObject({ listingsProvider: undefined, geoSource: "auto" });
    process.env.LISTINGS_PROVIDER = "realtor";
    process.env.GEO_SOURCE = "overpass";
    expect(getConfig()).toMatchObject({ listingsProvider: "realtor", geoSource: "overpass" });
    process.env.LISTINGS_PROVIDER = "sample";
    process.env.GEO_SOURCE = "bundled";
    expect(getConfig()).toMatchObject({ listingsProvider: "sample", geoSource: "bundled" });
  });

  it("isVercel is true only for VERCEL=1", () => {
    process.env.VERCEL = "1";
    expect(getConfig().isVercel).toBe(true);
    process.env.VERCEL = "true";
    expect(getConfig().isVercel).toBe(false);
  });
});

describe("effort validation", () => {
  it.each(["low", "medium", "high", "xhigh", "max"])("accepts %s", (effort) => {
    process.env.ANALYSIS_EFFORT = effort;
    process.env.SAFETY_EFFORT = effort;
    expect(getConfig()).toMatchObject({ analysisEffort: effort, safetyEffort: effort });
  });

  it.each(["HIGH", "extreme", "1", "none"])("falls back to the default for %j", (effort) => {
    process.env.ANALYSIS_EFFORT = effort;
    process.env.SAFETY_EFFORT = effort;
    expect(getConfig()).toMatchObject({ analysisEffort: "high", safetyEffort: "medium" });
  });
});

describe("numeric clamping", () => {
  const cases: [string, keyof ReturnType<typeof getConfig>, number, number, number][] = [
    ["MAX_PHOTOS_PER_LISTING", "maxPhotosPerListing", 24, 0, 40],
    ["PHOTO_MAX_EDGE_PX", "photoMaxEdgePx", 1280, 512, 2048],
    ["MAX_ANALYSES_PER_RUN", "maxAnalysesPerRun", 40, 1, 500],
    ["ANALYZE_CONCURRENCY", "analyzeConcurrency", 2, 1, 6],
    ["SEARCH_CACHE_HOURS", "searchCacheHours", 6, 0, 168],
    ["SAFETY_CACHE_DAYS", "safetyCacheDays", 180, 1, 730],
  ];

  describe.each(cases)("%s", (name, key, fallback, min, max) => {
    const read = () => getConfig()[key];
    it("uses an in-range value", () => {
      process.env[name] = String(Math.floor((min + max) / 2));
      expect(read()).toBe(Math.floor((min + max) / 2));
    });
    it("clamps to the bounds", () => {
      process.env[name] = String(max + 1000);
      expect(read()).toBe(max);
      process.env[name] = String(min - 1000);
      expect(read()).toBe(min);
      process.env[name] = String(min);
      expect(read()).toBe(min);
      process.env[name] = String(max);
      expect(read()).toBe(max);
    });
    it("falls back for garbage", () => {
      for (const junk of ["abc", "", "  ", "NaN", "Infinity"]) {
        process.env[name] = junk;
        expect(read()).toBe(fallback);
      }
    });
    it("falls back for decimals rather than truncating them", () => {
      process.env[name] = String(min + 1.9);
      expect(read()).toBe(fallback);
    });
  });

  // "1e3" must not silently become 1: only plain whole numbers are accepted.
  it("rejects numbers with trailing garbage instead of truncating them", () => {
    process.env.MAX_ANALYSES_PER_RUN = "1e3";
    expect(getConfig().maxAnalysesPerRun).toBe(40);
  });
});

describe("the build time", () => {
  afterEach(() => {
    delete process.env.BUILD_TIME;
  });

  it("is the time the build recorded, or undefined where none was (tests, a plain dev server)", () => {
    expect(getConfig().builtAt).toBeUndefined();
    process.env.BUILD_TIME = " 2026-12-16T16:55:02.000Z ";
    expect(getConfig().builtAt).toBe("2026-12-16T16:55:02.000Z");
    process.env.BUILD_TIME = "";
    expect(getConfig().builtAt).toBeUndefined();
  });
});

describe("Redis env name families", () => {
  // Names Vercel can give the same pair; removed again after each test.
  const extra: string[] = [];
  const set = (name: string, value: string) => {
    extra.push(name);
    process.env[name] = value;
  };
  afterEach(() => {
    for (const name of extra.splice(0)) delete process.env[name];
  });

  it("accepts the KV_* names (Vercel integration)", () => {
    process.env.KV_REST_API_URL = "https://kv.test";
    process.env.KV_REST_API_TOKEN = "kv-token";
    expect(getConfig()).toMatchObject({ redisUrl: "https://kv.test", redisToken: "kv-token", redisProblem: undefined });
    expect(hasPersistentRedis()).toBe(true);
  });

  it("accepts the UPSTASH_* names", () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://up.test";
    process.env.UPSTASH_REDIS_REST_TOKEN = "up-token";
    expect(getConfig()).toMatchObject({ redisUrl: "https://up.test", redisToken: "up-token", redisProblem: undefined });
    expect(hasPersistentRedis()).toBe(true);
  });

  it("prefers the KV_* pair when both pairs are complete", () => {
    process.env.KV_REST_API_URL = "https://kv.test";
    process.env.KV_REST_API_TOKEN = "kv-token";
    process.env.UPSTASH_REDIS_REST_URL = "https://up.test";
    process.env.UPSTASH_REDIS_REST_TOKEN = "up-token";
    expect(getConfig()).toMatchObject({ redisUrl: "https://kv.test", redisToken: "kv-token" });
  });

  it("takes the address and the token from the same pair, never one from each", () => {
    process.env.KV_REST_API_URL = "https://kv.test";
    process.env.UPSTASH_REDIS_REST_URL = "https://up.test";
    process.env.UPSTASH_REDIS_REST_TOKEN = "up-token";
    expect(getConfig()).toMatchObject({ redisUrl: "https://up.test", redisToken: "up-token", redisProblem: undefined });
  });

  it("requires both url and token, and says which one is missing", () => {
    process.env.KV_REST_API_URL = "https://kv.test";
    expect(hasPersistentRedis()).toBe(false);
    expect(getConfig()).toMatchObject({ redisUrl: undefined, redisToken: undefined });
    expect(getConfig().redisProblem).toMatch(/KV_REST_API_URL is set but KV_REST_API_TOKEN is missing/);

    delete process.env.KV_REST_API_URL;
    process.env.UPSTASH_REDIS_REST_TOKEN = "up-token";
    expect(hasPersistentRedis()).toBe(false);
    expect(getConfig().redisProblem).toMatch(/UPSTASH_REDIS_REST_TOKEN is set but UPSTASH_REDIS_REST_URL is missing/);
  });

  it("reports no problem when nothing about Redis is set", () => {
    expect(getConfig()).toMatchObject({ redisUrl: undefined, redisToken: undefined, redisProblem: undefined });
  });

  it("says a connection string on its own is not enough, without quoting it", () => {
    set("REDIS_URL", "rediss://default:secret-password@secret-host.example.com:6379");
    const problem = getConfig().redisProblem;
    expect(problem).toMatch(/REDIS_URL is set, but not the store's REST address and token/);
    expect(problem).toMatch(/KV_REST_API_URL and KV_REST_API_TOKEN/);
    expect(problem).not.toContain("secret");
    expect(hasPersistentRedis()).toBe(false);

    delete process.env.REDIS_URL;
    set("KV_URL", "rediss://default:pw@host.example.com:6379");
    expect(getConfig().redisProblem).toMatch(/^KV_URL is set/);
  });

  it("uses the REST pair as usual when a connection string comes with it (what the integration adds)", () => {
    set("REDIS_URL", "rediss://default:pw@host.example.com:6379");
    set("KV_URL", "rediss://default:pw@host.example.com:6379");
    process.env.KV_REST_API_URL = "https://kv.test";
    process.env.KV_REST_API_TOKEN = "kv-token";
    expect(getConfig()).toMatchObject({ redisUrl: "https://kv.test", redisToken: "kv-token", redisProblem: undefined });
  });

  it("a half-set REST pair is reported before a lone connection string", () => {
    set("REDIS_URL", "rediss://default:pw@host.example.com:6379");
    process.env.KV_REST_API_URL = "https://kv.test";
    expect(getConfig().redisProblem).toMatch(/KV_REST_API_URL is set but KV_REST_API_TOKEN is missing/);
  });

  it("never puts an address or a token into the problem text", () => {
    process.env.KV_REST_API_URL = "https://secret-host.upstash.io";
    expect(getConfig().redisProblem).not.toContain("secret-host");
    delete process.env.KV_REST_API_URL;
    process.env.KV_REST_API_TOKEN = "secret-token-value";
    expect(getConfig().redisProblem).not.toContain("secret-token-value");
  });

  describe("the same pair under a prefix", () => {
    it("is found for the KV_* names", () => {
      set("STORAGE_KV_REST_API_URL", "https://kv.test");
      set("STORAGE_KV_REST_API_TOKEN", "kv-token");
      expect(getConfig()).toMatchObject({ redisUrl: "https://kv.test", redisToken: "kv-token", redisProblem: undefined });
      expect(hasPersistentRedis()).toBe(true);
    });

    it("is found for the UPSTASH_* names", () => {
      set("CACHE_UPSTASH_REDIS_REST_URL", "https://up.test");
      set("CACHE_UPSTASH_REDIS_REST_TOKEN", "up-token");
      expect(getConfig()).toMatchObject({ redisUrl: "https://up.test", redisToken: "up-token", redisProblem: undefined });
    });

    it("is found where the prefix replaces KV, but only for a Redis REST address", () => {
      set("WORDPRESS_REST_API_URL", "https://blog.example.com/wp-json");
      set("WORDPRESS_REST_API_TOKEN", "wp-token");
      expect(hasPersistentRedis()).toBe(false);
      expect(getConfig().redisProblem).toBeUndefined();

      set("USERS_REST_API_URL", "https://calm-cat-12345.upstash.io");
      set("USERS_REST_API_TOKEN", "users-token");
      expect(getConfig()).toMatchObject({ redisUrl: "https://calm-cat-12345.upstash.io", redisToken: "users-token", redisProblem: undefined });
    });

    it("does not mistake a look-alike host for a Redis REST address", () => {
      for (const url of ["https://upstash.io.example.com", "https://notupstash.io", "https://example.com/x.upstash.io"]) {
        set("USERS_REST_API_URL", url);
        set("USERS_REST_API_TOKEN", "users-token");
        expect(hasPersistentRedis(), url).toBe(false);
      }
    });

    it("needs the full-access token: the read-only one does not make a store", () => {
      set("STORAGE_KV_REST_API_URL", "https://kv.test");
      set("STORAGE_KV_REST_API_READ_ONLY_TOKEN", "read-only");
      expect(hasPersistentRedis()).toBe(false);
    });

    it("ignores an address that is not https, or not an address at all", () => {
      for (const url of ["http://kv.test", "redis://kv.test:6379", "kv.test", "not a url"]) {
        set("STORAGE_KV_REST_API_URL", url);
        set("STORAGE_KV_REST_API_TOKEN", "kv-token");
        expect(hasPersistentRedis(), url).toBe(false);
      }
    });

    it("loses to the documented names", () => {
      set("STORAGE_KV_REST_API_URL", "https://prefixed.test");
      set("STORAGE_KV_REST_API_TOKEN", "prefixed-token");
      process.env.KV_REST_API_URL = "https://kv.test";
      process.env.KV_REST_API_TOKEN = "kv-token";
      expect(getConfig()).toMatchObject({ redisUrl: "https://kv.test", redisToken: "kv-token" });
    });

    it("is used when a documented name is only half set", () => {
      process.env.KV_REST_API_URL = "https://kv.test";
      set("STORAGE_KV_REST_API_URL", "https://prefixed.test");
      set("STORAGE_KV_REST_API_TOKEN", "prefixed-token");
      expect(getConfig()).toMatchObject({ redisUrl: "https://prefixed.test", redisToken: "prefixed-token", redisProblem: undefined });
    });

    it("counts one store connected under two names as one store", () => {
      set("A_KV_REST_API_URL", "https://kv.test");
      set("A_KV_REST_API_TOKEN", "kv-token");
      set("B_KV_REST_API_URL", "https://kv.test");
      set("B_KV_REST_API_TOKEN", "kv-token");
      expect(getConfig()).toMatchObject({ redisUrl: "https://kv.test", redisToken: "kv-token", redisProblem: undefined });
    });

    it("uses neither of two different stores, and names both so one can be chosen", () => {
      set("A_KV_REST_API_URL", "https://a.test");
      set("A_KV_REST_API_TOKEN", "a-token");
      set("B_KV_REST_API_URL", "https://b.test");
      set("B_KV_REST_API_TOKEN", "b-token");
      const config = getConfig();
      expect(config).toMatchObject({ redisUrl: undefined, redisToken: undefined });
      expect(hasPersistentRedis(config)).toBe(false);
      expect(config.redisProblem).toMatch(/More than one Redis store/);
      expect(config.redisProblem).toContain("A_KV_REST_API_URL");
      expect(config.redisProblem).toContain("B_KV_REST_API_URL");
      expect(config.redisProblem).toMatch(/KV_REST_API_URL and KV_REST_API_TOKEN/);
      // Names only: no address and no token.
      expect(config.redisProblem).not.toMatch(/a\.test|b\.test|a-token|b-token/);
    });
  });
});

describe("RAPIDAPI_HOST", () => {
  it("defaults to the listing the app was written for", () => {
    expect(getConfig()).toMatchObject({ rapidApiHost: DEFAULT_RAPIDAPI_HOST, rapidApiHostRejected: undefined });
    expect(DEFAULT_RAPIDAPI_HOST).toMatch(/\.p\.rapidapi\.com$/);
  });

  it("accepts another RapidAPI gateway host", () => {
    process.env.RAPIDAPI_HOST = "realty-in-us4.p.rapidapi.com";
    expect(getConfig()).toMatchObject({ rapidApiHost: "realty-in-us4.p.rapidapi.com", rapidApiHostRejected: undefined });
  });

  it("forgives what a copy and paste adds: capitals, spaces, a scheme, a path", () => {
    for (const pasted of [
      "  Realty-In-US4.p.rapidapi.com ",
      "https://realty-in-us4.p.rapidapi.com",
      "https://realty-in-us4.p.rapidapi.com/properties/v3/list?x=1",
      "realty-in-us4.p.rapidapi.com/",
    ]) {
      process.env.RAPIDAPI_HOST = pasted;
      expect(getConfig(), pasted).toMatchObject({ rapidApiHost: "realty-in-us4.p.rapidapi.com", rapidApiHostRejected: undefined });
    }
  });

  it("never sends the key anywhere but a RapidAPI gateway host", () => {
    for (const bad of [
      "example.com",
      "rapidapi.com",
      "realty-in-us4.rapidapi.com",
      "realty-in-us4.p.rapidapi.com.example.com",
      "example.com/realty-in-us4.p.rapidapi.com",
      "example.com?x=.p.rapidapi.com",
      "user@realty-in-us4.p.rapidapi.com",
      "evil.com#.p.rapidapi.com",
      "a.b.p.rapidapi.com",
      "-bad.p.rapidapi.com",
      ".p.rapidapi.com",
      "realty in us4.p.rapidapi.com",
      "realty-in-us4.p.rapidapi.com:8443",
      "realty-in-us4",
    ]) {
      process.env.RAPIDAPI_HOST = bad;
      const config = getConfig();
      expect(config.rapidApiHost, bad).toBe(DEFAULT_RAPIDAPI_HOST);
      expect(config.rapidApiHostRejected, bad).toBe(bad);
    }
  });
});

describe("OVERPASS_URLS", () => {
  it("splits, trims and keeps only https endpoints", () => {
    process.env.OVERPASS_URLS = " https://a.test/api , http://insecure.test/api,,https://b.test/api ";
    expect(getConfig().overpassUrls).toEqual(["https://a.test/api", "https://b.test/api"]);
  });

  it("falls back to the defaults when every entry is rejected", () => {
    process.env.OVERPASS_URLS = "http://a.test";
    expect(getConfig().overpassUrls.length).toBeGreaterThan(0);
    expect(getConfig().overpassUrls.every((url) => url.startsWith("https://"))).toBe(true);
  });

  it("uses a custom user agent when set", () => {
    process.env.HTTP_USER_AGENT = "me/1.0 (me@example.com)";
    expect(getConfig().userAgent).toBe("me/1.0 (me@example.com)");
  });
});
