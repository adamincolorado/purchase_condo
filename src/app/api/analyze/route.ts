import { analyzeProperty, assertAnalysisCanStart } from "@/lib/analysis";
import { isReusableAnalysis } from "@/lib/analysis/stored";
import { analyzeRequestSchema, type AnalyzeRequest, type AnalyzeResponse } from "@/lib/api/contracts";
import { ApiError, ok, parseBody, route, STALE_DATA_MESSAGE } from "@/lib/api/server";
import { loadListingDetails } from "@/lib/listings";
import type { AnalysisInput, Unsigned } from "@/lib/modules";
import { hasValidSignature, SIG } from "@/lib/signing";
import { getStore, keys, TTL } from "@/lib/store";
import type { LatLng, PropertyAnalysis } from "@/lib/types";
import { withTimeoutFallback } from "@/lib/util/async";
import { runExclusive } from "@/lib/util/exclusive";
import { shareInflight } from "@/lib/util/inflight";

/** Photo download plus a long model call. */
export const maxDuration = 300;

/** Answer this long before the platform's limit: a killed function returns nothing and saves nothing. */
const SAFETY_MARGIN_MS = 15_000;
/** Extra listing details are a bonus; the analysis does not wait long for them. */
const DETAILS_TIMEOUT_MS = 20_000;
/** An analysis that cannot get at least this long (details, photos, the model) is not started. */
const MIN_ANALYSIS_MS = 110_000;
const BUSY = "This property is already being analyzed by another request. Checking again shortly.";

function samePlace(a: LatLng, b: LatLng): boolean {
  return Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lng - b.lng) < 1e-6;
}

function withoutSig<T extends { sig: string }>(value: T): Unsigned<T> {
  const { sig: _sig, ...rest } = value;
  void _sig;
  return rest;
}

/**
 * AI analysis of one property. Each property is analyzed once: later requests
 * get the stored analysis unless `force` is set.
 */
export const POST = route("analyze", async (request: Request) => {
  const startedAt = Date.now();
  const deadlineAt = startedAt + maxDuration * 1000 - SAFETY_MARGIN_MS;
  const body = await parseBody(request, analyzeRequestSchema);

  // Everything here ends up in a model prompt, and photo URLs are fetched by
  // the server, so only accept data this server produced.
  if (
    !hasValidSignature(SIG.listing, body.item) ||
    (body.geo !== null && !hasValidSignature(SIG.geo, body.geo)) ||
    (body.area !== null && !hasValidSignature(SIG.area, body.area)) ||
    (body.safety !== null && !hasValidSignature(SIG.safety, body.safety))
  ) {
    throw new ApiError("invalid_signature", STALE_DATA_MESSAGE);
  }
  const { item, geo, area, safety, force } = body as unknown as AnalyzeRequest;
  const { listing } = item;

  // Signed, but for this listing? Each piece must describe the same property.
  if (geo && (geo.listingId !== listing.id || !samePlace(geo.location, listing.location))) {
    throw new ApiError("bad_request", "The road and rail check belongs to a different property.");
  }
  if (area && (area.listingId !== listing.id || !samePlace(area.location, listing.location))) {
    throw new ApiError("bad_request", "The area belongs to a different property.");
  }
  if (safety && (!area || safety.areaKey !== area.area.key)) {
    throw new ApiError("bad_request", "The safety assessment belongs to a different area.");
  }

  const store = getStore();
  const key = keys.analysis(listing.id);
  const readStored = async (): Promise<PropertyAnalysis | null> => {
    const hit = await store.get<PropertyAnalysis>(key);
    return isReusableAnalysis(hit, listing.id) ? hit : null;
  };
  const first = await readStored();
  // A forced run replaces one particular analysis: the one the caller has, or
  // else the one stored right now. Any other stored analysis is newer than the
  // caller's (another tab, or this request's own retry, got there first) and
  // is the answer - nothing is paid for twice.
  const replaces = force ? (body.replaces ?? first?.analyzedAt ?? null) : null;
  const current = (hit: PropertyAnalysis | null): PropertyAnalysis | null =>
    hit && !(force && hit.analyzedAt === replaces) ? hit : null;
  const usable = current(first);
  if (usable) return ok<AnalyzeResponse>({ analysis: usable, cached: true });

  const analyze = async (): Promise<PropertyAnalysis> => {
    // After a long wait for another request there may be too little time left to finish.
    if (deadlineAt - Date.now() < MIN_ANALYSIS_MS) throw new ApiError("rate_limited", BUSY, 5);
    // No point asking the listing source for details when the analysis would be refused anyway.
    await assertAnalysisCanStart(listing);
    const enriched = await withTimeoutFallback(loadListingDetails(listing), DETAILS_TIMEOUT_MS, listing);
    // An analysis is paid for and kept for a year, so it waits for the whole
    // listing. Two ways it can be missing: the search sent a cut-down copy
    // (short description, few photos), or it sent a bare row (the live source's
    // search rows carry one photo and no description) and the detail request
    // failed or ran out of time.
    const incomplete = !enriched.detailsComplete && (listing.trimmed || !enriched.description);
    if (incomplete && listing.source !== "sample") {
      throw new ApiError(
        "upstream_error",
        "The full description and photos of this listing could not be loaded from the listing source, so the analysis was not started and nothing was charged. " +
          "Try again in a minute. If it keeps happening, the listing source's monthly request limit may be used up.",
      );
    }
    const input: AnalysisInput = {
      item: { listing: enriched, market: item.market, fingerprint: item.fingerprint },
      geo: geo ? withoutSig(geo) : null,
      area: area ? area.area : null,
      safety: safety ? withoutSig(safety) : null,
    };
    const result = await analyzeProperty(input, { deadlineAt });
    const stored = await store.set(key, result, TTL.year);
    if (!stored) console.warn(`[api:analyze] analysis of ${listing.id} could not be saved; it will be redone if requested again`);
    return result;
  };

  // Demo analyses are free and instant: no cross-instance lock needed.
  if (listing.source === "sample") {
    const analysis = await shareInflight(`analyze:${listing.id}`, analyze);
    return ok<AnalyzeResponse>({ analysis, cached: false });
  }

  const { value, ranHere } = await runExclusive<PropertyAnalysis>({
    what: `analysis:${listing.id}`,
    variant: force ? `replace:${replaces ?? ""}` : "",
    readResult: async () => current(await readStored()),
    work: analyze,
    waitUntil: deadlineAt - SAFETY_MARGIN_MS,
    busyMessage: BUSY,
  });
  return ok<AnalyzeResponse>({ analysis: value, cached: !ranHere });
});
