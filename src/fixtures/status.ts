import type { AppStatus } from "../lib/types";
import { DEFAULT_FILTERS, DEFAULT_SEARCH } from "../lib/defaults";

const defaults = { search: DEFAULT_SEARCH, filters: DEFAULT_FILTERS };
const limits = { maxPhotosPerListing: 8, maxAnalysesPerRun: 5, analyzeConcurrency: 2 };

export const FIXTURE_STATUS_DEMO: AppStatus = {
  provider: { id: "sample", label: "Sample data", isDemo: true },
  ai: { configured: true, model: "fixture-model", blockedReason: null },
  store: { kind: "memory", persistent: false },
  auth: { enabled: false },
  limits,
  defaults,
  warnings: [],
};

export const FIXTURE_STATUS_LIVE: AppStatus = {
  provider: { id: "realtor", label: "Realtor listings", isDemo: false },
  ai: { configured: true, model: "fixture-model", blockedReason: null },
  store: { kind: "redis", persistent: true },
  auth: { enabled: true },
  limits: { ...limits, maxAnalysesPerRun: 10 },
  defaults,
  warnings: [],
};

export const FIXTURE_STATUS_NO_AI: AppStatus = {
  ...FIXTURE_STATUS_LIVE,
  ai: { configured: false, model: "", blockedReason: null },
  store: { kind: "file", persistent: false },
  warnings: ["No analysis key is configured, so properties cannot be analyzed.", "Cached analyses are stored in memory and can vanish between requests."],
};
