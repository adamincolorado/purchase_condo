/**
 * Paid work that must not run twice for the same thing, even when two
 * requests land on different server instances (a second tab, a retry after a
 * dropped connection).
 *
 *   same instance    -> concurrent callers share one promise
 *   other instances  -> the first takes a lock in the shared store; the others
 *                       wait for its stored result instead of paying again
 *
 * Server-only.
 */
import { ApiError } from "../api/server";
import { getStore, keys } from "../store";
import { errorMessage, sleep } from "./async";
import { shareInflight } from "./inflight";

/** A little longer than the longest function run, so a crashed holder cannot block for long. */
const LOCK_SECONDS = 330;
const POLL_MS = 3_000;

export interface ExclusiveOptions<T> {
  /** What is being worked on, e.g. "analysis:<listing id>". */
  what: string;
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

export function runExclusive<T>(options: ExclusiveOptions<T>): Promise<ExclusiveResult<T>> {
  return shareInflight(`exclusive:${options.what}`, async () => {
    const store = getStore();
    const lockKey = keys.lock(options.what);
    const pollMs = options.pollMs ?? POLL_MS;

    for (;;) {
      let locked: boolean;
      try {
        locked = await store.acquire(lockKey, LOCK_SECONDS);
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
          return { value: await options.work(), ranHere: true };
        } finally {
          await store.delete(lockKey);
        }
      }

      const finished = await options.readResult();
      if (finished !== null) return { value: finished, ranHere: false };
      if (Date.now() + pollMs >= options.waitUntil) {
        throw new ApiError("rate_limited", options.busyMessage, 15);
      }
      await sleep(pollMs);
    }
  });
}
