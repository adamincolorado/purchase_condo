/**
 * Small spherical-earth geometry helpers for road/rail proximity.
 *
 * Model: a sphere with the IUGG mean radius. At Ohio's latitude the WGS84
 * ellipsoid's local radii differ from it by at most ~0.3 %, i.e. under 2 ft at
 * 500 ft and about 6 ft at 2,000 ft, well inside the precision of the map data.
 *
 * Nearest-point searches run in a local equirectangular frame centred on the
 * query point. Within the ~1 km search radius the frame's scale error is
 * about 1e-4 (cos(lat) changes very little over 1 km), so the nearest point it
 * picks is the true nearest point to well under a metre; the reported distance
 * is then measured with the haversine formula.
 *
 * Like the rest of the bundled-pack engine, this file is also loaded by
 * `scripts/geo/probe.mjs` through Node's built-in type stripping: use only
 * relative imports and no TypeScript-only runtime syntax (enums, namespaces,
 * constructor parameter properties).
 */

export const EARTH_RADIUS_M = 6_371_008.8;
const DEG = Math.PI / 180;
/** Metres per degree of latitude on the sphere. */
export const METERS_PER_DEG_LAT = EARTH_RADIUS_M * DEG;

/** Great-circle distance in metres (haversine). */
export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const p1 = lat1 * DEG;
  const p2 = lat2 * DEG;
  const dp = p2 - p1;
  const dl = (lng2 - lng1) * DEG;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Local planar frame (metres east / north of an origin). Valid for a few km. */
export class LocalFrame {
  // Plain fields, not constructor parameter properties: Node's type stripping
  // (used by the probe script) cannot handle the latter.
  readonly originLat: number;
  readonly originLng: number;
  readonly kx: number;
  readonly ky = METERS_PER_DEG_LAT;

  constructor(originLat: number, originLng: number) {
    this.originLat = originLat;
    this.originLng = originLng;
    this.kx = METERS_PER_DEG_LAT * Math.cos(originLat * DEG);
  }

  x(lng: number): number {
    return (lng - this.originLng) * this.kx;
  }

  y(lat: number): number {
    return (lat - this.originLat) * this.ky;
  }

  lng(x: number): number {
    return this.originLng + x / this.kx;
  }

  lat(y: number): number {
    return this.originLat + y / this.ky;
  }
}

/**
 * Closest point to the origin (0, 0) on segment A-B, in planar coordinates.
 * Returns the parameter `t` in [0, 1] along A-B and the squared distance.
 */
export function closestOnSegmentToOrigin(
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { t: number; d2: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : -(ax * dx + ay * dy) / len2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const px = ax + t * dx;
  const py = ay + t * dy;
  return { t, d2: px * px + py * py };
}

/** Degrees of latitude / longitude spanned by `meters` around `lat`. */
export function degreeSpan(lat: number, meters: number): { dLat: number; dLng: number } {
  const dLat = meters / METERS_PER_DEG_LAT;
  // Guard against the poles; nothing here comes close, but never divide by ~0.
  const cos = Math.max(0.01, Math.cos(Math.min(89.9, Math.abs(lat) + dLat) * DEG));
  return { dLat, dLng: dLat / cos };
}

export function isValidLatLng(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}
