/**
 * Orchestrates the browser side of the pipeline. All network calls go through
 * the typed `api` client; filtering is derived in `selectDerived` with the
 * shared `evaluateAll`, so slider and override changes never touch the network.
 */
import { api, ApiClientError } from "../lib/api/client";
import { AREAS_BATCH_SIZE, ANALYSES_LOOKUP_MAX, GEO_BATCH_SIZE, type SearchResponse } from "../lib/api/contracts";
import { chunk, mapLimit, sleep } from "../lib/util/async";
import { byAnalysisPriority, isEligible, needsSafetyRetry, type AnalysisJob } from "../lib/ui/derive";
import { cacheAnalysis, loadCachedAnalyses, saveOverrides, saveParams, saveSettings } from "../lib/ui/storage";
import type {
  FilterSettings,
  ListingArea,
  PropertyAnalysis,
  SafetyOverride,
  SearchListing,
  SearchParams,
} from "../lib/types";
import { createStore, idleStage, initialState, selectDerived, type PipelineState, type Store } from "./pipeline-store";

const SAFETY_CONCURRENCY = 2;
const DEFAULT_RETRY_SECONDS = 20;
const MAX_RATE_LIMIT_RETRIES = 3;

export interface PipelineActions {
  start(): () => void;
  loadStatus(): Promise<void>;
  setParams(params: SearchParams): void;
  setSettings(settings: FilterSettings): void;
  setOverride(areaKey: string, override: SafetyOverride | null): void;
  search(): Promise<void>;
  stop(): void;
  retryAreas(): void;
  retryGeo(): void;
  /** Run the safety check of one area again; `refresh` researches it anew instead of reusing the stored result. */
  retrySafety(areaKey: string, options?: { refresh?: boolean }): void;
  /** Re-run every check that has not completed (after Stop or failures). */
  resume(): void;
  /** Start analyses for every eligible, never-analyzed listing (explicit user action). */
  analyzeMore(): void;
  analyzeOne(listingId: string, options?: { force?: boolean }): void;
  signOut(): Promise<void>;
}

export interface Pipeline {
  store: Store<PipelineState>;
  actions: PipelineActions;
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function describe(error: unknown): { code: string; message: string; retryAfterSeconds?: number } {
  if (error instanceof ApiClientError) {
    return { code: error.code, message: error.message, retryAfterSeconds: error.retryAfterSeconds };
  }
  return { code: "internal", message: error instanceof Error ? error.message : "Something went wrong." };
}

/** Failures of a free data lookup that usually pass on their own. */
const RETRY_FREE_CALL: readonly string[] = ["network", "upstream_error", "internal"];
/**
 * For calls that can spend money (safety research, property analysis): only a
 * dropped connection, or a failure the server reports before any paid work.
 * The server runs one paid job per item and hands a retry its result. An AI
 * failure (`ai_error`) or an unexplained server error is never repeated
 * automatically, because the failed attempt may already have been billed.
 */
const RETRY_PAID_CALL: readonly string[] = ["network", "upstream_error"];
/**
 * Failures after which the paid work may already have been charged. "network" is among them:
 * the answer never arrived, and the server may have carried on and failed after paying.
 */
const MAY_BE_CHARGED: readonly string[] = ["ai_error", "ai_refused", "internal", "network"];
/** After a background status check that failed, look again this soon. */
const RECHECK_AFTER_ERROR_SECONDS = 60;

/** One automatic retry for the failure codes in `codes`. */
async function withRetry<T>(fn: () => Promise<T>, signal: AbortSignal, codes: readonly string[] = RETRY_FREE_CALL): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ApiClientError && codes.includes(error.code) && !signal.aborted) {
      await sleep(1200, signal);
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      return fn();
    }
    throw error;
  }
}

export function createPipeline(): Pipeline {
  const store = createStore<PipelineState>(initialState());
  let controller = new AbortController();
  let statusController: AbortController | null = null;
  /** Looks at the status again once a block that lifts by itself (a pause, the daily allowance) should be over. */
  let recheckTimer: ReturnType<typeof setTimeout> | null = null;
  /** Analyses in flight, each with the signal of the run that started it. */
  const inflight = new Map<string, AbortSignal>();
  const safetyQueue: string[] = [];
  const safetySource = new Map<string, ListingArea>();
  /**
   * Areas whose next safety run should research anew ("Research again"). The
   * wish stands until a run completes: a run that is stopped or fails leaves
   * it in place, so Resume or Retry does what was asked instead of handing
   * back the stored result.
   */
  const safetyRefresh = new Set<string>();
  let safetyActive = 0;
  let scheduling = false;
  let unsubscribe: (() => void) | null = null;

  const get = store.get;
  const set = store.set;

  /** Cancel everything in flight. Results on screen, and what the user asked to redo, are kept. */
  function abortAll(): void {
    controller.abort();
    controller = new AbortController();
    inflight.clear();
    safetyQueue.length = 0;
    safetySource.clear();
  }

  /** Handles errors common to every call; returns true when it consumed the error. */
  function handleCommon(error: unknown): boolean {
    if (isAbort(error)) return true;
    if (error instanceof ApiClientError && error.code === "unauthorized") {
      set({ loginRedirect: "/login?next=/" });
      return true;
    }
    return false;
  }

  function setStage(name: "areasStage" | "geoStage" | "lookupStage", patch: Partial<PipelineState["areasStage"]>): void {
    set((s) => ({ [name]: { ...s[name], ...patch } }) as Partial<PipelineState>);
  }

  function addWarnings(extra: string[]): void {
    if (extra.length === 0) return;
    set((s) => ({ warnings: [...new Set([...s.warnings, ...extra])] }));
  }

  // ---- status ---------------------------------------------------------------

  /** Ask the server again in `seconds` whether AI calls are still blocked; null or 0 cancels a pending check. */
  function recheckLater(seconds: number | null | undefined): void {
    if (recheckTimer) clearTimeout(recheckTimer);
    recheckTimer = null;
    if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return;
    // A little late on purpose, and within what a timer can hold (the daily allowance can be most of a day away).
    const ms = Math.min((seconds + 2) * 1000, 2_000_000_000);
    recheckTimer = setTimeout(() => {
      recheckTimer = null;
      if (get().aiBlocked) void refreshStatus(true);
    }, ms);
  }

  async function loadStatus(): Promise<void> {
    return refreshStatus(false);
  }

  /**
   * Load the server's status. `background` marks the timer's own check: nobody asked for it, so
   * a failure shows nothing (no error banner, no search form resetting under the user's hands)
   * and the check is repeated a little later.
   */
  async function refreshStatus(background: boolean): Promise<void> {
    statusController?.abort();
    const ctl = new AbortController();
    statusController = ctl;
    if (!background) {
      set((s) => ({ status: { ...s.status, phase: s.status.data ? s.status.phase : "loading", error: null } }));
    }
    try {
      const data = await api.status(ctl.signal);
      if (ctl.signal.aborted) return;
      set((s) => ({
        status: { phase: "ready", data, error: null },
        params: s.restored.params ? s.params : data.defaults.search,
        settings: s.restored.settings ? s.settings : data.defaults.filters,
        // The server says up front when paid AI calls are switched off; otherwise a working key clears an old block.
        aiBlocked: data.ai.blockedReason ?? (data.ai.configured ? null : s.aiBlocked),
      }));
      recheckLater(data.ai.blockedReason ? data.ai.recheckAfterSeconds : null);
    } catch (error) {
      if (handleCommon(error)) return;
      if (background && get().status.data) {
        if (get().aiBlocked) recheckLater(RECHECK_AFTER_ERROR_SECONDS);
        return;
      }
      set((s) => ({ status: { phase: "error", data: s.status.data, error: describe(error).message } }));
    }
  }

  // ---- areas ----------------------------------------------------------------

  function listingsById(): Map<string, SearchListing> {
    return new Map((get().search.response?.listings ?? []).map((l) => [l.listing.id, l]));
  }

  async function runAreas(ids: string[], signal: AbortSignal): Promise<void> {
    if (ids.length === 0) return;
    const byId = listingsById();
    setStage("areasStage", { state: "running", total: byId.size, done: Object.keys(get().areas).length, message: undefined });
    const failures: string[] = [];
    await mapLimit(chunk(ids, AREAS_BATCH_SIZE), 2, async (batch) => {
      // The signed listings themselves: the server takes place names only from data it issued.
      const items = batch.flatMap((id) => {
        const item = byId.get(id);
        return item ? [item] : [];
      });
      if (items.length === 0) return;
      try {
        const res = await withRetry(() => api.areas(items, signal), signal);
        if (signal.aborted) return;
        set((s) => ({ areas: { ...s.areas, ...res.results } }));
        addWarnings(res.warnings);
        for (const id of batch) if (!res.results[id]) failures.push("Some listings could not be placed in a municipality.");
        for (const la of Object.values(res.results)) enqueueSafety(la);
        setStage("areasStage", { done: Object.keys(get().areas).length });
      } catch (error) {
        if (handleCommon(error)) return;
        failures.push(describe(error).message);
      }
    });
    if (signal.aborted) return;
    setStage("areasStage", failures.length ? { state: "failed", message: failures[0] } : { state: "done" });
  }

  // ---- safety ---------------------------------------------------------------

  function enqueueSafety(la: ListingArea): void {
    const key = la.area.key;
    if (safetySource.has(key)) return;
    // This path is automatic. An area that already has its answer, or whose run failed, is left to Retry and Resume.
    const state = get().safetyRuns[key]?.state;
    if (state === "done" || state === "failed") return;
    safetySource.set(key, la);
    set((s) => ({ safetyRuns: { ...s.safetyRuns, [key]: { state: "queued" } } }));
    safetyQueue.push(key);
    pumpSafety();
  }

  function pumpSafety(): void {
    while (safetyActive < SAFETY_CONCURRENCY && safetyQueue.length > 0) {
      const key = safetyQueue.shift() as string;
      const la = safetySource.get(key);
      if (!la || get().safetyRuns[key]?.state !== "queued") continue;
      safetyActive++;
      void runSafety(key, la, controller.signal).finally(() => {
        safetyActive--;
        pumpSafety();
      });
    }
  }

  async function runSafety(key: string, la: ListingArea, signal: AbortSignal): Promise<void> {
    const refresh = safetyRefresh.has(key);
    // A fresh look replaces the assessment on screen; if someone else has already replaced it, theirs is returned.
    const replaces = refresh ? get().safety[key]?.assessedAt : undefined;
    set((s) => ({ safetyRuns: { ...s.safetyRuns, [key]: { state: "running", startedAt: Date.now() } } }));
    let waits = 0;
    for (;;) {
      try {
        const res = await withRetry(() => api.safety(la, { refresh: refresh || undefined, replaces, signal }), signal, RETRY_PAID_CALL);
        if (signal.aborted) return;
        if (refresh) safetyRefresh.delete(key);
        set((s) => ({
          safety: { ...s.safety, [key]: res.assessment },
          safetyRuns: { ...s.safetyRuns, [key]: { state: "done" } },
        }));
        return;
      } catch (error) {
        if (handleCommon(error)) return;
        const d = describe(error);
        // Another request is researching this area, or the AI provider asked for a pause.
        if (d.code === "rate_limited" && waits < MAX_RATE_LIMIT_RETRIES) {
          waits++;
          // Ends at once when the run is stopped, so a stopped run does not hold its slot.
          await sleep((d.retryAfterSeconds ?? DEFAULT_RETRY_SECONDS) * 1000, signal);
          if (signal.aborted) return;
          continue;
        }
        if (d.code === "invalid_signature") {
          markStale();
          return;
        }
        // A fresh look that may have been charged is repeated only by its own Retry button, never in bulk.
        const ownRetry = refresh && MAY_BE_CHARGED.includes(d.code);
        set((s) => ({
          safetyRuns: { ...s.safetyRuns, [key]: { state: "failed", message: d.message, ...(ownRetry ? { ownRetry } : {}) } },
        }));
        return;
      }
    }
  }

  // ---- geo ------------------------------------------------------------------

  async function runGeo(ids: string[], signal: AbortSignal): Promise<void> {
    if (ids.length === 0) return;
    const byId = listingsById();
    setStage("geoStage", { state: "running", total: byId.size, done: Object.keys(get().geo).length, message: undefined });
    const failures: string[] = [];
    await mapLimit(chunk(ids, GEO_BATCH_SIZE), 2, async (batch) => {
      const points = batch.flatMap((id) => {
        const l = byId.get(id)?.listing;
        return l ? [{ id, lat: l.location.lat, lng: l.location.lng }] : [];
      });
      try {
        const res = await withRetry(() => api.geo(points, signal), signal);
        if (signal.aborted) return;
        set((s) => ({ geo: { ...s.geo, ...res.results } }));
        addWarnings(res.warnings);
        setStage("geoStage", { done: Object.keys(get().geo).length });
      } catch (error) {
        if (handleCommon(error)) return;
        failures.push(describe(error).message);
      }
    });
    if (signal.aborted) return;
    setStage("geoStage", failures.length ? { state: "failed", message: failures[0] } : { state: "done" });
  }

  // ---- cached analyses --------------------------------------------------------

  function mergeAnalysis(existing: PropertyAnalysis | undefined, incoming: PropertyAnalysis, item: SearchListing | undefined): PropertyAnalysis {
    if (!existing) return incoming;
    const fp = item?.fingerprint;
    if (fp) {
      if (existing.fingerprint === fp && incoming.fingerprint !== fp) return existing;
      if (incoming.fingerprint === fp && existing.fingerprint !== fp) return incoming;
    }
    return incoming.analyzedAt >= existing.analyzedAt ? incoming : existing;
  }

  async function runLookup(ids: string[], signal: AbortSignal): Promise<void> {
    setStage("lookupStage", { state: "running", total: ids.length, done: 0, message: undefined });
    const byId = listingsById();
    try {
      for (const batch of chunk(ids, ANALYSES_LOOKUP_MAX)) {
        const res = await withRetry(() => api.analyses(batch, signal), signal);
        if (signal.aborted) return;
        set((s) => {
          const analyses = { ...s.analyses };
          for (const [id, a] of Object.entries(res.analyses)) analyses[id] = mergeAnalysis(analyses[id], a, byId.get(id));
          return { analyses };
        });
        for (const a of Object.values(res.analyses)) cacheAnalysis(a);
      }
      setStage("lookupStage", { state: "done", done: ids.length });
    } catch (error) {
      if (handleCommon(error)) return;
      // Non-fatal: the analyze endpoint is cached server-side too.
      setStage("lookupStage", { state: "failed", message: describe(error).message });
    }
  }

  // ---- search -----------------------------------------------------------------

  async function search(): Promise<void> {
    abortAll();
    safetyRefresh.clear();
    const signal = controller.signal;
    const params = get().params;
    saveParams(params);
    set({
      search: { phase: "running", error: null, response: null },
      areasStage: idleStage,
      geoStage: idleStage,
      lookupStage: idleStage,
      warnings: [],
      areas: {},
      safety: {},
      safetyRuns: {},
      geo: {},
      analyses: {},
      jobs: {},
      autoOpen: false,
      autoUsed: 0,
      staleResults: false,
      runStartedAt: Date.now(),
    });
    let response: SearchResponse;
    try {
      response = await api.search(params, { signal });
    } catch (error) {
      if (handleCommon(error)) return;
      set({ search: { phase: "failed", error: describe(error).message, response: null } });
      return;
    }
    if (signal.aborted) return;
    const ids = response.listings.map((l) => l.listing.id);
    set({
      search: { phase: "done", error: null, response },
      warnings: response.warnings,
      analyses: loadCachedAnalyses(ids),
      autoOpen: ids.length > 0,
    });
    if (ids.length === 0) return;
    void runAreas(ids, signal);
    void runGeo(ids, signal);
    void runLookup(ids, signal);
  }

  /** Signatures no longer verify: stop all work and ask the user to search again. */
  function markStale(): void {
    stop();
    set({ staleResults: true });
  }

  async function signOut(): Promise<void> {
    try {
      await api.logout();
    } catch {
      // Navigating to the login page is right either way.
    }
    abortAll();
    safetyRefresh.clear();
    recheckLater(null);
    set({ loginRedirect: "/login" });
  }

  function stop(): void {
    abortAll();
    set((s) => {
      const stopStage = <T extends { state: string }>(st: T): T => (st.state === "running" ? { ...st, state: "stopped" } : st);
      const safetyRuns = Object.fromEntries(
        Object.entries(s.safetyRuns).map(([k, r]) => [k, r.state === "queued" || r.state === "running" ? { state: "stopped" as const } : r]),
      );
      const jobs = Object.fromEntries(
        Object.entries(s.jobs).filter(([, j]) => j.state !== "queued" && j.state !== "running" && j.state !== "waiting"),
      );
      return {
        search: s.search.phase === "running" ? { phase: "idle" as const, error: null, response: s.search.response } : s.search,
        areasStage: stopStage(s.areasStage),
        geoStage: stopStage(s.geoStage),
        lookupStage: stopStage(s.lookupStage),
        safetyRuns,
        jobs,
        autoOpen: false,
      };
    });
  }

  // ---- retries ------------------------------------------------------------------

  function retryAreas(): void {
    const s = get();
    const ids = (s.search.response?.listings ?? []).map((l) => l.listing.id).filter((id) => !s.areas[id]);
    void runAreas(ids, controller.signal);
  }

  function retryGeo(): void {
    const s = get();
    const ids = (s.search.response?.listings ?? []).map((l) => l.listing.id).filter((id) => !s.geo[id]);
    void runGeo(ids, controller.signal);
  }

  function retrySafety(areaKey: string, options: { refresh?: boolean } = {}): void {
    const s = get();
    const state = s.safetyRuns[areaKey]?.state;
    if (state === "queued" || state === "running") return;
    const la = safetySource.get(areaKey) ?? Object.values(s.areas).find((a) => a.area.key === areaKey);
    if (!la) return;
    safetySource.set(areaKey, la);
    if (options.refresh) safetyRefresh.add(areaKey);
    set((st) => ({ safetyRuns: { ...st.safetyRuns, [areaKey]: { state: "queued" } } }));
    safetyQueue.push(areaKey);
    pumpSafety();
  }

  function resume(): void {
    const s = get();
    const listings = s.search.response?.listings ?? [];
    if (listings.length === 0) return;
    const signal = controller.signal;
    const missingAreas = listings.filter((l) => !s.areas[l.listing.id]).map((l) => l.listing.id);
    if (missingAreas.length) void runAreas(missingAreas, signal);
    const missingGeo = listings.filter((l) => !s.geo[l.listing.id]).map((l) => l.listing.id);
    if (missingGeo.length) void runGeo(missingGeo, signal);
    if (s.lookupStage.state === "stopped" || s.lookupStage.state === "failed") {
      void runLookup(listings.map((l) => l.listing.id), signal);
    }
    for (const [key, run] of Object.entries(s.safetyRuns)) {
      if (needsSafetyRetry(run)) retrySafety(key);
    }
    for (const la of Object.values(s.areas)) if (!s.safetyRuns[la.area.key]) enqueueSafety(la);
  }

  // ---- analysis -------------------------------------------------------------------

  function setJob(id: string, job: AnalysisJob | null): void {
    set((s) => {
      const jobs = { ...s.jobs };
      if (job) jobs[id] = job;
      else delete jobs[id];
      return { jobs };
    });
  }

  async function runAnalysis(id: string, force: boolean, signal: AbortSignal): Promise<void> {
    inflight.set(id, signal);
    let rateRetries = 0;
    let transientRetried = false;
    setJob(id, { state: "running", force });
    try {
      for (;;) {
        const s = get();
        const item = s.search.response?.listings.find((l) => l.listing.id === id);
        if (!item) {
          setJob(id, null);
          return;
        }
        const area = s.areas[id] ?? null;
        const payload = {
          item,
          geo: s.geo[id] ?? null,
          area,
          safety: area ? (s.safety[area.area.key] ?? null) : null,
          force: force || undefined,
          // A re-run replaces the analysis on screen; if someone else has already replaced it, theirs is returned.
          replaces: force ? s.analyses[id]?.analyzedAt : undefined,
        };
        try {
          const res = await api.analyze(payload, signal);
          if (signal.aborted) return;
          cacheAnalysis(res.analysis);
          const cost = res.analysis.usage.estimatedCostUsd;
          set((st) => ({
            analyses: { ...st.analyses, [id]: res.analysis },
            sessionCost: res.cached
              ? st.sessionCost
              : {
                  usd: st.sessionCost.usd + (cost ?? 0),
                  analyses: st.sessionCost.analyses + 1,
                  unknown: st.sessionCost.unknown + (cost === null ? 1 : 0),
                },
          }));
          setJob(id, null);
          return;
        } catch (error) {
          if (handleCommon(error)) return;
          const d = describe(error);
          if (d.code === "rate_limited" && rateRetries < MAX_RATE_LIMIT_RETRIES) {
            rateRetries++;
            const seconds = d.retryAfterSeconds ?? DEFAULT_RETRY_SECONDS;
            setJob(id, {
              state: "waiting",
              force,
              retryAt: Date.now() + seconds * 1000,
              message: `Rate limited; retrying in ${seconds}s (attempt ${rateRetries} of ${MAX_RATE_LIMIT_RETRIES}).`,
            });
            await sleep(seconds * 1000, signal);
            if (signal.aborted) return;
            setJob(id, { state: "running", force });
            continue;
          }
          if (RETRY_PAID_CALL.includes(d.code) && !transientRetried) {
            transientRetried = true;
            await sleep(1500, signal);
            if (signal.aborted) return;
            continue;
          }
          if (d.code === "not_configured") {
            set((st) => {
              const jobs = Object.fromEntries(Object.entries(st.jobs).filter(([, j]) => j.state === "failed" || j.state === "declined"));
              return {
                aiBlocked: d.message,
                autoOpen: false,
                jobs: { ...jobs, [id]: { state: "failed" as const, code: d.code, message: d.message } },
              };
            });
            // A pause or a used-up allowance says when it lifts; look again then.
            recheckLater(d.retryAfterSeconds);
            return;
          }
          if (d.code === "ai_refused") {
            setJob(id, { state: "declined", code: d.code, message: "The AI declined to analyze this listing." });
            return;
          }
          if (d.code === "invalid_signature") {
            markStale();
            return;
          }
          setJob(id, { state: "failed", code: d.code, message: d.message });
          return;
        }
      }
    } finally {
      // Only this run's own entry: after Stop or a new search, a newer run may hold the same listing.
      if (inflight.get(id) === signal) inflight.delete(id);
      queueMicrotask(schedule);
    }
  }

  function startQueued(): void {
    const s = get();
    const d = selectDerived(s);
    const limit = d.limits.analyzeConcurrency;
    if (inflight.size >= limit) return;
    const queued = d.listings
      .filter((l) => s.jobs[l.listing.id]?.state === "queued" && !inflight.has(l.listing.id))
      .sort(byAnalysisPriority);
    for (const item of queued) {
      if (inflight.size >= limit) break;
      void runAnalysis(item.listing.id, s.jobs[item.listing.id]?.force === true, controller.signal);
    }
  }

  /** Idempotent: decides what to queue and starts what the concurrency limit allows. */
  function schedule(): void {
    if (scheduling) return;
    scheduling = true;
    try {
      const s = get();
      if (!s.search.response) return;
      const d = selectDerived(s);

      // Drop queued jobs whose listing is no longer eligible (a filter or override changed).
      const stale = d.listings.filter((l) => s.jobs[l.listing.id]?.state === "queued" && !isEligible(d.filter.outcomes[l.listing.id]));
      if (stale.length) {
        set((st) => {
          const jobs = { ...st.jobs };
          for (const l of stale) delete jobs[l.listing.id];
          return { jobs };
        });
        return;
      }

      const lookupReady = s.lookupStage.state !== "running" && s.lookupStage.state !== "idle";
      if (!lookupReady) return;

      if (s.autoOpen) {
        const allowance = Math.max(0, d.limits.maxAnalysesPerRun - s.autoUsed);
        const take = d.unapproved.slice(0, allowance);
        if (s.aiBlocked) {
          // An automatic analysis was due and could not start (or nothing is left to wait for). The block
          // may lift hours later with nobody watching, so from here on analyses start only when asked for.
          if (take.length > 0 || d.checksSettled) set({ autoOpen: false });
          return;
        }
        if (take.length > 0) {
          set((st) => {
            const jobs = { ...st.jobs };
            for (const l of take) jobs[l.listing.id] = { state: "queued" };
            return { jobs, autoUsed: st.autoUsed + take.length };
          });
          return;
        }
        if (d.checksSettled) {
          set({ autoOpen: false });
          return;
        }
      }
      if (s.aiBlocked) return;
      startQueued();
    } finally {
      scheduling = false;
    }
  }

  function analyzeMore(): void {
    const s = get();
    if (s.aiBlocked) return;
    const d = selectDerived(s);
    if (d.unapproved.length === 0) return;
    set((st) => {
      const jobs = { ...st.jobs };
      for (const l of d.unapproved) jobs[l.listing.id] = { state: "queued" };
      return { jobs, autoOpen: false };
    });
  }

  function analyzeOne(listingId: string, options: { force?: boolean } = {}): void {
    const s = get();
    if (s.jobs[listingId]?.state === "queued" || s.jobs[listingId]?.state === "running") return;
    // An explicit request is worth one try when the server last said analyses were possible.
    const blocked = s.status.data?.ai.configured && !s.status.data.ai.blockedReason ? null : s.aiBlocked;
    if (blocked) {
      // Nothing queued would ever start. The reason may be out of date (a pause that has ended), so ask.
      void loadStatus();
      return;
    }
    set((st) => ({
      aiBlocked: null,
      jobs: { ...st.jobs, [listingId]: { state: "queued", force: options.force === true } },
    }));
  }

  // ---- settings ---------------------------------------------------------------------

  function setParams(params: SearchParams): void {
    saveParams(params);
    set((s) => ({ params, restored: { ...s.restored, params: true } }));
  }

  function setSettings(settings: FilterSettings): void {
    saveSettings(settings);
    set((s) => ({ settings, restored: { ...s.restored, settings: true }, autoOpen: false }));
  }

  function setOverride(areaKey: string, override: SafetyOverride | null): void {
    set((s) => {
      const overrides = { ...s.overrides };
      if (override) overrides[areaKey] = override;
      else delete overrides[areaKey];
      saveOverrides(overrides);
      return { overrides, autoOpen: false };
    });
  }

  function start(): () => void {
    unsubscribe?.();
    unsubscribe = store.subscribe(() => queueMicrotask(schedule));
    void loadStatus();
    return () => {
      unsubscribe?.();
      unsubscribe = null;
      statusController?.abort();
      recheckLater(null);
      abortAll();
      safetyRefresh.clear();
    };
  }

  return {
    store,
    actions: {
      start,
      loadStatus,
      setParams,
      setSettings,
      setOverride,
      search,
      stop,
      retryAreas,
      retryGeo,
      retrySafety,
      resume,
      analyzeMore,
      analyzeOne,
      signOut,
    },
  };
}
