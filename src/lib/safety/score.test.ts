import { describe, expect, it } from "vitest";
import {
  capConfidenceForPopulation,
  computeSafetyScore,
  gradeFor,
  nationalRatesFor,
  plausibleRate,
  reconcileRate,
} from "./score";

describe("nationalRatesFor", () => {
  it("returns the exact year when it is on record", () => {
    expect(nationalRatesFor(2023).year).toBe(2023);
    expect(nationalRatesFor(2022).year).toBe(2022);
  });

  it("uses the latest year when unknown or not finite", () => {
    const latest = nationalRatesFor(null);
    expect(nationalRatesFor(Number.NaN)).toEqual(latest);
    expect(nationalRatesFor(Number.POSITIVE_INFINITY)).toEqual(latest);
    expect(nationalRatesFor(Number.NEGATIVE_INFINITY)).toEqual(latest);
    expect(latest.year).toBeGreaterThanOrEqual(2025);
  });

  it("picks the nearest year on record outside the covered range", () => {
    expect(nationalRatesFor(2010).year).toBe(2022);
    expect(nationalRatesFor(2040).year).toBe(nationalRatesFor(null).year);
  });

  it("returns per-100k rates in a sensible range", () => {
    for (const year of [2022, 2023, 2024, 2025]) {
      const rates = nationalRatesFor(year);
      expect(rates.violent).toBeGreaterThan(200);
      expect(rates.violent).toBeLessThan(600);
      expect(rates.property).toBeGreaterThan(1000);
      expect(rates.property).toBeLessThan(3000);
    }
  });
});

describe("plausibleRate", () => {
  it("accepts zero and ordinary rates", () => {
    expect(plausibleRate(0, "violent")).toBe(0);
    expect(plausibleRate(350, "violent")).toBe(350);
    expect(plausibleRate(1_800, "property")).toBe(1_800);
  });

  it("rejects null, undefined, NaN, infinities and negatives", () => {
    for (const value of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect(plausibleRate(value, "violent")).toBeNull();
      expect(plausibleRate(value, "property")).toBeNull();
    }
  });

  it("applies a separate ceiling to each kind", () => {
    expect(plausibleRate(6_000, "violent")).toBe(6_000);
    expect(plausibleRate(6_001, "violent")).toBeNull();
    expect(plausibleRate(6_001, "property")).toBe(6_001);
    expect(plausibleRate(25_000, "property")).toBe(25_000);
    expect(plausibleRate(25_001, "property")).toBeNull();
  });
});

describe("gradeFor", () => {
  it.each([
    [100, "A"],
    [80, "A"],
    [79, "B"],
    [65, "B"],
    [64, "C"],
    [50, "C"],
    [49, "D"],
    [35, "D"],
    [34, "F"],
    [0, "F"],
  ])("score %i is grade %s", (score, grade) => {
    expect(gradeFor(score)).toBe(grade);
  });
});

describe("computeSafetyScore", () => {
  const year = 2024;
  const national = nationalRatesFor(year);

  it("scores exactly the national rates as 50 with ratios of 1", () => {
    const result = computeSafetyScore({ violentCrimePer100k: national.violent, propertyCrimePer100k: national.property, dataYear: year });
    expect(result.score).toBe(50);
    expect(result.violentVsNational).toBe(1);
    expect(result.propertyVsNational).toBe(1);
    expect(result.grade).toBe("C");
    expect(result.national.year).toBe(year);
  });

  it("matches the documented anchors: half the national rate is about 71, double is about 29", () => {
    const half = computeSafetyScore({ violentCrimePer100k: national.violent / 2, propertyCrimePer100k: national.property / 2, dataYear: year });
    expect(half.score).toBe(71);
    const double = computeSafetyScore({ violentCrimePer100k: national.violent * 2, propertyCrimePer100k: national.property * 2, dataYear: year });
    expect(double.score).toBe(29);
  });

  it("weights violent crime 70% and property crime 30%", () => {
    // violent ratio 2, property ratio 0 -> combined 1.4 ; violent 0, property 2 -> combined 0.6
    const violentHeavy = computeSafetyScore({ violentCrimePer100k: national.violent * 2, propertyCrimePer100k: 0, dataYear: year });
    const propertyHeavy = computeSafetyScore({ violentCrimePer100k: 0, propertyCrimePer100k: national.property * 2, dataYear: year });
    expect(violentHeavy.score).toBe(Math.round(100 / (1 + Math.pow(1.4, 1.3))));
    expect(propertyHeavy.score).toBe(Math.round(100 / (1 + Math.pow(0.6, 1.3))));
    expect(violentHeavy.score!).toBeLessThan(propertyHeavy.score!);
  });

  it("zero crime scores 100 / grade A", () => {
    const result = computeSafetyScore({ violentCrimePer100k: 0, propertyCrimePer100k: 0, dataYear: year });
    expect(result.score).toBe(100);
    expect(result.grade).toBe("A");
  });

  it("scores higher for lower crime (monotonic)", () => {
    const scores = [0.25, 0.5, 1, 2, 4].map(
      (k) => computeSafetyScore({ violentCrimePer100k: national.violent * k, propertyCrimePer100k: national.property * k, dataYear: year }).score!,
    );
    for (let i = 1; i < scores.length; i++) expect(scores[i]).toBeLessThan(scores[i - 1]);
  });

  it("scores from violent crime alone when property is missing, and the reverse", () => {
    const violentOnly = computeSafetyScore({ violentCrimePer100k: national.violent, propertyCrimePer100k: null, dataYear: year });
    expect(violentOnly.score).toBe(50);
    expect(violentOnly.propertyVsNational).toBeNull();
    const propertyOnly = computeSafetyScore({ violentCrimePer100k: null, propertyCrimePer100k: national.property * 2, dataYear: year });
    expect(propertyOnly.score).toBe(29);
    expect(propertyOnly.violentVsNational).toBeNull();
  });

  it("returns an all-null result with no usable rates", () => {
    const result = computeSafetyScore({ violentCrimePer100k: null, propertyCrimePer100k: null, dataYear: null });
    expect(result).toMatchObject({ score: null, grade: null, violentVsNational: null, propertyVsNational: null });
  });

  it("treats implausible rates as missing (data errors) instead of scoring them", () => {
    const result = computeSafetyScore({ violentCrimePer100k: 90_000, propertyCrimePer100k: national.property, dataYear: year });
    expect(result.violentVsNational).toBeNull();
    expect(result.score).toBe(50);
    expect(computeSafetyScore({ violentCrimePer100k: 90_000, propertyCrimePer100k: 900_000, dataYear: year }).score).toBeNull();
    expect(computeSafetyScore({ violentCrimePer100k: -5, propertyCrimePer100k: null, dataYear: year }).score).toBeNull();
  });

  it("uses the national rate of the data year", () => {
    const rate2022 = nationalRatesFor(2022).violent;
    expect(computeSafetyScore({ violentCrimePer100k: rate2022, propertyCrimePer100k: null, dataYear: 2022 }).score).toBe(50);
  });

  it("rounds the ratios to two decimals and always yields an integer 0-100 score", () => {
    const result = computeSafetyScore({ violentCrimePer100k: 123, propertyCrimePer100k: 456, dataYear: year });
    expect(result.violentVsNational).toBe(Math.round((123 / national.violent) * 100) / 100);
    expect(Number.isInteger(result.score)).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.score).toBeLessThanOrEqual(100);
  });
});

describe("reconcileRate", () => {
  it("keeps the stated rate when count and population are unknown", () => {
    expect(reconcileRate(400, null, null)).toEqual({ rate: 400, corrected: false });
    expect(reconcileRate(400, 10, null)).toEqual({ rate: 400, corrected: false });
    expect(reconcileRate(400, null, 1000)).toEqual({ rate: 400, corrected: false });
    expect(reconcileRate(null, null, null)).toEqual({ rate: null, corrected: false });
  });

  it("derives the rate from count and population when none is stated, without flagging a correction", () => {
    expect(reconcileRate(null, 50, 10_000)).toEqual({ rate: 500, corrected: false });
  });

  it("keeps a stated rate that agrees with its count and population (within 25%)", () => {
    expect(reconcileRate(520, 50, 10_000)).toEqual({ rate: 520, corrected: false });
    expect(reconcileRate(450, 50, 10_000)).toEqual({ rate: 450, corrected: false });
  });

  it("recalculates and flags a rate that disagrees, e.g. per 1,000 mistaken for per 100,000", () => {
    expect(reconcileRate(5, 50, 10_000)).toEqual({ rate: 500, corrected: true });
    expect(reconcileRate(50_000, 50, 10_000)).toEqual({ rate: 500, corrected: true });
  });

  it("ignores a zero or negative population and a negative count", () => {
    expect(reconcileRate(400, 10, 0)).toEqual({ rate: 400, corrected: false });
    expect(reconcileRate(400, 10, -5)).toEqual({ rate: 400, corrected: false });
    expect(reconcileRate(400, -1, 1000)).toEqual({ rate: 400, corrected: false });
  });

  it("handles a count of zero", () => {
    expect(reconcileRate(null, 0, 10_000)).toEqual({ rate: 0, corrected: false });
    // A stated rate of 300 against zero offenses is a clear disagreement.
    expect(reconcileRate(300, 0, 10_000)).toEqual({ rate: 0, corrected: true });
  });

  it("rounds the derived rate to one decimal", () => {
    expect(reconcileRate(null, 1, 3)).toEqual({ rate: 33_333.3, corrected: false });
  });
});

describe("capConfidenceForPopulation", () => {
  it("leaves confidence alone when the population is unknown", () => {
    expect(capConfidenceForPopulation("high", null)).toBe("high");
  });

  it("forces low under 1,000 residents", () => {
    expect(capConfidenceForPopulation("high", 999)).toBe("low");
    expect(capConfidenceForPopulation("medium", 500)).toBe("low");
    expect(capConfidenceForPopulation("low", 10)).toBe("low");
  });

  it("caps high at medium under 5,000", () => {
    expect(capConfidenceForPopulation("high", 1_000)).toBe("medium");
    expect(capConfidenceForPopulation("high", 4_999)).toBe("medium");
    expect(capConfidenceForPopulation("medium", 4_999)).toBe("medium");
    expect(capConfidenceForPopulation("low", 4_999)).toBe("low");
  });

  it("does not touch larger populations", () => {
    expect(capConfidenceForPopulation("high", 5_000)).toBe("high");
    expect(capConfidenceForPopulation("medium", 1_000_000)).toBe("medium");
  });

  it("a population of zero counts as tiny", () => {
    expect(capConfidenceForPopulation("high", 0)).toBe("low");
  });
});
