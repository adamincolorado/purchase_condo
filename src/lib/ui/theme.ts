/**
 * Shared presentation vocabulary: the three exclusion stages keep one colour
 * everywhere they appear (funnel, chips, map, removed list).
 */
import type { DealRating, PropertyType, RoadClass, SafetyGrade } from "../types";

export type ReasonStage = "safety" | "highway" | "rail";

export interface StageMeta {
  label: string;
  /** Short label used in chips. */
  short: string;
  /** Hex used by the map and inline SVG. */
  hex: string;
  text: string;
  bg: string;
  border: string;
  dot: string;
}

export const STAGE_META: Record<ReasonStage, StageMeta> = {
  safety: {
    label: "Unsafe area",
    short: "Safety",
    hex: "#a63a2b",
    text: "text-safety",
    bg: "bg-safety-soft",
    border: "border-safety/40",
    dot: "bg-safety",
  },
  highway: {
    label: "Near highway",
    short: "Highway",
    hex: "#b7791f",
    text: "text-highway",
    bg: "bg-highway-soft",
    border: "border-highway/40",
    dot: "bg-highway",
  },
  rail: {
    label: "Near rail",
    short: "Rail",
    hex: "#3b4a9c",
    text: "text-rail",
    bg: "bg-rail-soft",
    border: "border-rail/40",
    dot: "bg-rail",
  },
};

export const ACCENT_HEX = "#0f5c55";
export const NEUTRAL_HEX = "#6b665b";

export const ROAD_CLASS_LABELS: Record<RoadClass, { label: string; hint: string }> = {
  motorway: { label: "Interstates and freeways", hint: "Motorways such as I 90" },
  trunk: { label: "Expressways", hint: "Divided, limited-access trunk roads" },
  primary: { label: "Major arterials (US routes)", hint: "Primary roads such as US 20" },
  secondary: { label: "State routes and busy roads", hint: "Secondary roads such as SR 84" },
};

export const PROPERTY_TYPE_OPTIONS: { id: PropertyType; label: string }[] = [
  { id: "condo", label: "Condo" },
  { id: "apartment", label: "Apartment" },
  { id: "coop", label: "Co-op" },
  { id: "townhouse", label: "Townhouse" },
];

export const PROPERTY_TYPE_LABELS: Record<PropertyType, string> = {
  condo: "Condo",
  apartment: "Apartment",
  coop: "Co-op",
  townhouse: "Townhouse",
  single_family: "Single family",
  multi_family: "Multi family",
  mobile: "Mobile home",
  land: "Land",
  other: "Other",
};

export const RATING_LABELS: Record<DealRating, string> = {
  excellent: "Excellent deal",
  good: "Good deal",
  fair: "Fair price",
  weak: "Weak deal",
  poor: "Poor deal",
};

export const GRADE_TONE: Record<SafetyGrade, string> = {
  A: "bg-accent text-white",
  B: "bg-accent-soft text-accent",
  C: "bg-paper-deep text-ink",
  D: "bg-safety-soft text-safety",
  F: "bg-safety text-white",
};

/** Meter fill: teal when good, neutral ink when middling, hatched grey when weak. */
export type ScoreTone = "good" | "mid" | "low";
export function scoreTone(score: number): ScoreTone {
  return score >= 65 ? "good" : score >= 40 ? "mid" : "low";
}
