/**
 * Demo mode: a rule-based stand-in for the AI analysis, so the whole flow can
 * be tried without an API key. It is generated from the sample listing's own
 * fields and is always labeled as a sample; it never runs for real listings.
 *
 * Pure apart from the timestamp.
 */
import type { AnalysisInput } from "../modules";
import { featureLabel } from "../pipeline/filters";
import type {
  AnalysisResult,
  FinishLevel,
  Listing,
  NearbyFeature,
  PropertyAnalysis,
  RoomCondition,
  RoomReview,
} from "../types";
import { clampScore, dealRatingFor, overallScore } from "./schema";

export const SAMPLE_PROMPT_VERSION = "sample-v3";

const POSITIVE_WORDS = [
  "updated",
  "renovated",
  "remodeled",
  "new furnace",
  "new roof",
  "new windows",
  "quartz",
  "granite",
  "stainless",
  "move-in ready",
  "freshly painted",
];
const NEGATIVE_WORDS = ["dated", "original", "as-is", "as is", "needs", "tlc", "estate", "handyman", "worn"];

/** Whole words only, so "updated" does not count as "dated". */
function wordPatterns(words: readonly string[]): RegExp[] {
  return words.map((word) => new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"));
}
const POSITIVE_PATTERNS = wordPatterns(POSITIVE_WORDS);
const NEGATIVE_PATTERNS = wordPatterns(NEGATIVE_WORDS);

function countMatches(text: string, patterns: readonly RegExp[]): number {
  return patterns.reduce((count, pattern) => count + (pattern.test(text) ? 1 : 0), 0);
}

function dollars(value: number): string {
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

function feet(value: number): string {
  return `${Math.round(value).toLocaleString("en-US")} ft`;
}

function roundTo(value: number, step: number): number {
  return Math.round(value / step) * step;
}

function finishLevelFor(condition: number): FinishLevel {
  if (condition >= 82) return "renovated";
  if (condition >= 68) return "updated";
  if (condition >= 52) return "average";
  if (condition >= 38) return "dated";
  return "needs_work";
}

function roomConditionFor(score: number): RoomCondition {
  if (score >= 80) return "excellent";
  if (score >= 60) return "good";
  if (score >= 40) return "fair";
  return "poor";
}

const ROOMS: { key: string; room: string; delta: number; notes: Record<RoomCondition, string> }[] = [
  {
    key: "exterior",
    room: "Exterior and grounds",
    delta: 0,
    notes: {
      excellent: "Siding, trim and walks look recently redone; landscaping is tidy.",
      good: "Exterior is well kept with no visible deferred maintenance.",
      fair: "Exterior is serviceable; trim and paving show their age.",
      poor: "Weathered trim and patched paving suggest deferred maintenance.",
    },
  },
  {
    key: "living",
    room: "Living room",
    delta: 2,
    notes: {
      excellent: "New flooring and fresh paint; good natural light.",
      good: "Clean and bright, with flooring in good shape.",
      fair: "Livable but plain; older carpet and standard-grade trim.",
      poor: "Worn flooring and marked walls; needs a refresh throughout.",
    },
  },
  {
    key: "kitchen",
    room: "Kitchen",
    delta: -4,
    notes: {
      excellent: "Recent cabinets, solid-surface counters and newer appliances.",
      good: "Updated counters and appliances; cabinets are in good condition.",
      fair: "Functional but dated cabinets and laminate counters.",
      poor: "Original cabinets and aging appliances; budget for a full redo.",
    },
  },
  {
    key: "bedroom",
    room: "Bedroom",
    delta: 3,
    notes: {
      excellent: "Fresh finishes and good closet space.",
      good: "Clean, well sized, nothing to fix.",
      fair: "Average size with older carpet.",
      poor: "Small, and the flooring needs replacing.",
    },
  },
  {
    key: "bath",
    room: "Bathroom",
    delta: -3,
    notes: {
      excellent: "New vanity, tile and fixtures.",
      good: "Updated vanity and fixtures; tile is clean.",
      fair: "Older vanity and fixtures that work but look their age.",
      poor: "Dated tile and fixtures; caulk and grout need attention.",
    },
  },
  {
    key: "balcony",
    room: "Balcony or patio",
    delta: 0,
    notes: {
      excellent: "Private outdoor space in very good repair.",
      good: "Usable outdoor space with sound decking and railings.",
      fair: "Small outdoor space; surfaces are weathered.",
      poor: "Outdoor space needs repair before regular use.",
    },
  },
];

function buildRooms(photos: readonly string[], condition: number): RoomReview[] {
  const rooms: RoomReview[] = [];
  for (const spec of ROOMS) {
    const photoRefs = photos.flatMap((url, index) => (url.includes(`/${spec.key}-`) ? [index + 1] : []));
    if (photoRefs.length === 0) continue;
    const level = roomConditionFor(condition + spec.delta);
    rooms.push({ room: spec.room, condition: level, notes: spec.notes[level], photoRefs });
  }
  return rooms;
}

const FINISH_WORD: Record<FinishLevel, string> = {
  renovated: "Renovated",
  updated: "Updated",
  average: "Tidy",
  dated: "Dated",
  needs_work: "Fixer-upper",
};

const TYPE_WORD: Partial<Record<Listing["propertyType"], string>> = {
  condo: "condo",
  apartment: "apartment",
  coop: "co-op",
  townhouse: "townhouse",
};

/** One line that tells the cards apart: finish, size, price position and the main catch. */
function buildHeadline(
  listing: Listing,
  finishLevel: FinishLevel,
  perSqft: number | null,
  medianPerSqft: number | null,
  catches: { assessment: boolean; highFee: boolean },
): string {
  const subject = [
    FINISH_WORD[finishLevel],
    listing.beds !== null ? `${listing.beds}-bedroom` : null,
    TYPE_WORD[listing.propertyType] ?? "home",
  ]
    .filter(Boolean)
    .join(" ");
  let position: string;
  if (perSqft === null || medianPerSqft === null || medianPerSqft <= 0) {
    position = "with no stated size, so value is hard to judge";
  } else {
    const gap = Math.round(((perSqft - medianPerSqft) / medianPerSqft) * 100);
    position =
      gap <= -4
        ? `priced ${-gap}% below the area's median per sq ft`
        : gap >= 4
          ? `priced ${gap}% above the area's median per sq ft`
          : "priced in line with the area per sq ft";
  }
  const catchText = catches.assessment
    ? ", with an assessment to pin down"
    : catches.highFee
      ? ", but the association fee runs high"
      : "";
  return `${subject} ${position}${catchText}`;
}

function nearestRoad(roads: Partial<Record<string, NearbyFeature>> | undefined): NearbyFeature | null {
  if (!roads) return null;
  return Object.values(roads).reduce<NearbyFeature | null>(
    (best, road) => (road && (!best || road.distanceFt < best.distanceFt) ? road : best),
    null,
  );
}

function buildResult(input: AnalysisInput, photos: readonly string[]): AnalysisResult {
  const { listing, market } = input.item;
  const text = `${listing.description ?? ""} ${listing.features.join(" ")}`.toLowerCase();
  const positives = countMatches(text, POSITIVE_PATTERNS);
  const negatives = countMatches(text, NEGATIVE_PATTERNS);
  const assessment = text.includes("assessment");
  const pool = market.pool;

  // --- condition ---------------------------------------------------------
  const condition = clampScore(
    55 +
      Math.min(positives, 4) * 7 -
      Math.min(negatives, 3) * 8 +
      (listing.yearBuilt !== null && listing.yearBuilt >= 2000 ? 5 : 0),
  );
  const finishLevel = finishLevelFor(condition);
  const hasPhotos = photos.length > 0;

  // --- deal --------------------------------------------------------------
  const percentile = market.pricePerSqftPercentile;
  const hoa = listing.hoaFeeMonthly;
  const medianHoa = pool.medianHoaFeeMonthly;
  let deal = 50;
  if (percentile !== null) deal += (50 - percentile) * 0.4;
  if (hoa !== null && medianHoa !== null) deal += hoa > medianHoa * 1.25 ? -6 : hoa < medianHoa * 0.8 ? 4 : 0;
  if ((listing.daysOnMarket ?? 0) > 60) deal += 3;
  if (listing.priceReduction) deal += 3;
  if (assessment) deal -= 8;
  deal += (condition - 55) * 0.15;
  const dealScore = Math.min(90, Math.max(15, clampScore(deal)));
  const center = listing.price * (1 + (dealScore - 50) / 250);
  const fairValueLow = roundTo(center * 0.965, 500);
  const fairValueHigh = roundTo(center * 1.035, 500);

  // --- location ----------------------------------------------------------
  const road = nearestRoad(input.geo?.roads);
  const rail = input.geo?.rail ?? null;
  const safetyScore = input.safety?.score ?? null;
  const locationStrengths: string[] = [];
  const locationWeaknesses: string[] = [];
  if (input.geo) {
    if (!road) locationStrengths.push(`No highway or major road within ${feet(input.geo.searchRadiusFt)}.`);
    else if (road.distanceFt < 1200) {
      locationWeaknesses.push(`${featureLabel(road)} is ${feet(road.distanceFt)} away; expect some traffic noise.`);
    } else locationStrengths.push(`Nearest major road, ${featureLabel(road)}, is ${feet(road.distanceFt)} away.`);
    if (!rail) locationStrengths.push(`No rail line within ${feet(input.geo.searchRadiusFt)}.`);
    else locationWeaknesses.push(`Rail line ${feet(rail.distanceFt)} away; train horns can carry at night.`);
  }
  if (safetyScore === null) locationWeaknesses.push("Area safety could not be assessed.");
  // 50 is the US average: reported crime at the national rate.
  else if (safetyScore >= 65) locationStrengths.push(`Area safety score ${safetyScore}/100, better than the US average.`);
  else if (safetyScore < 45) {
    locationWeaknesses.push(`Area safety score is only ${safetyScore}/100: reported crime is above the US average.`);
  } else if (safetyScore < 60) locationWeaknesses.push(`Area safety score is ${safetyScore}/100, close to the US average.`);
  if (listing.distanceMiles <= 4) locationStrengths.push(`${listing.distanceMiles.toFixed(1)} miles from the center of your search.`);
  else if (listing.distanceMiles >= 8) {
    locationWeaknesses.push(`At the edge of your search area (${listing.distanceMiles.toFixed(1)} miles out).`);
  }
  const locationScore = clampScore(
    55 +
      (safetyScore === null ? -3 : (safetyScore - 50) * 0.4) +
      (rail ? -5 : 5) +
      (road && road.distanceFt < 1200 ? -6 : 3),
  );

  // --- property (building / association) -----------------------------------
  const propertyStrengths: string[] = [];
  const propertyWeaknesses: string[] = [];
  if (hoa === null) propertyWeaknesses.push("Association fee is not disclosed in the listing.");
  else if (medianHoa !== null && hoa < medianHoa * 0.85) {
    propertyStrengths.push(`Association fee of ${dollars(hoa)}/month is below the area median of ${dollars(medianHoa)}.`);
  } else if (medianHoa !== null && hoa > medianHoa * 1.2) {
    propertyWeaknesses.push(`Association fee of ${dollars(hoa)}/month is above the area median of ${dollars(medianHoa)}.`);
  }
  if (listing.yearBuilt !== null) {
    if (listing.yearBuilt >= 1995) propertyStrengths.push(`Built in ${listing.yearBuilt}, newer than most condos in this price band.`);
    else if (listing.yearBuilt < 1975) {
      propertyWeaknesses.push(`Built in ${listing.yearBuilt}; plumbing, wiring and roof ages need verifying.`);
    }
  }
  if (assessment) propertyWeaknesses.push("Listing mentions an assessment; get the amount and schedule in writing.");
  if ((listing.garageSpaces ?? 0) > 0 || text.includes("garage")) propertyStrengths.push("Garage parking is included.");
  if (text.includes("pool") || text.includes("clubhouse")) propertyStrengths.push("Complex amenities are mentioned (pool or clubhouse).");
  const propertyScore = clampScore(
    55 +
      (hoa !== null && medianHoa !== null ? (hoa > medianHoa * 1.2 ? -8 : hoa < medianHoa * 0.85 ? 6 : 0) : -3) +
      (listing.yearBuilt === null ? 0 : listing.yearBuilt >= 1995 ? 8 : listing.yearBuilt < 1975 ? -8 : 0) +
      (assessment ? -10 : 0),
  );

  // --- unit --------------------------------------------------------------
  const unitStrengths: string[] = [];
  const unitWeaknesses: string[] = [];
  const medianSqft = pool.medianSqft;
  if (listing.sqft === null) unitWeaknesses.push("Square footage is not stated; measure before comparing prices.");
  else if (medianSqft !== null && listing.sqft >= medianSqft * 1.1) {
    unitStrengths.push(`${listing.sqft.toLocaleString("en-US")} sq ft, larger than the area median of ${medianSqft.toLocaleString("en-US")}.`);
  } else if (medianSqft !== null && listing.sqft <= medianSqft * 0.85) {
    unitWeaknesses.push(`${listing.sqft.toLocaleString("en-US")} sq ft, smaller than the area median of ${medianSqft.toLocaleString("en-US")}.`);
  }
  if ((listing.baths ?? 0) >= 2) unitStrengths.push(`${listing.baths} bathrooms.`);
  else if (listing.baths !== null && listing.baths < 1.5) unitWeaknesses.push("Only one bathroom.");
  if (positives > 0) unitStrengths.push("Listing describes recent updates; confirm what was actually replaced.");
  if (negatives > 0) unitWeaknesses.push("Listing language points to dated finishes or work needed.");
  for (const [word, label] of [
    ["walkout", "Ground-floor walkout access."],
    ["balcony", "Private balcony."],
    ["fireplace", "Fireplace in the living area."],
    ["in-unit laundry", "Laundry inside the unit."],
  ] as const) {
    if (text.includes(word)) unitStrengths.push(label);
  }
  const sizeScore =
    listing.sqft !== null && medianSqft ? 50 + ((listing.sqft - medianSqft) / medianSqft) * 60 : 45;
  const unitScore = clampScore(condition * 0.6 + sizeScore * 0.4);

  // --- narrative ---------------------------------------------------------
  const perSqft = market.pricePerSqft;
  const medianPerSqft = pool.medianPricePerSqft;
  const rating = dealRatingFor(dealScore);
  const headline = buildHeadline(listing, finishLevel, perSqft, medianPerSqft, {
    assessment,
    highFee: hoa !== null && medianHoa !== null && hoa > medianHoa * 1.2,
  });
  const summary =
    `Sample analysis (demo mode): generated from the listing's fields by fixed rules, not by an AI model. ` +
    `At ${dollars(listing.price)} this rates as a ${rating} deal for the area` +
    (percentile !== null ? `, at percentile ${Math.round(percentile)} of price per square foot` : "") +
    `. Finishes read as ${finishLevel.replace("_", " ")}.`;

  const questions = [
    "What does the association fee cover, and when did it last increase?",
    "How much is in the reserve fund, and is a reserve study available?",
    "Are any special assessments planned or being discussed?",
    "How old are the roof, furnace, air conditioner and water heater?",
    "Are there rental or pet restrictions in the bylaws?",
  ];
  if (hoa === null) questions.unshift("What is the monthly association fee?");

  return {
    headline,
    summary,
    deal: {
      score: dealScore,
      rating,
      fairValueLow,
      fairValueHigh,
      reasoning:
        (perSqft !== null && medianPerSqft !== null
          ? `Price per square foot is ${dollars(perSqft)} against a median of ${dollars(medianPerSqft)} across ${pool.sampleSize} comparable listings. `
          : `There are ${pool.sampleSize} comparable listings, but this one does not state its size. `) +
        (hoa !== null ? `The association fee is ${dollars(hoa)} a month. ` : "") +
        (assessment ? "An assessment is mentioned, which lowers the value until its size is known. " : "") +
        "(Rule-based sample reasoning.)",
      negotiation:
        (listing.daysOnMarket ?? 0) > 45 || listing.priceReduction
          ? "The listing has been sitting or has already been reduced, so there is room to offer below asking and request seller-paid closing costs."
          : "The listing is fresh; an offer close to asking with an inspection contingency is realistic.",
    },
    photoReview: {
      conditionScore: hasPhotos ? condition : null,
      finishLevel,
      overview: hasPhotos
        ? "Demo photos are illustrations, so this review is derived from the listing description rather than from the images."
        : "The listing has no photos.",
      rooms: hasPhotos ? buildRooms(photos, condition) : [],
      redFlags: assessment ? ["Assessment mentioned in the listing text."] : [],
      notShown: ["Mechanical room (furnace, water heater)", "Electrical panel", "Common hallways and parking"],
      coverage: !hasPhotos ? "none" : photos.length >= 7 ? "adequate" : "limited",
    },
    strengths: {
      location: locationStrengths.slice(0, 5),
      property: propertyStrengths.slice(0, 5),
      unit: unitStrengths.slice(0, 5),
    },
    weaknesses: {
      location: locationWeaknesses.slice(0, 5),
      property: propertyWeaknesses.slice(0, 5),
      unit: unitWeaknesses.slice(0, 5),
    },
    scores: {
      location: locationScore,
      property: propertyScore,
      unit: unitScore,
      overall: overallScore({ deal: dealScore, unit: unitScore, property: propertyScore, location: locationScore }),
    },
    questionsToAsk: questions.slice(0, 6),
    confidence: listing.sqft !== null && hoa !== null ? "medium" : "low",
  };
}

export function sampleAnalysis(input: AnalysisInput, maxPhotos: number, now: Date = new Date()): PropertyAnalysis {
  const listing: Listing = input.item.listing;
  const photoUrls = listing.photos.slice(0, Math.max(0, maxPhotos));
  return {
    listingId: listing.id,
    fingerprint: input.item.fingerprint,
    listing,
    result: buildResult(input, photoUrls),
    photoUrls,
    model: "sample-rules",
    effort: "none",
    promptVersion: SAMPLE_PROMPT_VERSION,
    usage: { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 },
    analyzedAt: now.toISOString(),
    method: "sample",
  };
}
