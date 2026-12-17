import { connection } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadRealtorLists } from "@/lib/listings/realtor-list";
import { parsePortalLink, type PortalLink } from "@/lib/listings/realtor-list/link";
import { pickPhotoAddress, sizedPickPhotoAddress } from "@/lib/listings/realtor-list/photo-address";
import { forgetPickPhotosForTests } from "@/lib/listings/realtor-list/photos";
import {
  isPhotos,
  isPhotoSets,
  media,
  NOW,
  portalResponder,
  portalRow,
  signedLink,
  spyOnConsole,
  stubFetch,
  TEST_EMAIL,
  TEST_LINK,
  TEST_SESSION,
  TEST_TOKEN,
  type PortalOptions,
  type StubCall,
} from "@/lib/listings/realtor-list/test-fixtures";
import { setStoreForTests, Store } from "@/lib/store";
import { MemoryBackend } from "@/lib/store/memory";
import { clearAppEnv } from "@/lib/testing/factories";
import * as routeModule from "./route";
import { GET } from "./route";

// Outside a request Next refuses `connection()`; the other route tests mock it the same way.
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: vi.fn(async () => {}) }));

const link = parsePortalLink(TEST_LINK) as PortalLink;
const MINUTE = 60_000;
const ID = "NOWTEST~1001";
const ID_SOLD = "NOWTEST~1004";

let options: PortalOptions;
let calls: StubCall[];
let logs: ReturnType<typeof spyOnConsole>;
/** Minutes after NOW at which the portal's links stop working; null: the links do not say. */
let linksExpireIn: number | null;

const expiry = () => (linksExpireIn === null ? null : NOW.getTime() + linksExpireIn * MINUTE);
const small = (key: string) => signedLink(`m/${key}.jpg`, expiry());
const full = (key: string) => signedLink(`l/${key}.jpg`, expiry());

function setPortal() {
  options = {
    pages: [[portalRow(ID, {}, [media(1, { key: "k1", medium: small("k1") }), media(2, { medium: small("#1") })]), portalRow(ID_SOLD, { StandardStatus: "Closed", MlsStatus: "Closed" })]],
    photoSets: { [ID]: [media(1, { key: "k1", medium: small("k1") }), media(2, { medium: small("#1") })] },
    photosById: { [ID]: [media(1, { key: "k1", medium: small("k1"), large: full("k1") }), media(2, { medium: small("#1"), large: full("#1") })] },
  };
}

/** A GET for the address of a photo of the first property of the list. */
function get(key: string, size?: "thumb" | "large", property = ID, list = link.key): Promise<Response> {
  const address = pickPhotoAddress({ list, property, photo: key });
  return GET(new Request(`http://localhost${size ? sizedPickPhotoAddress(address, size) : address}`));
}
const getRaw = (query: string) => GET(new Request(`http://localhost/api/realtor-photo${query}`));

const portalCalls = () => calls.filter((call) => call.url.host === "services.onehome.com");

beforeEach(async () => {
  forgetPickPhotosForTests();
  setStoreForTests(new Store(new MemoryBackend()));
  clearAppEnv();
  // A key makes the realtor's own source the provider: not demo mode.
  vi.stubEnv("RAPIDAPI_KEY", "test-key");
  vi.stubEnv("REALTOR_LIST_URLS", TEST_LINK);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  logs = spyOnConsole();
  linksExpireIn = 30;
  setPortal();
  ({ calls } = stubFetch((call) => portalResponder(options)(call)));
  await loadRealtorLists({ demo: false, now: NOW });
  calls.length = 0;
  vi.mocked(connection).mockReset();
});

afterEach(() => {
  forgetPickPhotosForTests();
  setStoreForTests(undefined);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GET /api/realtor-photo: a photo that exists", () => {
  it("redirects with 302 to the small link by default", async () => {
    const response = await get("k1");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(small("k1"));
    expect(await response.text()).toBe("");
  });

  it("redirects to the small link for s=thumb and to the full-size link for s=large", async () => {
    expect((await get("k1", "thumb")).headers.get("location")).toBe(small("k1"));
    expect((await get("k1", "large")).headers.get("location")).toBe(full("k1"));
  });

  it("treats a size it does not know as thumb", async () => {
    const response = await getRaw(`?l=${link.key}&p=${ID}&m=k1&s=huge`);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(small("k1"));
  });

  it("finds a photo named by its place, whose # is written as %23", async () => {
    const response = await get("#1", "large");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(full("#1"));
    const raw = await getRaw(`?l=${link.key}&p=${ID}&m=%231&s=thumb`);
    expect(raw.headers.get("location")).toBe(small("#1"));
  });

  it("ignores parameters it does not know", async () => {
    const response = await getRaw(`?x=1&l=${link.key}&p=${ID}&m=k1&utm=2`);
    expect(response.status).toBe(302);
  });

  it("tells browsers to keep the redirect privately for 10 minutes at most", async () => {
    const response = await get("k1");
    expect(response.headers.get("cache-control")).toBe("private, max-age=600");
  });

  it.each([
    [10, 300],
    [8, 240],
    [2, 60],
    [20, 600],
    [null, 600],
  ])("for links that work another %s minutes asks browsers to keep the redirect %s seconds", async (life, seconds) => {
    linksExpireIn = life;
    setPortal();
    const response = await get("k1");
    expect(response.headers.get("cache-control")).toBe(`private, max-age=${seconds}`);
  });

  it("never lets a shared cache keep the redirect", async () => {
    for (const size of [undefined, "thumb", "large"] as const) {
      const control = (await get("k1", size)).headers.get("cache-control") ?? "";
      expect(control).not.toMatch(/public|s-maxage/);
      expect(control).toMatch(/^private, max-age=\d+$|^no-store$/);
      const seconds = Number(/max-age=(\d+)/.exec(control)?.[1] ?? 0);
      expect(seconds).toBeLessThanOrEqual(600);
    }
  });

  it("answers no-store when the remembered link is about to stop working", async () => {
    await get("k1");
    // Under a second of the remembered link's time is left.
    vi.setSystemTime(NOW.getTime() + 25 * MINUTE - 500);
    const response = await get("k1");
    expect(response.status).toBe(302);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("sends Referrer-Policy: no-referrer", async () => {
    expect((await get("k1")).headers.get("referrer-policy")).toBe("no-referrer");
    expect((await get("k1", "large")).headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("makes one portal read for several photos, and none while the link is remembered", async () => {
    await get("k1");
    await get("#1");
    await get("k1", "thumb");
    expect(portalCalls().filter(isPhotoSets)).toHaveLength(1);
    expect(portalCalls().filter(isPhotos)).toHaveLength(0);
    expect(calls.every((call) => call.url.host === "services.onehome.com")).toBe(true);
  });

  it("does not put the link's token or session in the answer or the log", async () => {
    const response = await get("k1", "large");
    const everything = `${[...response.headers.entries()].join("\n")}\n${logs.text()}`;
    for (const secret of [TEST_TOKEN, TEST_SESSION, TEST_EMAIL]) expect(everything).not.toContain(secret);
  });
});

describe("GET /api/realtor-photo: a photo that does not exist", () => {
  async function expectNotFound(response: Response) {
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, max-age=120");
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).toBe("");
  }

  it.each([
    ["no parameters", ""],
    ["no list", `?p=${ID}&m=k1`],
    ["no property", `?l=${link.key}&m=k1`],
    ["no photo", `?l=${link.key}&p=${ID}`],
    ["a list that is not 16 hex digits", `?l=0123456789abcde&p=${ID}&m=k1`],
    ["a list in capitals", `?l=${link.key.toUpperCase()}&p=${ID}&m=k1`],
    ["a list that is too long", `?l=${link.key}0&p=${ID}&m=k1`],
    ["a list with a non-hex letter", `?l=zzzzzzzzzzzzzzzz&p=${ID}&m=k1`],
    ["a property id with a space", `?l=${link.key}&p=NOWTEST%201001&m=k1`],
    ["a property id with a slash", `?l=${link.key}&p=NOWTEST%2F1001&m=k1`],
    ["an empty property id", `?l=${link.key}&p=&m=k1`],
    ["a property id of 121 characters", `?l=${link.key}&p=${"a".repeat(121)}&m=k1`],
    ["a photo key with a space", `?l=${link.key}&p=${ID}&m=k%201`],
    ["a photo key that starts with #", `?l=${link.key}&p=${ID}&m=%23abc`],
    ["a photo key of 81 characters", `?l=${link.key}&p=${ID}&m=${"a".repeat(81)}`],
    ["an empty photo key", `?l=${link.key}&p=${ID}&m=`],
  ])("answers 404 for %s, without asking the portal", async (_name, query) => {
    await expectNotFound(await getRaw(query));
    expect(calls).toHaveLength(0);
  });

  it.each(["thumb", "large"] as const)("redirects an address made under another list key when the property is on the configured list (%s)", async (size) => {
    const response = await get("k1", size, ID, "ffffffffffffffff");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(size === "thumb" ? small("k1") : full("k1"));
    expect(response.headers.get("cache-control")).toMatch(/^private, max-age=/);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it.each(["thumb", "large"] as const)("answers 404 for a list this app does not know and a property that is on no list, without asking the portal (%s)", async (size) => {
    await expectNotFound(await get("k1", size, "NOWTEST~9999", "ffffffffffffffff"));
    expect(calls).toHaveLength(0);
  });

  it.each(["constructor", "toString"])("answers 404, not 500, for the property id %s (thumb and large)", async (property) => {
    for (const size of ["thumb", "large"] as const) {
      await expectNotFound(await getRaw(`?l=${link.key}&p=${property}&m=k1&s=${size}`));
    }
    // Remembered photos of the list do not change that.
    expect((await get("k1", "thumb")).status).toBe(302);
    for (const size of ["thumb", "large"] as const) {
      await expectNotFound(await getRaw(`?l=${link.key}&p=${property}&m=k1&s=${size}`));
    }
  });

  it.each(["thumb", "large"] as const)("answers 404 for a photo key the property does not have (%s)", async (size) => {
    await expectNotFound(await get("nope", size));
  });

  it.each(["thumb", "large"] as const)("answers 404 for a property that is not on the list (%s)", async (size) => {
    await expectNotFound(await get("k1", size, "NOWTEST~9999"));
  });

  it("answers 404 for a property the list has but no longer shows as for sale, and asks the portal nothing about it", async () => {
    await expectNotFound(await get("k1", "large", ID_SOLD));
    expect(calls).toHaveLength(0);
  });

  it("answers 404 when the portal cannot be read", async () => {
    options.failPhotoSets = true;
    await expectNotFound(await get("k1", "thumb"));
    options.failPhotos = true;
    await expectNotFound(await get("k1", "large"));
  });

  it("answers 404 for a stored list that is gone", async () => {
    setStoreForTests(new Store(new MemoryBackend()));
    await expectNotFound(await get("k1"));
    expect(calls).toHaveLength(0);
  });

  it("answers 404 when no list is configured", async () => {
    vi.stubEnv("REALTOR_LIST_URLS", "");
    await expectNotFound(await get("k1"));
    expect(calls).toHaveLength(0);
  });
});

describe("GET /api/realtor-photo: demo mode", () => {
  async function expectDemoNotFound() {
    for (const size of [undefined, "thumb", "large"] as const) {
      const response = await get("k1", size);
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("private, max-age=120");
      expect(response.headers.get("location")).toBeNull();
    }
    expect(calls).toHaveLength(0);
  }

  it("answers 404 for every photo, even a valid one, and never contacts the portal, when there is no RapidAPI key", async () => {
    vi.stubEnv("RAPIDAPI_KEY", "");
    await expectDemoNotFound();
  });

  it("answers 404 when the sample provider is chosen, whatever else is set", async () => {
    vi.stubEnv("LISTINGS_PROVIDER", "sample");
    await expectDemoNotFound();
  });

  it("answers again once the key is there", async () => {
    vi.stubEnv("RAPIDAPI_KEY", "");
    expect((await get("k1")).status).toBe(404);
    vi.stubEnv("RAPIDAPI_KEY", "test-key");
    expect((await get("k1")).status).toBe(302);
  });
});

describe("GET /api/realtor-photo: the route itself", () => {
  it("waits for connection() before anything else, for every kind of answer", async () => {
    const order: string[] = [];
    vi.mocked(connection).mockImplementation(async () => {
      order.push("connection");
    });
    stubFetch((call) => {
      order.push("portal");
      return portalResponder(options)(call);
    });
    await get("k1");
    expect(order[0]).toBe("connection");
    expect(order).toContain("portal");
    expect(connection).toHaveBeenCalledTimes(1);

    order.length = 0;
    await getRaw("?nonsense=1");
    expect(order).toEqual(["connection"]);
    vi.stubEnv("RAPIDAPI_KEY", "");
    await get("k1");
    expect(order).toEqual(["connection", "connection"]);
  });

  it("answers a request that is not a photo address with 404 rather than an error", async () => {
    const response = await GET(new Request("http://localhost/api/realtor-photo?l=%E0%A4%A&p=%&m=%"));
    expect(response.status).toBe(404);
  });

  it("takes only GET, and allows enough time for a sign-in and a read", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["GET", "maxDuration"]);
    expect(routeModule.maxDuration).toBeGreaterThanOrEqual(30);
  });
});
