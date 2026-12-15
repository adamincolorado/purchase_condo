/**
 * Property analysis entry point.
 *
 *   sample (demo) listing -> rule-based sample analysis, free, labeled as a sample
 *   real listing          -> the AI model, within the daily spend ceiling
 *
 * Caching ("each property is analyzed once") is the route handler's job, so
 * this module always produces a fresh analysis.
 *
 * Server-only.
 */
import { reserveDailyBudget } from "../budget";
import { ApiError } from "../api/server";
import { getConfig, hasAi } from "../config";
import type { AnalysisModule } from "../modules";
import { analyzeWithClaude } from "./claude";
import { sampleAnalysis } from "./sample";

export const analyzeProperty: AnalysisModule["analyzeProperty"] = async (input, options = {}) => {
  const config = getConfig();
  if (input.item.listing.source === "sample") {
    return sampleAnalysis(input, config.maxPhotosPerListing);
  }
  if (!hasAi(config)) {
    throw new ApiError(
      "not_configured",
      "AI analysis is not configured. Add an ANTHROPIC_API_KEY environment variable and redeploy.",
    );
  }
  await reserveDailyBudget("analysis");
  return analyzeWithClaude(input, { deadlineAt: options.deadlineAt });
};
