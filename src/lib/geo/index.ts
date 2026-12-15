/**
 * Road / rail proximity (GeoModule).
 *
 * For every point: the nearest motorway, trunk, primary and secondary road
 * and the nearest in-service rail line within LIMITS.geoSearchRadiusFt. The
 * user's buffers are applied later by src/lib/pipeline/filters.ts.
 *
 * Sources, chosen per point by GEO_SOURCE:
 *   bundled   the offline pack only; points it does not fully cover stay unanswered
 *   overpass  the live Overpass API only (results cached per coordinate)
 *   auto      the pack when it covers the point's whole search circle, else Overpass
 *
 * Server-only.
 */
import { getConfig } from "../config";
import { FEET_PER_METER, LIMITS, METERS_PER_MILE } from "../defaults";
import type { GeoCoverage, GeoPoint, GeoModule, ProximityResult, Unsigned } from "../modules";
import { getStore, keys, TTL } from "../store";
import type { LatLng, ListingGeo, NearbyFeature } from "../types";
import { errorMessage, mapLimit } from "../util/async";
import { getBundledPack } from "./bundled";
import { isValidLatLng } from "./geometry";
import { GridIndex } from "./grid-index";
import { LineSet } from "./lines";
import { isCoveredByPack } from "./pack";
import {
  batchPoints,
  buildOverpassQuery,
  MirrorRotation,
  runOverpassQuery,
  type OverpassClientOptions,
} from "./overpass";
import { nearestFeatures, type ProximityFeatures } from "./proximity";

const OVERPASS_DEFAULTS = {
  /** Overpass work for one request stops starting new attempts after this (route limit is 120 s). */
  budgetMs: 60_000,
  requestTimeoutMs: 30_000,
  /** Server-side [timeout:]; below the client timeout so the server gives up first. */
  serverTimeoutS: 25,
  backoffMs: 2_000,
};
let overpassTiming = { ...OVERPASS_DEFAULTS };

/** Test hook: shorten Overpass timings (pass undefined to restore the defaults). */
export function setOverpassTimingForTests(timing: Partial<typeof OVERPASS_DEFAULTS> | undefined): void {
  overpassTiming = { ...OVERPASS_DEFAULTS, ...timing };
}

/** Public Overpass instances allow about two concurrent queries per client. */
const OVERPASS_CONCURRENCY = 2;
const OVERPASS_BATCH_SIZE = 20;
/** Points in one batch lie within this distance of the batch's first point. */
const OVERPASS_BATCH_SPAN_M = 5_000;
const CACHE_TTL_SECONDS = 90 * TTL.day;

/** What is stored per coordinate for Overpass answers. */
interface CachedGeo {
  v: 1;
  roads: ListingGeo["roads"];
  rail: ListingGeo["rail"];
  searchRadiusFt: number;
  dataDate: string | null;
  checkedAt: string;
}

function isCachedGeo(value: unknown, searchRadiusFt: number): value is CachedGeo {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<CachedGeo>;
  return (
    v.v === 1 &&
    typeof v.roads === "object" &&
    v.roads !== null &&
    (v.rail === null || typeof v.rail === "object") &&
    typeof v.searchRadiusFt === "number" &&
    // An entry searched with a smaller radius could miss features we now report.
    v.searchRadiusFt >= searchRadiusFt &&
    typeof v.checkedAt === "string"
  );
}

/** A cache entry may have been searched farther out than today's radius: drop what lies beyond it. */
function trimToRadius(features: ProximityFeatures, radiusFt: number): ProximityFeatures {
  const roads: ProximityFeatures["roads"] = {};
  for (const [kind, f] of Object.entries(features.roads) as [keyof ProximityFeatures["roads"], NearbyFeature][]) {
    if (f.distanceFt <= radiusFt) roads[kind] = f;
  }
  return { roads, rail: features.rail && features.rail.distanceFt <= radiusFt ? features.rail : null };
}

interface Answer extends ProximityFeatures {
  source: ListingGeo["source"];
  dataDate: string | null;
  checkedAt: string;
}

/** One distinct coordinate and every point id that sits on it (many listings share a building). */
interface Site extends LatLng {
  key: string;
  ids: string[];
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function groupSites(points: readonly GeoPoint[]): { sites: Site[]; invalid: string[] } {
  const byKey = new Map<string, Site>();
  const invalid: string[] = [];
  for (const p of points) {
    if (!isValidLatLng(p.lat, p.lng)) {
      invalid.push(p.id);
      continue;
    }
    const key = `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
    const site = byKey.get(key);
    if (site) site.ids.push(p.id);
    else byKey.set(key, { key, lat: p.lat, lng: p.lng, ids: [p.id] });
  }
  return { sites: [...byKey.values()], invalid };
}

/** Answer sites from Overpass (cache first). Failed sites are simply absent from `answers`. */
async function answerFromOverpass(
  sites: readonly Site[],
  searchRadiusFt: number,
): Promise<{ answers: Map<string, Answer>; failures: { count: number; reasons: string[] } }> {
  const config = getConfig();
  const store = getStore();
  const answers = new Map<string, Answer>();
  const failures = { count: 0, reasons: [] as string[] };

  const cached = await store.getMany<unknown>(sites.map((s) => keys.geo(s.lat, s.lng)));
  const misses: Site[] = [];
  sites.forEach((site, i) => {
    const hit = cached[i];
    if (isCachedGeo(hit, searchRadiusFt)) {
      const { roads, rail } = trimToRadius(hit, searchRadiusFt);
      answers.set(site.key, { roads, rail, source: "overpass", dataDate: hit.dataDate, checkedAt: hit.checkedAt });
    } else {
      misses.push(site);
    }
  });
  if (misses.length === 0) return { answers, failures };

  const options: OverpassClientOptions = {
    urls: config.overpassUrls,
    userAgent: config.userAgent,
    deadline: Date.now() + overpassTiming.budgetMs,
    requestTimeoutMs: overpassTiming.requestTimeoutMs,
    backoffMs: overpassTiming.backoffMs,
  };
  const rotation = new MirrorRotation(Math.max(1, config.overpassUrls.length));
  const radiusM = searchRadiusFt / FEET_PER_METER;
  const toCache: { site: Site; value: CachedGeo }[] = [];

  await mapLimit(batchPoints(misses, OVERPASS_BATCH_SIZE, OVERPASS_BATCH_SPAN_M), OVERPASS_CONCURRENCY, async (batch) => {
    try {
      // +5 m so ways right at the edge are returned despite rounding in the query.
      const query = buildOverpassQuery(batch, radiusM + 5, overpassTiming.serverTimeoutS);
      const result = await runOverpassQuery(query, options, rotation);
      const lines = LineSet.fromLines(result.lines);
      const index = new GridIndex(lines);
      const checkedAt = new Date().toISOString();
      for (const site of batch) {
        const features = nearestFeatures(index, lines, site.lat, site.lng, searchRadiusFt);
        answers.set(site.key, { ...features, source: "overpass", dataDate: result.dataDate, checkedAt });
        toCache.push({
          site,
          value: { v: 1, ...features, searchRadiusFt, dataDate: result.dataDate, checkedAt },
        });
      }
    } catch (error) {
      failures.count += batch.length;
      const reason = errorMessage(error);
      if (!failures.reasons.includes(reason)) failures.reasons.push(reason);
    }
  });

  await Promise.all(toCache.map(({ site, value }) => store.set(keys.geo(site.lat, site.lng), value, CACHE_TTL_SECONDS)));
  return { answers, failures };
}

export async function checkProximity(points: GeoPoint[]): Promise<ProximityResult> {
  const config = getConfig();
  const searchRadiusFt = LIMITS.geoSearchRadiusFt;
  const searchRadiusM = searchRadiusFt / FEET_PER_METER;
  const results: Record<string, Unsigned<ListingGeo>> = {};
  const warnings: string[] = [];

  const { sites, invalid } = groupSites(points);
  if (invalid.length > 0) {
    warnings.push(`${plural(invalid.length, "listing")} could not be checked for nearby highways and rail lines: missing or invalid coordinates.`);
  }

  const answers = new Map<string, Answer>();
  let needLive: Site[] = sites;

  if (config.geoSource !== "overpass" && sites.length > 0) {
    const state = getBundledPack();
    if (state.ok) {
      const { pack } = state;
      const checkedAt = new Date().toISOString();
      needLive = [];
      for (const site of sites) {
        if (isCoveredByPack(pack, site.lat, site.lng, searchRadiusM)) {
          const features = nearestFeatures(pack.index, pack.lines, site.lat, site.lng, searchRadiusFt);
          answers.set(site.key, { ...features, source: "bundled", dataDate: pack.meta.dataDate, checkedAt });
        } else {
          needLive.push(site);
        }
      }
    }
    if (config.geoSource === "bundled" && needLive.length > 0) {
      const count = needLive.reduce((n, s) => n + s.ids.length, 0);
      const why = state.ok
        ? `they are outside the offline map area (${coverageText(state.pack.meta.center, state.pack.meta.radiusMiles, searchRadiusM)})`
        : "the offline map data could not be loaded";
      warnings.push(
        `Highway and rail distances were not checked for ${plural(count, "listing")}: ${why}, and live map lookups are turned off (GEO_SOURCE=bundled).`,
      );
      needLive = [];
    }
  }

  if (needLive.length > 0) {
    const { answers: live, failures } = await answerFromOverpass(needLive, searchRadiusFt);
    for (const [key, answer] of live) answers.set(key, answer);
    if (failures.count > 0) {
      const count = needLive.filter((s) => !live.has(s.key)).reduce((n, s) => n + s.ids.length, 0);
      warnings.push(
        `Highway and rail distances could not be checked for ${plural(count, "listing")}: the live map service (OpenStreetMap Overpass API) did not answer (${failures.reasons.slice(0, 2).join("; ")}). They stay pending; try again in a few minutes.`,
      );
    }
  }

  for (const site of sites) {
    const answer = answers.get(site.key);
    if (!answer) continue;
    for (const id of site.ids) {
      results[id] = {
        listingId: id,
        location: { lat: site.lat, lng: site.lng },
        roads: answer.roads,
        rail: answer.rail,
        searchRadiusFt,
        source: answer.source,
        dataDate: answer.dataDate,
        checkedAt: answer.checkedAt,
      };
    }
  }
  return { results, warnings };
}

function coverageText(center: LatLng, radiusMiles: number, searchRadiusM: number): string {
  const effective = effectiveRadiusMiles(radiusMiles, searchRadiusM);
  return `within ${effective} mi of ${center.lat.toFixed(4)}, ${center.lng.toFixed(4)}`;
}

/** Radius inside which a listing's whole search circle is covered, rounded down to 0.1 mi. */
function effectiveRadiusMiles(radiusMiles: number, searchRadiusM: number): number {
  return Math.floor((radiusMiles - searchRadiusM / METERS_PER_MILE) * 10) / 10;
}

export function getGeoCoverage(): GeoCoverage {
  const config = getConfig();
  let bundled: GeoCoverage["bundled"] = null;
  if (config.geoSource !== "overpass") {
    const state = getBundledPack();
    if (state.ok) {
      const { meta } = state.pack;
      bundled = {
        center: meta.center,
        // Listings farther out than this are answered by Overpass (or not at all with GEO_SOURCE=bundled).
        radiusMiles: effectiveRadiusMiles(meta.radiusMiles, LIMITS.geoSearchRadiusFt / FEET_PER_METER),
        dataDate: meta.dataDate,
        attribution: meta.attribution,
      };
    }
  }
  return { bundled, overpassEnabled: config.geoSource !== "bundled" && config.overpassUrls.length > 0 };
}

export const geoModule: GeoModule = { checkProximity, getGeoCoverage };
