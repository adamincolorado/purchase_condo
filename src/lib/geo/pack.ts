/**
 * The bundled road/rail data pack (`data/geo/pack.json.gz`, built by
 * `scripts/geo/build_pack.py` from Overture Maps / OpenStreetMap).
 *
 * File format (gzipped JSON, version 1):
 *   { format: "condo-scout-geo-pack", version: 1, dataDate, overtureRelease,
 *     osmSnapshot, center, radiusMiles, attribution, scale: 1e6,
 *     kinds: [...FEATURE_KINDS], strings: [...],
 *     features: { kind: int[], name: int[], ref: int[], detail: int[],
 *                 osmId: int[], coords: int[][] } }
 * `name` / `ref` / `detail` index into `strings` (-1 = none), `osmId` 0 = none.
 * Each `coords` entry is [lat0, lng0, dLat1, dLng1, ...] in 1/scale degrees,
 * delta-encoded from the previous vertex.
 *
 * Also loaded by scripts/geo/probe.mjs via Node type stripping (see geometry.ts).
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { METERS_PER_MILE } from "../defaults";
import { haversineMeters } from "./geometry";
import { GridIndex } from "./grid-index";
import { FEATURE_KINDS, LineSet, type LineAttributes } from "./lines";

/** Where the pack lives, relative to the project root. */
export const PACK_RELATIVE_PATH = "data/geo/pack.json.gz";

export interface PackMeta {
  /** Date of the OpenStreetMap snapshot the data comes from (ISO date). */
  dataDate: string | null;
  overtureRelease: string | null;
  osmSnapshot: string | null;
  builtAt: string | null;
  center: { lat: number; lng: number };
  radiusMiles: number;
  attribution: string;
}

export interface BundledPack {
  meta: PackMeta;
  lines: LineSet;
  index: GridIndex;
}

const FORMAT = "condo-scout-geo-pack";
const VERSION = 1;

function fail(message: string): never {
  throw new Error(`Invalid geo pack: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberArray(value: unknown, name: string, length?: number): number[] {
  if (!Array.isArray(value) || value.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
    fail(`${name} must be an array of numbers`);
  }
  if (length !== undefined && value.length !== length) fail(`${name} has ${value.length} entries, expected ${length}`);
  return value as number[];
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Validate and decode a parsed pack. Throws with a clear message on any mismatch. */
export function decodePack(raw: unknown): BundledPack {
  if (!isRecord(raw) || raw.format !== FORMAT) fail("unknown format");
  if (raw.version !== VERSION) fail(`unsupported version ${String(raw.version)}`);
  const scale = raw.scale;
  if (typeof scale !== "number" || !(scale > 0)) fail("bad scale");
  if (!Array.isArray(raw.kinds) || raw.kinds.join(",") !== FEATURE_KINDS.join(",")) fail("kinds do not match");
  const strings = raw.strings;
  if (!Array.isArray(strings) || strings.some((s) => typeof s !== "string")) fail("strings must be strings");
  const center = raw.center;
  if (!isRecord(center) || typeof center.lat !== "number" || typeof center.lng !== "number") fail("bad center");
  if (typeof raw.radiusMiles !== "number" || !(raw.radiusMiles > 0)) fail("bad radiusMiles");
  const features = raw.features;
  if (!isRecord(features)) fail("missing features");

  const kind = numberArray(features.kind, "features.kind");
  const n = kind.length;
  const name = numberArray(features.name, "features.name", n);
  const ref = numberArray(features.ref, "features.ref", n);
  const detail = numberArray(features.detail, "features.detail", n);
  const osmId = numberArray(features.osmId, "features.osmId", n);
  const coords = features.coords;
  if (!Array.isArray(coords) || coords.length !== n) fail("features.coords length mismatch");

  const str = (i: number): string | null => {
    if (i === -1) return null;
    const s = (strings as string[])[i];
    if (s === undefined) fail(`string index ${i} out of range`);
    return s;
  };

  const attrs: LineAttributes[] = new Array(n);
  const start = new Uint32Array(n + 1);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const c = coords[i];
    if (!Array.isArray(c) || c.length < 4 || c.length % 2 !== 0) fail(`feature ${i} has bad coords`);
    start[i] = total;
    total += c.length / 2;
    const k = FEATURE_KINDS[kind[i]];
    if (!k) fail(`feature ${i} has unknown kind ${kind[i]}`);
    attrs[i] = {
      kind: k,
      name: str(name[i]),
      ref: str(ref[i]),
      detail: str(detail[i]),
      osmId: osmId[i] > 0 ? String(osmId[i]) : null,
    };
  }
  start[n] = total;

  const lat = new Float64Array(total);
  const lng = new Float64Array(total);
  let v = 0;
  for (let i = 0; i < n; i++) {
    const c = coords[i] as unknown[];
    let qLat = 0;
    let qLng = 0;
    for (let j = 0; j < c.length; j += 2) {
      const a = c[j];
      const b = c[j + 1];
      if (typeof a !== "number" || typeof b !== "number") fail(`feature ${i} has non-numeric coords`);
      qLat = j === 0 ? a : qLat + a;
      qLng = j === 0 ? b : qLng + b;
      lat[v] = qLat / scale;
      lng[v] = qLng / scale;
      v++;
    }
  }

  const lines = new LineSet(attrs, start, lat, lng);
  const meta: PackMeta = {
    dataDate: stringOrNull(raw.dataDate),
    overtureRelease: stringOrNull(raw.overtureRelease),
    osmSnapshot: stringOrNull(raw.osmSnapshot),
    builtAt: stringOrNull(raw.builtAt),
    center: { lat: center.lat as number, lng: center.lng as number },
    radiusMiles: raw.radiusMiles as number,
    attribution: stringOrNull(raw.attribution) ?? "© OpenStreetMap contributors (ODbL)",
  };
  return { meta, lines, index: new GridIndex(lines) };
}

/** Read, gunzip, parse and index a pack file. Synchronous: done once per process. */
export function loadPackFile(path: string): BundledPack {
  const json = gunzipSync(readFileSync(path)).toString("utf8");
  return decodePack(JSON.parse(json));
}

/** True when the whole search circle around the point lies inside the pack's coverage circle. */
export function isCoveredByPack(pack: BundledPack, lat: number, lng: number, searchRadiusM: number): boolean {
  const { center, radiusMiles } = pack.meta;
  return haversineMeters(center.lat, center.lng, lat, lng) + searchRadiusM <= radiusMiles * METERS_PER_MILE;
}
