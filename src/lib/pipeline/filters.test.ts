import { describe, expect, it } from "vitest";
import {
  makeAreaRef,
  makeAssessment,
  makeFeature,
  makeFilterSettings,
  makeGeo,
  makeListingArea,
  makeSearchListing,
} from "../testing/factories";
import type { ListingArea, ListingGeo, SafetyAssessment, SafetyOverride, SearchListing } from "../types";
import {
  areasInUse,
  describeReason,
  evaluateAll,
  evaluateListing,
  featureLabel,
  nearestBlockingRoad,
  type FilterInputs,
} from "./filters";

const AREA_KEY = "oh|lake|painesville-city";

function inputs(over: {
  listings?: SearchListing[];
  areas?: Record<string, ListingArea | undefined>;
  safety?: Record<string, SafetyAssessment | undefined>;
  overrides?: Record<string, SafetyOverride | undefined>;
  geo?: Record<string, ListingGeo | undefined>;
  settings?: Partial<ReturnType<typeof makeFilterSettings>>;
}): FilterInputs {
  return {
    listings: over.listings ?? [],
    areas: over.areas ?? {},
    safety: over.safety ?? {},
    overrides: over.overrides ?? {},
    geo: over.geo ?? {},
    settings: makeFilterSettings(over.settings),
  };
}

/** Everything resolved and clean for listing `sample:1`. */
function clean(over: Parameters<typeof inputs>[0] = {}): FilterInputs {
  const item = makeSearchListing();
  return inputs({
    listings: [item],
    areas: { "sample:1": makeListingArea() },
    safety: { [AREA_KEY]: makeAssessment({ score: 80, grade: "A" }) },
    geo: { "sample:1": makeGeo() },
    ...over,
  });
}

const evalOne = (i: FilterInputs) => evaluateListing(i.listings[0], i);

describe("evaluateListing: safety", () => {
  it("is pending on both area and safety when the area is not resolved", () => {
    const outcome = evalOne(clean({ areas: {} }));
    expect(outcome.pending).toEqual(["area", "safety"]);
    expect(outcome.excluded).toBe(false);
  });

  it("is pending on safety when the area is known but unassessed", () => {
    const outcome = evalOne(clean({ safety: {} }));
    expect(outcome.pending).toEqual(["safety"]);
  });

  it("excludes on a manual block even with no assessment", () => {
    const outcome = evalOne(clean({ safety: {}, overrides: { [AREA_KEY]: "block" } }));
    expect(outcome.excluded).toBe(true);
    expect(outcome.pending).toEqual([]);
    expect(outcome.reasons).toEqual([
      { stage: "safety", areaKey: AREA_KEY, areaName: "Painesville (city)", score: null, grade: null, manual: true },
    ]);
  });

  it("a manual block carries the score and grade when an assessment exists, even a passing one", () => {
    const outcome = evalOne(clean({ overrides: { [AREA_KEY]: "block" } }));
    expect(outcome.reasons[0]).toMatchObject({ stage: "safety", manual: true, score: 80, grade: "A" });
  });

  it("a manual allow overrides a failing score and needs no assessment", () => {
    const failing = clean({
      safety: { [AREA_KEY]: makeAssessment({ score: 10, grade: "F" }) },
      overrides: { [AREA_KEY]: "allow" },
    });
    expect(evalOne(failing).excluded).toBe(false);
    expect(evalOne(clean({ safety: {}, overrides: { [AREA_KEY]: "allow" } })).pending).toEqual([]);
  });

  it("warns and does not filter when the score is null", () => {
    const outcome = evalOne(clean({ safety: { [AREA_KEY]: makeAssessment({ score: null, grade: null }) } }));
    expect(outcome.excluded).toBe(false);
    expect(outcome.pending).toEqual([]);
    expect(outcome.warnings).toEqual(["Safety could not be assessed for Painesville (city); not filtered on safety."]);
  });

  it("excludes below the threshold", () => {
    const outcome = evalOne(
      clean({ safety: { [AREA_KEY]: makeAssessment({ score: 49, grade: "D" }) }, settings: { minSafetyScore: 50 } }),
    );
    expect(outcome.reasons).toEqual([
      { stage: "safety", areaKey: AREA_KEY, areaName: "Painesville (city)", score: 49, grade: "D", manual: false },
    ]);
  });

  it("keeps a listing scoring exactly at the threshold", () => {
    const outcome = evalOne(
      clean({ safety: { [AREA_KEY]: makeAssessment({ score: 50 }) }, settings: { minSafetyScore: 50 } }),
    );
    expect(outcome.excluded).toBe(false);
  });

  it("keeps a listing above the threshold", () => {
    expect(evalOne(clean({ settings: { minSafetyScore: 79 } })).excluded).toBe(false);
  });

  it("treats a score of 0 as a real score, not as missing", () => {
    const outcome = evalOne(clean({ safety: { [AREA_KEY]: makeAssessment({ score: 0, grade: "F" }) } }));
    expect(outcome.excluded).toBe(true);
    expect(outcome.warnings).toEqual([]);
  });

  it("looks the override up by area key, not by listing id", () => {
    expect(evalOne(clean({ overrides: { "sample:1": "block" } })).excluded).toBe(false);
  });
});

describe("nearestBlockingRoad", () => {
  const motorway = makeFeature({ kind: "motorway", ref: "I 90", distanceFt: 400 });
  const primary = makeFeature({ kind: "primary", ref: "US 20", distanceFt: 200 });
  const secondary = makeFeature({ kind: "secondary", ref: "SR 2", distanceFt: 100 });
  const geo = makeGeo({ roads: { motorway, primary, secondary } });

  it("returns null when no road is in range or none selected", () => {
    expect(nearestBlockingRoad(makeGeo(), makeFilterSettings())).toBeNull();
    expect(nearestBlockingRoad(geo, makeFilterSettings({ roadClasses: [] }))).toBeNull();
  });

  it("returns the closest road among the selected classes only", () => {
    expect(nearestBlockingRoad(geo, makeFilterSettings({ roadClasses: ["motorway", "primary"] }))).toBe(primary);
    expect(nearestBlockingRoad(geo, makeFilterSettings({ roadClasses: ["motorway"] }))).toBe(motorway);
    // secondary is closest overall but not selected by default
    expect(nearestBlockingRoad(geo, makeFilterSettings())).toBe(primary);
    expect(nearestBlockingRoad(geo, makeFilterSettings({ roadClasses: ["secondary", "primary"] }))).toBe(secondary);
  });

  it("ignores roads beyond the buffer", () => {
    expect(nearestBlockingRoad(geo, makeFilterSettings({ highwayBufferFt: 150, roadClasses: ["primary"] }))).toBeNull();
  });

  it("includes a road exactly at the buffer distance", () => {
    expect(nearestBlockingRoad(geo, makeFilterSettings({ highwayBufferFt: 200, roadClasses: ["primary"] }))).toBe(primary);
    expect(nearestBlockingRoad(geo, makeFilterSettings({ highwayBufferFt: 199.9, roadClasses: ["primary"] }))).toBeNull();
  });

  it("keeps the first one on a distance tie", () => {
    const a = makeFeature({ kind: "motorway", distanceFt: 100 });
    const b = makeFeature({ kind: "trunk", distanceFt: 100 });
    const tie = makeGeo({ roads: { motorway: a, trunk: b } });
    expect(nearestBlockingRoad(tie, makeFilterSettings({ roadClasses: ["motorway", "trunk"] }))).toBe(a);
    expect(nearestBlockingRoad(tie, makeFilterSettings({ roadClasses: ["trunk", "motorway"] }))).toBe(b);
  });
});

describe("evaluateListing: highway and rail", () => {
  it("is pending on geo when proximity has not been checked", () => {
    expect(evalOne(clean({ geo: {} })).pending).toEqual(["geo"]);
  });

  it("excludes for a selected road class inside the buffer", () => {
    const road = makeFeature({ kind: "trunk", distanceFt: 450 });
    const outcome = evalOne(clean({ geo: { "sample:1": makeGeo({ roads: { trunk: road } }) } }));
    expect(outcome.reasons).toEqual([{ stage: "highway", feature: road, bufferFt: 500 }]);
  });

  it("does not exclude for an unselected road class", () => {
    const road = makeFeature({ kind: "secondary", distanceFt: 10 });
    expect(evalOne(clean({ geo: { "sample:1": makeGeo({ roads: { secondary: road } }) } })).excluded).toBe(false);
  });

  it("excludes exactly at the buffer distance but not one foot beyond", () => {
    const at = makeFeature({ kind: "motorway", distanceFt: 500 });
    const beyond = makeFeature({ kind: "motorway", distanceFt: 501 });
    expect(evalOne(clean({ geo: { "sample:1": makeGeo({ roads: { motorway: at } }) } })).excluded).toBe(true);
    expect(evalOne(clean({ geo: { "sample:1": makeGeo({ roads: { motorway: beyond } }) } })).excluded).toBe(false);
  });

  it("excludes for rail inside the buffer, exactly at it, and not beyond it", () => {
    const rail = (distanceFt: number) => makeGeo({ rail: makeFeature({ kind: "rail", ref: null, distanceFt }) });
    expect(evalOne(clean({ geo: { "sample:1": rail(1999) } })).reasons[0]).toMatchObject({ stage: "rail", bufferFt: 2000 });
    expect(evalOne(clean({ geo: { "sample:1": rail(2000) } })).excluded).toBe(true);
    expect(evalOne(clean({ geo: { "sample:1": rail(2001) } })).excluded).toBe(false);
  });

  it("a null rail never excludes", () => {
    expect(evalOne(clean({ geo: { "sample:1": makeGeo({ rail: null }) } })).excluded).toBe(false);
  });

  it("keeps every reason in pipeline order: safety, highway, rail", () => {
    const road = makeFeature({ kind: "motorway", distanceFt: 100 });
    const rail = makeFeature({ kind: "rail", ref: null, distanceFt: 100 });
    const outcome = evalOne(
      clean({
        safety: { [AREA_KEY]: makeAssessment({ score: 5, grade: "F" }) },
        geo: { "sample:1": makeGeo({ roads: { motorway: road }, rail }) },
      }),
    );
    expect(outcome.reasons.map((r) => r.stage)).toEqual(["safety", "highway", "rail"]);
    expect(outcome.excluded).toBe(true);
  });

  it("warns when a buffer is larger than the distance that was searched", () => {
    const outcome = evalOne(
      clean({ geo: { "sample:1": makeGeo({ searchRadiusFt: 1_234.4 }) }, settings: { highwayBufferFt: 500, railBufferFt: 2000 } }),
    );
    expect(outcome.warnings).toEqual(["Road and rail data was only checked out to 1,234 ft."]);
  });

  it("warns for the highway buffer too, and not when the radius equals the buffer", () => {
    const warn = (searchRadiusFt: number, highwayBufferFt: number, railBufferFt: number) =>
      evalOne(clean({ geo: { "sample:1": makeGeo({ searchRadiusFt }) }, settings: { highwayBufferFt, railBufferFt } })).warnings;
    expect(warn(1000, 1500, 100)).toHaveLength(1);
    expect(warn(2000, 1500, 2000)).toEqual([]);
    expect(warn(3300, 3000, 3000)).toEqual([]);
  });

  it("reports pending checks alongside an exclusion that is already certain", () => {
    const road = makeFeature({ kind: "motorway", distanceFt: 100 });
    const outcome = evalOne(clean({ areas: {}, geo: { "sample:1": makeGeo({ roads: { motorway: road } }) } }));
    expect(outcome.excluded).toBe(true);
    expect(outcome.pending).toEqual(["area", "safety"]);
  });

  it("returns the listing id", () => {
    expect(evalOne(clean()).listingId).toBe("sample:1");
  });

  // The coverage warning compares the widest buffer to the searched radius even when
  // no road class is selected (or the highway buffer is irrelevant), so it can warn
  // about a buffer that cannot affect the outcome.
  it("does not warn about the highway buffer when no road class is selected", () => {
    const outcome = evalOne(
      clean({
        geo: { "sample:1": makeGeo({ searchRadiusFt: 1000 }) },
        settings: { roadClasses: [], highwayBufferFt: 3000, railBufferFt: 500 },
      }),
    );
    expect(outcome.warnings).toEqual([]);
  });
});

describe("evaluateAll", () => {
  function scenario() {
    const ids = ["safe", "unsafe", "road", "rail", "pending", "pendingGeo", "both"] as const;
    const listings = ids.map((id) => makeSearchListing({ id }));
    const areaFor = (id: string, key: string) => makeListingArea({ listingId: id }, { key, name: key });
    const areas: Record<string, ListingArea> = {
      safe: areaFor("safe", "good"),
      unsafe: areaFor("unsafe", "bad"),
      road: areaFor("road", "good"),
      rail: areaFor("rail", "good"),
      pendingGeo: areaFor("pendingGeo", "good"),
      both: areaFor("both", "bad"),
      // "pending" has no area yet
    };
    const safety = {
      good: makeAssessment({ areaKey: "good", score: 90 }),
      bad: makeAssessment({ areaKey: "bad", score: 10 }),
    };
    const geo = {
      safe: makeGeo({ listingId: "safe" }),
      unsafe: makeGeo({ listingId: "unsafe" }),
      road: makeGeo({ listingId: "road", roads: { motorway: makeFeature({ distanceFt: 100 }) } }),
      rail: makeGeo({ listingId: "rail", rail: makeFeature({ kind: "rail", ref: null, distanceFt: 100 }) }),
      pending: makeGeo({ listingId: "pending" }),
      // "pendingGeo" has none
      both: makeGeo({
        listingId: "both",
        roads: { motorway: makeFeature({ distanceFt: 100 }) },
        rail: makeFeature({ kind: "rail", ref: null, distanceFt: 100 }),
      }),
    };
    return inputs({ listings, areas, safety, geo });
  }

  it("attributes each removal to the first failing stage", () => {
    const { funnel, outcomes } = evaluateAll(scenario());
    expect(funnel).toEqual({
      found: 7,
      removedBySafety: 2, // unsafe + both (also fails road and rail, counted once)
      removedByHighway: 1,
      removedByRail: 1,
      eligible: 1,
      pending: 2,
    });
    expect(outcomes.both.reasons.map((r) => r.stage)).toEqual(["safety", "highway", "rail"]);
    expect(Object.keys(outcomes)).toHaveLength(7);
  });

  it("found = removed + eligible + pending", () => {
    const { funnel } = evaluateAll(scenario());
    expect(funnel.found).toBe(
      funnel.removedBySafety + funnel.removedByHighway + funnel.removedByRail + funnel.eligible + funnel.pending,
    );
  });

  it("with nothing resolved, everything is pending", () => {
    const base = scenario();
    const { funnel } = evaluateAll({ ...base, areas: {}, safety: {}, geo: {} });
    expect(funnel).toEqual({ found: 7, removedBySafety: 0, removedByHighway: 0, removedByRail: 0, eligible: 0, pending: 7 });
  });

  it("handles no listings", () => {
    expect(evaluateAll(inputs({})).funnel).toEqual({
      found: 0,
      removedBySafety: 0,
      removedByHighway: 0,
      removedByRail: 0,
      eligible: 0,
      pending: 0,
    });
  });

  it("a removed listing with pending checks counts as removed, not pending", () => {
    const base = scenario();
    const { funnel } = evaluateAll({ ...base, listings: base.listings.filter((l) => l.listing.id === "road"), areas: {} });
    expect(funnel).toMatchObject({ found: 1, removedByHighway: 1, pending: 0 });
  });

  it("re-filtering with a looser setting moves listings back to eligible", () => {
    const base = scenario();
    const loose = evaluateAll({ ...base, settings: makeFilterSettings({ minSafetyScore: 0, highwayBufferFt: 0, railBufferFt: 0 }) });
    expect(loose.funnel.removedBySafety + loose.funnel.removedByHighway + loose.funnel.removedByRail).toBe(0);
  });
});

describe("areasInUse", () => {
  it("returns an empty list for no listings or no resolved areas", () => {
    expect(areasInUse([], {})).toEqual([]);
    expect(areasInUse([makeSearchListing()], {})).toEqual([]);
  });

  it("groups by area key, counts, and sorts by count then name", () => {
    const listings = ["a", "b", "c", "d", "e", "f"].map((id) => makeSearchListing({ id }));
    const mk = (id: string, key: string, name: string) => makeListingArea({ listingId: id }, { key, name });
    const areas = {
      a: mk("a", "k-zed", "Zed"),
      b: mk("b", "k-alpha", "Alpha"),
      c: mk("c", "k-big", "Big"),
      d: mk("d", "k-big", "Big"),
      e: mk("e", "k-big", "Big"),
      // f unresolved
    };
    const result = areasInUse(listings, areas);
    expect(result.map((r) => [r.area.area.name, r.listingCount])).toEqual([
      ["Big", 3],
      ["Alpha", 1],
      ["Zed", 1],
    ]);
  });

  it("keeps the first listing's area object per key", () => {
    const listings = [makeSearchListing({ id: "a" }), makeSearchListing({ id: "b" })];
    const first = makeListingArea({ listingId: "a" });
    const second = makeListingArea({ listingId: "b" });
    expect(areasInUse(listings, { a: first, b: second })[0].area).toBe(first);
  });
});

describe("featureLabel", () => {
  it("combines name and ref for roads", () => {
    expect(featureLabel(makeFeature({ name: "Mentor Avenue", ref: "US 20" }))).toBe("Mentor Avenue (US 20)");
  });
  it("falls back to ref, then name, then a generic label", () => {
    expect(featureLabel(makeFeature({ name: null, ref: "I 90" }))).toBe("I 90");
    expect(featureLabel(makeFeature({ name: "Lake Road", ref: null }))).toBe("Lake Road");
    expect(featureLabel(makeFeature({ kind: "trunk", name: null, ref: null }))).toBe("an unnamed trunk road");
  });
  it("labels rail lines with name and detail", () => {
    expect(featureLabel(makeFeature({ kind: "rail", name: "Lakeshore Line", ref: null, detail: "main line" }))).toBe(
      "Lakeshore Line (main line)",
    );
    expect(featureLabel(makeFeature({ kind: "rail", name: "Lakeshore Line", detail: null }))).toBe("Lakeshore Line");
    expect(featureLabel(makeFeature({ kind: "rail", name: null, detail: null }))).toBe("a rail line");
    expect(featureLabel(makeFeature({ kind: "rail", name: null, detail: "freight" }))).toBe("a rail line (freight)");
  });
});

describe("describeReason", () => {
  it("describes a manual block", () => {
    expect(
      describeReason({ stage: "safety", areaKey: "k", areaName: "Madison", score: null, grade: null, manual: true }),
    ).toBe("Madison is on your blocked-areas list.");
  });
  it("describes a low score with and without a grade", () => {
    expect(
      describeReason({ stage: "safety", areaKey: "k", areaName: "Madison", score: 42, grade: "D", manual: false }),
    ).toBe("Madison has a safety score of 42 (grade D), below your minimum.");
    expect(
      describeReason({ stage: "safety", areaKey: "k", areaName: "Madison", score: 42, grade: null, manual: false }),
    ).toBe("Madison has a safety score of 42, below your minimum.");
    expect(
      describeReason({ stage: "safety", areaKey: "k", areaName: "Madison", score: null, grade: null, manual: false }),
    ).toBe("Madison has a safety score of ?, below your minimum.");
  });
  it("shows a score of 0 rather than a placeholder", () => {
    expect(
      describeReason({ stage: "safety", areaKey: "k", areaName: "X", score: 0, grade: "F", manual: false }),
    ).toBe("X has a safety score of 0 (grade F), below your minimum.");
  });
  it("describes highway and rail proximity with rounded, grouped feet", () => {
    const road = makeFeature({ name: "Mentor Avenue", ref: "US 20", distanceFt: 1234.6 });
    expect(describeReason({ stage: "highway", feature: road, bufferFt: 1500 })).toBe(
      "1,235 ft from Mentor Avenue (US 20) - inside the 1,500 ft highway buffer.",
    );
    const rail = makeFeature({ kind: "rail", name: null, ref: null, detail: null, distanceFt: 80 });
    expect(describeReason({ stage: "rail", feature: rail, bufferFt: 2000 })).toBe(
      "80 ft from a rail line - inside the 2,000 ft rail buffer.",
    );
  });
});

describe("factories", () => {
  it("makeAssessment derives areaKey from a custom area", () => {
    const area = makeAreaRef({ key: "x|y|z", name: "Z" });
    expect(makeAssessment({ area }).areaKey).toBe("x|y|z");
  });
});
