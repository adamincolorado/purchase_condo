/** Shared helpers for the geo tests. Not imported by application code. */
import { closestOnSegmentToOrigin, haversineMeters, LocalFrame } from "./geometry";
import type { NearestByKind } from "./grid-index";
import type { FeatureKind, LineSet } from "./lines";

/** Small deterministic PRNG so "random" test points are reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Reference for the grid index: test every segment of every line, no spatial pruning. */
export function bruteForceNearestByKind(lines: LineSet, lat: number, lng: number, radiusM: number): NearestByKind {
  const frame = new LocalFrame(lat, lng);
  const best = new Map<FeatureKind, { line: number; v: number; t: number; d2: number }>();
  for (let line = 0; line < lines.count; line++) {
    const kind = lines.attrs[line].kind;
    for (let v = lines.start[line]; v < lines.start[line + 1] - 1; v++) {
      const { t, d2 } = closestOnSegmentToOrigin(
        frame.x(lines.lng[v]),
        frame.y(lines.lat[v]),
        frame.x(lines.lng[v + 1]),
        frame.y(lines.lat[v + 1]),
      );
      const current = best.get(kind);
      if (!current || d2 < current.d2) best.set(kind, { line, v, t, d2 });
    }
  }
  const out: NearestByKind = {};
  for (const [kind, hit] of best) {
    const nLat = lines.lat[hit.v] + hit.t * (lines.lat[hit.v + 1] - lines.lat[hit.v]);
    const nLng = lines.lng[hit.v] + hit.t * (lines.lng[hit.v + 1] - lines.lng[hit.v]);
    const distanceM = haversineMeters(lat, lng, nLat, nLng);
    if (distanceM <= radiusM) out[kind] = { line: hit.line, distanceM, lat: nLat, lng: nLng };
  }
  return out;
}

/**
 * Builds a response in the Overpass JSON shape (`out tags geom`) from lines of
 * the bundled pack around the given points: real geometry, with OSM-style tags
 * reconstructed from the pack's attributes. Element ids are sequential test
 * ids because one OSM way can appear as several pack pieces.
 */
export function overpassFixtureFromLines(
  lines: LineSet,
  points: readonly { lat: number; lng: number }[],
  withinM: number,
): Record<string, unknown> {
  const elements: Record<string, unknown>[] = [];
  for (let line = 0; line < lines.count; line++) {
    let near = false;
    for (let v = lines.start[line]; v < lines.start[line + 1] && !near; v++) {
      near = points.some((p) => haversineMeters(p.lat, p.lng, lines.lat[v], lines.lng[v]) <= withinM);
    }
    if (!near) continue;
    const a = lines.attrs[line];
    const tags: Record<string, string> = {};
    if (a.kind === "rail") {
      tags.railway = a.detail?.startsWith("light rail") ? "light_rail" : "rail";
      if (a.detail?.startsWith("main line")) tags.usage = "main";
      const operator = a.detail?.split(", ").slice(1).join(", ");
      if (operator) tags.operator = operator;
    } else {
      tags.highway = a.detail?.includes("ramp") ? `${a.kind}_link` : a.kind;
      if (a.ref) tags.ref = a.ref.replace(/; /g, ";");
    }
    if (a.name) tags.name = a.name;
    const geometry = [];
    for (let v = lines.start[line]; v < lines.start[line + 1]; v++) geometry.push({ lat: lines.lat[v], lon: lines.lng[v] });
    elements.push({ type: "way", id: 900_000_000 + line, tags, geometry });
  }
  return {
    version: 0.6,
    generator: "Overpass API (test fixture)",
    osm3s: { timestamp_osm_base: "2026-12-14T10:15:02Z", copyright: "The data included in this document is from www.openstreetmap.org. The data is made available under ODbL." },
    elements,
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** A fetch that never answers until its abort signal fires (simulates a hung server). */
export function hangingFetch(_url: string | URL | Request, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) return;
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}
