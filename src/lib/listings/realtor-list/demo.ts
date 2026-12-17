/**
 * Demo mode only: a FICTIONAL realtor's list over the bundled sample
 * listings, so the feature can be seen and tested without any account.
 *
 * It is written the way a second source would write the same properties
 * ("Drive" for "Dr", the unit in its own field):
 *
 *   two the default search finds                 -> marked
 *   one above the default budget                 -> shown after all, marked
 *   two sold, one under contract                 -> counted and left out
 *
 * Every entry IS one of the sample properties and keeps that listing's id and
 * source. So wherever a search shows it - found by the search, shown although
 * over budget, or added because the search did not reach that far - it is the
 * sample listing: analyzed by the free sample rules and placed in its sample
 * area. Nothing fictional can reach the paid analysis, or be described as
 * coming from a real realtor's list.
 */
import { sampleListings } from "../../sample/listings";
import type { SourceListing } from "../source";
import type { RealtorListData } from "./types";

export const DEMO_LIST_NAME = "Sample realtor list (demo)";

interface DemoPick {
  /** The sample listing this entry stands for. */
  slug: string;
  /** The street line as the realtor's system would write it. */
  line: string;
  unit: string | null;
  mlsNumber: string;
}

const DEMO_PICKS: readonly DemoPick[] = [
  { slug: "larkspur-commons-2b", line: "412 Larkspur Commons Drive", unit: "2B", mlsNumber: "DEMO-1001" },
  { slug: "bellwether-pointe-301", line: "940 Bellwether Pointe", unit: "#301", mlsNumber: "DEMO-1002" },
  { slug: "glenhaven-pointe-402", line: "402 Glenhaven Pointe", unit: null, mlsNumber: "DEMO-1003" },
];

/** Entries the fictional list shows as sold, and as under contract. */
const DEMO_SOLD = 2;
const DEMO_OFF_MARKET = 1;

export function demoRealtorList(now: Date = new Date()): RealtorListData {
  const bySlug = new Map(sampleListings(now).map((listing) => [listing.sourceId, listing]));
  const picks: SourceListing[] = [];
  for (const entry of DEMO_PICKS) {
    const sample = bySlug.get(entry.slug);
    if (!sample) continue;
    picks.push({
      // Id and source stay the sample's own: see the note at the top.
      ...sample,
      address: { ...sample.address, line: entry.line, unit: entry.unit },
      realtorPick: { list: DEMO_LIST_NAME, mlsNumber: entry.mlsNumber },
    });
  }
  return {
    name: DEMO_LIST_NAME,
    fetchedAt: now.toISOString(),
    total: picks.length + DEMO_SOLD + DEMO_OFF_MARKET,
    sold: DEMO_SOLD,
    offMarket: DEMO_OFF_MARKET,
    unusable: 0,
    picks,
  };
}
