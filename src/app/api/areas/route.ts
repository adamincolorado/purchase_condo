import { resolveAreas } from "@/lib/areas";
import { areasRequestSchema, type AreasResponse } from "@/lib/api/contracts";
import { ok, parseBody, route } from "@/lib/api/server";
import type { AreaPoint, AreaResolution } from "@/lib/modules";
import { sampleAreaForListing } from "@/lib/sample/listings";
import { SIG, withSignature } from "@/lib/signing";

export const maxDuration = 120;

/**
 * The real municipality each listing sits in (a postal city often is not one).
 * Demo listings get their fictional demo area instead, so invented safety
 * scores are never attached to a real town.
 */
export const POST = route("areas", async (request: Request) => {
  const { points } = await parseBody(request, areasRequestSchema);

  const resolved = new Map<string, AreaResolution>();
  const real: AreaPoint[] = [];
  for (const point of points) {
    const demo = sampleAreaForListing(point.id);
    if (demo) resolved.set(point.id, demo);
    else real.push(point);
  }

  let warnings: string[] = [];
  if (real.length > 0) {
    const result = await resolveAreas(real);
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
