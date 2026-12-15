import { describe, expect, it } from "vitest";
import { closestOnSegmentToOrigin, EARTH_RADIUS_M, haversineMeters, isValidLatLng, LocalFrame } from "./geometry";
import { GridIndex } from "./grid-index";
import { LineSet } from "./lines";
import { mulberry32 } from "./test-helpers";

/**
 * Independent reference: sample the segment densely (vertices are joined
 * linearly in lat/lng, exactly as the map data defines them) and take the
 * smallest haversine distance. Shares no code with the engine's projection.
 */
function bruteForceDistanceM(lat: number, lng: number, a: [number, number], b: [number, number]): number {
  const samples = 20_000;
  let best = Infinity;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const d = haversineMeters(lat, lng, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
    if (d < best) best = d;
  }
  return best;
}

describe("haversineMeters", () => {
  it("matches the closed form for one degree of a great circle", () => {
    const oneDegree = (EARTH_RADIUS_M * Math.PI) / 180;
    expect(haversineMeters(41.7, -81.2, 42.7, -81.2)).toBeCloseTo(oneDegree, 6);
    expect(haversineMeters(0, 10, 0, 11)).toBeCloseTo(oneDegree, 6);
  });

  it("matches the spherical law of cosines for a mid-latitude pair", () => {
    const [lat1, lng1, lat2, lng2] = [41.7079, -81.199, 41.6611, -81.3397].map((d) => (d * Math.PI) / 180);
    const central = Math.acos(
      Math.sin(lat1) * Math.sin(lat2) + Math.cos(lat1) * Math.cos(lat2) * Math.cos(lng2 - lng1),
    );
    expect(haversineMeters(41.7079, -81.199, 41.6611, -81.3397)).toBeCloseTo(central * EARTH_RADIUS_M, 3);
  });

  it("is zero for identical points and symmetric", () => {
    expect(haversineMeters(41.7, -81.2, 41.7, -81.2)).toBe(0);
    expect(haversineMeters(41.7, -81.2, 41.8, -81.1)).toBeCloseTo(haversineMeters(41.8, -81.1, 41.7, -81.2), 9);
  });
});

describe("closestOnSegmentToOrigin", () => {
  it("projects onto the interior, clamps to the ends and handles zero-length segments", () => {
    expect(closestOnSegmentToOrigin(-5, 3, 5, 3)).toEqual({ t: 0.5, d2: 9 });
    expect(closestOnSegmentToOrigin(2, 0, 6, 0)).toEqual({ t: 0, d2: 4 });
    expect(closestOnSegmentToOrigin(-6, 0, -2, 0)).toEqual({ t: 1, d2: 4 });
    expect(closestOnSegmentToOrigin(3, 4, 3, 4)).toEqual({ t: 0, d2: 25 });
  });
});

describe("LocalFrame", () => {
  it("round-trips coordinates", () => {
    const f = new LocalFrame(41.7, -81.2);
    expect(f.lat(f.y(41.71))).toBeCloseTo(41.71, 12);
    expect(f.lng(f.x(-81.19))).toBeCloseTo(-81.19, 12);
  });

  it("agrees with haversine to 1e-4 within the search radius", () => {
    const f = new LocalFrame(41.7, -81.2);
    const lat = 41.7065;
    const lng = -81.1915;
    const planar = Math.hypot(f.x(lng), f.y(lat));
    const exact = haversineMeters(41.7, -81.2, lat, lng);
    expect(Math.abs(planar - exact) / exact).toBeLessThan(1e-4);
  });
});

describe("nearest-point distance vs. an independent great-circle computation", () => {
  it("is within 0.05% (+5 cm) for random segments up to ~1.2 km away", () => {
    const rand = mulberry32(20261215);
    let worst = 0;
    for (let i = 0; i < 200; i++) {
      const lat = 41.3 + rand() * 0.8;
      const lng = -81.8 + rand() * 1.2;
      // Segment endpoints anywhere within about +-0.012 deg (~1.3 km) of the point.
      const a: [number, number] = [lat + (rand() - 0.5) * 0.024, lng + (rand() - 0.5) * 0.03];
      const b: [number, number] = [lat + (rand() - 0.5) * 0.024, lng + (rand() - 0.5) * 0.03];
      const lines = LineSet.fromLines([
        { kind: "primary", name: null, ref: null, detail: null, osmId: null, coords: [{ lat: a[0], lng: a[1] }, { lat: b[0], lng: b[1] }] },
      ]);
      const hit = new GridIndex(lines).nearestByKind(lat, lng, 5_000).primary;
      expect(hit).toBeDefined();
      const reference = bruteForceDistanceM(lat, lng, a, b);
      const error = Math.abs(hit!.distanceM - reference);
      expect(error).toBeLessThanOrEqual(reference * 5e-4 + 0.05);
      // The reported nearest point really is at the reported distance.
      expect(haversineMeters(lat, lng, hit!.lat, hit!.lng)).toBeCloseTo(hit!.distanceM, 6);
      worst = Math.max(worst, error);
    }
    expect(worst).toBeLessThan(0.6);
  });
});

describe("isValidLatLng", () => {
  it("rejects non-finite and out-of-range values", () => {
    expect(isValidLatLng(41.7, -81.2)).toBe(true);
    expect(isValidLatLng(Number.NaN, -81.2)).toBe(false);
    expect(isValidLatLng(91, 0)).toBe(false);
    expect(isValidLatLng(0, 181)).toBe(false);
    expect(isValidLatLng(Infinity, 0)).toBe(false);
  });
});
