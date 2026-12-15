/**
 * Uniform grid over the segments of a LineSet for fast "nearest line of each
 * kind within R" queries.
 *
 * Every segment (pair of consecutive vertices) is registered in each cell its
 * bounding box touches. A query visits the cells overlapping the bounding box
 * of its search circle, so a segment that comes within R of the point is
 * always seen. Cells are ~400 m, which keeps a 1 km query to about 36 cells
 * and a few hundred segment tests.
 */
import { LocalFrame, closestOnSegmentToOrigin, degreeSpan, haversineMeters, METERS_PER_DEG_LAT } from "./geometry";
import type { FeatureKind, LineSet } from "./lines";

export interface NearestHit {
  /** Index of the line in the LineSet. */
  line: number;
  distanceM: number;
  lat: number;
  lng: number;
}

export type NearestByKind = Partial<Record<FeatureKind, NearestHit>>;

const DEFAULT_CELL_M = 400;
/** Cell coordinates are offset into a non-negative range before packing into one number. */
const CELL_OFFSET = 1 << 20;
const CELL_STRIDE = 1 << 21;

export class GridIndex {
  private readonly lines: LineSet;
  private readonly cellLat: number;
  private readonly cellLng: number;
  private readonly cells = new Map<number, Uint32Array>();
  /** Line index of each vertex, so a segment id (its first vertex) maps back to its line. */
  private readonly lineOfVertex: Uint32Array;
  /** Per-segment "last query that saw it" stamps; avoids re-testing a segment found in several cells. */
  private readonly seen: Uint32Array;
  private stamp = 0;

  constructor(lines: LineSet, cellMeters = DEFAULT_CELL_M) {
    this.lines = lines;
    let latSum = 0;
    for (let i = 0; i < lines.lat.length; i++) latSum += lines.lat[i];
    const meanLat = lines.lat.length > 0 ? latSum / lines.lat.length : 0;
    const span = degreeSpan(meanLat, cellMeters);
    this.cellLat = cellMeters / METERS_PER_DEG_LAT;
    this.cellLng = span.dLng;

    this.lineOfVertex = new Uint32Array(lines.vertexCount);
    this.seen = new Uint32Array(lines.vertexCount);
    const building = new Map<number, number[]>();
    for (let line = 0; line < lines.count; line++) {
      const first = lines.start[line];
      const last = lines.start[line + 1] - 1;
      for (let v = first; v <= last; v++) this.lineOfVertex[v] = line;
      for (let v = first; v < last; v++) {
        const x0 = this.cellX(Math.min(lines.lng[v], lines.lng[v + 1]));
        const x1 = this.cellX(Math.max(lines.lng[v], lines.lng[v + 1]));
        const y0 = this.cellY(Math.min(lines.lat[v], lines.lat[v + 1]));
        const y1 = this.cellY(Math.max(lines.lat[v], lines.lat[v + 1]));
        for (let cy = y0; cy <= y1; cy++) {
          for (let cx = x0; cx <= x1; cx++) {
            const key = cellKey(cx, cy);
            const list = building.get(key);
            if (list) list.push(v);
            else building.set(key, [v]);
          }
        }
      }
    }
    for (const [key, list] of building) this.cells.set(key, Uint32Array.from(list));
  }

  get cellCount(): number {
    return this.cells.size;
  }

  /** Nearest line of each kind whose distance from the point is at most `radiusM`. */
  nearestByKind(lat: number, lng: number, radiusM: number): NearestByKind {
    const { lines } = this;
    const frame = new LocalFrame(lat, lng);
    const { dLat, dLng } = degreeSpan(lat, radiusM);
    const x0 = this.cellX(lng - dLng);
    const x1 = this.cellX(lng + dLng);
    const y0 = this.cellY(lat - dLat);
    const y1 = this.cellY(lat + dLat);

    this.stamp = this.stamp === 0xffffffff ? 1 : this.stamp + 1;
    if (this.stamp === 1) this.seen.fill(0);
    const stamp = this.stamp;

    const best = new Map<FeatureKind, { seg: number; t: number; d2: number }>();
    // Planar pre-filter: slightly generous so the haversine check below decides.
    const maxD2 = (radiusM * 1.01) ** 2;
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const segs = this.cells.get(cellKey(cx, cy));
        if (!segs) continue;
        for (let s = 0; s < segs.length; s++) {
          const v = segs[s];
          if (this.seen[v] === stamp) continue;
          this.seen[v] = stamp;
          const { t, d2 } = closestOnSegmentToOrigin(
            frame.x(lines.lng[v]),
            frame.y(lines.lat[v]),
            frame.x(lines.lng[v + 1]),
            frame.y(lines.lat[v + 1]),
          );
          if (d2 > maxD2) continue;
          const kind = lines.attrs[this.lineOfVertex[v]].kind;
          const current = best.get(kind);
          if (!current || d2 < current.d2) best.set(kind, { seg: v, t, d2 });
        }
      }
    }

    const out: NearestByKind = {};
    for (const [kind, hit] of best) {
      const v = hit.seg;
      // Interpolate in the planar frame (consistent with how t was found).
      const px = frame.x(lines.lng[v]) + hit.t * (frame.x(lines.lng[v + 1]) - frame.x(lines.lng[v]));
      const py = frame.y(lines.lat[v]) + hit.t * (frame.y(lines.lat[v + 1]) - frame.y(lines.lat[v]));
      const nLat = frame.lat(py);
      const nLng = frame.lng(px);
      const distanceM = haversineMeters(lat, lng, nLat, nLng);
      if (distanceM <= radiusM) out[kind] = { line: this.lineOfVertex[v], distanceM, lat: nLat, lng: nLng };
    }
    return out;
  }

  private cellX(lng: number): number {
    return Math.floor(lng / this.cellLng);
  }

  private cellY(lat: number): number {
    return Math.floor(lat / this.cellLat);
  }
}

function cellKey(cx: number, cy: number): number {
  return (cy + CELL_OFFSET) * CELL_STRIDE + (cx + CELL_OFFSET);
}
