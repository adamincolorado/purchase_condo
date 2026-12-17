/**
 * Mocks every /api/* call from the fixtures with `page.route`. Counters let
 * tests assert what was (and was not) requested.
 */
import type { Page, Route } from "@playwright/test";
import type { ApiErrorCode, RealtorListSummary } from "../../src/lib/api/contracts";
import {
  FIXTURE_ANALYSES,
  FIXTURE_ANALYSIS_ORDER,
  FIXTURE_AREAS,
  FIXTURE_GEO,
  FIXTURE_GEO_MISSING_ID,
  FIXTURE_SAFETY,
  FIXTURE_SEARCH,
  FIXTURE_STATUS_DEMO,
  fixtureAnalysisFor,
} from "../../src/fixtures";
import type { AppStatus, ListingGeo, SafetyAssessment, SearchListing } from "../../src/lib/types";

export interface MockError {
  status: number;
  code: ApiErrorCode;
  message?: string;
  retryAfterSeconds?: number;
}

export interface MockOptions {
  /** What /api/status answers; a function is asked on every request, so a test can change the answer. */
  status?: AppStatus | (() => AppStatus);
  /** Analyses the server already has cached, by listing id. */
  cachedAnalyses?: string[];
  /** Errors returned by /api/analyze, consumed in order, per listing id. */
  analyzeErrors?: Record<string, MockError[]>;
  /** Milliseconds each endpoint takes. */
  delays?: Partial<Record<"search" | "areas" | "geo" | "safety" | "analyze", number>>;
  searchError?: MockError;
  /** Listings the mock returns (defaults to the full fixture). */
  listings?: SearchListing[];
  /** The realtor's list summary /api/search answers with: the fixture's by default, none for `null`. */
  realtorList?: RealtorListSummary | null;
  /** What /api/safety returns for an area when it is asked to research it again, by area key. */
  refreshedSafety?: Record<string, SafetyAssessment>;
  /** Error returned by the first /api/safety request that asks to research again; later ones succeed. */
  refreshError?: MockError;
}

export interface MockApi {
  calls: Record<string, number>;
  analyzeRequests: { id: string; force: boolean; hasSafety: boolean }[];
  safetyRequests: string[];
  /** The same requests with what each asked for. */
  safetyCalls: { key: string; refresh: boolean; replaces: string | null }[];
  total(): number;
}

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

function errorBody(e: MockError) {
  return { error: { code: e.code, message: e.message ?? `Mock ${e.code}`, retryAfterSeconds: e.retryAfterSeconds } };
}

const wait = (ms?: number) => (ms ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

export async function mockApi(page: Page, options: MockOptions = {}): Promise<MockApi> {
  const calls: Record<string, number> = {};
  const api: MockApi = {
    calls,
    analyzeRequests: [],
    safetyRequests: [],
    safetyCalls: [],
    total: () => Object.values(calls).reduce((a, b) => a + b, 0),
  };
  let refreshError = options.refreshError;
  const errors = Object.fromEntries(Object.entries(options.analyzeErrors ?? {}).map(([k, v]) => [k, [...v]]));
  const listings = options.listings ?? FIXTURE_SEARCH.listings;
  const byId = new Map(listings.map((l) => [l.listing.id, l]));
  let analyzeIndex = 0;
  let geoCalls = 0;

  await page.route("**/api/**", async (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api\//, "");
    calls[path] = (calls[path] ?? 0) + 1;
    const body = route.request().postDataJSON() as Record<string, unknown> | null;
    const d = options.delays ?? {};

    switch (path) {
      case "status":
        return json(route, (typeof options.status === "function" ? options.status() : options.status) ?? FIXTURE_STATUS_DEMO);
      case "search":
        await wait(d.search);
        if (options.searchError) return json(route, errorBody(options.searchError), options.searchError.status);
        return json(route, { ...FIXTURE_SEARCH, listings, realtorList: options.realtorList === null ? undefined : (options.realtorList ?? FIXTURE_SEARCH.realtorList) });
      case "areas": {
        await wait(d.areas);
        // The page sends the signed listings themselves, not coordinates it typed out.
        const ids = ((body?.items ?? []) as { listing: { id: string } }[]).map((item) => item.listing.id);
        return json(route, { results: Object.fromEntries(ids.filter((id) => FIXTURE_AREAS[id]).map((id) => [id, FIXTURE_AREAS[id]])), warnings: [] });
      }
      case "geo": {
        await wait(d.geo);
        geoCalls++;
        const points = (body?.points ?? []) as { id: string }[];
        const results: Record<string, ListingGeo> = {};
        for (const p of points) {
          if (FIXTURE_GEO[p.id]) results[p.id] = FIXTURE_GEO[p.id];
          // The one id that is missing the first time resolves on retry.
          else if (p.id === FIXTURE_GEO_MISSING_ID && geoCalls > 1) {
            const l = byId.get(p.id)?.listing;
            if (l) results[p.id] = { listingId: p.id, location: l.location, roads: {}, rail: null, searchRadiusFt: 3300, source: "sample", dataDate: "2026-06-30", checkedAt: "2026-12-15T15:00:00.000Z", sig: "fixture-sig" };
          }
        }
        return json(route, { results, warnings: [] });
      }
      case "safety": {
        await wait(d.safety);
        const key = (body?.area as { area: { key: string } }).area.key;
        const refresh = body?.refresh === true;
        api.safetyRequests.push(key);
        api.safetyCalls.push({ key, refresh, replaces: typeof body?.replaces === "string" ? body.replaces : null });
        if (refresh && refreshError) {
          const e = refreshError;
          refreshError = undefined;
          return json(route, errorBody(e), e.status);
        }
        const fresh = refresh ? options.refreshedSafety?.[key] : undefined;
        return json(route, { assessment: fresh ?? FIXTURE_SAFETY[key], cached: false });
      }
      case "analyses": {
        const ids = (body?.ids ?? []) as string[];
        const have = new Set(options.cachedAnalyses ?? []);
        return json(route, { analyses: Object.fromEntries(ids.filter((id) => have.has(id) && FIXTURE_ANALYSES[id]).map((id) => [id, FIXTURE_ANALYSES[id]])) });
      }
      case "analyze": {
        await wait(d.analyze);
        const item = (body?.item as { listing: { id: string } }).listing.id;
        api.analyzeRequests.push({ id: item, force: body?.force === true, hasSafety: body?.safety !== null });
        const queued = errors[item];
        if (queued && queued.length > 0) {
          const e = queued.shift() as MockError;
          return json(route, errorBody(e), e.status);
        }
        const found = byId.get(item);
        if (!found) return json(route, errorBody({ status: 400, code: "bad_request" }), 400);
        const key = FIXTURE_ANALYSIS_ORDER[analyzeIndex++ % FIXTURE_ANALYSIS_ORDER.length];
        return json(route, { analysis: fixtureAnalysisFor(found, key), cached: false });
      }
      default:
        return json(route, errorBody({ status: 404, code: "bad_request", message: `Unmocked ${path}` }), 404);
    }
  });
  return api;
}

/** Fail the test loudly if the page called an endpoint nobody mocked. */
export const ENDPOINTS = ["status", "search", "areas", "geo", "safety", "analyses", "analyze"] as const;
