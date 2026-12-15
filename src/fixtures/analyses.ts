/** Analysis fixtures in every state a listing can be in. */
import type { AnalysisResult, DealRating, Listing, PropertyAnalysis, SearchListing } from "../lib/types";
import { FIXTURE_SEARCH_LISTINGS } from "./data";

const ANALYZED_AT = "2026-12-14T18:20:00.000Z";

type BodyKey = "excellent" | "good" | "fair" | "weak" | "poor";

interface Body {
  rating: DealRating;
  dealScore: number;
  /** Fair value as a fraction of the asking price. */
  fairLow: number;
  fairHigh: number;
  condition: number;
  finish: AnalysisResult["photoReview"]["finishLevel"];
  scores: AnalysisResult["scores"];
  headline: string;
  confidence: AnalysisResult["confidence"];
  coverage: AnalysisResult["photoReview"]["coverage"];
}

const BODIES: Record<BodyKey, Body> = {
  excellent: { rating: "excellent", dealScore: 88, fairLow: 1.1, fairHigh: 1.2, condition: 84, finish: "updated", scores: { location: 78, property: 74, unit: 86, overall: 84 }, headline: "Updated top-floor corner unit priced well under comparable sales", confidence: "high", coverage: "thorough" },
  good: { rating: "good", dealScore: 74, fairLow: 0.98, fairHigh: 1.1, condition: 76, finish: "updated", scores: { location: 80, property: 82, unit: 68, overall: 77 }, headline: "Amenity-rich elevator building at a fair price per square foot", confidence: "medium", coverage: "adequate" },
  fair: { rating: "fair", dealScore: 55, fairLow: 0.93, fairHigh: 1.03, condition: 62, finish: "average", scores: { location: 66, property: 61, unit: 58, overall: 60 }, headline: "Lake-view end unit priced near the middle of the market", confidence: "medium", coverage: "adequate" },
  weak: { rating: "weak", dealScore: 38, fairLow: 0.84, fairHigh: 0.94, condition: 49, finish: "dated", scores: { location: 52, property: 55, unit: 41, overall: 46 }, headline: "Dated unit near a busy road, asking more than its condition supports", confidence: "medium", coverage: "limited" },
  poor: { rating: "poor", dealScore: 19, fairLow: 0.74, fairHigh: 0.85, condition: 41, finish: "dated", scores: { location: 70, property: 48, unit: 35, overall: 38 }, headline: "Priced well above recent sales in the same complex", confidence: "low", coverage: "limited" },
};

const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

function buildResult(item: SearchListing, key: BodyKey): AnalysisResult {
  const b = BODIES[key];
  const l = item.listing;
  const ppsf = item.market.pricePerSqft ?? 0;
  const median = item.market.pool.medianPricePerSqft ?? 0;
  const photoCount = l.photos.length;
  return {
    headline: b.headline,
    summary: `${l.beds}-bedroom ${l.propertyType} of ${l.sqft?.toLocaleString("en-US")} sq ft built in ${l.yearBuilt}, listed at ${money(l.price)} (${money(ppsf)} per sq ft against a pool median of ${money(median)}). Association dues are ${l.hoaFeeMonthly ? `${money(l.hoaFeeMonthly)} a month` : "not listed"}.`,
    deal: {
      score: b.dealScore,
      rating: b.rating,
      fairValueLow: Math.round((l.price * b.fairLow) / 500) * 500,
      fairValueHigh: Math.round((l.price * b.fairHigh) / 500) * 500,
      reasoning:
        key === "excellent" || key === "good"
          ? `Price per square foot sits in the lower part of the pool and recent sales in the building cleared at a similar level. Condition looks better than the price implies, and the monthly dues are in line with comparable associations.`
          : key === "fair"
            ? `Price per square foot is close to the pool median. The lake view and garage justify a small premium, but the dues are above the median and the unit shows no recent updates beyond the kitchen.`
            : `Price per square foot is above the pool median while the photos show dated finishes. Comparable units have sold for less, and the days on market suggest buyers agree.`,
      negotiation:
        key === "excellent"
          ? "The listing has already dropped once. An offer a few percent under ask is reasonable, but there is little room to push much further."
          : key === "good"
            ? "Ask what the seller will cover toward the pending special assessment discussion and request the last two years of association financials before offering."
            : "Open below ask and cite the comparable sales. Ask for the association's reserve study and any planned special assessments before committing.",
    },
    photoReview: {
      conditionScore: b.condition,
      finishLevel: b.finish,
      overview:
        key === "poor" || key === "weak"
          ? "The photos show clean but dated rooms: older cabinetry, worn flooring and basic fixtures. Nothing looks damaged, but little has been updated."
          : "The photos show well-kept rooms with recent paint and updated counters. Natural light is good and nothing looks neglected.",
      rooms: [
        { room: "Exterior", condition: "good", notes: "Siding and roofline look maintained; landscaping is tidy.", photoRefs: [1] },
        { room: "Living room", condition: key === "poor" ? "fair" : "good", notes: key === "poor" ? "Flooring is worn at the walkways; paint looks tired." : "Fresh paint, clean flooring and generous window light.", photoRefs: [2] },
        { room: "Kitchen", condition: key === "excellent" ? "excellent" : key === "poor" ? "fair" : "good", notes: key === "excellent" ? "Newer counters and appliances; soft-close cabinetry." : "Serviceable layout; cabinets and counters show their age.", photoRefs: photoCount >= 3 ? [3] : [2] },
        ...(photoCount >= 5 ? [{ room: "Primary bedroom", condition: "good" as const, notes: "Room for a queen bed and a dresser; the closet door is not shown.", photoRefs: [4] }] : []),
        ...(photoCount >= 4 ? [{ room: "Bathroom", condition: key === "poor" || key === "weak" ? ("fair" as const) : ("good" as const), notes: key === "poor" || key === "weak" ? "Original tile and vanity; caulking looks worn around the tub." : "Updated vanity and surround; no visible staining.", photoRefs: [photoCount >= 5 ? 5 : 4] }] : []),
      ],
      redFlags: key === "poor" ? ["Water staining is visible on the ceiling near the bathroom fan in one photo"] : key === "weak" ? ["Worn caulking and discolored grout around the tub"] : [],
      notShown: ["Laundry area", "Closets and storage", key === "excellent" ? "Parking area" : "Water heater and furnace"],
      coverage: b.coverage,
    },
    strengths: {
      location: key === "poor" ? ["Quiet township with very low reported crime", "Wooded setting away from through traffic"] : ["Short drive to shopping, dining and the lakefront", "Clear of the interstate and rail corridors beyond your buffers"],
      property: key === "weak" ? ["Active association with a funded reserve"] : ["Elevator, clubhouse and pool maintained by the association", "Exterior upkeep and water are covered by dues", "Low unit turnover suggests a stable community"],
      unit: key === "poor" ? ["Split bedroom layout gives some privacy"] : ["Updated kitchen with newer counters", "In-unit laundry hookups", "South-facing balcony with afternoon light"],
    },
    weaknesses: {
      location: key === "weak" ? ["Busy state route within 500 ft adds traffic noise", "Retail-corridor crime raises property theft risk"] : ["Limited public transit options", "Winter lake-effect snow can make the access road slow"],
      property: key === "excellent" ? ["Building is over 25 years old; roof age was not stated"] : ["Dues are above the median for comparable associations", "Association financials were not provided in the listing"],
      unit: key === "excellent" ? ["Only one full bathroom"] : ["Original bathroom fixtures", "Limited closet space shown in the photos"],
    },
    scores: b.scores,
    questionsToAsk: [
      "What does the monthly fee include, and when did it last increase?",
      "Are any special assessments planned or pending?",
      "How old are the roof, windows and HVAC, and who is responsible for each?",
      "How many units are owner-occupied versus rented?",
    ],
    confidence: b.confidence,
  };
}

function buildAnalysis(item: SearchListing, key: BodyKey, extra: Partial<PropertyAnalysis> = {}): PropertyAnalysis {
  const listing: Listing = item.listing;
  return {
    listingId: listing.id,
    fingerprint: item.fingerprint,
    listing,
    result: buildResult(item, key),
    photoUrls: listing.photos,
    model: "fixture-model",
    effort: "high",
    promptVersion: "fixture-1",
    usage: { inputTokens: 18_400, outputTokens: 2_150, estimatedCostUsd: 0.14 },
    analyzedAt: ANALYZED_AT,
    method: "claude",
    ...extra,
  };
}

const byN = (n: number): SearchListing => {
  const found = FIXTURE_SEARCH_LISTINGS.find((i) => i.listing.id === `sample:fx-${n}`);
  if (!found) throw new Error(`fixture listing ${n} missing`);
  return found;
};

/** An analysis of a listing that had no photos: nothing to judge. */
function withoutPhotos(analysis: PropertyAnalysis): PropertyAnalysis {
  const { photoReview } = analysis.result;
  return {
    ...analysis,
    listing: { ...analysis.listing, photos: [], photoCount: 0 },
    photoUrls: [],
    result: {
      ...analysis.result,
      headline: "No photos in the listing, so the unit's condition is unknown",
      photoReview: {
        ...photoReview,
        conditionScore: null,
        overview: "The listing has no photos, so condition and finish could not be judged.",
        rooms: [],
        redFlags: [],
        notShown: ["Every room", "Exterior", "Kitchen and bathrooms"],
        coverage: "none",
      },
      confidence: "low",
    },
  };
}

/** Cached analyses: excellent, good, stale (listing changed), no photos, poor with unknown cost, weak sample, good. */
export const FIXTURE_ANALYSES: Record<string, PropertyAnalysis> = Object.fromEntries(
  [
    buildAnalysis(byN(1), "excellent"),
    buildAnalysis(byN(3), "good"),
    buildAnalysis(byN(8), "fair", { fingerprint: "fp-fx-8-older" }),
    withoutPhotos(buildAnalysis(byN(9), "fair")),
    buildAnalysis(byN(11), "poor", { usage: { inputTokens: 15_000, outputTokens: 1_900, estimatedCostUsd: null } }),
    buildAnalysis(byN(12), "weak", { method: "sample", model: "sample", usage: { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 } }),
    buildAnalysis(byN(13), "good"),
  ].map((a) => [a.listingId, a]),
);

/** A fresh analysis for any listing, as the analyze endpoint would return it. */
export function fixtureAnalysisFor(item: SearchListing, key: BodyKey = "good"): PropertyAnalysis {
  return buildAnalysis(item, key, { analyzedAt: "2026-12-15T15:05:00.000Z" });
}

/** Deal bodies cycled by the mock server so successive analyses differ. */
export const FIXTURE_ANALYSIS_ORDER: BodyKey[] = ["good", "excellent", "fair", "weak", "good", "fair", "excellent", "poor"];
