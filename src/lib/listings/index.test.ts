import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/server";
import { DEFAULT_SEARCH } from "../defaults";
import { isSampleListingId, sampleAreaForListing, sampleListings } from "../sample/listings";
import { SAMPLE_AREAS } from "../sample/areas";
import { setStoreForTests, Store } from "../store";
import { MemoryBackend } from "../store/memory";
import { getProviderInfo, loadListingDetails, searchListings } from "./index";
import { mockFetch, realtorRow, searchBody } from "./realtor/test-fixtures";
import { SAMPLE_COVERAGE_WARNING } from "./sample-source";

beforeEach(() => {
  setStoreForTests(new Store(new MemoryBackend()));
  vi.stubEnv("LISTINGS_PROVIDER", "");
  vi.stubEnv("RAPIDAPI_KEY", "");
  vi.stubEnv("SEARCH_CACHE_HOURS", "");
  vi.stubEnv("LISTINGS_SOLD_COMPS", "");
});

afterEach(() => {
  setStoreForTests(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("provider selection", () => {
  it("uses the sample data with no keys", () => {
    expect(getProviderInfo()).toMatchObject({ id: "sample", isDemo: true });
  });

  it("uses realtor when RAPIDAPI_KEY is set", () => {
    vi.stubEnv("RAPIDAPI_KEY", "test-key");
    expect(getProviderInfo()).toMatchObject({ id: "realtor", isDemo: false });
  });

  it("honors LISTINGS_PROVIDER over the key", () => {
    vi.stubEnv("RAPIDAPI_KEY", "test-key");
    vi.stubEnv("LISTINGS_PROVIDER", "sample");
    expect(getProviderInfo().id).toBe("sample");
  });

  it("reports not_configured when realtor is forced without a key", async () => {
    vi.stubEnv("LISTINGS_PROVIDER", "realtor");
    expect(getProviderInfo().id).toBe("realtor");
    await expect(searchListings(DEFAULT_SEARCH)).rejects.toMatchObject({ code: "not_configured" });
  });
});

describe("searchListings with the sample provider", () => {
  it("returns the default demo search with every skip counter exercised", async () => {
    const result = await searchListings(DEFAULT_SEARCH);
    expect(result.provider).toMatchObject({ id: "sample", isDemo: true });
    expect(result.center).toMatchObject({ lat: 41.7079, lng: -81.199, label: "Painesville, OH 44077" });
    expect(result.listings).toHaveLength(19);
    expect(result.poolSize).toBe(23);
    expect(result.skipped).toEqual({
      noCoordinates: 1,
      outsideRadius: 2,
      wrongType: 3,
      outsideBudget: 3,
      underContract: 1,
    });
    expect(result.warnings).toEqual([]);
    const distances = result.listings.map((l) => l.listing.distanceMiles);
    expect([...distances].sort((a, b) => a - b)).toEqual(distances);
    for (const item of result.listings) {
      expect(item.listing.distanceMiles).toBeLessThanOrEqual(10);
      expect(item.listing.price).toBeGreaterThanOrEqual(150_000);
      expect(item.listing.price).toBeLessThanOrEqual(250_000);
      expect(["condo", "apartment", "coop"]).toContain(item.listing.propertyType);
      expect(item.market.comps.length).toBeGreaterThan(0);
      expect(item.market.comps.map((c) => c.id)).not.toContain(item.listing.id);
    }
    expect(result.listings.some((l) => l.market.comps.some((c) => c.status === "sold"))).toBe(true);
  });

  it("honors radius, budget and type through the shared path", async () => {
    const wide = await searchListings({ ...DEFAULT_SEARCH, radiusMiles: 15 });
    expect(wide.skipped.outsideRadius).toBe(0);
    expect(wide.listings).toHaveLength(21);

    const townhouses = await searchListings({ ...DEFAULT_SEARCH, propertyTypes: ["townhouse"] });
    expect(townhouses.listings.map((l) => l.listing.propertyType)).toEqual(["townhouse", "townhouse"]);

    const cheap = await searchListings({ ...DEFAULT_SEARCH, minPrice: 100_000, maxPrice: 160_000 });
    expect(cheap.listings.every((l) => l.listing.price <= 160_000)).toBe(true);
    expect(cheap.listings.map((l) => l.listing.id)).toContain("sample:brindlewood-ct-3");
  });

  it("returns nothing plus a warning far from the demo area", async () => {
    const result = await searchListings({ ...DEFAULT_SEARCH, zip: "90210" });
    expect(result.listings).toEqual([]);
    expect(result.poolSize).toBe(0);
    expect(result.warnings).toEqual([SAMPLE_COVERAGE_WARNING]);
    expect(result.center.label).toBe("Beverly Hills, CA 90210");
  });

  it("rejects an unknown ZIP as a bad request", async () => {
    await expect(searchListings({ ...DEFAULT_SEARCH, zip: "00000" })).rejects.toBeInstanceOf(ApiError);
    await expect(searchListings({ ...DEFAULT_SEARCH, zip: "00000" })).rejects.toMatchObject({ code: "bad_request" });
  });

  // Caching of real searches is covered in realtor/source.test.ts.
  it("never serves demo results from the cache", async () => {
    const first = await searchListings(DEFAULT_SEARCH);
    expect(first.cached).toBe(false);
    const second = await searchListings({ ...DEFAULT_SEARCH, propertyTypes: ["coop", "apartment", "condo"] });
    expect(second.cached).toBe(false);
    expect(second.listings.map((item) => item.listing.id)).toEqual(first.listings.map((item) => item.listing.id));
  });

  it("does not cache when SEARCH_CACHE_HOURS is 0", async () => {
    vi.stubEnv("SEARCH_CACHE_HOURS", "0");
    await searchListings(DEFAULT_SEARCH);
    expect((await searchListings(DEFAULT_SEARCH)).cached).toBe(false);
  });

  it("loadListingDetails is a no-op for sample listings", async () => {
    const { listings } = await searchListings(DEFAULT_SEARCH);
    const listing = listings[0].listing;
    expect(await loadListingDetails(listing)).toBe(listing);
  });
});

describe("sample data set", () => {
  const all = sampleListings(new Date("2026-12-15T00:00:00Z"));

  it("is clearly fictional and well formed", () => {
    expect(all.length).toBeGreaterThanOrEqual(26);
    expect(new Set(all.map((l) => l.id)).size).toBe(all.length);
    for (const l of all) {
      expect(l.id).toBe(`sample:${l.sourceId}`);
      expect(l.url).toBeNull();
      expect(l.brokerage).toBe("Sample data - not a real listing");
      expect(l.photos.length).toBeGreaterThanOrEqual(5);
      expect(l.photos.length).toBeLessThanOrEqual(9);
      expect(l.photos.every((p) => /^\/demo\/photos\/[a-z]+-[abc]\.svg$/.test(p))).toBe(true);
      expect(l.photoCount).toBe(l.photos.length);
      expect(l.detailsComplete).toBe(true);
      const words = l.description?.split(/\s+/).length ?? 0;
      expect(words).toBeGreaterThanOrEqual(60);
      expect(words).toBeLessThanOrEqual(120);
    }
  });

  it("resolves list dates relative to now", () => {
    const later = sampleListings(new Date("2027-03-01T00:00:00Z"));
    expect(later[0].daysOnMarket).toBe(all[0].daysOnMarket);
    expect(later[0].listDate).not.toBe(all[0].listDate);
  });

  it("maps every listing to a demo area, including oldDepot and millbrook", () => {
    const areas = all.map((l) => sampleAreaForListing(l.id)?.area.key);
    expect(areas.every(Boolean)).toBe(true);
    expect(areas.filter((k) => k === SAMPLE_AREAS.oldDepot.key).length).toBeGreaterThanOrEqual(3);
    expect(areas).toContain(SAMPLE_AREAS.millbrook.key);
    expect(sampleAreaForListing(all[0].id)?.tractGeoid).toBeNull();
    expect(isSampleListingId(all[0].id)).toBe(true);
    expect(isSampleListingId("sample:nope")).toBe(false);
    expect(isSampleListingId("realtor:1")).toBe(false);
    expect(sampleAreaForListing("realtor:1")).toBeNull();
  });
});

describe("searchListings with the realtor provider", () => {
  it("runs the adapter through the shared path and caches per provider", async () => {
    vi.stubEnv("RAPIDAPI_KEY", "test-key");
    vi.stubEnv("LISTINGS_SOLD_COMPS", "0");
    const { calls } = mockFetch(() => json200());
    const result = await searchListings(DEFAULT_SEARCH);
    expect(result.provider.id).toBe("realtor");
    expect(result.listings.map((l) => l.listing.id)).toEqual(["realtor:1"]);
    expect(calls).toHaveLength(1);
    const again = await searchListings(DEFAULT_SEARCH);
    expect(again.cached).toBe(true);
    expect(calls).toHaveLength(1);
  });
});

function json200(): Response {
  return new Response(JSON.stringify(searchBody([realtorRow({ id: "1" })])), { status: 200 });
}
