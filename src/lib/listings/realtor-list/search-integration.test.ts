import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SEARCH } from "../../defaults";
import { getStore, keys, setStoreForTests, Store } from "../../store";
import { MemoryBackend } from "../../store/memory";
import { clearAppEnv } from "../../testing/factories";
import { loadListingDetails, searchListings } from "../index";
import { isSoldCall, json, offset, realtorRow, searchBody } from "../realtor/test-fixtures";
import { normalizeParams, paramsHash } from "../search";
import { configuredLinks, loadRealtorLists } from "./index";
import { forgetPickPhotosForTests } from "./photos";
import {
  isPhotos,
  media,
  portalResponder,
  portalRow,
  spyOnConsole,
  stubFetch,
  TEST_EMAIL,
  TEST_LINK,
  TEST_SESSION,
  TEST_TOKEN,
  type Responder,
  type StubCall,
} from "./test-fixtures";

const HOUR = 3_600_000;
const START = new Date("2026-12-15T12:00:00Z");
const HASH = paramsHash(normalizeParams(DEFAULT_SEARCH));

const configuredKeyOrThrow = (): string => {
  const [first] = configuredLinks();
  if (!first) throw new Error("no link configured");
  return first.key;
};
const configuredKey = configuredKeyOrThrow;

let rapidRows: unknown[];
let portal: Responder;
let calls: StubCall[];
let logs: ReturnType<typeof spyOnConsole>;

const rapidCalls = () => calls.filter((c) => c.url.host === "realty-in-us.p.rapidapi.com");
const portalCalls = () => calls.filter((c) => c.url.host === "services.onehome.com");

beforeEach(() => {
  forgetPickPhotosForTests();
  setStoreForTests(new Store(new MemoryBackend()));
  clearAppEnv();
  vi.stubEnv("RAPIDAPI_KEY", "test-key");
  vi.stubEnv("REALTOR_LIST_URLS", TEST_LINK);
  // Long enough that an old search is still in the cache two days later.
  vi.stubEnv("SEARCH_CACHE_HOURS", "168");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  logs = spyOnConsole();

  rapidRows = defaultRapidRows();
  portal = portalResponder({ pages: [defaultPortalRows()] });
  ({ calls } = stubFetch((call) => {
    if (call.url.host === "realty-in-us.p.rapidapi.com") {
      return isSoldCall(call) ? json(searchBody([])) : json(searchBody(rapidRows));
    }
    if (call.url.host === "services.onehome.com") return portal(call);
    return new Response("unexpected host", { status: 500 });
  }));
});

afterEach(() => {
  setStoreForTests(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The search source's rows: the Larkspur condo, a Wexmoor one the list does not mention, and one pending. */
function defaultRapidRows() {
  return [
    realtorRow({
      id: "7001",
      price: 189_900,
      sqft: 1_100,
      coordinate: offset(1),
      extra: {
        location: {
          address: { line: "412 Larkspur Commons Drive", unit: "2B", city: "Painesville", state_code: "OH", postal_code: "44077", coordinate: offset(1) },
          county: { name: "Lake" },
        },
      },
    }),
    realtorRow({
      id: "7002",
      price: 205_000,
      coordinate: offset(2, 1),
      extra: {
        location: {
          address: { line: "300 Sandpiper Way", unit: "Unit 5", city: "Painesville", state_code: "OH", postal_code: "44077", coordinate: offset(2, 1) },
          county: { name: "Lake" },
        },
      },
    }),
  ];
}

function larkspurEntry(overrides: Record<string, unknown> = {}) {
  return portalRow("NOWTEST~1001", {
    ListingId: "T5000001",
    StreetNumber: "412",
    StreetName: "Larkspur Commons",
    StreetSuffix: "Dr",
    UnitNumber: "2B",
    ListPrice: 189_900,
    LivingArea: 1_100,
    Latitude: offset(1).lat,
    Longitude: offset(1).lon,
    PostalCode: "44077",
    ...overrides,
  });
}

function wexmoorEntry(overrides: Record<string, unknown> = {}, mediaOf: unknown[] = []) {
  return portalRow("NOWTEST~1002", {
    ListingId: "T5000002",
    StreetNumber: "88",
    StreetName: "Wexmoor",
    StreetSuffix: "Ct",
    UnitNumber: null,
    City: "Mentor",
    PostalCity: "Mentor",
    PostalCode: "44060",
    ListPrice: 175_000,
    LivingArea: 950,
    Latitude: offset(3, 1).lat,
    Longitude: offset(3, 1).lon,
    PropertySubType: "Condominium",
    ...overrides,
  }, mediaOf);
}

function defaultPortalRows() {
  return [
    larkspurEntry(),
    wexmoorEntry(),
    portalRow("NOWTEST~1003", { StandardStatus: "Closed", MlsStatus: "Closed", ClosePrice: 181_000 }),
    portalRow("NOWTEST~1004", { StandardStatus: "Pending", MlsStatus: "Pending" }),
  ];
}

describe("searchListings with a realtor's list", () => {
  it("flags the search's own row when the list names the same property, with the search row's id", async () => {
    const result = await searchListings(DEFAULT_SEARCH);
    const larkspur = result.listings.filter((item) => item.listing.address.line.includes("Larkspur"));
    expect(larkspur).toHaveLength(1);
    expect(larkspur[0].listing.id).toBe("realtor:7001");
    expect(larkspur[0].listing.source).toBe("realtor");
    expect(larkspur[0].listing.realtorPick).toEqual({ list: "Test shared list", mlsNumber: "T5000001" });
    expect(result.listings.some((item) => item.listing.id === "onehome:NOWTEST~1001")).toBe(false);
    expect(result.realtorList?.matched).toBe(1);
  });

  it("leaves the search's other rows unflagged", async () => {
    const result = await searchListings(DEFAULT_SEARCH);
    const sandpiper = result.listings.find((item) => item.listing.id === "realtor:7002");
    expect(sandpiper).toBeDefined();
    expect(sandpiper?.listing).not.toHaveProperty("realtorPick");
  });

  it("adds a list entry the search does not have, with source onehome, a fingerprint and market context", async () => {
    const result = await searchListings(DEFAULT_SEARCH);
    const added = result.listings.find((item) => item.listing.id === "onehome:NOWTEST~1002");
    expect(added).toBeDefined();
    expect(added?.listing.source).toBe("onehome");
    expect(added?.listing.address.line).toBe("88 Wexmoor Ct");
    expect(added?.listing.realtorPick?.mlsNumber).toBe("T5000002");
    expect(added?.listing.distanceMiles).toBeGreaterThan(2);
    expect(added?.fingerprint).toMatch(/\S/);
    expect(added?.market).toBeDefined();
    expect(added?.market.pool.sampleSize).toBeGreaterThan(0);
    expect(added?.market.pricePerSqft).toBeCloseTo(175_000 / 950, 1);
    expect(result.realtorList?.added).toBe(1);
  });

  it("leaves Closed and Pending list entries out and counts them", async () => {
    const result = await searchListings(DEFAULT_SEARCH);
    const ids = result.listings.map((item) => item.listing.id);
    expect(ids).not.toContain("onehome:NOWTEST~1003");
    expect(ids).not.toContain("onehome:NOWTEST~1004");
    expect(result.listings).toHaveLength(3);
    expect(result.realtorList).toMatchObject({ total: 4, forSale: 2, sold: 1, offMarket: 1, matched: 1, added: 1, dropped: 0, outOfArea: 0, problem: null });
    expect(result.realtorList?.fetchedAt).toBe(START.toISOString());
  });

  it("sorts everything by distance", async () => {
    const result = await searchListings(DEFAULT_SEARCH);
    const distances = result.listings.map((item) => item.listing.distanceMiles);
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
  });

  it("shows a pick the search left out for its budget, flagged, and takes it off the skipped count", async () => {
    rapidRows = [
      ...defaultRapidRows(),
      realtorRow({
        id: "7003",
        price: 320_000,
        sqft: 900,
        coordinate: offset(2),
        extra: {
          location: {
            address: { line: "940 Bellwether Pointe", unit: "301", city: "Painesville", state_code: "OH", postal_code: "44077", coordinate: offset(2) },
            county: { name: "Lake" },
          },
        },
      }),
    ];
    portal = portalResponder({
      pages: [[larkspurEntry(), portalRow("NOWTEST~1005", { StreetNumber: "940", StreetName: "Bellwether Pointe", StreetSuffix: undefined, UnitNumber: "Unit 301", ListPrice: 320_000, LivingArea: 900, Latitude: offset(2).lat, Longitude: offset(2).lon })]],
    });
    const result = await searchListings(DEFAULT_SEARCH);
    const shown = result.listings.find((item) => item.listing.id === "realtor:7003");
    expect(shown?.listing.price).toBe(320_000);
    expect(shown?.listing.realtorPick?.mlsNumber).toBe("T5000001");
    expect(result.skipped.outsideBudget).toBe(0);
    expect(result.listings.some((item) => item.listing.id === "onehome:NOWTEST~1005")).toBe(false);
  });
});

describe("search cache with a realtor's list", () => {
  it("serves a second identical search from the cache, still with the list summary and the flags", async () => {
    const first = await searchListings(DEFAULT_SEARCH);
    expect(first.cached).toBe(false);
    const rapidBefore = rapidCalls().length;
    const portalBefore = portalCalls().length;

    const second = await searchListings(DEFAULT_SEARCH);
    expect(second.cached).toBe(true);
    expect(rapidCalls()).toHaveLength(rapidBefore);
    expect(portalCalls()).toHaveLength(portalBefore);
    expect(second.realtorList).toEqual(first.realtorList);
    expect(second.listings.map((item) => item.listing.id)).toEqual(first.listings.map((item) => item.listing.id));
    expect(second.listings.find((item) => item.listing.id === "realtor:7001")?.listing.realtorPick).toBeDefined();
  });

  it("stores the search under a key that carries the list's stamp", async () => {
    await searchListings(DEFAULT_SEARCH);
    const lists = await loadRealtorLists({ demo: false });
    expect(lists?.stamp).toBeTruthy();
    expect(await getStore().get(keys.search("realtor", HASH, lists?.stamp))).not.toBeNull();
    expect(await getStore().get(keys.search("realtor", HASH))).toBeNull();
  });

  it("does not answer from the old cache entry once the list has been read again with different content", async () => {
    const first = await searchListings(DEFAULT_SEARCH);
    const oldLists = await loadRealtorLists({ demo: false });
    expect(first.realtorList?.added).toBe(1);

    // Two days and an hour on: the copy of the list is stale, and the realtor has changed it.
    vi.setSystemTime(new Date(START.getTime() + 49 * HOUR));
    portal = portalResponder({ pages: [[larkspurEntry(), wexmoorEntry({ ListPrice: 169_000 }), portalRow("NOWTEST~1006", { StreetNumber: "90", StreetName: "Wexmoor", StreetSuffix: "Ct", UnitNumber: null, ListPrice: 171_000, Latitude: offset(3, 2).lat, Longitude: offset(3, 2).lon })]] });
    const rapidBefore = rapidCalls().length;

    const second = await searchListings(DEFAULT_SEARCH);
    expect(second.cached).toBe(false);
    expect(rapidCalls().length).toBeGreaterThan(rapidBefore);
    expect(second.realtorList?.added).toBe(2);
    expect(second.realtorList?.total).toBe(3);
    expect(second.realtorList?.fetchedAt).toBe(new Date(START.getTime() + 49 * HOUR).toISOString());
    expect(second.listings.find((item) => item.listing.id === "onehome:NOWTEST~1002")?.listing.price).toBe(169_000);

    const newLists = await loadRealtorLists({ demo: false });
    expect(newLists?.stamp).not.toBe(oldLists?.stamp);
    // Both entries sit in the cache, under different keys.
    expect(await getStore().get(keys.search("realtor", HASH, oldLists?.stamp))).not.toBeNull();
    expect(await getStore().get(keys.search("realtor", HASH, newLists?.stamp))).not.toBeNull();

    // And now the new one is served from the cache.
    const third = await searchListings(DEFAULT_SEARCH);
    expect(third.cached).toBe(true);
    expect(third.realtorList?.added).toBe(2);
  });

  it("does not re-read the list for a repeated search while the copy is fresh", async () => {
    await searchListings(DEFAULT_SEARCH);
    vi.setSystemTime(new Date(START.getTime() + 5 * HOUR));
    await searchListings({ ...DEFAULT_SEARCH, maxPrice: 260_000 });
    // The second search is a different search, but the list was read only once.
    expect(portalCalls().filter((c) => c.url.pathname === "/api/authentication/checkToken")).toHaveLength(1);
  });
});

describe("searchListings when the portal fails", () => {
  it("still succeeds, leaves everything unflagged and says why in realtorList.problem", async () => {
    portal = () => json({ message: "down" }, 500);
    const result = await searchListings(DEFAULT_SEARCH);
    expect(result.listings.map((item) => item.listing.id).sort()).toEqual(["realtor:7001", "realtor:7002"]);
    for (const item of result.listings) expect(item.listing).not.toHaveProperty("realtorPick");
    expect(result.realtorList).toBeDefined();
    expect(result.realtorList?.problem).toContain("did not answer");
    expect(result.realtorList).toMatchObject({ fetchedAt: null, total: 0, forSale: 0, sold: 0, offMarket: 0, matched: 0, added: 0, dropped: 0, outOfArea: 0 });
  });

  it("keeps the earlier picks when a later read fails", async () => {
    await searchListings(DEFAULT_SEARCH);
    vi.setSystemTime(new Date(START.getTime() + 49 * HOUR));
    portal = () => json({ message: "down" }, 500);
    const result = await searchListings(DEFAULT_SEARCH);
    expect(result.cached).toBe(false);
    expect(result.listings.find((item) => item.listing.id === "realtor:7001")?.listing.realtorPick).toBeDefined();
    expect(result.listings.some((item) => item.listing.id === "onehome:NOWTEST~1002")).toBe(true);
    expect(result.realtorList?.problem).toContain("The copy read earlier is used");
  });

  it("does not leak the token, the session or the e-mail into the response, the cache or the logs", async () => {
    portal = portalResponder({ pages: [defaultPortalRows()], override: (c) => (c.url.pathname === "/graphql" && c.body?.operationName === "GetSavedListings" ? json({ errors: [{ message: `bad ${TEST_SESSION}` }] }) : undefined) });
    const result = await searchListings(DEFAULT_SEARCH);
    const lists = await loadRealtorLists({ demo: false });
    const cached = await getStore().get(keys.search("realtor", HASH, lists?.stamp));
    const everything = JSON.stringify(result) + JSON.stringify(cached) + logs.text();
    expect(everything).not.toContain(TEST_TOKEN);
    expect(everything).not.toContain(TEST_SESSION);
    expect(everything).not.toContain(TEST_EMAIL);
  });
});

describe("searchListings with an old copy of the list", () => {
  const fail500: Responder = () => json({ message: "down" }, 500);
  const TOO_OLD = "too old to say what is still for sale";
  const after = (hours: number) => new Date(START.getTime() + hours * HOUR);

  it("shows a list-only property while the copy vouches, and holds it back once the copy is old and the portal keeps failing", async () => {
    const first = await searchListings(DEFAULT_SEARCH);
    expect(first.listings.some((item) => item.listing.id === "onehome:NOWTEST~1002")).toBe(true);
    expect(first.realtorList).toMatchObject({ added: 1, heldBack: 0, problem: null });

    vi.setSystemTime(after(5 * 24));
    portal = fail500;
    const second = await searchListings(DEFAULT_SEARCH);

    // Not answered from the search cache: the list's stamp changed with the copy's age.
    expect(second.cached).toBe(false);
    expect(second.listings.some((item) => item.listing.id === "onehome:NOWTEST~1002")).toBe(false);
    expect(second.realtorList?.heldBack).toBe(1);
    expect(second.realtorList?.added).toBe(0);
    expect(second.realtorList?.problem).toContain(TOO_OLD);
    // The search itself finds this one, so the old copy still marks it.
    const larkspur = second.listings.find((item) => item.listing.id === "realtor:7001");
    expect(larkspur?.listing.realtorPick).toEqual({ list: "Test shared list", mlsNumber: "T5000001" });
    expect(second.realtorList?.matched).toBe(1);
    expect(second.realtorList?.fetchedAt).toBe(START.toISOString());
  });

  it("keeps showing the list-only property at 72 hours, when the copy still vouches", async () => {
    await searchListings(DEFAULT_SEARCH);
    vi.setSystemTime(after(72));
    portal = fail500;
    const result = await searchListings(DEFAULT_SEARCH);
    expect(result.listings.some((item) => item.listing.id === "onehome:NOWTEST~1002")).toBe(true);
    expect(result.realtorList).toMatchObject({ added: 1, heldBack: 0 });
    expect(result.realtorList?.problem).toContain("The copy read earlier is used");
    expect(result.realtorList?.problem).not.toContain(TOO_OLD);
  });

  it("does not serve the old search from the cache once the copy has aged past what it can vouch for", async () => {
    await searchListings(DEFAULT_SEARCH);
    vi.setSystemTime(after(60));
    portal = fail500;
    const young = await searchListings(DEFAULT_SEARCH);
    expect(young.listings.some((item) => item.listing.id === "onehome:NOWTEST~1002")).toBe(true);

    // Same copy, same failure: only its age differs. A cache hit would still show the property.
    vi.setSystemTime(after(100));
    const old = await searchListings(DEFAULT_SEARCH);
    expect(old.cached).toBe(false);
    expect(old.listings.some((item) => item.listing.id === "onehome:NOWTEST~1002")).toBe(false);
    expect(old.realtorList?.heldBack).toBe(1);
  });

  it("still shows a row the search source returned but its own rules left out, marked, from an old copy", async () => {
    const budgetRow = realtorRow({
      id: "7003",
      price: 320_000,
      sqft: 900,
      coordinate: offset(2),
      extra: {
        location: {
          address: { line: "940 Bellwether Pointe", unit: "301", city: "Painesville", state_code: "OH", postal_code: "44077", coordinate: offset(2) },
          county: { name: "Lake" },
        },
      },
    });
    rapidRows = [...defaultRapidRows(), budgetRow];
    portal = portalResponder({
      pages: [[larkspurEntry(), portalRow("NOWTEST~1005", { StreetNumber: "940", StreetName: "Bellwether Pointe", StreetSuffix: undefined, UnitNumber: "Unit 301", ListPrice: 320_000, LivingArea: 900, Latitude: offset(2).lat, Longitude: offset(2).lon })]],
    });
    const first = await searchListings(DEFAULT_SEARCH);
    expect(first.listings.find((item) => item.listing.id === "realtor:7003")?.listing.realtorPick).toBeDefined();

    vi.setSystemTime(after(5 * 24));
    portal = fail500;
    const old = await searchListings(DEFAULT_SEARCH);
    expect(old.cached).toBe(false);
    expect(old.realtorList?.problem).toContain(TOO_OLD);
    const shown = old.listings.find((item) => item.listing.id === "realtor:7003");
    expect(shown?.listing.price).toBe(320_000);
    expect(shown?.listing.realtorPick?.mlsNumber).toBe("T5000001");
    expect(old.skipped.outsideBudget).toBe(0);
    expect(old.listings.some((item) => item.listing.id === "onehome:NOWTEST~1005")).toBe(false);
    expect(old.realtorList?.heldBack).toBe(0);
  });
});

describe("searchListings without a realtor's list", () => {
  beforeEach(() => {
    vi.stubEnv("REALTOR_LIST_URLS", "");
  });

  it("has no realtorList key at all and flags nothing", async () => {
    const result = await searchListings(DEFAULT_SEARCH);
    expect(result).not.toHaveProperty("realtorList");
    expect(Object.keys(result)).not.toContain("realtorList");
    expect(result.listings.map((item) => item.listing.id).sort()).toEqual(["realtor:7001", "realtor:7002"]);
    for (const item of result.listings) expect(item.listing).not.toHaveProperty("realtorPick");
    expect(portalCalls()).toHaveLength(0);
  });

  it("caches under the old key, keys.search(provider, hash), with no suffix", async () => {
    await searchListings(DEFAULT_SEARCH);
    expect(keys.search("realtor", HASH)).toBe(`search:v1:realtor:${HASH}`);
    const cached = await getStore().get<{ cached: boolean }>(keys.search("realtor", HASH));
    expect(cached).not.toBeNull();
    const second = await searchListings(DEFAULT_SEARCH);
    expect(second.cached).toBe(true);
    expect(second).not.toHaveProperty("realtorList");
  });

  it("ignores unusable entries in REALTOR_LIST_URLS the same way", async () => {
    vi.stubEnv("REALTOR_LIST_URLS", "https://portal.example.test/?token=abc");
    const result = await searchListings(DEFAULT_SEARCH);
    expect(result).not.toHaveProperty("realtorList");
    expect(portalCalls()).toHaveLength(0);
    expect(await getStore().get(keys.search("realtor", HASH))).not.toBeNull();
  });
});

describe("loadListingDetails for a list-only listing", () => {
  describe("with photos", () => {
    const medium = (name: string) => `https://photos.example.test/medium/${name}.jpg?sig=short-lived-${name}`;
    const largeLink = (name: string) => `https://photos.example.test/large/${name}.jpg?sig=short-lived-${name}`;
    const ADDRESS = (key: string) => `/api/realtor-photo?l=${linkKey()}&p=NOWTEST~1002&m=${key}`;
    const linkKey = () => configuredKey();
    const listMedia = [media(1, { key: "w1", medium: medium("w1") }), media(2, { key: "w2", imageOf: "Kitchen", medium: medium("w2") })];
    const fullMedia = [
      media(1, { key: "w1", medium: medium("w1"), large: largeLink("w1") }),
      media(2, { key: "w2", imageOf: "Kitchen", medium: medium("w2"), large: largeLink("w2") }),
    ];

    beforeEach(() => {
      portal = portalResponder({ pages: [[larkspurEntry(), wexmoorEntry({}, listMedia)]], photosById: { "NOWTEST~1002": fullMedia } });
    });

    async function addedListing() {
      const result = await searchListings(DEFAULT_SEARCH);
      const added = result.listings.find((item) => item.listing.id === "onehome:NOWTEST~1002")?.listing;
      expect(added).toBeDefined();
      return { result, added: added! };
    }

    it("shows the added listing's photos as addresses on this app, never as the portal's signed links", async () => {
      const { result, added } = await addedListing();
      expect(added.photos).toEqual([ADDRESS("w1"), ADDRESS("w2")]);
      expect(added.photoCount).toBe(2);
      expect(added.photoLabels).toEqual([null, "kitchen"]);
      expect(added).not.toHaveProperty("photoSources");
      expect(JSON.stringify(result)).not.toContain("photos.example.test");
      expect(JSON.stringify(result)).not.toContain("short-lived");
    });

    it("loads an added onehome listing without any RapidAPI request, and with fresh download links", async () => {
      const { added } = await addedListing();
      const rapidBefore = rapidCalls().length;
      const portalBefore = portalCalls().length;
      const loaded = await loadListingDetails(added);
      expect(rapidCalls()).toHaveLength(rapidBefore);
      // One sign-in and one photo request, for the one property.
      const fresh = portalCalls().slice(portalBefore);
      expect(fresh).toHaveLength(2);
      expect(fresh.filter(isPhotos)).toHaveLength(1);
      expect(fresh.find(isPhotos)?.body?.variables).toMatchObject({ listingId: "NOWTEST~1002" });
      // The listing is the same one, with download links beside its lasting addresses.
      expect(loaded.id).toBe(added.id);
      expect(loaded.photos).toEqual(added.photos);
      expect(loaded.photoSources).toEqual([largeLink("w1"), largeLink("w2")]);
      expect(loaded.photoCount).toBe(2);
      expect(loaded.detailsComplete).toBe(true);
    });

    it("does not change the listing it was given", async () => {
      const { added } = await addedListing();
      const before = JSON.stringify(added);
      const loaded = await loadListingDetails(added);
      expect(loaded).not.toBe(added);
      expect(JSON.stringify(added)).toBe(before);
      expect(added).not.toHaveProperty("photoSources");
    });

    it("drops a photoSources the caller sent along instead of trusting it", async () => {
      const { added } = await addedListing();
      const loaded = await loadListingDetails({ ...added, photoSources: ["https://evil.example.test/x.jpg", "https://evil.example.test/y.jpg"] });
      expect(loaded.photoSources).toEqual([largeLink("w1"), largeLink("w2")]);
    });

    it("keeps the addresses and sends no photoSources when the portal cannot be read for photos", async () => {
      const { added } = await addedListing();
      portal = portalResponder({ pages: [[larkspurEntry(), wexmoorEntry({}, listMedia)]], failPhotos: true });
      const rapidBefore = rapidCalls().length;
      const loaded = await loadListingDetails(added);
      expect(rapidCalls()).toHaveLength(rapidBefore);
      expect(loaded.photos).toEqual(added.photos);
      expect(loaded).not.toHaveProperty("photoSources");
    });

    it("asks the portal nothing for a listing of the realtor's own source, even one the list flags, and gives it no photoSources", async () => {
      const result = await searchListings(DEFAULT_SEARCH);
      const own = result.listings.find((item) => item.listing.id === "realtor:7001")?.listing;
      expect(own?.realtorPick).toBeDefined();
      const portalBefore = portalCalls().length;
      const loaded = await loadListingDetails(own!);
      expect(portalCalls()).toHaveLength(portalBefore);
      expect(loaded).not.toHaveProperty("photoSources");
    });

    it("never puts a signed link into the cached search result or the stored list", async () => {
      await searchListings(DEFAULT_SEARCH);
      const lists = await loadRealtorLists({ demo: false });
      const cached = await getStore().get(keys.search("realtor", HASH, lists?.stamp));
      expect(JSON.stringify(cached)).not.toContain("photos.example.test");
      const stored = await getStore().get(keys.realtorList(configuredKeyOrThrow()));
      expect(JSON.stringify(stored)).not.toContain("photos.example.test");
    });
  });

  it("gives a trimmed one its full description back from the stored list, still without a RapidAPI request", async () => {
    const long = "Bright condo with a balcony and a sunny kitchen. ".repeat(30).trim();
    portal = portalResponder({ pages: [[larkspurEntry(), wexmoorEntry({ PublicRemarks: long })]] });
    const result = await searchListings(DEFAULT_SEARCH);
    const added = result.listings.find((item) => item.listing.id === "onehome:NOWTEST~1002")?.listing;
    expect(added?.description).toBe(long);
    const cut = { ...added!, description: `${long.slice(0, 100)}…`, detailsComplete: false, trimmed: true };
    const rapidBefore = rapidCalls().length;
    const loaded = await loadListingDetails(cut);
    expect(loaded.description).toBe(long);
    expect(loaded.detailsComplete).toBe(true);
    expect(rapidCalls()).toHaveLength(rapidBefore);
  });
});
