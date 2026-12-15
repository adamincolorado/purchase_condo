import { geoRequestSchema, type GeoResponse } from "@/lib/api/contracts";
import { ok, parseBody, route } from "@/lib/api/server";
import { checkProximity } from "@/lib/geo";
import { SIG, withSignature } from "@/lib/signing";

export const maxDuration = 120;

/** Nearest highway / major road and rail line for each point. */
export const POST = route("geo", async (request: Request) => {
  const { points } = await parseBody(request, geoRequestSchema);
  const { results, warnings } = await checkProximity(points);
  const signed: GeoResponse["results"] = {};
  for (const point of points) {
    const geo = results[point.id];
    if (geo) signed[point.id] = withSignature(SIG.geo, geo);
  }
  return ok<GeoResponse>({ results: signed, warnings });
});
