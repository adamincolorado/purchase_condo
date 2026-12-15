import { describe, expect, it } from "vitest";
import { SAMPLE_AREAS, SAMPLE_AREA_SCORES, type SampleAreaId } from "../sample/areas";
import { makeAreaRef } from "../testing/factories";
import { gradeFor } from "./score";
import { sampleAssessment } from "./sample";

const NOW = new Date("2026-03-10T12:00:00.000Z");
const ids = Object.keys(SAMPLE_AREAS) as SampleAreaId[];
const scored = ids.filter((id) => SAMPLE_AREA_SCORES[id] !== null);
const unscored = ids.filter((id) => SAMPLE_AREA_SCORES[id] === null);

describe("sampleAssessment", () => {
  it("covers both scored and unscored demo areas", () => {
    expect(scored.length).toBeGreaterThan(0);
    expect(unscored.length).toBeGreaterThan(0);
  });

  it.each(scored)("reproduces the target score for demo area %s (within rounding)", (id) => {
    const result = sampleAssessment(SAMPLE_AREAS[id], NOW);
    expect(Math.abs(result.score! - SAMPLE_AREA_SCORES[id]!)).toBeLessThanOrEqual(1);
    expect(result.grade).toBe(gradeFor(result.score!));
  });

  it.each(scored)("is internally consistent for %s", (id) => {
    const result = sampleAssessment(SAMPLE_AREAS[id], NOW);
    expect(result).toMatchObject({
      areaKey: SAMPLE_AREAS[id].key,
      area: SAMPLE_AREAS[id],
      method: "sample",
      model: null,
      sources: [],
      assessedAt: NOW.toISOString(),
      confidence: "medium",
    });
    expect(result.violentCrimePer100k).toBeGreaterThan(0);
    expect(result.propertyCrimePer100k).toBeGreaterThan(0);
    // Above the national average score means crime below the national rate, and vice versa.
    if (result.score! > 50) expect(result.violentVsNational!).toBeLessThan(1);
    if (result.score! < 50) expect(result.violentVsNational!).toBeGreaterThan(1);
    expect(result.summary).toMatch(/Demo data/);
    expect(result.dataYear).not.toBeNull();
  });

  it.each(unscored)("demonstrates an unassessable area for %s", (id) => {
    const result = sampleAssessment(SAMPLE_AREAS[id], NOW);
    expect(result).toMatchObject({
      score: null,
      grade: null,
      violentCrimePer100k: null,
      propertyCrimePer100k: null,
      violentVsNational: null,
      propertyVsNational: null,
      dataYear: null,
      confidence: "low",
      method: "sample",
    });
    expect(result.summary).toMatch(/Demo data/);
  });

  it("treats an unknown sample-area key as unassessed instead of throwing", () => {
    const result = sampleAssessment(makeAreaRef({ key: "sample|nowhere", source: "sample" }), NOW);
    expect(result.score).toBeNull();
    expect(result.method).toBe("sample");
  });

  it("never prints null, undefined or NaN", () => {
    for (const id of ids) {
      expect(JSON.stringify(sampleAssessment(SAMPLE_AREAS[id], NOW))).not.toMatch(/undefined|NaN/);
    }
  });

  it("uses the supplied clock", () => {
    expect(sampleAssessment(SAMPLE_AREAS[ids[0]], new Date("2030-01-02T03:04:05Z")).assessedAt).toBe("2030-01-02T03:04:05.000Z");
  });
});
