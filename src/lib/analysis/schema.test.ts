import { describe, expect, it } from "vitest";
import { clampScore, dealRatingFor, InvalidAnalysisError, modelAnalysisSchema, normalizeAnalysis, OVERALL_WEIGHTS, overallScore, type ModelAnalysis } from "./schema";

function model(overrides: Partial<ModelAnalysis> = {}): ModelAnalysis {
  return {
    headline: "  A tidy condo at a fair price  ",
    summary: "  Worth a look.  ",
    deal: { score: 62, fairValueLow: 180_000, fairValueHigh: 195_000, reasoning: " r ", negotiation: " n " },
    photoReview: {
      conditionScore: 71,
      finishLevel: "updated",
      overview: " overview ",
      rooms: [{ room: "Kitchen", condition: "good", notes: "Quartz counters", photoRefs: [2, 1] }],
      redFlags: ["Water stain"],
      notShown: ["Furnace"],
      coverage: "adequate",
    },
    strengths: { location: ["Near shops"], property: ["Newer roof"], unit: ["Bright"] },
    weaknesses: { location: ["Busy road"], property: ["High fee"], unit: ["Small"] },
    scores: { location: 60, property: 55, unit: 70 },
    questionsToAsk: ["What does the fee cover?"],
    confidence: "medium",
    ...overrides,
  };
}

describe("clampScore", () => {
  it("rounds and clamps to 0-100", () => {
    expect(clampScore(49.5)).toBe(50);
    expect(clampScore(49.4)).toBe(49);
    expect(clampScore(-20)).toBe(0);
    expect(clampScore(250)).toBe(100);
    expect(clampScore(0)).toBe(0);
    expect(clampScore(100)).toBe(100);
  });

  it("maps NaN and -Infinity to 0", () => {
    expect(clampScore(Number.NaN)).toBe(0);
    expect(clampScore(Number.NEGATIVE_INFINITY)).toBe(0);
  });
});

describe("dealRatingFor", () => {
  it.each([
    [100, "excellent"],
    [80, "excellent"],
    [79, "good"],
    [65, "good"],
    [64, "fair"],
    [45, "fair"],
    [44, "weak"],
    [30, "weak"],
    [29, "poor"],
    [0, "poor"],
  ])("deal score %i is %s", (score, rating) => {
    expect(dealRatingFor(score)).toBe(rating);
  });
});

describe("overallScore", () => {
  it("weights add up to 1", () => {
    const sum = Object.values(OVERALL_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it("blends 35% deal, 25% unit, 20% property, 20% location", () => {
    expect(overallScore({ deal: 100, unit: 0, property: 0, location: 0 })).toBe(35);
    expect(overallScore({ deal: 0, unit: 100, property: 0, location: 0 })).toBe(25);
    expect(overallScore({ deal: 0, unit: 0, property: 100, location: 0 })).toBe(20);
    expect(overallScore({ deal: 0, unit: 0, property: 0, location: 100 })).toBe(20);
  });

  it("is the common value when all four agree, and stays in range", () => {
    expect(overallScore({ deal: 64, unit: 64, property: 64, location: 64 })).toBe(64);
    expect(overallScore({ deal: 100, unit: 100, property: 100, location: 100 })).toBe(100);
    expect(overallScore({ deal: 0, unit: 0, property: 0, location: 0 })).toBe(0);
  });
});

describe("modelAnalysisSchema", () => {
  it("accepts a complete model answer and rejects a missing section", () => {
    expect(modelAnalysisSchema.safeParse(model()).success).toBe(true);
    const { deal: _deal, ...rest } = model();
    void _deal;
    expect(modelAnalysisSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects values outside the enums", () => {
    expect(modelAnalysisSchema.safeParse({ ...model(), confidence: "certain" }).success).toBe(false);
  });
});

describe("normalizeAnalysis", () => {
  it("assembles the result, trimming text and deriving rating and overall", () => {
    const result = normalizeAnalysis(model(), 5);
    expect(result.headline).toBe("A tidy condo at a fair price");
    expect(result.summary).toBe("Worth a look.");
    expect(result.deal).toMatchObject({ score: 62, rating: "fair", fairValueLow: 180_000, fairValueHigh: 195_000, reasoning: "r", negotiation: "n" });
    expect(result.scores).toEqual({ location: 60, property: 55, unit: 70, overall: overallScore({ deal: 62, unit: 70, property: 55, location: 60 }) });
    expect(result.confidence).toBe("medium");
    expect(result.photoReview.overview).toBe("overview");
  });

  it("derives the rating from the clamped deal score, not from anything the model said", () => {
    const result = normalizeAnalysis(model({ deal: { ...model().deal, score: 140 } }), 3);
    expect(result.deal.score).toBe(100);
    expect(result.deal.rating).toBe("excellent");
    expect(normalizeAnalysis(model({ deal: { ...model().deal, score: -5 } }), 3).deal.rating).toBe("poor");
  });

  it("clamps sub-scores and uses the clamped values in the overall score", () => {
    const result = normalizeAnalysis(model({ scores: { location: 500, property: -9, unit: 50.4 } }), 3);
    expect(result.scores).toMatchObject({ location: 100, property: 0, unit: 50 });
    expect(result.scores.overall).toBe(overallScore({ deal: 62, unit: 50, property: 0, location: 100 }));
  });

  it("swaps a fair-value range given the wrong way round and rounds to whole dollars", () => {
    const result = normalizeAnalysis(model({ deal: { ...model().deal, fairValueLow: 200_000.6, fairValueHigh: 180_000.4 } }), 3);
    expect(result.deal.fairValueLow).toBe(180_000);
    expect(result.deal.fairValueHigh).toBe(200_001);
  });

  it.each([
    ["zero", 0, 0],
    ["negative", -5, 100_000],
    ["both zero", 0, 0],
    ["NaN", Number.NaN, 100_000],
    ["Infinity", Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
  ])("rejects an unusable fair value (%s)", (_name, low, high) => {
    const bad = model({ deal: { ...model().deal, fairValueLow: low, fairValueHigh: high } });
    expect(() => normalizeAnalysis(bad, 3)).toThrow(InvalidAnalysisError);
  });

  it("rejects an empty or whitespace headline or summary", () => {
    expect(() => normalizeAnalysis(model({ headline: "   " }), 3)).toThrow(InvalidAnalysisError);
    expect(() => normalizeAnalysis(model({ summary: "" }), 3)).toThrow(InvalidAnalysisError);
  });

  describe("photo review", () => {
    it("without photos: no condition score, no rooms, coverage none, whatever the model said", () => {
      const result = normalizeAnalysis(model(), 0);
      expect(result.photoReview.conditionScore).toBeNull();
      expect(result.photoReview.rooms).toEqual([]);
      expect(result.photoReview.coverage).toBe("none");
      // Things not tied to photos survive.
      expect(result.photoReview.finishLevel).toBe("updated");
      expect(result.photoReview.notShown).toEqual(["Furnace"]);
    });

    it("with photos: keeps and clamps the condition score", () => {
      expect(normalizeAnalysis(model(), 4).photoReview.conditionScore).toBe(71);
      const high = model({ photoReview: { ...model().photoReview, conditionScore: 400 } });
      expect(normalizeAnalysis(high, 4).photoReview.conditionScore).toBe(100);
      const none = model({ photoReview: { ...model().photoReview, conditionScore: null } });
      expect(normalizeAnalysis(none, 4).photoReview.conditionScore).toBeNull();
    });

    it("with photos: coverage 'none' is upgraded to 'limited' because photos were seen", () => {
      const none = model({ photoReview: { ...model().photoReview, coverage: "none" } });
      expect(normalizeAnalysis(none, 2).photoReview.coverage).toBe("limited");
      expect(normalizeAnalysis(model({ photoReview: { ...model().photoReview, coverage: "thorough" } }), 2).photoReview.coverage).toBe("thorough");
    });

    it("keeps only valid, unique, sorted 1-based photo references", () => {
      const rooms = [{ room: "Kitchen", condition: "good" as const, notes: "ok", photoRefs: [4, 0, 2, 2.4, 9, -1, 1] }];
      const result = normalizeAnalysis(model({ photoReview: { ...model().photoReview, rooms } }), 4);
      expect(result.photoReview.rooms[0].photoRefs).toEqual([1, 2, 4]);
    });

    it("drops rooms without a name or notes, trims the rest and caps at 14", () => {
      const rooms = [
        { room: "  ", condition: "good" as const, notes: "x", photoRefs: [1] },
        { room: "Bath", condition: "fair" as const, notes: "   ", photoRefs: [1] },
        ...Array.from({ length: 20 }, (_, i) => ({ room: ` Room ${i} `, condition: "good" as const, notes: " n ", photoRefs: [1] })),
      ];
      const result = normalizeAnalysis(model({ photoReview: { ...model().photoReview, rooms } }), 3);
      expect(result.photoReview.rooms).toHaveLength(14);
      expect(result.photoReview.rooms[0]).toMatchObject({ room: "Room 0", notes: "n" });
    });
  });

  describe("bullet lists", () => {
    it("strips bullet markers, trims, drops blanks and de-duplicates case-insensitively", () => {
      const result = normalizeAnalysis(
        model({ strengths: { location: ["- Near shops", "* near SHOPS", "• Quiet street", "   ", ""], property: [], unit: [] } }),
        3,
      );
      expect(result.strengths.location).toEqual(["Near shops", "Quiet street"]);
    });

    it("caps each group at 6 bullets, red flags at 6 and questions at 8", () => {
      const many = Array.from({ length: 12 }, (_, i) => `point ${i}`);
      const result = normalizeAnalysis(
        model({
          weaknesses: { location: many, property: many, unit: many },
          photoReview: { ...model().photoReview, redFlags: many, notShown: many },
          questionsToAsk: many,
        }),
        3,
      );
      expect(result.weaknesses.location).toHaveLength(6);
      expect(result.weaknesses.unit).toHaveLength(6);
      expect(result.photoReview.redFlags).toHaveLength(6);
      expect(result.photoReview.notShown).toHaveLength(6);
      expect(result.questionsToAsk).toHaveLength(8);
    });

    // schema.ts cleanBullets: the marker pattern /^\s*[-*•]\s*/ allows zero spaces after the marker, so a leading minus
    // sign is eaten and "-12% vs the median" becomes "12% vs the median" (the opposite meaning).
    it.fails("keeps a leading minus sign that is part of a number", () => {
      const result = normalizeAnalysis(model({ strengths: { location: ["-12% price per sq ft versus the median"], property: [], unit: [] } }), 3);
      expect(result.strengths.location).toEqual(["-12% price per sq ft versus the median"]);
    });

    // schema.ts cleanBullets: only one "*" is stripped, so markdown bold at the start leaves stray asterisks.
    it.fails("does not leave stray asterisks when a bullet starts with markdown bold", () => {
      const result = normalizeAnalysis(model({ strengths: { location: ["**Quiet street** near shops"], property: [], unit: [] } }), 3);
      expect(result.strengths.location[0]).not.toMatch(/^\*/);
    });

    it("keeps the first occurrence order", () => {
      const result = normalizeAnalysis(model({ questionsToAsk: ["b", "a", "B"] }), 3);
      expect(result.questionsToAsk).toEqual(["b", "a"]);
    });
  });
});
