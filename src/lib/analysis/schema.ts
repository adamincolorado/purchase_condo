/**
 * The shape the AI model must return for a property analysis, and the
 * normalization that turns it into the app's `AnalysisResult`.
 *
 * The model fills in judgments; anything that can be derived is derived here
 * so it stays consistent across properties: the deal rating comes from the
 * deal score, and the overall score is a fixed blend of the four sub-scores.
 *
 * Pure; no server imports.
 */
import { z } from "zod";
import type { AnalysisResult, DealRating, RoomReview, StrengthsWeaknesses } from "../types";

const bullets = z.array(z.string());
const grouped = z.object({ location: bullets, property: bullets, unit: bullets });

export const modelAnalysisSchema = z.object({
  headline: z.string(),
  summary: z.string(),
  deal: z.object({
    score: z.number(),
    fairValueLow: z.number(),
    fairValueHigh: z.number(),
    reasoning: z.string(),
    negotiation: z.string(),
  }),
  photoReview: z.object({
    conditionScore: z.number().nullable(),
    finishLevel: z.enum(["needs_work", "dated", "average", "updated", "renovated"]),
    overview: z.string(),
    rooms: z.array(
      z.object({
        room: z.string(),
        condition: z.enum(["poor", "fair", "good", "excellent"]),
        notes: z.string(),
        photoRefs: z.array(z.number()),
      }),
    ),
    redFlags: bullets,
    notShown: bullets,
    coverage: z.enum(["none", "limited", "adequate", "thorough"]),
  }),
  strengths: grouped,
  weaknesses: grouped,
  scores: z.object({ location: z.number(), property: z.number(), unit: z.number() }),
  questionsToAsk: bullets,
  confidence: z.enum(["high", "medium", "low"]),
});

export type ModelAnalysis = z.infer<typeof modelAnalysisSchema>;

/** Weights of the overall score. They add up to 1. */
export const OVERALL_WEIGHTS = { deal: 0.35, unit: 0.25, property: 0.2, location: 0.2 } as const;

const MAX_BULLETS = 6;
const MAX_ROOMS = 14;
const MAX_QUESTIONS = 8;

export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function dealRatingFor(score: number): DealRating {
  if (score >= 80) return "excellent";
  if (score >= 65) return "good";
  if (score >= 45) return "fair";
  if (score >= 30) return "weak";
  return "poor";
}

export function overallScore(scores: { deal: number; unit: number; property: number; location: number }): number {
  return clampScore(
    scores.deal * OVERALL_WEIGHTS.deal +
      scores.unit * OVERALL_WEIGHTS.unit +
      scores.property * OVERALL_WEIGHTS.property +
      scores.location * OVERALL_WEIGHTS.location,
  );
}

/**
 * One bullet as plain text: the list marker the model may have typed ("- ",
 * "* ", "• ", "1. ") and markdown bold markers are removed. A minus sign that
 * belongs to a number ("-12% versus the median") is kept.
 */
function cleanBulletText(raw: string): string {
  return raw
    .replace(/^\s*(?:[*•]\s*(?!\*)|-\s+|-(?=[A-Za-z])|\d{1,2}[.)]\s+)/, "")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanBullets(items: readonly string[], max = MAX_BULLETS): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const text = cleanBulletText(raw);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

function cleanGroups(groups: StrengthsWeaknesses): StrengthsWeaknesses {
  return {
    location: cleanBullets(groups.location),
    property: cleanBullets(groups.property),
    unit: cleanBullets(groups.unit),
  };
}

function cleanRooms(rooms: ModelAnalysis["photoReview"]["rooms"], photoCount: number): RoomReview[] {
  return rooms
    .map((room) => ({
      room: room.room.trim(),
      condition: room.condition,
      notes: room.notes.trim(),
      photoRefs: [...new Set(room.photoRefs.map((n) => Math.round(n)))]
        .filter((n) => n >= 1 && n <= photoCount)
        .sort((a, b) => a - b),
    }))
    .filter((room) => room.room && room.notes)
    .slice(0, MAX_ROOMS);
}

export class InvalidAnalysisError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidAnalysisError";
  }
}

/**
 * Validate and tidy the model's output.
 * @param photoCount number of photos the model was shown (bounds photo references)
 */
export function normalizeAnalysis(raw: ModelAnalysis, photoCount: number): AnalysisResult {
  const low = Math.round(Math.min(raw.deal.fairValueLow, raw.deal.fairValueHigh));
  const high = Math.round(Math.max(raw.deal.fairValueLow, raw.deal.fairValueHigh));
  if (!Number.isFinite(low) || !Number.isFinite(high) || low <= 0) {
    throw new InvalidAnalysisError("fair value range is missing or not positive");
  }
  if (!raw.headline.trim() || !raw.summary.trim()) {
    throw new InvalidAnalysisError("headline or summary is empty");
  }

  const dealScore = clampScore(raw.deal.score);
  const location = clampScore(raw.scores.location);
  const property = clampScore(raw.scores.property);
  const unit = clampScore(raw.scores.unit);
  const hasPhotos = photoCount > 0;

  return {
    headline: raw.headline.trim(),
    summary: raw.summary.trim(),
    deal: {
      score: dealScore,
      rating: dealRatingFor(dealScore),
      fairValueLow: low,
      fairValueHigh: high,
      reasoning: raw.deal.reasoning.trim(),
      negotiation: raw.deal.negotiation.trim(),
    },
    photoReview: {
      // Without photos nothing was seen, whatever the model put here.
      conditionScore: hasPhotos && raw.photoReview.conditionScore !== null ? clampScore(raw.photoReview.conditionScore) : null,
      finishLevel: raw.photoReview.finishLevel,
      overview: raw.photoReview.overview.trim(),
      rooms: hasPhotos ? cleanRooms(raw.photoReview.rooms, photoCount) : [],
      redFlags: cleanBullets(raw.photoReview.redFlags),
      notShown: cleanBullets(raw.photoReview.notShown),
      coverage: hasPhotos ? (raw.photoReview.coverage === "none" ? "limited" : raw.photoReview.coverage) : "none",
    },
    strengths: cleanGroups(raw.strengths),
    weaknesses: cleanGroups(raw.weaknesses),
    scores: { location, property, unit, overall: overallScore({ deal: dealScore, unit, property, location }) },
    questionsToAsk: cleanBullets(raw.questionsToAsk, MAX_QUESTIONS),
    confidence: raw.confidence,
  };
}
