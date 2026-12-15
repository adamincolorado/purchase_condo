import { describe, expect, it } from "vitest";
import { DEFAULT_SEARCH } from "../defaults";
import type { SearchParams } from "../types";
import { resolveCenter } from "./geo";
import { assembleSearchResult, dedupeById, normalizeParams, paramsHash, partitionListings, poolBandFor } from "./search";
import type { SourceListing } from "./source";
import { SAMPLE_INFO } from "./sample-source";

const center = resolveCenter("44077");
const params: SearchParams = { ...DEFAULT_SEARCH };

function north(miles: number) {
  return { lat: center.lat + miles / 69.05, lng: center.lng };
}

function row(id: string, overrides: Partial<SourceListing> = {}): SourceListing {
  return {
    id,
    source: "sample",
    sourceId: id,
    url: null,
    status: "for_sale",
    address: { line: `${id} St`, unit: null, city: "Painesville", state: "OH", zip: "44077", county: null, neighborhood: null },
    location: north(1),
    price: 200_000,
    propertyType: "condo",
    rawPropertyType: "condos",
    beds: 2,
    baths: 1,
    sqft: 1000,
    lotSqft: null,
    yearBuilt: 1990,
    stories: 1,
    garageSpaces: null,
    hoaFeeMonthly: 200,
    taxAnnual: null,
    listDate: null,
    daysOnMarket: null,
    priceReduction: null,
    description: null,
    features: [],
    photos: [],
    photoCount: 0,
    detailsComplete: true,
    brokerage: null,
    fetchedAt: "2026-12-15T00:00:00.000Z",
    ...overrides,
  };
}

describe("params", () => {
  it("normalizes type order and duplicates so equivalent searches hash alike", () => {
    const a = { ...params, propertyTypes: ["coop", "condo", "apartment", "condo"] } as SearchParams;
    expect(normalizeParams(a).propertyTypes).toEqual(["apartment", "condo", "coop"]);
    expect(paramsHash(a)).toBe(paramsHash(params));
    expect(paramsHash({ ...params, radiusMiles: 11 })).not.toBe(paramsHash(params));
  });

  it("widens the pool band to 0.6x min .. 1.5x max", () => {
    expect(poolBandFor(params)).toEqual({ min: 90_000, max: 375_000 });
    expect(poolBandFor({ minPrice: 0, maxPrice: 100_001 })).toEqual({ min: 0, max: 150_002 });
  });
});

describe("partitionListings", () => {
  it("counts every skip reason once and keeps the pool wider than the results", () => {
    const rows = [
      row("ok-near", { location: north(0.5) }),
      row("ok-far", { location: north(9.5) }),
      row("no-coords", { location: null }),
      row("outside-radius", { location: north(10.5) }),
      row("townhouse", { propertyType: "townhouse" }),
      row("cheap-in-pool", { price: 120_000 }),
      row("pricey-in-pool", { price: 300_000 }),
      row("way-too-cheap", { price: 50_000 }),
      row("way-too-pricey", { price: 400_000 }),
      row("pending", { status: "pending" }),
      row("contingent", { status: "contingent" }),
      row("coming-soon", { status: "coming_soon" }),
      row("unknown-status", { status: "other" }),
    ];
    const { results, pool, skipped } = partitionListings(rows, params, center);
    expect(results.map((l) => l.id)).toEqual(["ok-near", "coming-soon", "ok-far"]);
    expect(pool.map((l) => l.id).sort()).toEqual(
      ["cheap-in-pool", "coming-soon", "contingent", "ok-far", "ok-near", "pending", "pricey-in-pool"].sort(),
    );
    expect(skipped).toEqual({
      noCoordinates: 1,
      outsideRadius: 1,
      wrongType: 1,
      outsideBudget: 4,
      underContract: 3,
    });
    expect(results[0].distanceMiles).toBeCloseTo(0.5, 1);
  });

  it("includes the exact budget edges", () => {
    const rows = [row("min", { price: 150_000 }), row("max", { price: 250_000 })];
    expect(partitionListings(rows, params, center).results).toHaveLength(2);
  });

  it("deduplicates by id, preferring the copy that has coordinates", () => {
    const rows = [row("dup", { location: null }), row("dup", { description: "x" }), row("dup", { location: null })];
    expect(dedupeById(rows)).toHaveLength(1);
    const { results, skipped } = partitionListings(rows, params, center);
    expect(results.map((l) => l.id)).toEqual(["dup"]);
    expect(skipped.noCoordinates).toBe(0);
  });
});

describe("assembleSearchResult", () => {
  it("attaches market context and fingerprints, and filters sold comps to the search", () => {
    const rows = [
      row("a", { price: 180_000, location: north(1) }),
      row("b", { price: 220_000, location: north(2) }),
      row("pool-only", { price: 300_000, location: north(3) }),
    ];
    const soldNear = {
      id: "s-near",
      address: "1 Sold St",
      city: "Painesville",
      price: 190_000,
      sqft: 1000,
      beds: 2,
      baths: 1,
      yearBuilt: 1990,
      hoaFeeMonthly: 200,
      propertyType: "condo" as const,
      location: north(1.5),
      soldDate: "2026-11-01",
    };
    const soldFar = { ...soldNear, id: "s-far", location: north(20) };
    const soldHouse = { ...soldNear, id: "s-house", propertyType: "single_family" as const };
    const result = assembleSearchResult({
      params,
      center,
      provider: SAMPLE_INFO,
      batch: { listings: rows, soldComps: [soldNear, soldFar, soldHouse], warnings: ["w", "w"] },
      fetchedAt: "2026-12-15T00:00:00.000Z",
    });
    expect(result.listings.map((l) => l.listing.id)).toEqual(["a", "b"]);
    expect(result.poolSize).toBe(3);
    expect(result.warnings).toEqual(["w"]);
    expect(result.cached).toBe(false);
    expect(result.center.label).toBe("Painesville, OH 44077");
    const comps = result.listings[0].market.comps.map((c) => c.id);
    expect(comps).toContain("s-near");
    expect(comps).toContain("pool-only");
    expect(comps).not.toContain("s-far");
    expect(comps).not.toContain("s-house");
    expect(result.listings[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(result.listings[0].market.pool.sampleSize).toBe(3);
  });
});
