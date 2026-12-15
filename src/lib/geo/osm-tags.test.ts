import { describe, expect, it } from "vitest";
import { classifyOsmWay, normalizeRef, railDetail } from "./osm-tags";

describe("classifyOsmWay", () => {
  it("maps major road classes and counts *_link ramps as their class", () => {
    expect(classifyOsmWay({ highway: "motorway", ref: "I 90", name: "Interstate 90" }, "1")).toEqual({
      kind: "motorway",
      name: "Interstate 90",
      ref: "I 90",
      detail: null,
      osmId: "1",
    });
    expect(classifyOsmWay({ highway: "trunk_link" }, null)).toMatchObject({ kind: "trunk", detail: "ramp / link road" });
    expect(classifyOsmWay({ highway: "primary", ref: "US 20;OH 2" }, null)?.ref).toBe("US 20; OH 2");
    expect(classifyOsmWay({ highway: "secondary" }, null)?.kind).toBe("secondary");
  });

  it("ignores minor roads and non-road ways", () => {
    for (const highway of ["tertiary", "residential", "service", "construction", "motorway_junction"]) {
      expect(classifyOsmWay({ highway }, null)).toBeNull();
    }
    expect(classifyOsmWay({ building: "yes" }, null)).toBeNull();
  });

  it("keeps in-service heavy and light rail, drops lifecycle and out-of-scope rail", () => {
    expect(classifyOsmWay({ railway: "rail", usage: "main", operator: "CSX Transportation" }, "9")).toMatchObject({
      kind: "rail",
      detail: "main line, CSX Transportation",
    });
    expect(classifyOsmWay({ railway: "light_rail" }, null)?.detail).toBe("light rail");
    for (const railway of ["abandoned", "disused", "razed", "proposed", "construction", "tram", "subway"]) {
      expect(classifyOsmWay({ railway }, null)).toBeNull();
    }
    expect(classifyOsmWay({ railway: "rail", disused: "yes" }, null)).toBeNull();
    expect(classifyOsmWay({ railway: "rail", abandoned: "yes" }, null)).toBeNull();
  });
});

describe("railDetail", () => {
  it("describes spurs, sidings and yards, with the operator when known", () => {
    expect(railDetail({ railway: "rail", service: "spur", usage: "industrial" })).toBe("industrial spur");
    expect(railDetail({ railway: "rail", service: "yard", operator: "Norfolk Southern Railway" })).toBe(
      "yard, Norfolk Southern Railway",
    );
    expect(railDetail({ railway: "rail", service: "siding" })).toBe("siding");
    expect(railDetail({ railway: "rail", usage: "branch" })).toBe("branch line");
    expect(railDetail({ railway: "rail", usage: "tourism" })).toBe("heritage/tourist line");
    expect(railDetail({ railway: "rail" })).toBeNull();
  });
});

describe("normalizeRef", () => {
  it("normalizes separators and whitespace and drops duplicates", () => {
    expect(normalizeRef("I 90;OH 2")).toBe("I 90; OH 2");
    expect(normalizeRef(" US  20 ; US 20 ")).toBe("US 20");
    expect(normalizeRef("")).toBeNull();
    expect(normalizeRef(undefined)).toBeNull();
  });
});
