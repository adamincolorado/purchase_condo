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
import { assertBudgetLeft, noteAiFailure, noteAiSuccess, reserveDailyBudget } from "../budget";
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
  // Refuse up front when calls are switched off, paused or used up, before any photo is downloaded.
  await assertBudgetLeft("analysis");
  try {
    const analysis = await analyzeWithClaude(input, {
      deadlineAt: options.deadlineAt,
      // Counted at the last moment: a listing whose photos took too long does not use up the day's allowance.
      beforeModelCall: () => reserveDailyBudget("analysis"),
    });
    await noteAiSuccess("analysis");
    return analysis;
  } catch (error) {
    await noteAiFailure("analysis", error);
    throw error;
  }
};
