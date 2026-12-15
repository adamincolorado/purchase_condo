/**
 * Tests against the real committed pack (data/geo/pack.json.gz): decoding,
 * the grid index against brute force, and real-world sanity checks on the
 * map around Painesville, OH.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { FEET_PER_METER, LIMITS } from "../defaults";
import { haversineMeters, LocalFrame } from "./geometry";
import { decodePack, isCoveredByPack, loadPackFile, PACK_RELATIVE_PATH, type BundledPack } from "./pack";
import { nearestFeatures } from "./proximity";
import { bruteForceNearestByKind, mulberry32 } from "./test-helpers";

const SEARCH_M = LIMITS.geoSearchRadiusFt / FEET_PER_METER;
let pack: BundledPack;

beforeAll(() => {
  pack = loadPackFile(join(process.cwd(), PACK_RELATIVE_PATH));
});

describe("committed pack", () => {
  it("has the expected metadata and content", () => {
    expect(pack.meta.center).toEqual({ lat: 41.7079, lng: -81.199 });
    expect(pack.meta.radiusMiles).toBeGreaterThanOrEqual(25);
    expect(pack.meta.dataDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(pack.meta.overtureRelease).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
    expect(pack.meta.attribution).toContain("OpenStreetMap contributors");
    expect(pack.meta.attribution).toContain("Overture Maps Foundation");
    const counts: Record<string, number> = {};
    for (const a of pack.lines.attrs) counts[a.kind] = (counts[a.kind] ?? 0) + 1;
    for (const kind of ["motorway", "trunk", "primary", "secondary", "rail"]) expect(counts[kind]).toBeGreaterThan(50);
  });

  it("covers a point only when its whole search circle is inside the pack", () => {
    const { center, radiusMiles } = pack.meta;
    const edgeM = radiusMiles * 1609.344;
    const north = (m: number) => center.lat + m / 111_195;
    expect(isCoveredByPack(pack, center.lat, center.lng, SEARCH_M)).toBe(true);
    expect(isCoveredByPack(pack, north(edgeM - SEARCH_M - 50), center.lng, SEARCH_M)).toBe(true);
    expect(isCoveredByPack(pack, north(edgeM - SEARCH_M + 50), center.lng, SEARCH_M)).toBe(false);
    expect(isCoveredByPack(pack, north(edgeM + 5_000), center.lng, SEARCH_M)).toBe(false);
  });
});

describe("grid index on the real pack", () => {
  it("matches brute force for 300 random covered points", () => {
    const rand = mulberry32(44077);
    const { center } = pack.meta;
    let checked = 0;
    let withFeatures = 0;
    while (checked < 300) {
      // Bias half the points onto the data (near a random vertex) so most queries find something.
      let lat: number;
      let lng: number;
      if (rand() < 0.5) {
        const v = Math.floor(rand() * pack.lines.vertexCount);
        lat = pack.lines.lat[v] + (rand() - 0.5) * 0.02;
        lng = pack.lines.lng[v] + (rand() - 0.5) * 0.026;
      } else {
        lat = center.lat + (rand() - 0.5) * 0.8;
        lng = center.lng + (rand() - 0.5) * 1.1;
      }
      if (!isCoveredByPack(pack, lat, lng, SEARCH_M)) continue;
      checked++;
      const fast = pack.index.nearestByKind(lat, lng, SEARCH_M);
      const slow = bruteForceNearestByKind(pack.lines, lat, lng, SEARCH_M);
      expect(Object.keys(fast).sort()).toEqual(Object.keys(slow).sort());
      for (const kind of Object.keys(slow) as (keyof typeof slow)[]) {
        expect(fast[kind]!.distanceM).toBeCloseTo(slow[kind]!.distanceM, 6);
      }
      if (Object.keys(slow).length > 0) withFeatures++;
    }
    expect(withFeatures).toBeGreaterThan(150);
  });

  it("answers hundreds of points quickly", () => {
    const rand = mulberry32(7);
    const t0 = performance.now();
    for (let i = 0; i < 500; i++) {
      nearestFeatures(pack.index, pack.lines, 41.6 + rand() * 0.2, -81.4 + rand() * 0.4, LIMITS.geoSearchRadiusFt);
    }
    // Generous bound for slow CI machines; locally this is a few milliseconds.
    expect(performance.now() - t0).toBeLessThan(1_000);
  });
});

describe("real-world sanity checks (Painesville / Mentor, OH)", () => {
  it("finds I-90 at a known perpendicular offset", () => {
    // A long, straight piece of I-90 near the pack center (not a ramp).
    const { lines } = pack;
    let chosen = -1;
    let chosenLen = 0;
    for (let i = 0; i < lines.count; i++) {
      const a = lines.attrs[i];
      if (a.kind !== "motorway" || !a.ref?.includes("I 90") || a.detail) continue;
      for (let v = lines.start[i]; v < lines.start[i + 1] - 1; v++) {
        const len = haversineMeters(lines.lat[v], lines.lng[v], lines.lat[v + 1], lines.lng[v + 1]);
        const mid = haversineMeters(pack.meta.center.lat, pack.meta.center.lng, lines.lat[v], lines.lng[v]);
        if (len > chosenLen && mid < 20_000) {
          chosen = v;
          chosenLen = len;
        }
      }
    }
    expect(chosenLen).toBeGreaterThan(500);

    const v = chosen;
    const midLat = (lines.lat[v] + lines.lat[v + 1]) / 2;
    const midLng = (lines.lng[v] + lines.lng[v + 1]) / 2;
    const frame = new LocalFrame(midLat, midLng);
    const dx = frame.x(lines.lng[v + 1]) - frame.x(lines.lng[v]);
    const dy = frame.y(lines.lat[v + 1]) - frame.y(lines.lat[v]);
    const norm = Math.hypot(dx, dy);
    const offsetM = 150;
    const offsetFt = offsetM * FEET_PER_METER;
    // I-90 is a divided highway: offset to both sides; on the outer side the
    // chosen carriageway is the nearest motorway at exactly the offset.
    const results = [1, -1].map((side) => {
      // (dy, -dx) is perpendicular to the segment direction (dx, dy).
      const lng = frame.lng((side * dy * offsetM) / norm);
      const lat = frame.lat((-side * dx * offsetM) / norm);
      return nearestFeatures(pack.index, pack.lines, lat, lng, LIMITS.geoSearchRadiusFt).roads.motorway;
    });
    const outer = results.reduce((a, b) => (Math.abs(a!.distanceFt - offsetFt) < Math.abs(b!.distanceFt - offsetFt) ? a : b));
    expect(outer).toBeDefined();
    expect(Math.abs(outer!.distanceFt - offsetFt)).toBeLessThanOrEqual(2);
    expect(outer!.ref).toContain("90");
    expect(outer!.osmId).toMatch(/^\d+$/);
    for (const r of results) expect(r!.distanceFt).toBeLessThanOrEqual(Math.round(offsetFt) + 1);
  });

  it("finds nothing well out in Lake Erie", () => {
    const lat = 41.95;
    const lng = -81.3;
    expect(isCoveredByPack(pack, lat, lng, SEARCH_M)).toBe(true);
    expect(nearestFeatures(pack.index, pack.lines, lat, lng, LIMITS.geoSearchRadiusFt)).toEqual({ roads: {}, rail: null });
  });

  it("has the east-west freight main lines through Painesville and Mentor", () => {
    for (const lng of [-81.245, -81.3]) {
      const found = new Set<string>();
      // 0.0005 deg (~55 m) steps: a line crossing the transect is always within ~28 m of a sample.
      for (let lat = 41.6; lat < 41.78; lat += 0.0005) {
        const rail = nearestFeatures(pack.index, pack.lines, lat, lng, LIMITS.geoSearchRadiusFt).rail;
        if (rail && rail.distanceFt < 150 && rail.detail?.startsWith("main line")) found.add(rail.detail);
      }
      const operators = [...found].join(" | ");
      expect(operators).toContain("Norfolk Southern");
      expect(operators).toContain("CSX");
    }
  });

  it("reports a primary road near downtown Painesville with its route ref", () => {
    const geo = nearestFeatures(pack.index, pack.lines, 41.7245, -81.2457, LIMITS.geoSearchRadiusFt);
    expect(geo.roads.primary).toBeDefined();
    expect(geo.roads.primary!.ref).toBe("US 20");
    expect(geo.roads.primary!.distanceFt).toBeLessThan(1_000);
  });
});

describe("decodePack validation", () => {
  const minimal = () => ({
    format: "condo-scout-geo-pack",
    version: 1,
    dataDate: "2026-01-01",
    center: { lat: 41, lng: -81 },
    radiusMiles: 5,
    attribution: "test",
    scale: 1_000_000,
    kinds: ["motorway", "trunk", "primary", "secondary", "rail"],
    strings: ["Synthetic Rd"],
    features: { kind: [2], name: [0], ref: [-1], detail: [-1], osmId: [0], coords: [[41_000_000, -81_000_000, 1000, 1000]] },
  });

  it("decodes delta-encoded coordinates (synthetic fixture)", () => {
    const decoded = decodePack(minimal());
    expect(decoded.lines.count).toBe(1);
    expect(decoded.lines.attrs[0]).toEqual({ kind: "primary", name: "Synthetic Rd", ref: null, detail: null, osmId: null });
    expect([...decoded.lines.lat]).toEqual([41, 41.001]);
    expect([...decoded.lines.lng]).toEqual([-81, -80.999]);
  });

  it("rejects malformed packs with a clear error", () => {
    expect(() => decodePack(null)).toThrow(/Invalid geo pack/);
    expect(() => decodePack({ ...minimal(), version: 2 })).toThrow(/unsupported version/);
    expect(() => decodePack({ ...minimal(), kinds: ["rail"] })).toThrow(/kinds/);
    const badRef = minimal();
    badRef.features.ref = [5];
    expect(() => decodePack(badRef)).toThrow(/out of range/);
    const badCoords = minimal();
    badCoords.features.coords = [[1, 2]];
    expect(() => decodePack(badCoords)).toThrow(/bad coords/);
  });
});

describe("data/geo/demo-candidates.json", () => {
  it("matches what the engine computes on the committed pack (rerun scripts/geo/demo_candidates.mjs after a rebuild)", () => {
    const file = JSON.parse(readFileSync(join(process.cwd(), "data/geo/demo-candidates.json"), "utf8")) as {
      overtureRelease: string;
      candidates: { lat: number; lng: number; category: string; roads: unknown; rail: unknown }[];
    };
    expect(file.overtureRelease).toBe(pack.meta.overtureRelease);
    expect(file.candidates.length).toBeGreaterThanOrEqual(40);
    for (const c of file.candidates) {
      expect(isCoveredByPack(pack, c.lat, c.lng, SEARCH_M)).toBe(true);
      const geo = nearestFeatures(pack.index, pack.lines, c.lat, c.lng, LIMITS.geoSearchRadiusFt);
      expect({ roads: c.roads, rail: c.rail }).toEqual(geo);
    }
  });
});
