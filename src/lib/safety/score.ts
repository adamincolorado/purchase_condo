/**
 * Turns reported crime rates into the 0-100 safety score the filter uses.
 *
 * The score is computed here, not by the AI model: the model only finds the
 * figures. That keeps scores comparable between areas and makes the rule
 * auditable.
 *
 *   ratio    = area rate / US rate for the same year      (1.0 = national average)
 *   combined = 0.7 x violent ratio + 0.3 x property ratio
 *   score    = 100 / (1 + combined ^ 1.3)
 *
 * so 50 means "about the national average", 71 means half the national rate
 * and 29 means double it. Violent crime carries most of the weight because
 * property-crime rates are inflated wherever a small town hosts a regional
 * shopping district. For the same reason an area is never scored on property
 * crime alone: without a violent-crime figure it stays unscored, which flags
 * it for the buyer's own decision instead of blocking it.
 *
 * Pure functions; safe to import anywhere.
 */
import type { SafetyGrade } from "../types";

export interface NationalRates {
  year: number;
  /** Offenses per 100,000 residents. */
  violent: number;
  property: number;
}

/**
 * Approximate US rates per 100,000 residents from the FBI's annual national
 * estimates. Year-to-year differences are a few percent, small next to the
 * differences between areas, so approximate values are good enough here.
 */
const NATIONAL_RATES: readonly NationalRates[] = [
  { year: 2022, violent: 381, property: 1954 },
  { year: 2023, violent: 364, property: 1917 },
  { year: 2024, violent: 359, property: 1760 },
  { year: 2025, violent: 328, property: 1535 },
];

/** National rates for the given data year (nearest year on record; latest when unknown). */
export function nationalRatesFor(year: number | null): NationalRates {
  const latest = NATIONAL_RATES[NATIONAL_RATES.length - 1];
  if (year === null || !Number.isFinite(year)) return latest;
  return NATIONAL_RATES.reduce((best, entry) =>
    Math.abs(entry.year - year) < Math.abs(best.year - year) ? entry : best,
  );
}

const VIOLENT_WEIGHT = 0.7;
const PROPERTY_WEIGHT = 0.3;
const CURVE = 1.3;

/** Rates far outside anything a real jurisdiction reports are treated as data errors. */
const MAX_PLAUSIBLE = { violent: 6_000, property: 25_000 };

export function plausibleRate(value: number | null | undefined, kind: "violent" | "property"): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  if (value < 0 || value > MAX_PLAUSIBLE[kind]) return null;
  return value;
}

/**
 * Below these, a rate that arrives without the offense count and population
 * behind it is more likely a per-1,000 figure than a real per-100,000 one
 * (the US averages are about 3.5 and 17 per 1,000). A wrong unit here would
 * make an unsafe place look like the safest in the country, so such a rate is
 * not used. Rates computed from a count and a population are exempt: a small
 * town really can have zero violent offenses in a year.
 */
const MIN_UNBACKED = { violent: 20, property: 100 };

export function looksLikeWrongUnit(rate: number | null, kind: "violent" | "property", backedByCounts: boolean): boolean {
  return rate !== null && !backedByCounts && rate < MIN_UNBACKED[kind];
}

export function gradeFor(score: number): SafetyGrade {
  if (score >= 80) return "A";
  if (score >= 65) return "B";
  if (score >= 50) return "C";
  if (score >= 35) return "D";
  return "F";
}

export interface ScoreInput {
  violentCrimePer100k: number | null;
  propertyCrimePer100k: number | null;
  dataYear: number | null;
}

export interface ScoreResult {
  score: number | null;
  grade: SafetyGrade | null;
  violentVsNational: number | null;
  propertyVsNational: number | null;
  national: NationalRates;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function computeSafetyScore(input: ScoreInput): ScoreResult {
  const national = nationalRatesFor(input.dataYear);
  const violent = plausibleRate(input.violentCrimePer100k, "violent");
  const property = plausibleRate(input.propertyCrimePer100k, "property");
  const violentRatio = violent === null ? null : violent / national.violent;
  const propertyRatio = property === null ? null : property / national.property;

  // Violent crime is required; property crime refines the score when it is known.
  let combined: number | null;
  if (violentRatio === null) {
    combined = null;
  } else if (propertyRatio !== null) {
    combined = VIOLENT_WEIGHT * violentRatio + PROPERTY_WEIGHT * propertyRatio;
  } else {
    combined = violentRatio;
  }

  const score = combined === null ? null : Math.round(100 / (1 + Math.pow(combined, CURVE)));
  return {
    score,
    grade: score === null ? null : gradeFor(score),
    violentVsNational: violentRatio === null ? null : round2(violentRatio),
    propertyVsNational: propertyRatio === null ? null : round2(propertyRatio),
    national,
  };
}

/**
 * Reconcile a stated per-100k rate with the offense count and population it
 * supposedly came from. Sources mix "per 1,000" and "per 100,000" freely; when
 * both the count and the population are known, the arithmetic wins.
 */
export function reconcileRate(
  statedPer100k: number | null,
  count: number | null,
  population: number | null,
): { rate: number | null; corrected: boolean; backedByCounts: boolean } {
  const derived =
    count !== null && population !== null && population > 0 && count >= 0 ? (count / population) * 100_000 : null;
  if (derived === null) return { rate: statedPer100k, corrected: false, backedByCounts: false };
  if (statedPer100k === null) return { rate: Math.round(derived * 10) / 10, corrected: false, backedByCounts: true };
  const disagreement = Math.abs(derived - statedPer100k) / Math.max(derived, statedPer100k, 1);
  if (disagreement > 0.25) return { rate: Math.round(derived * 10) / 10, corrected: true, backedByCounts: true };
  return { rate: statedPer100k, corrected: false, backedByCounts: true };
}

/** Rates from very small populations swing wildly on a handful of incidents. */
export function capConfidenceForPopulation(
  confidence: "high" | "medium" | "low",
  population: number | null,
): "high" | "medium" | "low" {
  if (population === null) return confidence;
  if (population < 1_000) return "low";
  if (population < 5_000 && confidence === "high") return "medium";
  return confidence;
}
