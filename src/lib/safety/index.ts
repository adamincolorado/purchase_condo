/**
 * Area safety assessments: cached, researched once per municipality.
 *
 *   fictional demo area         -> invented sample assessment (never cached)
 *   cached                      -> returned as is
 *   no AI key                   -> "unavailable" (not scored, never blocks)
 *   otherwise                   -> live research, then cached for months
 *
 * Server-only.
 */
import { reserveDailyBudget } from "../budget";
import { getConfig, hasAi } from "../config";
import type { SafetyModule, Unsigned } from "../modules";
import { isSampleArea } from "../sample/areas";
import { getStore, keys, TTL } from "../store";
import type { AreaRef, SafetyAssessment } from "../types";
import { researchAreaSafety } from "./research";
import { sampleAssessment } from "./sample";

/** Areas that could not be scored are retried sooner than scored ones. */
const UNSCORED_TTL_SECONDS = 30 * TTL.day;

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

export const assessArea: SafetyModule["assessArea"] = async (area, options = {}) => {
  if (isSampleArea(area)) {
    return { assessment: sampleAssessment(area), cached: false };
  }

  const store = getStore();
  const key = keys.safety(area.key);
  if (!options.refresh) {
    const hit = await store.get<Unsigned<SafetyAssessment>>(key);
    if (hit && hit.areaKey === area.key && hit.method === "ai_web_research") {
      return { assessment: hit, cached: true };
    }
  }

  if (!hasAi()) {
    return {
      assessment: unavailableAssessment(
        area,
        "Safety could not be researched because no AI key is configured. This area is not blocked; use the allow / block control to decide yourself.",
      ),
      cached: false,
    };
  }

  await reserveDailyBudget("safety");
  const assessment = await researchAreaSafety(area);
  const ttl = assessment.score === null ? UNSCORED_TTL_SECONDS : getConfig().safetyCacheDays * TTL.day;
  await store.set(key, assessment, ttl);
  return { assessment, cached: false };
};
