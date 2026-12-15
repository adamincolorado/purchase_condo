/**
 * Paid work that must not run twice for the same thing, even when two
 * requests land on different server instances (a second tab, a retry after a
 * dropped connection).
 *
 *   same instance    -> concurrent callers share one promise
 *   other instances  -> the first takes a lock in the shared store; the others
 *                       wait for its stored result instead of paying again
 *
 * A request that waited on another one also shares its failure: if the work
 * it was waiting for fails, it reports that failure instead of running (and
 * paying for) the same work straight away. A request that arrives after the
 * failure is unaffected.
 *
 * Server-only.
 */
import { randomUUID } from "node:crypto";
import type { ApiErrorCode } from "../api/contracts";
import { ApiError } from "../api/server";
import { getStore, keys } from "../store";
import { errorMessage, sleep } from "./async";
import { shareInflight } from "./inflight";

/** A little longer than the longest function run, so a crashed holder cannot block for long. */
const LOCK_SECONDS = 330;
const POLL_MS = 3_000;
/** How long a failure stays readable for the requests that were waiting on it (many poll intervals). */
const OUTCOME_SECONDS = 120;

/** How the request that held the lock failed. */
interface FailedOutcome {
  holder: string;
  /** When it failed (epoch milliseconds, by the failing instance's clock). */
  at: number;
  code: ApiErrorCode;
  message: string;
  retryAfterSeconds?: number;
}

export interface ExclusiveOptions<T> {
  /** What is being worked on, e.g. "analysis:<listing id>". */
  what: string;
  /**
   * Requests for the same thing that must not be answered by one another's
   * run on this instance get different values here. A forced re-run passes the
   * result it replaces, so it never receives that very result back from a
   * plain request that happens to be in flight.
   */
  variant?: string;
  /**
   * A finished result that makes the work unnecessary; null when there is
   * none. Asked again each time the lock is taken or found busy, so a result
   * another request stores in the meantime is picked up instead of paid for twice.
   */
  readResult: () => Promise<T | null>;
  /** Does the work and stores its result. */
  work: () => Promise<T>;
  /** Stop waiting for another request at this time (epoch milliseconds). */
  waitUntil: number;
  /** Shown when the other request is still busy at `waitUntil`. */
  busyMessage: string;
  /** Test hook. */
  pollMs?: number;
}

export interface ExclusiveResult<T> {
  value: T;
  /** False when the value was produced by another request and only read here. */
  ranHere: boolean;
}

function describeFailure(holder: string, error: unknown): FailedOutcome {
  const at = Date.now();
  if (error instanceof ApiError) {
    return {
      holder,
      at,
      code: error.code,
      message: error.message,
      ...(error.retryAfterSeconds ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
    };
  }
  return { holder, at, code: "internal", message: "The request that was already working on this failed unexpectedly. Try again." };
}

export function runExclusive<T>(options: ExclusiveOptions<T>): Promise<ExclusiveResult<T>> {
  return shareInflight(`exclusive:${options.what}|${options.variant ?? ""}`, async () => {
    const store = getStore();
    const lockKey = keys.lock(options.what);
    const outcomeKey = keys.lockOutcome(options.what);
    const pollMs = options.pollMs ?? POLL_MS;
    const holder = randomUUID();
    /** The requests this one has seen holding the lock. */
    const waitedFor = new Set<string>();
    /** When this request first found the lock taken; null while it has not had to wait. */
    let waitingSince: number | null = null;

    /**
     * Throws the failure of a request this one waited for, if there is one:
     * a holder it saw, or any failure recorded since it started waiting (the
     * holder may have failed and let go before it could be seen, or another
     * request may have held the lock in between).
     */
    const failWithTheirs = async (): Promise<void> => {
      if (waitingSince === null) return;
      const failed = await store.get<FailedOutcome>(outcomeKey);
      if (!failed || typeof failed.holder !== "string" || failed.holder === holder) return;
      const sinceWaiting = typeof failed.at === "number" && failed.at >= waitingSince;
      if (waitedFor.has(failed.holder) || sinceWaiting) {
        throw new ApiError(failed.code, failed.message, failed.retryAfterSeconds);
      }
    };

    for (;;) {
      let locked: boolean;
      const refusedAt = Date.now();
      try {
        locked = await store.acquire(lockKey, LOCK_SECONDS, holder);
      } catch (error) {
        // Without the lock there is no telling whether someone else is already paying for this.
        console.error(`[exclusive] could not take the lock for ${options.what}: ${errorMessage(error)}`);
        throw new ApiError(
          "not_configured",
          "The results store could not be reached, so paid AI calls are paused. Try again in a few minutes.",
        );
      }

      if (locked) {
        try {
          // Another instance may have finished between the caller's cache check and this lock.
          const finished = await options.readResult();
          if (finished !== null) return { value: finished, ranHere: false };
          // The lock is free because the other request ended. If it failed, do not repeat its work unasked.
          await failWithTheirs();
          try {
            return { value: await options.work(), ranHere: true };
          } catch (error) {
            // Best effort: without it a waiting request simply does the work itself.
            await store.set(outcomeKey, describeFailure(holder, error), OUTCOME_SECONDS);
            throw error;
          }
        } finally {
          await store.delete(lockKey);
        }
      }

      // Taken at the moment the lock was refused, so a holder that fails before it can be identified still counts.
      waitingSince ??= refusedAt;
      // Who holds it? Asked first, so that a holder failing right now is still recognized below.
      const current = await store.get<unknown>(lockKey);
      if (typeof current === "string") waitedFor.add(current);
      const finished = await options.readResult();
      if (finished !== null) return { value: finished, ranHere: false };
      await failWithTheirs();
      if (Date.now() + pollMs >= options.waitUntil) {
        throw new ApiError("rate_limited", options.busyMessage, 15);
      }
      await sleep(pollMs);
    }
  });
}
