import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "../realtor/test-fixtures";
import { keys, setStoreForTests, Store } from "../../store";
import { MemoryBackend } from "../../store/memory";
import { clearAppEnv } from "../../testing/factories";
import { demoRealtorList } from "./demo";
import { configuredLinks, loadRealtorLists, readRealtorList, storedRealtorList, summarizeRealtorLists } from "./index";
import { parsePortalLink, type PortalLink } from "./link";
import { readPortalList, RealtorListError } from "./onehome";
import {
  forSaleRows,
  html,
  isListings,
  isSignIn,
  media,
  NOW,
  portalResponder,
  portalRow,
  spyOnConsole,
  stubFetch,
  TEST_EMAIL,
  TEST_LINK,
  TEST_LIST_NAME,
  TEST_SEARCH_ID,
  TEST_SESSION,
  TEST_TOKEN,
  type Responder,
  type StubCall,
} from "./test-fixtures";

const HOUR = 3_600_000;
const link = parsePortalLink(TEST_LINK) as PortalLink;
/** What one read of the mixed list costs: sign-in, saved search, one page of listings, and the photo index of the for-sale rows. */
const READ = 4;
const EARLIER_COPY = "The copy read earlier is used until the list can be read again.";
const TOO_OLD = "too old to say what is still for sale";

let backend: MemoryBackend;
let portal: Responder;
let calls: StubCall[];
let logs: ReturnType<typeof spyOnConsole>;

/** `hours` after NOW. */
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

beforeEach(() => {
  backend = new MemoryBackend();
  setStoreForTests(new Store(backend));
  clearAppEnv();
  vi.stubEnv("REALTOR_LIST_URLS", TEST_LINK);
  logs = spyOnConsole();
  portal = portalResponder({ pages: [mixedRows()] });
  ({ calls } = stubFetch((call) => portal(call)));
});

afterEach(() => {
  setStoreForTests(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Three for sale (one coming soon), one sold, two off the market, one without a price, one of unknown status. */
function mixedRows() {
  return [
    portalRow("NOWTEST~1001", { ListingId: "T5000001" }),
    portalRow("NOWTEST~1002", { ListingId: "T5000002", StreetNumber: "940", StreetName: "Bellwether Pointe", StreetSuffix: undefined, UnitNumber: "301" }),
    portalRow("NOWTEST~1003", { ListingId: "T5000003", StandardStatus: "ComingSoon", MlsStatus: "Coming Soon", StreetNumber: "88", StreetName: "Wexmoor", StreetSuffix: "Ct", UnitNumber: null }),
    portalRow("NOWTEST~1004", { StandardStatus: "Closed", MlsStatus: "Closed" }),
    portalRow("NOWTEST~1005", { StandardStatus: "Pending", MlsStatus: "Pending" }),
    portalRow("NOWTEST~1006", { StandardStatus: "Withdrawn", MlsStatus: "Withdrawn" }),
    portalRow("NOWTEST~1007", { ListPrice: undefined }),
    portalRow("NOWTEST~1008", { StandardStatus: "Mystery", MlsStatus: undefined }),
  ];
}

const signInCalls = () => calls.filter(isSignIn);

async function unreachableMessage(): Promise<string> {
  const saved = portal;
  portal = () => json({}, 500);
  try {
    await readPortalList(link);
  } catch (error) {
    portal = saved;
    return (error as RealtorListError).message;
  }
  throw new Error("expected a failure");
}

describe("readRealtorList", () => {
  it("keeps the for-sale entries as picks and counts the rest", async () => {
    const data = await readRealtorList(link, NOW);
    expect(data.name).toBe(TEST_LIST_NAME);
    expect(data.fetchedAt).toBe(NOW.toISOString());
    expect(data.total).toBe(8);
    expect(data.picks.map((p) => p.id)).toEqual(["onehome:NOWTEST~1001", "onehome:NOWTEST~1002", "onehome:NOWTEST~1003"]);
    expect(data.picks.map((p) => p.status)).toEqual(["for_sale", "for_sale", "coming_soon"]);
    expect(data.sold).toBe(1);
    // Pending, withdrawn, and the one whose status is not stated.
    expect(data.offMarket).toBe(3);
    expect(data.unusable).toBe(1);
  });

  it("counts an entry with an unknown status as off the market, never as a pick", async () => {
    portal = portalResponder({ pages: [[portalRow("NOWTEST~1001"), portalRow("NOWTEST~1008", { StandardStatus: undefined, MlsStatus: undefined })]] });
    const data = await readRealtorList(link, NOW);
    expect(data.picks).toHaveLength(1);
    expect(data.offMarket).toBe(1);
  });

  it("throws unexpected when every entry has a status it does not understand", async () => {
    portal = portalResponder({
      pages: [[portalRow("NOWTEST~1001", { StandardStatus: "Mystery" }), portalRow("NOWTEST~1002", { StandardStatus: undefined, MlsStatus: undefined })]],
    });
    const error = await readRealtorList(link, NOW).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RealtorListError);
    expect((error as RealtorListError).failure).toBe("unexpected");
  });

  it("does not treat an empty list as unreadable", async () => {
    portal = portalResponder({ pages: [[]] });
    const data = await readRealtorList(link, NOW);
    expect(data).toMatchObject({ total: 0, sold: 0, offMarket: 0, unusable: 0, picks: [] });
  });

  it("gives one pick for an id the portal repeats", async () => {
    const same = portalRow("NOWTEST~1001");
    portal = portalResponder({ pages: [[...forSaleRows(24, 10), same], [same, portalRow("NOWTEST~2000", { ListPrice: 160_000, StreetName: "Wexmoor" })]] });
    const data = await readRealtorList(link, NOW);
    expect(data.picks.filter((p) => p.id === "onehome:NOWTEST~1001")).toHaveLength(1);
    expect(new Set(data.picks.map((p) => p.id)).size).toBe(data.picks.length);
    expect(data.picks).toHaveLength(26);
  });

  it("carries the list name and MLS number on every pick", async () => {
    const data = await readRealtorList(link, NOW);
    expect(data.picks[0].realtorPick).toEqual({ list: TEST_LIST_NAME, mlsNumber: "T5000001" });
    expect(data.picks.every((p) => p.realtorPick?.list === TEST_LIST_NAME)).toBe(true);
  });
});

describe("loadRealtorLists with a portal", () => {
  it("returns null when REALTOR_LIST_URLS is empty, and asks nobody", async () => {
    vi.stubEnv("REALTOR_LIST_URLS", "");
    expect(await loadRealtorLists({ demo: false, now: NOW })).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("returns null when REALTOR_LIST_URLS holds nothing usable", async () => {
    vi.stubEnv("REALTOR_LIST_URLS", "https://portal.example.test/?token=abc http://portal.onehome.com/?token=abc");
    expect(await loadRealtorLists({ demo: false, now: NOW })).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("reads the portal on the first call and stores the list under the link's key", async () => {
    const lists = await loadRealtorLists({ demo: false, now: NOW });
    expect(calls).toHaveLength(READ);
    expect(lists?.picks).toHaveLength(3);
    expect(lists?.totals).toEqual({ fetchedAt: NOW.toISOString(), total: 8, forSale: 4, sold: 1, offMarket: 3, unusable: 1, problem: null });
    const raw = await backend.get(keys.realtorList(link.key));
    expect(raw).not.toBeNull();
    const stored = JSON.parse(raw as string);
    expect(stored.v).toBe(1);
    expect(stored.failure).toBeNull();
    expect(stored.data.picks).toHaveLength(3);
  });

  it("stores neither the token, the session token, the e-mail nor the link", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    const raw = (await backend.get(keys.realtorList(link.key))) as string;
    for (const secret of [TEST_TOKEN, TEST_SESSION, TEST_EMAIL, "example.test", "onehome.com", "token=", TEST_TOKEN.slice(0, 12), TEST_SESSION.slice(0, 12)]) {
      expect(raw, secret).not.toContain(secret);
    }
    // Nor does the key the list is kept under give the token away.
    expect(keys.realtorList(link.key)).not.toContain(TEST_TOKEN.slice(0, 12));
  });

  it("stores the list even after a failed read without any secret in it", async () => {
    portal = () => json({ error: TEST_TOKEN, email: TEST_EMAIL, session: TEST_SESSION }, 403);
    await loadRealtorLists({ demo: false, now: NOW });
    const raw = (await backend.get(keys.realtorList(link.key))) as string;
    for (const secret of [TEST_TOKEN, TEST_SESSION, TEST_EMAIL]) expect(raw).not.toContain(secret);
    expect(`${logs.text()}`).not.toContain(TEST_TOKEN);
  });

  it("makes no request for a second call within 48 hours", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    const first = calls.length;
    const again = await loadRealtorLists({ demo: false, now: at(47) });
    expect(calls).toHaveLength(first);
    expect(again?.picks).toHaveLength(3);
    expect(again?.totals.fetchedAt).toBe(NOW.toISOString());
  });

  it("reads the portal again after 48 hours", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    const first = calls.length;
    const later = await loadRealtorLists({ demo: false, now: at(49) });
    expect(calls.length).toBe(first + READ);
    expect(later?.totals.fetchedAt).toBe(at(49).toISOString());
  });

  it("honours REALTOR_LIST_REFRESH_HOURS=1", async () => {
    vi.stubEnv("REALTOR_LIST_REFRESH_HOURS", "1");
    await loadRealtorLists({ demo: false, now: NOW });
    await loadRealtorLists({ demo: false, now: at(0.5) });
    expect(calls).toHaveLength(READ);
    await loadRealtorLists({ demo: false, now: at(1.1) });
    expect(calls).toHaveLength(2 * READ);
  });

  it("honours a longer REALTOR_LIST_REFRESH_HOURS", async () => {
    vi.stubEnv("REALTOR_LIST_REFRESH_HOURS", "100");
    await loadRealtorLists({ demo: false, now: NOW });
    await loadRealtorLists({ demo: false, now: at(99) });
    expect(calls).toHaveLength(READ);
    await loadRealtorLists({ demo: false, now: at(101) });
    expect(calls).toHaveLength(2 * READ);
  });

  it("with refresh: true reads again only when the copy is more than an hour old", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    await loadRealtorLists({ demo: false, now: at(0.5), refresh: true });
    expect(calls).toHaveLength(READ);
    await loadRealtorLists({ demo: false, now: at(1.2), refresh: true });
    expect(calls).toHaveLength(2 * READ);
  });

  it("without refresh, a copy 1.2 hours old is used as it is", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    await loadRealtorLists({ demo: false, now: at(1.2) });
    expect(calls).toHaveLength(READ);
  });

  it("shares one read between two simultaneous loads", async () => {
    const [a, b] = await Promise.all([loadRealtorLists({ demo: false, now: NOW }), loadRealtorLists({ demo: false, now: NOW })]);
    expect(calls).toHaveLength(READ);
    expect(a?.stamp).toBe(b?.stamp);
  });
});

describe("loadRealtorLists when the portal fails", () => {
  const fail500: Responder = () => json({ message: "down" }, 500);

  it("keeps the earlier picks and totals, and names the problem plus the earlier-copy sentence", async () => {
    const good = await loadRealtorLists({ demo: false, now: NOW });
    const expected = `${await unreachableMessage()} ${EARLIER_COPY}`;
    portal = fail500;
    const failed = await loadRealtorLists({ demo: false, now: at(49) });
    expect(failed?.picks).toEqual(good?.picks);
    expect(failed?.totals).toEqual({ ...good?.totals, problem: expected });
    expect(failed?.totals.fetchedAt).toBe(NOW.toISOString());
  });

  it("does not ask the portal again for an hour after a failure", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    portal = fail500;
    await loadRealtorLists({ demo: false, now: at(49) });
    const afterFailure = calls.length;
    // The good read, and the failed one's sign-in.
    expect(afterFailure).toBe(READ + 1);

    const quiet = await loadRealtorLists({ demo: false, now: at(49.5) });
    expect(calls).toHaveLength(afterFailure);
    expect(quiet?.totals.problem).toContain(EARLIER_COPY);
    expect(quiet?.picks).toHaveLength(3);

    await loadRealtorLists({ demo: false, now: at(50.1) });
    expect(calls.length).toBeGreaterThan(afterFailure);
  });

  it("with refresh: true asks again five minutes after a failure, not before", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    portal = fail500;
    await loadRealtorLists({ demo: false, now: at(49) });
    const afterFailure = calls.length;

    await loadRealtorLists({ demo: false, now: new Date(at(49).getTime() + 4 * 60_000), refresh: true });
    expect(calls).toHaveLength(afterFailure);

    await loadRealtorLists({ demo: false, now: new Date(at(49).getTime() + 6 * 60_000), refresh: true });
    expect(calls.length).toBeGreaterThan(afterFailure);
  });

  it("recovers on the next successful read and clears the problem", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    const saved = portal;
    portal = fail500;
    await loadRealtorLists({ demo: false, now: at(49) });
    portal = saved;
    const recovered = await loadRealtorLists({ demo: false, now: at(51) });
    expect(recovered?.totals.problem).toBeNull();
    expect(recovered?.totals.fetchedAt).toBe(at(51).toISOString());
  });

  it("gives no picks, no fetchedAt and the problem when the first read fails", async () => {
    portal = fail500;
    const lists = await loadRealtorLists({ demo: false, now: NOW });
    expect(lists?.picks).toEqual([]);
    expect(lists?.totals.fetchedAt).toBeNull();
    expect(lists?.totals).toMatchObject({ total: 0, forSale: 0, sold: 0, offMarket: 0, unusable: 0 });
    expect(lists?.totals.problem).toBe(await unreachableMessage());
    expect(lists?.totals.problem).not.toContain(EARLIER_COPY);
  });

  it("treats a list the reader cannot make sense of as a failed read", async () => {
    portal = portalResponder({ pages: [[portalRow("NOWTEST~1001", { StandardStatus: "Mystery" })]] });
    const lists = await loadRealtorLists({ demo: false, now: NOW });
    expect(lists?.picks).toEqual([]);
    expect(lists?.totals.problem).toContain("without saying which properties are still for sale");
  });

  it("ignores a stored copy older than 14 days", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    portal = fail500;
    const lists = await loadRealtorLists({ demo: false, now: at(15 * 24) });
    expect(calls).toHaveLength(READ + 1);
    expect(lists?.picks).toEqual([]);
    expect(lists?.totals.fetchedAt).toBeNull();
    expect(lists?.totals.problem).not.toContain(EARLIER_COPY);
  });

  it("still uses a stored copy that is 13 days old, but only to mark: it is too old to vouch", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    portal = fail500;
    const lists = await loadRealtorLists({ demo: false, now: at(13 * 24) });
    expect(lists?.markOnly).toHaveLength(3);
    expect(lists?.picks).toEqual([]);
    expect(lists?.totals.problem).toContain(TOO_OLD);
    expect(lists?.totals.problem).not.toContain(EARLIER_COPY);
    expect(lists?.totals.fetchedAt).toBe(NOW.toISOString());
  });

  it("does not use a copy at all after 14 days: neither picks nor marks", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    portal = fail500;
    const lists = await loadRealtorLists({ demo: false, now: at(14 * 24 + 1) });
    expect(lists?.picks).toEqual([]);
    expect(lists?.markOnly).toEqual([]);
    expect(lists?.totals.fetchedAt).toBeNull();
    expect(lists?.totals.problem).not.toContain(TOO_OLD);
  });

  it("never throws when the store's backend rejects every call", async () => {
    const rejecting = {
      kind: "memory" as const,
      persistent: false,
      get: () => Promise.reject(new Error(`boom ${TEST_TOKEN}`)),
      getMany: () => Promise.reject(new Error("boom")),
      set: () => Promise.reject(new Error("boom")),
      delete: () => Promise.reject(new Error("boom")),
      increment: () => Promise.reject(new Error("boom")),
      setIfAbsent: () => Promise.reject(new Error("boom")),
    };
    setStoreForTests(new Store(rejecting));
    const lists = await loadRealtorLists({ demo: false, now: NOW });
    // The list is read from the portal every time, but the search is not failed.
    expect(lists?.picks).toHaveLength(3);
  });

  it("never throws when the store itself throws", async () => {
    class BrokenStore extends Store {
      override async get<T>(): Promise<T | null> {
        throw new Error(`store exploded ${TEST_TOKEN}`);
      }
    }
    setStoreForTests(new BrokenStore(new MemoryBackend()));
    const lists = await loadRealtorLists({ demo: false, now: NOW });
    expect(lists).not.toBeNull();
    expect(lists?.picks).toEqual([]);
    expect(lists?.totals.problem).toBe("The realtor's list could not be read because of an unexpected error.");
    expect(logs.text()).not.toContain(TEST_TOKEN);
  });

  it("does not leak the token when the failure is not one the reader raised", async () => {
    portal = () => {
      throw new RangeError(`weird ${TEST_TOKEN}`);
    };
    const lists = await loadRealtorLists({ demo: false, now: NOW });
    expect(lists?.totals.problem).toBeTruthy();
    expect(JSON.stringify(lists)).not.toContain(TEST_TOKEN);
    expect(logs.text()).not.toContain(TEST_TOKEN);
  });

  it("reports an HTML refusal in words for the owner", async () => {
    portal = () => html("<html>blocked</html>", 403);
    const lists = await loadRealtorLists({ demo: false, now: NOW });
    expect(lists?.totals.problem).toContain("turned this app's request away");
  });
});

describe("loadRealtorLists: an old copy only marks", () => {
  const fail500: Responder = () => json({ message: "down" }, 500);

  /** Read the list at NOW, then load it `hours` later while the portal keeps failing. */
  async function failingAfter(hours: number) {
    await loadRealtorLists({ demo: false, now: NOW });
    portal = fail500;
    return loadRealtorLists({ demo: false, now: at(hours) });
  }

  it("keeps vouching at 72 hours: the properties are picks, nothing only marks, and the earlier-copy sentence ends the problem", async () => {
    const lists = await failingAfter(72);
    expect(lists?.picks.map((p) => p.id)).toEqual(["onehome:NOWTEST~1001", "onehome:NOWTEST~1002", "onehome:NOWTEST~1003"]);
    expect(lists?.markOnly).toEqual([]);
    expect(lists?.totals.problem?.endsWith(` ${EARLIER_COPY}`)).toBe(true);
    expect(lists?.totals.problem).not.toContain(TOO_OLD);
  });

  it("vouches at 95 hours and no longer at exactly 96 (twice the default 48-hour refresh)", async () => {
    const young = await failingAfter(95);
    expect(young?.picks).toHaveLength(3);
    expect(young?.markOnly).toEqual([]);

    const old = await loadRealtorLists({ demo: false, now: at(96) });
    expect(old?.picks).toEqual([]);
    expect(old?.markOnly.map((p) => p.id)).toEqual(["onehome:NOWTEST~1001", "onehome:NOWTEST~1002", "onehome:NOWTEST~1003"]);
    expect(old?.totals.problem).toContain(TOO_OLD);
    expect(old?.totals.problem).not.toContain(EARLIER_COPY);
  });

  it("says the same at 120 hours", async () => {
    const lists = await failingAfter(120);
    expect(lists?.picks).toEqual([]);
    expect(lists?.markOnly).toHaveLength(3);
    expect(lists?.totals.problem).toContain(TOO_OLD);
  });

  it("puts the failure's own words before the old-copy sentence", async () => {
    const expected = await unreachableMessage();
    const lists = await failingAfter(100);
    expect(lists?.totals.problem?.startsWith(expected)).toBe(true);
    expect(lists?.totals.problem).toContain(TOO_OLD);
  });

  it("still describes the copy in use in the totals, old or not", async () => {
    const good = await loadRealtorLists({ demo: false, now: NOW });
    portal = fail500;
    const old = await loadRealtorLists({ demo: false, now: at(100) });
    expect(old?.totals).toEqual({ ...good?.totals, problem: old?.totals.problem });
    expect(old?.totals).toMatchObject({ fetchedAt: NOW.toISOString(), total: 8, forSale: 4, sold: 1, offMarket: 3, unusable: 1 });
  });

  it("has nothing that only marks while the list reads fine", async () => {
    const lists = await loadRealtorLists({ demo: false, now: NOW });
    expect(lists?.markOnly).toEqual([]);
    const later = await loadRealtorLists({ demo: false, now: at(49) });
    expect(later?.markOnly).toEqual([]);
    expect(later?.picks).toHaveLength(3);
  });

  it("goes back to picks as soon as the list can be read again", async () => {
    const saved = portal;
    await failingAfter(100);
    portal = saved;
    const lists = await loadRealtorLists({ demo: false, now: at(102) });
    expect(lists?.picks).toHaveLength(3);
    expect(lists?.markOnly).toEqual([]);
    expect(lists?.totals.problem).toBeNull();
  });

  it("applies a floor of 24 hours when REALTOR_LIST_REFRESH_HOURS=1", async () => {
    vi.stubEnv("REALTOR_LIST_REFRESH_HOURS", "1");
    const young = await failingAfter(23);
    expect(young?.picks).toHaveLength(3);
    expect(young?.markOnly).toEqual([]);
    const old = await loadRealtorLists({ demo: false, now: at(24) });
    expect(old?.picks).toEqual([]);
    expect(old?.markOnly).toHaveLength(3);
    expect(old?.totals.problem).toContain(TOO_OLD);
  });

  it("allows twice the interval when REALTOR_LIST_REFRESH_HOURS=100: 199 hours vouch, 200 do not", async () => {
    vi.stubEnv("REALTOR_LIST_REFRESH_HOURS", "100");
    const young = await failingAfter(199);
    expect(young?.picks).toHaveLength(3);
    expect(young?.markOnly).toEqual([]);
    const old = await loadRealtorLists({ demo: false, now: at(200) });
    expect(old?.picks).toEqual([]);
    expect(old?.markOnly).toHaveLength(3);
  });

  it("splits two lists by the age of each copy", async () => {
    const other = TEST_LINK.replace(TEST_TOKEN, `TESTTOKEN${"c".repeat(48)}`).replace(TEST_SEARCH_ID, "66666666-7777-8888-9999-000000000000");
    const otherLink = parsePortalLink(other) as PortalLink;
    // The first list was read at NOW; the second only 60 hours later. Both then fail.
    await loadRealtorLists({ demo: false, now: NOW });
    vi.stubEnv("REALTOR_LIST_URLS", `${TEST_LINK} ${other}`);
    portal = (call) => (isSignIn(call) && call.body?.emailToken === TEST_TOKEN ? json({}, 500) : portalResponder({ pages: [[portalRow("NOWTEST~3001", { StreetNumber: "17", StreetName: "Wexmoor", StreetSuffix: "Ct", UnitNumber: null })]] })(call));
    await loadRealtorLists({ demo: false, now: at(60) });
    expect(await backend.get(keys.realtorList(otherLink.key))).not.toBeNull();
    portal = fail500;
    const lists = await loadRealtorLists({ demo: false, now: at(100) });
    // 100 hours: the first copy (read at 0) is old, the second (read at 60, 40 hours) is not.
    expect(lists?.markOnly).toHaveLength(3);
    expect(lists?.picks.map((p) => p.id)).toEqual(["onehome:NOWTEST~3001"]);
    expect(lists?.totals.problem).toContain(TOO_OLD);
    // The second list was read at 60 hours and is not asked again at 100: it has no problem to report.
    expect(lists?.totals.problem).not.toContain(EARLIER_COPY);
  });
});

describe("loadRealtorLists with two links", () => {
  const TOKEN_2 = `TESTTOKEN${"c".repeat(48)}`;
  const LINK_2 = `https://portal.onehome.com/en-US/properties/list?token=${TOKEN_2}&SMS=0&searchId=66666666-7777-8888-9999-000000000000`;

  /** Link 1 holds two properties, link 2 holds three (one of them sold). */
  function twoPortals(): Responder {
    return (call) => {
      if (isSignIn(call)) {
        const second = call.body?.emailToken === TOKEN_2;
        return json({ sessionToken: second ? `SESSION${"d".repeat(48)}` : TEST_SESSION, groupID: second ? "G2" : "G1" });
      }
      if (isListings(call)) {
        const second = call.body?.variables?.groupId === "G2";
        const rows = second
          ? [
              portalRow("NOWTEST~2001", { StreetNumber: "88", StreetName: "Wexmoor", StreetSuffix: "Ct", UnitNumber: null }),
              portalRow("NOWTEST~2002", { StreetNumber: "90", StreetName: "Wexmoor", StreetSuffix: "Ct", UnitNumber: null }),
              portalRow("NOWTEST~2003", { StandardStatus: "Closed", MlsStatus: "Closed" }),
            ]
          : [portalRow("NOWTEST~1001"), portalRow("NOWTEST~1002", { StreetNumber: "940", StreetName: "Bellwether Pointe", UnitNumber: "301" })];
        return json({ data: { listingsBySavedSearchId: { pageInfo: { totalElements: rows.length, totalPages: 1 }, listings: rows } } });
      }
      return portalResponder({ name: second(call) ? "Second list" : "First list" })(call);
    };
    function second(call: StubCall) {
      return call.body?.variables?.searchId === "66666666-7777-8888-9999-000000000000";
    }
  }

  it("combines the picks of both, sums the totals and reports the older fetchedAt", async () => {
    portal = twoPortals();
    vi.stubEnv("REALTOR_LIST_URLS", TEST_LINK);
    const firstOnly = await loadRealtorLists({ demo: false, now: NOW });
    expect(firstOnly?.picks).toHaveLength(2);

    vi.stubEnv("REALTOR_LIST_URLS", `${TEST_LINK} ${LINK_2}`);
    const both = await loadRealtorLists({ demo: false, now: at(2) });
    expect(both?.picks.map((p) => p.id).sort()).toEqual(["onehome:NOWTEST~1001", "onehome:NOWTEST~1002", "onehome:NOWTEST~2001", "onehome:NOWTEST~2002"]);
    expect(both?.totals).toMatchObject({ total: 5, forSale: 4, sold: 1, offMarket: 0, unusable: 0, problem: null });
    // The first copy was read at NOW and is still fresh; the second was read two hours later.
    expect(both?.totals.fetchedAt).toBe(NOW.toISOString());
    expect(signInCalls().filter((c) => c.body?.emailToken === TEST_TOKEN)).toHaveLength(1);
    expect(signInCalls().filter((c) => c.body?.emailToken === TOKEN_2)).toHaveLength(1);
  });

  it("reads a link written twice with a different SMS value once, and counts its list once", async () => {
    vi.stubEnv("REALTOR_LIST_URLS", `${TEST_LINK} ${TEST_LINK.replace("SMS=0", "SMS=1")}`);
    const lists = await loadRealtorLists({ demo: false, now: NOW });
    expect(calls).toHaveLength(READ);
    expect(signInCalls()).toHaveLength(1);
    expect(lists?.picks).toHaveLength(3);
    expect(lists?.totals).toMatchObject({ total: 8, forSale: 4, sold: 1, offMarket: 3, unusable: 1 });
  });

  it("keeps each list under its own key", async () => {
    portal = twoPortals();
    vi.stubEnv("REALTOR_LIST_URLS", `${TEST_LINK},${LINK_2}`);
    await loadRealtorLists({ demo: false, now: NOW });
    const other = parsePortalLink(LINK_2) as PortalLink;
    expect(other.key).not.toBe(link.key);
    expect(await backend.get(keys.realtorList(link.key))).not.toBeNull();
    expect(await backend.get(keys.realtorList(other.key))).not.toBeNull();
  });

  it("reports the problem of one list while still using the other", async () => {
    const both = twoPortals();
    portal = (call) => (isSignIn(call) && call.body?.emailToken === TOKEN_2 ? json({}, 500) : both(call));
    vi.stubEnv("REALTOR_LIST_URLS", `${TEST_LINK} ${LINK_2}`);
    const lists = await loadRealtorLists({ demo: false, now: NOW });
    expect(lists?.picks).toHaveLength(2);
    expect(lists?.totals.problem).toContain("did not answer");
  });
});

describe("loadRealtorLists: stamp", () => {
  it("is the same for two loads of the same copy", async () => {
    const a = await loadRealtorLists({ demo: false, now: NOW });
    const b = await loadRealtorLists({ demo: false, now: at(3) });
    expect(a?.stamp).toBeTruthy();
    expect(b?.stamp).toBe(a?.stamp);
  });

  it("changes when the list is read again", async () => {
    const a = await loadRealtorLists({ demo: false, now: NOW });
    const b = await loadRealtorLists({ demo: false, now: at(49) });
    expect(b?.stamp).not.toBe(a?.stamp);
  });

  it("changes when a failure appears", async () => {
    const a = await loadRealtorLists({ demo: false, now: NOW });
    portal = () => json({}, 500);
    const b = await loadRealtorLists({ demo: false, now: at(49) });
    expect(b?.stamp).not.toBe(a?.stamp);
  });

  it("does not change when the same failure repeats", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    portal = () => json({}, 500);
    const first = await loadRealtorLists({ demo: false, now: at(49) });
    const second = await loadRealtorLists({ demo: false, now: at(51) });
    const third = await loadRealtorLists({ demo: false, now: at(60) });
    expect(calls.length).toBeGreaterThan(READ + 1);
    expect(second?.stamp).toBe(first?.stamp);
    expect(third?.stamp).toBe(first?.stamp);
  });

  it("does not change when the same failure repeats on a first read that never succeeded", async () => {
    portal = () => json({}, 500);
    const first = await loadRealtorLists({ demo: false, now: NOW });
    const second = await loadRealtorLists({ demo: false, now: at(2) });
    expect(second?.stamp).toBe(first?.stamp);
  });

  it("changes when the same stored copy crosses the age after which it only marks", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    portal = () => json({}, 500);
    const young = await loadRealtorLists({ demo: false, now: at(95) });
    const old = await loadRealtorLists({ demo: false, now: at(97) });
    expect(young?.totals.problem).not.toBe(old?.totals.problem);
    expect(old?.stamp).not.toBe(young?.stamp);
  });

  it("changes at that age even when only the age differs: same copy, same failure message", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    portal = () => json({}, 500);
    await loadRealtorLists({ demo: false, now: at(49) });
    const young = await loadRealtorLists({ demo: false, now: at(95) });
    const old = await loadRealtorLists({ demo: false, now: at(97) });
    expect(young?.picks).toHaveLength(3);
    expect(old?.markOnly).toHaveLength(3);
    expect(old?.stamp).not.toBe(young?.stamp);
  });

  it("does not change between two calls that are both still young, or both old", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    portal = () => json({}, 500);
    const fifty = await loadRealtorLists({ demo: false, now: at(50) });
    const sixty = await loadRealtorLists({ demo: false, now: at(60) });
    expect(sixty?.stamp).toBe(fifty?.stamp);
    const hundred = await loadRealtorLists({ demo: false, now: at(100) });
    const hundredTwenty = await loadRealtorLists({ demo: false, now: at(120) });
    expect(hundredTwenty?.stamp).toBe(hundred?.stamp);
  });

  it("differs between a different link", async () => {
    const a = await loadRealtorLists({ demo: false, now: NOW });
    vi.stubEnv("REALTOR_LIST_URLS", TEST_LINK.replace(TEST_SEARCH_ID, "99999999-2222-3333-4444-555555555555"));
    const b = await loadRealtorLists({ demo: false, now: NOW });
    expect(b?.stamp).not.toBe(a?.stamp);
  });

  it("does not contain the token", async () => {
    const a = await loadRealtorLists({ demo: false, now: NOW });
    expect(a?.stamp).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("loadRealtorLists in demo mode", () => {
  it("returns the demo list and makes no request, even when REALTOR_LIST_URLS is set", async () => {
    const lists = await loadRealtorLists({ demo: true, now: NOW });
    expect(calls).toHaveLength(0);
    const demo = demoRealtorList(NOW);
    expect(lists?.picks).toEqual(demo.picks);
    expect(lists?.totals).toMatchObject({ fetchedAt: NOW.toISOString(), total: demo.total, forSale: 3, sold: demo.sold, offMarket: demo.offMarket, unusable: 0, problem: null });
    expect(lists?.stamp).toBe("demo");
    expect(lists?.markOnly).toEqual([]);
  });

  it("never has anything that only marks, however long ago now is from the demo list", async () => {
    const lists = await loadRealtorLists({ demo: true, now: at(24 * 400) });
    expect(lists?.markOnly).toEqual([]);
    expect(lists?.picks).toHaveLength(3);
    expect(calls).toHaveLength(0);
  });

  it("returns the demo list when REALTOR_LIST_URLS is empty, too", async () => {
    vi.stubEnv("REALTOR_LIST_URLS", "");
    const lists = await loadRealtorLists({ demo: true, now: NOW });
    expect(lists?.picks).toHaveLength(3);
    expect(calls).toHaveLength(0);
  });

  it("does not write to the store", async () => {
    await loadRealtorLists({ demo: true, now: NOW });
    expect(await backend.get(keys.realtorList(link.key))).toBeNull();
  });
});

describe("summarizeRealtorLists", () => {
  it("adds the merge's dropped picks and the unusable entries, and passes the rest through", () => {
    const summary = summarizeRealtorLists(
      { fetchedAt: NOW.toISOString(), total: 20, forSale: 12, sold: 5, offMarket: 3, unusable: 2, problem: "A problem." },
      { matched: 4, added: 3, dropped: 1, outOfArea: 2, heldBack: 5 },
    );
    expect(summary).toEqual({
      fetchedAt: NOW.toISOString(),
      total: 20,
      forSale: 12,
      sold: 5,
      offMarket: 3,
      matched: 4,
      added: 3,
      dropped: 3,
      outOfArea: 2,
      heldBack: 5,
      problem: "A problem.",
    });
    expect(summary).not.toHaveProperty("unusable");
  });

  it("keeps a null fetchedAt and a null problem", () => {
    const summary = summarizeRealtorLists(
      { fetchedAt: null, total: 0, forSale: 0, sold: 0, offMarket: 0, unusable: 0, problem: null },
      { matched: 0, added: 0, dropped: 0, outOfArea: 0, heldBack: 0 },
    );
    expect(summary).toMatchObject({ fetchedAt: null, problem: null, dropped: 0 });
  });
});

describe("readRealtorList: photos", () => {
  const medium = (name: string) => `https://photos.example.test/medium/${name}.jpg?sig=secret-${name}`;
  const addressOf = (property: string, key: string) => `/api/realtor-photo?l=${link.key}&p=${property}&m=${key}`;

  /** The list gives each row one photo; the photo index gives every for-sale row two or three. */
  function photoRows() {
    return [
      portalRow("NOWTEST~1001", { ListingId: "T5000001" }, [media(1, { key: "one", imageOf: "Kitchen", medium: medium("one") })]),
      portalRow("NOWTEST~1002", { ListingId: "T5000002", StreetNumber: "940", StreetName: "Bellwether Pointe", UnitNumber: "301" }, [media(1, { key: "uno", medium: medium("uno") })]),
      portalRow("NOWTEST~1004", { StandardStatus: "Closed", MlsStatus: "Closed" }, [media(1, { key: "sold-1", medium: medium("sold-1") })]),
    ];
  }
  const index = {
    "NOWTEST~1001": [
      media(2, { key: "two", imageOf: "LivingRoom", medium: medium("two") }),
      media(1, { key: "one", imageOf: "Kitchen", medium: medium("one") }),
    ],
    "NOWTEST~1002": [media(1, { key: "uno", medium: medium("uno") }), media(2, { medium: medium("dos") }), media(3, { key: "tres", medium: medium("tres") })],
    "NOWTEST~1004": [media(1, { key: "sold-1", medium: medium("sold-1") }), media(2, { key: "sold-2", medium: medium("sold-2") })],
  };

  it("asks for the photo index of the for-sale rows only, once, after the pages", async () => {
    portal = portalResponder({ pages: [photoRows()], photoSets: index });
    await readRealtorList(link, NOW);
    expect(calls.map((c) => c.url.search)).toEqual(["", "?GetSavedSearchBySearchId", "?GetSavedListings", "?ShortListingsByIds"]);
    expect(calls[3].body?.variables?.listingIds).toEqual(["NOWTEST~1001", "NOWTEST~1002"]);
    expect(calls[3].body?.variables?.suppressEvent).toBe(true);
  });

  it("makes no photo request for a list with nothing for sale", async () => {
    portal = portalResponder({ pages: [[portalRow("NOWTEST~1004", { StandardStatus: "Closed", MlsStatus: "Closed" }), portalRow("NOWTEST~1005", { StandardStatus: "Pending", MlsStatus: "Pending" }), portalRow("NOWTEST~1007", { ListPrice: undefined })]] });
    const data = await readRealtorList(link, NOW);
    expect(data.picks).toEqual([]);
    expect(calls).toHaveLength(3);
  });

  it("gives each pick the whole photo set as addresses named by the link's key, in the portal's order", async () => {
    portal = portalResponder({ pages: [photoRows()], photoSets: index });
    const data = await readRealtorList(link, NOW);
    expect(data.picks.map((pick) => pick.id)).toEqual(["onehome:NOWTEST~1001", "onehome:NOWTEST~1002"]);
    expect(data.picks[0].photos).toEqual([addressOf("NOWTEST~1001", "one"), addressOf("NOWTEST~1001", "two")]);
    expect(data.picks[0].photoCount).toBe(2);
    expect(data.picks[0].photoLabels).toEqual(["kitchen", "living_room"]);
    // The second photo of the second property has no MediaKey: it is named by its place.
    expect(data.picks[1].photos).toEqual([addressOf("NOWTEST~1002", "uno"), addressOf("NOWTEST~1002", "%231"), addressOf("NOWTEST~1002", "tres")]);
    expect(data.picks[1].photoCount).toBe(3);
    expect(data.picks[1]).not.toHaveProperty("photoLabels");
  });

  it("keeps the one photo the list gave when the photo index fails", async () => {
    portal = portalResponder({ pages: [photoRows()], photoSets: index, failPhotoSets: true });
    const data = await readRealtorList(link, NOW);
    expect(data.picks.map((pick) => pick.photos)).toEqual([[addressOf("NOWTEST~1001", "one")], [addressOf("NOWTEST~1002", "uno")]]);
    expect(data.picks.map((pick) => pick.photoCount)).toEqual([1, 1]);
    expect(data.picks[0].photoLabels).toEqual(["kitchen"]);
  });

  it("keeps the list's photo for a pick the index has nothing for", async () => {
    portal = portalResponder({ pages: [photoRows()], photoSets: { "NOWTEST~1002": index["NOWTEST~1002"], "NOWTEST~1001": [] } });
    const data = await readRealtorList(link, NOW);
    expect(data.picks[0].photos).toEqual([addressOf("NOWTEST~1001", "one")]);
    expect(data.picks[1].photoCount).toBe(3);
  });

  it("keeps none of the portal's photo links, nor their signatures, in what it returns", async () => {
    portal = portalResponder({ pages: [photoRows()], photoSets: index });
    const data = await readRealtorList(link, NOW);
    const text = JSON.stringify(data);
    expect(text).not.toContain("photos.example.test");
    expect(text).not.toContain("sig=");
    expect(text).not.toContain("secret-");
  });

  it("stores the picks with addresses only", async () => {
    portal = portalResponder({ pages: [photoRows()], photoSets: index });
    await loadRealtorLists({ demo: false, now: NOW });
    const raw = (await backend.get(keys.realtorList(link.key))) as string;
    expect(raw).toContain(`/api/realtor-photo?l=${link.key}`);
    expect(raw).not.toContain("photos.example.test");
    expect(raw).not.toContain("sig=");
  });

  it("gives a pick whose portal id cannot be asked for photos none", async () => {
    portal = portalResponder({ pages: [[portalRow("NOWTEST 1001", {}, [media(1, { key: "one", medium: medium("one") })])]], photoSets: {} });
    const data = await readRealtorList(link, NOW);
    expect(data.picks[0]).toMatchObject({ photos: [], photoCount: 0 });
  });
  describe("with the copy in use until now", () => {
    const pricier = (price: number) =>
      photoRows().map((row) => (row.id === "NOWTEST~1001" ? { ...row, property: { ...(row.property as Record<string, unknown>), ListPrice: price } } : row));

    async function firstRead() {
      portal = portalResponder({ pages: [photoRows()], photoSets: index });
      return readRealtorList(link, NOW);
    }

    it("keeps the photos of the previous copy for a pick whose photo index was not read, and takes the rest from the new read", async () => {
      const first = await firstRead();
      portal = portalResponder({ pages: [pricier(175_000)], photoSets: index, failPhotoSets: true });
      const second = await readRealtorList(link, at(49), first);
      expect(second.picks.map((p) => p.id)).toEqual(first.picks.map((p) => p.id));
      for (const [i, pick] of second.picks.entries()) {
        expect(pick.photos).toEqual(first.picks[i].photos);
        expect(pick.photoCount).toBe(first.picks[i].photoCount);
        expect(pick.photoLabels).toEqual(first.picks[i].photoLabels);
      }
      expect(second.picks[0].photos).toHaveLength(2);
      expect(second.picks[1].photoCount).toBe(3);
      expect(second.picks[0].price).toBe(175_000);
      expect(first.picks[0].price).not.toBe(175_000);
      expect(logs.text()).toContain("[listings:onehome] photos: 2 properties keep the photos known from the last read");
    });

    it("says 'keeps' for a single property", async () => {
      const first = await firstRead();
      portal = portalResponder({ pages: [photoRows()], photoSets: index, failPhotoSets: true });
      const only = { ...first, picks: first.picks.slice(0, 1) };
      await readRealtorList(link, at(49), only);
      expect(logs.text()).toContain("[listings:onehome] photos: 1 property keeps the photos known from the last read");
    });

    it("changes nothing for a pick that is new on the list", async () => {
      const first = await firstRead();
      portal = portalResponder({ pages: [photoRows()], photoSets: index, failPhotoSets: true });
      const second = await readRealtorList(link, at(49), { ...first, picks: first.picks.slice(0, 1) });
      expect(second.picks[0].photos).toEqual(first.picks[0].photos);
      // 1002 was not in the previous copy: it has the one photo the list row carries.
      expect(second.picks[1].photos).toEqual([addressOf("NOWTEST~1002", "uno")]);
      expect(second.picks[1].photoCount).toBe(1);
      expect(logs.text()).toContain("1 property keeps the photos");
    });

    it("takes a shorter photo set that was read this time: no carry-over", async () => {
      const first = await firstRead();
      portal = portalResponder({ pages: [photoRows()], photoSets: { ...index, "NOWTEST~1001": [index["NOWTEST~1001"][1]] } });
      const second = await readRealtorList(link, at(49), first);
      expect(second.picks[0].photos).toEqual([addressOf("NOWTEST~1001", "one")]);
      expect(second.picks[0].photoCount).toBe(1);
      expect(second.picks[0].photoLabels).toEqual(["kitchen"]);
      expect(second.picks[1].photos).toEqual(first.picks[1].photos);
      expect(logs.text()).not.toContain("keep the photos known");
      expect(logs.text()).not.toContain("keeps the photos known");
    });

    it("carries over only for the properties the portal's index has no answer for", async () => {
      const first = await firstRead();
      // The index answers for 1001 (with fewer photos) and leaves 1002 out.
      portal = portalResponder({ pages: [photoRows()], photoSets: { "NOWTEST~1001": [index["NOWTEST~1001"][1]] } });
      const second = await readRealtorList(link, at(49), first);
      expect(second.picks[0].photoCount).toBe(1);
      expect(second.picks[1].photos).toEqual(first.picks[1].photos);
      expect(second.picks[1].photoCount).toBe(3);
      expect(logs.text()).toContain("1 property keeps the photos known from the last read");
    });

    it("has the one photo the list row carries when there is no previous copy", async () => {
      portal = portalResponder({ pages: [photoRows()], photoSets: index, failPhotoSets: true });
      for (const previous of [undefined, null]) {
        const data = await readRealtorList(link, NOW, previous);
        expect(data.picks.map((pick) => pick.photoCount)).toEqual([1, 1]);
        expect(data.picks[0].photos).toEqual([addressOf("NOWTEST~1001", "one")]);
      }
      expect(logs.text()).not.toContain("known from the last read");
    });

    it("does not take photos from a previous pick with another id", async () => {
      const first = await firstRead();
      portal = portalResponder({ pages: [photoRows()], photoSets: index, failPhotoSets: true });
      const stranger = { ...first, picks: first.picks.map((pick) => ({ ...pick, id: `${pick.id}-other` })) };
      const second = await readRealtorList(link, at(49), stranger);
      expect(second.picks.map((pick) => pick.photoCount)).toEqual([1, 1]);
    });

    it("keeps every photo of the first read through loadRealtorLists when the photo index fails 49 hours later", async () => {
      portal = portalResponder({ pages: [photoRows()], photoSets: index });
      const first = await loadRealtorLists({ demo: false, now: NOW });
      expect(first?.picks.map((pick) => pick.photoCount)).toEqual([2, 3]);

      portal = portalResponder({ pages: [pricier(175_000)], photoSets: index, failPhotoSets: true });
      const second = await loadRealtorLists({ demo: false, now: at(49) });
      expect(second?.totals.fetchedAt).toBe(at(49).toISOString());
      expect(second?.picks.map((pick) => pick.photos)).toEqual(first?.picks.map((pick) => pick.photos));
      expect(second?.picks.map((pick) => pick.photoCount)).toEqual([2, 3]);
      expect(second?.picks[0].price).toBe(175_000);

      const stored = JSON.parse((await backend.get(keys.realtorList(link.key))) as string);
      expect(stored.data.picks.map((pick: { photos: string[] }) => pick.photos)).toEqual(first?.picks.map((pick) => pick.photos));
      expect(stored.data.picks.map((pick: { photoCount: number }) => pick.photoCount)).toEqual([2, 3]);
      expect(logs.text()).toContain("2 properties keep the photos known from the last read");
    });
  });
});

describe("configuredLinks", () => {
  it("takes apart the links of REALTOR_LIST_URLS", () => {
    const links = configuredLinks();
    expect(links).toEqual([link]);
    expect(links[0].key).toMatch(/^[0-9a-f]{16}$/);
  });

  it("returns every usable link, in order, whatever separates them", () => {
    const second = TEST_LINK.replace(TEST_TOKEN, `TESTTOKEN${"c".repeat(48)}`).replace(TEST_SEARCH_ID, "66666666-7777-8888-9999-000000000000");
    vi.stubEnv("REALTOR_LIST_URLS", `${TEST_LINK}, ${second}`);
    const links = configuredLinks();
    expect(links).toHaveLength(2);
    expect(links[0].key).toBe(link.key);
    expect(links[1].key).not.toBe(link.key);
  });

  it("returns a list once when two links differ only in what the app does not use", () => {
    vi.stubEnv("REALTOR_LIST_URLS", `${TEST_LINK} ${TEST_LINK.replace("SMS=0", "SMS=1")}`);
    expect(configuredLinks()).toEqual([link]);
  });

  it("keeps the first of two links with the same key, and still every other list", () => {
    const second = TEST_LINK.replace(TEST_TOKEN, `TESTTOKEN${"c".repeat(48)}`);
    vi.stubEnv("REALTOR_LIST_URLS", `${TEST_LINK} ${second} ${TEST_LINK.replace("SMS=0", "SMS=1")}`);
    const links = configuredLinks();
    expect(links).toHaveLength(2);
    expect(links[0]).toEqual(link);
    expect(links[1].token).toBe(`TESTTOKEN${"c".repeat(48)}`);
  });

  it("leaves out what is not a usable link", () => {
    vi.stubEnv("REALTOR_LIST_URLS", `https://portal.example.test/?token=abc ${TEST_LINK} http://portal.onehome.com/?token=abc`);
    expect(configuredLinks()).toEqual([link]);
  });

  it("is empty when nothing is configured", () => {
    vi.stubEnv("REALTOR_LIST_URLS", "");
    expect(configuredLinks()).toEqual([]);
  });

  it("makes no request", () => {
    configuredLinks();
    expect(calls).toHaveLength(0);
  });
});

describe("storedRealtorList", () => {
  it("is null when nothing has been stored, and asks nobody", async () => {
    expect(await storedRealtorList(link, NOW)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("returns the copy of the last good read without contacting the portal", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    const before = calls.length;
    const stored = await storedRealtorList(link, at(1));
    expect(stored?.fetchedAt).toBe(NOW.toISOString());
    expect(stored?.picks.map((pick) => pick.id)).toEqual(["onehome:NOWTEST~1001", "onehome:NOWTEST~1002", "onehome:NOWTEST~1003"]);
    expect(stored?.name).toBe(TEST_LIST_NAME);
    expect(calls).toHaveLength(before);
  });

  it("does not care how old the copy is relative to the refresh interval, only whether it is 14 days old", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    expect(await storedRealtorList(link, at(13 * 24))).not.toBeNull();
    expect(await storedRealtorList(link, at(15 * 24))).toBeNull();
  });

  it("returns the last good copy while the latest read has failed", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    portal = () => json({}, 500);
    await loadRealtorLists({ demo: false, now: at(49) });
    expect((await storedRealtorList(link, at(49)))?.fetchedAt).toBe(NOW.toISOString());
  });

  it("is null for a list whose first read failed", async () => {
    portal = () => json({}, 500);
    await loadRealtorLists({ demo: false, now: NOW });
    expect(await storedRealtorList(link, NOW)).toBeNull();
  });

  it("is null for a stored value of another version or shape", async () => {
    await backend.set(keys.realtorList(link.key), JSON.stringify({ v: 2, data: { picks: [] }, failure: null }));
    expect(await storedRealtorList(link, NOW)).toBeNull();
    await backend.set(keys.realtorList(link.key), JSON.stringify("nonsense"));
    expect(await storedRealtorList(link, NOW)).toBeNull();
    await backend.set(keys.realtorList(link.key), "{not json");
    expect(await storedRealtorList(link, NOW)).toBeNull();
  });

  it.each([
    ["picks that are not a list", { fetchedAt: NOW.toISOString(), picks: "nope" }],
    ["a pick that is not a listing", { fetchedAt: NOW.toISOString(), picks: [null] }],
    ["a pick without an id", { fetchedAt: NOW.toISOString(), picks: [{ price: 1 }] }],
    ["no date", { picks: [] }],
    ["data that is a string", "nope"],
  ])("is null, and a search carries on, for a stored copy with %s", async (_name, data) => {
    await backend.set(keys.realtorList(link.key), JSON.stringify({ v: 1, data, failure: null }));
    expect(await storedRealtorList(link, NOW)).toBeNull();
    // The damaged copy is not used: the list is read from the portal again.
    const lists = await loadRealtorLists({ demo: false, now: NOW });
    expect(lists?.picks.length).toBeGreaterThan(0);
    expect(lists?.totals.problem).toBeNull();
  });

  it("keeps each link's copy apart", async () => {
    await loadRealtorLists({ demo: false, now: NOW });
    const other = parsePortalLink(TEST_LINK.replace(TEST_SEARCH_ID, "99999999-2222-3333-4444-555555555555")) as PortalLink;
    expect(other.key).not.toBe(link.key);
    expect(await storedRealtorList(other, NOW)).toBeNull();
  });

  it("is null, not an error, when the store's backend rejects every call", async () => {
    setStoreForTests(
      new Store({
        kind: "memory",
        persistent: false,
        get: () => Promise.reject(new Error(`boom ${TEST_TOKEN}`)),
        getMany: () => Promise.reject(new Error("boom")),
        set: () => Promise.reject(new Error("boom")),
        delete: () => Promise.reject(new Error("boom")),
        increment: () => Promise.reject(new Error("boom")),
        setIfAbsent: () => Promise.reject(new Error("boom")),
      }),
    );
    expect(await storedRealtorList(link, NOW)).toBeNull();
  });
});
