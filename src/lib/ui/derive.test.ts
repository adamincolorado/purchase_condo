import { describe, expect, it } from "vitest";
import { FIXTURE_SEARCH_LISTINGS } from "../../fixtures";
import type { SearchListing } from "../types";
import { byAnalysisPriority } from "./derive";

const base = FIXTURE_SEARCH_LISTINGS[0];

function item(id: string, percentile: number | null, price: number, pick = false): SearchListing {
  return {
    ...base,
    listing: { ...base.listing, id, price, realtorPick: pick ? { list: null, mlsNumber: null } : undefined },
    market: { ...base.market, pricePerSqftPercentile: percentile },
  };
}

describe("byAnalysisPriority", () => {
  it("puts the cheapest price-per-sqft percentile first, then the lower price, then the id", () => {
    const rows = [item("c", null, 100), item("b", 20, 200), item("a", 20, 100), item("d", 5, 900), item("a2", 20, 100)];
    expect(rows.sort(byAnalysisPriority).map((r) => r.listing.id)).toEqual(["d", "a", "a2", "b", "c"]);
  });

  it("puts the realtor's picks before every other listing and keeps the order within each group", () => {
    const rows = [item("x", 1, 100), item("p2", 90, 100, true), item("y", 2, 100), item("p1", 10, 100, true), item("p3", null, 50, true)];
    expect(rows.sort(byAnalysisPriority).map((r) => r.listing.id)).toEqual(["p1", "p2", "p3", "x", "y"]);
  });

  it("makes a capped run reach a pick even when it ranks last on price per sqft", () => {
    const rows = [item("a", 1, 1), item("b", 2, 1), item("c", 3, 1), item("pick", 99, 999, true)];
    expect(rows.sort(byAnalysisPriority).slice(0, 2).map((r) => r.listing.id)).toEqual(["pick", "a"]);
  });
});
