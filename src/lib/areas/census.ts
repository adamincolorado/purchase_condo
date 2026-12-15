/**
 * US Census Bureau geocoder: which local government a coordinate falls in.
 *
 *   GET https://geocoding.geo.census.gov/geocoder/geographies/coordinates
 *       ?x=<lng>&y=<lat>&benchmark=Public_AR_Current&vintage=Current_Current&layers=all&format=json
 *
 * Expected body: `{ result: { geographies: { "<layer name>": [ { NAME, BASENAME,
 * GEOID, LSADC, FUNCSTAT, STATE, COUNTY, ... } ] } } }`. That shape comes from
 * documentation and memory and could not be checked against the live service
 * from the build environment, so parsing is defensive: layer names are
 * matched loosely (vintages prefix them, e.g. "2020 Census Blocks"), every
 * field is optional, and nothing here throws on an unexpected shape.
 */
import { fetchJson, HttpError } from "../util/async";
import type { AreaRef } from "../types";
import {
  baseName,
  countyDisplayName,
  descriptorFor,
  municipalArea,
  STATE_FIPS,
  unincorporatedArea,
  type Descriptor,
} from "./naming";

export const CENSUS_GEOCODER_URL = "https://geocoding.geo.census.gov/geocoder/geographies/coordinates";

export function censusUrl(lat: number, lng: number): string {
  const params = new URLSearchParams({
    x: lng.toFixed(6),
    y: lat.toFixed(6),
    benchmark: "Public_AR_Current",
    vintage: "Current_Current",
    layers: "all",
    format: "json",
  });
  return `${CENSUS_GEOCODER_URL}?${params.toString()}`;
}

type CensusRecord = Readonly<Record<string, unknown>>;

export interface CensusLayers {
  places: CensusRecord[];
  countySubdivisions: CensusRecord[];
  counties: CensusRecord[];
  states: CensusRecord[];
  tracts: CensusRecord[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** String field, accepting numbers too (codes are sometimes numeric in JSON). */
function field(record: CensusRecord, name: string): string | null {
  const value = record[name];
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

type LayerSlot = keyof CensusLayers;

/** "2020 Census Blocks" / "Incorporated Places" / "Counties" -> slot, matched loosely. */
function slotFor(layerName: string): LayerSlot | null {
  const n = layerName
    .toLowerCase()
    .replace(/\b\d{2,4}\b/g, " ")
    .replace(/[^a-z]+/g, " ")
    .trim();
  if (n.includes("designated place")) return null; // CDPs are not governments
  if (n.includes("incorporated place")) return "places";
  if (n.includes("county subdivision")) return "countySubdivisions";
  if (n.includes("census tract") || n === "tracts") return "tracts";
  if (n === "counties" || n === "county") return "counties";
  if (n === "states" || n === "state") return "states";
  return null;
}

/** The layers this module uses, or null when the body has no geographies at all. */
export function extractLayers(body: unknown): CensusLayers | null {
  if (!isRecord(body) || !isRecord(body.result) || !isRecord(body.result.geographies)) return null;
  const layers: CensusLayers = { places: [], countySubdivisions: [], counties: [], states: [], tracts: [] };
  for (const [name, value] of Object.entries(body.result.geographies)) {
    const slot = slotFor(name);
    if (!slot || !Array.isArray(value)) continue;
    for (const record of value) if (isRecord(record)) layers[slot].push(record);
  }
  return layers;
}

/** Functioning-government status codes; S = statistical, F = fictitious, I = inactive, N = nonfunctioning. */
const GOVERNMENT_FUNCSTAT = new Set(["A", "B", "C", "G"]);

type MunicipalDescriptor = Extract<Descriptor, { type: "municipal" }>;

function municipal(record: CensusRecord, isPlace: boolean): { base: string; descriptor: MunicipalDescriptor } | null {
  const name = field(record, "NAME");
  const basename = field(record, "BASENAME");
  let descriptor = descriptorFor(field(record, "LSADC"), name);
  if (!descriptor && isPlace && field(record, "FUNCSTAT") === "A" && basename && name?.startsWith(`${basename} `)) {
    // An active incorporated place with a less common form ("municipality",
    // "corporation", ...): still a real local government. Keep the Census
    // wording for display; "city" is the closest AreaKind.
    descriptor = { type: "municipal", kind: "city", word: name.slice(basename.length + 1).toLowerCase() };
  }
  if (!descriptor || descriptor.type !== "municipal") return null;
  const base = baseName(basename, name, descriptor);
  return base ? { base, descriptor } : null;
}

export type CensusResolution =
  | { ok: true; area: AreaRef; tractGeoid: string | null }
  | { ok: false; reason: string };

/**
 * Apply the naming rule: an incorporated place (city, village, town,
 * borough) if the point is in one; otherwise a county subdivision that is a
 * functioning government (e.g. an Ohio township); otherwise the
 * unincorporated part of the county. Census Designated Places are ignored.
 */
export function resolveFromLayers(layers: CensusLayers): CensusResolution {
  const county = layers.counties[0];
  if (!county) return { ok: false, reason: "the Census response had no county for the point" };

  const stateFips =
    field(county, "STATE") ??
    (layers.states[0] ? field(layers.states[0], "STATE") : null) ??
    (layers.countySubdivisions[0] ? field(layers.countySubdivisions[0], "STATE") : null);
  const state =
    (layers.states[0] ? field(layers.states[0], "STUSAB") : null) ??
    (stateFips ? STATE_FIPS[stateFips.padStart(2, "0")] ?? null : null);
  if (!state) return { ok: false, reason: "the Census response had no recognizable state" };

  const countyName = countyDisplayName(field(county, "NAME"), field(county, "BASENAME"));
  const countyBase = field(county, "BASENAME") ?? countyName?.replace(/\s+County$/i, "") ?? null;
  if (!countyName || !countyBase) return { ok: false, reason: "the Census response had an unnamed county" };

  const tract = layers.tracts[0] ? field(layers.tracts[0], "GEOID") : null;
  const tractGeoid = tract && /^\d{11}$/.test(tract) ? tract : null;

  for (const record of layers.places) {
    const funcstat = field(record, "FUNCSTAT");
    if (funcstat === "S") continue;
    const m = municipal(record, true);
    if (!m || m.descriptor.kind === "township") continue;
    return { ok: true, area: municipalArea(state, countyBase, countyName, m.base, m.descriptor), tractGeoid };
  }

  for (const record of layers.countySubdivisions) {
    const funcstat = field(record, "FUNCSTAT");
    if (!funcstat || !GOVERNMENT_FUNCSTAT.has(funcstat)) continue;
    const m = municipal(record, false);
    if (!m) continue;
    return { ok: true, area: municipalArea(state, countyBase, countyName, m.base, m.descriptor), tractGeoid };
  }

  return { ok: true, area: unincorporatedArea(state, countyBase, countyName), tractGeoid };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

export interface CensusFetchOptions {
  userAgent: string;
  timeoutMs: number;
  /** Extra attempts after the first, for transient failures only. */
  retries: number;
  retryDelayMs: number;
}

function isTransient(error: unknown): boolean {
  if (error instanceof HttpError) {
    // Non-JSON 200 bodies (maintenance pages) and 5xx / 429 are worth one more try; other 4xx are not.
    return error.status >= 500 || error.status === 429 || (error.status >= 200 && error.status < 300);
  }
  return true; // network errors and timeouts
}

export function describeCensusError(error: unknown): string {
  if (error instanceof HttpError) {
    return error.status >= 200 && error.status < 300 ? "the Census geocoder sent an unreadable response" : `the Census geocoder answered HTTP ${error.status}`;
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return "the Census geocoder timed out";
  }
  return "the Census geocoder could not be reached";
}

/** Look up one coordinate. Never throws: failures come back as `{ ok: false, reason }`. */
export async function lookupCensus(lat: number, lng: number, options: CensusFetchOptions): Promise<CensusResolution> {
  const url = censusUrl(lat, lng);
  let lastError: unknown;
  for (let attempt = 0; attempt <= options.retries; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, options.retryDelayMs));
    try {
      const body = await fetchJson<unknown>(url, {
        timeoutMs: options.timeoutMs,
        headers: { "User-Agent": options.userAgent, Accept: "application/json" },
      });
      const layers = extractLayers(body);
      if (!layers) return { ok: false, reason: "the Census geocoder sent an unexpected response" };
      return resolveFromLayers(layers);
    } catch (error) {
      lastError = error;
      if (!isTransient(error)) break;
    }
  }
  return { ok: false, reason: describeCensusError(lastError) };
}
