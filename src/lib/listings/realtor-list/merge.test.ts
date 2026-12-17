import { describe, expect, it } from "vitest";
import { makeListing } from "../../testing/factories";
import type { LatLng, Listing } from "../../types";
import { haversineMiles, roundMiles, type SearchCenter } from "../geo";
import type { SourceListing } from "../source";
import { mergeRealtorPicks, REALTOR_PICK_MAX_MILES, type LeftOutRow } from "./merge";

const CENTER: SearchCenter = { lat: 41.7079, lng: -81.199, zip: "44077", label: "Painesville, OH 44077" };
type Reason = "outsideBudget" | "outsideRadius" | "wrongType";

/** About `miles` due north of the center. */
function north(miles: number, eastMiles = 0): LatLng {
  return { lat: CENTER.lat + miles / 69.05, lng: CENTER.lng + eastMiles / 53 };
}

/** A search source row: a listing without its distance. */
function rowOf(overrides: Partial<SourceListing> = {}): SourceListing {
  const { distanceMiles: _distance, ...row } = makeListing();
  void _distance;
  return { ...row, ...overrides };
}

function listingOf(overrides: Partial<Listing> = {}): Listing {
  return makeListing(overrides);
}

const LARKSPUR = { line: "412 Larkspur Commons Dr", unit: "2B", city: "Painesville", state: "OH", zip: "44077", county: "Lake", neighborhood: null };
const BELLWETHER = { line: "940 Bellwether Pointe", unit: "301", city: "Painesville", state: "OH", zip: "44077", county: "Lake", neighborhood: null };
const WEXMOOR = { line: "88 Wexmoor Ct", unit: null, city: "Mentor", state: "OH", zip: "44060", county: "Lake", neighborhood: null };

/** A search result for Larkspur Commons 2B, spelled the way the search source spells it. */
function larkspurResult(overrides: Partial<Listing> = {}): Listing {
  const location = north(1);
  return listingOf({
    id: "realtor:100",
    source: "realtor",
    sourceId: "100",
    address: { ...LARKSPUR, line: "412 Larkspur Commons Drive", unit: "Unit 2B" },
    location,
    distanceMiles: roundMiles(haversineMiles(CENTER, location)),
    price: 189_900,
    sqft: 1_100,
    ...overrides,
  });
}

/** The realtor's entry for the same condo. */
function larkspurPick(overrides: Partial<SourceListing> = {}): SourceListing {
  return rowOf({
    id: "onehome:NOWTEST~1001",
    source: "onehome",
    sourceId: "NOWTEST~1001",
    address: LARKSPUR,
    location: north(1),
    price: 189_900,
    sqft: 1_100,
    realtorPick: { list: "List A", mlsNumber: "T5000001" },
    ...overrides,
  });
}

function bellwetherPick(overrides: Partial<SourceListing> = {}): SourceListing {
  return rowOf({
    id: "onehome:NOWTEST~1002",
    source: "onehome",
    sourceId: "NOWTEST~1002",
    address: { ...BELLWETHER, unit: "Unit 301" },
    location: north(2),
    price: 214_900,
    sqft: 900,
    realtorPick: { list: "List A", mlsNumber: "T5000002" },
    ...overrides,
  });
}

/** The search source's own row for Bellwether Pointe, which the search left out. */
function bellwetherRow(overrides: Partial<SourceListing> = {}): SourceListing {
  return rowOf({
    id: "realtor:200",
    source: "realtor",
    sourceId: "200",
    address: { ...BELLWETHER, unit: "#301" },
    location: north(2),
    price: 320_000,
    sqft: 900,
    description: "The source's own description.",
    ...overrides,
  });
}

function merge(input: {
  results?: Listing[];
  leftOut?: LeftOutRow<Reason>[];
  picks?: SourceListing[];
  markOnly?: SourceListing[];
}) {
  return mergeRealtorPicks<Reason>({ results: input.results ?? [], leftOut: input.leftOut ?? [], picks: input.picks ?? [], ...(input.markOnly ? { markOnly: input.markOnly } : {}), center: CENTER });
}

describe("mergeRealtorPicks: a pick the search found too", () => {
  it("flags the result, keeps its id, price and source, and adds nothing", () => {
    const result = larkspurResult();
    const merged = merge({ results: [result], picks: [larkspurPick()] });
    expect(merged.matched).toBe(1);
    expect(merged.added).toBe(0);
    expect(merged.dropped).toBe(0);
    expect(merged.outOfArea).toBe(0);
    expect(merged.restored).toEqual([]);
    expect(merged.results).toHaveLength(1);
    expect(merged.results[0]).toMatchObject({ id: "realtor:100", source: "realtor", price: 189_900 });
    expect(merged.results[0].realtorPick).toEqual({ list: "List A", mlsNumber: "T5000001" });
  });

  it("matches across spellings: Drive vs Dr", () => {
    const merged = merge({ results: [larkspurResult({ address: { ...LARKSPUR, line: "412 Larkspur Commons Drive", unit: "2B" } })], picks: [larkspurPick()] });
    expect(merged.matched).toBe(1);
    expect(merged.added).toBe(0);
  });

  it("matches when one feed has the unit in its own field and the other in the street line", () => {
    const result = larkspurResult({ address: { ...LARKSPUR, line: "412 Larkspur Commons Drive Unit 2B", unit: null } });
    const merged = merge({ results: [result], picks: [larkspurPick()] });
    expect(merged.matched).toBe(1);
    expect(merged.results).toHaveLength(1);
    expect(merged.results[0].id).toBe("realtor:100");
  });

  it("matches the other way round too: unit in the pick's line, in the field of the result", () => {
    const pick = larkspurPick({ address: { ...LARKSPUR, line: "412 Larkspur Commons Dr #2B", unit: null } });
    const merged = merge({ results: [larkspurResult()], picks: [pick] });
    expect(merged.matched).toBe(1);
    expect(merged.added).toBe(0);
  });

  it("flags a result once for two picks, with the first pick's label, and counts both as matched", () => {
    const second = larkspurPick({ id: "onehome:NOWTEST~9999", sourceId: "NOWTEST~9999", realtorPick: { list: "List B", mlsNumber: "T5000009" } });
    const merged = merge({ results: [larkspurResult()], picks: [larkspurPick(), second] });
    expect(merged.matched).toBe(2);
    expect(merged.added).toBe(0);
    expect(merged.results).toHaveLength(1);
    expect(merged.results[0].realtorPick).toEqual({ list: "List A", mlsNumber: "T5000001" });
  });

  it("flags with an empty label when the pick carries none", () => {
    const pick = larkspurPick();
    delete pick.realtorPick;
    const merged = merge({ results: [larkspurResult()], picks: [pick] });
    expect(merged.results[0].realtorPick).toEqual({ list: null, mlsNumber: null });
  });

  it("never drops a matched result for being far away", () => {
    const farLocation = north(60);
    const far = larkspurResult({ location: farLocation, distanceMiles: roundMiles(haversineMiles(CENTER, farLocation)) });
    const merged = merge({ results: [far], picks: [larkspurPick({ location: farLocation })] });
    expect(merged.matched).toBe(1);
    expect(merged.outOfArea).toBe(0);
    expect(merged.results).toHaveLength(1);
    expect(merged.results[0].realtorPick).toBeDefined();
  });

  it("leaves results without a pick unflagged", () => {
    const other = listingOf({ id: "realtor:300", address: WEXMOOR, location: north(3), distanceMiles: 3, price: 150_000, sqft: 800 });
    const merged = merge({ results: [larkspurResult(), other], picks: [larkspurPick()] });
    expect(merged.results.find((r) => r.id === "realtor:300")).not.toHaveProperty("realtorPick");
  });
});

describe("mergeRealtorPicks: a pick the search left out", () => {
  it("shows a for-sale left-out row after all, with the row's id and data, flagged, and says why it had been left out", () => {
    const row = bellwetherRow();
    const merged = merge({ leftOut: [{ row, reason: "outsideBudget" }], picks: [bellwetherPick()] });
    expect(merged.added).toBe(1);
    expect(merged.matched).toBe(0);
    expect(merged.dropped).toBe(0);
    expect(merged.restored).toEqual(["outsideBudget"]);
    expect(merged.results).toHaveLength(1);
    const shown = merged.results[0];
    expect(shown.id).toBe("realtor:200");
    expect(shown.source).toBe("realtor");
    expect(shown.price).toBe(320_000);
    expect(shown.description).toBe("The source's own description.");
    expect(shown.realtorPick).toEqual({ list: "List A", mlsNumber: "T5000002" });
    expect(shown.distanceMiles).toBe(roundMiles(haversineMiles(CENTER, row.location as LatLng)));
  });

  it("keeps the reason of each restored row, in the order the picks came", () => {
    const wexmoorRow = rowOf({ id: "realtor:400", source: "realtor", address: WEXMOOR, location: north(4), price: 140_000, sqft: 700 });
    const wexmoorPick = rowOf({
      id: "onehome:NOWTEST~1003",
      source: "onehome",
      address: { ...WEXMOOR, line: "88 Wexmoor Court" },
      location: north(4),
      price: 140_000,
      sqft: 700,
      realtorPick: { list: "List A", mlsNumber: "T5000003" },
    });
    const merged = merge({
      leftOut: [
        { row: bellwetherRow(), reason: "wrongType" },
        { row: wexmoorRow, reason: "outsideRadius" },
      ],
      picks: [wexmoorPick, bellwetherPick()],
    });
    expect(merged.added).toBe(2);
    expect(merged.restored).toEqual(["outsideRadius", "wrongType"]);
    expect(merged.results.map((r) => r.id)).toEqual(["realtor:200", "realtor:400"]);
  });

  it("gives a left-out row without coordinates the pick's location", () => {
    const row = bellwetherRow({ location: null });
    const pick = bellwetherPick({ location: north(2) });
    const merged = merge({ leftOut: [{ row, reason: "outsideBudget" }], picks: [pick] });
    expect(merged.added).toBe(1);
    expect(merged.results[0].id).toBe("realtor:200");
    expect(merged.results[0].location).toEqual(north(2));
    expect(merged.results[0].distanceMiles).toBe(roundMiles(haversineMiles(CENTER, north(2))));
  });

  it("drops a left-out row without coordinates when the pick has none either", () => {
    const row = bellwetherRow({ location: null });
    const pick = bellwetherPick({ location: null });
    const merged = merge({ leftOut: [{ row, reason: "outsideBudget" }], picks: [pick] });
    expect(merged.dropped).toBe(1);
    expect(merged.added).toBe(0);
    expect(merged.results).toEqual([]);
    expect(merged.restored).toEqual([]);
  });

  it.each(["pending", "contingent", "other"] as const)("drops a pick whose left-out row is %s and shows nothing for it", (status) => {
    const row = bellwetherRow({ status });
    const merged = merge({ leftOut: [{ row, reason: "outsideBudget" }], picks: [bellwetherPick()] });
    expect(merged.dropped).toBe(1);
    expect(merged.added).toBe(0);
    expect(merged.results).toEqual([]);
    expect(merged.restored).toEqual([]);
  });

  it("does not add the pick as itself when its left-out row is under contract", () => {
    const merged = merge({ leftOut: [{ row: bellwetherRow({ status: "pending" }), reason: "outsideBudget" }], picks: [bellwetherPick()] });
    expect(merged.results.some((r) => r.id === "onehome:NOWTEST~1002")).toBe(false);
  });

  it("shows a coming_soon left-out row", () => {
    const merged = merge({ leftOut: [{ row: bellwetherRow({ status: "coming_soon" }), reason: "outsideRadius" }], picks: [bellwetherPick()] });
    expect(merged.added).toBe(1);
    expect(merged.results[0].status).toBe("coming_soon");
  });

  it("counts a left-out row more than 50 miles away as out of area and does not show it", () => {
    const row = bellwetherRow({ location: north(60) });
    const merged = merge({ leftOut: [{ row, reason: "outsideRadius" }], picks: [bellwetherPick({ location: north(60) })] });
    expect(merged.outOfArea).toBe(1);
    expect(merged.added).toBe(0);
    expect(merged.dropped).toBe(0);
    expect(merged.results).toEqual([]);
    expect(merged.restored).toEqual([]);
  });

  it("shows two picks that name the same left-out row once, the second counting as matched", () => {
    const second = bellwetherPick({ id: "onehome:NOWTEST~7777", sourceId: "NOWTEST~7777", realtorPick: { list: "List B", mlsNumber: "T5000007" } });
    const merged = merge({ leftOut: [{ row: bellwetherRow(), reason: "outsideBudget" }], picks: [bellwetherPick(), second] });
    expect(merged.results).toHaveLength(1);
    expect(merged.added).toBe(1);
    expect(merged.matched).toBe(1);
    expect(merged.restored).toEqual(["outsideBudget"]);
    expect(merged.results[0].realtorPick?.list).toBe("List A");
  });

  it("does not mutate the left-out list it was given", () => {
    const leftOut: LeftOutRow<Reason>[] = [{ row: bellwetherRow(), reason: "outsideBudget" }];
    merge({ leftOut, picks: [bellwetherPick()] });
    expect(leftOut).toHaveLength(1);
  });
});

describe("mergeRealtorPicks: a pick only the list has", () => {
  it("adds it as itself, with its own id, source onehome and a distance", () => {
    const pick = larkspurPick();
    const merged = merge({ picks: [pick] });
    expect(merged.added).toBe(1);
    expect(merged.matched).toBe(0);
    expect(merged.results).toHaveLength(1);
    const shown = merged.results[0];
    expect(shown.id).toBe("onehome:NOWTEST~1001");
    expect(shown.source).toBe("onehome");
    expect(shown.distanceMiles).toBe(roundMiles(haversineMiles(CENTER, north(1))));
    expect(shown.realtorPick).toEqual({ list: "List A", mlsNumber: "T5000001" });
    expect(shown.price).toBe(189_900);
  });

  it("drops an unmatched pick without a location", () => {
    const merged = merge({ picks: [larkspurPick({ location: null })] });
    expect(merged.dropped).toBe(1);
    expect(merged.added).toBe(0);
    expect(merged.results).toEqual([]);
  });

  it("counts an unmatched pick more than 50 miles from the center as out of area", () => {
    const merged = merge({ picks: [larkspurPick({ location: north(REALTOR_PICK_MAX_MILES + 5) })] });
    expect(merged.outOfArea).toBe(1);
    expect(merged.added).toBe(0);
    expect(merged.dropped).toBe(0);
    expect(merged.results).toEqual([]);
  });

  it("uses 50 miles as the limit", () => {
    expect(REALTOR_PICK_MAX_MILES).toBe(50);
    expect(merge({ picks: [larkspurPick({ location: north(49) })] }).added).toBe(1);
    expect(merge({ picks: [larkspurPick({ location: north(51) })] }).outOfArea).toBe(1);
  });

  it("shows the same pick id once, counting it as matched the second time", () => {
    const merged = merge({ picks: [larkspurPick(), larkspurPick()] });
    expect(merged.results).toHaveLength(1);
    expect(merged.added).toBe(1);
    expect(merged.matched).toBe(1);
  });

  it("does not match a pick to a neighbouring unit in the same building", () => {
    const unit4 = larkspurResult({ address: { ...LARKSPUR, line: "412 Larkspur Commons Drive", unit: "Unit 4" } });
    const pick3 = larkspurPick({ address: { ...LARKSPUR, unit: "Unit 3" } });
    const merged = merge({ results: [unit4], picks: [pick3] });
    expect(merged.matched).toBe(0);
    expect(merged.added).toBe(1);
    expect(merged.results).toHaveLength(2);
    expect(merged.results.find((r) => r.id === "realtor:100")).not.toHaveProperty("realtorPick");
    expect(merged.results.find((r) => r.id === "onehome:NOWTEST~1001")?.realtorPick).toBeDefined();
  });

  it("does not match a left-out neighbouring unit either: the pick is added on its own", () => {
    const row = rowOf({ id: "realtor:500", source: "realtor", address: { ...LARKSPUR, unit: "Unit 4" }, location: north(1), price: 189_900, sqft: 1_100 });
    const pick3 = larkspurPick({ address: { ...LARKSPUR, unit: "Unit 3" } });
    const merged = merge({ leftOut: [{ row, reason: "outsideBudget" }], picks: [pick3] });
    expect(merged.restored).toEqual([]);
    expect(merged.results.map((r) => r.id)).toEqual(["onehome:NOWTEST~1001"]);
  });
});

describe("mergeRealtorPicks: a left-out row with the pick's own id", () => {
  it("is the same entry even when the address would not match", () => {
    const row = bellwetherRow({ id: "sample:x1", source: "sample", address: { ...WEXMOOR, line: "7 Elsewhere Way" }, price: 111_000 });
    const pick = bellwetherPick({ id: "sample:x1", source: "sample" });
    const merged = merge({ leftOut: [{ row, reason: "outsideBudget" }], picks: [pick] });
    expect(merged).toMatchObject({ matched: 0, added: 1, dropped: 0, outOfArea: 0, heldBack: 0, restored: ["outsideBudget"] });
    expect(merged.results).toHaveLength(1);
    expect(merged.results[0]).toMatchObject({ id: "sample:x1", price: 111_000, address: { line: "7 Elsewhere Way" } });
    expect(merged.results[0].realtorPick).toEqual({ list: "List A", mlsNumber: "T5000002" });
  });

  it("is taken before the address matcher: a row with the id wins over a row with the same address", () => {
    const sameAddress = bellwetherRow({ id: "realtor:300" });
    const sameId = bellwetherRow({ id: "sample:x2", source: "sample", address: { ...WEXMOOR, line: "7 Elsewhere Way" }, price: 111_000 });
    const merged = merge({ leftOut: [{ row: sameAddress, reason: "wrongType" }, { row: sameId, reason: "outsideBudget" }], picks: [bellwetherPick({ id: "sample:x2", source: "sample" })] });
    expect(merged.results.map((r) => r.id)).toEqual(["sample:x2"]);
    expect(merged.restored).toEqual(["outsideBudget"]);
  });

  it("is dropped when it is under contract", () => {
    const row = bellwetherRow({ id: "sample:x3", source: "sample", status: "pending", address: { ...WEXMOOR, line: "7 Elsewhere Way" } });
    const merged = merge({ leftOut: [{ row, reason: "outsideBudget" }], picks: [bellwetherPick({ id: "sample:x3", source: "sample" })] });
    expect(merged).toMatchObject({ added: 0, dropped: 1, heldBack: 0, results: [] });
  });
});

describe("mergeRealtorPicks: picks from a copy of the list too old to vouch for them (markOnly)", () => {
  it("marks a result the search found and counts it as matched, like a normal pick", () => {
    const result = larkspurResult();
    const merged = merge({ results: [result], markOnly: [larkspurPick()] });
    expect(merged).toMatchObject({ matched: 1, added: 0, dropped: 0, outOfArea: 0, heldBack: 0, restored: [] });
    expect(merged.results).toHaveLength(1);
    expect(merged.results[0]).toMatchObject({ id: "realtor:100", source: "realtor" });
    expect(merged.results[0].realtorPick).toEqual({ list: "List A", mlsNumber: "T5000001" });
  });

  it("shows a for-sale left-out row after all, marked, and says why it had been left out", () => {
    const merged = merge({ leftOut: [{ row: bellwetherRow(), reason: "outsideBudget" }], markOnly: [bellwetherPick()] });
    expect(merged).toMatchObject({ matched: 0, added: 1, dropped: 0, outOfArea: 0, heldBack: 0, restored: ["outsideBudget"] });
    expect(merged.results).toHaveLength(1);
    expect(merged.results[0]).toMatchObject({ id: "realtor:200", price: 320_000 });
    expect(merged.results[0].realtorPick).toEqual({ list: "List A", mlsNumber: "T5000002" });
  });

  it("drops a pick whose left-out row is under contract", () => {
    const merged = merge({ leftOut: [{ row: bellwetherRow({ status: "pending" }), reason: "outsideBudget" }], markOnly: [bellwetherPick()] });
    expect(merged).toMatchObject({ matched: 0, added: 0, dropped: 1, outOfArea: 0, heldBack: 0, restored: [] });
    expect(merged.results).toEqual([]);
  });

  it("does not add a pick only the list has: it is held back and the results are unchanged", () => {
    const results = [larkspurResult()];
    const merged = merge({ results, markOnly: [bellwetherPick()] });
    expect(merged).toMatchObject({ matched: 0, added: 0, dropped: 0, outOfArea: 0, heldBack: 1, restored: [] });
    expect(merged.results).toEqual(results);
    expect(merged.results[0]).not.toHaveProperty("realtorPick");
  });

  it("counts a pick only the list has beyond 50 miles as out of area, not held back", () => {
    const merged = merge({ markOnly: [bellwetherPick({ location: north(60) })] });
    expect(merged).toMatchObject({ added: 0, dropped: 0, outOfArea: 1, heldBack: 0, results: [] });
  });

  it("drops a pick only the list has when it has no position", () => {
    const merged = merge({ markOnly: [bellwetherPick({ location: null })] });
    expect(merged).toMatchObject({ added: 0, dropped: 1, outOfArea: 0, heldBack: 0, results: [] });
  });

  it("counts every held-back pick", () => {
    const second = bellwetherPick({ id: "onehome:NOWTEST~1003", sourceId: "NOWTEST~1003", address: { ...WEXMOOR }, price: 150_000, location: north(3) });
    const merged = merge({ markOnly: [bellwetherPick(), second] });
    expect(merged.heldBack).toBe(2);
    expect(merged.results).toEqual([]);
  });

  it("folds the normal picks first: a property in both is one listing, and is not held back", () => {
    const merged = merge({ picks: [bellwetherPick()], markOnly: [bellwetherPick()] });
    expect(merged).toMatchObject({ matched: 1, added: 1, heldBack: 0, dropped: 0, outOfArea: 0 });
    expect(merged.results.map((r) => r.id)).toEqual(["onehome:NOWTEST~1002"]);
  });

  it("adds the normal picks and holds back the markOnly ones in the same call", () => {
    const second = rowOf({ id: "onehome:NOWTEST~1005", source: "onehome", address: WEXMOOR, location: north(3), price: 150_000, realtorPick: { list: "List B", mlsNumber: "T5000005" } });
    const merged = merge({ results: [larkspurResult()], picks: [bellwetherPick()], markOnly: [larkspurPick(), second] });
    expect(merged).toMatchObject({ matched: 1, added: 1, heldBack: 1 });
    expect(merged.results.map((r) => r.id).sort()).toEqual(["onehome:NOWTEST~1002", "realtor:100"]);
    expect(merged.results.every((r) => r.realtorPick)).toBe(true);
  });

  it("does not mutate the markOnly list", () => {
    const markOnly = [bellwetherPick(), larkspurPick()];
    const before = JSON.stringify(markOnly);
    merge({ results: [larkspurResult()], markOnly });
    expect(JSON.stringify(markOnly)).toBe(before);
  });
});

describe("mergeRealtorPicks: order and purity", () => {
  it("sorts the results by distance, then by id", () => {
    const a = listingOf({ id: "realtor:b", address: { ...WEXMOOR, line: "1 Wexmoor Ct" }, distanceMiles: 2, location: north(2), price: 100_001 });
    const b = listingOf({ id: "realtor:a", address: { ...WEXMOOR, line: "2 Wexmoor Ct" }, distanceMiles: 2, location: north(2), price: 100_002 });
    const far = listingOf({ id: "realtor:z", address: { ...WEXMOOR, line: "3 Wexmoor Ct" }, distanceMiles: 7, location: north(7), price: 100_003 });
    const near = listingOf({ id: "realtor:y", address: { ...WEXMOOR, line: "4 Wexmoor Ct" }, distanceMiles: 0.5, location: north(0.5), price: 100_004 });
    const merged = merge({ results: [far, a, near, b], picks: [larkspurPick({ location: north(1) })] });
    expect(merged.results.map((r) => r.id)).toEqual(["realtor:y", "onehome:NOWTEST~1001", "realtor:a", "realtor:b", "realtor:z"]);
  });

  it("does not mutate its inputs", () => {
    const results = [larkspurResult()];
    const leftOut: LeftOutRow<Reason>[] = [{ row: bellwetherRow(), reason: "outsideBudget" }];
    const picks = [larkspurPick(), bellwetherPick(), larkspurPick({ id: "onehome:NOWTEST~1004", address: WEXMOOR, price: 1 })];
    const before = JSON.stringify({ results, leftOut, picks });
    const merged = merge({ results, leftOut, picks });
    expect(JSON.stringify({ results, leftOut, picks })).toBe(before);
    expect(merged.results).not.toBe(results);
    // The flagged copy is a new object; the input result is untouched.
    expect(results[0]).not.toHaveProperty("realtorPick");
  });

  it("returns the results unchanged (as a copy) with no picks at all", () => {
    const results = [larkspurResult()];
    const merged = merge({ results, picks: [] });
    expect(merged).toEqual({ results, matched: 0, added: 0, dropped: 0, outOfArea: 0, heldBack: 0, restored: [] });
    expect(merged.results).not.toBe(results);
  });

  it("puts everything together: one matched, one restored, one added, one dropped, one out of area", () => {
    const merged = merge({
      results: [larkspurResult()],
      leftOut: [{ row: bellwetherRow(), reason: "outsideBudget" }],
      picks: [
        larkspurPick(),
        bellwetherPick(),
        rowOf({ id: "onehome:NOWTEST~1005", source: "onehome", address: WEXMOOR, location: north(3), price: 150_000, realtorPick: { list: "List A", mlsNumber: "T5000005" } }),
        rowOf({ id: "onehome:NOWTEST~1006", source: "onehome", address: { ...WEXMOOR, line: "90 Wexmoor Ct" }, location: null, realtorPick: { list: "List A", mlsNumber: "T5000006" } }),
        rowOf({ id: "onehome:NOWTEST~1007", source: "onehome", address: { ...WEXMOOR, line: "92 Wexmoor Ct" }, location: north(80), realtorPick: { list: "List A", mlsNumber: "T5000007" } }),
      ],
    });
    expect(merged).toMatchObject({ matched: 1, added: 2, dropped: 1, outOfArea: 1, restored: ["outsideBudget"] });
    expect(merged.results.map((r) => r.id).sort()).toEqual(["onehome:NOWTEST~1005", "realtor:100", "realtor:200"]);
    expect(merged.results.every((r) => r.realtorPick)).toBe(true);
  });
});
