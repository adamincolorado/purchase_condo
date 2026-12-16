import type { Listing, PropertyAnalysis } from "../types";

const isMissing = (v: unknown): boolean => v === null || v === undefined;

function nonEmpty<T>(a: T[] | undefined | null): a is T[] {
  return Array.isArray(a) && a.length > 0;
}

/**
 * Analyses made before the listing's detail record was read in full: no price
 * history or data sheet, the first photos rather than a selection, and a
 * bathroom count that could take a half bath for a whole one.
 */
const EARLIER_ANALYSIS_VERSIONS: ReadonlySet<string> = new Set(["analysis-v1"]);

type AnalyzedCopy = Pick<PropertyAnalysis, "listing" | "promptVersion">;

export function isEarlierAnalysis(analysis: Pick<PropertyAnalysis, "promptVersion">): boolean {
  return EARLIER_ANALYSIS_VERSIONS.has(analysis.promptVersion);
}

/** Whole days from an ISO date to a moment; null for missing, unreadable or future dates. */
function daysSince(date: string | null | undefined, moment: string): number | null {
  if (!date) return null;
  const days = Math.floor((Date.parse(moment) - Date.parse(`${date.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
  return Number.isFinite(days) && days >= 0 ? days : null;
}

/**
 * The listing as it should be shown: the search copy (newest price, status and
 * photos) with the gaps filled from the detail-enriched copy saved with an
 * analysis. Returns `search` itself when there is nothing to fill from.
 *
 * Two facts come from the analyzed copy even when the search has them,
 * because the listing's detail record knows them better: the bathroom count
 * (unless the analysis is from before that count was read exactly) and a
 * value estimate that summarizes more providers than the search row's single
 * figure.
 *
 * Days on market are counted from the list date to the moment of the search
 * on screen, never copied from the analysis: that figure stopped on the day
 * the listing was analyzed.
 */
export function displayListing(search: Listing, analysis?: AnalyzedCopy | null): Listing {
  const analyzed = analysis?.listing;
  if (!analysis || !analyzed || analyzed.id !== search.id) return search;

  const description = !search.description || (analyzed.description && analyzed.description.length > search.description.length) ? (analyzed.description ?? search.description) : search.description;
  const features = [...new Set([...search.features, ...analyzed.features])];
  const notices = [...new Set([...(search.notices ?? []), ...(analyzed.notices ?? [])])];
  const fullerEstimate = !!analyzed.valueEstimate && analyzed.valueEstimate.providers > (search.valueEstimate?.providers ?? 0);
  const listDate = isMissing(search.listDate) ? (analyzed.listDate ?? null) : search.listDate;

  return {
    ...search,
    address: {
      ...search.address,
      neighborhood: search.address.neighborhood ?? analyzed.address.neighborhood ?? null,
      unit: search.address.unit ?? analyzed.address.unit ?? null,
    },
    beds: isMissing(search.beds) ? (analyzed.beds ?? null) : search.beds,
    baths: isEarlierAnalysis(analysis) ? (search.baths ?? analyzed.baths ?? null) : (analyzed.baths ?? search.baths ?? null),
    sqft: isMissing(search.sqft) ? (analyzed.sqft ?? null) : search.sqft,
    lotSqft: isMissing(search.lotSqft) ? (analyzed.lotSqft ?? null) : search.lotSqft,
    yearBuilt: isMissing(search.yearBuilt) ? (analyzed.yearBuilt ?? null) : search.yearBuilt,
    stories: isMissing(search.stories) ? (analyzed.stories ?? null) : search.stories,
    garageSpaces: isMissing(search.garageSpaces) ? (analyzed.garageSpaces ?? null) : search.garageSpaces,
    hoaFeeMonthly: isMissing(search.hoaFeeMonthly) ? (analyzed.hoaFeeMonthly ?? null) : search.hoaFeeMonthly,
    taxAnnual: isMissing(search.taxAnnual) ? (analyzed.taxAnnual ?? null) : search.taxAnnual,
    listDate,
    daysOnMarket: isMissing(search.daysOnMarket) ? daysSince(listDate, search.fetchedAt) : search.daysOnMarket,
    brokerage: isMissing(search.brokerage) ? (analyzed.brokerage ?? null) : search.brokerage,
    lastSoldDate: isMissing(search.lastSoldDate) ? analyzed.lastSoldDate : search.lastSoldDate,
    lastSoldPrice: isMissing(search.lastSoldPrice) ? analyzed.lastSoldPrice : search.lastSoldPrice,
    valueEstimate: fullerEstimate || isMissing(search.valueEstimate) ? analyzed.valueEstimate : search.valueEstimate,
    description,
    features,
    history: nonEmpty(search.history) ? search.history : analyzed.history,
    dataSheet: nonEmpty(search.dataSheet) ? search.dataSheet : analyzed.dataSheet,
    notices: notices.length > 0 || search.notices || analyzed.notices ? notices : undefined,
  };
}
