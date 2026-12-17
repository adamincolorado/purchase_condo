import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "../realtor/test-fixtures";
import { keys, setStoreForTests, Store } from "../../store";
import { MemoryBackend } from "../../store/memory";
import { clearAppEnv, makeListing } from "../../testing/factories";
import type { Listing } from "../../types";
import { configuredLinks, loadRealtorLists } from "./index";
import { parsePortalLink, type PortalLink } from "./link";
import { forgetPickPhotosForTests, freshPickPhotoLink, linkExpiry, loadPickDetails } from "./photos";
import {
  forSaleRows,
  isListings,
  isPhotos,
  isPhotoSets,
  isSignIn,
  media,
  NOW,
  portalResponder,
  portalRow,
  signedLink,
  spyOnConsole,
  stubFetch,
  TEST_EMAIL,
  TEST_LINK,
  TEST_SEARCH_ID,
  TEST_SESSION,
  TEST_TOKEN,
  type PortalOptions,
  type Responder,
  type StubCall,
} from "./test-fixtures";

const link = parsePortalLink(TEST_LINK) as PortalLink;
const MINUTE = 60_000;
const ID1 = "NOWTEST~1001";
const ID2 = "NOWTEST~1002";
const SOLD = "NOWTEST~1004";

let backend: MemoryBackend;
let options: PortalOptions;
let calls: StubCall[];
let logs: ReturnType<typeof spyOnConsole>;
/** When the portal's links stop working, minutes after NOW; null: the links say nothing about it. */
let linksExpireIn: number | null;

const expiry = () => (linksExpireIn === null ? null : NOW.getTime() + linksExpireIn * MINUTE);
/** The small link of a photo as the portal hands it out at this moment. */
const thumbLink = (id: string, key: string) => signedLink(`m/${id}-${key}.jpg`, expiry());
const largeLink = (id: string, key: string) => signedLink(`l/${id}-${key}.jpg`, expiry());

/** What the photo index (small links only) answers for the two for-sale properties. */
function thumbSets(): Record<string, unknown[]> {
  return {
    [ID1]: [
      media(1, { key: "k1", imageOf: "Kitchen", medium: thumbLink(ID1, "k1") }),
      media(2, { key: "k2", medium: thumbLink(ID1, "k2") }),
      // No MediaKey: named by its place, #2.
      media(3, { medium: thumbLink(ID1, "#2") }),
    ],
    [ID2]: [media(1, { key: "j1", imageOf: "Bedroom", medium: thumbLink(ID2, "j1") })],
  };
}

/** What the single-property read answers: both sizes. */
function fullSets(): Record<string, unknown[]> {
  return {
    [ID1]: [
      media(1, { key: "k1", imageOf: "Kitchen", medium: thumbLink(ID1, "k1"), large: largeLink(ID1, "k1") }),
      media(2, { key: "k2", medium: thumbLink(ID1, "k2"), large: largeLink(ID1, "k2") }),
      media(3, { medium: thumbLink(ID1, "#2"), large: largeLink(ID1, "#2") }),
    ],
    [ID2]: [media(1, { key: "j1", imageOf: "Bedroom", medium: thumbLink(ID2, "j1"), large: largeLink(ID2, "j1") })],
  };
}

function rows() {
  const sets = thumbSets();
  return [
    portalRow(ID1, { ListingId: "T5000001" }, sets[ID1]),
    portalRow(ID2, { ListingId: "T5000002", StreetNumber: "940", StreetName: "Bellwether Pointe", UnitNumber: "301" }, sets[ID2]),
    portalRow(SOLD, { StandardStatus: "Closed", MlsStatus: "Closed" }, [media(1, { key: "s1", medium: thumbLink(SOLD, "s1") })]),
  ];
}

/** Read the list into the store the way a search does, then forget the requests that took. */
async function storeTheList(): Promise<Listing[]> {
  const lists = await loadRealtorLists({ demo: false, now: NOW });
  calls.length = 0;
  return (lists?.picks ?? []).map((pick) => ({ ...pick, location: { lat: 41.71, lng: -81.2 }, distanceMiles: 1 }) as Listing);
}

const ref = (property: string, photo: string) => ({ list: link.key, property, photo });
const signIns = () => calls.filter(isSignIn);
const setReads = () => calls.filter(isPhotoSets);
const propertyReads = () => calls.filter(isPhotos);
const portalReads = () => calls.filter((call) => isPhotoSets(call) || isPhotos(call));
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeEach(() => {
  forgetPickPhotosForTests();
  backend = new MemoryBackend();
  setStoreForTests(new Store(backend));
  clearAppEnv();
  vi.stubEnv("REALTOR_LIST_URLS", TEST_LINK);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  logs = spyOnConsole();
  linksExpireIn = 30;
  options = { pages: [rows()], photoSets: thumbSets(), photosById: fullSets() };
  ({ calls } = stubFetch((call) => portalResponder(options)(call)));
});

afterEach(() => {
  forgetPickPhotosForTests();
  setStoreForTests(undefined);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// linkExpiry
// ---------------------------------------------------------------------------

describe("linkExpiry", () => {
  const token = (claims: unknown, parts = ["h", "s"]) => `${parts[0]}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${parts[1]}`;
  const urlWith = (value: string, name = "sig") => `https://photos.example.test/a.jpg?${name}=${value}`;
  const EXP = 1_790_000_000;

  it("reads the exp claim, in seconds, of a token in a query parameter as epoch milliseconds", () => {
    expect(linkExpiry(urlWith(token({ exp: EXP })))).toBe(EXP * 1000);
  });

  it("accepts a token in a parameter of any name", () => {
    expect(linkExpiry(urlWith(token({ exp: EXP }), "Policy"))).toBe(EXP * 1000);
    expect(linkExpiry(urlWith(token({ exp: EXP }), "x"))).toBe(EXP * 1000);
  });

  it("finds the token among other parameters", () => {
    expect(linkExpiry(`https://photos.example.test/a.jpg?w=300&q=75&sig=${token({ exp: EXP })}&v=2`)).toBe(EXP * 1000);
  });

  it("reads what signedLink builds, and nothing from a token without a claim", () => {
    expect(linkExpiry(signedLink("a.jpg", NOW.getTime() + 30 * MINUTE))).toBe(NOW.getTime() + 30 * MINUTE);
    expect(linkExpiry(signedLink("a.jpg", null))).toBeNull();
  });

  it("takes the first parameter that holds a token with an exp, skipping others", () => {
    expect(linkExpiry(`https://photos.example.test/a.jpg?a=x.y&b=${token({ nope: 1 })}&c=${token({ exp: EXP })}&d=${token({ exp: EXP + 100 })}`)).toBe(EXP * 1000);
  });

  it("ignores the first and third part of the token", () => {
    expect(linkExpiry(urlWith(`${Buffer.from(JSON.stringify({ exp: EXP + 5 })).toString("base64url")}.${Buffer.from(JSON.stringify({ exp: EXP })).toString("base64url")}.${Buffer.from(JSON.stringify({ exp: EXP + 9 })).toString("base64url")}`))).toBe(EXP * 1000);
  });

  it.each([
    ["no query at all", "https://photos.example.test/a.jpg"],
    ["an empty query", "https://photos.example.test/a.jpg?"],
    ["a string that is not a URL", "not a url"],
    ["the empty string", ""],
    ["a relative URL", "/a.jpg?sig=a.b.c"],
    ["a value of two parts", urlWith("a.b")],
    ["a value of four parts", urlWith(`a.${Buffer.from(JSON.stringify({ exp: EXP })).toString("base64url")}.c.d`)],
    ["a middle part that is not base64 JSON", urlWith("a.!!!!.c")],
    ["a middle part that is not JSON", urlWith(`a.${Buffer.from("hello").toString("base64url")}.c`)],
    ["a payload that is an array", urlWith(token([{ exp: EXP }]))],
    ["a payload that is a string", urlWith(token("exp"))],
    ["a payload that is null", urlWith(token(null))],
    ["a payload without exp", urlWith(token({ iat: EXP }))],
    ["an exp that is null", urlWith(token({ exp: null }))],
    ["an exp that is an object", urlWith(token({ exp: { v: EXP } }))],
    ["an exp that is a word", urlWith(token({ exp: "soon" }))],
    ["an exp of 0", urlWith(token({ exp: 0 }))],
    ["an exp in milliseconds", urlWith(token({ exp: EXP * 1000 }))],
    ["a negative exp", urlWith(token({ exp: -EXP }))],
  ])("gives null for %s", (_name, url) => {
    expect(linkExpiry(url)).toBeNull();
  });

  it("accepts an exp strictly between 1e9 and 5e9 seconds and nothing at or beyond those bounds", () => {
    expect(linkExpiry(urlWith(token({ exp: 1e9 })))).toBeNull();
    expect(linkExpiry(urlWith(token({ exp: 1e9 + 1 })))).toBe((1e9 + 1) * 1000);
    expect(linkExpiry(urlWith(token({ exp: 5e9 - 1 })))).toBe((5e9 - 1) * 1000);
    expect(linkExpiry(urlWith(token({ exp: 5e9 })))).toBeNull();
  });

  it("does not throw for odd input", () => {
    for (const url of ["https://photos.example.test/?a=..", "https://photos.example.test/?a=.%00.", `https://photos.example.test/?a=${"x.".repeat(2)}x`, "http://", "//x"]) {
      expect(() => linkExpiry(url)).not.toThrow();
    }
  });
});

// ---------------------------------------------------------------------------
// freshPickPhotoLink
// ---------------------------------------------------------------------------

describe("freshPickPhotoLink: what it returns", () => {
  it("gives the small link of a photo for thumb", async () => {
    await storeTheList();
    const result = await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    expect(result?.url).toBe(thumbLink(ID1, "k1"));
  });

  it("gives the full-size link of a photo for large", async () => {
    await storeTheList();
    const result = await freshPickPhotoLink(ref(ID1, "k2"), "large");
    expect(result?.url).toBe(largeLink(ID1, "k2"));
  });

  it("finds a photo that has no MediaKey by its place", async () => {
    await storeTheList();
    expect((await freshPickPhotoLink(ref(ID1, "#2"), "thumb"))?.url).toBe(thumbLink(ID1, "#2"));
    expect((await freshPickPhotoLink(ref(ID1, "#2"), "large"))?.url).toBe(largeLink(ID1, "#2"));
  });

  it("falls back to the other rendition when the portal gave only one", async () => {
    options.photoSets = { [ID1]: [media(1, { key: "k1", large: largeLink(ID1, "k1") })] };
    options.photosById = { [ID1]: [media(1, { key: "k1", medium: thumbLink(ID1, "k1") })] };
    await storeTheList();
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "thumb"))?.url).toBe(largeLink(ID1, "k1"));
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "large"))?.url).toBe(thumbLink(ID1, "k1"));
  });

  it("prefers the full-size link for large and the small one for thumb when both are there", async () => {
    options.photoSets = { [ID1]: [media(1, { key: "k1", medium: thumbLink(ID1, "k1"), large: largeLink(ID1, "k1") })] };
    await storeTheList();
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "thumb"))?.url).toBe(thumbLink(ID1, "k1"));
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "large"))?.url).toBe(largeLink(ID1, "k1"));
  });

  it("says until when the link can be relied on", async () => {
    await storeTheList();
    const result = await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    expect(result?.until).toBe(NOW.getTime() + 25 * MINUTE);
  });
});

describe("freshPickPhotoLink: what it asks the portal", () => {
  it("answers thumb for every property from one read of the whole stored list", async () => {
    await storeTheList();
    await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    await freshPickPhotoLink(ref(ID1, "k2"), "thumb");
    await freshPickPhotoLink(ref(ID2, "j1"), "thumb");
    expect(signIns()).toHaveLength(1);
    expect(portalReads()).toHaveLength(1);
    expect(setReads()).toHaveLength(1);
    expect(setReads()[0].body?.variables).toEqual({ listingIds: [ID1, ID2], groupId: "GROUP-TEST-1", suppressEvent: true, savedSearchId: TEST_SEARCH_ID });
    expect(propertyReads()).toHaveLength(0);
  });

  it("asks only for the for-sale properties of the list, never for a sold one", async () => {
    await storeTheList();
    await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    expect(setReads()[0].body?.variables?.listingIds).not.toContain(SOLD);
  });

  it("reads the whole list in as many requests as it takes, with one sign-in", async () => {
    options = { pages: [forSaleRows(25, 1), forSaleRows(25, 26), forSaleRows(10, 51)], total: 60 };
    options.photoSets = Object.fromEntries(forSaleRows(60).map((row) => [row.id as string, [media(1, { key: "p1", medium: thumbLink(row.id as string, "p1") })]]));
    await storeTheList();
    const result = await freshPickPhotoLink(ref("NOWTEST~1060", "p1"), "thumb");
    expect(result?.url).toBe(thumbLink("NOWTEST~1060", "p1"));
    expect(signIns()).toHaveLength(1);
    expect(setReads().map((call) => (call.body?.variables?.listingIds as string[]).length)).toEqual([25, 25, 10]);
  });

  it("answers large for a property from a read of that property alone", async () => {
    await storeTheList();
    await freshPickPhotoLink(ref(ID1, "k1"), "large");
    expect(signIns()).toHaveLength(1);
    expect(propertyReads()).toHaveLength(1);
    expect(setReads()).toHaveLength(0);
    expect(propertyReads()[0].body?.variables).toEqual({ listingId: ID1, groupId: "GROUP-TEST-1" });
    expect(String(propertyReads()[0].body?.query)).toContain("suppressEvent: true");
  });

  it("serves every photo of a property from one large read, and reads another property separately", async () => {
    await storeTheList();
    await freshPickPhotoLink(ref(ID1, "k1"), "large");
    await freshPickPhotoLink(ref(ID1, "k2"), "large");
    await freshPickPhotoLink(ref(ID1, "#2"), "large");
    expect(propertyReads()).toHaveLength(1);
    await freshPickPhotoLink(ref(ID2, "j1"), "large");
    expect(propertyReads().map((call) => call.body?.variables?.listingId)).toEqual([ID1, ID2]);
  });

  it("keeps the small and the full-size answers apart", async () => {
    await storeTheList();
    const small = await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    const full = await freshPickPhotoLink(ref(ID1, "k1"), "large");
    expect(small?.url).toBe(thumbLink(ID1, "k1"));
    expect(full?.url).toBe(largeLink(ID1, "k1"));
    expect(portalReads()).toHaveLength(2);
  });

  it("shares one portal read between simultaneous calls for the small links", async () => {
    await storeTheList();
    const results = await Promise.all([
      freshPickPhotoLink(ref(ID1, "k1"), "thumb"),
      freshPickPhotoLink(ref(ID1, "k2"), "thumb"),
      freshPickPhotoLink(ref(ID2, "j1"), "thumb"),
      freshPickPhotoLink(ref(ID1, "k1"), "thumb"),
    ]);
    expect(results.map((r) => r?.url)).toEqual([thumbLink(ID1, "k1"), thumbLink(ID1, "k2"), thumbLink(ID2, "j1"), thumbLink(ID1, "k1")]);
    expect(signIns()).toHaveLength(1);
    expect(portalReads()).toHaveLength(1);
  });

  it("shares one portal read between simultaneous calls for the full-size links of a property", async () => {
    await storeTheList();
    const results = await Promise.all([freshPickPhotoLink(ref(ID1, "k1"), "large"), freshPickPhotoLink(ref(ID1, "k2"), "large"), freshPickPhotoLink(ref(ID1, "k1"), "large")]);
    expect(results.map((r) => r?.url)).toEqual([largeLink(ID1, "k1"), largeLink(ID1, "k2"), largeLink(ID1, "k1")]);
    expect(propertyReads()).toHaveLength(1);
  });

  it("shares the failure, too, between simultaneous calls", async () => {
    await storeTheList();
    options.failPhotoSets = true;
    const results = await Promise.all([freshPickPhotoLink(ref(ID1, "k1"), "thumb"), freshPickPhotoLink(ref(ID2, "j1"), "thumb")]);
    expect(results).toEqual([null, null]);
    expect(portalReads()).toHaveLength(1);
  });

  it("asks the portal with the configured link for an address made under another link, when the property is on a configured list", async () => {
    await storeTheList();
    const result = await freshPickPhotoLink({ list: "ffffffffffffffff", property: ID1, photo: "k1" }, "thumb");
    expect(result?.url).toBe(thumbLink(ID1, "k1"));
    expect(signIns().map((call) => call.body?.emailToken)).toEqual([TEST_TOKEN]);
    expect(setReads()).toHaveLength(1);
  });
});

describe("freshPickPhotoLink: what it refuses", () => {
  it.each(["thumb", "large"] as const)("gives the link for an unknown list key when the property is on a configured list (%s)", async (size) => {
    await storeTheList();
    const result = await freshPickPhotoLink({ list: "0000000000000000", property: ID1, photo: "k1" }, size);
    expect(result?.url).toBe(size === "thumb" ? thumbLink(ID1, "k1") : largeLink(ID1, "k1"));
    expect(signIns().map((call) => call.body?.emailToken)).toEqual([TEST_TOKEN]);
    expect(portalReads()).toHaveLength(1);
    expect(size === "thumb" ? setReads() : propertyReads()).toHaveLength(1);
  });

  it.each(["thumb", "large"] as const)("gives null for an unknown list key when the property is on no configured list, without asking the portal (%s)", async (size) => {
    await storeTheList();
    expect(await freshPickPhotoLink({ list: "0000000000000000", property: "NOWTEST~9999", photo: "k1" }, size)).toBeNull();
    // A sold property is not on the list either.
    expect(await freshPickPhotoLink({ list: "0000000000000000", property: SOLD, photo: "s1" }, size)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it.each(["thumb", "large"] as const)("gives null when no list is configured at all (%s)", async (size) => {
    await storeTheList();
    vi.stubEnv("REALTOR_LIST_URLS", "");
    expect(await freshPickPhotoLink(ref(ID1, "k1"), size)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it.each(["thumb", "large"] as const)("gives null for a property id the portal could not be asked about, without a request (%s)", async (size) => {
    await storeTheList();
    for (const property of ["", "bad id", "a/b", "~tilde", "x".repeat(121), "a?b=c"]) {
      expect(await freshPickPhotoLink(ref(property, "k1"), size), property).toBeNull();
    }
    expect(calls).toHaveLength(0);
  });

  it("gives null for thumb of a property that is not on the stored list", async () => {
    await storeTheList();
    expect(await freshPickPhotoLink(ref("NOWTEST~9999", "k1"), "thumb")).toBeNull();
    expect(await freshPickPhotoLink(ref(SOLD, "s1"), "thumb")).toBeNull();
  });

  it("makes no portal request at all for large of a property that is not on the stored list", async () => {
    await storeTheList();
    expect(await freshPickPhotoLink(ref("NOWTEST~9999", "k1"), "large")).toBeNull();
    // Not even for a property the portal knows, such as a sold one that the list still names.
    expect(await freshPickPhotoLink(ref(SOLD, "s1"), "large")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("leaves no trace of a property that is not on the list: no request, nothing stored, nothing in the log", async () => {
    await storeTheList();
    const before = logs.text();
    expect(await freshPickPhotoLink(ref("NOWTEST~9999", "k1"), "large")).toBeNull();
    expect(calls).toHaveLength(0);
    expect(await backend.get(keys.realtorPhotos(link.key, "NOWTEST~9999"))).toBeNull();
    expect(logs.text()).toBe(before);
  });

  it("is not pushed out of what it remembers by many different unknown ids", async () => {
    await storeTheList();
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "large"))?.url).toBe(largeLink(ID1, "k1"));
    expect(signIns()).toHaveLength(1);
    expect(propertyReads()).toHaveLength(1);
    for (let i = 0; i < 150; i += 1) expect(await freshPickPhotoLink(ref(`NOWTEST~9${String(i).padStart(3, "0")}`, "k1"), "large")).toBeNull();
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "large"))?.url).toBe(largeLink(ID1, "k1"));
    expect(signIns()).toHaveLength(1);
    expect(propertyReads()).toHaveLength(1);
    expect(portalReads()).toHaveLength(1);
  });

  it("finds the photos of a property that has joined the stored list, 6 seconds after an earlier miss", async () => {
    options.pages = [rows().slice(1)];
    await storeTheList();
    advance(2 * 60 * MINUTE);
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    // The list is read again and now names the property.
    options.pages = [rows()];
    await loadRealtorLists({ demo: false, refresh: true });
    calls.length = 0;
    advance(6_000);
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "large"))?.url).toBe(largeLink(ID1, "k1"));
  });

  it("does not look again at the stored list for a property that was missing 3 seconds ago", async () => {
    options.pages = [rows().slice(1)];
    await storeTheList();
    advance(2 * 60 * MINUTE);
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    options.pages = [rows()];
    await loadRealtorLists({ demo: false, refresh: true });
    calls.length = 0;
    advance(3_000);
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    expect(calls).toHaveLength(0);
    // And once the note is older than 5 seconds, it is found.
    advance(3_000);
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "large"))?.url).toBe(largeLink(ID1, "k1"));
  });

  it("forgets its note of which properties are on the list with forgetPickPhotosForTests", async () => {
    options.pages = [rows().slice(1)];
    await storeTheList();
    advance(2 * 60 * MINUTE);
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    options.pages = [rows()];
    await loadRealtorLists({ demo: false, refresh: true });
    calls.length = 0;
    // No time has passed: only the forgotten note lets the property be found.
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    forgetPickPhotosForTests();
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "large"))?.url).toBe(largeLink(ID1, "k1"));
  });

  it.each(["constructor", "toString", "hasOwnProperty", "valueOf"])("gives null and does not throw for the property id %s, remembered or not", async (property) => {
    await storeTheList();
    for (const size of ["thumb", "large"] as const) expect(await freshPickPhotoLink(ref(property, "k1"), size)).toBeNull();
    // With a photo set for the list remembered.
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "thumb"))?.url).toBe(thumbLink(ID1, "k1"));
    for (const size of ["thumb", "large"] as const) expect(await freshPickPhotoLink(ref(property, "k1"), size)).toBeNull();
  });

  it("asks the portal nothing for a thumbnail when the stored list has nothing for sale", async () => {
    options.pages = [rows().slice(2)];
    await storeTheList();
    expect(await freshPickPhotoLink(ref(SOLD, "s1"), "thumb")).toBeNull();
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "thumb")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("makes no portal request for large when nothing is stored", async () => {
    // Nothing has been read: no list is stored.
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("makes no portal request for thumb when nothing is stored", async () => {
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "thumb")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it.each(["thumb", "large"] as const)("gives null for a photo key the portal does not list (%s)", async (size) => {
    await storeTheList();
    expect(await freshPickPhotoLink(ref(ID1, "nope"), size)).toBeNull();
    expect(await freshPickPhotoLink(ref(ID1, "#9"), size)).toBeNull();
    // The answer to the first question served the second.
    expect(portalReads()).toHaveLength(1);
  });

  it("asks for a thumb's own photos when the property joined the list after the photo index was read", async () => {
    options.photoSets = { [ID2]: thumbSets()[ID2] };
    await storeTheList();
    expect((await freshPickPhotoLink(ref(ID2, "j1"), "thumb"))?.url).toBe(thumbLink(ID2, "j1"));
    expect(setReads()).toHaveLength(1);
    calls.length = 0;
    const result = await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    // The small rendition, though the single-property read has both.
    expect(result?.url).toBe(thumbLink(ID1, "k1"));
    expect(signIns()).toHaveLength(1);
    expect(propertyReads()).toHaveLength(1);
    expect(setReads()).toHaveLength(0);
    expect(propertyReads()[0].body?.variables?.listingId).toBe(ID1);
  });

  it("does not ask for each property's photos when the list's photo index could not be read", async () => {
    await storeTheList();
    options.failPhotoSets = true;
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "thumb")).toBeNull();
    expect(calls).toHaveLength(2);
    expect(signIns()).toHaveLength(1);
    expect(setReads()).toHaveLength(1);
    expect(propertyReads()).toHaveLength(0);
  });

  it("gives null without a further request when the property is in the photo index but the photo key is not", async () => {
    await storeTheList();
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "thumb")).not.toBeNull();
    calls.length = 0;
    expect(await freshPickPhotoLink(ref(ID1, "nope"), "thumb")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("gives null for a photo of another property", async () => {
    await storeTheList();
    expect(await freshPickPhotoLink(ref(ID2, "k1"), "thumb")).toBeNull();
    expect(await freshPickPhotoLink(ref(ID2, "k1"), "large")).toBeNull();
  });

  it("gives null when the portal has no photos for the property", async () => {
    await storeTheList();
    options.photosById = { [ID1]: [] };
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
  });

  it("gives null when the portal answers the large read about another property", async () => {
    await storeTheList();
    options.override = (call) => (isPhotos(call) ? json({ data: { listingDetail: { id: ID2, media: fullSets()[ID2] } } }) : undefined);
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    expect(await freshPickPhotoLink(ref(ID1, "j1"), "large")).toBeNull();
  });

  it("gives null for a list copy older than 14 days, without asking the portal", async () => {
    await storeTheList();
    advance(15 * 24 * 60 * MINUTE);
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "thumb")).toBeNull();
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe("freshPickPhotoLink: how long a link is kept", () => {
  /** The `until` of a small link when the portal's links expire `minutes` after now. */
  async function untilFor(minutes: number | null): Promise<number | undefined> {
    linksExpireIn = minutes;
    options.photoSets = thumbSets();
    forgetPickPhotosForTests();
    await backend.delete(keys.realtorPhotos(link.key, "all"));
    return (await freshPickPhotoLink(ref(ID1, "k1"), "thumb"))?.until;
  }

  beforeEach(async () => {
    await storeTheList();
  });

  it.each([
    [60, 25],
    [30, 25],
    [31, 25],
    [20, 15],
    [15, 10],
    [11, 6],
  ])("keeps links that work for another %d minutes for %d minutes (until 5 minutes before they stop, at most 25)", async (life, kept) => {
    expect(await untilFor(life)).toBe(NOW.getTime() + kept * MINUTE);
  });

  it.each([
    [10, 5],
    [8, 4],
    [4, 2],
    [2, 1],
    [1, 1],
    [0.5, 1],
  ])("keeps links that work for only %d minutes for %d: half of what is left, and a minute at least", async (life, kept) => {
    expect(await untilFor(life)).toBe(NOW.getTime() + kept * MINUTE);
  });

  it("keeps links that say nothing about their expiry for 10 minutes", async () => {
    expect(await untilFor(null)).toBe(NOW.getTime() + 10 * MINUTE);
  });

  it("keeps links that have already expired for a minute", async () => {
    expect(await untilFor(-5)).toBe(NOW.getTime() + 1 * MINUTE);
  });

  it("goes by the earliest expiry of all the links read", async () => {
    options.photoSets = {
      [ID1]: [media(1, { key: "k1", medium: signedLink("a.jpg", NOW.getTime() + 60 * MINUTE) })],
      [ID2]: [media(1, { key: "j1", medium: signedLink("b.jpg", NOW.getTime() + 20 * MINUTE) })],
    };
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "thumb"))?.until).toBe(NOW.getTime() + 15 * MINUTE);
  });

  it("goes by the links that do say when they expire, when others do not", async () => {
    options.photoSets = {
      [ID1]: [media(1, { key: "k1", medium: signedLink("a.jpg", null) })],
      [ID2]: [media(1, { key: "j1", medium: signedLink("b.jpg", NOW.getTime() + 20 * MINUTE) })],
    };
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "thumb"))?.until).toBe(NOW.getTime() + 15 * MINUTE);
  });

  it("goes by every link of a property for large, the full-size ones included", async () => {
    options.photosById = {
      [ID1]: [
        media(1, { key: "k1", medium: signedLink("a.jpg", NOW.getTime() + 60 * MINUTE), large: signedLink("b.jpg", NOW.getTime() + 20 * MINUTE) }),
        media(2, { key: "k2", large: signedLink("c.jpg", NOW.getTime() + 60 * MINUTE) }),
      ],
    };
    expect((await freshPickPhotoLink(ref(ID1, "k2"), "large"))?.until).toBe(NOW.getTime() + 15 * MINUTE);
  });

  it("serves the remembered link until its time is up, and reads again from then on", async () => {
    linksExpireIn = 30;
    const first = await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    expect(portalReads()).toHaveLength(1);
    advance(25 * MINUTE - 1);
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "thumb"))?.url).toBe(first?.url);
    expect(portalReads()).toHaveLength(1);
    advance(1);
    await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    expect(portalReads()).toHaveLength(2);
  });

  it("serves the second call from the store when this instance's copy was forgotten", async () => {
    await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    forgetPickPhotosForTests();
    const again = await freshPickPhotoLink(ref(ID2, "j1"), "thumb");
    expect(again?.url).toBe(thumbLink(ID2, "j1"));
    expect(portalReads()).toHaveLength(1);
  });

  it("serves the call from this instance's copy when the store lost its own", async () => {
    await freshPickPhotoLink(ref(ID1, "k1"), "large");
    await backend.delete(keys.realtorPhotos(link.key, ID1));
    expect((await freshPickPhotoLink(ref(ID1, "k2"), "large"))?.url).toBe(largeLink(ID1, "k2"));
    expect(portalReads()).toHaveLength(1);
  });

  it("remembers the links in the store under the link's key, with an expiry of its own", async () => {
    await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    await freshPickPhotoLink(ref(ID1, "k1"), "large");
    const all = JSON.parse((await backend.get(keys.realtorPhotos(link.key, "all"))) as string);
    expect(all).toMatchObject({ v: 1, until: NOW.getTime() + 25 * MINUTE });
    expect(all.value[ID1].map((photo: { key: string }) => photo.key)).toEqual(["k1", "k2", "#2"]);
    expect(all.value[ID1][0]).toEqual({ key: "k1", label: "kitchen", medium: thumbLink(ID1, "k1"), large: null });
    const one = JSON.parse((await backend.get(keys.realtorPhotos(link.key, ID1))) as string);
    expect(one.value[0]).toEqual({ key: "k1", label: "kitchen", medium: thumbLink(ID1, "k1"), large: largeLink(ID1, "k1") });
    // The store lets go of it when the links are no longer good.
    advance(25 * MINUTE + 1000);
    expect(await backend.get(keys.realtorPhotos(link.key, "all"))).toBeNull();
    expect(await backend.get(keys.realtorPhotos(link.key, ID1))).toBeNull();
  });

  it("uses what another instance left in the store, without any request", async () => {
    await backend.set(
      keys.realtorPhotos(link.key, "all"),
      JSON.stringify({ v: 1, until: NOW.getTime() + 10 * MINUTE, value: { [ID1]: [{ key: "k1", label: null, medium: "https://photos.example.test/elsewhere.jpg", large: null }] } }),
      600,
    );
    const result = await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    expect(result).toEqual({ url: "https://photos.example.test/elsewhere.jpg", until: NOW.getTime() + 10 * MINUTE });
    expect(calls).toHaveLength(0);
  });

  it("passes on only https links from what the store holds", async () => {
    const until = NOW.getTime() + 10 * MINUTE;
    const entry = (photos: unknown[]) => JSON.stringify({ v: 1, until, value: { [ID1]: photos } });
    await backend.set(
      keys.realtorPhotos(link.key, "all"),
      entry([
        { key: "k1", label: null, medium: "http://photos.example.test/plain.jpg", large: "https://photos.example.test/big.jpg" },
        { key: "k2", label: null, medium: "javascript:alert(1)", large: null },
        { key: "k3", label: null, medium: 7, large: { href: "https://photos.example.test/x.jpg" } },
      ]),
      600,
    );
    // The other rendition when that one is fine, else nothing.
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "thumb")).toEqual({ url: "https://photos.example.test/big.jpg", until });
    expect(await freshPickPhotoLink(ref(ID1, "k2"), "thumb")).toBeNull();
    expect(await freshPickPhotoLink(ref(ID1, "k3"), "thumb")).toBeNull();
    expect(setReads()).toHaveLength(0);

    await backend.set(
      keys.realtorPhotos(link.key, ID1),
      JSON.stringify({
        v: 1,
        until,
        value: [
          { key: "k1", label: null, medium: "https://photos.example.test/small.jpg", large: "http://photos.example.test/plain.jpg" },
          { key: "k2", label: null, medium: "ftp://photos.example.test/a.jpg", large: "//photos.example.test/b.jpg" },
        ],
      }),
      600,
    );
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toEqual({ url: "https://photos.example.test/small.jpg", until });
    expect(await freshPickPhotoLink(ref(ID1, "k2"), "large")).toBeNull();
    expect(propertyReads()).toHaveLength(0);
  });

  it("counts a stored entry without a value as a remembered failure: null, no throw, no request", async () => {
    const until = NOW.getTime() + 10 * MINUTE;
    await backend.set(keys.realtorPhotos(link.key, "all"), JSON.stringify({ v: 1, until }), 600);
    await backend.set(keys.realtorPhotos(link.key, ID1), JSON.stringify({ v: 1, until }), 600);
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "thumb")).toBeNull();
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    expect(portalReads()).toHaveLength(0);
  });

  it.each([
    ["an entry that is out of date", { v: 1, until: NOW.getTime(), value: {} }],
    ["an entry of another version", { v: 2, until: NOW.getTime() + 10 * MINUTE, value: {} }],
    ["an entry without an end", { v: 1, value: {} }],
    ["a string", "hello"],
    ["a number", 7],
  ])("reads the portal when the store holds %s", async (_name, stored) => {
    await backend.set(keys.realtorPhotos(link.key, "all"), JSON.stringify(stored));
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "thumb"))?.url).toBe(thumbLink(ID1, "k1"));
    expect(setReads()).toHaveLength(1);
  });

  it("reads the portal when the store holds text that is not JSON", async () => {
    await backend.set(keys.realtorPhotos(link.key, "all"), "{broken");
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "thumb"))?.url).toBe(thumbLink(ID1, "k1"));
  });

  it("gives null, not an error, when the store rejects everything", async () => {
    await storeTheList();
    setStoreForTests(
      new Store({
        kind: "memory",
        persistent: false,
        get: () => Promise.reject(new Error("boom")),
        getMany: () => Promise.reject(new Error("boom")),
        set: () => Promise.reject(new Error("boom")),
        delete: () => Promise.reject(new Error("boom")),
        increment: () => Promise.reject(new Error("boom")),
        setIfAbsent: () => Promise.reject(new Error("boom")),
      }),
    );
    // With the store gone the list is not known either, so nothing can be answered: and nothing throws.
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "thumb")).toBeNull();
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
  });

  it("goes by the clock when deciding whether a remembered link is still good", async () => {
    await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    expect(portalReads()).toHaveLength(1);
    advance(24 * MINUTE);
    await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    expect(portalReads()).toHaveLength(1);
    advance(2 * MINUTE);
    await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    expect(portalReads()).toHaveLength(2);
  });

  it("reads again when both this instance's copy and the store's were lost", async () => {
    await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    forgetPickPhotosForTests();
    forgetPickPhotosForTests();
    await backend.delete(keys.realtorPhotos(link.key, "all"));
    await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    expect(portalReads()).toHaveLength(2);
  });
});

describe("freshPickPhotoLink: when the portal cannot be read", () => {
  beforeEach(async () => {
    await storeTheList();
  });

  it.each([
    ["thumb", "failPhotoSets"],
    ["large", "failPhotos"],
  ] as const)("gives null and does not ask again for 3 minutes (%s)", async (size, failing) => {
    options[failing] = true;
    expect(await freshPickPhotoLink(ref(ID1, "k1"), size)).toBeNull();
    const first = calls.length;
    expect(first).toBe(2);
    advance(3 * MINUTE - 1);
    expect(await freshPickPhotoLink(ref(ID1, "k1"), size)).toBeNull();
    expect(await freshPickPhotoLink(ref(ID1, "k2"), size)).toBeNull();
    expect(calls).toHaveLength(first);
  });

  it.each([
    ["thumb", "failPhotoSets"],
    ["large", "failPhotos"],
  ] as const)("asks again from the 3 minute mark, and recovers (%s)", async (size, failing) => {
    options[failing] = true;
    await freshPickPhotoLink(ref(ID1, "k1"), size);
    options[failing] = false;
    advance(3 * MINUTE);
    const result = await freshPickPhotoLink(ref(ID1, "k1"), size);
    expect(result?.url).toBe(size === "thumb" ? thumbLink(ID1, "k1") : largeLink(ID1, "k1"));
    expect(calls).toHaveLength(4);
  });

  it("remembers the failure in the store as well, for another instance", async () => {
    options.failPhotoSets = true;
    await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    const first = calls.length;
    forgetPickPhotosForTests();
    expect(await freshPickPhotoLink(ref(ID2, "j1"), "thumb")).toBeNull();
    expect(calls).toHaveLength(first);
    const stored = JSON.parse((await backend.get(keys.realtorPhotos(link.key, "all"))) as string);
    expect(stored).toEqual({ v: 1, until: NOW.getTime() + 3 * MINUTE, value: null });
  });

  it("does not let a failure of the small read stop the full-size read, or the other way round", async () => {
    options.failPhotoSets = true;
    await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "large"))?.url).toBe(largeLink(ID1, "k1"));
    options.failPhotoSets = false;
    options.failPhotos = true;
    expect(await freshPickPhotoLink(ref(ID2, "j1"), "large")).toBeNull();
    advance(3 * MINUTE);
    expect((await freshPickPhotoLink(ref(ID1, "k1"), "thumb"))?.url).toBe(thumbLink(ID1, "k1"));
  });

  it("keeps a failure of one property's full-size read apart from another property's", async () => {
    options.photosById = { [ID2]: fullSets()[ID2] };
    options.failPhotos = true;
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    options.failPhotos = false;
    expect((await freshPickPhotoLink(ref(ID2, "j1"), "large"))?.url).toBe(largeLink(ID2, "j1"));
  });

  it("treats a sign-in the portal refuses as a failure too", async () => {
    options.override = (call) => (isSignIn(call) ? json({ message: "no" }, 403) : undefined);
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "thumb")).toBeNull();
    expect(calls).toHaveLength(1);
    expect(await freshPickPhotoLink(ref(ID2, "j1"), "thumb")).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("treats a rejected request as a failure", async () => {
    stubFetch(() => {
      throw new TypeError("socket hang up");
    });
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "thumb")).toBeNull();
  });

  it("leaves no secret in the log for the failures the portal can send", async () => {
    options.failPhotoSets = json({ errors: [{ message: `bad ${TEST_SESSION} ${TEST_TOKEN} ${TEST_EMAIL}` }] });
    await freshPickPhotoLink(ref(ID1, "k1"), "thumb");
    options.failPhotos = json({ errors: [{ message: `bad ${TEST_SESSION} ${TEST_TOKEN} ${TEST_EMAIL}` }] });
    await freshPickPhotoLink(ref(ID1, "k1"), "large");
    for (const secret of [TEST_TOKEN, TEST_SESSION, TEST_EMAIL, TEST_TOKEN.slice(0, 20), TEST_SESSION.slice(0, 20)]) expect(logs.text()).not.toContain(secret);
  });

});

describe("freshPickPhotoLink: many properties", () => {
  it("still serves a property from the store after this instance has had to drop its copies", async () => {
    const many = forSaleRows(120);
    options = {
      pages: [many.slice(0, 25), many.slice(25, 50), many.slice(50, 75), many.slice(75, 100), many.slice(100)],
      total: 120,
      photosById: Object.fromEntries(many.map((row) => [row.id as string, [media(1, { key: "p1", medium: thumbLink(row.id as string, "p1"), large: largeLink(row.id as string, "p1") })]])),
    };
    await storeTheList();
    for (const row of many) {
      expect((await freshPickPhotoLink(ref(row.id as string, "p1"), "large"))?.url).toBe(largeLink(row.id as string, "p1"));
    }
    expect(propertyReads()).toHaveLength(120);
    // Asking again, in any order, costs no request: what this instance dropped is still in the store.
    for (const row of [...many].reverse()) await freshPickPhotoLink(ref(row.id as string, "p1"), "large");
    expect(propertyReads()).toHaveLength(120);
  });
});

// ---------------------------------------------------------------------------
// loadPickDetails
// ---------------------------------------------------------------------------

describe("loadPickDetails: listings that are not the realtor list's", () => {
  beforeEach(async () => {
    await storeTheList();
  });

  it.each(["realtor", "sample"] as const)("returns a %s listing as it is and asks the portal nothing", async (source) => {
    const listing = makeListing({ id: `${source}:1`, source });
    const loaded = await loadPickDetails(listing);
    expect(loaded).toEqual(listing);
    expect(calls).toHaveLength(0);
  });

  it("removes a photoSources it was sent", async () => {
    const listing = makeListing({ id: "realtor:1", source: "realtor", photos: ["https://p.example.test/1.jpg"], photoSources: ["https://p.example.test/1.jpg?sig=x"] });
    const loaded = await loadPickDetails(listing);
    expect(loaded).not.toHaveProperty("photoSources");
    expect(loaded.photos).toEqual(listing.photos);
    expect(listing.photoSources).toEqual(["https://p.example.test/1.jpg?sig=x"]);
  });

  it("returns an onehome listing that is on no stored list without photoSources", async () => {
    const listing = makeListing({ id: "onehome:NOWTEST~9999", source: "onehome", sourceId: "NOWTEST~9999", photoSources: ["https://p.example.test/1.jpg?sig=x"] });
    const loaded = await loadPickDetails(listing);
    expect(loaded).not.toHaveProperty("photoSources");
    expect(loaded).toEqual({ ...listing, photoSources: undefined });
    expect(calls).toHaveLength(0);
  });

  it("returns an onehome listing as it is when no list is configured", async () => {
    const [pick] = await storeTheList();
    vi.stubEnv("REALTOR_LIST_URLS", "");
    const loaded = await loadPickDetails(pick);
    expect(loaded).toEqual(pick);
    expect(calls).toHaveLength(0);
  });

  it("returns an onehome listing as it is when nothing is stored", async () => {
    const [pick] = await storeTheList();
    setStoreForTests(new Store(new MemoryBackend()));
    const loaded = await loadPickDetails(pick);
    expect(loaded).toEqual(pick);
    expect(loaded).not.toHaveProperty("photoSources");
    expect(calls).toHaveLength(0);
  });

  it("does not find a listing on a stored list that is older than 14 days", async () => {
    const [pick] = await storeTheList();
    advance(15 * 24 * 60 * MINUTE);
    const loaded = await loadPickDetails(pick);
    expect(loaded).toEqual(pick);
    expect(calls).toHaveLength(0);
  });
});

describe("loadPickDetails: a listing on the stored list", () => {
  let picks: Listing[];

  beforeEach(async () => {
    picks = await storeTheList();
  });

  const first = () => picks[0];

  it("sets photos, photoSources, photoCount and photoLabels from one fresh read of that property", async () => {
    const loaded = await loadPickDetails(first());
    expect(propertyReads()).toHaveLength(1);
    expect(signIns()).toHaveLength(1);
    expect(propertyReads()[0].body?.variables?.listingId).toBe(ID1);
    expect(loaded.photos).toEqual([0, 1, 2].map((i) => `/api/realtor-photo?l=${link.key}&p=${ID1}&m=${["k1", "k2", "%232"][i]}`));
    expect(loaded.photoSources).toEqual([largeLink(ID1, "k1"), largeLink(ID1, "k2"), largeLink(ID1, "#2")]);
    expect(loaded.photoCount).toBe(3);
    expect(loaded.photoLabels).toEqual(["kitchen", null, null]);
  });

  it("gives photoSources of the same length and order as photos", async () => {
    options.photosById = {
      [ID1]: [
        media(3, { key: "c", large: largeLink(ID1, "c") }),
        media(1, { key: "a", medium: thumbLink(ID1, "a"), large: largeLink(ID1, "a") }),
        media(2, { key: "b", medium: thumbLink(ID1, "b") }),
      ],
    };
    const loaded = await loadPickDetails(first());
    expect(loaded.photos.map((address) => new URL(address, "https://x.test").searchParams.get("m"))).toEqual(["a", "b", "c"]);
    // The full-size link where there is one, else the small one.
    expect(loaded.photoSources).toEqual([largeLink(ID1, "a"), thumbLink(ID1, "b"), largeLink(ID1, "c")]);
    expect(loaded.photoSources).toHaveLength(loaded.photos.length);
  });

  it("builds the addresses from the link's key and the fresh photo keys, so they resolve through freshPickPhotoLink", async () => {
    const loaded = await loadPickDetails(first());
    expect(loaded.photos.every((address) => address.startsWith(`/api/realtor-photo?l=${link.key}&p=${ID1}&m=`))).toBe(true);
    expect((await freshPickPhotoLink(ref(ID1, "k2"), "large"))?.url).toBe(loaded.photoSources?.[1]);
  });

  it("has no photoLabels when the fresh photos have none, even if the listing had", async () => {
    options.photosById = { [ID1]: [media(1, { key: "a", large: largeLink(ID1, "a") })] };
    const loaded = await loadPickDetails({ ...first(), photoLabels: ["kitchen"] });
    expect(loaded).not.toHaveProperty("photoLabels");
    expect(loaded.photoCount).toBe(1);
  });

  it("takes the number of photos from the fresh read, not from the listing", async () => {
    const loaded = await loadPickDetails({ ...first(), photoCount: 99 });
    expect(loaded.photoCount).toBe(3);
  });

  it("caps the fresh photos at 60", async () => {
    options.photosById = { [ID1]: Array.from({ length: 70 }, (_, i) => media(i, { key: `p${i}`, large: largeLink(ID1, `p${i}`) })) };
    const loaded = await loadPickDetails(first());
    expect(loaded.photos).toHaveLength(60);
    expect(loaded.photoSources).toHaveLength(60);
    expect(loaded.photoCount).toBe(60);
  });

  it("makes no second request for the same property while the links last", async () => {
    await loadPickDetails(first());
    await loadPickDetails(first());
    expect(propertyReads()).toHaveLength(1);
    expect(signIns()).toHaveLength(1);
  });

  it("reads again once the links are no longer good", async () => {
    await loadPickDetails(first());
    advance(26 * MINUTE);
    await loadPickDetails(first());
    expect(propertyReads()).toHaveLength(2);
  });

  it("never modifies the listing it was given, and returns a new object", async () => {
    const listing = { ...first(), photoSources: ["https://p.example.test/old.jpg"] };
    const before = JSON.stringify(listing);
    const loaded = await loadPickDetails(listing);
    expect(JSON.stringify(listing)).toBe(before);
    expect(loaded).not.toBe(listing);
  });

  it("replaces any incoming photoSources", async () => {
    const loaded = await loadPickDetails({ ...first(), photoSources: ["https://evil.example.test/a.jpg", "https://evil.example.test/b.jpg", "https://evil.example.test/c.jpg"] });
    expect(loaded.photoSources).toEqual([largeLink(ID1, "k1"), largeLink(ID1, "k2"), largeLink(ID1, "#2")]);
    expect(JSON.stringify(loaded)).not.toContain("evil.example.test");
  });

  it("keeps the rest of the listing as it came", async () => {
    const listing = { ...first(), distanceMiles: 2.5, location: { lat: 41.7, lng: -81.2 } };
    const loaded = await loadPickDetails(listing);
    expect(loaded).toMatchObject({ id: listing.id, price: listing.price, status: listing.status, distanceMiles: 2.5, location: { lat: 41.7, lng: -81.2 }, description: listing.description, detailsComplete: true });
  });

  it("finds the listing on the stored list by its id, so the second property gets its own photos", async () => {
    const loaded = await loadPickDetails(picks[1]);
    expect(propertyReads()[0].body?.variables?.listingId).toBe(ID2);
    expect(loaded.photoSources).toEqual([largeLink(ID2, "j1")]);
    expect(loaded.photoLabels).toEqual(["bedroom"]);
  });

  describe("when the fresh read fails or returns nothing", () => {
    it.each([
      ["fails", { failPhotos: true } as PortalOptions],
      ["is refused with a web page", { failPhotos: new Response("<html>no</html>", { status: 403 }) }],
      ["finds no media", { photosById: { [ID1]: [] } }],
      ["finds no property", { photosById: {} }],
      ["has only media without a link", { photosById: { [ID1]: [media(1, { key: "a" }), media(2, { key: "b", type: "Video", large: "https://photos.example.test/v.mp4" })] } }],
    ])("keeps the addresses and sets no photoSources when the read %s", async (_name, change) => {
      Object.assign(options, change);
      const listing = { ...first(), photoSources: ["https://p.example.test/old.jpg"] };
      const loaded = await loadPickDetails(listing);
      expect(loaded.photos).toEqual(first().photos);
      expect(loaded.photoCount).toBe(first().photoCount);
      expect(loaded.photoLabels).toEqual(first().photoLabels);
      expect(loaded).not.toHaveProperty("photoSources");
    });

    it("keeps the addresses when the answer is about another property", async () => {
      options.override = (call) => (isPhotos(call) ? json({ data: { listingDetail: { id: ID2, media: fullSets()[ID2] } } }) : undefined);
      const loaded = await loadPickDetails(first());
      expect(loaded.photos).toEqual(first().photos);
      expect(loaded).not.toHaveProperty("photoSources");
    });

    it("does not ask the portal again for 3 minutes", async () => {
      options.failPhotos = true;
      await loadPickDetails(first());
      advance(2 * MINUTE);
      await loadPickDetails(first());
      expect(propertyReads()).toHaveLength(1);
      advance(1 * MINUTE);
      await loadPickDetails(first());
      expect(propertyReads()).toHaveLength(2);
    });
  });

  describe("restoring what a search response cut", () => {
    const LONG = "Bright two-bedroom condo with a balcony. ".repeat(30).trim();
    let cut: Listing;

    beforeEach(() => {
      // What a search response's size cut leaves of a stored pick.
      cut = {
        ...first(),
        description: `${LONG.slice(0, 100)}…`,
        photos: first().photos.slice(0, 1),
        photoCount: 1,
        photoLabels: ["bedroom"],
        detailsComplete: false,
        trimmed: true,
      };
    });

    it("gives the description, photos, labels and count of the stored pick back, and drops trimmed", async () => {
      options.failPhotos = true;
      const loaded = await loadPickDetails(cut);
      expect(loaded.description).toBe(first().description);
      expect(loaded.photos).toEqual(first().photos);
      expect(loaded.photoCount).toBe(first().photoCount);
      expect(loaded.photoLabels).toEqual(first().photoLabels);
      expect(loaded.detailsComplete).toBe(true);
      expect(loaded).not.toHaveProperty("trimmed");
      expect(loaded).not.toHaveProperty("photoSources");
      // The rest is what the search sent.
      expect(loaded).toMatchObject({ id: first().id, distanceMiles: 1, location: { lat: 41.71, lng: -81.2 } });
    });

    it("drops the cut photo labels when the stored pick has none", async () => {
      options = { pages: [[portalRow(ID1, {}, [media(1, { key: "a", medium: thumbLink(ID1, "a") })])]], photoSets: { [ID1]: [media(1, { key: "a", medium: thumbLink(ID1, "a") })] }, failPhotos: true };
      forgetPickPhotosForTests();
      setStoreForTests(new Store((backend = new MemoryBackend())));
      const [pick] = await storeTheList();
      expect(pick).not.toHaveProperty("photoLabels");
      const loaded = await loadPickDetails({ ...pick, photoLabels: ["kitchen"], detailsComplete: false, trimmed: true });
      expect(loaded).not.toHaveProperty("photoLabels");
      expect(loaded.detailsComplete).toBe(true);
    });

    it("then puts the fresh photos over the restored ones", async () => {
      const loaded = await loadPickDetails(cut);
      expect(loaded.description).toBe(first().description);
      expect(loaded.detailsComplete).toBe(true);
      expect(loaded).not.toHaveProperty("trimmed");
      expect(loaded.photoSources).toHaveLength(3);
      expect(loaded.photos).toHaveLength(3);
      expect(loaded.photoCount).toBe(3);
      expect(loaded.photoLabels).toEqual(["kitchen", null, null]);
    });

    it.each([
      ["a different price", { price: 1 }],
      ["a different status", { status: "coming_soon" as const }],
    ])("restores nothing when the stored copy has %s, but still sets the fresh photos", async (_name, change) => {
      const loaded = await loadPickDetails({ ...cut, ...change });
      expect(loaded.description).toBe(cut.description);
      expect(loaded.detailsComplete).toBe(false);
      expect(loaded.trimmed).toBe(true);
      expect(loaded.photoSources).toEqual([largeLink(ID1, "k1"), largeLink(ID1, "k2"), largeLink(ID1, "#2")]);
      expect(loaded.photos).toHaveLength(3);
    });

    it("restores nothing, and sets no photoSources, when the price differs and the fresh read fails", async () => {
      options.failPhotos = true;
      const changed = { ...cut, price: cut.price + 5_000 };
      const loaded = await loadPickDetails(changed);
      expect(loaded).toEqual(changed);
    });

    it("does not touch a complete listing's text even when the price differs", async () => {
      const complete = { ...first(), price: 1, description: "Edited text." };
      const loaded = await loadPickDetails(complete);
      expect(loaded.description).toBe("Edited text.");
      expect(loaded.price).toBe(1);
    });

    it("does not restore for a listing that is already complete", async () => {
      const complete = { ...first(), description: "Edited text." };
      options.failPhotos = true;
      expect((await loadPickDetails(complete)).description).toBe("Edited text.");
    });
  });
});

describe("loadPickDetails: never throws", () => {
  it("returns the listing when the store rejects every call", async () => {
    const [pick] = await storeTheList();
    setStoreForTests(
      new Store({
        kind: "memory",
        persistent: false,
        get: () => Promise.reject(new Error("boom")),
        getMany: () => Promise.reject(new Error("boom")),
        set: () => Promise.reject(new Error("boom")),
        delete: () => Promise.reject(new Error("boom")),
        increment: () => Promise.reject(new Error("boom")),
        setIfAbsent: () => Promise.reject(new Error("boom")),
      }),
    );
    await expect(loadPickDetails(pick)).resolves.toEqual(pick);
  });

  it("returns the listing, without download links, when reading the store itself fails", async () => {
    const [pick] = await storeTheList();
    setStoreForTests({ get: () => Promise.reject(new Error(`boom ${TEST_TOKEN}`)) } as unknown as Store);
    const loaded = await loadPickDetails({ ...pick, photoSources: ["https://p.example.test/x.jpg"] });
    expect(loaded).toEqual(pick);
    // Said by kind only: the message of an unexpected error is not trusted to be free of secrets.
    expect(logs.text()).toContain("details: reading failed (Error)");
    expect(logs.text()).not.toContain("boom");
    expect(logs.text()).not.toContain(TEST_TOKEN);
  });

  it.each([
    ["picks that are not a list", "nope"],
    ["a pick that is not a listing", [null]],
    ["a pick without an id", [{ price: 1 }]],
  ])("returns the listing, and asks the portal nothing, when the stored copy has %s", async (_name, picks) => {
    const [pick] = await storeTheList();
    await backend.set(keys.realtorList(link.key), JSON.stringify({ v: 1, data: { fetchedAt: NOW.toISOString(), picks }, failure: null }));
    await expect(loadPickDetails(pick)).resolves.toEqual(pick);
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    expect(await freshPickPhotoLink(ref(ID1, "k1"), "thumb")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("returns the listing when the portal rejects every request", async () => {
    const [pick] = await storeTheList();
    stubFetch(() => {
      throw new TypeError("offline");
    });
    const loaded = await loadPickDetails(pick);
    expect(loaded.photos).toEqual(pick.photos);
    expect(loaded).not.toHaveProperty("photoSources");
  });

  it("returns the listing when the portal answers nonsense", async () => {
    const [pick] = await storeTheList();
    options.override = (call) => (isPhotos(call) ? json({ data: { listingDetail: { id: ID1, media: [null, 5, "x", { Image: 3 }] } } }) : undefined);
    const loaded = await loadPickDetails(pick);
    expect(loaded.photos).toEqual(pick.photos);
    expect(loaded).not.toHaveProperty("photoSources");
  });

  it("leaves no secret in the log", async () => {
    const [pick] = await storeTheList();
    options.failPhotos = json({ errors: [{ message: `bad ${TEST_SESSION} ${TEST_TOKEN} ${TEST_EMAIL}` }] });
    await loadPickDetails(pick);
    for (const secret of [TEST_TOKEN, TEST_SESSION, TEST_EMAIL]) expect(logs.text()).not.toContain(secret);
  });
});

describe("with two links", () => {
  const TOKEN_2 = `TESTTOKEN${"c".repeat(48)}`;
  const SEARCH_2 = "66666666-7777-8888-9999-000000000000";
  const LINK_2 = `https://portal.onehome.com/en-US/properties/list?token=${TOKEN_2}&SMS=0&searchId=${SEARCH_2}`;
  const SESSION_2 = `SESSION${"d".repeat(48)}`;
  const OTHER = "NOWTEST~2001";
  let twoCalls: StubCall[];

  function twoPortals(): Responder {
    const otherMedia = [media(1, { key: "q1", imageOf: "Kitchen", medium: thumbLink(OTHER, "q1"), large: largeLink(OTHER, "q1") })];
    const base = portalResponder({ pages: [rows()], photoSets: thumbSets(), photosById: fullSets() });
    return (call) => {
      if (isSignIn(call)) {
        const second = call.body?.emailToken === TOKEN_2;
        return json({ sessionToken: second ? SESSION_2 : TEST_SESSION, groupID: second ? "G2" : "G1" });
      }
      const second = call.headers.authorization === `Bearer ${SESSION_2}`;
      if (!second) return base(call);
      if (isListings(call)) {
        const row = portalRow(OTHER, { ListingId: "T5000201", StreetNumber: "88", StreetName: "Wexmoor", StreetSuffix: "Ct", UnitNumber: null }, otherMedia);
        return json({ data: { listingsBySavedSearchId: { pageInfo: { totalElements: 1, totalPages: 1 }, listings: [row] } } });
      }
      if (isPhotoSets(call)) return json({ data: { listingDetails: [{ id: OTHER, media: otherMedia }] } });
      if (isPhotos(call)) return json({ data: { listingDetail: { id: OTHER, media: otherMedia } } });
      return portalResponder({ name: "Second list" })(call);
    };
  }

  beforeEach(async () => {
    vi.stubEnv("REALTOR_LIST_URLS", `${TEST_LINK} ${LINK_2}`);
    ({ calls: twoCalls } = stubFetch(twoPortals()));
    calls = twoCalls;
    await loadRealtorLists({ demo: false, now: NOW });
    calls.length = 0;
  });

  it("finds a listing on the second link and reads its photos with that link's session", async () => {
    const [, second] = configuredLinks();
    expect(second.key).not.toBe(link.key);
    const lists = await loadRealtorLists({ demo: false, now: NOW });
    const pick = lists?.picks.find((p) => p.id === `onehome:${OTHER}`) as Listing;
    expect(pick).toBeDefined();
    const loaded = await loadPickDetails(pick);
    expect(loaded.photos).toEqual([`/api/realtor-photo?l=${second.key}&p=${OTHER}&m=q1`]);
    expect(loaded.photoSources).toEqual([largeLink(OTHER, "q1")]);
    expect(calls.filter(isSignIn).map((c) => c.body?.emailToken)).toEqual([TOKEN_2]);
    expect(propertyReads()).toHaveLength(1);
    expect(propertyReads()[0].headers.authorization).toBe(`Bearer ${SESSION_2}`);
    expect(propertyReads()[0].body?.variables).toEqual({ listingId: OTHER, groupId: "G2" });
  });

  it("answers an address of the second link through the second link", async () => {
    const [, second] = configuredLinks();
    const result = await freshPickPhotoLink({ list: second.key, property: OTHER, photo: "q1" }, "thumb");
    expect(result?.url).toBe(thumbLink(OTHER, "q1"));
    expect(calls.filter(isSignIn).map((c) => c.body?.emailToken)).toEqual([TOKEN_2]);
    // A property of the first link is not reachable through the second link's address.
    expect(await freshPickPhotoLink({ list: second.key, property: ID1, photo: "k1" }, "large")).toBeNull();
  });
});

describe("freshPickPhotoLink: when something other than a portal failure goes wrong", () => {
  type PhotosModule = typeof import("./photos");
  let fresh: PhotosModule;
  let freshBackend: MemoryBackend;
  let freshIndex: typeof import("./index");

  /** The modules are loaded again, so that the mocked ones are the ones photos.ts uses. */
  async function load(mocks: () => void): Promise<void> {
    vi.resetModules();
    mocks();
    const freshStore = await import("../../store");
    freshBackend = new MemoryBackend();
    freshStore.setStoreForTests(new freshStore.Store(freshBackend));
    freshIndex = await import("./index");
    fresh = await import("./photos");
  }

  afterEach(async () => {
    const freshStore = await import("../../store");
    freshStore.setStoreForTests(undefined);
    vi.doUnmock("./onehome");
    vi.doUnmock("./index");
    vi.resetModules();
  });

  it("logs by kind only, and remembers the failure, when fetching the photos throws something else", async () => {
    let asked = 0;
    await load(() => {
      vi.doMock("./onehome", async (importOriginal) => ({
        ...(await importOriginal<typeof import("./onehome")>()),
        readPortalPhotos: () => {
          asked += 1;
          throw new TypeError(`boom ${TEST_TOKEN} ${TEST_SESSION} ${TEST_EMAIL}`);
        },
      }));
    });
    await freshIndex.loadRealtorLists({ demo: false, now: NOW });
    expect(await fresh.freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    expect(asked).toBe(1);
    expect(logs.text()).toContain("[listings:onehome] photos: reading failed (TypeError)");
    for (const secret of [TEST_TOKEN, TEST_SESSION, TEST_EMAIL, "boom"]) expect(logs.text()).not.toContain(secret);
    // Remembered for 3 minutes, in the store as well.
    expect(await fresh.freshPickPhotoLink(ref(ID1, "k2"), "large")).toBeNull();
    expect(asked).toBe(1);
    const stored = JSON.parse((await freshBackend.get(keys.realtorPhotos(link.key, ID1))) as string);
    expect(stored).toEqual({ v: 1, until: NOW.getTime() + 3 * MINUTE, value: null });
    advance(3 * MINUTE);
    expect(await fresh.freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    expect(asked).toBe(2);
  });

  it("logs by kind only, and treats the property as not on the list, when the stored list cannot be read", async () => {
    await load(() => {
      vi.doMock("./index", async (importOriginal) => ({
        ...(await importOriginal<typeof import("./index")>()),
        storedRealtorList: () => {
          throw new RangeError(`broken ${TEST_TOKEN} ${TEST_SESSION} ${TEST_EMAIL}`);
        },
      }));
    });
    calls.length = 0;
    expect(await fresh.freshPickPhotoLink(ref(ID1, "k1"), "large")).toBeNull();
    expect(logs.text()).toContain("[listings:onehome] photos: the stored list could not be read (RangeError)");
    for (const secret of [TEST_TOKEN, TEST_SESSION, TEST_EMAIL, "broken"]) expect(logs.text()).not.toContain(secret);
    expect(calls).toHaveLength(0);
  });
});
