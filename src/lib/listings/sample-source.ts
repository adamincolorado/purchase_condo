/**
 * Listing source over the bundled, fictional demo data. Behaves like a real
 * provider would: it returns candidates roughly around the search area
 * (including a few just outside it) and leaves the exact radius, budget, type
 * and status filtering to the shared search path.
 */
import type { ProviderInfo } from "../modules";
import { SAMPLE_CENTER, sampleListings, sampleSoldComps } from "../sample/listings";
import { haversineMiles } from "./geo";
import type { ListingSource, SourceBatch, SourceQuery } from "./source";

export const SAMPLE_INFO: ProviderInfo = {
  id: "sample",
  label: "Sample data (demo mode, fictional listings)",
  isDemo: true,
};

/** Like a real provider's coarse geography: a few rows beyond the radius come back too. */
const PROVIDER_SLACK_MILES = 5;
/** Searches centered farther than this from the demo data get the coverage warning. */
const COVERAGE_MILES = 20;

export const SAMPLE_COVERAGE_WARNING =
  "Demo mode: the sample data only covers the area around Painesville, OH 44077, so this search found nothing. Search near 44077, or configure RAPIDAPI_KEY to search real listings anywhere.";

export function createSampleSource(): ListingSource {
  return {
    info: SAMPLE_INFO,
    async search({ params, center }: SourceQuery): Promise<SourceBatch> {
      const now = new Date();
      const reach = params.radiusMiles + PROVIDER_SLACK_MILES;
      const all = sampleListings(now);
      const located = all.filter((l) => l.location && haversineMiles(center, l.location) <= reach);
      if (located.length === 0) {
        const outsideCoverage = haversineMiles(center, SAMPLE_CENTER) > COVERAGE_MILES;
        return { listings: [], soldComps: [], warnings: outsideCoverage ? [SAMPLE_COVERAGE_WARNING] : [] };
      }
      // A row without coordinates cannot be placed; a real source would still
      // return it for the area it is filed under, so include it whenever the
      // search reaches the demo area's center.
      const unlocated = haversineMiles(center, SAMPLE_CENTER) <= reach ? all.filter((l) => !l.location) : [];
      return { listings: [...located, ...unlocated], soldComps: sampleSoldComps(now), warnings: [] };
    },
    async loadDetails(listing) {
      // Sample listings are complete from the start.
      return listing;
    },
  };
}
