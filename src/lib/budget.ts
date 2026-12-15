/**
 * Daily ceilings on paid AI calls. The browser already limits how many
 * analyses one run starts; this is the server-side backstop for a stuck client
 * or an unprotected deployment.
 *
 * Counters live in the cache store, so they are exact with Redis and
 * best-effort with the in-memory fallback (each serverless instance counts on
 * its own). Read-then-write is not atomic; a few calls over the limit under
 * heavy concurrency is acceptable for a backstop.
 *
 * Server-only.
 */
import { ApiError } from "./api/server";
import { getConfig } from "./config";
import { getStore, TTL } from "./store";

export type BudgetKind = "analysis" | "safety";

const LABEL: Record<BudgetKind, { what: string; env: string }> = {
  analysis: { what: "property analyses", env: "MAX_ANALYSES_PER_DAY" },
  safety: { what: "area safety research runs", env: "MAX_SAFETY_RESEARCH_PER_DAY" },
};

function counterKey(kind: BudgetKind, now: Date): string {
  return `budget:v1:${kind}:${now.toISOString().slice(0, 10)}`;
}

function limitFor(kind: BudgetKind): number {
  const config = getConfig();
  return kind === "analysis" ? config.maxAnalysesPerDay : config.maxSafetyResearchPerDay;
}

/**
 * Reserve one paid call for today, or throw when the day's ceiling is reached.
 * Call it immediately before the model request.
 */
export async function reserveDailyBudget(kind: BudgetKind, now: Date = new Date()): Promise<void> {
  const store = getStore();
  const key = counterKey(kind, now);
  const limit = limitFor(kind);
  const used = (await store.get<number>(key)) ?? 0;
  if (used >= limit) {
    const { what, env } = LABEL[kind];
    // `not_configured` makes the browser stop its queue instead of retrying.
    throw new ApiError(
      "not_configured",
      `Today's limit of ${limit} ${what} has been reached. It resets at midnight UTC; raise ${env} to allow more.`,
    );
  }
  await store.set(key, used + 1, 2 * TTL.day);
}

/** How many paid calls of this kind were made today (for the status endpoint). */
export async function dailyBudgetUsed(kind: BudgetKind, now: Date = new Date()): Promise<number> {
  return (await getStore().get<number>(counterKey(kind, now))) ?? 0;
}
