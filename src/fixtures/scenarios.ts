/** Ready-made pipeline states for the offline preview page. */
import { initialState, selectDerived, type Derived, type PipelineState } from "../hooks/pipeline-store";
import { DEFAULT_FILTERS, DEFAULT_SEARCH } from "../lib/defaults";
import { FIXTURE_ANALYSES } from "./analyses";
import { FIXTURE_AREAS, FIXTURE_GEO, FIXTURE_SAFETY, FIXTURE_SEARCH } from "./data";
import { FIXTURE_STATUS_DEMO, FIXTURE_STATUS_LIVE, FIXTURE_STATUS_NO_AI } from "./status";

export type ScenarioId = "completed" | "mid-run" | "no-ai" | "fresh";

export const SCENARIOS: { id: ScenarioId; label: string }[] = [
  { id: "completed", label: "Completed run (demo)" },
  { id: "mid-run", label: "Mid-run (live)" },
  { id: "no-ai", label: "AI not configured" },
  { id: "fresh", label: "Before any search" },
];

const base = (): PipelineState => ({
  ...initialState(),
  params: DEFAULT_SEARCH,
  settings: DEFAULT_FILTERS,
  overrides: {},
  restored: { params: true, settings: true },
});

const byId = (n: number) => `sample:fx-${n}`;

export function buildScenario(id: ScenarioId): { state: PipelineState; derived: Derived } {
  const s = base();
  const done = { state: "done" as const, done: 14, total: 14 };
  let state: PipelineState;
  switch (id) {
    case "fresh":
      state = { ...s, status: { phase: "ready", data: FIXTURE_STATUS_LIVE, error: null } };
      break;
    case "mid-run": {
      const safetyKeys = Object.keys(FIXTURE_SAFETY);
      state = {
        ...s,
        status: { phase: "ready", data: FIXTURE_STATUS_LIVE, error: null },
        search: { phase: "done", error: null, response: { ...FIXTURE_SEARCH, provider: { id: "realtor", label: "Realtor listings", isDemo: false } } },
        areasStage: done,
        geoStage: done,
        lookupStage: done,
        areas: FIXTURE_AREAS,
        geo: Object.fromEntries(Object.entries(FIXTURE_GEO).filter(([k]) => Number(k.split("fx-")[1]) <= 8)),
        safety: Object.fromEntries(safetyKeys.slice(0, 3).map((k) => [k, FIXTURE_SAFETY[k]])),
        safetyRuns: {
          [safetyKeys[0]]: { state: "done" },
          [safetyKeys[1]]: { state: "done" },
          [safetyKeys[2]]: { state: "done" },
          [safetyKeys[3]]: { state: "running", startedAt: Date.now() - 95_000 },
          [safetyKeys[4]]: { state: "running", startedAt: Date.now() - 20_000 },
          [safetyKeys[5]]: { state: "failed", message: "The research request timed out." },
          [safetyKeys[6]]: { state: "queued" },
        },
        analyses: { [byId(1)]: FIXTURE_ANALYSES[byId(1)] },
        jobs: {
          [byId(3)]: { state: "running" },
          [byId(4)]: { state: "queued" },
          [byId(8)]: { state: "waiting", retryAt: Date.now() + 14_000, message: "Rate limited" },
        },
        autoOpen: true,
        autoUsed: 4,
      };
      break;
    }
    case "no-ai":
      state = {
        ...s,
        status: { phase: "ready", data: FIXTURE_STATUS_NO_AI, error: null },
        search: { phase: "done", error: null, response: { ...FIXTURE_SEARCH, provider: { id: "realtor", label: "Realtor listings", isDemo: false } } },
        areasStage: done,
        geoStage: done,
        lookupStage: done,
        areas: FIXTURE_AREAS,
        geo: FIXTURE_GEO,
        safety: FIXTURE_SAFETY,
        safetyRuns: Object.fromEntries(Object.keys(FIXTURE_SAFETY).map((k) => [k, { state: "done" as const }])),
        aiBlocked: "No analysis key is configured on the server.",
        jobs: { [byId(1)]: { state: "failed", code: "not_configured", message: "No analysis key is configured on the server." } },
      };
      break;
    default:
      state = {
        ...s,
        status: { phase: "ready", data: FIXTURE_STATUS_DEMO, error: null },
        search: { phase: "done", error: null, response: FIXTURE_SEARCH },
        areasStage: done,
        geoStage: { state: "done", done: 13, total: 14 },
        lookupStage: done,
        areas: FIXTURE_AREAS,
        geo: FIXTURE_GEO,
        safety: FIXTURE_SAFETY,
        safetyRuns: Object.fromEntries(Object.keys(FIXTURE_SAFETY).map((k) => [k, { state: "done" as const }])),
        analyses: FIXTURE_ANALYSES,
        jobs: {
          [byId(4)]: { state: "failed", code: "upstream_error", message: "The analysis service is unavailable." },
          [byId(10)]: { state: "declined", message: "The AI declined to analyze this listing." },
        },
        autoUsed: 5,
      };
  }
  return { state, derived: selectDerived(state) };
}
