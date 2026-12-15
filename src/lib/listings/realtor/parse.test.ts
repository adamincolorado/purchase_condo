import { describe, expect, it } from "vitest";
import { classifyPropertyType } from "../property-types";
import {
  daysSince,
  isoDate,
  parseBaths,
  parseDetailHome,
  parseSearchRow,
  parseSoldRow,
  parseStatus,
  readDetailHome,
  readPhotoList,
  readSearchEnvelope,
  realtorTypeFilter,
} from "./parse";
import { realtorRow, searchBody, soldRow } from "./test-fixtures";

const NOW = new Date("2026-12-15T12:00:00Z");

function parseOk(row: unknown) {
  const parsed = parseSearchRow(row, NOW);
  if (!parsed.ok) throw new Error(`expected a listing, got ${parsed.reason}`);
  return parsed.listing;
}

describe("parseSearchRow", () => {
  it("maps the documented fields", () => {
    const l = parseOk(realtorRow({ id: "9001", listDate: "2026-12-01T10:00:00Z" }));
    expect(l.id).toBe("realtor:9001");
    expect(l.source).toBe("realtor");
    expect(l.sourceId).toBe("9001");
    expect(l.url).toBe("https://www.realtor.com/realestateandhomes-detail/123-Test-St_Painesville_OH_44077_M9001");
    expect(l.status).toBe("for_sale");
    expect(l.address).toEqual({
      line: "9001 Test St",
      unit: "Unit 2",
      city: "Painesville",
      state: "OH",
      zip: "44077",
      county: "Lake",
      neighborhood: null,
    });
    expect(l.location?.lat).toBeCloseTo(41.7224, 3);
    expect(l.price).toBe(199_900);
    expect(l.propertyType).toBe("condo");
    expect(l.rawPropertyType).toBe("condos");
    expect(l.beds).toBe(2);
    expect(l.baths).toBe(2);
    expect(l.sqft).toBe(1100);
    expect(l.yearBuilt).toBe(1995);
    expect(l.hoaFeeMonthly).toBe(250);
    expect(l.taxAnnual).toBeNull();
    expect(l.listDate).toBe("2026-12-01");
    expect(l.daysOnMarket).toBe(14);
    expect(l.features).toEqual(["central_air", "garage_1_or_more"]);
    expect(l.brokerage).toBe("Test Realty");
    expect(l.fetchedAt).toBe(NOW.toISOString());
  });

  it("upgrades http photo URLs to https and keeps listing order", () => {
    const l = parseOk(realtorRow({ id: "1" }));
    expect(l.photos).toEqual(["https://ap.rdcpix.com/abc1l-m1001s.jpg", "https://ap.rdcpix.com/abc1l-m2001s.jpg"]);
    expect(l.photoCount).toBe(2);
    expect(l.detailsComplete).toBe(true);
  });

  it("falls back to the primary photo and marks details incomplete when photos are partial", () => {
    const l = parseOk(realtorRow({ id: "2", photos: null, photoCount: 14 }));
    expect(l.photos).toEqual(["https://ap.rdcpix.com/abc2l-m1002s.jpg"]);
    expect(l.photoCount).toBe(14);
    expect(l.detailsComplete).toBe(false);
  });

  it("marks details incomplete when the description is missing or cut short", () => {
    expect(parseOk(realtorRow({ id: "3", text: null })).detailsComplete).toBe(false);
    expect(parseOk(realtorRow({ id: "4", text: "Lovely unit with a view of..." })).detailsComplete).toBe(false);
  });

  it("accepts numbers sent as strings and never guesses missing ones", () => {
    const l = parseOk(
      realtorRow({
        id: 5005,
        price: "$189,900",
        sqft: "1,040",
        beds: "3",
        baths: null,
        hoa: { fee: "310" },
        coordinate: { lat: "41.71", lon: "-81.2" },
        description: { year_built: "n/a" },
      }),
    );
    expect(l.sourceId).toBe("5005");
    expect(l.price).toBe(189_900);
    expect(l.sqft).toBe(1040);
    expect(l.beds).toBe(3);
    expect(l.baths).toBeNull();
    expect(l.hoaFeeMonthly).toBe(310);
    expect(l.yearBuilt).toBeNull();
    expect(l.location).toEqual({ lat: 41.71, lng: -81.2 });
  });

  it("returns null location for missing, partial or (0,0) coordinates", () => {
    expect(parseOk(realtorRow({ id: "6", coordinate: null })).location).toBeNull();
    expect(parseOk(realtorRow({ id: "7", coordinate: { lat: 41.7 } })).location).toBeNull();
    expect(parseOk(realtorRow({ id: "8", coordinate: { lat: 0, lon: 0 } })).location).toBeNull();
  });

  it("treats missing sqft and an empty hoa object as unknown", () => {
    const l = parseOk(realtorRow({ id: "9", sqft: null, hoa: {} }));
    expect(l.sqft).toBeNull();
    expect(l.hoaFeeMonthly).toBeNull();
  });

  it("uses list_price_min for new-construction ranges and skips rows without any price or id", () => {
    expect(parseOk(realtorRow({ id: "10", price: null, extra: { list_price_min: 210_000 } })).price).toBe(210_000);
    expect(parseSearchRow(realtorRow({ id: "11", price: null }), NOW)).toEqual({ ok: false, reason: "no_price" });
    expect(parseSearchRow({ list_price: 1 }, NOW)).toEqual({ ok: false, reason: "no_id" });
    expect(parseSearchRow("garbage", NOW)).toEqual({ ok: false, reason: "no_id" });
  });

  it("keeps price cuts and ignores price increases", () => {
    expect(parseOk(realtorRow({ id: "12", extra: { last_price_change_amount: -5000 } })).priceReduction).toBe(5000);
    expect(parseOk(realtorRow({ id: "13", extra: { last_price_change_amount: 4000 } })).priceReduction).toBeNull();
    expect(parseOk(realtorRow({ id: "14", extra: { price_reduced_amount: 7500 } })).priceReduction).toBe(7500);
  });

  it("prefers an absolute realtor.com href over the permalink", () => {
    const url = "https://www.realtor.com/realestateandhomes-detail/Some-Place_M1-2";
    expect(parseOk(realtorRow({ id: "15", extra: { href: url } })).url).toBe(url);
    expect(parseOk(realtorRow({ id: "16", extra: { permalink: null } })).url).toBeNull();
  });

  it("builds the street line from parts when `line` is missing", () => {
    const row = realtorRow({ id: "17" });
    const address = (row.location as { address: Record<string, unknown> }).address;
    address.line = null;
    Object.assign(address, { street_number: "55", street_name: "Elm", street_suffix: "St" });
    expect(parseOk(row).address.line).toBe("55 Elm St");
  });
});

describe("parseStatus", () => {
  it("reads pending and contingent from flags as well as status", () => {
    expect(parseStatus({ status: "for_sale", flags: { is_pending: true } })).toBe("pending");
    expect(parseStatus({ status: "for_sale", flags: { is_contingent: true } })).toBe("contingent");
    expect(parseStatus({ status: "pending" })).toBe("pending");
    expect(parseStatus({ status: "for_sale" })).toBe("for_sale");
    expect(parseStatus({})).toBe("for_sale");
    expect(parseStatus({ status: "coming_soon" })).toBe("coming_soon");
    expect(parseStatus({ status: "weird" })).toBe("other");
  });

  it("rejects rows that are not for sale", () => {
    expect(parseStatus({ status: "sold" })).toBeNull();
    expect(parseStatus({ status: "for_rent" })).toBeNull();
    expect(parseSearchRow(realtorRow({ id: "1", status: "sold" }), NOW)).toEqual({ ok: false, reason: "not_for_sale" });
  });
});

describe("small helpers", () => {
  it("parseBaths handles every known shape", () => {
    expect(parseBaths({ baths: 2 })).toBe(2);
    expect(parseBaths({ baths_consolidated: "1.5" })).toBe(1.5);
    expect(parseBaths({ baths_full: 2, baths_half: 1 })).toBe(2.5);
    expect(parseBaths({ baths_half: 1 })).toBe(0.5);
    expect(parseBaths({})).toBeNull();
  });

  it("isoDate and daysSince", () => {
    expect(isoDate("2026-11-15T13:20:00.000000Z")).toBe("2026-11-15");
    expect(isoDate("2026-11-15")).toBe("2026-11-15");
    expect(isoDate("not a date")).toBeNull();
    expect(daysSince("2026-12-14", NOW)).toBe(1);
    expect(daysSince("2027-01-01", NOW)).toBeNull();
    expect(daysSince(null, NOW)).toBeNull();
  });

  it("classifies source property types", () => {
    expect(classifyPropertyType("condos")).toBe("condo");
    expect(classifyPropertyType("CONDO_TOWNHOME_ROWHOME_COOP")).toBe("condo");
    expect(classifyPropertyType("condo_townhome")).toBe("condo");
    expect(classifyPropertyType("condop")).toBe("condo");
    expect(classifyPropertyType("Co-op")).toBe("coop");
    expect(classifyPropertyType("apartment")).toBe("apartment");
    expect(classifyPropertyType("townhomes")).toBe("townhouse");
    expect(classifyPropertyType("single_family")).toBe("single_family");
    expect(classifyPropertyType("duplex_triplex")).toBe("multi_family");
    expect(classifyPropertyType("farm")).toBe("other");
    expect(classifyPropertyType(null)).toBe("other");
  });

  it("maps requested types to the source's type filter", () => {
    expect(realtorTypeFilter(["condo", "apartment", "coop"])).toEqual([
      "apartment",
      "condo_townhome_rowhome_coop",
      "condos",
    ]);
    expect(realtorTypeFilter(["townhouse"])).toEqual(["townhomes"]);
    expect(realtorTypeFilter(["condo", "other"])).toBeNull();
  });
});

describe("response envelopes", () => {
  it("reads search results, null results and totals", () => {
    expect(readSearchEnvelope(searchBody([{ a: 1 }], 40))).toEqual({ kind: "results", rows: [{ a: 1 }], total: 40 });
    expect(readSearchEnvelope({ data: { home_search: { results: null, total: 0 } } })).toEqual({
      kind: "results",
      rows: [],
      total: 0,
    });
    expect(readSearchEnvelope({ data: { home_search: null } })).toEqual({ kind: "results", rows: [], total: 0 });
  });

  it("recognizes GraphQL-style errors and message-only bodies as rejections", () => {
    expect(readSearchEnvelope({ errors: [{ message: "Variable $type got invalid value" }], data: null })).toEqual({
      kind: "rejected",
      message: "Variable $type got invalid value",
    });
    expect(readSearchEnvelope({ message: "Invalid radius" })).toEqual({ kind: "rejected", message: "Invalid radius" });
  });

  it("flags anything else as unexpected", () => {
    expect(readSearchEnvelope({ data: { properties: [] } }).kind).toBe("unexpected");
    expect(readSearchEnvelope({ data: { home_search: { results: "nope" } } }).kind).toBe("unexpected");
    expect(readSearchEnvelope([]).kind).toBe("unexpected");
  });

  it("reads both get-photos shapes", () => {
    expect(readPhotoList({ data: { home_photos: [{ href: "http://ap.rdcpix.com/xl-m1s.jpg", tags: [] }] } })).toEqual([
      "https://ap.rdcpix.com/xl-m1s.jpg",
    ]);
    expect(
      readPhotoList({ data: { home_search: { results: [{ photos: [{ href: "https://ap.rdcpix.com/yl-m2s.jpg" }] }] } } }),
    ).toEqual(["https://ap.rdcpix.com/yl-m2s.jpg"]);
    expect(readPhotoList({ data: {} })).toBeNull();
  });

  it("reads a detail home with tax history", () => {
    const home = readDetailHome({
      data: {
        home: {
          description: { text: "Full remarks.", stories: 1, garage: 2 },
          hoa: { fee: 300 },
          tax_history: [
            { year: 2023, tax: 2100 },
            { year: 2025, tax: "2,450" },
            { year: 2024, tax: 2300 },
          ],
          photos: [{ href: "http://ap.rdcpix.com/zl-m3s.jpg" }],
          tags: ["pool"],
        },
      },
    });
    expect(home).not.toBeNull();
    expect(parseDetailHome(home!)).toEqual({
      description: "Full remarks.",
      photos: ["https://ap.rdcpix.com/zl-m3s.jpg"],
      hoaFeeMonthly: 300,
      taxAnnual: 2450,
      features: ["pool"],
      lotSqft: null,
      stories: 1,
      garageSpaces: 2,
    });
    expect(readDetailHome({ data: {} })).toBeNull();
  });
});

describe("parseSoldRow", () => {
  it("reads sold price and date from top-level or description fields", () => {
    expect(parseSoldRow(soldRow("s1", 180_000, "2026-10-01"), NOW)).toMatchObject({
      id: "realtor:s1",
      price: 180_000,
      soldDate: "2026-10-01",
      propertyType: "condo",
      city: "Mentor",
    });
    const nested = {
      property_id: "s2",
      description: { sold_price: 150_000, sold_date: "2026-09-09", type: "condos" },
      location: { address: { line: "1 A St", city: "X", coordinate: { lat: 41.7, lon: -81.2 } } },
    };
    expect(parseSoldRow(nested, NOW)).toMatchObject({ price: 150_000, soldDate: "2026-09-09" });
  });

  it("drops sold rows without a price or place", () => {
    expect(parseSoldRow({ property_id: "s3", description: {} }, NOW)).toBeNull();
    expect(parseSoldRow(soldRow("s4", 100_000, "2026-10-01", { lat: null, lon: null }), NOW)).toBeNull();
  });
});
