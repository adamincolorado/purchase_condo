import { after } from "next/server";
import { resolveAreas } from "@/lib/areas";
import { areasRequestSchema, type AreasRequest, type AreasResponse } from "@/lib/api/contracts";
import { ApiError, ok, parseBody, route, STALE_DATA_MESSAGE } from "@/lib/api/server";
import type { AreaPoint, AreaResolution } from "@/lib/modules";
import { sampleAreaForListing } from "@/lib/sample/listings";
import { hasValidSignature, SIG, withSignature } from "@/lib/signing";

export const maxDuration = 120;

/** Stop waiting for the Census geocoder this long after the request arrived; the rest fall back to the postal city. */
const LOOKUP_BUDGET_MS = 85_000;

/**
 * The real municipality each listing sits in (a postal city often is not one).
 * Demo listings get their fictional demo area instead, so invented safety
 * scores are never attached to a real town.
 */
export const POST = route("areas", async (request: Request) => {
  const deadlineAt = Date.now() + LOOKUP_BUDGET_MS;
  const body = await parseBody(request, areasRequestSchema);

  // When the Census lookup fails, the area is named after the listing's postal
  // city. That name is signed here, reaches the safety research prompt and is
  // part of a cache key shared by everyone, so it must come from a listing
  // this server issued rather than from the request.
  if (!body.items.every((item) => hasValidSignature(SIG.listing, item))) {
    throw new ApiError("invalid_signature", STALE_DATA_MESSAGE);
  }
  const { items } = body as unknown as AreasRequest;
  const points: AreaPoint[] = items.map(({ listing }) => ({
    id: listing.id,
    lat: listing.location.lat,
    lng: listing.location.lng,
    city: listing.address.city,
    state: listing.address.state,
    zip: listing.address.zip,
    county: listing.address.county,
  }));

  const resolved = new Map<string, AreaResolution>();
  const real: AreaPoint[] = [];
  for (const point of points) {
    const demo = sampleAreaForListing(point.id);
    if (demo) resolved.set(point.id, demo);
    else real.push(point);
  }

  let warnings: string[] = [];
  if (real.length > 0) {
    // A geocoder answer that arrives after the deadline is still stored for the next search.
    const result = await resolveAreas(real, { deadlineAt, afterResponse: (task) => after(task) });
    warnings = result.warnings;
    for (const point of real) {
      const hit = result.results[point.id];
      if (hit) resolved.set(point.id, hit);
    }
  }

  const results: AreasResponse["results"] = {};
  for (const point of points) {
    const hit = resolved.get(point.id);
    if (!hit) continue;
    results[point.id] = withSignature(SIG.area, {
      listingId: point.id,
      location: { lat: point.lat, lng: point.lng },
      area: hit.area,
      tractGeoid: hit.tractGeoid,
    });
  }
  return ok<AreasResponse>({ results, warnings });
});
