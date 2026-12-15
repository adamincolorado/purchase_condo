import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppStatus, ListingArea, SearchListing } from "../lib/types";
import type { SearchResponse } from "../lib/api/contracts";
import { ApiClientError } from "../lib/api/client";
import { AREAS_BATCH_SIZE } from "../lib/api/contracts";
import { DEFAULT_FILTERS } from "../lib/defaults";
import { evaluateAll } from "../lib/pipeline/filters";
import { isEligible } from "../lib/ui/derive";
import {
  FIXTURE_AREAS,
  FIXTURE_GEO,
  FIXTURE_SAFETY,
  FIXTURE_SEARCH,
  FIXTURE_STATUS_DEMO,
  fixtureAnalysisFor,
  fixtureSafetyResponse,
} from "../fixtures";
import { buildFunnelCells } from "../components/funnel";
import { createPipeline, type Pipeline } from "./pipeline";
import { selectDerived } from "./pipeline-store";

const apiMock = vi.hoisted(() => ({
  status: vi.fn(),
  search: vi.fn(),
  areas: vi.fn(),
  safety: vi.fn(),
  geo: vi.fn(),
  analyses: vi.fn(),
  analyze: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
}));

vi.mock("../lib/api/client", async () => {
  const actual = await vi.importActual<typeof import("../lib/api/client")>("../lib/api/client");
  return { ...actual, api: apiMock };
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const fail = (code: ApiClientError["code"], message = `${code} message`, retryAfterSeconds?: number) =>
  new ApiClientError(code, message, 500, retryAfterSeconds);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Let promises, microtasks and timers due within `ms` run (fake clock). */
const advance = (ms = 20) => vi.advanceTimersByTimeAsync(ms);

const ELIGIBLE_IDS = (() => {
  const { outcomes } = evaluateAll({
    listings: FIXTURE_SEARCH.listings,
    areas: FIXTURE_AREAS,
    safety: FIXTURE_SAFETY,
    overrides: {},
    geo: FIXTURE_GEO,
    settings: DEFAULT_FILTERS,
  });
  return FIXTURE_SEARCH.listings.map((l) => l.listing.id).filter((id) => isEligible(outcomes[id]));
})();

const itemById = (id: string) => FIXTURE_SEARCH.listings.find((l) => l.listing.id === id) as SearchListing;
const responseWith = (listings: SearchListing[]): SearchResponse => ({ ...FIXTURE_SEARCH, listings });
const SINGLE_ID = ELIGIBLE_IDS[0];
const SINGLE_RESPONSE = responseWith([itemById(SINGLE_ID)]);
const SINGLE_AREA_KEY = FIXTURE_AREAS[SINGLE_ID].area.key;

function statusWith(patch: Partial<AppStatus> = {}, limits: Partial<AppStatus["limits"]> = {}): AppStatus {
  return { ...FIXTURE_STATUS_DEMO, ...patch, limits: { ...FIXTURE_STATUS_DEMO.limits, ...limits } };
}

/** Default: a healthy server answering from the fixtures. */
function installDefaultApi(response: SearchResponse = FIXTURE_SEARCH, status: AppStatus = FIXTURE_STATUS_DEMO): void {
  apiMock.status.mockResolvedValue(status);
  apiMock.search.mockResolvedValue(response);
  apiMock.areas.mockImplementation(async (items: SearchListing[]) => ({
    results: Object.fromEntries(items.map((i) => [i.listing.id, FIXTURE_AREAS[i.listing.id]])),
    warnings: [],
  }));
  apiMock.geo.mockImplementation(async (points: { id: string }[]) => ({
    results: Object.fromEntries(points.flatMap((p) => (FIXTURE_GEO[p.id] ? [[p.id, FIXTURE_GEO[p.id]]] : []))),
    warnings: [],
  }));
  apiMock.analyses.mockResolvedValue({ analyses: {} });
  apiMock.safety.mockImplementation(async (area: ListingArea) => fixtureSafetyResponse(area.area.key));
  apiMock.analyze.mockImplementation(async (payload: { item: SearchListing }) => ({
    analysis: fixtureAnalysisFor(payload.item),
    cached: false,
  }));
}

const analyzePayloads = () => apiMock.analyze.mock.calls.map((c) => c[0]);
const safetyCalls = () =>
  apiMock.safety.mock.calls.map((c) => ({ area: c[0] as ListingArea, options: (c[1] ?? {}) as { refresh?: boolean; replaces?: string } }));

let pipelines: Pipeline[] = [];
let stops: (() => void)[] = [];

/** Create a pipeline, subscribe it and load the status. */
async function started(): Promise<Pipeline> {
  const pipeline = createPipeline();
  pipelines.push(pipeline);
  stops.push(pipeline.actions.start());
  await advance();
  return pipeline;
}

async function searched(pipeline?: Pipeline): Promise<Pipeline> {
  const p = pipeline ?? (await started());
  await p.actions.search();
  await advance();
  return p;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T12:00:00.000Z"));
  for (const fn of Object.values(apiMock)) fn.mockReset();
  installDefaultApi();
  pipelines = [];
  stops = [];
});

afterEach(() => {
  for (const stop of stops) stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------

describe("fixtures used by these tests", () => {
  it("have more eligible listings than one run may analyze", () => {
    expect(ELIGIBLE_IDS.length).toBeGreaterThan(FIXTURE_STATUS_DEMO.limits.maxAnalysesPerRun);
    expect(FIXTURE_STATUS_DEMO.limits.analyzeConcurrency).toBeGreaterThan(1);
  });
});

describe("happy path", () => {
  it("runs the areas, geo and analyses-lookup stages and ends with stored analyses and no jobs", async () => {
    const pipeline = await searched();
    await advance(1_000);
    const state = pipeline.store.get();

    expect(state.search.phase).toBe("done");
    expect(state.areasStage.state).toBe("done");
    expect(state.geoStage.state).toBe("done");
    expect(state.lookupStage.state).toBe("done");
    expect(Object.keys(state.areas)).toHaveLength(FIXTURE_SEARCH.listings.length);
    expect(Object.keys(state.geo).sort()).toEqual(Object.keys(FIXTURE_GEO).sort());
    expect(apiMock.analyses).toHaveBeenCalledTimes(1);
    expect(apiMock.analyses.mock.calls[0][0]).toEqual(FIXTURE_SEARCH.listings.map((l) => l.listing.id));

    expect(state.jobs).toEqual({});
    expect(Object.keys(state.analyses).sort()).toHaveLength(FIXTURE_STATUS_DEMO.limits.maxAnalysesPerRun);
    for (const id of Object.keys(state.analyses)) expect(ELIGIBLE_IDS).toContain(id);
    expect(state.sessionCost.analyses).toBe(FIXTURE_STATUS_DEMO.limits.maxAnalysesPerRun);
    expect(selectDerived(state).busy).toBe(false);
  });

  it("requests safety once per distinct area key", async () => {
    const pipeline = await searched();
    await advance(1_000);
    const distinct = new Set(Object.values(FIXTURE_AREAS).map((a) => a.area.key));
    const requested = safetyCalls().map((c) => c.area.area.key);
    expect(requested).toHaveLength(distinct.size);
    expect(new Set(requested)).toEqual(distinct);
    const state = pipeline.store.get();
    expect(Object.keys(state.safety).sort()).toEqual([...distinct].sort());
    expect(Object.values(state.safetyRuns).every((r) => r.state === "done")).toBe(true);
  });

  it("sends the signed search listings themselves to /api/areas", async () => {
    await searched();
    const items = apiMock.areas.mock.calls.flatMap((c) => c[0] as SearchListing[]);
    expect(items).toHaveLength(FIXTURE_SEARCH.listings.length);
    for (const item of items) {
      const original = itemById(item.listing.id);
      expect(item).toBe(original);
      expect(item.sig).toBeTruthy();
      expect(item.fingerprint).toBe(original.fingerprint);
    }
  });

  it("sends /api/areas in batches of at most AREAS_BATCH_SIZE", async () => {
    const base = FIXTURE_SEARCH.listings[0];
    const many = Array.from({ length: AREAS_BATCH_SIZE * 2 + 7 }, (_, i): SearchListing => ({
      ...base,
      listing: { ...base.listing, id: `sample:bulk-${i}` },
    }));
    installDefaultApi(responseWith(many), statusWith({ ai: { configured: true, model: "m", blockedReason: "paused" } }));
    apiMock.areas.mockImplementation(async (items: SearchListing[]) => ({
      results: Object.fromEntries(
        items.map((i) => [i.listing.id, { ...FIXTURE_AREAS[base.listing.id], listingId: i.listing.id }]),
      ),
      warnings: [],
    }));
    const pipeline = await searched();
    const batches = apiMock.areas.mock.calls.map((c) => (c[0] as SearchListing[]).map((i) => i.listing.id));
    expect(Math.max(...batches.map((b) => b.length))).toBeLessThanOrEqual(AREAS_BATCH_SIZE);
    expect(batches.map((b) => b.length).sort((a, b) => a - b)).toEqual([7, AREAS_BATCH_SIZE, AREAS_BATCH_SIZE]);
    expect(batches.flat().sort()).toEqual(many.map((l) => l.listing.id).sort());
    expect(pipeline.store.get().areasStage.state).toBe("done");
    // One area for all of them: one safety request.
    expect(apiMock.safety).toHaveBeenCalledTimes(1);
  });

  it("never runs more analyses at once than analyzeConcurrency, and no more in total than maxAnalysesPerRun", async () => {
    installDefaultApi(FIXTURE_SEARCH, statusWith({}, { maxAnalysesPerRun: 3, analyzeConcurrency: 1 }));
    let active = 0;
    let maxActive = 0;
    const gates: ReturnType<typeof deferred<void>>[] = [];
    apiMock.analyze.mockImplementation(async (payload: { item: SearchListing }) => {
      active++;
      maxActive = Math.max(maxActive, active);
      const gate = deferred<void>();
      gates.push(gate);
      await gate.promise;
      active--;
      return { analysis: fixtureAnalysisFor(payload.item), cached: false };
    });
    const pipeline = await searched();
    for (let i = 0; i < 10; i++) {
      gates.splice(0).forEach((g) => g.resolve());
      await advance(10);
    }
    expect(maxActive).toBe(1);
    expect(apiMock.analyze).toHaveBeenCalledTimes(3);
    expect(Object.keys(pipeline.store.get().analyses)).toHaveLength(3);
    expect(pipeline.store.get().jobs).toEqual({});
  });

  it("runs two analyses at once when analyzeConcurrency is 2", async () => {
    const gates: ReturnType<typeof deferred<void>>[] = [];
    let active = 0;
    let maxActive = 0;
    apiMock.analyze.mockImplementation(async (payload: { item: SearchListing }) => {
      active++;
      maxActive = Math.max(maxActive, active);
      const gate = deferred<void>();
      gates.push(gate);
      await gate.promise;
      active--;
      return { analysis: fixtureAnalysisFor(payload.item), cached: false };
    });
    await searched();
    expect(apiMock.analyze).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 10; i++) {
      gates.splice(0).forEach((g) => g.resolve());
      await advance(10);
    }
    expect(maxActive).toBe(2);
    expect(apiMock.analyze).toHaveBeenCalledTimes(FIXTURE_STATUS_DEMO.limits.maxAnalysesPerRun);
  });

  it("does not analyze listings that already have a stored analysis", async () => {
    const existing = Object.fromEntries(ELIGIBLE_IDS.map((id) => [id, fixtureAnalysisFor(itemById(id))]));
    apiMock.analyses.mockResolvedValue({ analyses: existing });
    const pipeline = await searched();
    await advance(1_000);
    expect(apiMock.analyze).not.toHaveBeenCalled();
    expect(Object.keys(pipeline.store.get().analyses).sort()).toEqual([...ELIGIBLE_IDS].sort());
  });
});

describe("analyze failures", () => {
  it.each(["ai_error", "internal"] as const)("makes exactly one request and fails the job on %s", async (code) => {
    installDefaultApi(SINGLE_RESPONSE);
    apiMock.analyze.mockRejectedValue(fail(code, `server says ${code}`));
    const pipeline = await searched();
    await advance(10_000);
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
    expect(pipeline.store.get().jobs[SINGLE_ID]).toEqual({ state: "failed", code, message: `server says ${code}` });
    expect(pipeline.store.get().analyses[SINGLE_ID]).toBeUndefined();
  });

  it.each(["upstream_error", "network"] as const)("retries once after %s and then fails", async (code) => {
    installDefaultApi(SINGLE_RESPONSE);
    apiMock.analyze.mockRejectedValue(fail(code, "still down"));
    const pipeline = await searched();
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
    await advance(10_000);
    expect(apiMock.analyze).toHaveBeenCalledTimes(2);
    expect(pipeline.store.get().jobs[SINGLE_ID]).toEqual({ state: "failed", code, message: "still down" });
  });

  it.each(["upstream_error", "network"] as const)("stores the analysis when the retry after %s succeeds", async (code) => {
    installDefaultApi(SINGLE_RESPONSE);
    const analysis = fixtureAnalysisFor(itemById(SINGLE_ID));
    apiMock.analyze.mockRejectedValueOnce(fail(code)).mockResolvedValueOnce({ analysis, cached: false });
    const pipeline = await searched();
    await advance(10_000);
    expect(apiMock.analyze).toHaveBeenCalledTimes(2);
    expect(pipeline.store.get().analyses[SINGLE_ID]).toEqual(analysis);
    expect(pipeline.store.get().jobs).toEqual({});
  });

  it("waits retryAfterSeconds on rate_limited, then retries", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    const analysis = fixtureAnalysisFor(itemById(SINGLE_ID));
    apiMock.analyze.mockRejectedValueOnce(fail("rate_limited", "slow down", 30)).mockResolvedValueOnce({ analysis, cached: false });
    const pipeline = await searched();
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
    const job = pipeline.store.get().jobs[SINGLE_ID];
    expect(job.state).toBe("waiting");
    const remaining = (job.retryAt as number) - Date.now();
    expect(remaining).toBeGreaterThan(29_000);
    expect(remaining).toBeLessThanOrEqual(30_000);
    await advance(remaining - 1);
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(apiMock.analyze).toHaveBeenCalledTimes(2);
    expect(pipeline.store.get().analyses[SINGLE_ID]).toEqual(analysis);
    expect(pipeline.store.get().jobs).toEqual({});
  });

  it("gives up after three rate-limit waits", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    apiMock.analyze.mockRejectedValue(fail("rate_limited", "Too many requests", 10));
    const pipeline = await searched();
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
    await advance(10_000);
    expect(apiMock.analyze).toHaveBeenCalledTimes(2);
    await advance(10_000);
    expect(apiMock.analyze).toHaveBeenCalledTimes(3);
    expect(pipeline.store.get().jobs[SINGLE_ID].state).toBe("waiting");
    await advance(10_000);
    expect(apiMock.analyze).toHaveBeenCalledTimes(4);
    expect(pipeline.store.get().jobs[SINGLE_ID]).toEqual({ state: "failed", code: "rate_limited", message: "Too many requests" });
    await advance(60_000);
    expect(apiMock.analyze).toHaveBeenCalledTimes(4);
  });

  it("uses a default wait when rate_limited carries no retryAfterSeconds", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    apiMock.analyze.mockRejectedValue(fail("rate_limited", "Too many requests"));
    const pipeline = await searched();
    const job = pipeline.store.get().jobs[SINGLE_ID];
    expect(job.state).toBe("waiting");
    expect(job.retryAt).toBeGreaterThan(Date.now());
    await advance(job.retryAt! - Date.now());
    expect(apiMock.analyze).toHaveBeenCalledTimes(2);
  });

  it("blocks the AI, drops queued jobs and stops requesting on not_configured", async () => {
    apiMock.analyze.mockRejectedValue(fail("not_configured", "No analysis key is configured."));
    const pipeline = await searched();
    await advance(10_000);
    const state = pipeline.store.get();
    const requested = apiMock.analyze.mock.calls.length;
    expect(requested).toBeLessThanOrEqual(FIXTURE_STATUS_DEMO.limits.analyzeConcurrency);
    expect(state.aiBlocked).toBe("No analysis key is configured.");
    expect(state.autoOpen).toBe(false);
    expect(Object.values(state.jobs).some((j) => j.state === "queued" || j.state === "running" || j.state === "waiting")).toBe(false);
    await advance(60_000);
    expect(apiMock.analyze).toHaveBeenCalledTimes(requested);
    expect(Object.keys(pipeline.store.get().analyses)).toHaveLength(0);
  });

  it("marks the job declined on ai_refused and does not retry", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    apiMock.analyze.mockRejectedValue(fail("ai_refused", "refused"));
    const pipeline = await searched();
    await advance(10_000);
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
    expect(pipeline.store.get().jobs[SINGLE_ID].state).toBe("declined");
  });

  it("marks the results stale and stops all work on invalid_signature", async () => {
    apiMock.analyze.mockRejectedValue(fail("invalid_signature", "Signature mismatch"));
    const pipeline = await searched();
    await advance(10_000);
    const state = pipeline.store.get();
    expect(state.staleResults).toBe(true);
    expect(state.autoOpen).toBe(false);
    expect(Object.values(state.jobs).some((j) => j.state === "queued" || j.state === "running")).toBe(false);
    const requested = apiMock.analyze.mock.calls.length;
    await advance(60_000);
    expect(apiMock.analyze).toHaveBeenCalledTimes(requested);
  });
});

describe("analyzeOne", () => {
  async function withExistingAnalysis() {
    installDefaultApi(SINGLE_RESPONSE);
    const existing = { ...fixtureAnalysisFor(itemById(SINGLE_ID)), analyzedAt: "2026-11-01T08:00:00.000Z" };
    apiMock.analyses.mockResolvedValue({ analyses: { [SINGLE_ID]: existing } });
    const pipeline = await searched();
    expect(apiMock.analyze).not.toHaveBeenCalled();
    expect(pipeline.store.get().analyses[SINGLE_ID]).toEqual(existing);
    return { pipeline, existing };
  }

  it("sends force and replaces (the analyzedAt on screen) for a forced re-run", async () => {
    const { pipeline, existing } = await withExistingAnalysis();
    pipeline.actions.analyzeOne(SINGLE_ID, { force: true });
    await advance();
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
    const payload = analyzePayloads()[0];
    expect(payload.force).toBe(true);
    expect(payload.replaces).toBe(existing.analyzedAt);
    expect(payload.item).toBe(itemById(SINGLE_ID));
    expect(pipeline.store.get().analyses[SINGLE_ID].analyzedAt).not.toBe(existing.analyzedAt);
  });

  it("sends neither force nor replaces for a normal run", async () => {
    const { pipeline } = await withExistingAnalysis();
    pipeline.actions.analyzeOne(SINGLE_ID);
    await advance();
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
    const payload = analyzePayloads()[0];
    expect(payload.force).toBeUndefined();
    expect(payload.replaces).toBeUndefined();
  });

  it("sends the area, geo and safety collected so far", async () => {
    const { pipeline } = await withExistingAnalysis();
    pipeline.actions.analyzeOne(SINGLE_ID);
    await advance();
    const payload = analyzePayloads()[0];
    expect(payload.area).toEqual(FIXTURE_AREAS[SINGLE_ID]);
    expect(payload.geo).toEqual(FIXTURE_GEO[SINGLE_ID]);
    expect(payload.safety).toEqual(FIXTURE_SAFETY[SINGLE_AREA_KEY]);
  });

  it("ignores a second request while the first is still running", async () => {
    const { pipeline } = await withExistingAnalysis();
    const gate = deferred<void>();
    apiMock.analyze.mockImplementation(async (payload: { item: SearchListing }) => {
      await gate.promise;
      return { analysis: fixtureAnalysisFor(payload.item), cached: false };
    });
    pipeline.actions.analyzeOne(SINGLE_ID, { force: true });
    await advance();
    pipeline.actions.analyzeOne(SINGLE_ID, { force: true });
    await advance();
    gate.resolve();
    await advance();
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
  });
});

describe("safety failures", () => {
  beforeEach(() => installDefaultApi(SINGLE_RESPONSE));

  it.each(["ai_error", "internal"] as const)("makes one request and marks the run failed on %s", async (code) => {
    apiMock.safety.mockRejectedValue(fail(code, "research broke"));
    const pipeline = await searched();
    await advance(10_000);
    expect(apiMock.safety).toHaveBeenCalledTimes(1);
    // A first look that failed has nothing else on screen, so Resume may try it again.
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY]).toEqual({ state: "failed", message: "research broke" });
    expect(pipeline.store.get().safety).toEqual({});
    expect(apiMock.analyze).not.toHaveBeenCalled();
  });

  it("retries once after upstream_error and stores the assessment when the retry works", async () => {
    apiMock.safety.mockRejectedValueOnce(fail("upstream_error")).mockResolvedValueOnce(fixtureSafetyResponse(SINGLE_AREA_KEY));
    const pipeline = await searched();
    expect(apiMock.safety).toHaveBeenCalledTimes(1);
    await advance(2_000);
    expect(apiMock.safety).toHaveBeenCalledTimes(2);
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY].state).toBe("done");
    expect(pipeline.store.get().safety[SINGLE_AREA_KEY]).toEqual(FIXTURE_SAFETY[SINGLE_AREA_KEY]);
  });

  it("fails after a second upstream_error", async () => {
    apiMock.safety.mockRejectedValue(fail("upstream_error", "provider down"));
    const pipeline = await searched();
    await advance(10_000);
    expect(apiMock.safety).toHaveBeenCalledTimes(2);
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY]).toEqual({ state: "failed", message: "provider down" });
  });

  it("waits retryAfterSeconds on rate_limited and keeps the run running", async () => {
    apiMock.safety
      .mockRejectedValueOnce(fail("rate_limited", "busy", 25))
      .mockResolvedValueOnce(fixtureSafetyResponse(SINGLE_AREA_KEY));
    const pipeline = await searched();
    expect(apiMock.safety).toHaveBeenCalledTimes(1);
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY].state).toBe("running");
    await advance(24_000);
    expect(apiMock.safety).toHaveBeenCalledTimes(1);
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY].state).toBe("running");
    await advance(1_000);
    expect(apiMock.safety).toHaveBeenCalledTimes(2);
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY].state).toBe("done");
  });

  it("gives up after three rate-limit waits", async () => {
    apiMock.safety.mockRejectedValue(fail("rate_limited", "busy", 5));
    const pipeline = await searched();
    for (const expected of [2, 3, 4]) {
      expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY].state).toBe("running");
      await advance(5_000);
      expect(apiMock.safety).toHaveBeenCalledTimes(expected);
    }
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY]).toEqual({ state: "failed", message: "busy" });
    await advance(60_000);
    expect(apiMock.safety).toHaveBeenCalledTimes(4);
  });
});

describe("retrySafety", () => {
  it("sends refresh and replaces (the assessedAt in state) for a re-research", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    const pipeline = await searched();
    const current = pipeline.store.get().safety[SINGLE_AREA_KEY];
    expect(current).toBeDefined();
    expect(apiMock.safety).toHaveBeenCalledTimes(1);

    pipeline.actions.retrySafety(SINGLE_AREA_KEY, { refresh: true });
    await advance();
    expect(apiMock.safety).toHaveBeenCalledTimes(2);
    const { options } = safetyCalls()[1];
    expect(options.refresh).toBe(true);
    expect(options.replaces).toBe(current.assessedAt);
  });

  it("sends no refresh for a plain retry, and the refresh flag does not stick", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    const pipeline = await searched();
    pipeline.actions.retrySafety(SINGLE_AREA_KEY, { refresh: true });
    await advance();
    pipeline.actions.retrySafety(SINGLE_AREA_KEY);
    await advance();
    const calls = safetyCalls();
    expect(calls).toHaveLength(3);
    expect(calls[0].options.refresh).toBeUndefined();
    expect(calls[2].options.refresh).toBeUndefined();
    expect(calls[2].options.replaces).toBeUndefined();
  });

  it("does nothing while that area's run is running", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    const gate = deferred<void>();
    apiMock.safety.mockImplementation(async (area: ListingArea) => {
      await gate.promise;
      return fixtureSafetyResponse(area.area.key);
    });
    const pipeline = await searched();
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY].state).toBe("running");
    pipeline.actions.retrySafety(SINGLE_AREA_KEY, { refresh: true });
    await advance();
    expect(apiMock.safety).toHaveBeenCalledTimes(1);
    gate.resolve();
    await advance();
    expect(apiMock.safety).toHaveBeenCalledTimes(1);
  });

  it("does nothing while that area's run is queued", async () => {
    const gate = deferred<void>();
    apiMock.safety.mockImplementation(async (area: ListingArea) => {
      await gate.promise;
      return fixtureSafetyResponse(area.area.key);
    });
    const pipeline = await searched();
    const runs = Object.entries(pipeline.store.get().safetyRuns);
    const queued = runs.find(([, r]) => r.state === "queued");
    expect(queued, "more areas than safety workers, so one is queued").toBeDefined();
    pipeline.actions.retrySafety(queued![0], { refresh: true });
    await advance();
    gate.resolve();
    await advance(1_000);
    const requested = safetyCalls().map((c) => c.area.area.key);
    expect(requested.filter((k) => k === queued![0])).toHaveLength(1);
    expect(safetyCalls().every((c) => c.options.refresh === undefined)).toBe(true);
  });

  it("does nothing for an unknown area", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    const pipeline = await searched();
    const before = apiMock.safety.mock.calls.length;
    pipeline.actions.retrySafety("zz|nowhere");
    await advance();
    expect(apiMock.safety).toHaveBeenCalledTimes(before);
  });
});

describe("AI blocked by the server", () => {
  const blocked = () =>
    statusWith({ ai: { configured: true, model: "fixture-model", blockedReason: "Paid AI calls are paused until tomorrow." } });

  it("sets aiBlocked from the status", async () => {
    installDefaultApi(FIXTURE_SEARCH, blocked());
    const pipeline = await started();
    await pipeline.actions.loadStatus();
    expect(pipeline.store.get().aiBlocked).toBe("Paid AI calls are paused until tomorrow.");
  });

  it("does not start any analyze request after a search, but still runs the checks", async () => {
    installDefaultApi(FIXTURE_SEARCH, blocked());
    const pipeline = await searched();
    await advance(10_000);
    expect(apiMock.analyze).not.toHaveBeenCalled();
    expect(pipeline.store.get().jobs).toEqual({});
    expect(pipeline.store.get().geoStage.state).toBe("done");
    expect(apiMock.safety).toHaveBeenCalled();
  });

  it("keeps a manual analysis from starting while blocked", async () => {
    installDefaultApi(FIXTURE_SEARCH, blocked());
    const pipeline = await searched();
    pipeline.actions.analyzeOne(SINGLE_ID);
    await advance(10_000);
    expect(apiMock.analyze).not.toHaveBeenCalled();
    expect(pipeline.store.get().aiBlocked).toBe("Paid AI calls are paused until tomorrow.");
  });
});

describe("stop", () => {
  it("marks running stages and queued/running safety runs stopped", async () => {
    const gate = deferred<never>();
    apiMock.areas.mockReturnValue(gate.promise);
    apiMock.geo.mockReturnValue(gate.promise);
    apiMock.analyses.mockReturnValue(gate.promise);
    const pipeline = await searched();
    expect(pipeline.store.get().areasStage.state).toBe("running");
    pipeline.actions.stop();
    const state = pipeline.store.get();
    expect(state.areasStage.state).toBe("stopped");
    expect(state.geoStage.state).toBe("stopped");
    expect(state.lookupStage.state).toBe("stopped");
    expect(state.autoOpen).toBe(false);
  });

  it("removes queued and running jobs and ignores late answers", async () => {
    const gate = deferred<void>();
    apiMock.analyze.mockImplementation(async (payload: { item: SearchListing }) => {
      await gate.promise;
      return { analysis: fixtureAnalysisFor(payload.item), cached: false };
    });
    const pipeline = await searched();
    expect(Object.values(pipeline.store.get().jobs).some((j) => j.state === "running")).toBe(true);
    pipeline.actions.stop();
    expect(pipeline.store.get().jobs).toEqual({});
    gate.resolve();
    await advance(1_000);
    expect(pipeline.store.get().analyses).toEqual({});
    expect(pipeline.store.get().jobs).toEqual({});
    expect(apiMock.analyze).toHaveBeenCalledTimes(FIXTURE_STATUS_DEMO.limits.analyzeConcurrency);
  });

  it("stops safety runs that are queued or running, and keeps finished ones", async () => {
    const gate = deferred<void>();
    apiMock.safety.mockImplementation(async (area: ListingArea) => {
      await gate.promise;
      return fixtureSafetyResponse(area.area.key);
    });
    const pipeline = await searched();
    expect(Object.values(pipeline.store.get().safetyRuns).some((r) => r.state === "running")).toBe(true);
    pipeline.actions.stop();
    const runs = Object.values(pipeline.store.get().safetyRuns);
    expect(runs.length).toBeGreaterThan(2);
    expect(runs.every((r) => r.state === "stopped")).toBe(true);
    gate.resolve();
    await advance(1_000);
    expect(pipeline.store.get().safety).toEqual({});
    // Stopped queued areas were not started afterwards.
    expect(apiMock.safety).toHaveBeenCalledTimes(2);
  });

  it("returns a running search to idle", async () => {
    const gate = deferred<SearchResponse>();
    apiMock.search.mockReturnValue(gate.promise);
    const pipeline = await started();
    const searching = pipeline.actions.search();
    expect(pipeline.store.get().search.phase).toBe("running");
    pipeline.actions.stop();
    expect(pipeline.store.get().search.phase).toBe("idle");
    gate.resolve(FIXTURE_SEARCH);
    await searching;
    await advance();
    expect(pipeline.store.get().search.response).toBeNull();
    expect(apiMock.areas).not.toHaveBeenCalled();
  });
});

describe("unauthorized", () => {
  const unauthorized = () => fail("unauthorized", "Please sign in.");

  it("redirects to the login page when the status call is unauthorized", async () => {
    apiMock.status.mockRejectedValue(unauthorized());
    const pipeline = await started();
    expect(pipeline.store.get().loginRedirect).toBe("/login?next=/");
  });

  it("redirects when the search is unauthorized", async () => {
    apiMock.search.mockRejectedValue(unauthorized());
    const pipeline = await searched();
    expect(pipeline.store.get().loginRedirect).toBe("/login?next=/");
  });

  it.each(["areas", "geo", "analyses", "safety", "analyze"] as const)("redirects when /api/%s is unauthorized", async (name) => {
    apiMock[name].mockRejectedValue(unauthorized());
    const pipeline = await searched();
    await advance(10_000);
    expect(pipeline.store.get().loginRedirect).toBe("/login?next=/");
  });

  it("does not set a redirect for other failures", async () => {
    apiMock.search.mockRejectedValue(fail("internal", "boom"));
    const pipeline = await searched();
    expect(pipeline.store.get().loginRedirect).toBeNull();
    expect(pipeline.store.get().search).toEqual({ phase: "failed", error: "boom", response: null });
  });
});

describe("search and status", () => {
  it("adopts the server defaults when nothing was restored from the browser", async () => {
    const pipeline = await started();
    const state = pipeline.store.get();
    expect(state.status.phase).toBe("ready");
    expect(state.params).toEqual(FIXTURE_STATUS_DEMO.defaults.search);
    expect(state.settings).toEqual(FIXTURE_STATUS_DEMO.defaults.filters);
    expect(state.aiBlocked).toBeNull();
  });

  it("searches with the current params and the abort signal", async () => {
    const pipeline = await started();
    const params = { ...FIXTURE_STATUS_DEMO.defaults.search, zip: "44060" };
    pipeline.actions.setParams(params);
    await pipeline.actions.search();
    expect(apiMock.search.mock.calls[0][0]).toEqual(params);
    expect(apiMock.search.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("starts no follow-up stage for an empty result", async () => {
    installDefaultApi(responseWith([]));
    const pipeline = await searched();
    expect(pipeline.store.get().search.phase).toBe("done");
    expect(apiMock.areas).not.toHaveBeenCalled();
    expect(apiMock.geo).not.toHaveBeenCalled();
    expect(apiMock.analyses).not.toHaveBeenCalled();
  });

  it("clears the previous run when a new search starts", async () => {
    const pipeline = await searched();
    await advance(1_000);
    expect(Object.keys(pipeline.store.get().analyses).length).toBeGreaterThan(0);
    const gate = deferred<SearchResponse>();
    apiMock.search.mockReturnValue(gate.promise);
    const second = pipeline.actions.search();
    const state = pipeline.store.get();
    expect(state.analyses).toEqual({});
    expect(state.areas).toEqual({});
    expect(state.safety).toEqual({});
    expect(state.jobs).toEqual({});
    gate.resolve(responseWith([]));
    await second;
  });
});

describe("stop interrupts waits", () => {
  it("frees the safety slots at once when stopped during a rate-limit wait, and the old runs stay silent", async () => {
    apiMock.safety
      .mockRejectedValueOnce(fail("rate_limited", "busy", 20))
      .mockRejectedValueOnce(fail("rate_limited", "busy", 20));
    const pipeline = await searched();
    const areaKeys = new Set(Object.values(FIXTURE_AREAS).map((a) => a.area.key));
    expect(areaKeys.size).toBeGreaterThan(2);
    expect(apiMock.safety).toHaveBeenCalledTimes(2);
    const waiting = safetyCalls().map((c) => c.area.area.key);

    pipeline.actions.stop();
    await advance(10);
    expect(Object.values(pipeline.store.get().safetyRuns).every((r) => r.state === "stopped")).toBe(true);

    pipeline.actions.resume();
    // Far less than the 20 s wait: the stopped runs must have given their slots back.
    await advance(10);
    const resumed = safetyCalls().slice(2).map((c) => c.area.area.key);
    expect(resumed).toEqual(expect.arrayContaining(waiting));
    expect(resumed.length).toBeGreaterThanOrEqual(2);

    await advance(60_000);
    const state = pipeline.store.get();
    expect(Object.values(state.safetyRuns).every((r) => r.state === "done")).toBe(true);
    expect(Object.keys(state.safety).sort()).toEqual([...areaKeys].sort());
    // The old runs sent nothing more after their wait.
    expect(apiMock.safety).toHaveBeenCalledTimes(2 + areaKeys.size);
  });

  it("removes the job and sends no further request when stopped during an analysis rate-limit wait", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    apiMock.analyze.mockRejectedValue(fail("rate_limited", "slow down", 30));
    const pipeline = await searched();
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
    expect(pipeline.store.get().jobs[SINGLE_ID].state).toBe("waiting");
    pipeline.actions.stop();
    expect(pipeline.store.get().jobs).toEqual({});
    await advance(120_000);
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
    expect(pipeline.store.get().jobs).toEqual({});
    expect(pipeline.store.get().analyses).toEqual({});
  });

  it("sends no automatic retry when stopped during the pause before it", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    apiMock.analyze.mockRejectedValue(fail("upstream_error", "down"));
    const pipeline = await searched();
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
    pipeline.actions.stop();
    await advance(10_000);
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
    expect(pipeline.store.get().jobs).toEqual({});
  });
});

describe("research again survives stop and failure", () => {
  it("is sent again on Resume after Stop while the refresh was running", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    const pipeline = await searched();
    const assessedAt = pipeline.store.get().safety[SINGLE_AREA_KEY].assessedAt;
    const pending = deferred<never>();
    apiMock.safety.mockReturnValueOnce(pending.promise);
    pipeline.actions.retrySafety(SINGLE_AREA_KEY, { refresh: true });
    await advance();
    expect(safetyCalls()[1].options.refresh).toBe(true);
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY].state).toBe("running");

    pipeline.actions.stop();
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY].state).toBe("stopped");
    pipeline.actions.resume();
    await advance();
    const calls = safetyCalls();
    expect(calls).toHaveLength(3);
    expect(calls[2].options.refresh).toBe(true);
    expect(calls[2].options.replaces).toBe(assessedAt);
  });

  it("is sent as a refresh on Resume when it was only queued at Stop", async () => {
    const pipeline = await searched();
    await advance(1_000);
    const keys = [...new Set(Object.values(FIXTURE_AREAS).map((a) => a.area.key))];
    expect(keys.length).toBeGreaterThan(2);
    const before = apiMock.safety.mock.calls.length;
    const gate = deferred<void>();
    // Like the real client, a request that is aborted ends with an AbortError.
    apiMock.safety.mockImplementation(
      (area: ListingArea, options: { signal: AbortSignal }) =>
        new Promise((resolve, reject) => {
          options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
          void gate.promise.then(() => resolve(fixtureSafetyResponse(area.area.key)));
        }),
    );
    const [a, b, c] = keys;
    for (const key of [a, b, c]) pipeline.actions.retrySafety(key, { refresh: true });
    await advance();
    expect(apiMock.safety.mock.calls.length - before).toBe(2);
    expect(pipeline.store.get().safetyRuns[c].state).toBe("queued");

    pipeline.actions.stop();
    apiMock.safety.mockImplementation(async (area: ListingArea) => fixtureSafetyResponse(area.area.key));
    pipeline.actions.resume();
    await advance(100);
    const resumed = safetyCalls().slice(before + 2);
    const byKey = new Map(resumed.map((r) => [r.area.area.key, r.options]));
    for (const key of [a, b, c]) {
      expect(byKey.get(key)?.refresh, `refresh for ${key}`).toBe(true);
      expect(byKey.get(key)?.replaces).toBe(FIXTURE_SAFETY[key].assessedAt);
    }
  });

  it("retries a failed refresh as a refresh, and a plain retry is plain again once it succeeded", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    const pipeline = await searched();
    const assessedAt = pipeline.store.get().safety[SINGLE_AREA_KEY].assessedAt;
    apiMock.safety.mockRejectedValueOnce(fail("ai_error", "research broke"));
    pipeline.actions.retrySafety(SINGLE_AREA_KEY, { refresh: true });
    await advance();
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY]).toEqual({ state: "failed", message: "research broke", ownRetry: true });
    // The assessment from before stays on screen.
    expect(pipeline.store.get().safety[SINGLE_AREA_KEY].assessedAt).toBe(assessedAt);

    pipeline.actions.retrySafety(SINGLE_AREA_KEY);
    await advance();
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY].state).toBe("done");
    let calls = safetyCalls();
    expect(calls).toHaveLength(3);
    expect(calls[2].options.refresh).toBe(true);
    expect(calls[2].options.replaces).toBe(assessedAt);

    pipeline.actions.retrySafety(SINGLE_AREA_KEY);
    await advance();
    calls = safetyCalls();
    expect(calls).toHaveLength(4);
    expect(calls[3].options.refresh).toBeUndefined();
    expect(calls[3].options.replaces).toBeUndefined();
  });

  it("is forgotten by a new search", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    const pipeline = await searched();
    apiMock.safety.mockRejectedValueOnce(fail("ai_error", "research broke"));
    pipeline.actions.retrySafety(SINGLE_AREA_KEY, { refresh: true });
    await advance();
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY].state).toBe("failed");
    await searched(pipeline);
    const calls = safetyCalls();
    expect(calls).toHaveLength(3);
    expect(calls[2].options.refresh).toBeUndefined();
    expect(calls[2].options.replaces).toBeUndefined();
  });

  it("is forgotten by signing out", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    apiMock.logout.mockResolvedValue(undefined);
    const pipeline = await searched();
    apiMock.safety.mockRejectedValueOnce(fail("ai_error", "research broke"));
    pipeline.actions.retrySafety(SINGLE_AREA_KEY, { refresh: true });
    await advance();
    await pipeline.actions.signOut();
    await searched(pipeline);
    const calls = safetyCalls();
    expect(calls).toHaveLength(3);
    expect(calls[2].options.refresh).toBeUndefined();
  });
});

describe("a failed research again and the bulk retry", () => {
  const safetyCell = (pipeline: Pipeline) => {
    const state = pipeline.store.get();
    return buildFunnelCells(state, selectDerived(state), pipeline.actions).find((cell) => cell.id === "safety");
  };

  it.each(["ai_error", "ai_refused", "internal"] as const)(
    "is not repeated by Resume after %s (it may have been charged), only by its own Retry",
    async (code) => {
      installDefaultApi(SINGLE_RESPONSE);
      const pipeline = await searched();
      const assessedAt = pipeline.store.get().safety[SINGLE_AREA_KEY].assessedAt;
      apiMock.safety.mockRejectedValueOnce(fail(code, "research broke"));
      pipeline.actions.retrySafety(SINGLE_AREA_KEY, { refresh: true });
      await advance();
      expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY]).toMatchObject({ state: "failed", ownRetry: true });
      expect(safetyCalls()).toHaveLength(2);

      pipeline.actions.resume();
      await advance(5_000);
      expect(safetyCalls()).toHaveLength(2);
      expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY].state).toBe("failed");

      // Stop and Resume do not change that either.
      pipeline.actions.stop();
      pipeline.actions.resume();
      await advance(5_000);
      expect(safetyCalls()).toHaveLength(2);

      pipeline.actions.retrySafety(SINGLE_AREA_KEY);
      await advance();
      const calls = safetyCalls();
      expect(calls).toHaveLength(3);
      expect(calls[2].options.refresh).toBe(true);
      expect(calls[2].options.replaces).toBe(assessedAt);
      expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY]).toEqual({ state: "done" });
    },
  );

  it("is not repeated by Resume when the answer never arrived: the server may have carried on and paid", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    const pipeline = await searched();
    const assessedAt = pipeline.store.get().safety[SINGLE_AREA_KEY].assessedAt;
    // The request and its one automatic retry both fail before an answer comes back.
    apiMock.safety.mockRejectedValueOnce(fail("network", "offline")).mockRejectedValueOnce(fail("network", "offline"));
    pipeline.actions.retrySafety(SINGLE_AREA_KEY, { refresh: true });
    await advance(10_000);
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY]).toMatchObject({ state: "failed", ownRetry: true });
    expect(safetyCalls()).toHaveLength(3);
    expect(safetyCell(pipeline)?.retry).toBeUndefined();

    pipeline.actions.resume();
    await advance(5_000);
    expect(safetyCalls()).toHaveLength(3);

    pipeline.actions.retrySafety(SINGLE_AREA_KEY);
    await advance();
    const calls = safetyCalls();
    expect(calls).toHaveLength(4);
    expect(calls[3].options.refresh).toBe(true);
    expect(calls[3].options.replaces).toBe(assessedAt);
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY]).toEqual({ state: "done" });
  });

  it("leaves a first research whose answer never arrived to Resume", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    apiMock.safety.mockRejectedValueOnce(fail("network", "offline")).mockRejectedValueOnce(fail("network", "offline"));
    const pipeline = await searched();
    await advance(10_000);
    const run = pipeline.store.get().safetyRuns[SINGLE_AREA_KEY];
    expect(run.state).toBe("failed");
    expect(run.ownRetry).toBeUndefined();
    expect(safetyCell(pipeline)?.retry).toBeDefined();
  });

  it("still counts the area as assessed in the funnel, with nothing to retry there", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    const pipeline = await searched();
    apiMock.safety.mockRejectedValueOnce(fail("ai_error", "research broke"));
    pipeline.actions.retrySafety(SINGLE_AREA_KEY, { refresh: true });
    await advance();
    const cell = safetyCell(pipeline);
    expect(cell?.state).toBe("done");
    expect(cell?.detail).toMatch(/^1 area assessed/);
    expect(cell?.retry).toBeUndefined();
  });

  it.each(["not_configured", "rate_limited", "upstream_error"] as const)(
    "is repeated by Resume, as a refresh, after %s: nothing can have been charged",
    async (code) => {
      installDefaultApi(SINGLE_RESPONSE);
      const pipeline = await searched();
      const assessedAt = pipeline.store.get().safety[SINGLE_AREA_KEY].assessedAt;
      apiMock.safety.mockRejectedValue(fail(code, "not now", 1));
      pipeline.actions.retrySafety(SINGLE_AREA_KEY, { refresh: true });
      // Long enough for the automatic waits and retries of every code to run out.
      await advance(60_000);
      const run = pipeline.store.get().safetyRuns[SINGLE_AREA_KEY];
      expect(run.state).toBe("failed");
      expect(run.ownRetry).toBeUndefined();
      const cell = safetyCell(pipeline);
      expect(cell?.state).toBe("failed");
      expect(cell?.retry).toBeDefined();

      const before = safetyCalls().length;
      apiMock.safety.mockImplementation(async (area: ListingArea) => fixtureSafetyResponse(area.area.key));
      cell?.retry?.run();
      await advance();
      const calls = safetyCalls();
      expect(calls).toHaveLength(before + 1);
      expect(calls[before].options.refresh).toBe(true);
      expect(calls[before].options.replaces).toBe(assessedAt);
      expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY]).toEqual({ state: "done" });
    },
  );

  it("leaves a first research that failed with an AI error to Resume: there is nothing else on screen for that area", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    apiMock.safety.mockRejectedValueOnce(fail("ai_error", "research broke"));
    const pipeline = await searched();
    const run = pipeline.store.get().safetyRuns[SINGLE_AREA_KEY];
    expect(run).toEqual({ state: "failed", message: "research broke" });
    expect(safetyCell(pipeline)).toMatchObject({ state: "failed", detail: "1 area not researched" });

    pipeline.actions.resume();
    await advance();
    const calls = safetyCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1].options.refresh).toBeUndefined();
    expect(pipeline.store.get().safetyRuns[SINGLE_AREA_KEY]).toEqual({ state: "done" });
  });
});

describe("areas that resolve later", () => {
  // Two listings in one area; the second is placed only on a later attempt.
  const key = "sample|harborview";
  const [first, second] = FIXTURE_SEARCH.listings.filter((l) => FIXTURE_AREAS[l.listing.id].area.key === key).map((l) => l.listing.id);
  const response = responseWith([itemById(first), itemById(second)]);

  async function searchedWithOneUnplaced(): Promise<Pipeline> {
    installDefaultApi(response);
    apiMock.areas.mockImplementationOnce(async () => ({ results: { [first]: FIXTURE_AREAS[first] }, warnings: [] }));
    const pipeline = await searched();
    expect(pipeline.store.get().areas[second]).toBeUndefined();
    expect(pipeline.store.get().safetyRuns[key]).toEqual({ state: "done" });
    return pipeline;
  }

  it("do not research an area again that already has its answer, even after Stop", async () => {
    const pipeline = await searchedWithOneUnplaced();
    expect(safetyCalls()).toHaveLength(1);
    pipeline.actions.stop();
    pipeline.actions.retryAreas();
    await advance();
    expect(pipeline.store.get().areas[second]).toBeDefined();
    expect(safetyCalls()).toHaveLength(1);
    expect(pipeline.store.get().safetyRuns[key]).toEqual({ state: "done" });
  });

  it("do not start a failed research again on their own: not a plain one, and not a research again", async () => {
    const pipeline = await searchedWithOneUnplaced();
    apiMock.safety.mockRejectedValueOnce(fail("ai_error", "research broke"));
    pipeline.actions.retrySafety(key, { refresh: true });
    await advance();
    expect(pipeline.store.get().safetyRuns[key]).toMatchObject({ state: "failed", ownRetry: true });
    expect(safetyCalls()).toHaveLength(2);

    pipeline.actions.stop();
    pipeline.actions.retryAreas();
    await advance(5_000);
    expect(pipeline.store.get().areas[second]).toBeDefined();
    expect(safetyCalls()).toHaveLength(2);
    expect(pipeline.store.get().safetyRuns[key].state).toBe("failed");
  });

  it("do pick a stopped research up again", async () => {
    installDefaultApi(response);
    apiMock.areas.mockImplementationOnce(async () => ({ results: { [first]: FIXTURE_AREAS[first] }, warnings: [] }));
    const pending = deferred<never>();
    apiMock.safety.mockReturnValueOnce(pending.promise);
    const pipeline = await searched();
    expect(pipeline.store.get().safetyRuns[key].state).toBe("running");
    pipeline.actions.stop();
    expect(pipeline.store.get().safetyRuns[key].state).toBe("stopped");
    pipeline.actions.retryAreas();
    await advance();
    expect(safetyCalls()).toHaveLength(2);
    expect(pipeline.store.get().safetyRuns[key]).toEqual({ state: "done" });
  });
});

describe("a block that lifts by itself", () => {
  const blockedFor = (seconds: number | null) =>
    statusWith({
      ai: { configured: true, model: "fixture-model", blockedReason: "Property analysis is paused for about 2 more minutes.", recheckAfterSeconds: seconds },
    });
  const open = () => statusWith({ ai: { configured: true, model: "fixture-model", blockedReason: null, recheckAfterSeconds: null } });

  it("asks the server again when the pause should be over, and unblocks without a click", async () => {
    apiMock.status.mockResolvedValueOnce(blockedFor(120));
    apiMock.status.mockResolvedValue(open());
    const pipeline = await started();
    expect(pipeline.store.get().aiBlocked).toMatch(/paused/);
    expect(apiMock.status).toHaveBeenCalledTimes(1);

    await advance(119_000);
    expect(apiMock.status).toHaveBeenCalledTimes(1);
    await advance(5_000);
    expect(apiMock.status).toHaveBeenCalledTimes(2);
    expect(pipeline.store.get().aiBlocked).toBeNull();
    // Unblocked: nothing further to ask.
    await advance(3_600_000);
    expect(apiMock.status).toHaveBeenCalledTimes(2);
  });

  it("keeps asking at the times the server gives while the block lasts", async () => {
    apiMock.status.mockResolvedValueOnce(blockedFor(120));
    apiMock.status.mockResolvedValueOnce(blockedFor(30));
    apiMock.status.mockResolvedValue(open());
    const pipeline = await started();
    await advance(123_000);
    expect(apiMock.status).toHaveBeenCalledTimes(2);
    expect(pipeline.store.get().aiBlocked).toMatch(/paused/);
    await advance(33_000);
    expect(apiMock.status).toHaveBeenCalledTimes(3);
    expect(pipeline.store.get().aiBlocked).toBeNull();
  });

  it("keeps quiet when its own check fails, and asks again a minute later", async () => {
    apiMock.status.mockReset();
    apiMock.status.mockResolvedValueOnce(blockedFor(120));
    apiMock.status.mockRejectedValueOnce(fail("network", "offline"));
    apiMock.status.mockResolvedValue(open());
    const pipeline = await started();
    const before = pipeline.store.get().status;
    await advance(123_000);
    expect(apiMock.status).toHaveBeenCalledTimes(2);
    // Nothing on screen changed: no error banner, the same status object, still blocked.
    expect(pipeline.store.get().status).toBe(before);
    expect(pipeline.store.get().status).toMatchObject({ phase: "ready", error: null });
    expect(pipeline.store.get().aiBlocked).toMatch(/paused/);

    await advance(59_000);
    expect(apiMock.status).toHaveBeenCalledTimes(2);
    await advance(4_000);
    expect(apiMock.status).toHaveBeenCalledTimes(3);
    expect(pipeline.store.get().aiBlocked).toBeNull();
  });

  it("shows the error when a check the user asked for fails, and keeps the last known status", async () => {
    apiMock.status.mockReset();
    apiMock.status.mockResolvedValueOnce(blockedFor(null));
    apiMock.status.mockRejectedValueOnce(fail("network", "offline"));
    const pipeline = await started();
    await pipeline.actions.loadStatus();
    const status = pipeline.store.get().status;
    expect(status.phase).toBe("error");
    expect(status.error).toBeTruthy();
    expect(status.data).not.toBeNull();
    expect(pipeline.store.get().aiBlocked).toMatch(/paused/);
  });

  it("does not poll for a block the server gives no time for", async () => {
    apiMock.status.mockResolvedValue(blockedFor(null));
    const pipeline = await started();
    await advance(24 * 3_600_000);
    expect(apiMock.status).toHaveBeenCalledTimes(1);
    expect(pipeline.store.get().aiBlocked).toMatch(/paused/);
  });

  it("asks again after an analysis was refused with a time (a pause or a used-up allowance)", async () => {
    installDefaultApi(SINGLE_RESPONSE, open());
    apiMock.analyze.mockRejectedValueOnce(fail("not_configured", "Property analysis is paused for about 5 more minutes.", 300));
    const pipeline = await searched();
    expect(pipeline.store.get().aiBlocked).toMatch(/paused/);
    const asked = apiMock.status.mock.calls.length;
    await advance(299_000);
    expect(apiMock.status).toHaveBeenCalledTimes(asked);
    await advance(5_000);
    expect(apiMock.status).toHaveBeenCalledTimes(asked + 1);
    expect(pipeline.store.get().aiBlocked).toBeNull();
    // Unblocking does not restart the queue by itself; that stays the user's call.
    await advance(60_000);
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
  });

  it("does not ask again after a refusal without a time (a missing key, for example)", async () => {
    installDefaultApi(SINGLE_RESPONSE, open());
    apiMock.analyze.mockRejectedValueOnce(fail("not_configured", "The AI provider rejected the API key."));
    const pipeline = await searched();
    const asked = apiMock.status.mock.calls.length;
    await advance(3_600_000);
    expect(apiMock.status).toHaveBeenCalledTimes(asked);
    expect(pipeline.store.get().aiBlocked).toMatch(/rejected the API key/);
  });

  it("stops asking after sign-out", async () => {
    apiMock.status.mockResolvedValue(blockedFor(120));
    apiMock.logout.mockResolvedValue(undefined);
    const pipeline = await started();
    await pipeline.actions.signOut();
    await advance(600_000);
    expect(apiMock.status).toHaveBeenCalledTimes(1);
  });

  it("cancels the automatic run that a block held up: once the block lifts, analyses wait to be asked for", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    apiMock.status.mockReset();
    apiMock.status.mockResolvedValueOnce(blockedFor(120));
    apiMock.status.mockResolvedValue(open());
    const pipeline = await searched();
    expect(pipeline.store.get().aiBlocked).toMatch(/paused/);
    expect(pipeline.store.get().autoOpen).toBe(false);
    expect(selectDerived(pipeline.store.get()).unapproved.map((l) => l.listing.id)).toEqual([SINGLE_ID]);

    await advance(125_000);
    expect(pipeline.store.get().aiBlocked).toBeNull();
    await advance(3_600_000);
    expect(apiMock.analyze).not.toHaveBeenCalled();
    expect(pipeline.store.get().jobs).toEqual({});

    pipeline.actions.analyzeMore();
    await advance();
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
  });

  it("leaves the automatic run alone when the block lifts before any property was ready for it", async () => {
    installDefaultApi(SINGLE_RESPONSE);
    apiMock.status.mockReset();
    apiMock.status.mockResolvedValueOnce(blockedFor(5));
    apiMock.status.mockResolvedValue(open());
    // The area lookup is still running while the block lifts.
    const gate = deferred<void>();
    apiMock.areas.mockImplementation(async (items: SearchListing[]) => {
      await gate.promise;
      return { results: Object.fromEntries(items.map((i) => [i.listing.id, FIXTURE_AREAS[i.listing.id]])), warnings: [] };
    });
    const pipeline = await started();
    expect(pipeline.store.get().aiBlocked).toMatch(/paused/);
    void pipeline.actions.search();
    await advance(8_000);
    expect(pipeline.store.get().aiBlocked).toBeNull();
    expect(pipeline.store.get().autoOpen).toBe(true);
    expect(apiMock.analyze).not.toHaveBeenCalled();

    gate.resolve();
    await advance(100);
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
  });

  it("ends the automatic run when every check is done and nothing could be analyzed because of the block", async () => {
    // No eligible listing at all: the run has nothing to wait for either way.
    const excluded = FIXTURE_SEARCH.listings.find((l) => !ELIGIBLE_IDS.includes(l.listing.id)) as SearchListing;
    installDefaultApi(responseWith([excluded]), blockedFor(null));
    const pipeline = await searched();
    await advance(1_000);
    expect(selectDerived(pipeline.store.get()).checksSettled).toBe(true);
    expect(pipeline.store.get().autoOpen).toBe(false);
    expect(apiMock.analyze).not.toHaveBeenCalled();
  });

  it("a manual analysis while blocked queues nothing and asks the server whether the block still stands", async () => {
    installDefaultApi(SINGLE_RESPONSE, blockedFor(null));
    const pipeline = await searched();
    const asked = apiMock.status.mock.calls.length;
    apiMock.status.mockResolvedValue(open());
    pipeline.actions.analyzeOne(SINGLE_ID);
    expect(pipeline.store.get().jobs[SINGLE_ID]).toBeUndefined();
    await advance();
    expect(apiMock.status).toHaveBeenCalledTimes(asked + 1);
    expect(pipeline.store.get().aiBlocked).toBeNull();
    expect(apiMock.analyze).not.toHaveBeenCalled();

    // The block is gone: the next request runs.
    pipeline.actions.analyzeOne(SINGLE_ID);
    await advance();
    expect(apiMock.analyze).toHaveBeenCalledTimes(1);
  });
});

describe("analyses in flight after stop", () => {
  it("does not start extra analyses when aborted runs finish after a newer run took their listings", async () => {
    const limit = FIXTURE_STATUS_DEMO.limits.analyzeConcurrency;
    const pending: { id: string; resolve: () => void; reject: (e: unknown) => void }[] = [];
    apiMock.analyze.mockImplementation(
      (payload: { item: SearchListing }) =>
        new Promise((resolve, reject) => {
          pending.push({
            id: payload.item.listing.id,
            resolve: () => resolve({ analysis: fixtureAnalysisFor(payload.item), cached: false }),
            reject,
          });
        }),
    );
    const pipeline = await searched();
    expect(pending).toHaveLength(limit);
    const oldRuns = pending.splice(0);

    pipeline.actions.stop();
    expect(pipeline.store.get().jobs).toEqual({});
    // A newer run takes the same listings, up to the limit.
    for (const old of oldRuns) pipeline.actions.analyzeOne(old.id);
    await advance();
    expect(pending).toHaveLength(limit);
    expect(apiMock.analyze).toHaveBeenCalledTimes(limit * 2);
    // One more listing waits for a free slot.
    const extra = ELIGIBLE_IDS.find((id) => !oldRuns.some((o) => o.id === id)) as string;
    pipeline.actions.analyzeOne(extra);
    await advance();
    expect(apiMock.analyze).toHaveBeenCalledTimes(limit * 2);
    expect(pipeline.store.get().jobs[extra].state).toBe("queued");

    // The old requests settle late. Their finishing must not free the newer run's slots.
    for (const old of oldRuns) old.reject(new DOMException("Aborted", "AbortError"));
    await advance(100);
    expect(apiMock.analyze).toHaveBeenCalledTimes(limit * 2);
    expect(pipeline.store.get().jobs[extra].state).toBe("queued");

    // Once a newer request finishes, the waiting listing starts.
    pending[0].resolve();
    await advance(100);
    expect(apiMock.analyze).toHaveBeenCalledTimes(limit * 2 + 1);
  });
});
