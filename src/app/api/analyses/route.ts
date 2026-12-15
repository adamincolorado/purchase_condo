import { isReusableAnalysis } from "@/lib/analysis/stored";
import { analysesRequestSchema, type AnalysesResponse } from "@/lib/api/contracts";
import { ok, parseBody, route } from "@/lib/api/server";
import { getStore, keys } from "@/lib/store";
import type { PropertyAnalysis } from "@/lib/types";

/** Keep the response well under the platform's 4.5 MB body limit. */
const MAX_RESPONSE_CHARS = 3_000_000;

/**
 * Analyses that already exist, by listing id. A lookup only: it never calls the
 * model. Ids left out (not analyzed yet, or over the size limit) are simply
 * absent; asking /api/analyze for one returns the stored analysis without paying again.
 */
export const POST = route("analyses", async (request: Request) => {
  const { ids } = await parseBody(request, analysesRequestSchema);
  const unique = [...new Set(ids)];
  const hits = await getStore().getMany<PropertyAnalysis>(unique.map((id) => keys.analysis(id)));

  const analyses: AnalysesResponse["analyses"] = {};
  let size = 0;
  unique.forEach((id, i) => {
    const hit = hits[i];
    if (!isReusableAnalysis(hit, id)) return;
    const length = JSON.stringify(hit).length;
    if (size + length > MAX_RESPONSE_CHARS) return;
    size += length;
    analyses[id] = hit;
  });
  return ok<AnalysesResponse>({ analyses });
});
