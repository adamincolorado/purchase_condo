/** localStorage persistence. Every access is guarded: storage can be missing, full or blocked. */
import type { FilterSettings, PropertyAnalysis, SafetyOverride, SearchParams } from "../types";

const PREFIX = "condoscout:v1:";
export const STORAGE_KEYS = {
  params: `${PREFIX}params`,
  settings: `${PREFIX}settings`,
  overrides: `${PREFIX}overrides`,
  analyses: `${PREFIX}analyses`,
} as const;

/** Newest analyses kept; the cache is a per-browser safety net against paying twice. */
export const ANALYSIS_CACHE_LIMIT = 150;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function read<T>(key: string): T | null {
  const s = storage();
  if (!s) return null;
  try {
    const raw = s.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): boolean {
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function loadParams(): SearchParams | null {
  const v = read<unknown>(STORAGE_KEYS.params);
  if (!isObject(v) || typeof v.zip !== "string" || !Array.isArray(v.propertyTypes)) return null;
  const p = v as unknown as SearchParams;
  return [p.radiusMiles, p.minPrice, p.maxPrice].every((n) => typeof n === "number") ? p : null;
}
export const saveParams = (p: SearchParams) => write(STORAGE_KEYS.params, p);

export function loadSettings(): FilterSettings | null {
  const v = read<unknown>(STORAGE_KEYS.settings);
  if (!isObject(v) || !Array.isArray(v.roadClasses)) return null;
  const s = v as unknown as FilterSettings;
  return [s.minSafetyScore, s.highwayBufferFt, s.railBufferFt].every((n) => typeof n === "number") ? s : null;
}
export const saveSettings = (s: FilterSettings) => write(STORAGE_KEYS.settings, s);

export function loadOverrides(): Record<string, SafetyOverride> {
  const v = read<unknown>(STORAGE_KEYS.overrides);
  if (!isObject(v)) return {};
  const out: Record<string, SafetyOverride> = {};
  for (const [k, val] of Object.entries(v)) if (val === "allow" || val === "block") out[k] = val;
  return out;
}
export const saveOverrides = (o: Record<string, SafetyOverride>) => write(STORAGE_KEYS.overrides, o);

// ---- analysis cache ---------------------------------------------------------

function loadAnalysisMap(): Record<string, PropertyAnalysis> {
  const v = read<unknown>(STORAGE_KEYS.analyses);
  return isObject(v) ? (v as Record<string, PropertyAnalysis>) : {};
}

/** Cached analyses for the given listing ids. */
export function loadCachedAnalyses(ids: readonly string[]): Record<string, PropertyAnalysis> {
  const all = loadAnalysisMap();
  const out: Record<string, PropertyAnalysis> = {};
  for (const id of ids) {
    const a = all[id];
    if (a && a.result && a.listingId === id && a.method !== "sample") out[id] = a;
  }
  return out;
}

/** Store one analysis; drops the oldest entries when over the limit or the quota. */
export function cacheAnalysis(analysis: PropertyAnalysis): void {
  // Demo analyses are rule-based and free: the server redoes them when its rules change, so a copy here would go stale.
  if (analysis.method === "sample") return;
  const all = loadAnalysisMap();
  all[analysis.listingId] = analysis;
  let entries = Object.values(all).sort((a, b) => b.analyzedAt.localeCompare(a.analyzedAt)).slice(0, ANALYSIS_CACHE_LIMIT);
  while (entries.length > 0) {
    const next = Object.fromEntries(entries.map((e) => [e.listingId, e]));
    if (write(STORAGE_KEYS.analyses, next)) return;
    entries = entries.slice(0, Math.floor(entries.length * 0.7));
    if (entries.length === 1) break;
  }
}
