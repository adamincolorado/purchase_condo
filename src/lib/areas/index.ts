/**
 * Municipality resolution (AreasModule).
 *
 * A listing's postal city ("Painesville, OH 44077") is not its local
 * government: ZIP 44077 alone spans Painesville city, Painesville Township,
 * Concord Township, Fairport Harbor village and more, each with its own
 * police department and crime statistics. Each coordinate is resolved to the
 * real municipality with the US Census geocoder; when that fails the listing
 * falls back to its postal city so the pipeline can continue.
 *
 * Server-only.
 */
import { getConfig } from "../config";
import type { AreaPoint, AreaResolution, AreasModule, AreasResult } from "../modules";
import { getStore, keys, TTL } from "../store";
import type { AreaRef } from "../types";
import { mapLimit, withTimeoutFallback } from "../util/async";
import { lookupCensus, type CensusFetchOptions, type CensusResolution } from "./census";
import { postalCityArea } from "./naming";

const CONCURRENCY = 4;
const CACHE_TTL_SECONDS = TTL.year;

const CENSUS_DEFAULTS = { timeoutMs: 15_000, retries: 1, retryDelayMs: 750 };
let censusTiming = { ...CENSUS_DEFAULTS };

/** Test hook: shorten timeouts / retry delay (pass undefined to restore the defaults). */
export function setCensusTimingForTests(timing: Partial<typeof CENSUS_DEFAULTS> | undefined): void {
  censusTiming = { ...CENSUS_DEFAULTS, ...timing };
}

interface CachedArea {
  v: 1;
  area: AreaRef;
  tractGeoid: string | null;
}

function isCachedArea(value: unknown): value is CachedArea {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<CachedArea>;
  const area = v.area as Partial<AreaRef> | undefined;
  return (
    v.v === 1 &&
    typeof area === "object" &&
    area !== null &&
    typeof area.key === "string" &&
    typeof area.name === "string" &&
    typeof area.kind === "string" &&
    typeof area.state === "string" &&
    area.source === "census" &&
    (v.tractGeoid === null || typeof v.tractGeoid === "string")
  );
}

interface Site {
  lat: number;
  lng: number;
  points: AreaPoint[];
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

const TOO_SLOW: CensusResolution = { ok: false, reason: "the Census geocoder did not answer in time" };

/**
 * `deadlineAt` (epoch milliseconds) is the caller's own time limit: lookups
 * still unanswered by then fall back to the postal city instead of letting the
 * request run into the platform's limit and return nothing at all.
 *
 * `afterResponse` takes work that may finish once the answer has been sent (a
 * serverless platform otherwise stops the function as soon as it responds).
 */
export const resolveAreas: AreasModule["resolveAreas"] = async (points, options = {}): Promise<AreasResult> => {
  const results: Record<string, AreaResolution> = {};
  const failures = new Map<string, number>(); // reason -> listings
  const fail = (point: AreaPoint, reason: string) => {
    results[point.id] = { area: postalCityArea(point.city, point.state, point.county ?? null), tractGeoid: null };
    failures.set(reason, (failures.get(reason) ?? 0) + 1);
  };

  // Many listings share a building: look each distinct coordinate up once.
  const sites = new Map<string, Site>();
  for (const point of points) {
    if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng) || Math.abs(point.lat) > 90 || Math.abs(point.lng) > 180) {
      fail(point, "the listing has no valid coordinates");
      continue;
    }
    const key = `${point.lat.toFixed(6)},${point.lng.toFixed(6)}`;
    const site = sites.get(key);
    if (site) site.points.push(point);
    else sites.set(key, { lat: point.lat, lng: point.lng, points: [point] });
  }

  const siteList = [...sites.values()];
  const store = getStore();
  const cached = await store.getMany<unknown>(siteList.map((s) => keys.area(s.lat, s.lng)));
  const misses: Site[] = [];
  siteList.forEach((site, i) => {
    const hit = cached[i];
    if (isCachedArea(hit)) {
      for (const p of site.points) results[p.id] = { area: hit.area, tractGeoid: hit.tractGeoid };
    } else {
      misses.push(site);
    }
  });

  if (misses.length > 0) {
    const census: CensusFetchOptions = { userAgent: getConfig().userAgent, ...censusTiming };
    const deadlineAt = options.deadlineAt ?? Number.POSITIVE_INFINITY;
    const remember = (site: Site, found: Extract<CensusResolution, { ok: true }>): Promise<boolean> => {
      const value: CachedArea = { v: 1, area: found.area, tractGeoid: found.tractGeoid };
      return store.set(keys.area(site.lat, site.lng), value, CACHE_TTL_SECONDS);
    };
    const lookup = async (site: Site): Promise<CensusResolution> => {
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) return TOO_SLOW;
      const pending = lookupCensus(site.lat, site.lng, census);
      if (!Number.isFinite(remainingMs)) return pending;
      const resolution = await withTimeoutFallback(pending, remainingMs, TOO_SLOW);
      if (resolution === TOO_SLOW) {
        // Too late for this response, but an answer that still arrives saves the
        // next search the lookup (and the listing a postal-city safety rating).
        // Best effort either way: the platform decides how long the function lives.
        const keepLateAnswer = () => pending.then((late) => (late.ok ? remember(site, late) : false)).catch(() => false);
        try {
          if (options.afterResponse) options.afterResponse(keepLateAnswer);
          else void keepLateAnswer();
        } catch {
          // The hook is a nicety; never let it cost the caller its answer.
          void keepLateAnswer();
        }
      }
      return resolution;
    };
    await mapLimit(misses, CONCURRENCY, async (site) => {
      const resolution = await lookup(site);
      if (!resolution.ok) {
        // Fallbacks are not cached: the next search retries the geocoder.
        for (const p of site.points) fail(p, resolution.reason);
        return;
      }
      for (const p of site.points) results[p.id] = { area: resolution.area, tractGeoid: resolution.tractGeoid };
      await remember(site, resolution);
    });
  }

  const warnings: string[] = [];
  if (failures.size > 0) {
    const total = [...failures.values()].reduce((a, b) => a + b, 0);
    const reasons = [...failures.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([reason, n]) => (failures.size > 1 ? `${reason} (${n})` : reason));
    warnings.push(
      `The municipality could not be determined for ${plural(total, "listing")} (${reasons.join("; ")}), so ${
        total === 1 ? "it is" : "they are"
      } grouped by postal city instead. A postal city can span several towns and townships, so safety ratings for ${
        total === 1 ? "it" : "them"
      } are less precise.`,
    );
  }
  return { results, warnings };
};

export const areasModule: AreasModule = { resolveAreas };
