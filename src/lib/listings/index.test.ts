import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/server";
import type { ListingSearchResult } from "../modules";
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

/** The three properties on the demo realtor's list that are for sale. */
const DEMO_PICK_IDS = ["sample:bellwether-pointe-301", "sample:glenhaven-pointe-402", "sample:larkspur-commons-2b"];
/** The only one of them the default search does not find by itself: it is above the budget. */
const ABOVE_BUDGET_PICK = "sample:glenhaven-pointe-402";

/** The results without the named listings: what the search's own rules produced when those were only added for the realtor. */
function without(result: ListingSearchResult, ids: readonly string[]): ListingSearchResult["listings"] {
  return result.listings.filter((item) => !ids.includes(item.listing.id));
}

describe("searchListings with the sample provider", () => {
  it("returns the default demo search with every skip counter exercised", async () => {
    const result = await searchListings(DEFAULT_SEARCH);
    expect(result.provider).toMatchObject({ id: "sample", isDemo: true });
    expect(result.center).toMatchObject({ lat: 41.7079, lng: -81.199, label: "Painesville, OH 44077" });
    // 19 by the search's own rules, plus the one property the demo realtor's list adds from above the budget.
    expect(result.listings).toHaveLength(20);
    expect(without(result, [ABOVE_BUDGET_PICK])).toHaveLength(19);
    expect(result.poolSize).toBe(23);
    expect(result.skipped).toEqual({
      noCoordinates: 1,
      outsideRadius: 2,
      wrongType: 3,
      // Three are outside the budget; the one the realtor picked is shown after all, so it is not counted as left out.
      outsideBudget: 2,
      underContract: 1,
    });
    expect(result.warnings).toEqual([]);
    const distances = result.listings.map((l) => l.listing.distanceMiles);
    expect([...distances].sort((a, b) => a - b)).toEqual(distances);
    for (const item of result.listings) {
      expect(item.listing.distanceMiles).toBeLessThanOrEqual(10);
      expect(["condo", "apartment", "coop"]).toContain(item.listing.propertyType);
      expect(item.market.comps.length).toBeGreaterThan(0);
      expect(item.market.comps.map((c) => c.id)).not.toContain(item.listing.id);
    }
    for (const item of without(result, [ABOVE_BUDGET_PICK])) {
      expect(item.listing.price).toBeGreaterThanOrEqual(150_000);
      expect(item.listing.price).toBeLessThanOrEqual(250_000);
    }
    expect(result.listings.some((l) => l.market.comps.some((c) => c.status === "sold"))).toBe(true);
  });

  it("marks the demo realtor's picks: two the search found, one from above the budget, none listed twice", async () => {
    const result = await searchListings(DEFAULT_SEARCH);
    const picks = result.listings.filter((item) => item.listing.realtorPick);
    expect(picks.map((item) => item.listing.id).sort()).toEqual(DEMO_PICK_IDS);
    // Every pick is the sample source's own listing, so the demo's free analysis still applies to it.
    expect(picks.every((item) => item.listing.source === "sample")).toBe(true);
    expect(picks.find((item) => item.listing.id === ABOVE_BUDGET_PICK)?.listing.price).toBe(274_900);
    expect(picks[0].listing.realtorPick).toEqual({ list: "Sample realtor list (demo)", mlsNumber: expect.stringMatching(/^DEMO-/) });
    const ids = result.listings.map((item) => item.listing.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.realtorList).toEqual({
      fetchedAt: expect.any(String),
      total: 6,
      forSale: 3,
      sold: 2,
      offMarket: 1,
      matched: 2,
      added: 1,
      dropped: 0,
      outOfArea: 0,
      heldBack: 0,
      problem: null,
    });
  });

  it("shows the demo picks as the sample listings themselves, whatever the radius", async () => {
    let sawPick = false;
    for (const radiusMiles of [1, 3, 10, 25, 50]) {
      const result = await searchListings({ ...DEFAULT_SEARCH, radiusMiles });
      for (const item of result.listings) {
        expect(item.listing.source, `radius ${radiusMiles}`).not.toBe("onehome");
        if (!item.listing.realtorPick) continue;
        sawPick = true;
        expect(item.listing.source, `${item.listing.id} at radius ${radiusMiles}`).toBe("sample");
        expect(isSampleListingId(item.listing.id), `${item.listing.id} at radius ${radiusMiles}`).toBe(true);
        expect(DEMO_PICK_IDS).toContain(item.listing.id);
      }
      const ids = result.listings.map((item) => item.listing.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
    expect(sawPick).toBe(true);
  });

  it("loadListingDetails returns a demo pick unchanged, without any request", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchSpy);
    const { listings } = await searchListings(DEFAULT_SEARCH);
    const pick = listings.find((item) => item.listing.realtorPick)?.listing;
    expect(pick).toBeDefined();
    expect(await loadListingDetails(pick!)).toBe(pick);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not change a listing's fingerprint by marking it", async () => {
    const { listingFingerprint } = await import("./market");
    const result = await searchListings(DEFAULT_SEARCH);
    const marked = result.listings.find((item) => item.listing.id === "sample:larkspur-commons-2b");
    expect(marked?.listing.realtorPick).toBeDefined();
    const { realtorPick: _flag, ...unmarked } = marked!.listing;
    void _flag;
    expect(marked!.fingerprint).toBe(listingFingerprint(unmarked));
  });

  it("honors radius, budget and type through the shared path", async () => {
    const wide = await searchListings({ ...DEFAULT_SEARCH, radiusMiles: 15 });
    expect(wide.skipped.outsideRadius).toBe(0);
    expect(without(wide, [ABOVE_BUDGET_PICK])).toHaveLength(21);

    const townhouses = await searchListings({ ...DEFAULT_SEARCH, propertyTypes: ["townhouse"] });
    expect(without(townhouses, DEMO_PICK_IDS).map((l) => l.listing.propertyType)).toEqual(["townhouse", "townhouse"]);

    const cheap = await searchListings({ ...DEFAULT_SEARCH, minPrice: 100_000, maxPrice: 160_000 });
    expect(without(cheap, DEMO_PICK_IDS).every((l) => l.listing.price <= 160_000)).toBe(true);
    expect(cheap.listings.map((l) => l.listing.id)).toContain("sample:brindlewood-ct-3");
  });

  it("shows the realtor's picks whatever the search's type or budget, and does not count them as left out", async () => {
    const condos = await searchListings(DEFAULT_SEARCH);
    // None of the three picks is a townhouse: all three are shown anyway, marked.
    const townhouses = await searchListings({ ...DEFAULT_SEARCH, propertyTypes: ["townhouse"] });
    const picks = townhouses.listings.filter((l) => l.listing.realtorPick);
    expect(picks.map((l) => l.listing.id).sort()).toEqual(DEMO_PICK_IDS);
    expect(picks.map((l) => l.listing.propertyType)).toEqual(["condo", "condo", "condo"]);
    expect(townhouses.realtorList).toMatchObject({ forSale: 3, matched: 0, added: 3, dropped: 0, outOfArea: 0 });
    // The sample source hands both searches the same rows, and each row is either shown or counted once.
    const rows = (r: ListingSearchResult) => r.listings.length + Object.values(r.skipped).reduce((a, b) => a + b, 0);
    expect(rows(townhouses)).toBe(rows(condos));
    expect(rows(condos)).toBe(sampleListings().length);
  });

  it("returns nothing plus a warning far from the demo area", async () => {
    const result = await searchListings({ ...DEFAULT_SEARCH, zip: "90210" });
    expect(result.listings).toEqual([]);
    expect(result.poolSize).toBe(0);
    expect(result.warnings).toEqual([SAMPLE_COVERAGE_WARNING]);
    expect(result.center.label).toBe("Beverly Hills, CA 90210");
    // The demo realtor's picks are in Ohio: a search around another place does not pull them in.
    expect(result.realtorList).toMatchObject({ forSale: 3, matched: 0, added: 0, outOfArea: 3 });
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

  it("loadListingDetails never passes on download links that came with a listing, whatever its source", async () => {
    const { listings } = await searchListings(DEFAULT_SEARCH);
    const listing = listings[0].listing;
    const loaded = await loadListingDetails({ ...listing, photoSources: listing.photos.map(() => "https://elsewhere.example.test/a.jpg") });
    expect(loaded).not.toHaveProperty("photoSources");
    expect(loaded).toEqual(listing);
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
