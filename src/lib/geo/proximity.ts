/** Turns nearest-line hits into the `roads` / `rail` shape of ListingGeo. */
import { FEET_PER_METER } from "../defaults";
import type { ListingGeo, NearbyFeature } from "../types";
import type { GridIndex, NearestHit } from "./grid-index";
import type { LineSet } from "./lines";

export type ProximityFeatures = Pick<ListingGeo, "roads" | "rail">;

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

export function toNearbyFeature(lines: LineSet, hit: NearestHit): NearbyFeature {
  const a = lines.attrs[hit.line];
  return {
    kind: a.kind,
    name: a.name,
    ref: a.ref,
    distanceFt: Math.round(hit.distanceM * FEET_PER_METER),
    nearestPoint: { lat: round6(hit.lat), lng: round6(hit.lng) },
    osmId: a.osmId,
    detail: a.detail,
  };
}

/** Nearest road of each class and nearest rail line within `radiusFt` of the point. */
export function nearestFeatures(
  index: GridIndex,
  lines: LineSet,
  lat: number,
  lng: number,
  radiusFt: number,
): ProximityFeatures {
  const hits = index.nearestByKind(lat, lng, radiusFt / FEET_PER_METER);
  const roads: ProximityFeatures["roads"] = {};
  for (const kind of ["motorway", "trunk", "primary", "secondary"] as const) {
    const hit = hits[kind];
    if (hit) roads[kind] = toNearbyFeature(lines, hit);
  }
  return { roads, rail: hits.rail ? toNearbyFeature(lines, hits.rail) : null };
}
