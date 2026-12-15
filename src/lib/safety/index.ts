/**
 * Area safety assessments: cached, researched once per municipality.
 *
 *   fictional demo area         -> invented sample assessment (never cached)
 *   cached                      -> returned as is
 *   no AI key, or AI switched   -> "unavailable" (not scored, never blocks)
 *     off for lack of storage
 *   otherwise                   -> live research, then cached for months
 *
 * Research that was paid for but produced nothing usable (the model ran out of
 * time or room, or declined) is remembered for a few hours as an unscored
 * assessment, so the next search does not pay for the same failure again.
 *
 * Server-only.
 */
import { ApiError } from "../api/server";
import { paidCallsBlockedReason, reserveDailyBudget } from "../budget";
import { getConfig, hasAi } from "../config";
import type { SafetyModule, Unsigned } from "../modules";
import { isSampleArea } from "../sample/areas";
import { getStore, keys, TTL } from "../store";
import type { AreaRef, SafetyAssessment } from "../types";
import { runExclusive } from "../util/exclusive";
import { researchAreaSafety } from "./research";
import { sampleAssessment } from "./sample";

/** Areas that could not be scored are retried sooner than scored ones. */
const UNSCORED_TTL_SECONDS = 30 * TTL.day;
/** How long a failed (but paid) research attempt stands before it is tried again. */
const FAILED_TTL_SECONDS = 6 * 3600;
/** Used when the caller gives no deadline: the route's own limit is 300 s. */
const DEFAULT_TIME_LIMIT_MS = 280_000;
/** Research that cannot get at least this long is not started (and not paid for). */
const MIN_RESEARCH_MS = 100_000;

const NOT_BLOCKED = "This area is not blocked; use the allow / block control to decide yourself.";
const BUSY = (area: AreaRef) => `${area.name} is already being researched by another request. Checking again shortly.`;

export function unavailableAssessment(area: AreaRef, reason: string, now: Date = new Date()): Unsigned<SafetyAssessment> {
  return {
    areaKey: area.key,
    area,
    score: null,
    grade: null,
    violentCrimePer100k: null,
    propertyCrimePer100k: null,
    violentVsNational: null,
    propertyVsNational: null,
    dataYear: null,
    summary: reason,
    concerns: [],
    positives: [],
    hotspots: [],
    sources: [],
    confidence: "low",
    method: "unavailable",
    model: null,
    assessedAt: now.toISOString(),
  };
}

/** Failures that cost money and are likely to repeat, as opposed to passing trouble. */
function isPaidFailure(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.code === "ai_error" || error.code === "ai_refused");
}

export const assessArea: SafetyModule["assessArea"] = async (area, options = {}) => {
  if (isSampleArea(area)) {
    return { assessment: sampleAssessment(area), cached: false };
  }

  const config = getConfig();
  const store = getStore();
  const key = keys.safety(area.key);
  const startedAt = Date.now();
  const deadlineAt = options.deadlineAt ?? startedAt + DEFAULT_TIME_LIMIT_MS;

  /** A stored assessment: researched, or a remembered failure. */
  const readStored = async (): Promise<Unsigned<SafetyAssessment> | null> => {
    const hit = await store.get<Unsigned<SafetyAssessment>>(key);
    if (!hit || hit.areaKey !== area.key) return null;
    return hit.method === "ai_web_research" || hit.method === "unavailable" ? hit : null;
  };
  const first = await readStored();
  // A refresh replaces one particular assessment: the one the caller has, or
  // else the one stored right now. Any other stored assessment is newer than
  // the caller's (another tab, or this request's own retry, got there first)
  // and is the answer - the research is not paid for twice.
  const replaces = options.refresh ? (options.replaces ?? first?.assessedAt ?? null) : null;
  const current = (hit: Unsigned<SafetyAssessment> | null): Unsigned<SafetyAssessment> | null =>
    hit && !(options.refresh && hit.assessedAt === replaces) ? hit : null;
  const usable = current(first);
  if (usable) return { assessment: usable, cached: true };

  if (!hasAi(config)) {
    return {
      assessment: unavailableAssessment(area, `Safety could not be researched because no AI key is configured. ${NOT_BLOCKED}`),
      cached: false,
    };
  }
  const blocked = paidCallsBlockedReason(config, store);
  if (blocked) {
    return { assessment: unavailableAssessment(area, `Safety was not researched. ${blocked} ${NOT_BLOCKED}`), cached: false };
  }

  const { value, ranHere } = await runExclusive({
    what: `safety:${area.key}`,
    readResult: async () => current(await readStored()),
    waitUntil: deadlineAt - 15_000,
    busyMessage: BUSY(area),
    work: async () => {
      // After a long wait for another request there may be too little time left to finish.
      if (deadlineAt - Date.now() < MIN_RESEARCH_MS) throw new ApiError("rate_limited", BUSY(area), 5);
      await reserveDailyBudget("safety");
      try {
        const assessment = await researchAreaSafety(area, { deadlineAt: deadlineAt - 10_000 });
        // Never keep an unscored result longer than a scored one would be kept.
        const scoredTtl = config.safetyCacheDays * TTL.day;
        await store.set(key, assessment, assessment.score === null ? Math.min(UNSCORED_TTL_SECONDS, scoredTtl) : scoredTtl);
        return assessment;
      } catch (error) {
        if (!isPaidFailure(error)) throw error;
        const failed = unavailableAssessment(
          area,
          `The research for this area did not produce a result: ${error.message} It will be tried again after ${FAILED_TTL_SECONDS / 3600} hours, or right away with "Research again". ${NOT_BLOCKED}`,
        );
        await store.set(key, failed, FAILED_TTL_SECONDS);
        return failed;
      }
    },
  });
  return { assessment: value, cached: !ranHere };
};
