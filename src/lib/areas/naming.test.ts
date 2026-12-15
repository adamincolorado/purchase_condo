import { describe, expect, it } from "vitest";
import { cleanPlaceName, countyDisplayName, descriptorFor, displayName, postalCityArea, slugify, STATE_FIPS } from "./naming";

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

describe("cleanPlaceName", () => {
  it.each(["St. Clair Shores", "O'Fallon", "Winston-Salem", "Española", "Coeur d’Alene", "29 Palms", "Mentor-on-the-Lake"])("leaves %j alone", (name) => {
    expect(cleanPlaceName(name)).toBe(name);
  });

  it("drops markup, quotes, brackets and control characters, and collapses the gaps", () => {
    expect(cleanPlaceName('  Paines<b>ville</b>\n"city" {x} [y] (z) | \\ / ; : = `\u0000\u001b ')).toBe("Paines b ville b city x y z");
    expect(cleanPlaceName("Mentor\r\n\tOH")).toBe("Mentor OH");
  });

  it("normalizes look-alike characters to their plain form", () => {
    expect(cleanPlaceName("Ｍｅｎｔｏｒ")).toBe("Mentor");
    expect(cleanPlaceName("Mentor\u00a0Heights")).toBe("Mentor Heights");
  });

  it("bounds the length and leaves no trailing space at the cut", () => {
    expect(cleanPlaceName("x".repeat(200))).toHaveLength(60);
    expect(cleanPlaceName(`${"a".repeat(59)} bcd`)).toBe("a".repeat(59));
    expect(cleanPlaceName("abcdef", 3)).toBe("abc");
  });

  it("returns an empty string when nothing usable is left", () => {
    expect(cleanPlaceName("")).toBe("");
    expect(cleanPlaceName(' <> "" \n')).toBe("");
  });
});

describe("postalCityArea: text from a listings source", () => {
  it("keeps the name on one line, free of markup, and bounded", () => {
    const area = postalCityArea(`Painesville\n<script>alert(1)</script> ${"very ".repeat(40)}long`, "OH", "Lake\n<i>County</i>");
    expect(area.name).not.toMatch(/[\n<>]/);
    expect(area.name.length).toBeLessThanOrEqual("x".repeat(60).length + ", OH (postal city)".length);
    expect(area.name.endsWith(", OH (postal city)")).toBe(true);
    expect(area.key).toMatch(/^oh\|[a-z0-9-]+-postal$/);
    expect(area.county).not.toMatch(/[\n<>]/);
    expect(area.county).toMatch(/^Lake /);
  });

  it("reduces the state to letters, upper-cased and bounded", () => {
    expect(postalCityArea("Mentor", " o<h>1 ", null)).toMatchObject({ state: "OH", key: "oh|mentor-postal", name: "Mentor, OH (postal city)" });
    expect(postalCityArea("Mentor", "new\nyork", null).state).toBe("NEWYORK");
    expect(postalCityArea("Mentor", "x".repeat(80), null).state).toHaveLength(20);
  });

  it("still produces a usable key and name when the city or state is missing", () => {
    expect(postalCityArea("", "OH", null)).toMatchObject({ key: "oh|unknown-postal", name: "Unknown city, OH (postal city)" });
    expect(postalCityArea("<>", "", null)).toMatchObject({ key: "us|unknown-postal", name: "Unknown city (postal city)", state: "" });
    expect(postalCityArea("Mentor", "12", null)).toMatchObject({ key: "us|mentor-postal", name: "Mentor (postal city)", state: "" });
  });

  it("gives two spellings of one city the same key", () => {
    expect(postalCityArea("PAINESVILLE", "oh", null).key).toBe(postalCityArea(" Painesville ", "OH", "Lake").key);
  });
});
