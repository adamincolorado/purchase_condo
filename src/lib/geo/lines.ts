/**
 * Compact in-memory store of classified polylines (roads and rail), shared by
 * the bundled pack and by Overpass responses so both go through the same
 * nearest-feature code.
 *
 * Vertices of all lines live in two flat Float64Arrays; line `i` owns the
 * vertices `start[i] .. start[i + 1] - 1`. That keeps tens of thousands of
 * lines cheap to hold and fast to scan.
 *
 * Also loaded by scripts/geo/probe.mjs via Node type stripping (see geometry.ts).
 */
import type { LatLng, RoadClass } from "../types";

export type FeatureKind = RoadClass | "rail";

/** Fixed order; the pack stores kinds as indexes into this list. */
export const FEATURE_KINDS: readonly FeatureKind[] = ["motorway", "trunk", "primary", "secondary", "rail"];

export interface LineAttributes {
  kind: FeatureKind;
  name: string | null;
  ref: string | null;
  detail: string | null;
  osmId: string | null;
}

export interface LineInput extends LineAttributes {
  coords: readonly LatLng[];
}

export class LineSet {
  readonly attrs: readonly LineAttributes[];
  readonly start: Uint32Array;
  readonly lat: Float64Array;
  readonly lng: Float64Array;

  constructor(attrs: readonly LineAttributes[], start: Uint32Array, lat: Float64Array, lng: Float64Array) {
    if (start.length !== attrs.length + 1) throw new Error("LineSet: start offsets do not match line count");
    if (lat.length !== lng.length || start[start.length - 1] !== lat.length) {
      throw new Error("LineSet: vertex arrays are inconsistent");
    }
    for (let i = 0; i < attrs.length; i++) {
      if (start[i + 1] - start[i] < 2) throw new Error(`LineSet: line ${i} has fewer than 2 vertices`);
    }
    this.attrs = attrs;
    this.start = start;
    this.lat = lat;
    this.lng = lng;
  }

  get count(): number {
    return this.attrs.length;
  }

  get vertexCount(): number {
    return this.lat.length;
  }

  /** Lines with fewer than two vertices are skipped (they have no segment). */
  static fromLines(lines: readonly LineInput[]): LineSet {
    const usable = lines.filter((l) => l.coords.length >= 2);
    const total = usable.reduce((n, l) => n + l.coords.length, 0);
    const start = new Uint32Array(usable.length + 1);
    const lat = new Float64Array(total);
    const lng = new Float64Array(total);
    let v = 0;
    usable.forEach((line, i) => {
      start[i] = v;
      for (const c of line.coords) {
        lat[v] = c.lat;
        lng[v] = c.lng;
        v++;
      }
    });
    start[usable.length] = v;
    const attrs = usable.map(({ kind, name, ref, detail, osmId }) => ({ kind, name, ref, detail, osmId }));
    return new LineSet(attrs, start, lat, lng);
  }
}
