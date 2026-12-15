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
import type { Listing } from "../types";
import { analyzeWithClaude } from "./claude";
import { sampleAnalysis } from "./sample";

/**
 * Throw when an analysis of this listing would be refused anyway (no AI key,
 * calls switched off or paused, the day's allowance used up). Costs nothing and
 * counts nothing, so the caller can ask before it loads listing details.
 */
export async function assertAnalysisCanStart(listing: Pick<Listing, "source">): Promise<void> {
  if (listing.source === "sample") return;
  if (!hasAi(getConfig())) {
    throw new ApiError(
      "not_configured",
      "AI analysis is not configured. Add an ANTHROPIC_API_KEY environment variable and redeploy.",
    );
  }
  await assertBudgetLeft("analysis");
}

export const analyzeProperty: AnalysisModule["analyzeProperty"] = async (input, options = {}) => {
  const config = getConfig();
  if (input.item.listing.source === "sample") {
    return sampleAnalysis(input, config.maxPhotosPerListing);
  }
  // Refuse up front when calls are switched off, paused or used up, before any photo is downloaded.
  await assertAnalysisCanStart(input.item.listing);
  /** Set once the model request is about to go out: only then can a failure have cost anything. */
  let modelCalled = false;
  try {
    const analysis = await analyzeWithClaude(input, {
      deadlineAt: options.deadlineAt,
      // Counted at the last moment: a listing whose photos took too long does not use up the day's allowance.
      beforeModelCall: async () => {
        await reserveDailyBudget("analysis");
        modelCalled = true;
      },
    });
    await noteAiSuccess("analysis");
    return analysis;
  } catch (error) {
    if (modelCalled) await noteAiFailure("analysis", error);
    throw error;
  }
};
