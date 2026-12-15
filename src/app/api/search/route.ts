import { searchRequestSchema, type SearchResponse } from "@/lib/api/contracts";
import { ok, parseBody, route } from "@/lib/api/server";
import { searchListings } from "@/lib/listings";
import { fitSearchResult } from "@/lib/listings/fit";
import { SIG, withSignature } from "@/lib/signing";

export const maxDuration = 120;

/** Listings in range and budget, each signed so later stages can trust them. */
export const POST = route("search", async (request: Request) => {
  const { params, refresh } = await parseBody(request, searchRequestSchema);
  // A very broad search can exceed the platform's response size limit; trim it instead of failing.
  const result = fitSearchResult(await searchListings(params, { refresh }));
  return ok<SearchResponse>({
    ...result,
    listings: result.listings.map((item) => withSignature(SIG.listing, item)),
  });
});
