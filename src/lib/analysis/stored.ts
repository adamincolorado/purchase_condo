/**
 * Whether a stored analysis can be handed out again.
 *
 * AI analyses are paid for once and kept. Demo analyses are rule-based and
 * free, so one produced by older demo rules is simply redone.
 *
 * Server-only.
 */
import type { PropertyAnalysis } from "../types";
import { SAMPLE_PROMPT_VERSION } from "./sample";

export function isReusableAnalysis(hit: PropertyAnalysis | null | undefined, listingId: string): hit is PropertyAnalysis {
  if (!hit || hit.listingId !== listingId || !hit.result) return false;
  return hit.method !== "sample" || hit.promptVersion === SAMPLE_PROMPT_VERSION;
}
