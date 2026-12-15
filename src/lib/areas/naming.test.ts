import { describe, expect, it } from "vitest";
import { countyDisplayName, descriptorFor, displayName, postalCityArea, slugify, STATE_FIPS } from "./naming";

describe("naming helpers", () => {
  it("slugifies to stable lowercase ASCII", () => {
    expect(slugify("Fairport Harbor village")).toBe("fairport-harbor-village");
    expect(slugify("St. Clair  Shores")).toBe("st-clair-shores");
    expect(slugify("Española")).toBe("espanola");
    expect(slugify("  Mentor-on-the-Lake ")).toBe("mentor-on-the-lake");
  });

  it("maps LSADC codes and NAME suffixes to descriptors", () => {
    expect(descriptorFor("25", "Painesville city")).toMatchObject({ kind: "city" });
    expect(descriptorFor(null, "Kirtland Hills village")).toMatchObject({ kind: "village" });
    expect(descriptorFor("44", null)).toMatchObject({ kind: "township" });
    expect(descriptorFor("57", "Some CDP")).toMatchObject({ type: "statistical" });
    expect(descriptorFor("99", "Something")).toBeNull();
  });

  it("formats display names", () => {
    expect(displayName("Concord", { type: "municipal", kind: "township", word: "township" })).toBe("Concord Township");
    expect(displayName("Canton", { type: "municipal", kind: "township", word: "charter township" })).toBe("Canton Charter Township");
    expect(displayName("Willoughby", { type: "municipal", kind: "city", word: "city" })).toBe("Willoughby (city)");
    expect(countyDisplayName("Lake County", "Lake")).toBe("Lake County");
    expect(countyDisplayName(null, "Geauga")).toBe("Geauga County");
  });

  it("builds the postal-city fallback", () => {
    expect(postalCityArea(" Painesville ", "oh", null)).toEqual({
      key: "oh|painesville-postal",
      name: "Painesville, OH (postal city)",
      kind: "postal_city",
      county: null,
      state: "OH",
      source: "listing",
    });
  });

  it("gives the postal-city fallback a full county name whatever the listing source sent", () => {
    expect(postalCityArea("Painesville", "OH", "Lake").county).toBe("Lake County");
    expect(postalCityArea("Painesville", "OH", " Lake County ").county).toBe("Lake County");
    expect(postalCityArea("New Orleans", "LA", "Orleans Parish").county).toBe("Orleans Parish");
    expect(postalCityArea("Painesville", "OH", "  ").county).toBeNull();
  });

  it("knows Ohio's FIPS code", () => {
    expect(STATE_FIPS["39"]).toBe("OH");
    expect(Object.keys(STATE_FIPS)).toHaveLength(56);
  });
});
