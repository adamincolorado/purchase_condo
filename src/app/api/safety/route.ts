import { safetyRequestSchema, type SafetyResponse } from "@/lib/api/contracts";
import { ApiError, ok, parseBody, route } from "@/lib/api/server";
import { assessArea } from "@/lib/safety";
import { hasValidSignature, SIG, withSignature } from "@/lib/signing";
import type { ListingArea } from "@/lib/types";

/** Live research reads several web pages; it needs the long limit. */
export const maxDuration = 300;

/** Crime-based safety assessment of one municipality (researched once, then cached). */
export const POST = route("safety", async (request: Request) => {
  const body = await parseBody(request, safetyRequestSchema);
  if (!hasValidSignature(SIG.area, body.area)) {
    throw new ApiError("invalid_signature", "This area did not come from this server (or the server's keys changed). Run the search again.");
  }
  const { area } = body.area as unknown as ListingArea;
  const { assessment, cached } = await assessArea(area, { refresh: body.refresh });
  return ok<SafetyResponse>({ assessment: withSignature(SIG.safety, assessment), cached });
});
