/**
 * Browser-side pipeline state: a tiny external store (so async orchestration
 * always reads the latest state synchronously) plus memoised selectors.
 */
import { DEFAULT_FILTERS, DEFAULT_SEARCH } from "../lib/defaults";
import { evaluateAll, type FilterResults } from "../lib/pipeline/filters";
import type { SearchResponse } from "../lib/api/contracts";
import {
  buildAreaRows,
  buildRows,
  byAnalysisPriority,
  isEligible,
  type AnalysisJob,
  type AreaRow,
  type ResultRow,
  type SafetyRun,
} from "../lib/ui/derive";
import { loadOverrides, loadParams, loadSettings } from "../lib/ui/storage";
import type {
  AppStatus,
  FilterSettings,
  ListingArea,
  ListingGeo,
  PropertyAnalysis,
  SafetyAssessment,
  SafetyOverride,
  SearchListing,
  SearchParams,
} from "../lib/types";

export type StageState = "idle" | "running" | "done" | "failed" | "stopped";

export interface StageInfo {
  state: StageState;
  done: number;
  total: number;
  message?: string;
}

export const idleStage: StageInfo = { state: "idle", done: 0, total: 0 };

/** Fallbacks used only until the status response arrives. */
export const FALLBACK_LIMITS = { maxPhotosPerListing: 8, maxAnalysesPerRun: 5, analyzeConcurrency: 1 } as const;

export interface PipelineState {
  status: { phase: "loading" | "ready" | "error"; data: AppStatus | null; error: string | null };
  params: SearchParams;
  settings: FilterSettings;
  overrides: Record<string, SafetyOverride>;
  /** Whether the user's saved params/settings were restored (otherwise server defaults are adopted). */
  restored: { params: boolean; settings: boolean };

  search: { phase: "idle" | "running" | "done" | "failed"; error: string | null; response: SearchResponse | null };
  areasStage: StageInfo;
  geoStage: StageInfo;
  lookupStage: StageInfo;
  warnings: string[];

  areas: Record<string, ListingArea>;
  safety: Record<string, SafetyAssessment>;
  safetyRuns: Record<string, SafetyRun>;
  geo: Record<string, ListingGeo>;
  analyses: Record<string, PropertyAnalysis>;
  jobs: Record<string, AnalysisJob>;

  /** While true, listings that become eligible are analyzed automatically (bounded by the per-run allowance). */
  autoOpen: boolean;
  autoUsed: number;
  /** Set when the analysis service reports that no AI key is configured. */
  aiBlocked: string | null;
  /** Epoch ms when the current run started (drives elapsed timers). */
  runStartedAt: number | null;
  /** Where to send the user: set when a call came back unauthorized or after sign-out. */
  loginRedirect: string | null;
  /** The search results predate a server key change; the user must search again. */
  staleResults: boolean;
  /** Estimated spend on analyses finished by the model in this browser session. */
  sessionCost: { usd: number; analyses: number; unknown: number };
}

export function initialState(): PipelineState {
  const params = loadParams();
  const settings = loadSettings();
  return {
    status: { phase: "loading", data: null, error: null },
    params: params ?? DEFAULT_SEARCH,
    settings: settings ?? DEFAULT_FILTERS,
    overrides: loadOverrides(),
    restored: { params: params !== null, settings: settings !== null },
    search: { phase: "idle", error: null, response: null },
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
    aiBlocked: null,
    runStartedAt: null,
    loginRedirect: null,
    staleResults: false,
    sessionCost: { usd: 0, analyses: 0, unknown: 0 },
  };
}

export interface Store<S> {
  get(): S;
  set(update: Partial<S> | ((s: S) => Partial<S>)): void;
  subscribe(listener: () => void): () => void;
}

export function createStore<S>(initial: S): Store<S> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(update) {
      const patch = typeof update === "function" ? update(state) : update;
      state = { ...state, ...patch };
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// ---------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------

export interface Derived {
  listings: readonly SearchListing[];
  filter: FilterResults;
  rows: ResultRow[];
  /** Not excluded, so shown in the ranked results. */
  keptRows: ResultRow[];
  removedRows: ResultRow[];
  areaRows: AreaRow[];
  analyzedCount: number;
  /** Eligible, never analyzed and with no job: what an "Analyze N more" button would start. */
  unapproved: SearchListing[];
  /** Listings with a geo check still missing after the stage finished. */
  geoMissingIds: string[];
  /** Listings whose municipality is still unknown after the stage finished. */
  areaMissingIds: string[];
  limits: { maxAnalysesPerRun: number; analyzeConcurrency: number };
  /** Any network work still in flight or queued. */
  busy: boolean;
  /** True once every check has produced a result (or failed for good). */
  checksSettled: boolean;
}

const EMPTY: readonly SearchListing[] = [];
let cache: { key: unknown[]; value: Derived } | null = null;

export function selectDerived(s: PipelineState): Derived {
  const key: unknown[] = [
    s.search.response,
    s.areas,
    s.safety,
    s.safetyRuns,
    s.overrides,
    s.geo,
    s.settings,
    s.analyses,
    s.jobs,
    s.areasStage,
    s.geoStage,
    s.lookupStage,
    s.search.phase,
    s.status.data,
  ];
  if (cache && cache.key.length === key.length && cache.key.every((k, i) => k === key[i])) return cache.value;

  const listings = s.search.response?.listings ?? EMPTY;
  const filter = evaluateAll({
    listings,
    areas: s.areas,
    safety: s.safety,
    overrides: s.overrides,
    geo: s.geo,
    settings: s.settings,
  });
  const rows = buildRows(listings, filter.outcomes, s.analyses, s.jobs);
  const keptRows = rows.filter((r) => !r.outcome.excluded);
  const removedRows = rows.filter((r) => r.outcome.excluded);
  const areaRows = buildAreaRows(listings, s.areas, s.safety, s.safetyRuns, s.overrides, s.settings.minSafetyScore);
  const unapproved = listings
    .filter((l) => isEligible(filter.outcomes[l.listing.id]) && !s.analyses[l.listing.id] && !s.jobs[l.listing.id])
    .sort(byAnalysisPriority);
  const analyzedCount = rows.filter((r) => isEligible(r.outcome) && r.analysis).length;
  const geoMissingIds =
    s.geoStage.state === "done" || s.geoStage.state === "failed" || s.geoStage.state === "stopped"
      ? listings.filter((l) => !s.geo[l.listing.id]).map((l) => l.listing.id)
      : [];
  const areaMissingIds =
    s.areasStage.state === "done" || s.areasStage.state === "failed" || s.areasStage.state === "stopped"
      ? listings.filter((l) => !s.areas[l.listing.id]).map((l) => l.listing.id)
      : [];
  const limits = s.status.data?.limits ?? FALLBACK_LIMITS;
  const jobBusy = Object.values(s.jobs).some((j) => j.state === "queued" || j.state === "running" || j.state === "waiting");
  const safetyBusy = Object.values(s.safetyRuns).some((r) => r.state === "queued" || r.state === "running");
  const stageBusy = [s.areasStage, s.geoStage, s.lookupStage].some((st) => st.state === "running");
  const busy = s.search.phase === "running" || jobBusy || safetyBusy || stageBusy;
  const checksSettled =
    s.search.phase === "done" && !stageBusy && !safetyBusy && filter.funnel.pending === 0;

  const value: Derived = {
    listings,
    filter,
    rows,
    keptRows,
    removedRows,
    areaRows,
    analyzedCount,
    unapproved,
    geoMissingIds,
    areaMissingIds,
    limits: { maxAnalysesPerRun: limits.maxAnalysesPerRun, analyzeConcurrency: limits.analyzeConcurrency },
    busy,
    checksSettled,
  };
  cache = { key, value };
  return value;
}
