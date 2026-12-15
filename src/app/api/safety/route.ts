import { safetyRequestSchema, type SafetyResponse } from "@/lib/api/contracts";
import { ApiError, ok, parseBody, route, STALE_DATA_MESSAGE } from "@/lib/api/server";
import { assessArea } from "@/lib/safety";
import { hasValidSignature, SIG, withSignature } from "@/lib/signing";
import type { ListingArea } from "@/lib/types";

/** Live research reads several web pages; it needs the long limit. */
export const maxDuration = 300;

/** Crime-based safety assessment of one municipality (researched once, then cached). */
export const POST = route("safety", async (request: Request) => {
  // Answer before the platform's limit: a killed function returns nothing and saves nothing.
  const deadlineAt = Date.now() + (maxDuration - 20) * 1000;
  const body = await parseBody(request, safetyRequestSchema);
  if (!hasValidSignature(SIG.area, body.area)) {
    throw new ApiError("invalid_signature", STALE_DATA_MESSAGE);
  }
  const { area } = body.area as unknown as ListingArea;
  const { assessment, cached } = await assessArea(area, { refresh: body.refresh, replaces: body.replaces, deadlineAt });
  return ok<SafetyResponse>({ assessment: withSignature(SIG.safety, assessment), cached });
});
