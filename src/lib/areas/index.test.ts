/**
 * resolveAreas with a mocked fetch. All Census responses here are SYNTHETIC
 * fixtures in the shape the geocoder is documented to return (the live
 * service could not be reached while this was written); GEOIDs and codes
 * follow the Census conventions but are not copied from real responses.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AreaPoint } from "../modules";
import { keys, setStoreForTests, Store } from "../store";
import { MemoryBackend } from "../store/memory";
import { resolveAreas, setCensusTimingForTests } from "./index";

type Rec = Record<string, string>;

function censusBody(layers: { places?: Rec[]; cousubs?: Rec[]; cdps?: Rec[]; county?: Rec | null; tract?: string; extra?: Record<string, unknown> }) {
  const county = layers.county === undefined ? { NAME: "Lake County", BASENAME: "Lake", GEOID: "39085", STATE: "39", COUNTY: "085", LSADC: "06", FUNCSTAT: "A" } : layers.county;
  return {
    result: {
      input: { location: { x: -81.2, y: 41.7 } },
      geographies: {
        States: [{ NAME: "Ohio", BASENAME: "Ohio", GEOID: "39", STATE: "39", STUSAB: "OH", FUNCSTAT: "A" }],
        Counties: county ? [county] : [],
        "County Subdivisions": layers.cousubs ?? [],
        "Incorporated Places": layers.places ?? [],
        "Census Designated Places": layers.cdps ?? [],
        "Census Tracts": [{ NAME: "Census Tract 2047", BASENAME: "2047", GEOID: layers.tract ?? "39085204700", STATE: "39", COUNTY: "085" }],
        "2020 Census Blocks": [{ GEOID: "390852047001000" }],
        ...layers.extra,
      },
    },
  };
}

const PAINESVILLE_CITY = { NAME: "Painesville city", BASENAME: "Painesville", GEOID: "3959234", LSADC: "25", FUNCSTAT: "A", STATE: "39" };
const FAIRPORT_HARBOR = { NAME: "Fairport Harbor village", BASENAME: "Fairport Harbor", GEOID: "3926264", LSADC: "47", FUNCSTAT: "A", STATE: "39" };
const PAINESVILLE_TWP = { NAME: "Painesville township", BASENAME: "Painesville", GEOID: "3908559248", LSADC: "44", FUNCSTAT: "A", STATE: "39", COUNTY: "085" };
const CONCORD_TWP = { NAME: "Concord township", BASENAME: "Concord", GEOID: "3908517680", LSADC: "44", FUNCSTAT: "A", STATE: "39", COUNTY: "085" };

function point(id: string, lat = 41.7245, lng = -81.2457, extra: Partial<AreaPoint> = {}): AreaPoint {
  return { id, lat, lng, city: "Painesville", state: "OH", zip: "44077", county: "Lake", ...extra };
}

let store: Store;
let fetchMock: ReturnType<typeof vi.fn>;

function respondWith(...bodies: unknown[]) {
  for (const body of bodies) {
    fetchMock.mockImplementationOnce(async () =>
      body instanceof Response ? body : new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
  }
}

beforeEach(() => {
  store = new Store(new MemoryBackend());
  setStoreForTests(store);
  fetchMock = vi.fn(async () => new Response("unexpected call", { status: 500 }));
  vi.stubGlobal("fetch", fetchMock);
  setCensusTimingForTests({ retryDelayMs: 1 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setStoreForTests(undefined);
  setCensusTimingForTests(undefined);
});

describe("resolveAreas: naming rule", () => {
  it("resolves an incorporated city", async () => {
    respondWith(censusBody({ places: [PAINESVILLE_CITY], cousubs: [{ ...PAINESVILLE_CITY, FUNCSTAT: "F", COUNTY: "085" }] }));
    const { results, warnings } = await resolveAreas([point("a")]);
    expect(warnings).toEqual([]);
    expect(results.a).toEqual({
      area: { key: "oh|lake|painesville-city", name: "Painesville (city)", kind: "city", county: "Lake County", state: "OH", source: "census" },
      tractGeoid: "39085204700",
    });
  });

  it("prefers the village over the township that contains it", async () => {
    respondWith(censusBody({ places: [FAIRPORT_HARBOR], cousubs: [PAINESVILLE_TWP] }));
    const { results } = await resolveAreas([point("a", 41.7503, -81.2737)]);
    expect(results.a.area).toMatchObject({ key: "oh|lake|fairport-harbor-village", name: "Fairport Harbor (village)", kind: "village" });
  });

  it("uses a functioning township when the point is in no incorporated place, ignoring CDPs", async () => {
    respondWith(
      censusBody({
        cousubs: [CONCORD_TWP],
        cdps: [{ NAME: "Concord CDP", BASENAME: "Concord", LSADC: "57", FUNCSTAT: "S" }],
        // A CDP that wrongly shows up under places must not win either.
        places: [{ NAME: "Concord CDP", BASENAME: "Concord", LSADC: "57", FUNCSTAT: "S" }],
      }),
    );
    const { results } = await resolveAreas([point("a", 41.67, -81.23)]);
    expect(results.a.area).toEqual({
      key: "oh|lake|concord-township",
      name: "Concord Township",
      kind: "township",
      county: "Lake County",
      state: "OH",
      source: "census",
    });
  });

  it("falls back to the unincorporated county when the subdivision is only statistical", async () => {
    respondWith(
      censusBody({
        county: { NAME: "Wake County", BASENAME: "Wake", STATE: "37", COUNTY: "183", LSADC: "06" },
        cousubs: [{ NAME: "Raleigh CCD", BASENAME: "Raleigh", LSADC: "22", FUNCSTAT: "S", STATE: "37" }],
        extra: { States: [{ NAME: "North Carolina", STATE: "37" }] },
      }),
    );
    const { results } = await resolveAreas([point("a", 35.9, -78.6, { city: "Raleigh", state: "NC" })]);
    expect(results.a.area).toEqual({
      key: "nc|wake|unincorporated",
      name: "Unincorporated Wake County",
      kind: "unincorporated",
      county: "Wake County",
      state: "NC",
      source: "census",
    });
  });

  it("matches layer names loosely and trusts NAME when LSADC disagrees", async () => {
    const body = censusBody({});
    const geo = body.result.geographies as Record<string, unknown>;
    delete geo["Incorporated Places"];
    delete geo["County Subdivisions"];
    geo["2024 Incorporated Places"] = [{ ...FAIRPORT_HARBOR, LSADC: "25" }];
    respondWith(body);
    const { results } = await resolveAreas([point("a")]);
    expect(results.a.area.name).toBe("Fairport Harbor (village)");
  });
});

describe("resolveAreas: failures fall back to the postal city", () => {
  const fallback = { key: "oh|painesville-postal", name: "Painesville, OH (postal city)", kind: "postal_city", county: "Lake County", state: "OH", source: "listing" };

  it("handles malformed responses without throwing", async () => {
    respondWith({ errors: ["Invalid coordinates"] }, "not an object", censusBody({ county: null }));
    const { results, warnings } = await resolveAreas([point("a", 41.1, -81.1), point("b", 41.2, -81.2), point("c", 41.3, -81.3)]);
    expect(results.a.area).toEqual(fallback);
    expect(results.b.area).toEqual(fallback);
    expect(results.c.area).toEqual(fallback);
    expect(results.a.tractGeoid).toBeNull();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/3 listings/);
    expect(warnings[0]).toMatch(/unexpected response \(2\)/);
    expect(warnings[0]).toMatch(/no county/);
  });

  it("retries an HTTP 5xx once, then falls back; fallbacks are not cached", async () => {
    fetchMock.mockImplementation(async () => new Response("<html>Service Unavailable</html>", { status: 503 }));
    const { results, warnings } = await resolveAreas([point("a")]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(results.a.area).toEqual(fallback);
    expect(warnings[0]).toMatch(/HTTP 503/);
    expect(await store.get(keys.area(41.7245, -81.2457))).toBeNull();
  });

  it("does not retry a 4xx", async () => {
    fetchMock.mockImplementation(async () => new Response("bad request", { status: 400 }));
    await resolveAreas([point("a")]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("times out, retries once and recovers when the retry succeeds", async () => {
    setCensusTimingForTests({ timeoutMs: 30, retryDelayMs: 1 });
    fetchMock.mockImplementationOnce(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true })),
    );
    respondWith(censusBody({ cousubs: [CONCORD_TWP] }));
    const { results, warnings } = await resolveAreas([point("a")]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warnings).toEqual([]);
    expect(results.a.area.key).toBe("oh|lake|concord-township");
  });

  it("reports a timeout when every attempt hangs", async () => {
    setCensusTimingForTests({ timeoutMs: 20, retryDelayMs: 1 });
    fetchMock.mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true })),
    );
    const { results, warnings } = await resolveAreas([point("a")]);
    expect(results.a.area.kind).toBe("postal_city");
    expect(warnings[0]).toMatch(/timed out/);
  });

  it("falls back for invalid coordinates without calling the geocoder", async () => {
    const { results, warnings } = await resolveAreas([point("bad", Number.NaN, -81.2)]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(results.bad.area.kind).toBe("postal_city");
    expect(warnings[0]).toMatch(/no valid coordinates/);
  });
});

describe("resolveAreas: the caller's deadline", () => {
  const hangUntilAborted = (_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));

  it("does not call the geocoder at all once the deadline has passed", async () => {
    const { results, warnings } = await resolveAreas([point("a"), point("b", 41.9, -81.0)], { deadlineAt: Date.now() - 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(results.a.area.kind).toBe("postal_city");
    expect(results.b.area.kind).toBe("postal_city");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/2 listings/);
    expect(warnings[0]).toMatch(/did not answer in time/);
  });

  it("gives up on a lookup that is still unanswered at the deadline, and answers with the postal city", async () => {
    fetchMock.mockImplementation(hangUntilAborted);
    const started = Date.now();
    const { results, warnings } = await resolveAreas([point("a")], { deadlineAt: started + 60 });
    // Far sooner than the geocoder's own 15-second timeout.
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(results.a.area).toMatchObject({ kind: "postal_city", key: "oh|painesville-postal" });
    expect(results.a.tractGeoid).toBeNull();
    expect(warnings[0]).toMatch(/did not answer in time/);
    expect(await store.get(keys.area(41.7245, -81.2457))).toBeNull();
  });

  it("keeps the answers that arrived before the deadline", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) =>
      String(url).includes("y=41.9")
        ? hangUntilAborted(url, init)
        : Promise.resolve(new Response(JSON.stringify(censusBody({ places: [PAINESVILLE_CITY] })), { status: 200, headers: { "Content-Type": "application/json" } })),
    );
    const { results, warnings } = await resolveAreas([point("quick"), point("slow", 41.9, -81.0)], { deadlineAt: Date.now() + 80 });
    expect(results.quick.area.key).toBe("oh|lake|painesville-city");
    expect(results.slow.area.kind).toBe("postal_city");
    expect(warnings[0]).toMatch(/1 listing /);
  });

  describe("an answer that arrives after the deadline", () => {
    /** A geocoder that answers only once the test lets it, with whatever `reply` builds. */
    function slowGeocoder(reply: () => Response) {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      fetchMock.mockImplementation(async () => {
        await gate;
        return reply();
      });
      return release;
    }
    const censusReply = () =>
      new Response(JSON.stringify(censusBody({ places: [PAINESVILLE_CITY] })), { status: 200, headers: { "Content-Type": "application/json" } });

    it("is kept for next time: the first call falls back, the second is served from the store", async () => {
      const release = slowGeocoder(censusReply);
      const first = await resolveAreas([point("a")], { deadlineAt: Date.now() + 40 });
      expect(first.results.a.area).toMatchObject({ kind: "postal_city" });
      expect(first.warnings[0]).toMatch(/did not answer in time/);
      expect(await store.get(keys.area(41.7245, -81.2457))).toBeNull();

      release();
      await vi.waitFor(async () =>
        expect(await store.get(keys.area(41.7245, -81.2457))).toMatchObject({
          v: 1,
          area: { key: "oh|lake|painesville-city", kind: "city" },
          tractGeoid: "39085204700",
        }),
      );

      fetchMock.mockClear();
      const second = await resolveAreas([point("again")]);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(second.results.again.area.key).toBe("oh|lake|painesville-city");
      expect(second.results.again.tractGeoid).toBe("39085204700");
      expect(second.warnings).toEqual([]);
    });

    it("is kept for every listing at the same spot", async () => {
      const release = slowGeocoder(censusReply);
      const first = await resolveAreas([point("a"), point("b")], { deadlineAt: Date.now() + 40 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(first.results.b.area.kind).toBe("postal_city");
      release();
      await vi.waitFor(async () => expect(await store.get(keys.area(41.7245, -81.2457))).not.toBeNull());
    });

    it("hands the wait for a late answer to the caller's after-response hook, so the platform keeps the function alive for it", async () => {
      const release = slowGeocoder(censusReply);
      const tasks: (() => Promise<unknown>)[] = [];
      const first = await resolveAreas([point("a")], { deadlineAt: Date.now() + 40, afterResponse: (task) => tasks.push(task) });
      expect(first.results.a.area.kind).toBe("postal_city");
      expect(tasks).toHaveLength(1);

      // The hook runs the task once the response is out; it settles when the late answer is stored.
      const finished = tasks[0]();
      release();
      await expect(finished).resolves.toBe(true);
      expect(await store.get(keys.area(41.7245, -81.2457))).toMatchObject({ area: { key: "oh|lake|painesville-city" } });
    });

    it("still answers, and still keeps the late answer, when the hook itself throws", async () => {
      const release = slowGeocoder(censusReply);
      const first = await resolveAreas([point("a")], {
        deadlineAt: Date.now() + 40,
        afterResponse: () => {
          throw new Error("called outside a request");
        },
      });
      expect(first.results.a.area.kind).toBe("postal_city");
      release();
      await vi.waitFor(async () => expect(await store.get(keys.area(41.7245, -81.2457))).not.toBeNull());
    });

    it("gives the hook nothing to do when every lookup answered in time", async () => {
      respondWith(censusBody({ places: [PAINESVILLE_CITY] }));
      const afterResponse = vi.fn();
      await resolveAreas([point("a")], { deadlineAt: Date.now() + 5_000, afterResponse });
      expect(afterResponse).not.toHaveBeenCalled();
    });

    it("gives the hook a task that never rejects, even when the late lookup throws", async () => {
      let fail!: () => void;
      const gate = new Promise<void>((resolve) => (fail = resolve));
      fetchMock.mockImplementation(async () => {
        await gate;
        throw new TypeError("fetch failed");
      });
      const tasks: (() => Promise<unknown>)[] = [];
      await resolveAreas([point("a")], { deadlineAt: Date.now() + 40, afterResponse: (task) => tasks.push(task) });
      const finished = tasks[0]();
      fail();
      await expect(finished).resolves.toBe(false);
      expect(await store.get(keys.area(41.7245, -81.2457))).toBeNull();
    });

    it("stores nothing when the late lookup failed", async () => {
      const release = slowGeocoder(() => new Response("server error", { status: 500 }));
      const first = await resolveAreas([point("a")], { deadlineAt: Date.now() + 40 });
      expect(first.results.a.area.kind).toBe("postal_city");
      release();
      // The failed lookup retries; wait until it has given up.
      await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await store.get(keys.area(41.7245, -81.2457))).toBeNull();
    });

    it("stores nothing when the late lookup threw", async () => {
      let fail!: () => void;
      const gate = new Promise<void>((resolve) => (fail = resolve));
      fetchMock.mockImplementation(async () => {
        await gate;
        throw new TypeError("fetch failed");
      });
      await resolveAreas([point("a")], { deadlineAt: Date.now() + 40 });
      fail();
      await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await store.get(keys.area(41.7245, -81.2457))).toBeNull();
    });
  });

  it("still serves cached municipalities after the deadline", async () => {
    respondWith(censusBody({ places: [PAINESVILLE_CITY] }));
    await resolveAreas([point("a")]);
    fetchMock.mockClear();
    const { results, warnings } = await resolveAreas([point("again")], { deadlineAt: Date.now() - 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(results.again.area.key).toBe("oh|lake|painesville-city");
    expect(warnings).toEqual([]);
  });

  it("behaves as before with a distant deadline or none", async () => {
    respondWith(censusBody({ places: [PAINESVILLE_CITY] }), censusBody({ cousubs: [CONCORD_TWP] }));
    const first = await resolveAreas([point("a")], { deadlineAt: Date.now() + 60_000 });
    const second = await resolveAreas([point("b", 41.65, -81.25)]);
    expect(first.results.a.area.key).toBe("oh|lake|painesville-city");
    expect(second.results.b.area.key).toBe("oh|lake|concord-township");
    expect(first.warnings).toEqual([]);
    expect(second.warnings).toEqual([]);
  });
});

describe("resolveAreas: cache and dedupe", () => {
  it("caches successes and serves repeats from the cache", async () => {
    respondWith(censusBody({ places: [PAINESVILLE_CITY] }));
    await resolveAreas([point("a")]);
    expect(await store.get(keys.area(41.7245, -81.2457))).toMatchObject({ v: 1, area: { key: "oh|lake|painesville-city" } });

    const second = await resolveAreas([point("b")]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.results.b.area.key).toBe("oh|lake|painesville-city");
  });

  it("looks up identical coordinates once and returns every id", async () => {
    respondWith(censusBody({ places: [PAINESVILLE_CITY] }), censusBody({ cousubs: [CONCORD_TWP] }));
    const { results } = await resolveAreas([point("unit-1"), point("unit-2"), point("elsewhere", 41.67, -81.23), point("unit-3")]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(Object.keys(results).sort()).toEqual(["elsewhere", "unit-1", "unit-2", "unit-3"]);
    expect(results["unit-3"].area.key).toBe(results["unit-1"].area.key);
  });

  it("sends the configured User-Agent and the documented query", async () => {
    vi.stubEnv("HTTP_USER_AGENT", "condo-scout-test/2.0");
    respondWith(censusBody({ places: [PAINESVILLE_CITY] }));
    await resolveAreas([point("a")]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(u.host).toBe("geocoding.geo.census.gov");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      x: "-81.245700",
      y: "41.724500",
      benchmark: "Public_AR_Current",
      vintage: "Current_Current",
      layers: "all",
      format: "json",
    });
    expect((init.headers as Record<string, string>)["User-Agent"]).toBe("condo-scout-test/2.0");
  });

  it("returns empty results for no points", async () => {
    expect(await resolveAreas([])).toEqual({ results: {}, warnings: [] });
  });
});
