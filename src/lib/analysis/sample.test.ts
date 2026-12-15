import { describe, expect, it } from "vitest";
import type { AnalysisInput } from "../modules";
import { makeAreaRef, makeAssessment, makeFeature, makeGeo, makeListing, makeMarketContext, makeMarketStats } from "../testing/factories";
import type { Listing } from "../types";
import { dealRatingFor, overallScore } from "./schema";
import { SAMPLE_PROMPT_VERSION, sampleAnalysis } from "./sample";

const NOW = new Date("2026-03-10T12:00:00.000Z");
const forbidden = /\bnull\b|undefined|NaN/;

const strip = <T extends { sig: string }>({ sig: _sig, ...rest }: T) => (void _sig, rest);

function input(listing: Partial<Listing> = {}, extra: Partial<AnalysisInput> = {}): AnalysisInput {
  return {
    item: { listing: makeListing(listing), market: makeMarketContext(), fingerprint: "fp-1" },
    geo: strip(makeGeo()),
    area: makeAreaRef(),
    safety: strip(makeAssessment({ score: 72 })),
    ...extra,
  };
}

const demoPhotos = ["exterior-a", "living-a", "kitchen-a", "bedroom-a", "bath-a", "balcony-a", "bedroom-b"].map((n) => `/demo/photos/${n}.svg`);

function sparse(): AnalysisInput {
  return {
    item: {
      listing: makeListing({ beds: null, baths: null, sqft: null, yearBuilt: null, hoaFeeMonthly: null, taxAnnual: null, daysOnMarket: null, listDate: null, description: null, garageSpaces: null, stories: null }),
      market: makeMarketContext({
        pricePerSqft: null,
        pricePerSqftPercentile: null,
        pool: makeMarketStats({ medianPrice: null, medianPricePerSqft: null, medianSqft: null, medianHoaFeeMonthly: null, medianYearBuilt: null, medianDaysOnMarket: null, p25PricePerSqft: null, p75PricePerSqft: null }),
      }),
      fingerprint: "fp-sparse",
    },
    geo: null,
    area: null,
    safety: null,
  };
}

describe("sampleAnalysis: record", () => {
  it("is labeled as a sample and costs nothing", () => {
    const subject = input();
    const result = sampleAnalysis(subject, 24, NOW);
    expect(result).toMatchObject({
      listingId: "sample:1",
      fingerprint: "fp-1",
      model: "sample-rules",
      promptVersion: SAMPLE_PROMPT_VERSION,
      method: "sample",
      analyzedAt: NOW.toISOString(),
      usage: { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 },
    });
    expect(result.result.summary).toMatch(/Sample analysis \(demo mode\)/);
    expect(result.listing).toBe(subject.item.listing);
  });

  it("lists the first maxPhotos photos as the ones sent", () => {
    const listing = { photos: demoPhotos, photoCount: demoPhotos.length };
    expect(sampleAnalysis(input(listing), 3, NOW).photoUrls).toEqual(demoPhotos.slice(0, 3));
    expect(sampleAnalysis(input(listing), 100, NOW).photoUrls).toEqual(demoPhotos);
    expect(sampleAnalysis(input(listing), 0, NOW).photoUrls).toEqual([]);
    expect(sampleAnalysis(input(listing), -4, NOW).photoUrls).toEqual([]);
  });
});

describe("sampleAnalysis: result is well formed", () => {
  const cases: [string, AnalysisInput][] = [
    ["a full listing", input({ photos: demoPhotos, photoCount: 7, description: "Updated kitchen with granite counters. Move-in ready." })],
    ["a sparse listing", sparse()],
    ["a dated listing with an assessment", input({ description: "Original finishes, needs TLC. Special assessment pending. Estate sale, as-is." })],
    ["a listing near a road and rail", input({}, { geo: strip(makeGeo({ roads: { motorway: makeFeature({ distanceFt: 600 }) }, rail: makeFeature({ kind: "rail", distanceFt: 900, name: "CSX" }) })) })],
  ];

  it.each(cases)("%s: scores are whole numbers in range and consistent", (_name, subject) => {
    const { result } = sampleAnalysis(subject, 24, NOW);
    for (const score of [result.deal.score, result.scores.location, result.scores.property, result.scores.unit, result.scores.overall]) {
      expect(Number.isInteger(score)).toBe(true);
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(100);
    }
    expect(result.deal.rating).toBe(dealRatingFor(result.deal.score));
    expect(result.scores.overall).toBe(overallScore({ deal: result.deal.score, unit: result.scores.unit, property: result.scores.property, location: result.scores.location }));
  });

  it.each(cases)("%s: fair value is a positive, ordered range around the price", (_name, subject) => {
    const { result } = sampleAnalysis(subject, 24, NOW);
    const price = subject.item.listing.price;
    expect(result.deal.fairValueLow).toBeGreaterThan(0);
    expect(result.deal.fairValueHigh).toBeGreaterThan(result.deal.fairValueLow);
    expect(result.deal.fairValueLow).toBeLessThan(price * 1.2);
    expect(result.deal.fairValueHigh).toBeGreaterThan(price * 0.8);
  });

  it.each(cases)("%s: never prints null, undefined or NaN", (_name, subject) => {
    expect(JSON.stringify(sampleAnalysis(subject, 24, NOW).result.headline + sampleAnalysis(subject, 24, NOW).result.summary)).not.toMatch(forbidden);
    const { result } = sampleAnalysis(subject, 24, NOW);
    const text = [result.headline, result.summary, result.deal.reasoning, result.deal.negotiation, ...Object.values(result.strengths).flat(), ...Object.values(result.weaknesses).flat(), ...result.questionsToAsk].join("\n");
    expect(text).not.toMatch(forbidden);
  });

  it.each(cases)("%s: text bullets are capped and non-empty", (_name, subject) => {
    const { result } = sampleAnalysis(subject, 24, NOW);
    for (const list of [...Object.values(result.strengths), ...Object.values(result.weaknesses)]) {
      expect(list.length).toBeLessThanOrEqual(5);
      for (const item of list) expect(item.trim()).not.toBe("");
    }
    expect(result.questionsToAsk.length).toBeGreaterThan(0);
    expect(result.questionsToAsk.length).toBeLessThanOrEqual(6);
    expect(result.headline.length).toBeGreaterThan(10);
  });

  it("keeps the deal score inside 15-90 even for extreme inputs", () => {
    const cheap = input({ description: "updated renovated remodeled granite quartz", priceReduction: 10_000, daysOnMarket: 200 }, { });
    cheap.item.market = makeMarketContext({ pricePerSqftPercentile: 0 });
    expect(sampleAnalysis(cheap, 24, NOW).result.deal.score).toBeLessThanOrEqual(90);
    const dear = input({ description: "assessment as-is needs TLC estate worn", daysOnMarket: 1 });
    dear.item.market = makeMarketContext({ pricePerSqftPercentile: 100, pool: makeMarketStats({ medianHoaFeeMonthly: 100 }) });
    expect(sampleAnalysis(dear, 24, NOW).result.deal.score).toBeGreaterThanOrEqual(15);
  });
});

describe("sampleAnalysis: photos", () => {
  it("reviews no photos when there are none", () => {
    const { result } = sampleAnalysis(input({ photos: [], photoCount: 0 }), 24, NOW);
    expect(result.photoReview).toMatchObject({ conditionScore: null, rooms: [], coverage: "none" });
  });

  it("reviews rooms from the demo photo names with valid 1-based references", () => {
    const { result } = sampleAnalysis(input({ photos: demoPhotos, photoCount: demoPhotos.length }), 24, NOW);
    const rooms = Object.fromEntries(result.photoReview.rooms.map((room) => [room.room, room.photoRefs]));
    expect(rooms["Kitchen"]).toEqual([3]);
    expect(rooms["Bedroom"]).toEqual([4, 7]);
    for (const room of result.photoReview.rooms) {
      for (const ref of room.photoRefs) expect(ref).toBeGreaterThanOrEqual(1);
      for (const ref of room.photoRefs) expect(ref).toBeLessThanOrEqual(demoPhotos.length);
    }
    expect(result.photoReview.conditionScore).not.toBeNull();
    expect(result.photoReview.coverage).toBe("adequate");
  });

  it("references only photos that were actually 'sent'", () => {
    const { result } = sampleAnalysis(input({ photos: demoPhotos, photoCount: demoPhotos.length }), 3, NOW);
    for (const room of result.photoReview.rooms) for (const ref of room.photoRefs) expect(ref).toBeLessThanOrEqual(3);
    expect(result.photoReview.coverage).toBe("limited");
  });
});

describe("sampleAnalysis: rules", () => {
  it("rates a renovated description above a dated one", () => {
    const good = sampleAnalysis(input({ description: "Renovated and remodeled, new roof, granite, quartz." }), 24, NOW).result;
    const bad = sampleAnalysis(input({ description: "Original, dated, worn, needs TLC. Sold as-is." }), 24, NOW).result;
    expect(good.photoReview.finishLevel).not.toBe(bad.photoReview.finishLevel);
    expect(good.scores.unit).toBeGreaterThan(bad.scores.unit);
    expect(good.deal.score).toBeGreaterThan(bad.deal.score);
  });

  it("flags a mentioned assessment as a red flag and a property weakness", () => {
    const { result } = sampleAnalysis(input({ description: "Special assessment pending for roof." }), 24, NOW);
    expect(result.photoReview.redFlags.length).toBeGreaterThan(0);
    expect(result.weaknesses.property.join(" ")).toMatch(/assessment/i);
  });

  it("scores a lower association fee than the median better than a higher one", () => {
    const cheap = input({ hoaFeeMonthly: 100 });
    const dear = input({ hoaFeeMonthly: 500 });
    expect(sampleAnalysis(cheap, 24, NOW).result.scores.property).toBeGreaterThan(sampleAnalysis(dear, 24, NOW).result.scores.property);
  });

  it("scores a safer area and a quieter location higher", () => {
    const quiet = input({}, { safety: strip(makeAssessment({ score: 90 })), geo: strip(makeGeo()) });
    const loud = input({}, { safety: strip(makeAssessment({ score: 30 })), geo: strip(makeGeo({ rail: makeFeature({ kind: "rail", distanceFt: 800 }) })) });
    expect(sampleAnalysis(quiet, 24, NOW).result.scores.location).toBeGreaterThan(sampleAnalysis(loud, 24, NOW).result.scores.location);
  });

  it("calls out a rail line and a close road as location weaknesses", () => {
    const subject = input({}, { geo: strip(makeGeo({ roads: { primary: makeFeature({ kind: "primary", distanceFt: 700 }) }, rail: makeFeature({ kind: "rail", distanceFt: 900 }) })) });
    const weaknesses = sampleAnalysis(subject, 24, NOW).result.weaknesses.location.join(" ");
    expect(weaknesses).toMatch(/traffic noise/);
    expect(weaknesses).toMatch(/Rail line 900 ft/);
  });

  it("says safety could not be assessed when there is no score", () => {
    const subject = input({}, { safety: strip(makeAssessment({ score: null, grade: null })) });
    expect(sampleAnalysis(subject, 24, NOW).result.weaknesses.location.join(" ")).toMatch(/could not be assessed/);
  });

  it("asks about a missing association fee first", () => {
    const { result } = sampleAnalysis(input({ hoaFeeMonthly: null }), 24, NOW);
    expect(result.questionsToAsk[0]).toMatch(/association fee/i);
    expect(result.confidence).toBe("low");
  });

  it("uses medium confidence when size and fee are known", () => {
    expect(sampleAnalysis(input(), 24, NOW).result.confidence).toBe("medium");
  });

  it("negotiation advice reflects a stale or reduced listing", () => {
    expect(sampleAnalysis(input({ daysOnMarket: 90 }), 24, NOW).result.deal.negotiation).toMatch(/room to offer below asking/);
    expect(sampleAnalysis(input({ daysOnMarket: 3, priceReduction: null }), 24, NOW).result.deal.negotiation).toMatch(/fresh/);
  });

  // sample.ts: NEGATIVE_WORDS contains "dated", which is a substring of the positive word "updated", so any
  // listing that says "updated" is also reported as having "dated finishes or work needed".
  it.fails("does not read the word 'updated' as 'dated'", () => {
    const { result } = sampleAnalysis(input({ description: "Updated kitchen and bath, recently renovated." }), 24, NOW);
    expect(result.weaknesses.unit.join(" ")).not.toMatch(/dated finishes/);
  });

  // sample.ts: the only branch for scores below 60 says "near the US average", which is wrong for a score such as 20
  // (reported crime several times the national rate).
  it.fails("does not describe a very low safety score as near the US average", () => {
    const subject = input({}, { safety: strip(makeAssessment({ score: 20 })) });
    expect(sampleAnalysis(subject, 24, NOW).result.weaknesses.location.join(" ")).not.toMatch(/near the US average/);
  });
});
