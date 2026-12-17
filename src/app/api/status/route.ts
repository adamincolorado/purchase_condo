import { connection } from "next/server";
import type { StatusResponse } from "@/lib/api/contracts";
import { ok, route } from "@/lib/api/server";
import { paidCallRefusal, paidCallsBlockedReason } from "@/lib/budget";
import { getConfig, hasAi } from "@/lib/config";
import { DEFAULT_FILTERS, DEFAULT_SEARCH } from "@/lib/defaults";
import { getGeoCoverage } from "@/lib/geo";
import { getProviderInfo } from "@/lib/listings";
import { getStore } from "@/lib/store";

const status = route("status", async () => {
  const config = getConfig();
  const provider = getProviderInfo();
  const store = getStore();
  const aiConfigured = hasAi(config);
  const warnings: string[] = [];

  // Demo mode itself is not a warning: `provider.isDemo` tells the page, which labels it.
  if (config.listingsProvider === "realtor" && !config.rapidApiKey) {
    warnings.push("LISTINGS_PROVIDER is set to realtor but RAPIDAPI_KEY is missing, so searches will fail. Add the key or remove LISTINGS_PROVIDER.");
  }
  if (config.rapidApiHostRejected) {
    warnings.push(
      `RAPIDAPI_HOST is set to "${config.rapidApiHostRejected.slice(0, 80)}", which is not a RapidAPI host (it must look like name.p.rapidapi.com). Listings are requested from ${config.rapidApiHost} instead.`,
    );
  }
  if (!aiConfigured && !provider.isDemo) {
    warnings.push(
      "ANTHROPIC_API_KEY is not set: area safety cannot be researched and properties cannot be analyzed. Highway and rail filtering still work.",
    );
  }
  // With a key but nowhere to save results, paid AI calls are refused: the page shows this reason up front.
  const noStorage = aiConfigured && !provider.isDemo ? paidCallsBlockedReason(config, store) : null;
  // So does a pause after repeated failures, or a day's allowance that is used up. Those lift by
  // themselves, and the page is told when to ask again.
  const refusal = aiConfigured && !provider.isDemo ? (noStorage ? { reason: noStorage } : await paidCallRefusal("analysis")) : null;
  if (!noStorage && !store.persistent && config.isVercel) {
    warnings.push(
      config.allowUnsavedResults && aiConfigured
        ? "ALLOW_UNSAVED_RESULTS is on and no Redis store is connected: area research and analyses are only remembered by this browser, so the same work can be paid for again after a redeploy or from another device, and the daily AI limits are not reliable. Add Upstash Redis from the Vercel Marketplace (Storage tab)."
        : config.redisProblem
          ? `${config.redisProblem} Until that is corrected nothing is remembered between visits.`
          : "No Redis store is connected, so nothing is remembered between visits. Add Upstash Redis from the Vercel Marketplace (Storage tab).",
    );
  }
  if (!config.appPassword && config.isVercel && (aiConfigured || config.rapidApiKey)) {
    warnings.push(
      "This deployment has no APP_PASSWORD: anyone who finds the URL can run searches and analyses on your API keys. Set APP_PASSWORD to require a sign-in.",
    );
  }
  if (config.realtorListRejected > 0) {
    const n = config.realtorListRejected;
    warnings.push(
      `REALTOR_LIST_URLS has ${n} ${n === 1 ? "entry that is" : "entries that are"} not a OneHome list link (https://portal.onehome.com/... with its token), so ${n === 1 ? "it is" : "they are"} ignored. Paste the whole link from your realtor's email.`,
    );
  }
  if (config.realtorListUrls.length > 0 && provider.isDemo) {
    warnings.push(
      "REALTOR_LIST_URLS is set, but the app is in demo mode, which only shows sample data. Your realtor's list is read once a real listings source is configured (RAPIDAPI_KEY).",
    );
  }
  const coverage = getGeoCoverage();
  if (!coverage.bundled && !coverage.overpassEnabled) {
    warnings.push("No map data source is available, so highway and rail distances cannot be checked.");
  }

  return ok<StatusResponse>({
    provider: { id: provider.id, label: provider.label, isDemo: provider.isDemo },
    ai: {
      configured: aiConfigured,
      model: config.analysisModel,
      blockedReason: refusal?.reason ?? null,
      recheckAfterSeconds: refusal?.retryAfterSeconds ?? null,
    },
    store: { kind: store.kind, persistent: store.persistent },
    auth: { enabled: Boolean(config.appPassword) },
    limits: {
      maxPhotosPerListing: config.maxPhotosPerListing,
      maxAnalysesPerRun: config.maxAnalysesPerRun,
      analyzeConcurrency: config.analyzeConcurrency,
    },
    defaults: { search: DEFAULT_SEARCH, filters: DEFAULT_FILTERS },
    warnings,
  });
});

/** What is configured, plus setup problems worth showing. Never returns secrets. */
export async function GET(): Promise<Response> {
  // Configuration is read per request, never baked in at build time. This has
  // to be awaited outside the error wrapper: during a build it is how Next
  // learns the route is dynamic, and the wrapper would swallow that signal.
  await connection();
  return status();
}
