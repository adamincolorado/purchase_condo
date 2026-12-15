import { describe, expect, it } from "vitest";
import type { Listing } from "../types";
import {
  buildMarketContext,
  compDistanceScore,
  computeMarketStats,
  createMarketContextBuilder,
  listingFingerprint,
  MAX_COMPS,
  median,
  percentileRank,
  pricePerSqft,
  quantile,
} from "./market";
import type { SoldComp } from "./source";

const BASE_LOCATION = { lat: 41.7079, lng: -81.199 };

function listing(id: string, overrides: Partial<Listing> = {}): Listing {
  return {
    id,
    source: "sample",
    sourceId: id,
    url: null,
    status: "for_sale",
    address: { line: `${id} Main St`, unit: null, city: "Painesville", state: "OH", zip: "44077", county: null, neighborhood: null },
    location: BASE_LOCATION,
    distanceMiles: 0,
    price: 200_000,
    propertyType: "condo",
    rawPropertyType: "condos",
    beds: 2,
    baths: 2,
    sqft: 1000,
    lotSqft: null,
    yearBuilt: 1995,
    stories: 1,
    garageSpaces: 1,
    hoaFeeMonthly: 250,
    taxAnnual: 2500,
    listDate: "2026-11-01",
    daysOnMarket: 30,
    priceReduction: null,
    description: "Text",
    features: [],
    photos: ["/a.svg"],
    photoCount: 1,
    detailsComplete: true,
    brokerage: null,
    fetchedAt: "2026-12-15T00:00:00.000Z",
    ...overrides,
  };
}

function sold(id: string, overrides: Partial<SoldComp> = {}): SoldComp {
  return {
    id,
    address: `${id} Sold St`,
    city: "Painesville",
    price: 190_000,
    sqft: 1000,
    beds: 2,
    baths: 2,
    yearBuilt: 1995,
    hoaFeeMonthly: 250,
    propertyType: "condo",
    location: BASE_LOCATION,
    soldDate: "2026-10-01",
    ...overrides,
  };
}

/** A point `miles` north of the base location. */
function north(miles: number) {
  return { lat: BASE_LOCATION.lat + miles / 69.05, lng: BASE_LOCATION.lng };
}

describe("statistics helpers", () => {
  it("quantile interpolates and handles tiny inputs", () => {
    expect(quantile([], 0.5)).toBeNull();
    expect(quantile([7], 0.25)).toBe(7);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([10, 20, 30, 40, 50], 0.25)).toBe(20);
  });

  it("median ignores nulls", () => {
    expect(median([null, 3, 1, null, 2])).toBe(2);
    expect(median([null])).toBeNull();
  });

  it("pricePerSqft is null without a usable size", () => {
    expect(pricePerSqft({ price: 200_000, sqft: 1000 })).toBe(200);
    expect(pricePerSqft({ price: 200_000, sqft: null })).toBeNull();
    expect(pricePerSqft({ price: 200_000, sqft: 0 })).toBeNull();
  });

  it("percentileRank uses mid-ranks so ties sit in the middle", () => {
    expect(percentileRank(100, [100, 200, 300, 400, 500])).toBe(10);
    expect(percentileRank(500, [100, 200, 300, 400, 500])).toBe(90);
    expect(percentileRank(150, [150, 150, 150, 150, 150])).toBe(50);
    expect(percentileRank(1, [])).toBeNull();
  });
});

describe("computeMarketStats", () => {
  it("summarizes a pool", () => {
    const pool = [
      listing("a", { price: 150_000, sqft: 1000, hoaFeeMonthly: 200, yearBuilt: 1980, daysOnMarket: 10 }),
      listing("b", { price: 200_000, sqft: 1000, hoaFeeMonthly: null, yearBuilt: 1990, daysOnMarket: 20 }),
      listing("c", { price: 250_000, sqft: null, hoaFeeMonthly: 300, yearBuilt: 2000, daysOnMarket: null }),
      listing("d", { price: 300_000, sqft: 1500, hoaFeeMonthly: 400, yearBuilt: 2010, daysOnMarket: 40 }),
    ];
    expect(computeMarketStats(pool)).toEqual({
      sampleSize: 4,
      medianPrice: 225_000,
      medianPricePerSqft: 200,
      p25PricePerSqft: 175,
      p75PricePerSqft: 200,
      medianSqft: 1000,
      medianHoaFeeMonthly: 300,
      medianYearBuilt: 1995,
      medianDaysOnMarket: 20,
    });
  });

  it("returns nulls for an empty pool", () => {
    const stats = computeMarketStats([]);
    expect(stats.sampleSize).toBe(0);
    expect(stats.medianPrice).toBeNull();
    expect(stats.medianPricePerSqft).toBeNull();
  });
});

describe("market context", () => {
  const pool = [
    listing("p1", { price: 160_000, sqft: 1000 }),
    listing("p2", { price: 180_000, sqft: 1000 }),
    listing("p3", { price: 200_000, sqft: 1000 }),
    listing("p4", { price: 220_000, sqft: 1000 }),
    listing("p5", { price: 240_000, sqft: 1000, address: { ...listing("x").address, city: "Mentor" } }),
  ];

  it("ranks the listing's $/sqft within the pool", () => {
    const ctx = buildMarketContext(pool[0], pool);
    expect(ctx.pricePerSqft).toBe(160);
    expect(ctx.pricePerSqftPercentile).toBe(10);
    expect(ctx.pool.sampleSize).toBe(5);
  });

  it("leaves the percentile null for a listing without sqft or a pool with fewer than 5 sizes", () => {
    const noSize = listing("p6", { sqft: null });
    expect(buildMarketContext(noSize, [...pool, noSize]).pricePerSqftPercentile).toBeNull();
    const small = pool.slice(0, 3).concat(listing("q", { sqft: null }), listing("r", { sqft: null }));
    expect(buildMarketContext(small[0], small).pricePerSqftPercentile).toBeNull();
  });

  it("counts the subject in the percentile population even when it is not in the pool", () => {
    const outsider = listing("out", { price: 300_000, sqft: 1000 });
    expect(buildMarketContext(outsider, pool).pricePerSqftPercentile).toBe(92);
  });

  it("reports same-city stats only with at least 4 listings in the city", () => {
    expect(buildMarketContext(pool[0], pool).sameCity?.sampleSize).toBe(4);
    expect(buildMarketContext(pool[4], pool).sameCity).toBeNull();
    expect(buildMarketContext(pool[0], pool.slice(0, 3)).sameCity).toBeNull();
  });

  it("never lists a listing as its own comp, nor a sold record of the same property", () => {
    const subject = pool[0];
    const ctx = buildMarketContext(subject, pool, [sold(subject.id), sold("s-other")]);
    const ids = ctx.comps.map((c) => c.id);
    expect(ids).not.toContain(subject.id);
    expect(ids).toContain("s-other");
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps identical listings with different ids as comps of each other", () => {
    const a = listing("twin-a");
    const b = listing("twin-b");
    const ctx = buildMarketContext(a, [a, b]);
    expect(ctx.comps.map((c) => c.id)).toEqual(["twin-b"]);
    expect(ctx.comps[0].distanceMiles).toBe(0);
    expect(ctx.pricePerSqftPercentile).toBeNull();
  });

  it("returns no comps for a pool of one", () => {
    const only = listing("only");
    const ctx = buildMarketContext(only, [only]);
    expect(ctx.comps).toEqual([]);
    expect(ctx.pool.sampleSize).toBe(1);
  });

  it("ranks by similarity and caps at 6", () => {
    const subject = listing("subject", { sqft: 1000, beds: 2, yearBuilt: 1995 });
    const near = listing("near-similar", { location: north(0.5) });
    const farSimilar = listing("far-similar", { location: north(4) });
    const nearHuge = listing("near-huge", { location: north(0.2), sqft: 1800, beds: 3 });
    const filler = Array.from({ length: 8 }, (_, i) => listing(`f${i}`, { location: north(6 + i) }));
    const ctx = buildMarketContext(subject, [subject, near, farSimilar, nearHuge, ...filler]);
    expect(ctx.comps).toHaveLength(MAX_COMPS);
    // The much larger unit next door ranks behind similar units miles away.
    expect(ctx.comps.map((c) => c.id)).toEqual(["near-similar", "far-similar", "f0", "f1", "near-huge", "f2"]);
    expect(ctx.comps[0].distanceMiles).toBeCloseTo(0.5, 1);
  });

  it("only draws active listings from the pool, plus sold comps with their sale date", () => {
    const subject = listing("subject");
    const pending = listing("pending", { status: "pending" });
    const ctx = buildMarketContext(subject, [subject, pending], [sold("s1")]);
    expect(ctx.comps.map((c) => [c.id, c.status, c.soldDate])).toEqual([["s1", "sold", "2026-10-01"]]);
    expect(ctx.pool.sampleSize).toBe(2);
  });

  it("penalizes sizes outside the 30% window and unknown values", () => {
    const subject = { sqft: 1000, beds: 2, yearBuilt: 1995, propertyType: "condo" as const };
    const same = { sqft: 1000, beds: 2, yearBuilt: 1995, propertyType: "condo" as const };
    expect(compDistanceScore(subject, same, 1)).toBe(1);
    expect(compDistanceScore(subject, { ...same, sqft: 1250 }, 1)).toBeCloseTo(2.25);
    expect(compDistanceScore(subject, { ...same, sqft: 1400 }, 1)).toBeCloseTo(6);
    expect(compDistanceScore(subject, { ...same, sqft: null }, 1)).toBeCloseTo(2.5);
    expect(compDistanceScore(subject, { ...same, propertyType: "apartment" }, 1)).toBe(2);
  });

  it("builder output matches the single-listing helper", () => {
    const build = createMarketContextBuilder(pool, []);
    expect(build(pool[2])).toEqual(buildMarketContext(pool[2], pool));
  });
});

describe("listingFingerprint", () => {
  const base = listing("fp", { photoCount: 12, photos: ["/1.svg"], description: null, detailsComplete: false });

  it("is stable across fields that tick or that enrichment adds", () => {
    const fp = listingFingerprint(base);
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
    expect(
      listingFingerprint({
        ...base,
        fetchedAt: "2027-01-01T00:00:00.000Z",
        daysOnMarket: 99,
        description: "Full text from the detail call",
        photos: Array.from({ length: 12 }, (_, i) => `/${i}.svg`),
        taxAnnual: 3100,
        features: ["pool"],
        detailsComplete: true,
        distanceMiles: 4.2,
      }),
    ).toBe(fp);
  });

  it("is independent of object key order", () => {
    const reordered = Object.fromEntries(Object.entries(base).reverse()) as unknown as Listing;
    expect(listingFingerprint(reordered)).toBe(listingFingerprint(base));
  });

  it("changes when an analysis-relevant field changes", () => {
    const fp = listingFingerprint(base);
    for (const change of [
      { price: 199_000 },
      { status: "pending" as const },
      { sqft: 1001 },
      { beds: 3 },
      { baths: 1.5 },
      { hoaFeeMonthly: 260 },
      { yearBuilt: 1996 },
      { photoCount: 13 },
    ]) {
      expect(listingFingerprint({ ...base, ...change })).not.toBe(fp);
    }
  });
});
