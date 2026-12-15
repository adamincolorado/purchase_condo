import { describe, expect, it } from "vitest";
import { DEFAULT_SEARCH, LIMITS } from "../defaults";
import {
  AREAS_BATCH_SIZE,
  ANALYSES_LOOKUP_MAX,
  GEO_BATCH_SIZE,
  analysesRequestSchema,
  analyzeRequestSchema,
  areasRequestSchema,
  geoRequestSchema,
  loginRequestSchema,
  safetyRequestSchema,
  searchParamsSchema,
  searchRequestSchema,
} from "./contracts";

const valid = DEFAULT_SEARCH;

describe("searchParamsSchema", () => {
  it("accepts the default search", () => {
    expect(searchParamsSchema.safeParse(valid).success).toBe(true);
  });

  it.each(["1234", "123456", "abcde", "12 45", "1234a", "", " 44077", "44077\n", "٤٤٠٧٧"])("rejects ZIP %j", (zip) => {
    expect(searchParamsSchema.safeParse({ ...valid, zip }).success).toBe(false);
  });

  it("rejects a non-string ZIP", () => {
    expect(searchParamsSchema.safeParse({ ...valid, zip: 44077 }).success).toBe(false);
  });

  it("rejects an inverted price range with a clear message", () => {
    const result = searchParamsSchema.safeParse({ ...valid, minPrice: 300_000, maxPrice: 200_000 });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe("Maximum price must be at least the minimum price");
  });

  it("accepts equal min and max price", () => {
    expect(searchParamsSchema.safeParse({ ...valid, minPrice: 200_000, maxPrice: 200_000 }).success).toBe(true);
  });

  it("enforces price and radius bounds", () => {
    expect(searchParamsSchema.safeParse({ ...valid, minPrice: -1 }).success).toBe(false);
    expect(searchParamsSchema.safeParse({ ...valid, maxPrice: LIMITS.price.max + 1 }).success).toBe(false);
    expect(searchParamsSchema.safeParse({ ...valid, minPrice: 0, maxPrice: LIMITS.price.max }).success).toBe(true);
    expect(searchParamsSchema.safeParse({ ...valid, radiusMiles: 0.5 }).success).toBe(false);
    expect(searchParamsSchema.safeParse({ ...valid, radiusMiles: 51 }).success).toBe(false);
    expect(searchParamsSchema.safeParse({ ...valid, radiusMiles: 1 }).success).toBe(true);
    expect(searchParamsSchema.safeParse({ ...valid, radiusMiles: 50 }).success).toBe(true);
    expect(searchParamsSchema.safeParse({ ...valid, radiusMiles: 7.5 }).success).toBe(true);
  });

  it("requires integer prices", () => {
    expect(searchParamsSchema.safeParse({ ...valid, minPrice: 150_000.5 }).success).toBe(false);
  });

  it("rejects NaN and Infinity", () => {
    expect(searchParamsSchema.safeParse({ ...valid, radiusMiles: Number.NaN }).success).toBe(false);
    expect(searchParamsSchema.safeParse({ ...valid, maxPrice: Number.POSITIVE_INFINITY }).success).toBe(false);
  });

  it("validates property types", () => {
    expect(searchParamsSchema.safeParse({ ...valid, propertyTypes: [] }).success).toBe(false);
    expect(searchParamsSchema.safeParse({ ...valid, propertyTypes: ["castle"] }).success).toBe(false);
    expect(searchParamsSchema.safeParse({ ...valid, propertyTypes: ["condo", "land"] }).success).toBe(true);
  });

  // Doubtful: duplicates are accepted, so the array bound (.max(9)) can be reached
  // with repeated values and the duplicates reach the provider query.
  it("rejects duplicate property types", () => {
    expect(searchParamsSchema.safeParse({ ...valid, propertyTypes: ["condo", "condo"] }).success).toBe(false);
  });

  it("rejects missing fields", () => {
    const { zip: _zip, ...rest } = valid;
    void _zip;
    expect(searchParamsSchema.safeParse(rest).success).toBe(false);
  });
});

describe("searchRequestSchema", () => {
  it("accepts params with optional refresh", () => {
    expect(searchRequestSchema.safeParse({ params: valid }).success).toBe(true);
    expect(searchRequestSchema.safeParse({ params: valid, refresh: true }).success).toBe(true);
    expect(searchRequestSchema.safeParse({ params: valid, refresh: "yes" }).success).toBe(false);
  });
});

const point = (i: number) => ({ id: `p${i}`, lat: 41.7, lng: -81.2 });

describe("geoRequestSchema", () => {
  it("accepts a full batch and rejects an oversized or empty one", () => {
    expect(geoRequestSchema.safeParse({ points: Array.from({ length: GEO_BATCH_SIZE }, (_, i) => point(i)) }).success).toBe(true);
    expect(geoRequestSchema.safeParse({ points: Array.from({ length: GEO_BATCH_SIZE + 1 }, (_, i) => point(i)) }).success).toBe(false);
    expect(geoRequestSchema.safeParse({ points: [] }).success).toBe(false);
  });

  it("rejects out-of-range coordinates and bad ids", () => {
    expect(geoRequestSchema.safeParse({ points: [{ ...point(1), lat: 91 }] }).success).toBe(false);
    expect(geoRequestSchema.safeParse({ points: [{ ...point(1), lat: -90.01 }] }).success).toBe(false);
    expect(geoRequestSchema.safeParse({ points: [{ ...point(1), lng: 180.5 }] }).success).toBe(false);
    expect(geoRequestSchema.safeParse({ points: [{ ...point(1), lng: Number.NaN }] }).success).toBe(false);
    expect(geoRequestSchema.safeParse({ points: [{ ...point(1), id: "" }] }).success).toBe(false);
    expect(geoRequestSchema.safeParse({ points: [{ ...point(1), id: "x".repeat(201) }] }).success).toBe(false);
    expect(geoRequestSchema.safeParse({ points: [{ ...point(1), lat: 90, lng: -180 }] }).success).toBe(true);
  });
});

describe("areasRequestSchema", () => {
  // The areas route takes the signed listings themselves, so the place names it uses are the server's own.
  const item = (i: number) => ({ sig: `sig${i}`, id: `id${i}`, address: { city: "Painesville", state: "OH", zip: "44077" } });

  it("accepts a full batch of signed listings and rejects an empty or oversize one", () => {
    expect(areasRequestSchema.safeParse({ items: Array.from({ length: AREAS_BATCH_SIZE }, (_, i) => item(i)) }).success).toBe(true);
    expect(areasRequestSchema.safeParse({ items: Array.from({ length: AREAS_BATCH_SIZE + 1 }, (_, i) => item(i)) }).success).toBe(false);
    expect(areasRequestSchema.safeParse({ items: [] }).success).toBe(false);
    expect(areasRequestSchema.safeParse({}).success).toBe(false);
  });

  it("requires a signature on every item and keeps the other fields", () => {
    const parsed = areasRequestSchema.safeParse({ items: [item(1)] });
    expect(parsed.data?.items[0]).toEqual(item(1));
    expect(areasRequestSchema.safeParse({ items: [{ ...item(1), sig: "" }] }).success).toBe(false);
    expect(areasRequestSchema.safeParse({ items: [{ id: "id1" }] }).success).toBe(false);
    expect(areasRequestSchema.safeParse({ items: [item(1), "nope"] }).success).toBe(false);
  });

  it("no longer accepts unsigned points typed by the browser", () => {
    const typed = { ...point(1), city: "Painesville", state: "OH", zip: "44077" };
    expect(areasRequestSchema.safeParse({ points: [typed] }).success).toBe(false);
  });
});

describe("analysesRequestSchema", () => {
  it("bounds the id list", () => {
    expect(analysesRequestSchema.safeParse({ ids: ["a"] }).success).toBe(true);
    expect(analysesRequestSchema.safeParse({ ids: Array.from({ length: ANALYSES_LOOKUP_MAX }, (_, i) => `id${i}`) }).success).toBe(true);
    expect(analysesRequestSchema.safeParse({ ids: Array.from({ length: ANALYSES_LOOKUP_MAX + 1 }, (_, i) => `id${i}`) }).success).toBe(false);
    expect(analysesRequestSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(analysesRequestSchema.safeParse({ ids: [""] }).success).toBe(false);
    expect(analysesRequestSchema.safeParse({ ids: ["x".repeat(201)] }).success).toBe(false);
  });
});

describe("signed objects (safety / analyze)", () => {
  it("require a non-empty sig but keep unknown fields", () => {
    const parsed = safetyRequestSchema.safeParse({ area: { sig: "s", extra: { deep: 1 } } });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.area).toEqual({ sig: "s", extra: { deep: 1 } });
    expect(safetyRequestSchema.safeParse({ area: { extra: 1 } }).success).toBe(false);
    expect(safetyRequestSchema.safeParse({ area: { sig: "" } }).success).toBe(false);
    expect(safetyRequestSchema.safeParse({ area: "nope" }).success).toBe(false);
  });

  it("analyze accepts nullable geo/area/safety but requires an item", () => {
    const signed = { sig: "s" };
    expect(analyzeRequestSchema.safeParse({ item: signed, geo: null, area: null, safety: null }).success).toBe(true);
    expect(analyzeRequestSchema.safeParse({ item: signed, geo: signed, area: signed, safety: signed, force: true }).success).toBe(true);
    expect(analyzeRequestSchema.safeParse({ item: null, geo: null, area: null, safety: null }).success).toBe(false);
    expect(analyzeRequestSchema.safeParse({ item: signed }).success).toBe(false);
  });

  it("accept the timestamp of the result a forced run replaces, as a short string only", () => {
    const signed = { sig: "s" };
    const stamp = "2026-12-15T18:00:00.000Z";
    const analyze = { item: signed, geo: null, area: null, safety: null, force: true };
    expect(analyzeRequestSchema.safeParse({ ...analyze, replaces: stamp }).data?.replaces).toBe(stamp);
    expect(analyzeRequestSchema.safeParse(analyze).data?.replaces).toBeUndefined();
    expect(analyzeRequestSchema.safeParse({ ...analyze, replaces: "x".repeat(41) }).success).toBe(false);
    expect(analyzeRequestSchema.safeParse({ ...analyze, replaces: 1_700_000_000 }).success).toBe(false);
    expect(analyzeRequestSchema.safeParse({ ...analyze, replaces: null }).success).toBe(false);

    expect(safetyRequestSchema.safeParse({ area: signed, refresh: true, replaces: stamp }).data?.replaces).toBe(stamp);
    expect(safetyRequestSchema.safeParse({ area: signed, replaces: "x".repeat(41) }).success).toBe(false);
    expect(safetyRequestSchema.safeParse({ area: signed, replaces: 5 }).success).toBe(false);
  });
});

describe("loginRequestSchema", () => {
  it("accepts 1 to 500 characters", () => {
    expect(loginRequestSchema.safeParse({ password: "x" }).success).toBe(true);
    expect(loginRequestSchema.safeParse({ password: "x".repeat(500) }).success).toBe(true);
    expect(loginRequestSchema.safeParse({ password: "x".repeat(501) }).success).toBe(false);
    expect(loginRequestSchema.safeParse({ password: "" }).success).toBe(false);
    expect(loginRequestSchema.safeParse({}).success).toBe(false);
    expect(loginRequestSchema.safeParse({ password: 1234 }).success).toBe(false);
  });
});
