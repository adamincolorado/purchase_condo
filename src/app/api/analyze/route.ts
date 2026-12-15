import { analyzeProperty } from "@/lib/analysis";
import { SAMPLE_PROMPT_VERSION } from "@/lib/analysis/sample";
import { analyzeRequestSchema, type AnalyzeRequest, type AnalyzeResponse } from "@/lib/api/contracts";
import { ApiError, ok, parseBody, route } from "@/lib/api/server";
import { loadListingDetails } from "@/lib/listings";
import type { AnalysisInput, Unsigned } from "@/lib/modules";
import { hasValidSignature, SIG } from "@/lib/signing";
import { getStore, keys, TTL } from "@/lib/store";
import type { LatLng, PropertyAnalysis } from "@/lib/types";
import { shareInflight } from "@/lib/util/inflight";

/** Photo download plus a long model call. */
export const maxDuration = 300;

const STALE_INPUT =
  "This data did not come from this server, or the server's keys changed since the search. Run the search again.";

function samePlace(a: LatLng, b: LatLng): boolean {
  return Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lng - b.lng) < 1e-6;
}

function withoutSig<T extends { sig: string }>(value: T): Unsigned<T> {
  const { sig: _sig, ...rest } = value;
  void _sig;
  return rest;
}

/** Reusable unless it is a demo analysis produced by older demo rules. */
function isReusable(hit: PropertyAnalysis | null, listingId: string): hit is PropertyAnalysis {
  if (!hit || hit.listingId !== listingId || !hit.result) return false;
  return hit.method !== "sample" || hit.promptVersion === SAMPLE_PROMPT_VERSION;
}

/**
 * AI analysis of one property. Each property is analyzed once: later requests
 * get the stored analysis unless `force` is set.
 */
export const POST = route("analyze", async (request: Request) => {
  const body = await parseBody(request, analyzeRequestSchema);

  // Everything here ends up in a model prompt, and photo URLs are fetched by
  // the server, so only accept data this server produced.
  if (
    !hasValidSignature(SIG.listing, body.item) ||
    (body.geo !== null && !hasValidSignature(SIG.geo, body.geo)) ||
    (body.area !== null && !hasValidSignature(SIG.area, body.area)) ||
    (body.safety !== null && !hasValidSignature(SIG.safety, body.safety))
  ) {
    throw new ApiError("invalid_signature", STALE_INPUT);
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
  if (!force) {
    const hit = await store.get<PropertyAnalysis>(key);
    if (isReusable(hit, listing.id)) return ok<AnalyzeResponse>({ analysis: hit, cached: true });
  }

  const analysis = await shareInflight(`analyze:${listing.id}`, async () => {
    const enriched = await loadListingDetails(listing);
    const input: AnalysisInput = {
      item: { listing: enriched, market: item.market, fingerprint: item.fingerprint },
      geo: geo ? withoutSig(geo) : null,
      area: area ? area.area : null,
      safety: safety ? withoutSig(safety) : null,
    };
    const result = await analyzeProperty(input);
    const stored = await store.set(key, result, TTL.year);
    if (!stored) console.warn(`[api:analyze] analysis of ${listing.id} could not be saved; it will be redone if requested again`);
    return result;
  });
  return ok<AnalyzeResponse>({ analysis, cached: false });
});
