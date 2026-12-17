import { describe, expect, it } from "vitest";
import { FIXTURE_SEARCH } from "../../fixtures";
import type { Listing } from "../types";
import { displayListing, isEarlierAnalysis } from "./display-listing";

const base: Listing = FIXTURE_SEARCH.listings[0].listing;

function bare(over: Partial<Listing> = {}): Listing {
  return {
    ...base,
    beds: null,
    baths: null,
    sqft: null,
    lotSqft: null,
    yearBuilt: null,
    stories: null,
    garageSpaces: null,
    hoaFeeMonthly: null,
    taxAnnual: null,
    listDate: null,
    daysOnMarket: null,
    brokerage: null,
    description: null,
    features: [],
    lastSoldDate: undefined,
    lastSoldPrice: undefined,
    valueEstimate: undefined,
    history: undefined,
    dataSheet: undefined,
    notices: undefined,
    address: { ...base.address, neighborhood: null, unit: null },
    ...over,
  };
}

const rich: Listing = {
  ...base,
  beds: 3,
  baths: 1.5,
  sqft: 1200,
  lotSqft: 900,
  yearBuilt: 1999,
  stories: 2,
  garageSpaces: 1,
  hoaFeeMonthly: 250,
  taxAnnual: 3100,
  listDate: "2026-10-01",
  daysOnMarket: 40,
  brokerage: "Acme Realty",
  description: "A long enough description from the details call.",
  features: ["garage", "pool"],
  lastSoldDate: "2017-02-22",
  lastSoldPrice: 112000,
  valueEstimate: { value: 173000, low: 157400, high: 188600, providers: 3 },
  history: [{ date: "2026-10-01", event: "Listed", price: 190000 }],
  dataSheet: ["Heating: gas; forced air"],
  notices: ["55+ community"],
  address: { ...base.address, neighborhood: "Lakeshore", unit: "B6" },
};

/** The analyzed copy as the page has it: the listing saved with an analysis, and the version that made it. */
const analysisOf = (listing: Listing, promptVersion = "analysis-v2") => ({ listing, promptVersion });
const analyzed = analysisOf(rich);

describe("displayListing", () => {
  it("returns the search copy itself without an analyzed copy", () => {
    const s = bare();
    expect(displayListing(s)).toBe(s);
    expect(displayListing(s, null)).toBe(s);
  });

  it("returns the search copy itself for a different listing", () => {
    const s = bare();
    expect(displayListing(s, analysisOf({ ...rich, id: "other:1" }))).toBe(s);
  });

  it("fills every gap field from the analyzed copy", () => {
    const out = displayListing(bare(), analyzed);
    for (const k of ["beds", "baths", "sqft", "lotSqft", "yearBuilt", "stories", "garageSpaces", "hoaFeeMonthly", "taxAnnual", "listDate", "brokerage", "lastSoldDate", "lastSoldPrice", "valueEstimate", "history", "dataSheet", "notices"] as const) {
      expect(out[k], k).toEqual(rich[k]);
    }
    expect(out.address.neighborhood).toBe("Lakeshore");
    expect(out.address.unit).toBe("B6");
  });

  it("counts days on market from the list date to the search on screen, not to the day of the analysis", () => {
    // Analyzed at 40 days; this search ran 76 days after the listing went up.
    expect(displayListing(bare({ fetchedAt: "2026-12-16T15:00:00Z" }), analyzed).daysOnMarket).toBe(76);
    expect(displayListing(bare({ fetchedAt: "2026-10-01T00:00:00Z" }), analyzed).daysOnMarket).toBe(0);
    // The search's own figure and list date win when it has them.
    expect(displayListing(bare({ daysOnMarket: 3, fetchedAt: "2026-12-16T15:00:00Z" }), analyzed).daysOnMarket).toBe(3);
    expect(displayListing(bare({ listDate: "2026-12-06", fetchedAt: "2026-12-16T15:00:00Z" }), analyzed).daysOnMarket).toBe(10);
  });

  it("leaves days on market unknown rather than showing the analysis day's figure without a usable list date", () => {
    expect(displayListing(bare({ fetchedAt: "2026-12-16T15:00:00Z" }), analysisOf({ ...rich, listDate: null, daysOnMarket: 40 })).daysOnMarket).toBeNull();
    // A list date after the search (a clock or source error).
    expect(displayListing(bare({ fetchedAt: "2026-09-01T00:00:00Z" }), analyzed).daysOnMarket).toBeNull();
    expect(displayListing(bare({ fetchedAt: "not a date" }), analyzed).daysOnMarket).toBeNull();
  });

  it("keeps the search values, including zero, when present", () => {
    const s = bare({ beds: 0, hoaFeeMonthly: 0, yearBuilt: 2020, address: { ...base.address, neighborhood: "Search", unit: "1" } });
    const out = displayListing(s, analyzed);
    expect(out.beds).toBe(0);
    expect(out.hoaFeeMonthly).toBe(0);
    expect(out.yearBuilt).toBe(2020);
    expect(out.address.neighborhood).toBe("Search");
    expect(out.address.unit).toBe("1");
  });

  it("never takes the fields the search copy owns", () => {
    const s = bare({ price: 100000, priceReduction: 5000, status: "pending", photos: ["a"], photoCount: 1, detailsComplete: false, trimmed: true, fetchedAt: "2026-12-16T00:00:00Z", propertyType: "condo", url: "https://x/s" });
    const a: Listing = { ...rich, price: 1, priceReduction: 1, status: "for_sale", photos: ["b", "c"], photoCount: 2, detailsComplete: true, trimmed: false, fetchedAt: "2020-01-01T00:00:00Z", propertyType: "single_family", url: "https://x/a", address: { ...rich.address, line: "Other St" } };
    const out = displayListing(s, analysisOf(a));
    for (const k of ["price", "priceReduction", "status", "photos", "photoCount", "detailsComplete", "trimmed", "fetchedAt", "propertyType", "url", "source", "sourceId", "location", "distanceMiles", "rawPropertyType"] as const) {
      expect(out[k], k).toEqual(s[k]);
    }
    expect(out.address.line).toBe(s.address.line);
  });

  it("uses the analyzed description when the search has none or a shorter one", () => {
    expect(displayListing(bare(), analyzed).description).toBe(rich.description);
    expect(displayListing(bare({ description: "Short." }), analyzed).description).toBe(rich.description);
    expect(displayListing(bare({ description: "x".repeat(200) }), analyzed).description).toBe("x".repeat(200));
  });

  it("unions features with search order first and no duplicates", () => {
    const out = displayListing(bare({ features: ["pool", "view"] }), analyzed);
    expect(out.features).toEqual(["pool", "view", "garage"]);
  });

  it("prefers a non-empty search array for history and dataSheet, else the analyzed one", () => {
    const s = bare({ history: [{ date: "2026-12-01", event: "Price Changed", price: 1 }], dataSheet: [] });
    const out = displayListing(s, analyzed);
    expect(out.history).toBe(s.history);
    expect(out.dataSheet).toEqual(rich.dataSheet);
  });

  it("shows what either copy flags, the search's first and each once", () => {
    expect(displayListing(bare({ notices: ["Short sale"] }), analyzed).notices).toEqual(["Short sale", "55+ community"]);
    expect(displayListing(bare({ notices: ["55+ community"] }), analyzed).notices).toEqual(["55+ community"]);
    expect(displayListing(bare({ notices: [] }), analysisOf({ ...rich, notices: [] })).notices).toEqual([]);
    expect(displayListing(bare({ notices: ["Foreclosure"] }), analysisOf({ ...rich, notices: undefined })).notices).toEqual(["Foreclosure"]);
  });

  it("takes the bathroom count from the analyzed copy, which knows the half baths", () => {
    expect(displayListing(bare({ baths: 2 }), analyzed).baths).toBe(1.5);
    expect(displayListing(bare({ baths: 2 }), analysisOf({ ...rich, baths: null })).baths).toBe(2);
    expect(displayListing(bare({ baths: 0 }), analysisOf({ ...rich, baths: null })).baths).toBe(0);
    expect(displayListing(bare(), analysisOf({ ...rich, baths: null })).baths).toBeNull();
  });

  it("keeps the search's bathroom count over one saved by the earlier version, which could take a half bath for a whole one", () => {
    const earlier = analysisOf({ ...rich, baths: 3 }, "analysis-v1");
    expect(displayListing(bare({ baths: 2.5 }), earlier).baths).toBe(2.5);
    // Still better than nothing when the search has none.
    expect(displayListing(bare(), earlier).baths).toBe(3);
    // Everything else is filled from it as usual.
    expect(displayListing(bare({ baths: 2.5 }), earlier).yearBuilt).toBe(1999);
  });

  it("shows the value estimate that summarizes more providers", () => {
    const single = { value: 173_300, low: null, high: null, providers: 1 };
    expect(displayListing(bare({ valueEstimate: single }), analyzed).valueEstimate).toEqual(rich.valueEstimate);
    expect(displayListing(bare({ valueEstimate: single }), analysisOf({ ...rich, valueEstimate: null })).valueEstimate).toEqual(single);
    expect(displayListing(bare({ valueEstimate: single }), analysisOf({ ...rich, valueEstimate: { ...single, value: 1 } })).valueEstimate).toEqual(single);
    expect(displayListing(bare({ valueEstimate: null }), analyzed).valueEstimate).toEqual(rich.valueEstimate);
  });

  it("copes with an analyzed copy that lacks the optional fields", () => {
    const out = displayListing(bare(), analysisOf(bare()));
    expect(out.history).toBeUndefined();
    expect(out.valueEstimate).toBeUndefined();
    expect(out.notices).toBeUndefined();
    expect(out.baths).toBeNull();
    expect(out.daysOnMarket).toBeNull();
  });

  it("takes the realtor pick from the search copy only, never from the analyzed copy", () => {
    const pick = { list: "Spring condos", mlsNumber: "5123456" };
    // Flagged in the search, not in the copy saved with the analysis: shown.
    expect(displayListing(bare({ realtorPick: pick }), analysisOf({ ...rich, realtorPick: undefined })).realtorPick).toEqual(pick);
    // Flagged only in the saved copy (the realtor has since taken it off the list): not shown.
    expect(displayListing(bare(), analysisOf({ ...rich, realtorPick: pick })).realtorPick).toBeUndefined();
    // Both: the search's own values.
    expect(displayListing(bare({ realtorPick: pick }), analysisOf({ ...rich, realtorPick: { list: "Old list", mlsNumber: "1" } })).realtorPick).toEqual(pick);
  });

  it("does not mutate its inputs", () => {
    const s = bare({ features: ["pool"] });
    const a = structuredClone(rich);
    const sCopy = structuredClone(s);
    displayListing(s, analysisOf(a));
    expect(s).toEqual(sCopy);
    expect(a).toEqual(rich);
  });
});

describe("isEarlierAnalysis", () => {
  it("is true only for analyses from before the listing's detail record was read in full", () => {
    expect(isEarlierAnalysis({ promptVersion: "analysis-v1" })).toBe(true);
    expect(isEarlierAnalysis({ promptVersion: "analysis-v2" })).toBe(false);
    expect(isEarlierAnalysis({ promptVersion: "sample-v1" })).toBe(false);
  });
});
