import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { DEFAULT_SEARCH } from "../../defaults";
import { getStore, keys, setStoreForTests, Store } from "../../store";
import { MemoryBackend } from "../../store/memory";
import type { Listing } from "../../types";
import { loadListingDetails, searchListings } from "../index";
import { parseSearchRow } from "./parse";
import { MAX_FALLBACK_ZIPS, PAGE_LIMIT } from "./source";
import {
  isSoldCall,
  json,
  liveDetailHome,
  livePhoto,
  liveSearchRow,
  mockFetch,
  offset,
  realtorRow,
  searchBody,
  soldRow,
  type RecordedCall,
} from "./test-fixtures";

let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
  setStoreForTests(new Store(new MemoryBackend()));
  vi.stubEnv("RAPIDAPI_KEY", "secret-test-key");
  vi.stubEnv("LISTINGS_PROVIDER", "");
  vi.stubEnv("SEARCH_CACHE_HOURS", "0");
  vi.stubEnv("LISTINGS_SOLD_COMPS", "");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  setStoreForTests(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const listCalls = (calls: RecordedCall[]) => calls.filter((c) => c.url.pathname === "/properties/v3/list" && !isSoldCall(c));
const soldCalls = (calls: RecordedCall[]) => calls.filter(isSoldCall);

/** A typical mixed result set around 44077. */
function mixedRows() {
  return [
    realtorRow({ id: "in-1", coordinate: offset(1) }),
    realtorRow({ id: "in-2", coordinate: offset(-3, 2), price: 240_000 }),
    realtorRow({ id: "apt", coordinate: offset(2), type: "apartment" }),
    realtorRow({ id: "combo", coordinate: offset(2.5), type: "condo_townhome_rowhome_coop" }),
    realtorRow({ id: "pending", coordinate: offset(1), flags: { is_pending: true } }),
    realtorRow({ id: "pool-high", coordinate: offset(1), price: 320_000 }),
    realtorRow({ id: "no-coords", coordinate: null }),
    realtorRow({ id: "far", coordinate: offset(10.8) }),
    realtorRow({ id: "house", coordinate: offset(1), type: "single_family" }),
    realtorRow({ id: "in-1", coordinate: offset(1) }), // duplicate across pages
  ];
}

describe("realtor search: happy path", () => {
  it("makes one radius request plus one sold request and filters locally", async () => {
    const { calls } = mockFetch((call) =>
      isSoldCall(call)
        ? json(searchBody([soldRow("sold-1", 185_000, "2026-10-20"), soldRow("sold-old", 150_000, "2025-01-10")]))
        : json(searchBody(mixedRows())),
    );
    const result = await searchListings(DEFAULT_SEARCH);

    expect(calls).toHaveLength(2);
    const [search, sold] = calls;
    expect(search.method).toBe("POST");
    expect(search.url.host).toBe("realty-in-us.p.rapidapi.com");
    expect(search.headers["x-rapidapi-key"]).toBe("secret-test-key");
    expect(search.headers["x-rapidapi-host"]).toBe("realty-in-us.p.rapidapi.com");
    expect(search.body).toMatchObject({
      status: ["for_sale"],
      search_location: { radius: 11, location: "44077" },
      list_price: { min: 90_000, max: 375_000 },
      type: ["apartment", "condo_townhome_rowhome_coop", "condos"],
      limit: PAGE_LIMIT,
      offset: 0,
    });
    expect(search.body).not.toHaveProperty("postal_code");
    expect(sold.body).toMatchObject({ status: ["sold"], search_location: { location: "44077" } });

    expect(result.listings.map((l) => l.listing.id).sort()).toEqual(
      ["realtor:apt", "realtor:combo", "realtor:in-1", "realtor:in-2"].sort(),
    );
    expect(result.listings.find((l) => l.listing.id === "realtor:combo")?.listing).toMatchObject({
      propertyType: "condo",
      rawPropertyType: "condo_townhome_rowhome_coop",
    });
    expect(result.poolSize).toBe(6);
    expect(result.skipped).toEqual({
      noCoordinates: 1,
      outsideRadius: 1,
      wrongType: 1,
      outsideBudget: 1,
      underContract: 1,
    });
    expect(result.warnings).toEqual([]);
    const comps = result.listings.flatMap((l) => l.market.comps);
    expect(comps.some((c) => c.id === "realtor:sold-1" && c.status === "sold")).toBe(true);
    expect(comps.some((c) => c.id === "realtor:sold-old")).toBe(false);
    expect(warn.mock.calls.flat().join(" ")).not.toContain("secret-test-key");
  });

  it("pages up to the cap and warns when results are truncated", async () => {
    const page = (offsetValue: number) =>
      Array.from({ length: PAGE_LIMIT }, (_, i) =>
        realtorRow({ id: `p${offsetValue + i}`, coordinate: offset(((i % 90) + 1) / 10) }),
      );
    vi.stubEnv("LISTINGS_SOLD_COMPS", "0");
    const { calls } = mockFetch((call) => json(searchBody(page(Number(call.body?.offset)), 1234)));
    const result = await searchListings(DEFAULT_SEARCH);
    expect(calls.map((c) => c.body?.offset)).toEqual([0, 200, 400]);
    expect(result.listings).toHaveLength(600);
    expect(result.warnings.join(" ")).toMatch(/600 of about 1234/);
  });

  it("stops paging when the reported total is reached", async () => {
    vi.stubEnv("LISTINGS_SOLD_COMPS", "0");
    const rows = Array.from({ length: PAGE_LIMIT }, (_, i) => realtorRow({ id: `q${i}`, coordinate: offset(1) }));
    const { calls } = mockFetch(() => json(searchBody(rows, PAGE_LIMIT)));
    const result = await searchListings(DEFAULT_SEARCH);
    expect(calls).toHaveLength(1);
    expect(result.warnings).toEqual([]);
  });

  it("warns about rows without a price", async () => {
    vi.stubEnv("LISTINGS_SOLD_COMPS", "0");
    mockFetch(() => json(searchBody([realtorRow({ id: "a" }), realtorRow({ id: "b", price: null })])));
    const result = await searchListings(DEFAULT_SEARCH);
    expect(result.warnings).toEqual(["1 listing from the source had no price or ID and was ignored."]);
  });
});

describe("realtor search: fallbacks", () => {
  it("retries without the type filter after an HTTP 400", async () => {
    const { calls } = mockFetch((call) => {
      if (isSoldCall(call)) return json(searchBody([]));
      return call.body?.type ? json({ message: "type is invalid" }, 400) : json(searchBody(mixedRows()));
    });
    const result = await searchListings(DEFAULT_SEARCH);
    expect(listCalls(calls)).toHaveLength(2);
    expect(listCalls(calls)[1].body).not.toHaveProperty("type");
    expect(soldCalls(calls)[0].body).not.toHaveProperty("type");
    expect(result.listings).toHaveLength(4);
    expect(result.warnings.join(" ")).toMatch(/property-type filter/);
  });

  it("retries without the type filter after a GraphQL-style error body", async () => {
    const { calls } = mockFetch((call) => {
      if (isSoldCall(call)) return json(searchBody([]));
      return call.body?.type
        ? json({ data: null, errors: [{ message: 'Variable "$type" got invalid value' }] })
        : json(searchBody(mixedRows()));
    });
    const result = await searchListings(DEFAULT_SEARCH);
    expect(listCalls(calls)).toHaveLength(2);
    expect(result.listings).toHaveLength(4);
  });

  it("retries without the type filter when the typed search is empty", async () => {
    vi.stubEnv("LISTINGS_SOLD_COMPS", "0");
    const { calls } = mockFetch((call) => json(searchBody(call.body?.type ? [] : mixedRows())));
    const result = await searchListings(DEFAULT_SEARCH);
    expect(calls).toHaveLength(2);
    expect(result.skipped.wrongType).toBe(1);
  });

  it("falls back to per-ZIP searches when the radius search is rejected", async () => {
    vi.stubEnv("LISTINGS_SOLD_COMPS", "0");
    const { calls } = mockFetch((call) => {
      if (call.body?.search_location) return json({ message: "radius not supported" }, 400);
      return json(searchBody(call.body?.postal_code === "44077" ? mixedRows() : []));
    });
    const result = await searchListings(DEFAULT_SEARCH);
    const zipCalls = calls.filter((c) => c.body?.postal_code);
    expect(calls).toHaveLength(2 + zipCalls.length);
    expect(zipCalls.length).toBeLessThanOrEqual(MAX_FALLBACK_ZIPS);
    expect(zipCalls[0].body?.postal_code).toBe("44077");
    for (const call of zipCalls) {
      expect(call.body).not.toHaveProperty("search_location");
      expect(call.body).not.toHaveProperty("type");
      expect(call.body?.limit).toBe(PAGE_LIMIT);
    }
    expect(result.listings).toHaveLength(4);
    expect(result.warnings.join(" ")).toMatch(/ZIP code by ZIP code/);
    expect(result.warnings.join(" ")).toMatch(/were skipped/);
  });

  it("goes straight to per-ZIP (keeping the type filter) when the radius is ignored", async () => {
    vi.stubEnv("LISTINGS_SOLD_COMPS", "0");
    const farAway = [realtorRow({ id: "la", coordinate: { lat: 34.05, lon: -118.24 } })];
    const { calls } = mockFetch((call) =>
      json(searchBody(call.body?.search_location ? farAway : call.body?.postal_code === "44077" ? mixedRows() : [])),
    );
    const result = await searchListings(DEFAULT_SEARCH);
    expect(calls.filter((c) => c.body?.search_location)).toHaveLength(1);
    const zipCalls = calls.filter((c) => c.body?.postal_code);
    expect(zipCalls.length).toBeGreaterThan(0);
    expect(zipCalls.every((c) => Array.isArray(c.body?.type))).toBe(true);
    expect(result.listings).toHaveLength(4);
    expect(result.warnings.join(" ")).not.toMatch(/property-type filter/);
  });

  it("fails with upstream_error when every search is rejected", async () => {
    mockFetch(() => json({ errors: [{ message: "nope" }] }));
    await expect(searchListings(DEFAULT_SEARCH)).rejects.toMatchObject({ code: "upstream_error" });
  });
});

describe("realtor search: which RapidAPI listing", () => {
  it("asks the host named in RAPIDAPI_HOST, and tells RapidAPI so", async () => {
    vi.stubEnv("RAPIDAPI_HOST", "realty-in-us4.p.rapidapi.com");
    const { calls } = mockFetch((call) => json(searchBody(isSoldCall(call) ? [] : mixedRows())));
    const result = await searchListings(DEFAULT_SEARCH);
    expect(result.listings.length).toBeGreaterThan(0);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.url.host).toBe("realty-in-us4.p.rapidapi.com");
      expect(call.url.protocol).toBe("https:");
      expect(call.headers["x-rapidapi-host"]).toBe("realty-in-us4.p.rapidapi.com");
      expect(call.headers["x-rapidapi-key"]).toBe("secret-test-key");
    }
  });

  it("keeps the key on the default host when RAPIDAPI_HOST is not a RapidAPI host", async () => {
    vi.stubEnv("RAPIDAPI_HOST", "listings.example.com");
    const { calls } = mockFetch((call) => json(searchBody(isSoldCall(call) ? [] : mixedRows())));
    await searchListings(DEFAULT_SEARCH);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call.url.host).toBe("realty-in-us.p.rapidapi.com");
  });

  it("says so when the API at that host does not have the search endpoint", async () => {
    vi.stubEnv("RAPIDAPI_HOST", "some-other-api.p.rapidapi.com");
    const { calls } = mockFetch(() => json({ message: "Endpoint '/properties/v3/list' does not exist" }, 404));
    const error = await searchListings(DEFAULT_SEARCH).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "not_configured" });
    const message = String((error as Error).message);
    expect(message).toContain("some-other-api.p.rapidapi.com");
    expect(message).toContain("/properties/v3/list");
    expect(message).toMatch(/RAPIDAPI_HOST/);
    // Not a query the API might accept in a simpler form: nothing else is tried.
    expect(calls).toHaveLength(1);
  });

  it("treats any other 404 as trouble at the source", async () => {
    mockFetch(() => json({ message: "Not Found" }, 404));
    await expect(searchListings(DEFAULT_SEARCH)).rejects.toMatchObject({ code: "upstream_error" });
  });
});

describe("realtor search: errors", () => {
  it("says the account is not subscribed when RapidAPI answers so (the reply seen live)", async () => {
    const { calls } = mockFetch(() => json({ message: "You are not subscribed to this API." }, 403));
    const error = await searchListings(DEFAULT_SEARCH).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "not_configured" });
    const message = String((error as Error).message);
    expect(message).toMatch(/not subscribed/);
    expect(message).toMatch(/Pricing tab/);
    expect(message).toMatch(/RAPIDAPI_KEY/);
    // Names the listing to subscribe to, and the host the key was sent to.
    expect(message).toContain('"Realty in US" by Api Dojo');
    expect(message).toContain("realty-in-us.p.rapidapi.com");
    // A simpler query would be refused the same way: nothing else is tried.
    expect(calls).toHaveLength(1);
  });

  it("names the configured listing, not Api Dojo's, when RAPIDAPI_HOST points elsewhere", async () => {
    vi.stubEnv("RAPIDAPI_HOST", "realty-in-us4.p.rapidapi.com");
    mockFetch(() => json({ message: "You are not subscribed to this API." }, 403));
    const error = await searchListings(DEFAULT_SEARCH).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "not_configured" });
    const message = String((error as Error).message);
    expect(message).toContain("realty-in-us4.p.rapidapi.com");
    expect(message).toMatch(/the listing RAPIDAPI_HOST names/);
    expect(message).not.toMatch(/Api Dojo/);
  });

  it("maps any other 401/403 to not_configured with a helpful message", async () => {
    for (const status of [401, 403]) {
      mockFetch(() => json({ message: "Invalid API key." }, status));
      const error = await searchListings(DEFAULT_SEARCH).catch((e: unknown) => e);
      expect(error, String(status)).toMatchObject({ code: "not_configured" });
      const message = String((error as Error).message);
      expect(message).toMatch(/refused the API key/);
      expect(message).toMatch(/RAPIDAPI_KEY/);
      expect(message).toMatch(/Realty in US/);
      // Names the listing the key has to be subscribed to.
      expect(message).toContain("realty-in-us.p.rapidapi.com");
    }
  });

  it("maps 429 to rate_limited with Retry-After", async () => {
    mockFetch(() => json({ message: "Too many requests" }, 429, { "retry-after": "30" }));
    await expect(searchListings(DEFAULT_SEARCH)).rejects.toMatchObject({ code: "rate_limited", retryAfterSeconds: 30 });
  });

  it("maps server errors to upstream_error without trying fallbacks", async () => {
    const { calls } = mockFetch(() => new Response("Bad gateway", { status: 502 }));
    await expect(searchListings(DEFAULT_SEARCH)).rejects.toMatchObject({ code: "upstream_error" });
    expect(calls).toHaveLength(1);
  });

  it("logs the keys of an unexpected response shape, then fails", async () => {
    mockFetch(() => json({ data: { properties: [] }, meta: {} }));
    await expect(searchListings(DEFAULT_SEARCH)).rejects.toMatchObject({ code: "upstream_error" });
    const logged = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toMatch(/top-level keys: \[data,meta\] data keys: \[properties\]/);
    expect(logged).not.toContain("secret-test-key");
  });

  it("maps a network failure or timeout to upstream_error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      }),
    );
    await expect(searchListings(DEFAULT_SEARCH)).rejects.toMatchObject({
      code: "upstream_error",
      message: expect.stringMatching(/did not respond/),
    });
  });
});

describe("realtor search: sold comps", () => {
  it("continues with a warning when the sold request fails", async () => {
    mockFetch((call) => (isSoldCall(call) ? new Response("oops", { status: 500 }) : json(searchBody(mixedRows()))));
    const result = await searchListings(DEFAULT_SEARCH);
    expect(result.listings).toHaveLength(4);
    expect(result.warnings).toEqual(["Recent sales could not be loaded, so comparisons use active listings only."]);
  });

  it("continues with a warning when the sold response shape is not understood", async () => {
    mockFetch((call) => (isSoldCall(call) ? json({ data: { sold: [] } }) : json(searchBody(mixedRows()))));
    const result = await searchListings(DEFAULT_SEARCH);
    expect(result.listings).toHaveLength(4);
    expect(result.warnings).toHaveLength(1);
  });

  it("can be disabled with LISTINGS_SOLD_COMPS=0", async () => {
    vi.stubEnv("LISTINGS_SOLD_COMPS", "0");
    const { calls } = mockFetch(() => json(searchBody(mixedRows())));
    await searchListings(DEFAULT_SEARCH);
    expect(soldCalls(calls)).toHaveLength(0);
  });
});

describe("realtor search: caching", () => {
  it("serves repeats from the cache and refresh overwrites it", async () => {
    vi.stubEnv("SEARCH_CACHE_HOURS", "6");
    vi.stubEnv("LISTINGS_SOLD_COMPS", "0");
    let price = 200_000;
    const { calls } = mockFetch(() => json(searchBody([realtorRow({ id: "c1", price })])));
    expect((await searchListings(DEFAULT_SEARCH)).cached).toBe(false);
    price = 210_000;
    const cached = await searchListings(DEFAULT_SEARCH);
    expect(cached.cached).toBe(true);
    expect(cached.listings[0].listing.price).toBe(200_000);
    const refreshed = await searchListings(DEFAULT_SEARCH, { refresh: true });
    expect(refreshed.cached).toBe(false);
    expect(refreshed.listings[0].listing.price).toBe(210_000);
    expect(refreshed.listings[0].fingerprint).not.toBe(cached.listings[0].fingerprint);
    const afterRefresh = await searchListings(DEFAULT_SEARCH);
    expect(afterRefresh.cached).toBe(true);
    expect(afterRefresh.listings[0].listing.price).toBe(210_000);
    expect(calls).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Detail enrichment
// ---------------------------------------------------------------------------

function searchListing(options: Parameters<typeof realtorRow>[0]): Listing {
  const parsed = parseSearchRow(realtorRow(options), new Date());
  if (!parsed.ok) throw new Error("fixture did not parse");
  return { ...parsed.listing, location: parsed.listing.location ?? { lat: 41.7, lng: -81.2 }, distanceMiles: 1 };
}

const FULL_PHOTOS = Array.from({ length: 5 }, (_, i) => ({ href: `http://ap.rdcpix.com/fulll-m${i}s.jpg` }));

describe("loadListingDetails", () => {
  it("fetches the detail once, merges it, and caches the result", async () => {
    const listing = searchListing({ id: "d1", text: null, photos: null, photoCount: 5, hoa: null });
    const { calls } = mockFetch(() =>
      json({
        data: {
          home: {
            description: { text: "Full remarks from the detail call." },
            hoa: { fee: 275 },
            tax_history: [{ year: 2025, tax: 2600 }],
            photos: FULL_PHOTOS,
          },
        },
      }),
    );
    const enriched = await loadListingDetails(listing);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url.pathname).toBe("/properties/v3/detail");
    expect(calls[0].url.searchParams.get("property_id")).toBe("d1");
    expect(enriched).toMatchObject({
      description: "Full remarks from the detail call.",
      hoaFeeMonthly: 275,
      taxAnnual: 2600,
      detailsComplete: true,
      photoCount: 5,
      price: listing.price,
    });
    expect(enriched.photos).toHaveLength(5);
    expect(enriched.photos.every((p) => p.startsWith("https://"))).toBe(true);
    expect(await getStore().get(keys.listingDetails(listing.id))).not.toBeNull();

    const again = await loadListingDetails(listing);
    expect(calls).toHaveLength(1);
    expect(again).toEqual(enriched);
  });

  it("calls get-photos when the detail lacks photos (home_photos shape)", async () => {
    const listing = searchListing({ id: "d2", text: null, photos: null, photoCount: 5 });
    const { calls } = mockFetch((call) =>
      call.url.pathname.endsWith("/detail")
        ? json({ data: { home: { description: { text: "Remarks." } } } })
        : json({ data: { home_photos: FULL_PHOTOS } }),
    );
    const enriched = await loadListingDetails(listing);
    expect(calls.map((c) => c.url.pathname)).toEqual(["/properties/v3/detail", "/properties/v3/get-photos"]);
    expect(enriched.photos).toHaveLength(5);
    expect(enriched.detailsComplete).toBe(true);
  });

  it("only calls get-photos when the description is already complete (home_search shape)", async () => {
    const listing = searchListing({ id: "d3", photos: null, photoCount: 5 });
    const { calls } = mockFetch(() => json({ data: { home_search: { results: [{ photos: FULL_PHOTOS }] } } }));
    const enriched = await loadListingDetails(listing);
    expect(calls.map((c) => c.url.pathname)).toEqual(["/properties/v3/get-photos"]);
    expect(enriched.photos).toHaveLength(5);
  });

  it("never overwrites values the search already had", async () => {
    const listing = searchListing({ id: "d4", text: null, hoa: { fee: 199 } });
    mockFetch(() => json({ data: { home: { description: { text: "Remarks." }, hoa: { fee: 350 } } } }));
    const enriched = await loadListingDetails(listing);
    expect(enriched.hoaFeeMonthly).toBe(199);
  });

  it("returns the listing unchanged on upstream failure and does not cache", async () => {
    const listing = searchListing({ id: "d5", text: null, photos: null, photoCount: 5 });
    const { calls } = mockFetch(() => json({ message: "Too many requests" }, 429));
    const result = await loadListingDetails(listing);
    expect(result).toEqual(listing);
    expect(await getStore().get(keys.listingDetails(listing.id))).toBeNull();
    // With no description the listing will not be analyzed, so the photos are not asked for as well.
    expect(calls.map((call) => call.url.pathname)).toEqual(["/properties/v3/detail"]);
  });

  it("still asks for the photos when the detail request failed but the listing has some description", async () => {
    const listing = searchListing({ id: "d5b", text: "A two-bedroom condo near the lake, with a garage and ...", photos: null, photoCount: 5 });
    const { calls } = mockFetch((call) => (call.url.pathname.endsWith("/detail") ? new Response("down", { status: 503 }) : json({ data: { home_photos: FULL_PHOTOS } })));
    const result = await loadListingDetails(listing);
    expect(calls.map((call) => call.url.pathname)).toEqual(["/properties/v3/detail", "/properties/v3/get-photos"]);
    expect(result.photos).toHaveLength(5);
    expect(result.detailsComplete).toBe(false);
  });

  it("returns the listing unchanged when the detail shape is not understood", async () => {
    const listing = searchListing({ id: "d6", text: null });
    mockFetch(() => json({ data: { something_else: {} } }));
    expect(await loadListingDetails(listing)).toEqual(listing);
    expect(warn).toHaveBeenCalled();
  });

  it("keeps a partial merge but leaves details incomplete when the second call fails", async () => {
    const listing = searchListing({ id: "d7", text: null, photos: null, photoCount: 5 });
    mockFetch((call) =>
      call.url.pathname.endsWith("/detail")
        ? json({ data: { home: { description: { text: "Remarks." } } } })
        : new Response("down", { status: 503 }),
    );
    const result = await loadListingDetails(listing);
    expect(result.description).toBe("Remarks.");
    expect(result.detailsComplete).toBe(false);
  });

  it("makes no calls for complete listings or without a key", async () => {
    const { calls } = mockFetch(() => json({}));
    const complete = searchListing({ id: "d8" });
    expect(complete.detailsComplete).toBe(true);
    expect(await loadListingDetails(complete)).toBe(complete);

    vi.stubEnv("RAPIDAPI_KEY", "");
    const incomplete = searchListing({ id: "d9", text: null });
    expect(await loadListingDetails(incomplete)).toBe(incomplete);
    expect(calls).toHaveLength(0);
  });

  it("refetches when the cached details predate new photos", async () => {
    const listing = searchListing({ id: "d10", photos: null, photoCount: 5 });
    const { calls } = mockFetch(() => json({ data: { home_photos: FULL_PHOTOS } }));
    await loadListingDetails(listing);
    await loadListingDetails({ ...listing, photoCount: 7 });
    expect(calls).toHaveLength(2);
  });
});

describe("loadListingDetails: the live response shapes (December 2026)", () => {
  /** A listing as the live search returns it: one photo, no description, year, fee or list date. */
  function liveListing(options: Parameters<typeof liveSearchRow>[0] = {}): Listing {
    const parsed = parseSearchRow(liveSearchRow({ photoCount: 6, ...options }), new Date());
    if (!parsed.ok) throw new Error("fixture did not parse");
    return { ...parsed.listing, location: parsed.listing.location ?? { lat: 41.7, lng: -81.2 }, distanceMiles: 1 };
  }

  it("fills in a search listing from one detail request, with no photos request", async () => {
    const listing = liveListing();
    expect(listing).toMatchObject({ yearBuilt: null, hoaFeeMonthly: null, listDate: null, daysOnMarket: null, description: null, detailsComplete: false });
    expect(listing.photos).toHaveLength(1);

    const { calls } = mockFetch(() => json({ data: { home: liveDetailHome() } }));
    const enriched = await loadListingDetails(listing);

    expect(calls.map((c) => c.url.pathname)).toEqual(["/properties/v3/detail"]);
    expect(enriched).toMatchObject({
      id: listing.id,
      price: 159_900,
      beds: 2,
      baths: 1.5,
      yearBuilt: 1996,
      stories: 2,
      garageSpaces: 2,
      hoaFeeMonthly: 384,
      taxAnnual: 2367,
      listDate: "2026-06-26",
      // 2026-06-26 to the day the search ran (2026-12-15).
      daysOnMarket: 172,
      priceReduction: 9_950,
      lastSoldDate: "2017-02-22",
      lastSoldPrice: 112_000,
      valueEstimate: { value: 173_238, low: 157_400, high: 188_600, providers: 3 },
      photoCount: 6,
      photoLabels: ["yard", "living_room", null, "kitchen", "bathroom", null],
      notices: [],
      detailsComplete: true,
    });
    expect(enriched.address.neighborhood).toBe("Sample Creek Condominiums");
    expect(enriched.description).toMatch(/^Move right into/);
    expect(enriched.photos).toHaveLength(6);
    expect(enriched.history).toHaveLength(7);
    expect(enriched.history?.[2]).toEqual({ date: "2026-06-26", event: "Listed", price: 204_900 });
    expect(enriched.dataSheet).toHaveLength(4);
    expect(enriched.dataSheet?.[2]).toMatch(/^Homeowners Association: Association Fee: 384/);

    // The second time comes from the cache and is the same listing.
    expect(await loadListingDetails(listing)).toEqual(enriched);
    expect(calls).toHaveLength(1);
  });

  it("takes the bathroom count from the detail record, and keeps the search's when the detail has none", async () => {
    // A search row without the full/half split says 2; the detail record says 1.5.
    const listing = liveListing({ id: "8800000001", full: null, half: null, description: { baths: 2 } });
    expect(listing.baths).toBe(2);
    mockFetch(() => json({ data: { home: liveDetailHome() } }));
    expect((await loadListingDetails(listing)).baths).toBe(1.5);

    const other = liveListing({ id: "8800000002" });
    mockFetch(() => json({ data: { home: liveDetailHome({ description: { text: "Remarks." } }) } }));
    expect((await loadListingDetails(other)).baths).toBe(1.5);
  });

  it("does not let a detail record that has only the plain bathroom count overrule the search row's exact one", async () => {
    // The search row's split says 2 full + 1 half; the detail record lost its quoted figure and its plain count says 3.
    const listing = liveListing({ id: "8800000008", full: 2, half: 1 });
    expect(listing.baths).toBe(2.5);
    mockFetch(() => json({ data: { home: liveDetailHome({ description: { text: "Remarks.", baths: 3 } }) } }));
    expect((await loadListingDetails(listing)).baths).toBe(2.5);

    // With nothing better in the search row, the plain count still fills the gap.
    const blank = { ...liveListing({ id: "8800000009" }), baths: null };
    mockFetch(() => json({ data: { home: liveDetailHome({ description: { text: "Remarks.", baths: 3 } }) } }));
    expect((await loadListingDetails(blank)).baths).toBe(3);
  });

  it("asks again when the price or the status changed since the details were saved", async () => {
    const listing = liveListing({ id: "8800000010" });
    const { calls } = mockFetch(() => json({ data: { home: liveDetailHome() } }));
    await loadListingDetails(listing);
    await loadListingDetails(listing);
    expect(calls).toHaveLength(1);

    // A price cut: the saved history and estimate describe the old price.
    const cut = await loadListingDetails({ ...listing, price: listing.price - 5_000 });
    expect(calls).toHaveLength(2);
    expect(cut.detailsComplete).toBe(true);
    // The new copy is what is saved now.
    await loadListingDetails({ ...listing, price: listing.price - 5_000 });
    expect(calls).toHaveLength(2);

    await loadListingDetails({ ...listing, price: listing.price - 5_000, status: "pending" });
    expect(calls).toHaveLength(3);
  });

  it("asks again for details saved without the price they were fetched at", async () => {
    const listing = liveListing({ id: "8800000011" });
    const { calls } = mockFetch(() => json({ data: { home: liveDetailHome() } }));
    await loadListingDetails(listing);
    const saved = await getStore().get<Record<string, unknown>>(keys.listingDetails(listing.id));
    expect(saved).toMatchObject({ price: listing.price, status: listing.status });
    const { price: _price, status: _status, ...withoutPrice } = saved!;
    void _price;
    void _status;
    await getStore().set(keys.listingDetails(listing.id), withoutPrice, 60);
    await loadListingDetails(listing);
    expect(calls).toHaveLength(2);
  });

  it("replaces the search row's single estimate with the providers' range, and keeps it when the detail has none", async () => {
    const listing = liveListing({ id: "8800000003" });
    mockFetch(() => json({ data: { home: liveDetailHome({ estimates: null }) } }));
    expect((await loadListingDetails(listing)).valueEstimate).toEqual({ value: 173_300, low: null, high: null, providers: 1 });
  });

  it("adds what the detail record flags to what the search row flagged", async () => {
    const listing = liveListing({ id: "8800000004", flags: { is_foreclosure: true } });
    mockFetch(() => json({ data: { home: liveDetailHome({ flags: { is_senior_community: true, is_foreclosure: true } }) } }));
    expect((await loadListingDetails(listing)).notices).toEqual(["Foreclosure", "55+ community"]);
  });

  it("leaves days on market unknown when the history has no listing event", async () => {
    const listing = liveListing({ id: "8800000005" });
    mockFetch(() => json({ data: { home: liveDetailHome({ property_history: [{ date: "2026-12-13", event_name: "Price Changed", price: 159_900 }] }) } }));
    const enriched = await loadListingDetails(listing);
    expect(enriched.listDate).toBeNull();
    expect(enriched.daysOnMarket).toBeNull();
    expect(enriched.history).toHaveLength(1);
  });

  it("drops the photo labels when the photos come from the photos endpoint instead", async () => {
    const listing = liveListing({ id: "8800000006", photoCount: 5 });
    const { calls } = mockFetch((call) =>
      call.url.pathname.endsWith("/detail")
        ? json({ data: { home: liveDetailHome({ photos: [livePhoto(1, ["kitchen", 1]), livePhoto(2, ["bathroom", 1])] }) } })
        : json({ data: { home_photos: FULL_PHOTOS } }),
    );
    const enriched = await loadListingDetails(listing);
    expect(calls.map((c) => c.url.pathname)).toEqual(["/properties/v3/detail", "/properties/v3/get-photos"]);
    expect(enriched.photos).toHaveLength(5);
    expect(enriched.photoLabels).toEqual([]);
  });

  it("ignores details cached in an older layout and asks again", async () => {
    const listing = liveListing({ id: "8800000007" });
    await getStore().set(keys.listingDetails(listing.id), { v: 1, photoCount: 6, patch: { description: "Old remarks.", photos: [], features: [] } }, 60);
    const { calls } = mockFetch(() => json({ data: { home: liveDetailHome() } }));
    const enriched = await loadListingDetails(listing);
    expect(calls).toHaveLength(1);
    expect(enriched.yearBuilt).toBe(1996);
    expect(enriched.description).toMatch(/^Move right into/);
  });
});
