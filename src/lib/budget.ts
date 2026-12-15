/**
 * Daily ceilings on paid AI calls. The browser already limits how many
 * analyses one run starts; this is the server-side backstop for a stuck client
 * or an unprotected deployment.
 *
 * The guard fails closed. If the counter cannot be updated (the store is down
 * or over its quota), or the deployment has nowhere durable to keep results
 * and counters, the paid call is refused instead of being let through
 * uncounted.
 *
 * Counters are atomic in the store, so they are exact across serverless
 * instances with Redis. With the local file or in-memory store there is one
 * process, which is exact too.
 *
 * Server-only.
 */
import { ApiError } from "./api/server";
import { getConfig, type ServerConfig } from "./config";
import { getStore, type Store, TTL } from "./store";
import { errorMessage } from "./util/async";

export type BudgetKind = "analysis" | "safety";

const LABEL: Record<BudgetKind, { what: string; env: string }> = {
  analysis: { what: "property analyses", env: "MAX_ANALYSES_PER_DAY" },
  safety: { what: "area safety research runs", env: "MAX_SAFETY_RESEARCH_PER_DAY" },
};

function counterKey(kind: BudgetKind, now: Date): string {
  return `budget:v2:${kind}:${now.toISOString().slice(0, 10)}`;
}

function limitFor(kind: BudgetKind): number {
  const config = getConfig();
  return kind === "analysis" ? config.maxAnalysesPerDay : config.maxSafetyResearchPerDay;
}

/**
 * Why paid AI calls are switched off on this deployment, or null when they
 * are allowed. On Vercel without Redis nothing survives between function
 * instances: every search would research the same areas and analyze the same
 * properties again, and the daily ceiling would not hold.
 */
export function paidCallsBlockedReason(
  config: ServerConfig = getConfig(),
  store: Pick<Store, "persistent"> = getStore(),
): string | null {
  if (!config.isVercel || store.persistent || config.allowUnsavedResults) return null;
  return (
    "AI research and analysis are switched off because this deployment has nowhere to save results, so every search would pay for the same work again. " +
    "Add the Upstash Redis integration from the Vercel Marketplace (Storage tab) and redeploy. To run without saved results anyway, set ALLOW_UNSAVED_RESULTS=1."
  );
}

/**
 * Reserve one paid call for today, or throw when the day's ceiling is reached
 * or the call cannot be counted. Call it immediately before the model request.
 *
 * Every refusal uses `not_configured`, which makes the browser stop its queue
 * and show the message instead of retrying each property in turn.
 */
export async function reserveDailyBudget(kind: BudgetKind, now: Date = new Date()): Promise<void> {
  const store = getStore();
  const blocked = paidCallsBlockedReason(getConfig(), store);
  if (blocked) throw new ApiError("not_configured", blocked);

  const limit = limitFor(kind);
  let used: number;
  try {
    used = await store.increment(counterKey(kind, now), 2 * TTL.day);
  } catch (error) {
    console.error(`[budget] could not count a ${kind} call: ${errorMessage(error)}`);
    throw new ApiError(
      "not_configured",
      "The results store could not be reached, so today's AI usage cannot be counted and paid calls are paused. Try again in a few minutes.",
    );
  }
  if (used > limit) {
    const { what, env } = LABEL[kind];
    throw new ApiError(
      "not_configured",
      `Today's limit of ${limit} ${what} has been reached. It resets at midnight UTC; raise ${env} to allow more.`,
    );
  }
}

/** How many paid calls of this kind were allowed today (refused attempts are not counted). */
export async function dailyBudgetUsed(kind: BudgetKind, now: Date = new Date()): Promise<number> {
  const count = (await getStore().get<number>(counterKey(kind, now))) ?? 0;
  return Math.min(typeof count === "number" && Number.isFinite(count) ? count : 0, limitFor(kind));
}
