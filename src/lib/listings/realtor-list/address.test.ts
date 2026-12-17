import { describe, expect, it } from "vitest";
import type { LatLng } from "../../types";
import { addressKey, findSameProperty, sameProperty } from "./address";
import type { MatchSubject } from "./types";

// Fictional addresses and coordinates only.
const BASE: LatLng = { lat: 41.7, lng: -81.2 };
const METERS_PER_DEGREE_LAT = 111_195;

/** A point `meters` north of BASE. */
function north(meters: number): LatLng {
  return { lat: BASE.lat + meters / METERS_PER_DEGREE_LAT, lng: BASE.lng };
}

interface SubjectInput {
  line: string;
  unit?: string | null;
  zip?: string;
  location?: LatLng | null;
  price?: number;
  sqft?: number | null;
}

function subject({
  line,
  unit = null,
  zip = "44077",
  location = BASE,
  price = 250_000,
  sqft = 1100,
}: SubjectInput): MatchSubject {
  return { address: { line, unit, zip }, location, price, sqft };
}

/** Checks both directions, so every assertion also proves symmetry. */
function expectSame(a: MatchSubject, b: MatchSubject, expected: boolean) {
  expect(sameProperty(a, b)).toBe(expected);
  expect(sameProperty(b, a)).toBe(expected);
}

describe("addressKey", () => {
  it.each<[string, string, string | null, string, ReturnType<typeof addressKey>]>([
    [
      "full MLS spelling",
      "7551 North Example Avenue",
      null,
      "44077",
      { number: "7551", street: ["n", "example", "ave"], unit: null, zip: "44077" },
    ],
    [
      "search row with folded unit",
      "7551 N Example Ave Apt 4B",
      null,
      "44077",
      { number: "7551", street: ["n", "example", "ave"], unit: "4B", zip: "44077" },
    ],
    ["ZIP+4", "7551 Example", null, "44077-1234", { number: "7551", street: ["example"], unit: null, zip: "44077" }],
    ["empty ZIP", "7551 Example", null, "", { number: "7551", street: ["example"], unit: null, zip: null }],
    [
      "hash unit glued to the number",
      "7551 Example Ave #12",
      null,
      "44077",
      { number: "7551", street: ["example", "ave"], unit: "12", zip: "44077" },
    ],
    [
      "periods and commas",
      "7551 Example St., Unit 12-C",
      null,
      "44077",
      { number: "7551", street: ["example", "st"], unit: "12C", zip: "44077" },
    ],
    [
      "letter suffix on the house number",
      "7551a Example Ave",
      null,
      "44077",
      { number: "7551A", street: ["example", "ave"], unit: null, zip: "44077" },
    ],
    [
      "house number range",
      "12-14 Example Ave",
      null,
      "44077",
      { number: "12-14", street: ["example", "ave"], unit: null, zip: "44077" },
    ],
    [
      "unit field wins over a disagreeing line tail",
      "7551 Example Ave Unit 12",
      "Apt 14",
      "44077",
      { number: "7551", street: ["example", "ave"], unit: "14", zip: "44077" },
    ],
    [
      "bare trailing token is not a unit",
      "7551 Example Ave 12",
      null,
      "44077",
      { number: "7551", street: ["example", "ave", "12"], unit: null, zip: "44077" },
    ],
    [
      "designator word as the first street word is the street name",
      "7551 No Name Rd",
      null,
      "44077",
      { number: "7551", street: ["no", "name", "rd"], unit: null, zip: "44077" },
    ],
    [
      "building and unit keep a break between the two numbers",
      "7551 Example Ave Bldg 3 Unit 12",
      null,
      "44077",
      { number: "7551", street: ["example", "ave"], unit: "3-12", zip: "44077" },
    ],
    [
      "Saint and St. at the start of a street name",
      "7551 Saint Example Blvd",
      null,
      "44077",
      { number: "7551", street: ["st", "example", "blvd"], unit: null, zip: "44077" },
    ],
    ["hidden address", "Address not disclosed", null, "44077", { number: null, street: [], unit: null, zip: "44077" }],
    ["empty line", "", null, "", { number: null, street: [], unit: null, zip: null }],
    ["no house number", "Example Ave", null, "44077", { number: null, street: [], unit: null, zip: "44077" }],
    [
      "floor is a unit designator",
      "5 Example Blvd Floor 3",
      null,
      "44077",
      { number: "5", street: ["example", "blvd"], unit: "3", zip: "44077" },
    ],
    [
      "Lot followed by a street word stays in the street",
      "10 Parking Lot Rd",
      null,
      "44077",
      { number: "10", street: ["parking", "lot", "rd"], unit: null, zip: "44077" },
    ],
    [
      "Lot followed by a number is a unit",
      "22 Example Rd Lot 14",
      null,
      "44077",
      { number: "22", street: ["example", "rd"], unit: "14", zip: "44077" },
    ],
    [
      "No followed by a number is a unit",
      "22 Example Rd No 7",
      null,
      "44077",
      { number: "22", street: ["example", "rd"], unit: "7", zip: "44077" },
    ],
    [
      "No as the first street word, with a real unit later",
      "9 No Name Rd Unit 3",
      null,
      "44077",
      { number: "9", street: ["no", "name", "rd"], unit: "3", zip: "44077" },
    ],
    [
      "Space as the first street word, with a real unit later",
      "12 Space Center Blvd Apt 2",
      null,
      "44077",
      { number: "12", street: ["space", "center", "blvd"], unit: "2", zip: "44077" },
    ],
    [
      "Fl as the first street word is the street name",
      "12 Fl Rd",
      null,
      "44077",
      { number: "12", street: ["fl", "rd"], unit: null, zip: "44077" },
    ],
    [
      "Space followed by a single letter is a unit",
      "22 Example Rd Space B",
      null,
      "44077",
      { number: "22", street: ["example", "rd"], unit: "B", zip: "44077" },
    ],
  ])("%s", (_label, line, unit, zip, expected) => {
    expect(addressKey({ line, unit, zip })).toEqual(expected);
  });

  it.each<[string | null, string | null]>([
    ["12", "12"],
    ["#12", "12"],
    ["Unit 12", "12"],
    ["Apt 4B", "4B"],
    ["4-B", "4B"],
    ["E9", "E9"],
    ["12-C", "12C"],
    ["Ste. 200", "200"],
    ["Bldg 3 Unit 12", "3-12"],
    ["3-12", "3-12"],
    ["312", "312"],
    ["Unit 4-B", "4B"],
    ["#4B", "4B"],
    ["Unit A-12", "A12"],
    ["Unit 0502", "502"],
    ["Unit 05B", "5B"],
    ["0", "0"],
    ["00", "0"],
    ["Unit 120", "120"],
    ["Floor 3", "3"],
    ["Fl 3", "3"],
    ["U410", "U410"],
    ["unit #12", "12"],
    ["N/A", null],
    ["", null],
    ["  ", null],
    ["Unit", null],
    [null, null],
  ])("unit field %j normalizes to %j", (unit, expected) => {
    expect(addressKey({ line: "7551 Example Ave", unit, zip: "44077" }).unit).toBe(expected);
  });

  it("maps every directional and street type to its short form", () => {
    const key = addressKey({
      line: "1 Northeast Northwest Southeast Southwest East West Street Avenue Road Drive Lane Court Boulevard Place Circle Trail Parkway Terrace Highway Square Way Cove Crossing Point Ridge Run Path Commons Heights Landing Loop Pike Plaza Alley Extension Av",
      unit: null,
      zip: "44077",
    });
    expect(key.street).toEqual([
      "ne", "nw", "se", "sw", "e", "w", "st", "ave", "rd", "dr", "ln", "ct", "blvd", "pl", "cir", "trl", "pkwy", "ter",
      "hwy", "sq", "way", "cv", "xing", "pt", "rdg", "run", "path", "cmns", "hts", "lndg", "loop", "pike", "plz", "aly",
      "ext", "ave",
    ]);
  });
});

describe("sameProperty: observed search-row shapes against the MLS spelling", () => {
  // [search line, MLS line, MLS unit]; search rows always carry the unit in the line.
  it.each<[string, string, string | null]>([
    ["7551 Larkspur Dr", "7551 Larkspur Drive", null],
    ["7551 Larkspur Ln", "7551 Larkspur Lane", null],
    ["7551 Larkspur Dr Unit 12", "7551 Larkspur Dr", "12"],
    ["7551 Larkspur Ct", "7551 Larkspur Court", null],
    ["7551 Larkspur Dr Apt B", "7551 Larkspur Drive", "Apt B"],
    ["7551 Harbor Glen Ln", "7551 Harbor Glen Lane", null],
    ["7551 Larkspur Way", "7551 Larkspur Way", null],
    ["7551 Harbor Glen Dr Unit 12", "7551 Harbor Glen Drive", "#12"],
    ["7551 Larkspur Ave Apt B2", "7551 Larkspur Avenue", "B2"],
    ["7551 Larkspur Ct Apt C", "7551 Larkspur Ct", "Unit C"],
    ["7551 Larkspur Ave Apt 4", "7551 Larkspur Av", "4"],
    ["7551 S Larkspur Pl", "7551 South Larkspur Place", null],
    ["7551 Larkspur Blvd Unit 12-14", "7551 Larkspur Boulevard", "12-14"],
    ["7551 Larkspur Cir", "7551 Larkspur Circle", null],
    ["7551 Harbor Glen Unit 3", "7551 Harbor Glen", "Unit 3"],
    ["7551 N Larkspur Pl", "7551 North Larkspur Pl", null],
    ["7551 Harbor Glen Rd Apt E9", "7551 Harbor Glen Road", "E9"],
    ["7551 W Larkspur Dr Unit 12", "7551 West Larkspur Drive", "12"],
    ["7551 Larkspur Ln Unit 4b", "7551 Larkspur Lane", "4-B"],
    ["7551 S Larkspur Trl Apt D", "7551 S Larkspur Trail", "Apt D"],
    ["7551 Harbor Glen", "7551 Harbor Glen", null],
    // Agents sometimes type the unit into the street fields.
    ["7551 Larkspur Ave Unit 12", "7551 Larkspur Ave Unit 12", null],
    ["7551 Larkspur Ave Unit 12", "7551 Larkspur Ave #12", null],
  ])("%j matches MLS %j unit %j", (searchLine, mlsLine, mlsUnit) => {
    const search = subject({ line: searchLine, zip: "44077", location: north(0) });
    const mls = subject({ line: mlsLine, unit: mlsUnit, zip: "44077-1234", location: north(8) });
    expectSame(search, mls, true);
    // Text alone must also be enough when the MLS hides its coordinates.
    expectSame(search, { ...mls, location: null }, true);
  });
});

describe("sameProperty: near misses that must not match", () => {
  it.each<[string, SubjectInput, SubjectInput]>([
    [
      "neighboring units in one building, same coordinates and price",
      { line: "7551 Larkspur Ave Unit 1" },
      { line: "7551 Larkspur Ave", unit: "2" },
    ],
    ["7551 vs 7553", { line: "7551 Larkspur Ave" }, { line: "7553 Larkspur Ave" }],
    [
      "same address text 10 km apart",
      { line: "7551 Larkspur Ave", location: north(0) },
      { line: "7551 Larkspur Ave", location: north(10_000) },
    ],
    ["unit 1 vs 11", { line: "7551 Larkspur Ave Unit 1" }, { line: "7551 Larkspur Ave", unit: "11" }],
    ["unit 12 vs 12A", { line: "7551 Larkspur Ave Unit 12" }, { line: "7551 Larkspur Ave", unit: "12A" }],
    ["Bldg 3 Unit 12 vs Unit 12", { line: "7551 Larkspur Ave Bldg 3 Unit 12" }, { line: "7551 Larkspur Ave", unit: "12" }],
    [
      "North vs South of the same street, close together",
      { line: "100 N Larkspur St", location: north(0) },
      { line: "100 South Larkspur Street", location: north(20) },
    ],
    [
      "Avenue vs Court of the same name, close together",
      { line: "7551 Larkspur Ave", location: north(0) },
      { line: "7551 Larkspur Ct", location: north(10) },
    ],
    [
      "unrelated street names at one spot",
      { line: "7551 Larkspur Ave", location: north(0) },
      { line: "7551 Harbor Glen Ave", location: north(10) },
    ],
    [
      "same text, different ZIPs, no coordinates",
      { line: "7551 Larkspur Ave", zip: "44077", location: null },
      { line: "7551 Larkspur Ave", zip: "44060", location: null },
    ],
  ])("%s", (_label, a, b) => {
    expectSame(subject(a), subject(b), false);
  });
});

describe("sameProperty: house numbers", () => {
  it("requires equal numbers, compared case-insensitively", () => {
    expectSame(subject({ line: "7551a Larkspur Ave" }), subject({ line: "7551A Larkspur Avenue" }), true);
    expectSame(subject({ line: "7551A Larkspur Ave" }), subject({ line: "7551 Larkspur Ave" }), false);
  });
});

describe("sameProperty: one unit present, one absent", () => {
  const withUnit = (overrides: Partial<SubjectInput> = {}) =>
    subject({ line: "7551 Larkspur Ave Unit 12", ...overrides });
  const without = (overrides: Partial<SubjectInput> = {}) => subject({ line: "7551 Larkspur Ave", ...overrides });

  it.each<[string, Partial<SubjectInput>, Partial<SubjectInput>, boolean]>([
    ["equal price, 50 m apart", { location: north(0) }, { location: north(50) }, true],
    ["equal price, 100 m apart", { location: north(0) }, { location: north(100) }, false],
    ["different price, same spot", { price: 250_000 }, { price: 249_900 }, false],
    ["equal price, coordinates on one side only", { location: null }, {}, true],
    ["equal price, no coordinates", { location: null }, { location: null }, true],
    ["different price, no coordinates", { location: null, price: 1 }, { location: null }, false],
  ])("%s", (_label, a, b, expected) => {
    expectSame(withUnit(a), without(b), expected);
  });

  it("the bare trailing token case: unit on one side only, equal price, close", () => {
    // "7551 Larkspur Ave 12" has no designator, so no unit is invented; it can only match through
    // the one-sided unit rule plus the 40 m spelling-variant rule.
    expectSame(withUnit({ location: north(0) }), subject({ line: "7551 Larkspur Ave 12", location: north(20) }), true);
    expectSame(withUnit({ location: north(0) }), subject({ line: "7551 Larkspur Ave 12", location: north(60) }), false);
    expectSame(withUnit({ location: north(0) }), subject({ line: "7551 Larkspur Ave 12", location: null }), false);
  });
});

describe("sameProperty: ZIP", () => {
  it.each<[string, SubjectInput, SubjectInput, boolean]>([
    ["ZIP+4 against 5 digits", { line: "7551 Larkspur Ave", zip: "44077-1234" }, { line: "7551 Larkspur Ave" }, true],
    ["unknown ZIP on one side", { line: "7551 Larkspur Ave", zip: "" }, { line: "7551 Larkspur Ave" }, true],
    [
      "different ZIPs within 100 m",
      { line: "7551 Larkspur Ave", zip: "44060", location: north(0) },
      { line: "7551 Larkspur Ave", zip: "44077", location: north(60) },
      true,
    ],
    [
      "different ZIPs 150 m apart",
      { line: "7551 Larkspur Ave", zip: "44060", location: north(0) },
      { line: "7551 Larkspur Ave", zip: "44077", location: north(150) },
      false,
    ],
    [
      "different ZIPs, coordinates on one side only",
      { line: "7551 Larkspur Ave", zip: "44060", location: null },
      { line: "7551 Larkspur Ave", zip: "44077" },
      false,
    ],
  ])("%s", (_label, a, b, expected) => {
    expectSame(subject(a), subject(b), expected);
  });
});

describe("sameProperty: equal street tokens", () => {
  it.each<[string, LatLng | null, LatLng | null, boolean]>([
    ["no coordinates", null, null, true],
    ["coordinates on one side", BASE, null, true],
    ["2 km apart (geocoder drift)", north(0), north(2000), true],
    ["4 km apart", north(0), north(4000), false],
  ])("%s", (_label, la, lb, expected) => {
    expectSame(
      subject({ line: "7551 Larkspur Ave", location: la }),
      subject({ line: "7551 Larkspur Avenue", location: lb }),
      expected,
    );
  });

  it("ignores case and punctuation noise", () => {
    expectSame(
      subject({ line: "7551 LARKSPUR AVE., UNIT #12" }),
      subject({ line: "7551 larkspur avenue", unit: "unit 12", zip: "44077-0001" }),
      true,
    );
  });

  it("treats Saint and St. at the start of a name as one word", () => {
    expectSame(
      subject({ line: "7551 St. Example Ave", location: null }),
      subject({ line: "7551 Saint Example Avenue", location: null }),
      true,
    );
    expectSame(
      subject({ line: "7551 St Example Ave", location: null }),
      subject({ line: "7551 Example Ave", location: null }),
      false,
    );
  });

  it("treats invalid (0, 0) coordinates as missing", () => {
    expectSame(
      subject({ line: "7551 Larkspur Ave", location: { lat: 0, lng: 0 } }),
      subject({ line: "7551 Larkspur Ave" }),
      true,
    );
    expectSame(
      subject({ line: "7551 Larkspur Ave", zip: "44060", location: { lat: 0, lng: 0 } }),
      subject({ line: "7551 Larkspur Ave", location: { lat: 0, lng: 0 } }),
      false,
    );
  });
});

describe("sameProperty: unequal street tokens", () => {
  it.each<[string, string, string, number | null, boolean]>([
    ["missing type, 100 m", "7551 Example", "7551 Example Ave", 100, true],
    ["missing type, 200 m", "7551 Example", "7551 Example Ave", 200, false],
    ["missing type, no coordinates", "7551 Example", "7551 Example Ave", null, false],
    ["missing directional, 100 m", "7551 N Main St", "7551 Main St", 100, true],
    ["missing directional and type, 100 m", "7551 North Example Avenue", "7551 Example", 100, true],
    ["directional before vs after the name, 100 m", "7551 N Example Ave", "7551 Example Ave N", 100, true],
    ["conflicting directionals, 10 m", "7551 N Example Ave", "7551 S Example Ave", 10, false],
    ["conflicting types, 10 m", "7551 Example Ave", "7551 Example Ct", 10, false],
    ["Mc Kinley vs McKinley, 20 m", "7551 Mc Kinley Ave", "7551 McKinley Ave", 20, true],
    ["Mc Kinley vs McKinley, 60 m", "7551 Mc Kinley Ave", "7551 McKinley Ave", 60, false],
    ["State Route 84 vs SR 84, 20 m", "7551 State Route 84", "7551 SR 84", 20, true],
    ["Fifth vs 5th, 20 m", "7551 Fifth Ave", "7551 5th Ave", 20, true],
    ["Second vs 2nd, 20 m", "7551 Second St", "7551 2nd Street", 20, true],
    ["unrelated names at a corner, 10 m", "7551 Larkspur Ave", "7551 Harbor Glen Ave", 10, false],
    ["Fifth vs 5th, no coordinates", "7551 Fifth Ave", "7551 5th Ave", null, false],
  ])("%s", (_label, lineA, lineB, meters, expected) => {
    expectSame(
      subject({ line: lineA, location: north(0) }),
      subject({ line: lineB, location: meters === null ? null : north(meters) }),
      expected,
    );
  });
});

describe("sameProperty: hidden addresses", () => {
  const shown = (overrides: Partial<SubjectInput> = {}) =>
    subject({ line: "7551 Larkspur Ave", location: north(0), ...overrides });
  const hidden = (overrides: Partial<SubjectInput> = {}) =>
    subject({ line: "Address not disclosed", location: north(10), ...overrides });

  it.each<[string, Partial<SubjectInput>, Partial<SubjectInput>, boolean]>([
    ["10 m, equal price and sqft", {}, {}, true],
    ["10 m, sqft unknown on one side", {}, { sqft: null }, true],
    ["10 m, different sqft", {}, { sqft: 1150 }, false],
    ["10 m, different price", {}, { price: 251_000 }, false],
    ["50 m, equal price", {}, { location: north(50) }, false],
    ["hidden side has no coordinates", {}, { location: null }, false],
    ["empty line", {}, { line: "" }, true],
    ["no house number", {}, { line: "Larkspur Ave" }, true],
    ["conflicting units", { line: "7551 Larkspur Ave Unit 1" }, { unit: "2" }, false],
  ])("%s", (_label, a, b, expected) => {
    expectSame(shown(a), hidden(b), expected);
  });

  it("two hidden addresses follow the same rule", () => {
    expectSame(hidden({ location: north(0) }), hidden({ line: "", location: north(5) }), true);
    expectSame(hidden({ location: null }), hidden({ location: null }), false);
  });
});

describe("sameProperty: symmetry over a mixed pool", () => {
  const pool: MatchSubject[] = [
    subject({ line: "7551 Larkspur Ave Unit 12" }),
    subject({ line: "7551 Larkspur Avenue", unit: "#12", zip: "44077-1234", location: north(30) }),
    subject({ line: "7551 Larkspur Ave", location: north(60) }),
    subject({ line: "7551 Larkspur", unit: "12", location: north(120) }),
    subject({ line: "7551 N Larkspur Ave", location: null }),
    subject({ line: "7551 S Larkspur Ave", zip: "44060", location: north(20) }),
    subject({ line: "Address not disclosed", location: north(5) }),
    subject({ line: "", location: null, price: 1 }),
    subject({ line: "7553 Larkspur Ave Unit 12", location: north(5000) }),
  ];

  it("gives the same answer in both directions for every pair", () => {
    for (const a of pool) {
      for (const b of pool) expect(sameProperty(a, b)).toBe(sameProperty(b, a));
    }
  });
});

describe("findSameProperty", () => {
  type Candidate = MatchSubject & { id: string };
  const candidate = (id: string, input: SubjectInput): Candidate => ({ id, ...subject(input) });

  it("returns null when nothing matches", () => {
    const found = findSameProperty(subject({ line: "7551 Larkspur Ave" }), [
      candidate("a", { line: "7553 Larkspur Ave" }),
    ]);
    expect(found).toBeNull();
    expect(findSameProperty(subject({ line: "7551 Larkspur Ave" }), [])).toBeNull();
  });

  it("returns the single match", () => {
    const found = findSameProperty(subject({ line: "7551 Larkspur Ave Unit 2" }), [
      candidate("u1", { line: "7551 Larkspur Ave", unit: "1" }),
      candidate("u2", { line: "7551 Larkspur Ave", unit: "2" }),
      candidate("u3", { line: "7551 Larkspur Ave", unit: "3" }),
    ]);
    expect(found?.id).toBe("u2");
  });

  it("prefers the one exact street and unit match", () => {
    const found = findSameProperty(subject({ line: "7551 Larkspur Ave Unit 12" }), [
      candidate("partial", { line: "7551 Larkspur", unit: "12", location: north(20) }),
      candidate("exact", { line: "7551 Larkspur Avenue", unit: "12", location: north(40) }),
    ]);
    expect(found?.id).toBe("exact");
  });

  it("falls back to the clearly nearest of several exact matches", () => {
    const found = findSameProperty(subject({ line: "7551 Larkspur Ave" }), [
      candidate("far", { line: "7551 Larkspur Ave", location: north(500) }),
      candidate("near", { line: "7551 Larkspur Ave", location: north(10) }),
    ]);
    expect(found?.id).toBe("near");
  });

  it("returns null when the nearest is not clearly nearer", () => {
    const found = findSameProperty(subject({ line: "7551 Larkspur Ave" }), [
      candidate("a", { line: "7551 Larkspur Ave", location: north(10) }),
      candidate("b", { line: "7551 Larkspur Ave", location: north(15) }),
    ]);
    expect(found).toBeNull();
  });

  it("returns null for several matches at the same spot", () => {
    // No unit on the subject, two units at its price: either could be it.
    const found = findSameProperty(subject({ line: "7551 Larkspur Ave" }), [
      candidate("u1", { line: "7551 Larkspur Ave", unit: "1" }),
      candidate("u2", { line: "7551 Larkspur Ave", unit: "2" }),
    ]);
    expect(found).toBeNull();
  });

  it("returns null when distance cannot rank the matches", () => {
    const candidates = [
      candidate("a", { line: "7551 Larkspur Ave", location: north(10) }),
      candidate("b", { line: "7551 Larkspur Ave", location: null }),
    ];
    expect(findSameProperty(subject({ line: "7551 Larkspur Ave" }), candidates)).toBeNull();
    expect(findSameProperty(subject({ line: "7551 Larkspur Ave", location: null }), candidates)).toBeNull();
  });
});

describe("sameProperty: a street-type word inside the street name", () => {
  // Same number and ZIP, about 11 m apart, same price and size.
  it.each<[string, SubjectInput, SubjectInput, boolean]>([
    ["Oak Ridge Dr vs Oak Ridge", { line: "10 Oak Ridge Dr #4" }, { line: "10 Oak Ridge #4" }, true],
    [
      "Larkspur Commons Drive vs Larkspur Commons",
      { line: "412 Larkspur Commons Drive", unit: "2B" },
      { line: "412 Larkspur Commons", unit: "2B" },
      true,
    ],
    ["with a directional on both sides", { line: "10 N Oak Ridge Dr" }, { line: "10 Oak Ridge N" }, true],
    ["conflicting directionals", { line: "10 N Oak Ridge Dr" }, { line: "10 S Oak Ridge" }, false],
    [
      "Bellwether Pointe vs Bellwether Pointe Dr",
      { line: "940 Bellwether Pointe" },
      { line: "940 Bellwether Pointe Dr" },
      true,
    ],
    ["Oak Ridge Dr vs Oak Ridge Ct", { line: "10 Oak Ridge Dr" }, { line: "10 Oak Ridge Ct" }, false],
    ["Park Pl vs Park Ave", { line: "10 Park Pl" }, { line: "10 Park Ave" }, false],
    ["N Main St vs S Main St", { line: "10 N Main St" }, { line: "10 S Main St" }, false],
    ["two extra words is not a dropped type", { line: "10 Oak Ridge Dr Ct" }, { line: "10 Oak Ridge" }, false],
    ["different units", { line: "10 Oak Ridge Dr #4" }, { line: "10 Oak Ridge #5" }, false],
  ])("%s", (_label, a, b, expected) => {
    expectSame(subject({ ...a, location: north(0) }), subject({ ...b, location: north(11) }), expected);
  });

  it("needs the partial-street distance", () => {
    const a = subject({ line: "10 Oak Ridge Dr #4", location: north(0) });
    expectSame(a, subject({ line: "10 Oak Ridge #4", location: north(140) }), true);
    expectSame(a, subject({ line: "10 Oak Ridge #4", location: north(200) }), false);
    expectSame(a, subject({ line: "10 Oak Ridge #4", location: null }), false);
  });
});

describe("sameProperty: no unit on either side", () => {
  const unitless = (overrides: Partial<SubjectInput> = {}) =>
    subject({
      line: "1651 Example Ave",
      location: north(0),
      price: 250_000,
      sqft: 1100,
      ...overrides,
    });

  it.each<[string, Partial<SubjectInput>, Partial<SubjectInput>, boolean]>([
    [
      "very different price and size",
      { price: 150_000, sqft: 700 },
      { price: 249_000, sqft: 1500, location: north(11) },
      false,
    ],
    ["price 30% apart, size unknown on one side", {}, { price: 175_000, sqft: null, location: north(11) }, false],
    [
      "price 30% apart, size unknown on both",
      { sqft: null },
      { price: 175_000, sqft: null, location: north(11) },
      false,
    ],
    ["price 30% apart, size 20% apart", {}, { price: 175_000, sqft: 880, location: north(11) }, false],
    ["price 30% apart, same size (feeds disagree on price)", {}, { price: 175_000, location: north(11) }, true],
    ["price 30% apart, size 10% apart", {}, { price: 175_000, sqft: 990, location: north(11) }, true],
    ["same price, size 40% apart", {}, { sqft: 660, location: north(11) }, true],
    ["price 10% apart (a price cut), size unknown", {}, { price: 225_000, sqft: null, location: north(11) }, true],
    ["price 10% apart, size 30% apart", {}, { price: 225_000, sqft: 770, location: north(11) }, true],
    ["same price and size", {}, { location: north(11) }, true],
  ])("%s", (_label, a, b, expected) => {
    expectSame(unitless(a), unitless(b), expected);
  });

  it("does not apply when both sides name the same unit", () => {
    expectSame(
      unitless({ line: "1651 Example Ave Unit 3", price: 150_000, sqft: 700 }),
      unitless({ unit: "3", price: 249_000, sqft: 1500 }),
      true,
    );
  });
});

describe("sameProperty: unit spellings", () => {
  it.each<[string, SubjectInput, SubjectInput, boolean]>([
    ["Bldg 3 Unit 12 vs Unit 312", { line: "77 Example Rd Bldg 3 Unit 12" }, { line: "77 Example Rd Unit 312" }, false],
    [
      "Bldg 3 Unit 12 in the line vs the unit field",
      { line: "77 Example Rd Bldg 3 Unit 12" },
      { line: "77 Example Rd", unit: "Bldg 3 Unit 12" },
      true,
    ],
    // A hyphen between two numbers reads as building-unit, the same as the spelled-out form.
    ["Bldg 3 Unit 12 vs 3-12", { line: "77 Example Rd Bldg 3 Unit 12" }, { line: "77 Example Rd", unit: "3-12" }, true],
    ["3-12 vs 312", { line: "77 Example Rd", unit: "3-12" }, { line: "77 Example Rd", unit: "312" }, false],
    ["Unit 4-B vs Unit 4B", { line: "77 Example Rd Unit 4-B" }, { line: "77 Example Rd", unit: "Unit 4B" }, true],
    ["Unit 4-B vs #4B", { line: "77 Example Rd Unit 4-B" }, { line: "77 Example Rd #4B" }, true],
    ["Unit A-12 vs A12", { line: "77 Example Rd Unit A-12" }, { line: "77 Example Rd", unit: "A12" }, true],
    ["Unit 0502 vs 502", { line: "77 Example Rd Unit 0502" }, { line: "77 Example Rd", unit: "502" }, true],
    ["Unit 05B vs 5B", { line: "77 Example Rd Unit 05B" }, { line: "77 Example Rd", unit: "5B" }, true],
    ["Unit 12 vs Unit 120", { line: "77 Example Rd Unit 12" }, { line: "77 Example Rd", unit: "Unit 120" }, false],
    ["Unit 0 vs Unit 00", { line: "77 Example Rd Unit 0" }, { line: "77 Example Rd", unit: "00" }, true],
    ["unit 0 vs unit 1", { line: "77 Example Rd", unit: "0" }, { line: "77 Example Rd", unit: "1" }, false],
    ["U410 vs 410", { line: "77 Example Rd", unit: "U410" }, { line: "77 Example Rd", unit: "410" }, false],
    ["#Unit 1908 vs Apt 1908", { line: "1651 Example Avenue #Unit 1908" }, { line: "1651 Example Ave Apt 1908" }, true],
    ["unit field Unit 2B vs line #2B", { line: "77 Example Rd", unit: "Unit 2B" }, { line: "77 Example Rd #2B" }, true],
    ["Floor 3 vs Floor 4", { line: "5 Example Blvd Floor 3" }, { line: "5 Example Blvd Floor 4" }, false],
    ["Floor 3 vs unit field 3", { line: "5 Example Blvd Floor 3" }, { line: "5 Example Blvd", unit: "3" }, true],
    ["Lot 14 vs Lot 15", { line: "22 Example Rd Lot 14" }, { line: "22 Example Rd Lot 15" }, false],
    ["No 7 vs unit field 7", { line: "22 Example Rd No 7" }, { line: "22 Example Rd", unit: "7" }, true],
    ["Parking Lot Rd vs Parking Lot Road", { line: "10 Parking Lot Rd" }, { line: "10 Parking Lot Road" }, true],
  ])("%s", (_label, a, b, expected) => {
    expectSame(subject({ ...a, location: north(0) }), subject({ ...b, location: north(11) }), expected);
  });
});

describe("sameProperty: equal street text without a distance", () => {
  it.each<[string, SubjectInput, SubjectInput, boolean]>([
    [
      "one side with neither ZIP nor coordinates",
      { line: "12 Main St", unit: "4", zip: "", location: null },
      { line: "12 Main St", unit: "4", zip: "44999" },
      false,
    ],
    [
      "no ZIP on either side, no coordinates",
      { line: "12 Main St", zip: "", location: null },
      { line: "12 Main St", zip: "", location: null },
      false,
    ],
    [
      "same ZIP, coordinates on one side",
      { line: "12 Main St", unit: "4", location: null },
      { line: "12 Main St", unit: "4" },
      true,
    ],
    [
      "no ZIP on one side, but close coordinates",
      { line: "12 Main St", unit: "4", zip: "" },
      { line: "12 Main St", unit: "4" },
      true,
    ],
  ])("%s", (_label, a, b, expected) => {
    expectSame(subject(a), subject(b), expected);
  });
});

describe("findSameProperty: normalized units", () => {
  type Candidate = MatchSubject & { id: string };
  const candidate = (id: string, input: SubjectInput): Candidate => ({
    id,
    ...subject(input),
  });

  it("treats 0502 and 502 as one key: the clearly nearest decides, else null", () => {
    const pick = subject({ line: "77 Example Rd", unit: "502" });
    expect(
      findSameProperty(pick, [
        candidate("padded", {
          line: "77 Example Rd Unit 0502",
          location: north(10),
        }),
        candidate("plain", { line: "77 Example Rd #502", location: north(12) }),
      ]),
    ).toBeNull();
    expect(
      findSameProperty(pick, [
        candidate("padded", {
          line: "77 Example Rd Unit 0502",
          location: north(10),
        }),
        candidate("plain", {
          line: "77 Example Rd #502",
          location: north(500),
        }),
      ])?.id,
    ).toBe("padded");
  });

  it("tells building 3 unit 12 apart from unit 312", () => {
    const found = findSameProperty(subject({ line: "77 Example Rd", unit: "Bldg 3 Unit 12" }), [
      candidate("312", { line: "77 Example Rd Unit 312" }),
      candidate("3-12", { line: "77 Example Rd Bldg 3 Unit 12" }),
    ]);
    expect(found?.id).toBe("3-12");
  });
});
