/**
 * Live fallback: OpenStreetMap roads and rail around a batch of points from
 * the public Overpass API.
 *
 * Overpass is a shared, volunteer-run service with tight per-IP limits, so the
 * client is deliberately conservative: nearby points share one query, mirrors
 * are rotated on 429 / 5xx / timeouts / HTML "server busy" pages, an HTTP 200
 * whose JSON carries a runtime-error `remark` (truncated result) counts as a
 * failure, and every attempt is bounded by a caller-supplied deadline.
 */
import { fetchWithTimeout } from "../util/async";
import type { LatLng } from "../types";
import { haversineMeters } from "./geometry";
import type { LineInput } from "./lines";
import { classifyOsmWay, type OsmTags } from "./osm-tags";

export class OverpassError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = "OverpassError";
    this.retryable = retryable;
  }
}

export interface OverpassResult {
  lines: LineInput[];
  /** Date of the OSM data the server answered from (ISO date), when reported. */
  dataDate: string | null;
}

// ---------------------------------------------------------------------------
// Query building and batching
// ---------------------------------------------------------------------------

const ROAD_FILTER = '["highway"~"^(motorway|trunk|primary|secondary)(_link)?$"]';
const RAIL_FILTER = '["railway"~"^(rail|light_rail)$"]';

function coord(n: number): string {
  // 6 decimals = ~0.1 m; keeps the query short and stable for identical points.
  return n.toFixed(6);
}

/** One `around` pair (road + rail) per point; `out tags geom` returns full way geometry. */
export function buildOverpassQuery(points: readonly LatLng[], radiusM: number, serverTimeoutS: number): string {
  const r = Math.ceil(radiusM);
  const statements = points.flatMap((p) => {
    const around = `(around:${r},${coord(p.lat)},${coord(p.lng)})`;
    return [`  way${ROAD_FILTER}${around};`, `  way${RAIL_FILTER}${around};`];
  });
  return `[out:json][timeout:${Math.max(1, Math.round(serverTimeoutS))}];\n(\n${statements.join("\n")}\n);\nout tags geom;`;
}

/**
 * Greedy spatial batching: each batch holds up to `maxPerBatch` points that
 * all lie within `maxSpanM` of the batch's first point, so one query fetches
 * one compact neighbourhood.
 */
export function batchPoints<T extends LatLng>(points: readonly T[], maxPerBatch: number, maxSpanM: number): T[][] {
  const remaining = [...points].sort((a, b) => a.lat - b.lat || a.lng - b.lng);
  const batches: T[][] = [];
  while (remaining.length > 0) {
    const seed = remaining.shift() as T;
    const batch = [seed];
    const near = remaining
      .map((p, i) => ({ i, d: haversineMeters(seed.lat, seed.lng, p.lat, p.lng) }))
      .filter((x) => x.d <= maxSpanM)
      .sort((a, b) => a.d - b.d)
      .slice(0, maxPerBatch - 1);
    for (const { i } of near) batch.push(remaining[i]);
    const taken = new Set(near.map((x) => x.i));
    for (let i = remaining.length - 1; i >= 0; i--) if (taken.has(i)) remaining.splice(i, 1);
    batches.push(batch);
  }
  return batches;
}

// ---------------------------------------------------------------------------
// Response parsing
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringTags(value: unknown): OsmTags {
  if (!isRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) if (typeof v === "string") out[k] = v;
  return out;
}

/**
 * Parse an Overpass JSON body into classified lines. Throws a retryable
 * OverpassError when the server reports a runtime error (its result is then
 * incomplete) or the body is not an Overpass result at all.
 */
export function parseOverpassJson(body: unknown): OverpassResult {
  if (!isRecord(body) || !Array.isArray(body.elements)) {
    throw new OverpassError("Overpass returned an unexpected response", true);
  }
  if (typeof body.remark === "string" && /error/i.test(body.remark)) {
    throw new OverpassError(`Overpass reported: ${body.remark.slice(0, 200)}`, true);
  }

  const lines: LineInput[] = [];
  const seen = new Set<string>();
  for (const el of body.elements) {
    if (!isRecord(el) || el.type !== "way" || !Array.isArray(el.geometry)) continue;
    const osmId = typeof el.id === "number" || typeof el.id === "string" ? String(el.id) : null;
    if (osmId) {
      if (seen.has(osmId)) continue;
      seen.add(osmId);
    }
    const attrs = classifyOsmWay(stringTags(el.tags), osmId);
    if (!attrs) continue;
    // Geometry entries can be null for nodes Overpass could not place; split there.
    let run: LatLng[] = [];
    const flush = () => {
      if (run.length >= 2) lines.push({ ...attrs, coords: run });
      run = [];
    };
    for (const g of el.geometry) {
      if (isRecord(g) && typeof g.lat === "number" && typeof g.lon === "number" && Number.isFinite(g.lat) && Number.isFinite(g.lon)) {
        run.push({ lat: g.lat, lng: g.lon });
      } else {
        flush();
      }
    }
    flush();
  }

  const osm3s = isRecord(body.osm3s) ? body.osm3s : null;
  const base = osm3s && typeof osm3s.timestamp_osm_base === "string" ? osm3s.timestamp_osm_base : null;
  const dataDate = base && /^\d{4}-\d{2}-\d{2}/.test(base) ? base.slice(0, 10) : null;
  return { lines, dataDate };
}

// ---------------------------------------------------------------------------
// HTTP with mirror rotation
// ---------------------------------------------------------------------------

export interface OverpassClientOptions {
  urls: readonly string[];
  userAgent: string;
  /** Epoch ms after which no new attempt is started. */
  deadline: number;
  /** Upper bound for one HTTP attempt (also capped by the deadline). */
  requestTimeoutMs: number;
  /** Pause before retrying the mirror list again; doubles each round. */
  backoffMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Shared between the batches of one request so a failing mirror is skipped by later batches. */
export class MirrorRotation {
  private current = 0;
  private readonly size: number;

  constructor(size: number) {
    this.size = size;
  }

  get index(): number {
    return this.current;
  }

  advanceFrom(index: number): void {
    // Only move on if nobody else already did.
    if (this.current === index) this.current = (index + 1) % this.size;
  }
}

/** Attempts shorter than this are not worth starting. */
const MIN_ATTEMPT_MS = 3_000;

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function describeError(error: unknown): string {
  if (error instanceof OverpassError) return error.message;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "timed out";
  return error instanceof Error ? error.message : "request failed";
}

async function attemptOnce(url: string, query: string, userAgent: string, timeoutMs: number): Promise<OverpassResult> {
  let response: Response;
  try {
    response = await fetchWithTimeout(url, {
      method: "POST",
      timeoutMs,
      headers: {
        "User-Agent": userAgent,
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      },
      body: new URLSearchParams({ data: query }).toString(),
    });
  } catch (error) {
    throw new OverpassError(`${hostOf(url)}: ${describeError(error)}`, true);
  }
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw new OverpassError(`${hostOf(url)}: ${describeError(error)}`, true);
  }
  if (!response.ok) {
    // 400 means the query itself is wrong: another mirror will not help.
    const retryable = response.status !== 400;
    throw new OverpassError(`${hostOf(url)}: HTTP ${response.status}`, retryable);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // Overloaded servers answer 200 with an HTML "too busy" page.
    throw new OverpassError(`${hostOf(url)}: non-JSON response (server busy?)`, true);
  }
  try {
    return parseOverpassJson(json);
  } catch (error) {
    throw new OverpassError(`${hostOf(url)}: ${describeError(error)}`, error instanceof OverpassError ? error.retryable : true);
  }
}

/** Run one query, rotating mirrors with backoff until it succeeds or the deadline passes. */
export async function runOverpassQuery(
  query: string,
  options: OverpassClientOptions,
  rotation: MirrorRotation = new MirrorRotation(options.urls.length),
): Promise<OverpassResult> {
  const { urls } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (urls.length === 0) throw new OverpassError("no Overpass servers are configured", false);

  const errors: string[] = [];
  const maxAttempts = urls.length * 2;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0 && attempt % urls.length === 0) {
      // Every mirror failed once: back off before the next round.
      const pause = options.backoffMs * 2 ** (attempt / urls.length - 1);
      if (options.deadline - now() < pause + MIN_ATTEMPT_MS) break;
      await sleep(pause);
    }
    const remaining = options.deadline - now();
    if (remaining < MIN_ATTEMPT_MS) break;
    const index = rotation.index;
    try {
      return await attemptOnce(urls[index], query, options.userAgent, Math.min(options.requestTimeoutMs, remaining));
    } catch (error) {
      const err = error instanceof OverpassError ? error : new OverpassError(describeError(error), true);
      errors.push(err.message);
      if (!err.retryable) throw err;
      rotation.advanceFrom(index);
    }
  }
  const detail = errors.length > 0 ? errors.slice(-3).join("; ") : "out of time before a request could be made";
  throw new OverpassError(`no Overpass server answered (${detail})`, true);
}
