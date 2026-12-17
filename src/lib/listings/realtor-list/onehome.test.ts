import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "../realtor/test-fixtures";
import { parsePortalLink, type PortalLink } from "./link";
import { readPortalList, readPortalPhotos, readPortalPhotoSets, RealtorListError, type RealtorListFailure } from "./onehome";
import {
  forSaleRows,
  html,
  isListings,
  isPhotos,
  isPhotoSets,
  isSavedSearch,
  isSignIn,
  media,
  portalResponder,
  portalRow,
  spyOnConsole,
  stubFetch,
  TEST_EMAIL,
  TEST_GROUP_ID,
  TEST_LINK,
  TEST_LIST_NAME,
  TEST_SEARCH_ID,
  TEST_SESSION,
  TEST_TOKEN,
  type PortalOptions,
  type StubCall,
} from "./test-fixtures";

const link = parsePortalLink(TEST_LINK) as PortalLink;
let logs: ReturnType<typeof spyOnConsole>;

beforeEach(() => {
  logs = spyOnConsole();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function failureOf(promise: Promise<unknown>): Promise<RealtorListError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(RealtorListError);
    return error as RealtorListError;
  }
  throw new Error("expected the read to fail");
}

const listingsCalls = (calls: StubCall[]) => calls.filter(isListings);

describe("readPortalList: two pages", () => {
  const pages = [forSaleRows(25, 1), forSaleRows(3, 26)];
  let calls: StubCall[];

  beforeEach(() => {
    ({ calls } = stubFetch(portalResponder({ pages, total: 28, name: TEST_LIST_NAME, listingIds: ["NOWTEST~1001", "NOWTEST~1002"] })));
  });

  it("returns the name, all 28 listings and the total from pageInfo", async () => {
    const list = await readPortalList(link);
    expect(list.name).toBe(TEST_LIST_NAME);
    expect(list.listings).toHaveLength(28);
    expect(list.total).toBe(28);
    expect(list.listings[0]).toEqual(pages[0][0]);
    expect(list.listings[27]).toEqual(pages[1][2]);
  });

  it("makes sign-in, saved-search and two listings requests in that order", async () => {
    await readPortalList(link);
    expect(calls).toHaveLength(4);
    expect(calls.map((c) => c.url.href)).toEqual([
      "https://services.onehome.com/api/authentication/checkToken",
      "https://services.onehome.com/graphql?GetSavedSearchBySearchId",
      "https://services.onehome.com/graphql?GetSavedListings",
      "https://services.onehome.com/graphql?GetSavedListings",
    ]);
  });

  it("signs in with the emailToken and no Authorization header", async () => {
    await readPortalList(link);
    expect(isSignIn(calls[0])).toBe(true);
    expect(calls[0].body).toEqual({ emailToken: TEST_TOKEN });
    expect(calls[0].headers).not.toHaveProperty("authorization");
  });

  it("asks for the saved search of the link with the session as bearer", async () => {
    await readPortalList(link);
    expect(isSavedSearch(calls[1])).toBe(true);
    expect(calls[1].headers.authorization).toBe(`Bearer ${TEST_SESSION}`);
    expect(calls[1].body?.operationName).toBe("GetSavedSearchBySearchId");
    expect(calls[1].body?.variables).toEqual({ searchId: TEST_SEARCH_ID });
  });

  it("asks for the listings with the group, the saved search, its members and the page", async () => {
    await readPortalList(link);
    const [first, second] = listingsCalls(calls);
    expect(first.headers.authorization).toBe(`Bearer ${TEST_SESSION}`);
    expect(first.body?.variables).toMatchObject({
      groupId: TEST_GROUP_ID,
      savedSearchId: TEST_SEARCH_ID,
      listingIds: ["NOWTEST~1001", "NOWTEST~1002"],
      pageInput: { pageNum: 0, size: 25 },
    });
    expect(second.body?.variables).toMatchObject({ pageInput: { pageNum: 1, size: 25 } });
  });

  it("sends suppressEvent: true on every listings request", async () => {
    await readPortalList(link);
    const requests = listingsCalls(calls);
    expect(requests).toHaveLength(2);
    for (const request of requests) expect(request.body?.variables?.suppressEvent).toBe(true);
  });

  it("only talks to services.onehome.com, only POSTs, and refuses redirects", async () => {
    await readPortalList(link);
    for (const call of calls) {
      expect(call.url.protocol).toBe("https:");
      expect(call.url.host).toBe("services.onehome.com");
      expect(call.method).toBe("POST");
      expect(call.redirect).toBe("error");
    }
  });

  it("sends the token only in the sign-in body, never in a URL or a header", async () => {
    await readPortalList(link);
    for (const call of calls) {
      expect(call.url.href).not.toContain(TEST_TOKEN);
      expect(JSON.stringify(call.headers)).not.toContain(TEST_TOKEN);
    }
    for (const call of calls.slice(1)) expect(JSON.stringify(call.body)).not.toContain(TEST_TOKEN);
  });
});

describe("readPortalList: what the GraphQL documents ask for", () => {
  const FORBIDDEN = [
    "PrivateRemarks",
    "ShowingInstructions",
    "ShowingContact",
    "LockBox",
    "OwnerName",
    "OwnerPhone",
    "ListAgentEmail",
    "ListAgentMobilePhone",
    "ListAgentDirectPhone",
    "ListAgentOfficePhone",
    "ListOfficePhone",
    "ListOfficeEmail",
  ];

  it("never asks for private fields and never uses a mutation", async () => {
    const { calls } = stubFetch(portalResponder({ pages: [forSaleRows(2)] }));
    await readPortalList(link);
    const graphql = calls.filter((call) => call.url.pathname === "/graphql");
    expect(graphql.length).toBeGreaterThanOrEqual(2);
    for (const call of graphql) {
      const query = String(call.body?.query);
      expect(query.length).toBeGreaterThan(50);
      for (const field of FORBIDDEN) expect(query, field).not.toContain(field);
      expect(query.toLowerCase()).not.toContain("mutation");
      expect(query.trimStart().startsWith("query")).toBe(true);
    }
  });

  it("names the operations the same way in the body as in the URL", async () => {
    const { calls } = stubFetch(portalResponder({ pages: [forSaleRows(2)] }));
    await readPortalList(link);
    for (const call of calls.filter((c) => c.url.pathname === "/graphql")) {
      expect(call.url.search).toBe(`?${call.body?.operationName}`);
    }
  });
});

describe("readPortalList: variables", () => {
  it("includes dislikes only for an agent-picked list", async () => {
    const picked = stubFetch(portalResponder({ setType: "AGENT_SAVED_LISTINGS" }));
    await readPortalList(link);
    expect(listingsCalls(picked.calls)[0].body?.variables?.includeDislikes).toBe(true);

    const search = stubFetch(portalResponder({ setType: "SAVED_SEARCH" }));
    await readPortalList(link);
    expect(listingsCalls(search.calls)[0].body?.variables?.includeDislikes).toBe(false);

    const none = stubFetch(portalResponder({ setType: null }));
    await readPortalList(link);
    expect(listingsCalls(none.calls)[0].body?.variables?.includeDislikes).toBe(false);
  });

  it("passes a polygon on only when the saved search has one", async () => {
    const polygon = [
      { latitude: 41.7, longitude: -81.2 },
      { latitude: 41.8, longitude: -81.2 },
      { latitude: 41.8, longitude: -81.1 },
    ];
    const withPolygon = stubFetch(portalResponder({ polygon }));
    await readPortalList(link);
    expect(listingsCalls(withPolygon.calls)[0].body?.variables?.polygon).toEqual(polygon);

    const without = stubFetch(portalResponder({ polygon: null }));
    await readPortalList(link);
    expect(listingsCalls(without.calls)[0].body?.variables).not.toHaveProperty("polygon");

    const empty = stubFetch(portalResponder({ polygon: [] }));
    await readPortalList(link);
    expect(listingsCalls(empty.calls)[0].body?.variables).not.toHaveProperty("polygon");
  });

  it("uses the searchId of the link over the one the sign-in names", async () => {
    const { calls } = stubFetch(portalResponder({ signIn: { savedSearchID: "99999999-aaaa-bbbb-cccc-dddddddddddd" } }));
    await readPortalList(link);
    expect(calls[1].body?.variables).toEqual({ searchId: TEST_SEARCH_ID });
  });

  it("uses the sign-in's savedSearchID when the link names no list", async () => {
    const bare = parsePortalLink(`https://portal.onehome.com/en-US/properties/list?token=${TEST_TOKEN}`) as PortalLink;
    expect(bare.searchId).toBeNull();
    const { calls } = stubFetch(portalResponder({ signIn: { savedSearchID: "99999999-aaaa-bbbb-cccc-dddddddddddd" } }));
    await readPortalList(bare);
    expect(calls[1].body?.variables).toEqual({ searchId: "99999999-aaaa-bbbb-cccc-dddddddddddd" });
  });

  it("fails with link when neither the link nor the sign-in names a list", async () => {
    const bare = parsePortalLink(`https://portal.onehome.com/en-US/properties/list?token=${TEST_TOKEN}`) as PortalLink;
    const { calls } = stubFetch(portalResponder({ signIn: { savedSearchID: null } }));
    const error = await failureOf(readPortalList(bare));
    expect(error.failure).toBe("link");
    expect(calls).toHaveLength(1);
  });

  it("collapses the list name to one line of at most 80 characters", async () => {
    stubFetch(portalResponder({ name: `  Test   shared\n list ${"x".repeat(200)}` }));
    const list = await readPortalList(link);
    expect(list.name?.startsWith("Test shared list x")).toBe(true);
    expect(list.name?.length).toBeLessThanOrEqual(80);
  });

  it("gives a null name when the list has none", async () => {
    stubFetch(portalResponder({ name: null }));
    expect((await readPortalList(link)).name).toBeNull();
  });
});

describe("readPortalList: paging", () => {
  it("returns an id seen on two pages once", async () => {
    const shared = portalRow("NOWTEST~1500");
    stubFetch(portalResponder({ pages: [[...forSaleRows(24, 1), shared], [shared, ...forSaleRows(2, 30)]], total: 28 }));
    const list = await readPortalList(link);
    const ids = list.listings.map((row) => (row as { id: string }).id);
    expect(ids.filter((id) => id === "NOWTEST~1500")).toHaveLength(1);
    expect(list.listings).toHaveLength(27);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("stops at an empty page even though the portal promised more", async () => {
    const { calls } = stubFetch(portalResponder({ pages: [forSaleRows(25, 1), []], totalPages: 5, total: 100 }));
    const list = await readPortalList(link);
    expect(listingsCalls(calls)).toHaveLength(2);
    expect(list.listings).toHaveLength(25);
    // The portal's own figure for the list is still reported.
    expect(list.total).toBe(100);
  });

  it("stops after one page when the portal says there is one", async () => {
    const { calls } = stubFetch(portalResponder({ pages: [forSaleRows(3)] }));
    await readPortalList(link);
    expect(listingsCalls(calls)).toHaveLength(1);
  });

  it("without totalPages, stops at the first short page", async () => {
    const { calls } = stubFetch(portalResponder({ pages: [forSaleRows(25, 1), forSaleRows(4, 26), forSaleRows(5, 40)], totalPages: null }));
    const list = await readPortalList(link);
    expect(listingsCalls(calls)).toHaveLength(2);
    expect(list.listings).toHaveLength(29);
  });

  it("never requests more than 16 pages", async () => {
    let page = 0;
    const { calls } = stubFetch(
      portalResponder({
        totalPages: 100,
        total: 2_500,
        override: (call) => {
          if (!isListings(call)) return undefined;
          const rows = forSaleRows(25, 1 + page * 25);
          page += 1;
          return json({
            data: { listingsBySavedSearchId: { pageInfo: { totalElements: 2_500, totalPages: 100 }, listings: rows } },
          });
        },
      }),
    );
    const list = await readPortalList(link);
    expect(listingsCalls(calls)).toHaveLength(16);
    expect(list.listings).toHaveLength(400);
  });

  it("reports at least as many as it read when the portal's total is too small", async () => {
    stubFetch(portalResponder({ pages: [forSaleRows(5)], total: 2 }));
    expect((await readPortalList(link)).total).toBe(5);
  });

  it("handles an empty list", async () => {
    stubFetch(portalResponder({ pages: [[]] }));
    const list = await readPortalList(link);
    expect(list.listings).toEqual([]);
    expect(list.total).toBe(0);
  });
});

describe("readPortalList: failures", () => {
  const cases: {
    name: string;
    failure: RealtorListFailure;
    options: PortalOptions | (() => void);
  }[] = [
    { name: "sign-in HTTP 403 with JSON", failure: "link", options: { override: (c) => (isSignIn(c) ? json({ message: "Forbidden" }, 403) : undefined) } },
    { name: "sign-in HTTP 401 with JSON", failure: "link", options: { override: (c) => (isSignIn(c) ? json({ message: "no" }, 401) : undefined) } },
    { name: "sign-in HTTP 400", failure: "link", options: { override: (c) => (isSignIn(c) ? json({ message: "bad token" }, 400) : undefined) } },
    { name: "sign-in HTTP 403 with an HTML page", failure: "refused", options: { override: (c) => (isSignIn(c) ? html("<html>Blocked</html>", 403) : undefined) } },
    { name: "sign-in HTTP 200 with an HTML page", failure: "refused", options: { override: (c) => (isSignIn(c) ? html() : undefined) } },
    { name: "sign-in HTTP 429", failure: "refused", options: { override: (c) => (isSignIn(c) ? json({ message: "slow down" }, 429) : undefined) } },
    { name: "sign-in HTTP 500", failure: "unreachable", options: { override: (c) => (isSignIn(c) ? json({ message: "oops" }, 500) : undefined) } },
    { name: "sign-in HTTP 503 with HTML", failure: "unreachable", options: { override: (c) => (isSignIn(c) ? html("<html>down</html>", 503) : undefined) } },
    { name: "sign-in 200 without sessionToken", failure: "link", options: { signIn: { sessionToken: undefined } } },
    { name: "sign-in 200 without groupID", failure: "link", options: { signIn: { groupID: undefined } } },
    { name: "sign-in 200 with a non-JSON body", failure: "unexpected", options: { override: (c) => (isSignIn(c) ? new Response("OK", { status: 200 }) : undefined) } },
    { name: "sign-in 200 with JSON of the wrong kind", failure: "link", options: { override: (c) => (isSignIn(c) ? json([1, 2, 3]) : undefined) } },
    {
      name: "GraphQL errors that name a missing field",
      failure: "unexpected",
      options: { override: (c) => (isSavedSearch(c) ? json({ errors: [{ message: "Cannot query field" }] }) : undefined) },
    },
    {
      name: "GraphQL errors saying Unauthorized",
      failure: "link",
      options: { override: (c) => (isSavedSearch(c) ? json({ errors: [{ message: "Unauthorized" }] }) : undefined) },
    },
    {
      name: "GraphQL errors saying Not authenticated while listing",
      failure: "link",
      options: { override: (c) => (isListings(c) ? json({ errors: [{ message: "Not authenticated" }], data: null }) : undefined) },
    },
    {
      name: "GraphQL errors on the listings request",
      failure: "unexpected",
      options: { override: (c) => (isListings(c) ? json({ errors: [{ message: "Variable $groupId is invalid" }] }) : undefined) },
    },
    { name: "savedSearch: null", failure: "link", options: { override: (c) => (isSavedSearch(c) ? json({ data: { savedSearch: null } }) : undefined) } },
    { name: "saved search answer without data", failure: "unexpected", options: { override: (c) => (isSavedSearch(c) ? json({ hello: "world" }) : undefined) } },
    {
      name: "listings shape missing",
      failure: "unexpected",
      options: { override: (c) => (isListings(c) ? json({ data: { somethingElse: {} } }) : undefined) },
    },
    {
      name: "listings is not a list",
      failure: "unexpected",
      options: { override: (c) => (isListings(c) ? json({ data: { listingsBySavedSearchId: { listings: "none" } } }) : undefined) },
    },
    { name: "non-JSON 200 on the saved search", failure: "unexpected", options: { override: (c) => (isSavedSearch(c) ? new Response("fine", { status: 200 }) : undefined) } },
    { name: "non-JSON 200 on the listings", failure: "unexpected", options: { override: (c) => (isListings(c) ? new Response("fine", { status: 200 }) : undefined) } },
    { name: "HTTP 429 on the listings", failure: "refused", options: { override: (c) => (isListings(c) ? json({}, 429) : undefined) } },
    { name: "HTTP 500 on the listings", failure: "unreachable", options: { override: (c) => (isListings(c) ? json({}, 500) : undefined) } },
    { name: "HTTP 403 with JSON on the saved search", failure: "refused", options: { override: (c) => (isSavedSearch(c) ? json({ m: "no" }, 403) : undefined) } },
    { name: "HTTP 200 with HTML on the listings", failure: "refused", options: { override: (c) => (isListings(c) ? html() : undefined) } },
    { name: "HTTP 404 with JSON on the listings", failure: "unexpected", options: { override: (c) => (isListings(c) ? json({ m: "gone" }, 404) : undefined) } },
  ];

  it.each(cases)("$name gives failure $failure", async ({ failure, options }) => {
    stubFetch(portalResponder(options as PortalOptions));
    const error = await failureOf(readPortalList(link));
    expect(error.failure).toBe(failure);
    expect(error.name).toBe("RealtorListError");
    expect(error.message.length).toBeGreaterThan(20);
  });

  it("reports a rejected fetch (network error) as unreachable", async () => {
    stubFetch(() => {
      throw new TypeError(`fetch failed for ${TEST_TOKEN}`);
    });
    expect((await failureOf(readPortalList(link))).failure).toBe("unreachable");
  });

  it("reports a timeout as unreachable", async () => {
    stubFetch(() => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    expect((await failureOf(readPortalList(link))).failure).toBe("unreachable");
  });

  it("reports a refused redirect as unreachable", async () => {
    stubFetch((call) => {
      if (isSignIn(call)) throw new TypeError("fetch failed: unexpected redirect");
      return json({});
    });
    expect((await failureOf(readPortalList(link))).failure).toBe("unreachable");
  });

  it("reports a network error in the middle of paging as unreachable", async () => {
    stubFetch(
      portalResponder({
        pages: [forSaleRows(25), forSaleRows(3, 26)],
        override: (c) => {
          if (isListings(c) && c.body?.variables?.pageInput?.pageNum === 1) throw new TypeError("socket hang up");
          return undefined;
        },
      }),
    );
    expect((await failureOf(readPortalList(link))).failure).toBe("unreachable");
  });

  it("stops at the first failing request", async () => {
    const { calls } = stubFetch(portalResponder({ override: (c) => (isSignIn(c) ? json({}, 500) : undefined) }));
    await failureOf(readPortalList(link));
    expect(calls).toHaveLength(1);
  });

  it("uses a different message for each kind of failure", async () => {
    const messages = new Set<string>();
    for (const kind of [
      (c: StubCall) => (isSignIn(c) ? html() : undefined),
      (c: StubCall) => (isSignIn(c) ? json({}, 403) : undefined),
      (c: StubCall) => (isSignIn(c) ? json({}, 500) : undefined),
      (c: StubCall) => (isSavedSearch(c) ? json({ errors: [{ message: "Cannot query field" }] }) : undefined),
    ]) {
      stubFetch(portalResponder({ override: kind }));
      messages.add((await failureOf(readPortalList(link))).message);
    }
    expect(messages.size).toBe(4);
  });
});

describe("readPortalList: secrecy", () => {
  /** Failure scenarios, several of which put secrets into the upstream text. */
  const scenarios: [string, PortalOptions | ((call: StubCall) => Response | undefined)][] = [
    ["sign-in 403 JSON that echoes the token", (c) => (isSignIn(c) ? json({ message: `bad ${TEST_TOKEN}`, email: TEST_EMAIL }, 403) : undefined)],
    ["sign-in HTML that echoes the token", (c) => (isSignIn(c) ? html(`<html>${TEST_TOKEN} ${TEST_EMAIL}</html>`, 403) : undefined)],
    ["sign-in 500 that echoes the token", (c) => (isSignIn(c) ? json({ error: TEST_TOKEN }, 500) : undefined)],
    ["sign-in 400 that echoes the token and the email", (c) => (isSignIn(c) ? json({ error: TEST_TOKEN, email: TEST_EMAIL }, 400) : undefined)],
    ["sign-in 200 without a session but with the email", { signIn: { sessionToken: undefined } }],
    ["sign-in 200 non-JSON that echoes the token", (c) => (isSignIn(c) ? new Response(`ok ${TEST_TOKEN}`, { status: 200 }) : undefined)],
    ["GraphQL error echoing the session token", (c) => (isSavedSearch(c) ? json({ errors: [{ message: `Cannot query field for ${TEST_SESSION}` }] }) : undefined)],
    ["GraphQL Unauthorized echoing the session token", (c) => (isSavedSearch(c) ? json({ errors: [{ message: `Unauthorized: ${TEST_SESSION}` }] }) : undefined)],
    ["GraphQL error echoing the link token", (c) => (isListings(c) ? json({ errors: [{ message: `bad token ${TEST_TOKEN}` }] }) : undefined)],
    ["GraphQL partial error echoing the session token", (c) => (isListings(c) ? json({ errors: [{ message: `warn ${TEST_SESSION}` }], data: {} }) : undefined)],
    ["GraphQL error echoing an unknown long key", (c) => (isListings(c) ? json({ errors: [{ message: `key ${"Q".repeat(60)}` }] }) : undefined)],
    ["savedSearch null", (c) => (isSavedSearch(c) ? json({ data: { savedSearch: null }, email: TEST_EMAIL }) : undefined)],
    ["listings 429", (c) => (isListings(c) ? json({ email: TEST_EMAIL }, 429) : undefined)],
    ["listings HTML 403", (c) => (isListings(c) ? html(`<p>${TEST_SESSION}</p>`, 403) : undefined)],
    ["listings 404 JSON naming the email", (c) => (isListings(c) ? json({ email: TEST_EMAIL, token: TEST_SESSION }, 404) : undefined)],
    ["fetch rejecting with an error that quotes the token", () => undefined],
  ];

  it.each(scenarios)("logs and reports neither token, session nor email: %s", async (name, scenario) => {
    if (name.startsWith("fetch rejecting")) {
      stubFetch(() => {
        throw new TypeError(`fetch failed: POST https://services.onehome.com/ {"emailToken":"${TEST_TOKEN}"} ${TEST_SESSION} ${TEST_EMAIL}`);
      });
    } else {
      stubFetch(typeof scenario === "function" ? portalResponder({ override: scenario }) : portalResponder(scenario));
    }
    const error = await failureOf(readPortalList(link));
    const everything = `${logs.text()}\n${error.message}\n${error.stack ?? ""}\n${error.name}`;
    expect(everything).not.toContain(TEST_TOKEN);
    expect(everything).not.toContain(TEST_SESSION);
    expect(everything).not.toContain(TEST_EMAIL);
    // The shorter, recognisable parts of the secrets must not leak either.
    expect(everything).not.toContain(TEST_TOKEN.slice(0, 20));
    expect(everything).not.toContain(TEST_SESSION.slice(0, 20));
    expect(everything).not.toContain("example.test");
  });

  it("writes upstream error text that echoes the session token as [hidden]", async () => {
    stubFetch(portalResponder({ override: (c) => (isSavedSearch(c) ? json({ errors: [{ message: `Cannot query field ${TEST_SESSION}` }] }) : undefined) }));
    await failureOf(readPortalList(link));
    const text = logs.text();
    expect(text).toContain("[hidden]");
    expect(text).toContain("Cannot query field");
    expect(text).not.toContain(TEST_SESSION);
  });

  it("writes upstream error text that echoes the link token as [hidden]", async () => {
    stubFetch(portalResponder({ override: (c) => (isListings(c) ? json({ errors: [{ message: `rejected ${TEST_TOKEN} today` }] }) : undefined) }));
    await failureOf(readPortalList(link));
    expect(logs.text()).toContain("rejected [hidden] today");
  });

  it("hides an e-mail address that the portal's GraphQL error text echoes", async () => {
    stubFetch(portalResponder({ override: (c) => (isSavedSearch(c) ? json({ errors: [{ message: `Cannot query field for ${TEST_EMAIL}` }] }) : undefined) }));
    await failureOf(readPortalList(link));
    expect(logs.text()).not.toContain(TEST_EMAIL);
    expect(logs.text()).toContain("Cannot query field for [hidden]");
  });

  it.each([
    ["inside a sentence", `No client ${TEST_EMAIL} known here`, "No client [hidden] known here"],
    ["in angle brackets", `Unknown <${TEST_EMAIL}>`, "Unknown <[hidden]>"],
    ["with dots and a tag", "client.name+tag@mail.example.test is unknown", "[hidden] is unknown"],
    ["twice", `${TEST_EMAIL} and other@example.test`, "[hidden] and [hidden]"],
  ])("hides an e-mail address %s in a partial answer's error text", async (_name, message, expected) => {
    stubFetch(portalResponder({ override: (c) => (isListings(c) ? json({ errors: [{ message }], data: { listingsBySavedSearchId: { pageInfo: { totalPages: 1 }, listings: [] } } }) : undefined) }));
    await readPortalList(link);
    expect(logs.text()).toContain(expected);
    expect(logs.text()).not.toContain("example.test");
  });

  it("hides a secret that sits where the log line is cut off", async () => {
    // 290 characters of words, then the token: the cut at 300 characters falls inside it.
    const filler = "word ".repeat(58);
    stubFetch(portalResponder({ override: (c) => (isSavedSearch(c) ? json({ errors: [{ message: `${filler}${TEST_TOKEN} tail` }] }) : undefined) }));
    await failureOf(readPortalList(link));
    const text = logs.text();
    expect(text).toContain("word word");
    for (const length of [8, 10, 12, 20]) expect(text).not.toContain(TEST_TOKEN.slice(0, length));
  });

  it("hides an e-mail address that sits where the log line is cut off", async () => {
    const filler = "word ".repeat(58);
    stubFetch(portalResponder({ override: (c) => (isSavedSearch(c) ? json({ errors: [{ message: `${filler}${TEST_EMAIL} tail` }] }) : undefined) }));
    await failureOf(readPortalList(link));
    expect(logs.text()).not.toContain(TEST_EMAIL.slice(0, 6));
  });

  it("logs a successful read without any secret either", async () => {
    stubFetch(portalResponder({ pages: [forSaleRows(2)] }));
    await readPortalList(link);
    const text = logs.text();
    expect(text).not.toContain(TEST_TOKEN);
    expect(text).not.toContain(TEST_SESSION);
    expect(text).not.toContain(TEST_EMAIL);
  });

  it("does not return the sign-in answer, the session or the email in the list", async () => {
    stubFetch(portalResponder({ pages: [forSaleRows(2)] }));
    const list = await readPortalList(link);
    const text = JSON.stringify(list);
    expect(text).not.toContain(TEST_TOKEN);
    expect(text).not.toContain(TEST_SESSION);
    expect(text).not.toContain(TEST_EMAIL);
  });
});

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

const PHOTO_SELECTION = "media { ImageOf MediaKey MediaType Order Image { Medium { mediaUrl } } }";
const medium = (name: string) => `https://photos.example.test/medium/${name}.jpg`;
const large = (name: string) => `https://photos.example.test/large/${name}.jpg`;
const idsOf = (rows: unknown[]) => rows.map((row) => (row as { id: string }).id);
const photoSetsCalls = (calls: StubCall[]) => calls.filter(isPhotoSets);

/** Three for-sale rows whose list answer carries one photo each, and a photo index that has more. */
function rowsWithOnePhoto(count = 3): Record<string, unknown>[] {
  return forSaleRows(count).map((row, i) => ({ ...row, media: [media(1, { key: `only-${i}`, medium: medium(`only-${i}`) })] }));
}

function fullSets(rows: Record<string, unknown>[]): Record<string, unknown[]> {
  return Object.fromEntries(
    rows.map((row, i) => [
      row.id as string,
      [media(1, { key: `a-${i}`, medium: medium(`a-${i}`) }), media(2, { key: `b-${i}`, medium: medium(`b-${i}`), imageOf: "Kitchen" })],
    ]),
  );
}

describe("readPortalList: the list query's media", () => {
  it("asks for the label, key, type, order and Medium link of each photo, and no Large link", async () => {
    const { calls } = stubFetch(portalResponder({ pages: [forSaleRows(1)] }));
    await readPortalList(link);
    const query = String(listingsCalls(calls)[0].body?.query);
    expect(query).toContain(PHOTO_SELECTION);
    expect(query).not.toContain("Large");
  });
});

describe("readPortalList: the photo index step", () => {
  it("makes no photo request without wantPhotos", async () => {
    const { calls } = stubFetch(portalResponder({ pages: [rowsWithOnePhoto()] }));
    const list = await readPortalList(link);
    expect(photoSetsCalls(calls)).toHaveLength(0);
    expect(calls).toHaveLength(3);
    expect(list.listings).toEqual(rowsWithOnePhoto());
  });

  it("makes no photo request when wantPhotos picks nothing", async () => {
    const { calls } = stubFetch(portalResponder({ pages: [rowsWithOnePhoto()] }));
    await readPortalList(link, { wantPhotos: () => false });
    expect(calls).toHaveLength(3);
  });

  it("makes no photo request for an empty list", async () => {
    const { calls } = stubFetch(portalResponder({ pages: [[]] }));
    await readPortalList(link, { wantPhotos: () => true });
    expect(calls).toHaveLength(3);
  });

  it("asks once, after the pages, with the group, the saved search and suppressEvent, for the ids wanted", async () => {
    const rows = rowsWithOnePhoto(4);
    const { calls } = stubFetch(portalResponder({ pages: [rows], photoSets: fullSets(rows) }));
    await readPortalList(link, { wantPhotos: (row) => (row as { id: string }).id !== "NOWTEST~1002" });
    expect(calls.map((c) => c.url.search)).toEqual(["", "?GetSavedSearchBySearchId", "?GetSavedListings", "?ShortListingsByIds"]);
    const request = calls[3];
    expect(request.headers.authorization).toBe(`Bearer ${TEST_SESSION}`);
    expect(request.body?.variables).toEqual({
      listingIds: ["NOWTEST~1001", "NOWTEST~1003", "NOWTEST~1004"],
      groupId: TEST_GROUP_ID,
      suppressEvent: true,
      savedSearchId: TEST_SEARCH_ID,
    });
  });

  it("signs in once for the whole read", async () => {
    const rows = rowsWithOnePhoto();
    const { calls } = stubFetch(portalResponder({ pages: [rows] }));
    await readPortalList(link, { wantPhotos: () => true });
    expect(calls.filter(isSignIn)).toHaveLength(1);
  });

  it("passes the raw record to wantPhotos", async () => {
    const rows = rowsWithOnePhoto(2);
    stubFetch(portalResponder({ pages: [rows] }));
    const seen: unknown[] = [];
    await readPortalList(link, {
      wantPhotos: (row) => {
        seen.push(row);
        return false;
      },
    });
    expect(seen).toEqual(rows);
  });

  it("replaces the media of each wanted row by the whole set, and leaves the others alone", async () => {
    const rows = rowsWithOnePhoto(3);
    stubFetch(portalResponder({ pages: [rows], photoSets: fullSets(rows) }));
    const list = await readPortalList(link, { wantPhotos: (row) => (row as { id: string }).id !== "NOWTEST~1002" });
    const sets = fullSets(rows);
    expect(list.listings[0]).toEqual({ ...rows[0], media: sets["NOWTEST~1001"] });
    expect(list.listings[1]).toEqual(rows[1]);
    expect(list.listings[2]).toEqual({ ...rows[2], media: sets["NOWTEST~1003"] });
    expect(idsOf(list.listings)).toEqual(["NOWTEST~1001", "NOWTEST~1002", "NOWTEST~1003"]);
  });

  it("keeps the first photo of a row the index has nothing for", async () => {
    const rows = rowsWithOnePhoto(3);
    const sets = fullSets(rows);
    delete sets["NOWTEST~1001"]; // not answered at all
    sets["NOWTEST~1002"] = []; // answered with nothing
    stubFetch(portalResponder({ pages: [rows], photoSets: sets }));
    const list = await readPortalList(link, { wantPhotos: () => true });
    expect(list.listings[0]).toEqual(rows[0]);
    expect(list.listings[1]).toEqual(rows[1]);
    expect(list.listings[2]).toEqual({ ...rows[2], media: sets["NOWTEST~1003"] });
  });

  it("does not file an answer about a property that was not asked for under its id", async () => {
    const rows = rowsWithOnePhoto(2);
    stubFetch(
      portalResponder({
        pages: [rows],
        override: (c) =>
          isPhotoSets(c)
            ? json({ data: { listingDetails: [{ id: "NOWTEST~1002", media: [media(1, { key: "x", medium: medium("x") })] }, { id: "NOWTEST~1001", media: "not a list" }] } })
            : undefined,
      }),
    );
    const list = await readPortalList(link, { wantPhotos: (row) => (row as { id: string }).id === "NOWTEST~1001" });
    // 1002 was not asked for, and 1001's answer is not a list: both rows are as the list gave them.
    expect(list.listings).toEqual(rows);
  });

  it("makes one request per 25 wanted ids", async () => {
    const rows = forSaleRows(60).map((row) => ({ ...row, media: [] }));
    const { calls } = stubFetch(portalResponder({ pages: [rows.slice(0, 25), rows.slice(25, 50), rows.slice(50)], total: 60, photoSets: {} }));
    await readPortalList(link, { wantPhotos: () => true });
    const asked = photoSetsCalls(calls).map((c) => c.body?.variables?.listingIds as string[]);
    expect(asked.map((ids) => ids.length)).toEqual([25, 25, 10]);
    expect(asked.flat()).toEqual(idsOf(rows));
  });

  it("makes at most 8 photo requests, for the first 200 wanted ids", async () => {
    const pages = Array.from({ length: 10 }, (_, i) => forSaleRows(25, 1 + i * 25));
    const { calls } = stubFetch(portalResponder({ pages, total: 250, photoSets: {} }));
    const list = await readPortalList(link, { wantPhotos: () => true });
    expect(list.listings).toHaveLength(250);
    const asked = photoSetsCalls(calls).map((c) => c.body?.variables?.listingIds as string[]);
    expect(asked).toHaveLength(8);
    expect(asked.every((ids) => ids.length === 25)).toBe(true);
    expect(asked.flat()).toEqual(idsOf(list.listings).slice(0, 200));
  });

  it("only asks for rows wantPhotos picks, 25 at a time", async () => {
    const pages = [forSaleRows(25, 1), forSaleRows(25, 26), forSaleRows(10, 51)];
    const { calls } = stubFetch(portalResponder({ pages, total: 60, photoSets: {} }));
    await readPortalList(link, { wantPhotos: (row) => Number((row as { id: string }).id.slice(-2)) % 2 === 0 });
    const asked = photoSetsCalls(calls).map((c) => c.body?.variables?.listingIds as string[]);
    expect(asked.flat()).toHaveLength(30);
    expect(asked.map((ids) => ids.length)).toEqual([25, 5]);
  });

  describe("when the photo index cannot be read", () => {
    const failures: [string, PortalOptions][] = [
      ["HTTP 500", { failPhotoSets: true }],
      ["HTTP 429", { failPhotoSets: json({}, 429) }],
      ["HTTP 403", { failPhotoSets: json({ m: "no" }, 403) }],
      ["a web page", { failPhotoSets: html() }],
      ["a body that is not JSON", { failPhotoSets: new Response("fine", { status: 200 }) }],
      ["GraphQL errors", { failPhotoSets: json({ errors: [{ message: "Cannot query field listingDetails" }] }) }],
      ["Unauthorized", { failPhotoSets: json({ errors: [{ message: "Unauthorized" }] }) }],
      ["an answer without data", { failPhotoSets: json({ hello: "world" }) }],
    ];

    it.each(failures)("returns the list with the rows as the list gave them after %s", async (_name, options) => {
      const rows = rowsWithOnePhoto();
      const { calls } = stubFetch(portalResponder({ pages: [rows], ...options }));
      const list = await readPortalList(link, { wantPhotos: () => true });
      expect(list.listings).toEqual(rows);
      expect(list.total).toBe(3);
      expect(photoSetsCalls(calls)).toHaveLength(1);
      expect(logs.text()).toContain("the photo index could not be read");
    });

    it("also returns the list when the request itself is rejected", async () => {
      const rows = rowsWithOnePhoto();
      const inner = portalResponder({ pages: [rows] });
      stubFetch((call) => {
        if (isPhotoSets(call)) throw new TypeError(`socket hang up ${TEST_TOKEN}`);
        return inner(call);
      });
      const list = await readPortalList(link, { wantPhotos: () => true });
      expect(list.listings).toEqual(rows);
      expect(logs.text()).not.toContain(TEST_TOKEN);
    });

    it("does not make a second photo request after the first failed", async () => {
      const rows = forSaleRows(60);
      const { calls } = stubFetch(portalResponder({ pages: [rows.slice(0, 25), rows.slice(25, 50), rows.slice(50)], total: 60, failPhotoSets: true }));
      await readPortalList(link, { wantPhotos: () => true });
      expect(photoSetsCalls(calls)).toHaveLength(1);
    });

    it("keeps the answers of earlier photo requests when a later one fails: only the rest keep just the photo the list gave", async () => {
      const rows = forSaleRows(30).map((row) => ({ ...row, media: [media(1, { key: "only", medium: medium("only") })] }));
      const sets = fullSets(rows);
      const inner = portalResponder({ pages: [rows.slice(0, 25), rows.slice(25)], total: 30, photoSets: sets });
      let photoRequests = 0;
      stubFetch((call) => {
        if (isPhotoSets(call)) {
          photoRequests += 1;
          if (photoRequests === 2) return json({}, 500);
        }
        return inner(call);
      });
      const list = await readPortalList(link, { wantPhotos: () => true });
      expect(photoRequests).toBe(2);
      expect(list.listings).toHaveLength(30);
      const mediaOf = (row: unknown) => (row as { media: unknown[] }).media;
      // The first request's 25 properties have every photo; the 5 the failed request covered keep the one they had.
      for (const [index, row] of list.listings.entries()) {
        if (index < 25) expect(mediaOf(row)).toEqual(sets[String((rows[index] as Record<string, unknown>).id)]);
        else expect(mediaOf(row)).toEqual(rows[index].media);
      }
      expect(mediaOf(list.listings[0]).length).toBeGreaterThan(1);
      expect(logs.text()).toContain("the photo index was read for 25 of 30 properties only");
    });

    it("leaves no secret in the log", async () => {
      stubFetch(portalResponder({ pages: [rowsWithOnePhoto()], failPhotoSets: json({ errors: [{ message: `bad ${TEST_SESSION} ${TEST_TOKEN} ${TEST_EMAIL}` }] }) }));
      await readPortalList(link, { wantPhotos: () => true });
      const text = logs.text();
      for (const secret of [TEST_TOKEN, TEST_SESSION, TEST_EMAIL, TEST_TOKEN.slice(0, 20), TEST_SESSION.slice(0, 20), "example.test"]) expect(text).not.toContain(secret);
    });
  });
});

describe("readPortalList: which records have their whole photo index", () => {
  it("lists every wanted id when the index was read", async () => {
    const rows = rowsWithOnePhoto(4);
    stubFetch(portalResponder({ pages: [rows], photoSets: fullSets(rows) }));
    const list = await readPortalList(link, { wantPhotos: (row) => (row as { id: string }).id !== "NOWTEST~1002" });
    expect(list.photoIndexed).toEqual(["NOWTEST~1001", "NOWTEST~1003", "NOWTEST~1004"]);
  });

  it("lists only the ids of the chunks read when the index was read in part", async () => {
    const rows = forSaleRows(30).map((row) => ({ ...row, media: [media(1, { key: "only", medium: medium("only") })] }));
    const inner = portalResponder({ pages: [rows.slice(0, 25), rows.slice(25)], total: 30, photoSets: fullSets(rows) });
    let photoRequests = 0;
    stubFetch((call) => {
      if (isPhotoSets(call)) {
        photoRequests += 1;
        if (photoRequests === 2) return json({}, 500);
      }
      return inner(call);
    });
    const list = await readPortalList(link, { wantPhotos: () => true });
    expect(list.photoIndexed).toEqual(idsOf(rows.slice(0, 25)));
  });

  it("is empty when the index could not be read", async () => {
    stubFetch(portalResponder({ pages: [rowsWithOnePhoto()], failPhotoSets: true }));
    expect((await readPortalList(link, { wantPhotos: () => true })).photoIndexed).toEqual([]);
  });

  it("is empty when nothing was wanted", async () => {
    stubFetch(portalResponder({ pages: [rowsWithOnePhoto()] }));
    expect((await readPortalList(link, { wantPhotos: () => false })).photoIndexed).toEqual([]);
  });

  it("is empty when wantPhotos is not given", async () => {
    stubFetch(portalResponder({ pages: [rowsWithOnePhoto()] }));
    expect((await readPortalList(link)).photoIndexed).toEqual([]);
  });
});

describe("the time a read may take", () => {
  const SLOW_LINE = (step: string) => `[listings:onehome] ${step}: the portal answered too slowly; the read was given up`;
  const PHOTO_INDEX_LINE = "[listings:onehome] photos: the photo index could not be read; each property keeps its first photo only";
  /** The stub answers like the portal, after `costs(call)` milliseconds have gone by on the (fake) clock. */
  function slowPortal(options: PortalOptions, costs: (call: StubCall) => number) {
    const inner = portalResponder(options);
    return stubFetch((call) => {
      vi.setSystemTime(Date.now() + costs(call));
      return inner(call);
    });
  }
  const atStep = (ms: number, step: (call: StubCall) => boolean) => (call: StubCall) => (step(call) ? ms : 0);

  let timeouts: { mock: { calls: unknown[][] } };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T12:00:00.000Z"));
    timeouts = vi.spyOn(AbortSignal, "timeout");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const timeoutsGiven = () => timeouts.mock.calls.map((args) => args[0]);

  it("gives every request of a quick read the full 12 seconds", async () => {
    stubFetch(portalResponder({ pages: [forSaleRows(2)] }));
    await readPortalList(link);
    expect(timeoutsGiven()).toEqual([12_000, 12_000, 12_000]);
  });

  it("hands each request the time left when that is less than 12 seconds", async () => {
    // The sign-in takes 20 s of the 30: the next request has 10 s, the one after it 10 s still.
    slowPortal({ pages: [forSaleRows(2)] }, atStep(20_000, isSignIn));
    await readPortalList(link);
    expect(timeoutsGiven()).toEqual([12_000, 10_000, 10_000]);
  });

  it("makes a request with exactly one second left, and gives it that second", async () => {
    const { calls } = slowPortal({ pages: [forSaleRows(2)] }, atStep(29_000, isSignIn));
    const list = await readPortalList(link);
    expect(list.listings).toHaveLength(2);
    expect(calls).toHaveLength(3);
    expect(timeoutsGiven()).toEqual([12_000, 1_000, 1_000]);
  });

  it("does not make a request with less than one second left, and says so", async () => {
    const { calls } = slowPortal({ pages: [forSaleRows(2)] }, atStep(29_001, isSignIn));
    const error = await failureOf(readPortalList(link));
    expect(error.failure).toBe("unreachable");
    expect(calls).toHaveLength(1);
    expect(logs.text()).toContain(SLOW_LINE("search"));
  });

  it("gives up with the same message as a portal that did not answer at all", async () => {
    stubFetch(() => {
      throw new TypeError("fetch failed");
    });
    const unanswered = await failureOf(readPortalList(link));
    slowPortal({ pages: [forSaleRows(2)] }, atStep(30_000, isSignIn));
    const tooSlow = await failureOf(readPortalList(link));
    expect(tooSlow.message).toBe(unanswered.message);
  });

  it("counts the time from the sign-in on: slow answers add up and the read stops before the next page", async () => {
    // 10 s per request: sign-in, saved search and the first page use up the 30 s.
    const { calls } = slowPortal({ pages: [forSaleRows(25, 1), forSaleRows(3, 26)], total: 28 }, () => 10_000);
    const error = await failureOf(readPortalList(link));
    expect(error.failure).toBe("unreachable");
    expect(calls.map((c) => c.url.search)).toEqual(["", "?GetSavedSearchBySearchId", "?GetSavedListings"]);
    expect(logs.text()).toContain(SLOW_LINE("listings"));
  });

  it("fails the whole read, not just the rest of the pages, when time runs out among the list pages", async () => {
    slowPortal({ pages: [forSaleRows(25, 1), forSaleRows(3, 26)], total: 28 }, atStep(29_500, (c) => isListings(c) && c.body?.variables?.pageInput?.pageNum === 0));
    await expect(readPortalList(link, { wantPhotos: () => true })).rejects.toBeInstanceOf(RealtorListError);
  });

  it("names the step in which the time ran out", async () => {
    slowPortal({ pages: [forSaleRows(2)] }, atStep(29_500, isSavedSearch));
    await failureOf(readPortalList(link));
    expect(logs.text()).toContain(SLOW_LINE("listings"));
    expect(logs.text()).not.toContain(SLOW_LINE("search"));
  });

  it("returns the list when time runs out before the photo index: only photos are lost", async () => {
    const rows = rowsWithOnePhoto();
    const { calls } = slowPortal({ pages: [rows], photoSets: fullSets(rows) }, atStep(29_500, isListings));
    const list = await readPortalList(link, { wantPhotos: () => true });
    expect(list.listings).toEqual(rows);
    expect(list.total).toBe(3);
    expect(list.photoIndexed).toEqual([]);
    expect(photoSetsCalls(calls)).toHaveLength(0);
    const text = logs.text();
    expect(text).toContain(SLOW_LINE("photos"));
    expect(text).toContain(PHOTO_INDEX_LINE);
  });

  it("returns the list with the chunks read when time runs out between two photo requests", async () => {
    const rows = forSaleRows(30).map((row) => ({ ...row, media: [media(1, { key: "only", medium: medium("only") })] }));
    const sets = fullSets(rows);
    const { calls } = slowPortal({ pages: [rows.slice(0, 25), rows.slice(25)], total: 30, photoSets: sets }, atStep(29_500, isPhotoSets));
    const list = await readPortalList(link, { wantPhotos: () => true });
    expect(photoSetsCalls(calls)).toHaveLength(1);
    expect(list.listings).toHaveLength(30);
    expect(list.photoIndexed).toEqual(idsOf(rows.slice(0, 25)));
    expect((list.listings[0] as { media: unknown[] }).media).toEqual(sets["NOWTEST~1001"]);
    expect((list.listings[29] as { media: unknown[] }).media).toEqual(rows[29].media);
    const text = logs.text();
    expect(text).toContain(SLOW_LINE("photos"));
    expect(text).toContain("the photo index was read for 25 of 30 properties only");
  });

  it("gives the photo readers 16 seconds in all: a sign-in that took 15.5 s leaves too little", async () => {
    for (const read of [() => readPortalPhotoSets(link, ["NOWTEST~1001"]), () => readPortalPhotos(link, "NOWTEST~1001")]) {
      logs = spyOnConsole();
      const { calls } = slowPortal({}, atStep(15_500, isSignIn));
      const error = await failureOf(read());
      expect(error.failure).toBe("unreachable");
      expect(calls).toHaveLength(1);
      expect(logs.text()).toContain(SLOW_LINE("photos"));
    }
  });

  it("lets the photo readers make their request with a second to spare, and gives it the time left", async () => {
    const { calls } = slowPortal({}, atStep(15_000, isSignIn));
    await readPortalPhotoSets(link, ["NOWTEST~1001"]);
    await readPortalPhotos(link, "NOWTEST~1001");
    expect(calls.filter((c) => !isSignIn(c))).toHaveLength(2);
    expect(timeoutsGiven()).toEqual([12_000, 1_000, 12_000, 1_000]);
  });

  it("does not use the photo budget for a list read: the same slow sign-in does not stop it", async () => {
    slowPortal({ pages: [forSaleRows(2)] }, atStep(15_500, isSignIn));
    expect((await readPortalList(link)).listings).toHaveLength(2);
  });

  it("stops a photo set read between requests when the time is out, as a whole", async () => {
    const ids = forSaleRows(30).map((row) => row.id as string);
    slowPortal({ photoSets: {} }, atStep(15_500, isPhotoSets));
    await expect(readPortalPhotoSets(link, ids)).rejects.toBeInstanceOf(RealtorListError);
  });

  it("leaves no secret in the log or the error when it gives up", async () => {
    slowPortal({ pages: [forSaleRows(2)], signIn: { email: TEST_EMAIL } }, atStep(30_000, isSignIn));
    const error = await failureOf(readPortalList(link));
    const everything = `${logs.text()}\n${error.message}\n${error.stack ?? ""}`;
    for (const secret of [TEST_TOKEN, TEST_SESSION, TEST_EMAIL, TEST_TOKEN.slice(0, 20), TEST_SESSION.slice(0, 20), "example.test"]) expect(everything).not.toContain(secret);
  });
});

describe("a failing request names its step in the log", () => {
  const rejecting = (step: (call: StubCall) => boolean) => {
    const inner = portalResponder({ pages: [forSaleRows(2)] });
    stubFetch((call) => {
      if (step(call)) throw new TypeError(`fetch failed ${TEST_TOKEN} ${TEST_SESSION} ${TEST_EMAIL}`);
      return inner(call);
    });
  };

  it.each([
    ["sign-in", isSignIn],
    ["search", isSavedSearch],
    ["listings", isListings],
  ] as [string, (call: StubCall) => boolean][])("%s", async (step, matches) => {
    rejecting(matches);
    await failureOf(readPortalList(link));
    expect(logs.text()).toContain(`[listings:onehome] ${step}: request failed (TypeError)`);
    expect(logs.text()).not.toContain("[listings:onehome] request failed");
    for (const secret of [TEST_TOKEN, TEST_SESSION, TEST_EMAIL]) expect(logs.text()).not.toContain(secret);
  });

  it("photos", async () => {
    rejecting(isPhotoSets);
    await readPortalList(link, { wantPhotos: () => true });
    expect(logs.text()).toContain("[listings:onehome] photos: request failed (TypeError)");
  });
});

describe("an answer whose body cannot be read in time", () => {
  /** A 200 answer whose body never arrives: reading it fails the way a timed-out request does. */
  function stalledBody(): Response {
    const response = json({});
    response.text = () => Promise.reject(new DOMException(`The operation timed out. ${TEST_TOKEN} ${TEST_EMAIL}`, "TimeoutError"));
    return response;
  }

  function stalled(step: (call: StubCall) => boolean, options: PortalOptions = {}) {
    return stubFetch(portalResponder({ pages: [rowsWithOnePhoto()], ...options, override: (call) => (step(call) ? stalledBody() : undefined) }));
  }

  const noSecret = (text: string) => {
    for (const secret of [TEST_TOKEN, TEST_SESSION, TEST_EMAIL, "example.test"]) expect(text).not.toContain(secret);
  };

  it.each([
    ["sign-in", isSignIn],
    ["search", isSavedSearch],
    ["listings", isListings],
  ] as [string, (call: StubCall) => boolean][])("is an unreachable portal in the %s step", async (step, matches) => {
    stalled(matches);
    const error = await failureOf(readPortalList(link));
    expect(error.failure).toBe("unreachable");
    expect(logs.text()).toContain(`[listings:onehome] ${step}: request failed (TimeoutError)`);
    noSecret(`${logs.text()}\n${error.message}\n${error.stack ?? ""}`);
  });

  it("costs only photos in the photo index step of a list read", async () => {
    const rows = rowsWithOnePhoto();
    stalled(isPhotoSets);
    const list = await readPortalList(link, { wantPhotos: () => true });
    expect(list.listings).toEqual(rows);
    expect(list.photoIndexed).toEqual([]);
    const text = logs.text();
    expect(text).toContain("[listings:onehome] photos: request failed (TimeoutError)");
    expect(text).toContain("the photo index could not be read");
    noSecret(text);
  });

  it("fails readPortalPhotoSets and readPortalPhotos as unreachable", async () => {
    stalled(isPhotoSets);
    expect((await failureOf(readPortalPhotoSets(link, ["NOWTEST~1001"]))).failure).toBe("unreachable");
    stalled(isPhotos);
    expect((await failureOf(readPortalPhotos(link, "NOWTEST~1001"))).failure).toBe("unreachable");
    noSecret(logs.text());
  });
});

describe("readPortalPhotoSets", () => {
  const MEDIA = [media(1, { key: "a", medium: medium("a") })];

  it("makes no request at all for an empty list of ids", async () => {
    const { calls } = stubFetch(portalResponder());
    const sets = await readPortalPhotoSets(link, []);
    expect(sets.size).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("signs in, then asks once with the group, suppressEvent and the link's saved search", async () => {
    const { calls } = stubFetch(portalResponder({ photoSets: { "NOWTEST~1001": MEDIA } }));
    await readPortalPhotoSets(link, ["NOWTEST~1001"]);
    expect(calls).toHaveLength(2);
    expect(isSignIn(calls[0])).toBe(true);
    expect(calls[0].body).toEqual({ emailToken: TEST_TOKEN });
    expect(calls[1].url.href).toBe("https://services.onehome.com/graphql?ShortListingsByIds");
    expect(calls[1].headers.authorization).toBe(`Bearer ${TEST_SESSION}`);
    expect(calls[1].body?.operationName).toBe("ShortListingsByIds");
    expect(calls[1].body?.variables).toEqual({ listingIds: ["NOWTEST~1001"], groupId: TEST_GROUP_ID, suppressEvent: true, savedSearchId: TEST_SEARCH_ID });
  });

  it("uses the saved search the sign-in names when the link names none, and leaves it out when neither does", async () => {
    const bare = parsePortalLink(`https://portal.onehome.com/en-US/properties/list?token=${TEST_TOKEN}`) as PortalLink;
    const named = stubFetch(portalResponder({ signIn: { savedSearchID: "99999999-aaaa-bbbb-cccc-dddddddddddd" }, photoSets: {} }));
    await readPortalPhotoSets(bare, ["NOWTEST~1001"]);
    expect(named.calls[1].body?.variables?.savedSearchId).toBe("99999999-aaaa-bbbb-cccc-dddddddddddd");

    const none = stubFetch(portalResponder({ signIn: { savedSearchID: null }, photoSets: {} }));
    await readPortalPhotoSets(bare, ["NOWTEST~1001"]);
    expect(none.calls[1].body?.variables).toEqual({ listingIds: ["NOWTEST~1001"], groupId: TEST_GROUP_ID, suppressEvent: true });
  });

  it("returns a map from property id to its media, in the portal's own form", async () => {
    stubFetch(portalResponder({ photoSets: { "NOWTEST~1001": MEDIA, "NOWTEST~1002": [media(1, { key: "b", medium: medium("b") }), media(2, { key: "c", medium: medium("c") })] } }));
    const sets = await readPortalPhotoSets(link, ["NOWTEST~1001", "NOWTEST~1002", "NOWTEST~1003"]);
    expect([...sets.keys()]).toEqual(["NOWTEST~1001", "NOWTEST~1002"]);
    expect(sets.get("NOWTEST~1001")).toEqual(MEDIA);
    expect(sets.get("NOWTEST~1002")).toHaveLength(2);
    expect(sets.has("NOWTEST~1003")).toBe(false);
  });

  it("keeps a property the portal answers with no photos at all as an empty list", async () => {
    stubFetch(portalResponder({ photoSets: { "NOWTEST~1001": [] } }));
    expect((await readPortalPhotoSets(link, ["NOWTEST~1001"])).get("NOWTEST~1001")).toEqual([]);
  });

  it("ignores an answer about an id that was not asked for, and one whose media is not a list", async () => {
    stubFetch(
      portalResponder({
        override: (c) =>
          isPhotoSets(c)
            ? json({ data: { listingDetails: [{ id: "NOWTEST~9999", media: MEDIA }, { id: "NOWTEST~1001", media: "x" }, { media: MEDIA }, null, "junk", { id: 5, media: MEDIA }, { id: "NOWTEST~1002", media: MEDIA }] } })
            : undefined,
      }),
    );
    const sets = await readPortalPhotoSets(link, ["NOWTEST~1001", "NOWTEST~1002"]);
    expect([...sets.keys()]).toEqual(["NOWTEST~1002"]);
  });

  it("copes with an answer that has no listingDetails", async () => {
    stubFetch(portalResponder({ override: (c) => (isPhotoSets(c) ? json({ data: { listingDetails: null } }) : undefined) }));
    expect((await readPortalPhotoSets(link, ["NOWTEST~1001"])).size).toBe(0);
  });

  it("asks once per 25 ids, and never twice for the same id", async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `NOWTEST~${2000 + i}`);
    const { calls } = stubFetch(portalResponder({ photoSets: {} }));
    await readPortalPhotoSets(link, [...ids, ...ids.slice(0, 5)]);
    const asked = photoSetsCalls(calls).map((c) => c.body?.variables?.listingIds as string[]);
    expect(asked.map((x) => x.length)).toEqual([25, 25, 10]);
    expect(asked.flat()).toEqual(ids);
    expect(calls.filter(isSignIn)).toHaveLength(1);
  });

  it("asks at most 8 times", async () => {
    const ids = Array.from({ length: 260 }, (_, i) => `NOWTEST~${2000 + i}`);
    const { calls } = stubFetch(portalResponder({ photoSets: {} }));
    await readPortalPhotoSets(link, ids);
    expect(photoSetsCalls(calls)).toHaveLength(8);
  });

  it("fails as a whole when a later request fails: half an index is never passed off as all of it", async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `NOWTEST~${2000 + i}`);
    const inner = portalResponder({ photoSets: Object.fromEntries(ids.map((id) => [id, MEDIA])) });
    let photoRequests = 0;
    stubFetch((call) => {
      if (isPhotoSets(call)) {
        photoRequests += 1;
        if (photoRequests === 2) return json({}, 500);
      }
      return inner(call);
    });
    expect(await failureOf(readPortalPhotoSets(link, ids))).toBeInstanceOf(RealtorListError);
    expect(photoRequests).toBe(2);
  });

  it("files each answer under the ids of its own request only", async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `NOWTEST~${2000 + i}`);
    // Each request is answered with the id of the other request's first property as well.
    stubFetch(
      portalResponder({
        override: (c) => {
          if (!isPhotoSets(c)) return undefined;
          const asked = c.body?.variables?.listingIds as string[];
          const other = asked[0] === ids[0] ? ids[29] : ids[0];
          return json({ data: { listingDetails: [...asked.map((id) => ({ id, media: MEDIA })), { id: other, media: [] }] } });
        },
      }),
    );
    const sets = await readPortalPhotoSets(link, ids);
    expect(sets.size).toBe(30);
    for (const id of ids) expect(sets.get(id)).toEqual(MEDIA);
  });

  it("throws the sign-in's failure and asks nothing else", async () => {
    const { calls } = stubFetch(portalResponder({ override: (c) => (isSignIn(c) ? json({ m: "no" }, 403) : undefined) }));
    expect((await failureOf(readPortalPhotoSets(link, ["NOWTEST~1001"]))).failure).toBe("link");
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["HTTP 500", { failPhotoSets: true } as PortalOptions, "unreachable"],
    ["HTTP 429", { failPhotoSets: json({}, 429) }, "refused"],
    ["HTTP 403 with JSON", { failPhotoSets: json({}, 403) }, "refused"],
    ["a web page", { failPhotoSets: html() }, "refused"],
    ["a body that is not JSON", { failPhotoSets: new Response("fine") }, "unexpected"],
    ["Unauthorized", { failPhotoSets: json({ errors: [{ message: "Unauthorized" }] }) }, "link"],
    ["another GraphQL error", { failPhotoSets: json({ errors: [{ message: "Variable $groupId is invalid" }] }) }, "unexpected"],
    ["no data", { failPhotoSets: json({ hello: "world" }) }, "unexpected"],
  ])("throws %s as %s", async (_name, options, failure) => {
    stubFetch(portalResponder(options));
    expect((await failureOf(readPortalPhotoSets(link, ["NOWTEST~1001"]))).failure).toBe(failure);
  });

  it("reports a rejected fetch as unreachable", async () => {
    stubFetch(() => {
      throw new TypeError("fetch failed");
    });
    expect((await failureOf(readPortalPhotoSets(link, ["NOWTEST~1001"]))).failure).toBe("unreachable");
  });

  it("stops at the first failing request when there are several", async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `NOWTEST~${2000 + i}`);
    const { calls } = stubFetch(portalResponder({ failPhotoSets: true }));
    await failureOf(readPortalPhotoSets(link, ids));
    expect(photoSetsCalls(calls)).toHaveLength(1);
  });
});

describe("readPortalPhotos", () => {
  const MEDIA = [media(1, { key: "a", medium: medium("a"), large: large("a") })];

  it("signs in, then makes one MediaListingById request with the listing and the group", async () => {
    const { calls } = stubFetch(portalResponder({ photosById: { "NOWTEST~1001": MEDIA } }));
    await readPortalPhotos(link, "NOWTEST~1001");
    expect(calls).toHaveLength(2);
    expect(isSignIn(calls[0])).toBe(true);
    expect(calls[1].url.href).toBe("https://services.onehome.com/graphql?MediaListingById");
    expect(calls[1].headers.authorization).toBe(`Bearer ${TEST_SESSION}`);
    expect(calls[1].body?.operationName).toBe("MediaListingById");
    expect(calls[1].body?.variables).toEqual({ listingId: "NOWTEST~1001", groupId: TEST_GROUP_ID });
  });

  it("says suppressEvent: true in the query text itself, and asks for the Medium and the Large link", async () => {
    const { calls } = stubFetch(portalResponder({ photosById: { "NOWTEST~1001": MEDIA } }));
    await readPortalPhotos(link, "NOWTEST~1001");
    const query = String(calls[1].body?.query);
    expect(query).toContain("suppressEvent: true");
    expect(query).not.toContain("$suppressEvent");
    expect(query).toMatch(/Medium \{\s*mediaUrl\s*\}/);
    expect(query).toMatch(/Large \{\s*mediaUrl\s*\}/);
    expect(query).toContain("MediaKey");
    expect(query).toContain("ImageOf");
    expect(query).toContain("Order");
  });

  it("returns the media of the property", async () => {
    stubFetch(portalResponder({ photosById: { "NOWTEST~1001": MEDIA } }));
    expect(await readPortalPhotos(link, "NOWTEST~1001")).toEqual(MEDIA);
  });

  it("returns an empty list when the property has no media, or the answer is not a list", async () => {
    stubFetch(portalResponder({ photosById: { "NOWTEST~1001": [] } }));
    expect(await readPortalPhotos(link, "NOWTEST~1001")).toEqual([]);
    stubFetch(portalResponder({ override: (c) => (isPhotos(c) ? json({ data: { listingDetail: { id: "NOWTEST~1001", media: "x" } } }) : undefined) }));
    expect(await readPortalPhotos(link, "NOWTEST~1001")).toEqual([]);
    stubFetch(portalResponder({ override: (c) => (isPhotos(c) ? json({ data: { listingDetail: { id: "NOWTEST~1001" } } }) : undefined) }));
    expect(await readPortalPhotos(link, "NOWTEST~1001")).toEqual([]);
  });

  it("returns an empty list when the answer is about a different property", async () => {
    stubFetch(portalResponder({ override: (c) => (isPhotos(c) ? json({ data: { listingDetail: { id: "NOWTEST~9999", media: MEDIA } } }) : undefined) }));
    expect(await readPortalPhotos(link, "NOWTEST~1001")).toEqual([]);
  });

  it("returns an empty list when the portal knows no such property", async () => {
    stubFetch(portalResponder({ photosById: {} }));
    expect(await readPortalPhotos(link, "NOWTEST~1001")).toEqual([]);
    stubFetch(portalResponder({ override: (c) => (isPhotos(c) ? json({ data: {} }) : undefined) }));
    expect(await readPortalPhotos(link, "NOWTEST~1001")).toEqual([]);
  });

  it("throws the sign-in's failure and asks nothing else", async () => {
    const { calls } = stubFetch(portalResponder({ override: (c) => (isSignIn(c) ? json({}, 500) : undefined) }));
    expect((await failureOf(readPortalPhotos(link, "NOWTEST~1001"))).failure).toBe("unreachable");
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["HTTP 500", { failPhotos: true } as PortalOptions, "unreachable"],
    ["HTTP 429", { failPhotos: json({}, 429) }, "refused"],
    ["HTTP 401 with JSON", { failPhotos: json({}, 401) }, "refused"],
    ["a web page", { failPhotos: html() }, "refused"],
    ["a body that is not JSON", { failPhotos: new Response("fine") }, "unexpected"],
    ["Unauthorized", { failPhotos: json({ errors: [{ message: "Unauthorized" }] }) }, "link"],
    ["another GraphQL error", { failPhotos: json({ errors: [{ message: "Cannot query field" }] }) }, "unexpected"],
    ["no data", { failPhotos: json({ hello: "world" }) }, "unexpected"],
  ])("throws %s as %s", async (_name, options, failure) => {
    stubFetch(portalResponder(options));
    expect((await failureOf(readPortalPhotos(link, "NOWTEST~1001"))).failure).toBe(failure);
  });

  it("reports a rejected fetch as unreachable", async () => {
    stubFetch(() => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    expect((await failureOf(readPortalPhotos(link, "NOWTEST~1001"))).failure).toBe("unreachable");
  });
});

describe("every request the three readers make", () => {
  const FORBIDDEN = [
    "PrivateRemarks",
    "ShowingInstructions",
    "ShowingContact",
    "LockBox",
    "Lockbox",
    "OwnerName",
    "OwnerPhone",
    "OwnerEmail",
    "ListAgentEmail",
    "ListAgentMobilePhone",
    "ListAgentDirectPhone",
    "ListAgentOfficePhone",
    "ListAgentFullName",
    "ListOfficePhone",
    "ListOfficeEmail",
    "SellerName",
    "Phone",
    "Email",
  ];
  const ALLOWED_URLS = [
    "https://services.onehome.com/api/authentication/checkToken",
    "https://services.onehome.com/graphql?GetSavedSearchBySearchId",
    "https://services.onehome.com/graphql?GetSavedListings",
    "https://services.onehome.com/graphql?ShortListingsByIds",
    "https://services.onehome.com/graphql?MediaListingById",
  ];

  const rows = rowsWithOnePhoto(3);
  const readers: [string, () => Promise<unknown>, number][] = [
    ["readPortalList without photos", () => readPortalList(link), 3],
    ["readPortalList with photos", () => readPortalList(link, { wantPhotos: () => true }), 4],
    ["readPortalPhotoSets", () => readPortalPhotoSets(link, rows.map((row) => row.id as string)), 2],
    ["readPortalPhotos", () => readPortalPhotos(link, "NOWTEST~1001"), 2],
  ];

  it.each(readers)("%s: contacts only the sign-in and GraphQL URLs of services.onehome.com", async (_name, read, count) => {
    const { calls } = stubFetch(portalResponder({ pages: [rows], photoSets: fullSets(rows), photosById: fullSets(rows) }));
    await read();
    expect(calls).toHaveLength(count);
    for (const call of calls) {
      expect(ALLOWED_URLS).toContain(call.url.href);
      expect(call.method).toBe("POST");
    }
  });

  it.each(readers)("%s: refuses redirects on every request", async (_name, read) => {
    const { calls } = stubFetch(portalResponder({ pages: [rows], photoSets: fullSets(rows), photosById: fullSets(rows) }));
    await read();
    for (const call of calls) expect(call.redirect).toBe("error");
  });

  it.each(readers)("%s: every GraphQL request about listings suppresses the view event", async (_name, read) => {
    const { calls } = stubFetch(portalResponder({ pages: [rows], photoSets: fullSets(rows), photosById: fullSets(rows) }));
    await read();
    const graphql = calls.filter((call) => call.url.pathname === "/graphql");
    expect(graphql.length).toBeGreaterThan(0);
    for (const call of graphql) {
      const name = call.body?.operationName;
      if (name === "GetSavedSearchBySearchId") continue; // not about a listing
      const query = String(call.body?.query);
      const inVariables = call.body?.variables?.suppressEvent === true;
      const inQuery = /suppressEvent:\s*true/.test(query);
      expect(inVariables || inQuery, String(name)).toBe(true);
      // Never switched off: not by variable, not in the text.
      expect(call.body?.variables?.suppressEvent).not.toBe(false);
      expect(query).not.toMatch(/suppressEvent:\s*false/);
    }
  });

  it.each(readers)("%s: sends no mutation and no private field", async (_name, read) => {
    const { calls } = stubFetch(portalResponder({ pages: [rows], photoSets: fullSets(rows), photosById: fullSets(rows) }));
    await read();
    for (const call of calls.filter((c) => c.url.pathname === "/graphql")) {
      const query = String(call.body?.query);
      expect(query.trimStart().startsWith("query ")).toBe(true);
      expect(query.toLowerCase()).not.toContain("mutation");
      expect(query.toLowerCase()).not.toContain("subscription");
      for (const field of FORBIDDEN) expect(query, field).not.toContain(field);
      expect(JSON.stringify(call.body?.variables ?? {}).toLowerCase()).not.toContain("mutation");
    }
  });

  it.each(readers)("%s: keeps the token out of URLs, headers and every request but the sign-in's", async (_name, read) => {
    const { calls } = stubFetch(portalResponder({ pages: [rows], photoSets: fullSets(rows), photosById: fullSets(rows) }));
    await read();
    for (const call of calls) {
      expect(call.url.href).not.toContain(TEST_TOKEN);
      expect(JSON.stringify(call.headers)).not.toContain(TEST_TOKEN);
    }
    for (const call of calls.slice(1)) {
      expect(JSON.stringify(call.body)).not.toContain(TEST_TOKEN);
      expect(call.headers.authorization).toBe(`Bearer ${TEST_SESSION}`);
    }
  });

  it.each(readers)("%s: logs no secret on success", async (_name, read) => {
    stubFetch(portalResponder({ pages: [rows], photoSets: fullSets(rows), photosById: fullSets(rows) }));
    await read();
    const text = logs.text();
    for (const secret of [TEST_TOKEN, TEST_SESSION, TEST_EMAIL]) expect(text).not.toContain(secret);
  });

  describe("secrecy in every failure case", () => {
    const bad = (message: string) => json({ errors: [{ message }] });
    const photoFailures: [string, (c: StubCall) => Response | undefined][] = [
      ["sign-in 403 echoing everything", (c) => (isSignIn(c) ? json({ message: `bad ${TEST_TOKEN}`, email: TEST_EMAIL, session: TEST_SESSION }, 403) : undefined)],
      ["sign-in HTML echoing the token and e-mail", (c) => (isSignIn(c) ? html(`<p>${TEST_TOKEN} ${TEST_EMAIL}</p>`, 403) : undefined)],
      ["sign-in 500 echoing the token", (c) => (isSignIn(c) ? json({ error: TEST_TOKEN }, 500) : undefined)],
      ["sign-in without a session", (c) => (isSignIn(c) ? json({ email: TEST_EMAIL }) : undefined)],
      ["sign-in non-JSON echoing the token", (c) => (isSignIn(c) ? new Response(`ok ${TEST_TOKEN}`) : undefined)],
      ["photo index error echoing the session", (c) => (isPhotoSets(c) ? bad(`Cannot query ${TEST_SESSION}`) : undefined)],
      ["photo index Unauthorized echoing the token", (c) => (isPhotoSets(c) ? bad(`Unauthorized ${TEST_TOKEN}`) : undefined)],
      ["photo index error echoing the e-mail", (c) => (isPhotoSets(c) ? bad(`No access for ${TEST_EMAIL}`) : undefined)],
      ["photo index HTML echoing the session", (c) => (isPhotoSets(c) ? html(`<p>${TEST_SESSION}</p>`, 403) : undefined)],
      ["photo index 429 naming the e-mail", (c) => (isPhotoSets(c) ? json({ email: TEST_EMAIL }, 429) : undefined)],
      ["photo index non-JSON", (c) => (isPhotoSets(c) ? new Response(`x ${TEST_SESSION}`) : undefined)],
      ["photo index partial answer echoing the session", (c) => (isPhotoSets(c) ? json({ errors: [{ message: `warn ${TEST_SESSION}` }], data: { listingDetails: [] } }) : undefined)],
      ["photos error echoing the session", (c) => (isPhotos(c) ? bad(`Cannot query ${TEST_SESSION}`) : undefined)],
      ["photos Unauthorized echoing the token and e-mail", (c) => (isPhotos(c) ? bad(`Unauthorized ${TEST_TOKEN} ${TEST_EMAIL}`) : undefined)],
      ["photos 403 JSON naming the e-mail", (c) => (isPhotos(c) ? json({ email: TEST_EMAIL, token: TEST_SESSION }, 403) : undefined)],
      ["photos HTML 500", (c) => (isPhotos(c) ? html(`<p>${TEST_TOKEN}</p>`, 500) : undefined)],
      ["photos null detail naming the e-mail", (c) => (isPhotos(c) ? json({ data: { listingDetail: null }, email: TEST_EMAIL }) : undefined)],
      ["photos partial answer echoing the session", (c) => (isPhotos(c) ? json({ errors: [{ message: `warn ${TEST_SESSION}` }], data: { listingDetail: { id: "NOWTEST~1001", media: [] } } }) : undefined)],
    ];
    const rejecting = () => {
      throw new TypeError(`fetch failed: POST https://services.onehome.com/ {"emailToken":"${TEST_TOKEN}"} ${TEST_SESSION} ${TEST_EMAIL}`);
    };
    const asText = async (run: () => Promise<unknown>) => {
      let message = "";
      try {
        await run();
      } catch (error) {
        message = `${(error as Error).message}\n${(error as Error).stack ?? ""}\n${(error as Error).name}`;
      }
      return `${logs.text()}\n${message}`;
    };
    const expectClean = (everything: string) => {
      for (const secret of [TEST_TOKEN, TEST_SESSION, TEST_EMAIL, TEST_TOKEN.slice(0, 20), TEST_SESSION.slice(0, 20), "example.test"]) expect(everything).not.toContain(secret);
    };
    const readersToTry: [string, () => Promise<unknown>][] = [
      ["readPortalList with photos", () => readPortalList(link, { wantPhotos: () => true })],
      ["readPortalPhotoSets", () => readPortalPhotoSets(link, ["NOWTEST~1001"])],
      ["readPortalPhotos", () => readPortalPhotos(link, "NOWTEST~1001")],
    ];

    for (const [readerName, run] of readersToTry) {
      it.each(photoFailures)(`${readerName}: ${"%s"} leaves no secret in the log or the error`, async (_name, override) => {
        stubFetch(portalResponder({ pages: [rows], override }));
        expectClean(await asText(run));
      });

      it(`${readerName}: a rejected fetch that quotes every secret leaves no secret in the log or the error`, async () => {
        stubFetch(rejecting);
        expectClean(await asText(run));
      });
    }
  });
});
