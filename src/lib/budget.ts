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
 * A second guard watches how paid calls end. Three failures in a row pause
 * further calls of that kind for a few minutes, so a problem that repeats (a
 * model setting the provider rejects, answers that never parse) is not paid
 * for once per property.
 *
 * Server-only.
 */
import { ApiError } from "./api/server";
import { getConfig, type ServerConfig } from "./config";
import { getStore, type Store, TTL } from "./store";
import { errorMessage } from "./util/async";

export type BudgetKind = "analysis" | "safety";

const LABEL: Record<BudgetKind, { what: string; env: string; activity: string }> = {
  analysis: { what: "property analyses", env: "MAX_ANALYSES_PER_DAY", activity: "Property analysis" },
  safety: { what: "area safety research runs", env: "MAX_SAFETY_RESEARCH_PER_DAY", activity: "Area safety research" },
};

/** Failed attempts in a row before paid calls of that kind are paused. */
export const FAILURES_BEFORE_PAUSE = 3;
/** Failures further apart than this do not count as "in a row". */
const FAILURE_WINDOW_SECONDS = 15 * 60;
const PAUSE_SECONDS = 10 * 60;

interface Pause {
  /** Epoch milliseconds. */
  until: number;
  /** The failure that tripped it, as shown to the user. */
  message: string;
}

const failuresKey = (kind: BudgetKind) => `budget:v2:failures:${kind}`;
const pauseKey = (kind: BudgetKind) => `budget:v2:pause:${kind}`;

function counterKey(kind: BudgetKind, now: Date): string {
  return `budget:v2:${kind}:${now.toISOString().slice(0, 10)}`;
}

function limitFor(kind: BudgetKind): number {
  const config = getConfig();
  return kind === "analysis" ? config.maxAnalysesPerDay : config.maxSafetyResearchPerDay;
}

/** "on Dec 16, 2026 at 16:55 UTC", or null for a missing or unreadable time. */
function buildTimeText(builtAt: string | undefined): string | null {
  const time = builtAt ? new Date(builtAt) : null;
  if (!time || Number.isNaN(time.getTime())) return null;
  const date = time.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const clock = time.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });
  return `on ${date} at ${clock} UTC`;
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
  // A store that was added after this deployment was built is the usual cause, so say that too,
  // with the time of the build where it is known: "the store shows as available" is then explained.
  const built = buildTimeText(config.builtAt);
  const fix = config.redisProblem
    ? `${config.redisProblem} Correct that in Vercel under Settings > Environment Variables and redeploy.`
    : "Add Upstash Redis from the Vercel Marketplace (Storage tab) and connect it to this project for the Production environment, then redeploy: " +
      `a deployment only sees a store that was connected before it was built${built ? ` (this one was built ${built})` : ""}.`;
  return (
    "AI research and analysis are switched off because this deployment has nowhere to save results, so every search would pay for the same work again. " +
    `${fix} To run without saved results anyway, set ALLOW_UNSAVED_RESULTS=1.`
  );
}

/** Why a paid call is refused, and in how many seconds the reason lifts by itself (absent: it does not). */
export interface Refusal {
  reason: string;
  retryAfterSeconds?: number;
}

function refuse(refusal: Refusal): ApiError {
  return new ApiError("not_configured", refusal.reason, refusal.retryAfterSeconds);
}

function limitReached(kind: BudgetKind, now: Date): Refusal {
  const { what, env } = LABEL[kind];
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return {
    reason: `Today's limit of ${limitFor(kind)} ${what} has been reached. It resets at midnight UTC; raise ${env} to allow more.`,
    retryAfterSeconds: Math.max(1, Math.ceil((midnight - now.getTime()) / 1000)),
  };
}

/** Why paid calls of this kind are paused after repeated failures, or null. */
async function paused(kind: BudgetKind, store: Store, now: Date): Promise<Refusal | null> {
  const pause = await store.get<Pause>(pauseKey(kind));
  if (!pause || typeof pause.until !== "number" || pause.until <= now.getTime()) return null;
  const minutes = Math.max(1, Math.ceil((pause.until - now.getTime()) / 60_000));
  const last = typeof pause.message === "string" && pause.message ? ` The last failure: ${pause.message}` : "";
  return {
    reason:
      `${LABEL[kind].activity} is paused for about ${minutes} more ${minutes === 1 ? "minute" : "minutes"} because ${FAILURES_BEFORE_PAUSE} attempts in a row failed, and a failed attempt can still cost money.` +
      `${last} It resumes by itself; if the cause needs fixing, fix it first.`,
    retryAfterSeconds: Math.max(1, Math.ceil((pause.until - now.getTime()) / 1000)),
  };
}

/**
 * Throw when paid calls of this kind are switched off or paused. Counts
 * nothing and ignores the day's ceiling: use it for follow-up work on a call
 * that was already counted.
 */
export async function assertPaidCallsAllowed(kind: BudgetKind, now: Date = new Date()): Promise<void> {
  const store = getStore();
  const blocked = paidCallsBlockedReason(getConfig(), store);
  if (blocked) throw new ApiError("not_configured", blocked);
  const pause = await paused(kind, store, now);
  if (pause) throw refuse(pause);
}

/**
 * Why a new paid call of this kind would be refused right now (switched off,
 * paused after failures, or the day's ceiling reached), or null. Counts nothing.
 */
export async function paidCallRefusal(kind: BudgetKind, now: Date = new Date()): Promise<Refusal | null> {
  const store = getStore();
  const blocked = paidCallsBlockedReason(getConfig(), store);
  if (blocked) return { reason: blocked };
  const pause = await paused(kind, store, now);
  if (pause) return pause;
  const used = await store.get<number>(counterKey(kind, now));
  return typeof used === "number" && used >= limitFor(kind) ? limitReached(kind, now) : null;
}

/** The reason alone; see `paidCallRefusal`. */
export async function paidCallRefusalReason(kind: BudgetKind, now: Date = new Date()): Promise<string | null> {
  return (await paidCallRefusal(kind, now))?.reason ?? null;
}

/**
 * Throw when a new paid call of this kind would be refused. Counts nothing, so
 * it can run early (before photos are downloaded); `reserveDailyBudget` does
 * the counting.
 */
export async function assertBudgetLeft(kind: BudgetKind, now: Date = new Date()): Promise<void> {
  const refusal = await paidCallRefusal(kind, now);
  if (refusal) throw refuse(refusal);
}

/**
 * Reserve one paid call for today, or throw when the day's ceiling is reached,
 * calls are paused, or the call cannot be counted. Call it immediately before
 * the model request.
 *
 * Every refusal uses `not_configured`, which makes the browser stop its queue
 * and show the message instead of retrying each property in turn. A refusal
 * that lifts by itself says when, so the page can look again then.
 */
export async function reserveDailyBudget(kind: BudgetKind, now: Date = new Date()): Promise<void> {
  await assertPaidCallsAllowed(kind, now);

  const store = getStore();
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
  if (used > limitFor(kind)) throw refuse(limitReached(kind, now));
}

/** A paid call of this kind worked: whatever failed before it was not a pattern. */
export async function noteAiSuccess(kind: BudgetKind): Promise<void> {
  // `delete` never throws (cache semantics).
  await getStore().delete(failuresKey(kind));
}

/**
 * A paid call of this kind ended in `error`. AI failures (the model's answer
 * was unusable, it ran out of time, it declined, the provider rejected the
 * request) are counted; the third in a row pauses that kind of call. Passing
 * trouble such as rate limiting is not counted. Never throws: the caller's own
 * error matters more than the bookkeeping.
 */
export async function noteAiFailure(kind: BudgetKind, error: unknown, now: Date = new Date()): Promise<void> {
  if (!(error instanceof ApiError) || (error.code !== "ai_error" && error.code !== "ai_refused")) return;
  try {
    const store = getStore();
    const failures = await store.increment(failuresKey(kind), FAILURE_WINDOW_SECONDS);
    if (failures < FAILURES_BEFORE_PAUSE) return;
    const pause: Pause = { until: now.getTime() + PAUSE_SECONDS * 1000, message: error.message };
    await store.set(pauseKey(kind), pause, PAUSE_SECONDS);
    await store.delete(failuresKey(kind));
    console.warn(`[budget] ${kind}: ${failures} failures in a row; paused for ${PAUSE_SECONDS / 60} minutes (${error.message})`);
  } catch (countError) {
    console.warn(`[budget] could not record a failed ${kind} call: ${errorMessage(countError)}`);
  }
}

/** How many paid calls of this kind were allowed today (refused attempts are not counted). */
export async function dailyBudgetUsed(kind: BudgetKind, now: Date = new Date()): Promise<number> {
  const count = (await getStore().get<number>(counterKey(kind, now))) ?? 0;
  return Math.min(typeof count === "number" && Number.isFinite(count) ? count : 0, limitFor(kind));
}
