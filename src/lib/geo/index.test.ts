/**
 * Source selection, caching and failure handling of checkProximity, with the
 * real bundled pack and a mocked fetch (no network).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "../defaults";
import { MemoryBackend } from "../store/memory";
import { keys, setStoreForTests, Store } from "../store";
import { getBundledPack, setBundledPackForTests } from "./bundled";
import { checkProximity, getGeoCoverage, setOverpassTimingForTests } from "./index";
import { jsonResponse, overpassFixtureFromLines } from "./test-helpers";

const CENTER = { id: "center", lat: 41.7245, lng: -81.2457 }; // downtown Painesville, inside the pack
const COLUMBUS = { id: "columbus", lat: 39.9612, lng: -82.9988 }; // far outside the pack

/** SYNTHETIC Overpass answer for points far from the pack: one primary road ~111 m north of COLUMBUS. */
const SYNTHETIC_COLUMBUS = {
  version: 0.6,
  osm3s: { timestamp_osm_base: "2026-12-01T00:00:00Z" },
  elements: [
    {
      type: "way",
      id: 42,
      tags: { highway: "primary", name: "Synthetic Street", ref: "US 40" },
      geometry: [
        { lat: 39.9622, lon: -83.01 },
        { lat: 39.9622, lon: -82.99 },
      ],
    },
  ],
};

let store: Store;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  store = new Store(new MemoryBackend());
  setStoreForTests(store);
  fetchMock = vi.fn(async () => jsonResponse(SYNTHETIC_COLUMBUS));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("OVERPASS_URLS", "https://a.example/api/interpreter,https://b.example/api/interpreter");
  setOverpassTimingForTests({ backoffMs: 1, requestTimeoutMs: 2_000 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setStoreForTests(undefined);
  setOverpassTimingForTests(undefined);
});

describe("checkProximity source selection", () => {
  it("auto: answers points inside the pack offline", async () => {
    vi.stubEnv("GEO_SOURCE", "auto");
    const { results, warnings } = await checkProximity([CENTER]);
    expect(warnings).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    const geo = results.center;
    expect(geo.source).toBe("bundled");
    expect(geo.listingId).toBe("center");
    expect(geo.location).toEqual({ lat: CENTER.lat, lng: CENTER.lng });
    expect(geo.searchRadiusFt).toBe(LIMITS.geoSearchRadiusFt);
    expect(geo.dataDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(geo.roads.primary?.ref).toBe("US 20");
    expect(geo.rail?.kind).toBe("rail");
    expect(Number.isInteger(geo.roads.primary!.distanceFt)).toBe(true);
  });

  it("auto: falls back to Overpass outside the pack", async () => {
    vi.stubEnv("GEO_SOURCE", "auto");
    const { results, warnings } = await checkProximity([CENTER, COLUMBUS]);
    expect(warnings).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    expect(decodeURIComponent(body)).toContain("39.961200,-82.998800");
    expect(decodeURIComponent(body)).not.toContain("41.724500");
    expect(results.center.source).toBe("bundled");
    expect(results.columbus).toMatchObject({ source: "overpass", dataDate: "2026-12-01", rail: null });
    expect(results.columbus.roads.primary).toMatchObject({ name: "Synthetic Street", ref: "US 40", osmId: "42" });
    expect(Math.abs(results.columbus.roads.primary!.distanceFt - 365)).toBeLessThanOrEqual(1);
  });

  it("bundled: never calls Overpass and warns once for all uncovered points", async () => {
    vi.stubEnv("GEO_SOURCE", "bundled");
    const far2 = { ...COLUMBUS, id: "columbus-2", lat: 39.97 };
    const { results, warnings } = await checkProximity([CENTER, COLUMBUS, far2]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(Object.keys(results)).toEqual(["center"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/2 listings/);
    expect(warnings[0]).toMatch(/GEO_SOURCE=bundled/);
  });

  it("overpass: skips the pack even inside its coverage, with the same answer", async () => {
    vi.stubEnv("GEO_SOURCE", "auto");
    const offline = (await checkProximity([CENTER])).results.center;

    vi.stubEnv("GEO_SOURCE", "overpass");
    const state = getBundledPack();
    if (!state.ok) throw new Error(state.error);
    // Fixture: the pack's own geometry around the point, served in the Overpass JSON shape.
    fetchMock.mockImplementation(async () => jsonResponse(overpassFixtureFromLines(state.pack.lines, [CENTER], 6_000)));
    const { results, warnings } = await checkProximity([CENTER]);
    expect(warnings).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const live = results.center;
    expect(live.source).toBe("overpass");
    for (const kind of ["motorway", "trunk", "primary", "secondary"] as const) {
      expect(live.roads[kind]?.distanceFt).toBe(offline.roads[kind]?.distanceFt);
    }
    expect(live.rail?.distanceFt).toBe(offline.rail?.distanceFt);
    expect(live.rail?.detail).toBe(offline.rail?.detail);
  });

  it("reports an unusable pack in bundled mode instead of guessing", async () => {
    vi.stubEnv("GEO_SOURCE", "bundled");
    setBundledPackForTests({ ok: false, error: "missing file" });
    try {
      const { results, warnings } = await checkProximity([CENTER]);
      expect(results).toEqual({});
      expect(warnings[0]).toMatch(/offline map data could not be loaded/);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      setBundledPackForTests(undefined);
    }
  });
});

describe("checkProximity Overpass cache and failures", () => {
  it("caches Overpass answers per coordinate", async () => {
    vi.stubEnv("GEO_SOURCE", "auto");
    await checkProximity([COLUMBUS]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await store.get(keys.geo(COLUMBUS.lat, COLUMBUS.lng))).toMatchObject({ v: 1, searchRadiusFt: LIMITS.geoSearchRadiusFt });

    const again = await checkProximity([{ ...COLUMBUS, id: "other-listing" }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(again.results["other-listing"]).toMatchObject({ listingId: "other-listing", source: "overpass" });
    expect(again.results["other-listing"].roads.primary?.ref).toBe("US 40");
  });

  it("ignores cache entries searched with a smaller radius", async () => {
    vi.stubEnv("GEO_SOURCE", "overpass");
    await store.set(keys.geo(COLUMBUS.lat, COLUMBUS.lng), {
      v: 1,
      roads: {},
      rail: null,
      searchRadiusFt: 500,
      dataDate: null,
      checkedAt: "2026-01-01T00:00:00.000Z",
    });
    const { results } = await checkProximity([COLUMBUS]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results.columbus.roads.primary).toBeDefined();
  });

  it("drops cached features beyond today's radius when the entry was searched farther out", async () => {
    vi.stubEnv("GEO_SOURCE", "overpass");
    const far = { kind: "rail", name: null, ref: null, distanceFt: LIMITS.geoSearchRadiusFt + 500, nearestPoint: { lat: 39.97, lng: -83 }, osmId: null, detail: null };
    const near = { ...far, kind: "primary", distanceFt: 120 };
    await store.set(keys.geo(COLUMBUS.lat, COLUMBUS.lng), {
      v: 1,
      roads: { primary: near, motorway: { ...far, kind: "motorway" } },
      rail: far,
      searchRadiusFt: LIMITS.geoSearchRadiusFt + 1_000,
      dataDate: "2026-11-01",
      checkedAt: "2026-11-02T00:00:00.000Z",
    });
    const { results } = await checkProximity([COLUMBUS]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(results.columbus.roads).toEqual({ primary: near });
    expect(results.columbus.rail).toBeNull();
  });

  it("leaves points out and warns once when no mirror answers; failures are not cached", async () => {
    vi.stubEnv("GEO_SOURCE", "auto");
    fetchMock.mockImplementation(async () => new Response("<html>busy</html>", { status: 504 }));
    const points = [COLUMBUS, { ...COLUMBUS, id: "b", lat: 39.97 }, { ...COLUMBUS, id: "c", lat: 39.98 }];
    const { results, warnings } = await checkProximity([CENTER, ...points]);
    expect(Object.keys(results)).toEqual(["center"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/3 listings/);
    expect(warnings[0]).toMatch(/HTTP 504/);
    // 2 mirrors x 2 rounds, all three points in one batch.
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(await store.get(keys.geo(COLUMBUS.lat, COLUMBUS.lng))).toBeNull();
  });

  it("answers duplicate coordinates once and returns every id", async () => {
    vi.stubEnv("GEO_SOURCE", "overpass");
    const { results } = await checkProximity([COLUMBUS, { ...COLUMBUS, id: "same-building" }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = decodeURIComponent(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.match(/around:/g)).toHaveLength(2); // one road + one rail filter
    expect(results["same-building"].roads).toEqual(results.columbus.roads);
  });

  it("warns about invalid coordinates and handles an empty request", async () => {
    const { results, warnings } = await checkProximity([{ id: "bad", lat: Number.NaN, lng: 0 }]);
    expect(results).toEqual({});
    expect(warnings[0]).toMatch(/invalid coordinates/);
    expect(await checkProximity([])).toEqual({ results: {}, warnings: [] });
  });
});

describe("getGeoCoverage", () => {
  it("describes the pack and whether Overpass may be used", () => {
    vi.stubEnv("GEO_SOURCE", "auto");
    const auto = getGeoCoverage();
    expect(auto.overpassEnabled).toBe(true);
    expect(auto.bundled).toMatchObject({ center: { lat: 41.7079, lng: -81.199 } });
    expect(auto.bundled!.radiusMiles).toBeGreaterThan(24);
    expect(auto.bundled!.attribution).toMatch(/OpenStreetMap contributors/);

    vi.stubEnv("GEO_SOURCE", "bundled");
    expect(getGeoCoverage().overpassEnabled).toBe(false);
    vi.stubEnv("GEO_SOURCE", "overpass");
    expect(getGeoCoverage()).toEqual({ bundled: null, overpassEnabled: true });
  });
});
