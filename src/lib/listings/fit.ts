/**
 * Keeps a search response under the hosting platform's response size limit
 * (4.5 MB on Vercel; a larger response is replaced by an error page and the
 * whole search is lost).
 *
 * A broad search can return hundreds of listings with long descriptions and
 * many photo links. When that is too much, the listings are first trimmed to
 * what the result cards show - the analysis reloads the full listing anyway -
 * and only then is the list cut to the closest ones, with a warning.
 */
import type { ListingSearchResult, UnsignedSearchListing } from "../modules";

/** Room is left for the signature added to each listing and for response headers. */
export const MAX_SEARCH_RESPONSE_BYTES = 3_800_000;
const SHORT_DESCRIPTION_CHARS = 500;
const FEW_PHOTOS = 4;

function bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/**
 * The listing with a short description and a few photos, marked so that the
 * full details are loaded before an analysis (and the analysis refused when
 * they cannot be: a cut-down listing must not be judged as if it were whole).
 */
function slim(item: UnsignedSearchListing): UnsignedSearchListing {
  const { listing } = item;
  const description = listing.description;
  const shortened = description !== null && description.length > SHORT_DESCRIPTION_CHARS;
  const fewer = listing.photos.length > FEW_PHOTOS;
  if (!shortened && !fewer) return item;
  return {
    ...item,
    listing: {
      ...listing,
      description: shortened ? `${description.slice(0, SHORT_DESCRIPTION_CHARS).trimEnd()}…` : description,
      photos: fewer ? listing.photos.slice(0, FEW_PHOTOS) : listing.photos,
      photoCount: Math.max(listing.photoCount, listing.photos.length),
      detailsComplete: false,
      trimmed: true,
    },
  };
}

export function fitSearchResult(result: ListingSearchResult, maxBytes: number = MAX_SEARCH_RESPONSE_BYTES): ListingSearchResult {
  if (bytes(result) <= maxBytes) return result;

  const slimmed: ListingSearchResult = { ...result, listings: result.listings.map(slim) };
  if (bytes(slimmed) <= maxBytes) return slimmed;

  // Still too much: keep the listings closest to the search center.
  const overhead = bytes({ ...slimmed, listings: [] });
  const byDistance = [...slimmed.listings].sort((a, b) => a.listing.distanceMiles - b.listing.distanceMiles);
  const kept = new Set<UnsignedSearchListing>();
  let used = overhead + 400; // the warning added below
  for (const item of byDistance) {
    const size = bytes(item) + 1;
    if (used + size > maxBytes) break;
    used += size;
    kept.add(item);
  }
  const total = slimmed.listings.length;
  return {
    ...slimmed,
    // The original order (the source's ranking) is kept for the ones that stay.
    listings: slimmed.listings.filter((item) => kept.has(item)),
    warnings: [
      ...slimmed.warnings,
      `The search matched ${total} listings, too many to show at once, so the ${kept.size} closest to the center are shown. Narrow the radius or the price range to see the rest.`,
    ],
  };
}
