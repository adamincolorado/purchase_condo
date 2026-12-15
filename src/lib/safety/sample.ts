/**
 * Demo mode: invented safety assessments for the fictional sample areas, so
 * the safety filter can be seen working without an AI key. Nothing here
 * describes a real place.
 */
import type { Unsigned } from "../modules";
import { SAMPLE_AREA_SCORES, sampleAreaIdForKey } from "../sample/areas";
import type { AreaRef, SafetyAssessment } from "../types";
import { computeSafetyScore, nationalRatesFor } from "./score";

const DEMO_YEAR = 2024;
const DEMO_NOTE =
  "Demo data: this area and its figures are invented to show how the safety filter works. They do not describe any real place.";

/** Inverse of the score curve: the crime ratio that produces a given score. */
function ratioForScore(score: number): number {
  return Math.pow(100 / score - 1, 1 / 1.3);
}

export function sampleAssessment(area: AreaRef, now: Date = new Date()): Unsigned<SafetyAssessment> {
  const id = sampleAreaIdForKey(area.key);
  const target = id ? SAMPLE_AREA_SCORES[id] : null;
  const base = {
    areaKey: area.key,
    area,
    sources: [],
    method: "sample" as const,
    model: null,
    assessedAt: now.toISOString(),
  };

  if (target === null) {
    return {
      ...base,
      score: null,
      grade: null,
      violentCrimePer100k: null,
      propertyCrimePer100k: null,
      violentVsNational: null,
      propertyVsNational: null,
      dataYear: null,
      summary: `${DEMO_NOTE} This one demonstrates an area that could not be assessed: it is flagged, not blocked.`,
      concerns: ["No figures available (demo of an unassessed area)."],
      positives: [],
      hotspots: [],
      confidence: "low",
    };
  }

  const national = nationalRatesFor(DEMO_YEAR);
  const ratio = ratioForScore(target);
  const violent = Math.round(national.violent * ratio);
  const property = Math.round(national.property * ratio);
  const scored = computeSafetyScore({
    violentCrimePer100k: violent,
    propertyCrimePer100k: property,
    dataYear: DEMO_YEAR,
  });
  const better = ratio < 1;

  return {
    ...base,
    score: scored.score,
    grade: scored.grade,
    violentCrimePer100k: violent,
    propertyCrimePer100k: property,
    violentVsNational: scored.violentVsNational,
    propertyVsNational: scored.propertyVsNational,
    dataYear: DEMO_YEAR,
    summary: `${DEMO_NOTE} In this example, reported crime runs at about ${Math.round(ratio * 100)}% of the national average.`,
    concerns: better ? [] : ["Example of an area with reported crime above the national average."],
    positives: better ? ["Example of an area with reported crime below the national average."] : [],
    hotspots: [],
    confidence: "medium",
  };
}
