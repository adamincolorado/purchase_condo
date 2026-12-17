import { describe, expect, it } from "vitest";
import type { SourceListing } from "../source";
import { availabilityOf, parseListEntry, pickId, portalPhotos, spelledOut, type ListEntry } from "./parse";
import { parsePickPhotoAddress, pickPhotoAddress } from "./photo-address";
import { media, NOW, photo, portalRow, propertyOf, TEST_LIST_NAME } from "./test-fixtures";

const LIST_KEY = "0123456789abcdef";
const CONTEXT = { listName: TEST_LIST_NAME, fetchedAt: NOW, linkKey: LIST_KEY };
/** The address a photo of the first test property has. */
const photoAddress = (key: string, property = "NOWTEST~1001") => pickPhotoAddress({ list: LIST_KEY, property, photo: key });
const APP_ID_RULE = /^[A-Za-z0-9][A-Za-z0-9:._~-]*$/;

function entryOf(property: Record<string, unknown> = {}, media: unknown[] = [], id = "NOWTEST~1001"): ListEntry {
  return parseListEntry(portalRow(id, property, media), CONTEXT);
}

/** The listing of a row that must come out as a pick. */
function pickOf(property: Record<string, unknown> = {}, media: unknown[] = [], id = "NOWTEST~1001"): SourceListing {
  const entry = entryOf(property, media, id);
  if (entry.kind !== "pick") throw new Error(`expected a pick, got ${entry.kind}`);
  return entry.listing;
}

describe("availabilityOf", () => {
  it.each([
    ["Active", null, "for_sale"],
    ["Active", "Active", "for_sale"],
    [null, "Active", "for_sale"],
    ["ComingSoon", null, "coming_soon"],
    ["Coming Soon", "Coming Soon", "coming_soon"],
    ["Closed", null, "sold"],
    ["Closed", "Closed", "sold"],
    [null, "Sold", "sold"],
    ["Active", "Sold", "sold"],
    ["Leased", null, "sold"],
    ["Pending", null, "off_market"],
    ["ActiveUnderContract", null, "off_market"],
    ["Active Under Contract", "Active", "off_market"],
    ["Contingent", null, "off_market"],
    ["Canceled", null, "off_market"],
    ["Cancelled", null, "off_market"],
    ["Expired", null, "off_market"],
    ["Withdrawn", null, "off_market"],
    ["Hold", null, "off_market"],
    ["Active", "Contingent", "off_market"],
    ["Active", "Pending", "off_market"],
    ["Active", "Temp Off Market", "off_market"],
    ["  active  ", null, "for_sale"],
    ["ACTIVE", "ACTIVE", "for_sale"],
    ["Back On Market", null, "for_sale"],
    ["Price Change", null, "for_sale"],
    [null, null, "unknown"],
    ["", "", "unknown"],
    ["   ", null, "unknown"],
    ["Mystery", null, "unknown"],
    [null, "Mystery", "unknown"],
    ["Mystery", "Active", "unknown"],
  ] as const)("(%j, %j) is %s", (standard, local, expected) => {
    expect(availabilityOf(standard, local)).toBe(expected);
  });

  const SELLER_SAID_YES = [
    "Under Agreement",
    "Sale Agreed",
    "Active With Accepted Offer",
    "Accepted Offer",
    "Active With Offer",
    "Offer Pending",
    "Under Offer",
    "Deposit Taken",
    "Bumpable Buyer",
    "First Right of Refusal",
    "Application Received",
  ];

  it.each(SELLER_SAID_YES)("reads %j as the standard status as off the market", (status) => {
    expect(availabilityOf(status, null)).toBe("off_market");
    expect(availabilityOf(status, status)).toBe("off_market");
  });

  it.each(SELLER_SAID_YES)("lets %j as the local status veto a standard status of Active", (status) => {
    expect(availabilityOf("Active", status)).toBe("off_market");
  });

  it.each(["Active", "New", "New Listing", "First Look", "Back On Market", "Price Change", "Price Reduced", "Price Increase", "Extended", "Reactivated"])(
    "still reads the plain for-sale wording %j as for sale, as either status",
    (status) => {
      expect(availabilityOf(status, null)).toBe("for_sale");
      expect(availabilityOf(null, status)).toBe("for_sale");
      expect(availabilityOf("Active", status)).toBe("for_sale");
    },
  );

  it("still reads Coming Soon as coming soon, in either spelling", () => {
    expect(availabilityOf("Coming Soon", null)).toBe("coming_soon");
    expect(availabilityOf("ComingSoon", "Coming Soon")).toBe("coming_soon");
    expect(availabilityOf(null, "Coming Soon")).toBe("coming_soon");
  });
});

describe("parseListEntry: status", () => {
  it("makes a pick of an Active entry with status for_sale", () => {
    expect(pickOf({ StandardStatus: "Active" }).status).toBe("for_sale");
  });

  it("makes a pick of a ComingSoon entry with status coming_soon", () => {
    expect(pickOf({ StandardStatus: "ComingSoon", MlsStatus: "Coming Soon" }).status).toBe("coming_soon");
  });

  it("reads Closed as sold", () => {
    expect(entryOf({ StandardStatus: "Closed", MlsStatus: "Closed" })).toEqual({ kind: "sold" });
  });

  it("reads MlsStatus Sold with no StandardStatus as sold", () => {
    expect(entryOf({ StandardStatus: undefined, MlsStatus: "Sold" })).toEqual({ kind: "sold" });
  });

  it.each(["Pending", "ActiveUnderContract", "Contingent", "Canceled", "Expired", "Withdrawn", "Hold"])(
    "reads %s as off the market",
    (status) => {
      expect(entryOf({ StandardStatus: status, MlsStatus: status })).toEqual({ kind: "off_market" });
    },
  );

  it("lets the local status veto: StandardStatus Active with MlsStatus Contingent is off the market", () => {
    expect(entryOf({ StandardStatus: "Active", MlsStatus: "Contingent" })).toEqual({ kind: "off_market" });
  });

  it("lets the local status veto: StandardStatus Active with MlsStatus Active With Accepted Offer is off the market, not a pick", () => {
    expect(entryOf({ StandardStatus: "Active", MlsStatus: "Active With Accepted Offer" })).toEqual({ kind: "off_market" });
  });

  it("calls an entry with no status at all unknown", () => {
    expect(entryOf({ StandardStatus: undefined, MlsStatus: undefined })).toEqual({ kind: "unknown" });
  });

  it("calls an entry with an unrecognised status unknown", () => {
    expect(entryOf({ StandardStatus: "Mystery", MlsStatus: undefined })).toEqual({ kind: "unknown" });
  });

  it("reads an entry with no status but a ClosePrice as sold", () => {
    expect(entryOf({ StandardStatus: undefined, MlsStatus: undefined, ClosePrice: 181_000 })).toEqual({ kind: "sold" });
  });

  it("does not take a ClosePrice of 0 for a sale", () => {
    expect(entryOf({ StandardStatus: undefined, MlsStatus: undefined, ClosePrice: 0 })).toEqual({ kind: "unknown" });
  });

  it("reads a Residential Lease as off the market even when Active", () => {
    expect(entryOf({ StandardStatus: "Active", PropertyType: "Residential Lease" })).toEqual({ kind: "off_market" });
  });

  it("reads a rental as off the market even without an id or price", () => {
    expect(parseListEntry({ property: propertyOf({ PropertyType: "Residential Lease", ListPrice: undefined }) }, CONTEXT)).toEqual({
      kind: "off_market",
    });
  });

  it("calls an Active entry without an id unusable", () => {
    expect(parseListEntry({ property: propertyOf() }, CONTEXT)).toEqual({ kind: "unusable" });
  });

  it("calls an Active entry with a blank id unusable", () => {
    expect(parseListEntry({ id: "   ", property: propertyOf() }, CONTEXT)).toEqual({ kind: "unusable" });
  });

  it.each([undefined, null, 0, "n/a", -5])("calls an Active entry with ListPrice %j unusable", (price) => {
    expect(entryOf({ ListPrice: price })).toEqual({ kind: "unusable" });
  });

  it("still counts a Closed entry without an id as sold (status first)", () => {
    expect(parseListEntry({ property: propertyOf({ StandardStatus: "Closed" }) }, CONTEXT)).toEqual({ kind: "sold" });
  });
});

describe("parseListEntry: identity", () => {
  it("builds id onehome:<portal id>, source onehome, sourceId the portal id and no url", () => {
    const listing = pickOf();
    expect(listing.id).toBe("onehome:NOWTEST~1001");
    expect(listing.source).toBe("onehome");
    expect(listing.sourceId).toBe("NOWTEST~1001");
    expect(listing.url).toBeNull();
  });

  it("accepts a numeric portal id", () => {
    const entry = parseListEntry({ id: 123456, property: propertyOf() }, CONTEXT);
    expect(entry.kind === "pick" && entry.listing.id).toBe("onehome:123456");
  });

  it.each([
    ["spaces", "NOWTEST 1001"],
    ["slashes", "NOWTEST/1001/a"],
    ["a colon", "NOWTEST:1001"],
    ["a leading tilde", "~NOWTEST1001"],
    ["non-ASCII letters", "NOWTEST\u00e9"],
    ["more than 120 characters", `A${"b".repeat(120)}`],
  ])("hashes a portal id with %s into onehome:x<24 hex> that still fits the app's id rule", (_name, portalId) => {
    const listing = pickOf({}, [], portalId);
    expect(listing.id).toMatch(/^onehome:x[0-9a-f]{24}$/);
    expect(listing.id).toMatch(APP_ID_RULE);
    expect(listing.sourceId).toBe(portalId);
  });

  it("hashes consistently and differently for different ids", () => {
    expect(pickId("a b")).toBe(pickId("a b"));
    expect(pickId("a b")).not.toBe(pickId("a c"));
  });

  it("keeps an id made of allowed characters as it is", () => {
    expect(pickId("NOWTEST~1001")).toBe("onehome:NOWTEST~1001");
    expect(pickId("a.b_c-d~e")).toBe("onehome:a.b_c-d~e");
  });

  it("flags the listing as a realtor pick with the list name and MLS number", () => {
    expect(pickOf().realtorPick).toEqual({ list: TEST_LIST_NAME, mlsNumber: "T5000001" });
  });

  it("takes a null list name and a missing MLS number as null", () => {
    const entry = parseListEntry(portalRow("NOWTEST~1001", { ListingId: undefined }), { listName: null, fetchedAt: NOW });
    expect(entry.kind === "pick" && entry.listing.realtorPick).toEqual({ list: null, mlsNumber: null });
  });

  it("marks the details complete and stamps fetchedAt", () => {
    const listing = pickOf();
    expect(listing.detailsComplete).toBe(true);
    expect(listing.fetchedAt).toBe(NOW.toISOString());
  });

  it("takes the brokerage from ListOfficeName", () => {
    expect(pickOf().brokerage).toBe("Test Realty Group");
    expect(pickOf({ ListOfficeName: undefined }).brokerage).toBeNull();
  });
});

describe("parseListEntry: address", () => {
  it("joins number, directionals, street name and suffix", () => {
    const listing = pickOf({
      StreetNumber: "88",
      StreetDirPrefix: "N",
      StreetName: "Wexmoor",
      StreetSuffix: "Ct",
      StreetDirSuffix: "E",
    });
    expect(listing.address.line).toBe("88 N Wexmoor Ct E");
  });

  it("writes a plain address line", () => {
    expect(pickOf().address.line).toBe("412 Larkspur Commons Dr");
  });

  it('turns unit "12" into "Unit 12"', () => {
    expect(pickOf({ UnitNumber: "12" }).address.unit).toBe("Unit 12");
  });

  it.each(["Apt 3", "#204", "Unit 5", "Suite 100", "Bldg 2"])("leaves unit %s as it is", (unit) => {
    expect(pickOf({ UnitNumber: unit }).address.unit).toBe(unit);
  });

  it.each([undefined, null, "None", "N/A", ""])("takes unit %j as no unit", (unit) => {
    expect(pickOf({ UnitNumber: unit }).address.unit).toBeNull();
  });

  it("writes Address not disclosed when there is no StreetName, even with a house number", () => {
    expect(pickOf({ StreetName: undefined }).address.line).toBe("Address not disclosed");
    expect(pickOf({ StreetName: "  " }).address.line).toBe("Address not disclosed");
  });

  it("prefers PostalCity over City", () => {
    expect(pickOf({ PostalCity: "Mentor", City: "Mentor-on-the-Lake" }).address.city).toBe("Mentor");
  });

  it("falls back to City, then to an empty string", () => {
    expect(pickOf({ PostalCity: undefined, City: "Painesville" }).address.city).toBe("Painesville");
    expect(pickOf({ PostalCity: undefined, City: undefined }).address.city).toBe("");
  });

  it('reads a 5-digit ZIP out of "44077-1234"', () => {
    expect(pickOf({ PostalCode: "44077-1234" }).address.zip).toBe("44077");
    expect(pickOf({ PostalCode: "44060" }).address.zip).toBe("44060");
  });

  it("gives an empty ZIP for something that is not one", () => {
    expect(pickOf({ PostalCode: "4407" }).address.zip).toBe("");
    expect(pickOf({ PostalCode: undefined }).address.zip).toBe("");
  });

  it("upper-cases the state", () => {
    expect(pickOf({ StateOrProvince: "oh" }).address.state).toBe("OH");
  });

  it("keeps county and subdivision and turns placeholders into null", () => {
    expect(pickOf({ CountyOrParish: "Lake", SubdivisionName: "Larkspur Commons" }).address).toMatchObject({
      county: "Lake",
      neighborhood: "Larkspur Commons",
    });
    expect(pickOf({ CountyOrParish: "None", SubdivisionName: "N/A" }).address).toMatchObject({ county: null, neighborhood: null });
    expect(pickOf({ CountyOrParish: "none", SubdivisionName: "None" }).address).toMatchObject({ county: null, neighborhood: null });
  });

  it("falls back to BuildingName when there is no usable subdivision", () => {
    expect(pickOf({ SubdivisionName: "None", BuildingName: "Larkspur Tower" }).address.neighborhood).toBe("Larkspur Tower");
  });
});

describe("parseListEntry: location and price", () => {
  it("reads the coordinates", () => {
    expect(pickOf({ Latitude: 41.7105, Longitude: -81.2012 }).location).toEqual({ lat: 41.7105, lng: -81.2012 });
  });

  it("reads coordinates quoted as strings", () => {
    expect(pickOf({ Latitude: "41.7105", Longitude: "-81.2012" }).location).toEqual({ lat: 41.7105, lng: -81.2012 });
  });

  it.each([
    ["(0, 0)", 0, 0],
    ["latitude above 90", 91, -81.2],
    ["latitude below -90", -91, -81.2],
    ["longitude above 180", 41.7, 181],
    ["longitude below -180", 41.7, -181],
    ["a missing latitude", undefined, -81.2],
    ["a missing longitude", 41.7, undefined],
  ])("gives no location for %s", (_name, lat, lng) => {
    expect(pickOf({ Latitude: lat, Longitude: lng }).location).toBeNull();
  });

  it("rounds the price to whole dollars", () => {
    expect(pickOf({ ListPrice: 189_900.4 }).price).toBe(189_900);
    expect(pickOf({ ListPrice: 189_900.6 }).price).toBe(189_901);
    expect(pickOf({ ListPrice: "$189,900" }).price).toBe(189_900);
  });
});

describe("parseListEntry: property type", () => {
  it.each([
    ["Condominium", "condo"],
    ["Townhouse", "townhouse"],
    ["Single Family Residence", "single_family"],
    ["Stock Cooperative", "coop"],
    ["Apartment", "apartment"],
    ["Manufactured Home", "mobile"],
  ])("reads PropertySubType %s as %s and keeps it as rawPropertyType", (subType, expected) => {
    const listing = pickOf({ PropertySubType: subType });
    expect(listing.propertyType).toBe(expected);
    expect(listing.rawPropertyType).toBe(subType);
  });

  it("falls back to CommonInterest when PropertySubType is missing", () => {
    const listing = pickOf({ PropertySubType: undefined, CommonInterest: "Condominium" });
    expect(listing.propertyType).toBe("condo");
  });

  it("falls back to CommonInterest when PropertySubType says nothing useful", () => {
    expect(pickOf({ PropertySubType: "Residential", CommonInterest: "Condominium" }).propertyType).toBe("condo");
  });

  it("is other when no field names a kind of home", () => {
    expect(pickOf({ PropertySubType: undefined, CommonInterest: undefined, PropertyType: "Residential" }).propertyType).toBe("other");
  });

  it("reads a list-valued PropertySubType", () => {
    expect(pickOf({ PropertySubType: ["Condominium"] }).propertyType).toBe("condo");
  });
});

describe("parseListEntry: numbers", () => {
  it("reads bedrooms as a whole number", () => {
    expect(pickOf({ BedroomsTotal: 3 }).beds).toBe(3);
    expect(pickOf({ BedroomsTotal: 0 }).beds).toBe(0);
    expect(pickOf({ BedroomsTotal: 2.5 }).beds).toBeNull();
    expect(pickOf({ BedroomsTotal: undefined }).beds).toBeNull();
  });

  it("counts baths as full + half / 2", () => {
    expect(pickOf({ BathroomsFull: 2, BathroomsHalf: 1 }).baths).toBe(2.5);
    expect(pickOf({ BathroomsFull: 2, BathroomsHalf: undefined }).baths).toBe(2);
  });

  it("falls back to BathroomsTotalInteger when there is no full count", () => {
    expect(pickOf({ BathroomsFull: undefined, BathroomsHalf: undefined, BathroomsTotalInteger: 3 }).baths).toBe(3);
  });

  it("gives null baths when nothing is stated", () => {
    expect(pickOf({ BathroomsFull: undefined, BathroomsHalf: undefined }).baths).toBeNull();
  });

  it("takes sqft from LivingArea, then AboveGradeFinishedArea, then BuildingAreaTotal", () => {
    const none = { LivingArea: undefined, AboveGradeFinishedArea: undefined, BuildingAreaTotal: undefined };
    expect(pickOf({ ...none, LivingArea: 1_100, AboveGradeFinishedArea: 900, BuildingAreaTotal: 800 }).sqft).toBe(1_100);
    expect(pickOf({ ...none, AboveGradeFinishedArea: 900, BuildingAreaTotal: 800 }).sqft).toBe(900);
    expect(pickOf({ ...none, BuildingAreaTotal: 800 }).sqft).toBe(800);
    expect(pickOf(none).sqft).toBeNull();
    expect(pickOf({ ...none, LivingArea: 0, BuildingAreaTotal: 800 }).sqft).toBe(800);
  });

  it("takes the lot from square feet, or from acres", () => {
    expect(pickOf({ LotSizeSquareFeet: 5_000, LotSizeAcres: 9 }).lotSqft).toBe(5_000);
    expect(pickOf({ LotSizeSquareFeet: undefined, LotSizeAcres: 0.5 }).lotSqft).toBe(21_780);
    expect(pickOf({ LotSizeSquareFeet: undefined, LotSizeAcres: undefined }).lotSqft).toBeNull();
  });

  it("accepts a year built from 1700 up to two years after the fetch and nothing else", () => {
    expect(pickOf({ YearBuilt: 1699 }).yearBuilt).toBeNull();
    expect(pickOf({ YearBuilt: 1700 }).yearBuilt).toBe(1700);
    expect(pickOf({ YearBuilt: 2028 }).yearBuilt).toBe(2028);
    expect(pickOf({ YearBuilt: 2029 }).yearBuilt).toBeNull();
    expect(pickOf({ YearBuilt: 1998.5 }).yearBuilt).toBeNull();
  });

  it("reads stories and garage spaces", () => {
    expect(pickOf({ Stories: 2, GarageSpaces: 1 })).toMatchObject({ stories: 2, garageSpaces: 1 });
    expect(pickOf({ Stories: undefined, StoriesTotal: 3, GarageSpaces: undefined })).toMatchObject({ stories: 3, garageSpaces: null });
  });

  it("rounds the annual tax", () => {
    expect(pickOf({ TaxAnnualAmount: 3_200.4 }).taxAnnual).toBe(3_200);
    expect(pickOf({ TaxAnnualAmount: undefined }).taxAnnual).toBeNull();
    expect(pickOf({ TaxAnnualAmount: 0 }).taxAnnual).toBeNull();
  });
});

describe("parseListEntry: association fee", () => {
  const fee = (amount: number | undefined, frequency?: string, extra: Record<string, unknown> = {}) =>
    pickOf({ AssociationFee: amount, AssociationFeeFrequency: frequency, AssociationFee2: undefined, ...extra });

  it("takes a monthly fee as it is", () => {
    expect(fee(300, "Monthly").hoaFeeMonthly).toBe(300);
  });

  it("divides a quarterly fee by 3", () => {
    expect(fee(600, "Quarterly").hoaFeeMonthly).toBe(200);
  });

  it("divides an annual fee by 12", () => {
    expect(fee(1_200, "Annually").hoaFeeMonthly).toBe(100);
  });

  it("divides a semi-annual fee by 6", () => {
    expect(fee(600, "Semi-Annually").hoaFeeMonthly).toBe(100);
  });

  it("adds two fees together per month", () => {
    const listing = fee(250, "Monthly", { AssociationFee2: 300, AssociationFee2Frequency: "Quarterly" });
    expect(listing.hoaFeeMonthly).toBe(350);
    expect(listing.dataSheet).toEqual(expect.arrayContaining(["Association fee: $250 monthly", "Second association fee: $300 quarterly"]));
  });

  it("reads a fee of 0 as no fee", () => {
    expect(fee(0, "Monthly").hoaFeeMonthly).toBe(0);
  });

  it("gives null when there is no fee field at all", () => {
    expect(fee(undefined).hoaFeeMonthly).toBeNull();
  });

  it("does not guess the period of a fee without a frequency: no monthly figure, quoted on the data sheet", () => {
    const listing = fee(250);
    expect(listing.hoaFeeMonthly).toBeNull();
    expect(listing.dataSheet).toContain("Association fee: $250 (the listing does not say how often)");
  });

  it("does not guess the period of an unrecognised frequency either", () => {
    expect(fee(250, "Whenever").hoaFeeMonthly).toBeNull();
  });

  it("does not let a second fee of 0 change the first", () => {
    expect(fee(200, "Monthly", { AssociationFee2: 0, AssociationFee2Frequency: "Monthly" }).hoaFeeMonthly).toBe(200);
  });

  it("formats big fees with a thousands separator on the data sheet", () => {
    expect(fee(1_250, "Annually").dataSheet).toContain("Association fee: $1,250 annually");
  });
});

describe("parseListEntry: dates and price changes", () => {
  it("takes listDate from ListingContractDate", () => {
    expect(pickOf({ ListingContractDate: "2026-11-15T00:00:00.000Z" }).listDate).toBe("2026-11-15");
    expect(pickOf({ ListingContractDate: "2026-11-15" }).listDate).toBe("2026-11-15");
    expect(pickOf({ ListingContractDate: undefined }).listDate).toBeNull();
  });

  it("takes daysOnMarket from DaysOnMarket when present", () => {
    expect(pickOf({ ListingContractDate: "2026-11-15", DaysOnMarket: 12 }).daysOnMarket).toBe(12);
    expect(pickOf({ ListingContractDate: "2026-11-15", DaysOnMarket: 0 }).daysOnMarket).toBe(0);
  });

  it("computes daysOnMarket from the list date when the record has none", () => {
    expect(pickOf({ ListingContractDate: "2026-11-15", DaysOnMarket: undefined }).daysOnMarket).toBe(30);
  });

  it("leaves daysOnMarket null with neither", () => {
    expect(pickOf({ ListingContractDate: undefined, DaysOnMarket: undefined }).daysOnMarket).toBeNull();
  });

  it("records a price reduction only when PreviousListPrice is higher", () => {
    expect(pickOf({ ListPrice: 189_900, PreviousListPrice: 199_900 }).priceReduction).toBe(10_000);
    expect(pickOf({ ListPrice: 189_900, PreviousListPrice: 189_900 }).priceReduction).toBeNull();
    expect(pickOf({ ListPrice: 189_900, PreviousListPrice: 179_900 }).priceReduction).toBeNull();
    expect(pickOf({ ListPrice: 189_900, PreviousListPrice: undefined }).priceReduction).toBeNull();
  });

  it("does not read OriginalListPrice as a reduction", () => {
    expect(pickOf({ ListPrice: 189_900, OriginalListPrice: 250_000, PreviousListPrice: undefined }).priceReduction).toBeNull();
  });
});

describe("parseListEntry: description, photos and labels", () => {
  it("takes the description from PublicRemarks", () => {
    expect(pickOf({ PublicRemarks: "A sunny corner unit." }).description).toBe("A sunny corner unit.");
    expect(pickOf({ PublicRemarks: undefined }).description).toBeNull();
  });

  it("gives photos as addresses on this app, in the portal's order, named by their MediaKey", () => {
    const listing = pickOf({}, [
      photo(2, "https://img.example.test/large/b.jpg", { MediaKey: "key-b" }),
      photo(1, "https://img.example.test/large/a.jpg", { MediaKey: "key-a" }),
    ]);
    expect(listing.photos).toEqual([photoAddress("key-a"), photoAddress("key-b")]);
    expect(listing.photos[0]).toBe("/api/realtor-photo?l=0123456789abcdef&p=NOWTEST~1001&m=key-a");
    expect(listing.photoCount).toBe(2);
  });

  it("names a photo without a MediaKey by its place, as #<n>", () => {
    const listing = pickOf({}, [
      photo(1, "https://img.example.test/large/a.jpg"),
      photo(2, "https://img.example.test/large/b.jpg", { MediaKey: "key-b" }),
      photo(3, "https://img.example.test/large/c.jpg"),
    ]);
    expect(listing.photos).toEqual([photoAddress("#0"), photoAddress("key-b"), photoAddress("#2")]);
  });

  it("gives addresses that read back to the list, the portal's property id and the photo key", () => {
    const listing = pickOf({}, [photo(1, "https://img.example.test/large/a.jpg", { MediaKey: "key-a" }), photo(2, "https://img.example.test/large/b.jpg")]);
    expect(listing.photos.map((address) => parsePickPhotoAddress(address))).toEqual([
      { list: LIST_KEY, property: "NOWTEST~1001", photo: "key-a", size: null },
      { list: LIST_KEY, property: "NOWTEST~1001", photo: "#1", size: null },
    ]);
  });

  it("never puts one of the portal's own links on the listing", () => {
    const listing = pickOf({}, [
      photo(1, "https://img.example.test/large/a.jpg", { MediaKey: "key-a", ImageOf: "Kitchen" }),
      photo(2, "http://img.example.test/large/b.jpg"),
    ]);
    const text = JSON.stringify(listing);
    expect(text).not.toContain("img.example.test");
    expect(text).not.toContain("http");
    expect(listing.photos.every((address) => address.startsWith("/api/realtor-photo?"))).toBe(true);
  });

  it("numbers photos without a key by their place among the sorted media, skipped entries included", () => {
    const media1 = [
      photo(2, "https://img.example.test/large/b.jpg", { ImageOf: "Kitchen" }),
      photo(1, "https://img.example.test/large/a.jpg", { ImageOf: "Primary Bathroom" }),
      { MediaType: "Video", Order: 3, Image: { Large: { mediaUrl: "https://img.example.test/large/tour.mp4" } } },
      { MediaType: "Image", Order: 4, Image: {} },
      photo(null, "https://img.example.test/large/z.jpg"),
    ];
    const listing = pickOf({}, media1);
    // Positions count every entry of the sorted media, also the skipped ones.
    expect(listing.photos).toEqual([photoAddress("#0"), photoAddress("#1"), photoAddress("#4")]);
    expect(listing.photoCount).toBe(3);
    expect(listing.photoLabels).toEqual(["bathroom", "kitchen", null]);
  });

  it("has no photos, no photo count and no labels without a linkKey", () => {
    const entry = parseListEntry(portalRow("NOWTEST~1001", {}, [photo(1, "https://img.example.test/large/a.jpg", { ImageOf: "Kitchen", MediaKey: "key-a" })]), {
      listName: TEST_LIST_NAME,
      fetchedAt: NOW,
    });
    expect(entry.kind).toBe("pick");
    const listing = (entry as { kind: "pick"; listing: SourceListing }).listing;
    expect(listing.photos).toEqual([]);
    expect(listing.photoCount).toBe(0);
    expect(listing).not.toHaveProperty("photoLabels");
  });

  it("has no photos, no photo count and no labels with an empty linkKey", () => {
    const entry = parseListEntry(portalRow("NOWTEST~1001", {}, [photo(1, "https://img.example.test/large/a.jpg", { ImageOf: "Kitchen" })]), {
      ...CONTEXT,
      linkKey: "",
    });
    const listing = (entry as { kind: "pick"; listing: SourceListing }).listing;
    expect(listing).toMatchObject({ photos: [], photoCount: 0 });
    expect(listing).not.toHaveProperty("photoLabels");
  });

  it.each([
    ["spaces", "NOWTEST 1001"],
    ["a slash", "NOWTEST/1001"],
    ["a colon", "NOWTEST:1001"],
    ["a leading tilde", "~NOWTEST1001"],
    ["more than 120 characters", `A${"b".repeat(120)}`],
  ])("has no photos when the portal id has %s (it cannot be asked for photos)", (_name, portalId) => {
    const listing = pickOf({}, [photo(1, "https://img.example.test/large/a.jpg", { ImageOf: "Kitchen" })], portalId);
    expect(listing.photos).toEqual([]);
    expect(listing.photoCount).toBe(0);
    expect(listing).not.toHaveProperty("photoLabels");
  });

  it("builds addresses for a numeric portal id", () => {
    const entry = parseListEntry({ id: 123456, property: propertyOf(), media: [photo(1, "https://img.example.test/large/a.jpg", { MediaKey: "k1" })] }, CONTEXT);
    expect(entry.kind === "pick" && entry.listing.photos).toEqual([photoAddress("k1", "123456")]);
  });

  it("keeps photos for the portal id the listing id was hashed from only when that id is itself valid", () => {
    // 120 characters is the longest valid portal id.
    const longest = `A${"b".repeat(119)}`;
    const listing = pickOf({}, [photo(1, "https://img.example.test/large/a.jpg", { MediaKey: "k1" })], longest);
    expect(listing.photos).toEqual([photoAddress("k1", longest)]);
  });

  it("caps the photos at 60", () => {
    const many = Array.from({ length: 65 }, (_, i) => photo(i, `https://img.example.test/large/p${i}.jpg`));
    const listing = pickOf({}, many);
    expect(listing.photos).toHaveLength(60);
    expect(listing.photoCount).toBe(60);
    expect(listing.photos[0]).toBe(photoAddress("#0"));
    expect(listing.photos[59]).toBe(photoAddress("#59"));
  });

  it("gives no photos when media is missing or not a list", () => {
    expect(pickOf({}, []).photos).toEqual([]);
    const entry = parseListEntry({ id: "NOWTEST~1001", property: propertyOf(), media: "nope" }, CONTEXT);
    expect(entry.kind === "pick" && entry.listing.photos).toEqual([]);
    const missing = parseListEntry({ id: "NOWTEST~1001", property: propertyOf() }, CONTEXT);
    expect(missing.kind === "pick" && missing.listing).toMatchObject({ photos: [], photoCount: 0 });
  });

  it("labels photos in step with the photos", () => {
    const labelled = [
      photo(1, "https://img.example.test/large/a.jpg", { ImageOf: "Kitchen" }),
      photo(2, "https://img.example.test/large/b.jpg", { ImageOf: "Primary Bathroom" }),
      photo(3, "https://img.example.test/large/c.jpg", { ImageOf: null }),
      photo(4, "https://img.example.test/large/d.jpg", { ImageOf: "Master Bedroom" }),
      photo(5, "https://img.example.test/large/e.jpg", { ImageOf: "Living Room" }),
      photo(6, "https://img.example.test/large/f.jpg", { ImageOf: "Front of Structure" }),
      photo(7, "https://img.example.test/large/g.jpg", { ImageOf: "Balcony" }),
      photo(8, "https://img.example.test/large/h.jpg", { ImageOf: "Other" }),
    ];
    const listing = pickOf({}, labelled);
    expect(listing.photoLabels).toEqual(["kitchen", "bathroom", null, "bedroom", "living_room", "exterior", "balcony", null]);
    expect(listing.photoLabels).toHaveLength(listing.photos.length);
  });

  it("keeps labels lined up when a photo in between is skipped or repeats its key", () => {
    const labelled = [
      photo(1, "https://img.example.test/large/a.jpg", { ImageOf: "Kitchen", MediaKey: "same" }),
      photo(2, "https://img.example.test/large/a.jpg", { ImageOf: "Bedroom", MediaKey: "same" }),
      { MediaType: "Video", Order: 3, ImageOf: "Bedroom", Image: { Large: { mediaUrl: "https://img.example.test/large/v.jpg" } } },
      photo(4, "https://img.example.test/large/d.jpg", { ImageOf: "Dining Room" }),
    ];
    const listing = pickOf({}, labelled);
    expect(listing.photos).toHaveLength(2);
    expect(listing.photoLabels).toEqual(["kitchen", "dining_room"]);
  });

  it("has no photoLabels at all when no photo has a label", () => {
    const listing = pickOf({}, [photo(1, "https://img.example.test/large/a.jpg"), photo(2, "https://img.example.test/large/b.jpg")]);
    expect(listing.photos).toHaveLength(2);
    expect(listing).not.toHaveProperty("photoLabels");
  });

  it.each([
    ["LivingRoom", "living_room"],
    ["GreatRoom", "living_room"],
    ["FamilyRoom", "living_room"],
    ["FrontOfStructure", "exterior"],
    ["FloorPlan", "floor_plan"],
    ["MasterBedroom", "bedroom"],
    ["PrimaryBathroom", "bathroom"],
    ["DiningRoom", "dining_room"],
    ["Kitchen", "kitchen"],
    ["Balcony", "balcony"],
    ["Other", null],
    ["None", null],
    ["", null],
    ["X", null],
    ["2ndFloor", null],
  ])("labels an ImageOf of %j as %j (enumeration names are spelled out first)", (imageOf, label) => {
    const listing = pickOf({}, [photo(1, "https://img.example.test/large/a.jpg", { ImageOf: imageOf })]);
    expect(listing.photoLabels).toEqual(label === null ? undefined : [label]);
  });
});

describe("portalPhotos", () => {
  const L = (name: string) => `https://photos.example.test/large/${name}.jpg`;
  const M = (name: string) => `https://photos.example.test/medium/${name}.jpg`;
  const keysOf = (input: unknown) => portalPhotos(input).map((p) => p.key);

  it.each([null, undefined, "photos", 5, {}, [], [null, 5, "x", [], {}], [{ Image: 3 }, { Image: { Large: 4 } }]])("gives nothing for %j", (input) => {
    expect(portalPhotos(input)).toEqual([]);
  });

  it("returns key, label, medium and large for each photo", () => {
    expect(portalPhotos([media(1, { key: "k1", imageOf: "Kitchen", medium: M("a"), large: L("a") })])).toEqual([
      { key: "k1", label: "kitchen", medium: M("a"), large: L("a") },
    ]);
  });

  it("keeps a photo that has only a Medium link, or only a Large link, with the other as null", () => {
    expect(portalPhotos([media(1, { key: "m", medium: M("a") }), media(2, { key: "l", large: L("b") })])).toEqual([
      { key: "m", label: null, medium: M("a"), large: null },
      { key: "l", label: null, medium: null, large: L("b") },
    ]);
  });

  it("skips entries with neither a Medium nor a Large https link", () => {
    const entries = [
      media(1, { key: "none" }),
      { Order: 2, MediaKey: "nullimage", Image: null },
      { Order: 3, MediaKey: "empty", Image: { Medium: { mediaUrl: "" }, Large: { mediaUrl: "   " } } },
      { Order: 4, MediaKey: "ftp", Image: { Medium: { mediaUrl: "ftp://photos.example.test/a.jpg" } } },
      { Order: 5, MediaKey: "relative", Image: { Medium: { mediaUrl: "/a.jpg" } } },
      { Order: 6, MediaKey: "number", Image: { Medium: { mediaUrl: 5 } } },
      media(7, { key: "ok", medium: M("ok") }),
    ];
    expect(keysOf(entries)).toEqual(["ok"]);
  });

  it("upgrades http and protocol-relative links to https", () => {
    const [first, second] = portalPhotos([
      media(1, { key: "a", medium: "http://photos.example.test/medium/a.jpg", large: "http://photos.example.test/large/a.jpg" }),
      media(2, { key: "b", medium: "//photos.example.test/medium/b.jpg" }),
    ]);
    expect(first).toMatchObject({ medium: "https://photos.example.test/medium/a.jpg", large: "https://photos.example.test/large/a.jpg" });
    expect(second.medium).toBe("https://photos.example.test/medium/b.jpg");
  });

  it("drops a link longer than 2000 characters and keeps the photo when the other link is fine", () => {
    const long = `https://photos.example.test/${"x".repeat(2_000)}.jpg`;
    expect(portalPhotos([media(1, { key: "a", medium: long, large: L("a") })])).toEqual([{ key: "a", label: null, medium: null, large: L("a") }]);
    expect(portalPhotos([media(1, { key: "a", medium: long })])).toEqual([]);
    const exactly = `https://photos.example.test/${"x".repeat(2_000 - "https://photos.example.test/".length)}`;
    expect(exactly).toHaveLength(2_000);
    expect(portalPhotos([media(1, { key: "a", medium: exactly })])).toHaveLength(1);
  });

  it.each(["Video", "video/mp4", "PDF", "Document", "VirtualTour", "3D Tour", "Floorplan PDF"])("skips media of type %j even with an image link", (type) => {
    expect(keysOf([media(1, { key: "a", type, medium: M("a") })])).toEqual([]);
  });

  it.each(["Image", "Photo", "", null])("does not skip media of type %j", (type) => {
    const entry = { ...media(1, { key: "a", medium: M("a") }), MediaType: type };
    expect(keysOf([entry])).toEqual(["a"]);
  });

  describe("order", () => {
    it("sorts by Order, whatever order the portal sent them in", () => {
      expect(keysOf([media(3, { key: "c", medium: M("c") }), media(1, { key: "a", medium: M("a") }), media(2, { key: "b", medium: M("b") })])).toEqual(["a", "b", "c"]);
    });

    it("puts Order 0 first and reads an Order quoted as text", () => {
      const entries = [media(5, { key: "five", medium: M("5") }), { ...media(null, { key: "text", medium: M("t") }), Order: "2" }, media(0, { key: "zero", medium: M("0") })];
      expect(keysOf(entries)).toEqual(["zero", "text", "five"]);
    });

    it("keeps entries without an Order after the rest, in the order they came", () => {
      const entries = [media(null, { key: "x", medium: M("x") }), media(2, { key: "b", medium: M("b") }), media(null, { key: "y", medium: M("y") }), media(1, { key: "a", medium: M("a") })];
      expect(keysOf(entries)).toEqual(["a", "b", "x", "y"]);
    });

    it("keeps entries with the same Order in the order they came", () => {
      const entries = [media(1, { key: "p", medium: M("p") }), media(1, { key: "q", medium: M("q") }), media(1, { key: "r", medium: M("r") })];
      expect(keysOf(entries)).toEqual(["p", "q", "r"]);
    });

    it("keeps the portal's order when no entry has an Order", () => {
      expect(keysOf([media(null, { key: "b", medium: M("b") }), media(null, { key: "a", medium: M("a") })])).toEqual(["b", "a"]);
    });
  });

  describe("keys", () => {
    it.each(["k1", "a.b_c-d~e", "0f3a9c", "X".repeat(80)])("uses a MediaKey of %j as the key", (key) => {
      expect(keysOf([media(1, { key, medium: M("a") })])).toEqual([key]);
    });

    it("trims a MediaKey and accepts a whole number", () => {
      expect(keysOf([{ ...media(1, { medium: M("a") }), MediaKey: "  k1  " }, { ...media(2, { medium: M("b") }), MediaKey: 12345 }])).toEqual(["k1", "12345"]);
    });

    it.each([
      ["a space", "key one"],
      ["a slash", "a/b"],
      ["a leading dot", ".hidden"],
      ["a question mark", "a?b"],
      ["an ampersand", "a&b"],
      ["a leading #", "#7"],
      ["more than 80 characters", "X".repeat(81)],
      ["non-ASCII letters", "k\u00e9y"],
    ])("falls back to the place when the MediaKey has %s", (_name, key) => {
      expect(keysOf([media(1, { key, medium: M("a") })])).toEqual(["#0"]);
    });

    it.each([null, "", "   ", {}, [], true, 1.5])("falls back to the place when the MediaKey is %j", (key) => {
      expect(keysOf([{ ...media(1, { medium: M("a") }), MediaKey: key }])).toEqual(["#0"]);
    });

    it("counts the place among the sorted media, skipped entries included", () => {
      const entries = [
        { ...media(1, { medium: M("v") }), MediaType: "Video" },
        media(2, { medium: M("b") }),
        media(3, {}),
        media(null, { medium: M("z") }),
        media(0, { medium: M("first") }),
      ];
      // Sorted: first(0) #0, video(1) #1, b(2) #2, empty(3) #3, z(none) #4. The video and the empty one are skipped.
      expect(keysOf(entries)).toEqual(["#0", "#2", "#4"]);
    });

    it("drops a photo whose key an earlier photo (in the sorted order) already has", () => {
      const entries = [
        media(3, { key: "dup", imageOf: "Bedroom", medium: M("third") }),
        media(1, { key: "dup", imageOf: "Kitchen", medium: M("first") }),
        media(2, { key: "other", medium: M("second") }),
      ];
      expect(portalPhotos(entries)).toEqual([
        { key: "dup", label: "kitchen", medium: M("first"), large: null },
        { key: "other", label: null, medium: M("second"), large: null },
      ]);
    });

    it("does not drop two photos with the same picture when their keys differ", () => {
      expect(keysOf([media(1, { medium: M("a") }), media(2, { medium: M("a") })])).toEqual(["#0", "#1"]);
    });
  });

  it("caps the photos at 60, keeping the first 60 by Order", () => {
    const entries = Array.from({ length: 70 }, (_, i) => media(70 - i, { key: `k${70 - i}`, medium: M(String(i)) }));
    const photos = portalPhotos(entries);
    expect(photos).toHaveLength(60);
    expect(photos[0].key).toBe("k1");
    expect(photos[59].key).toBe("k60");
  });

  it("does not count skipped entries against the cap", () => {
    const entries = [...Array.from({ length: 10 }, (_, i) => media(i, { key: `skip${i}` })), ...Array.from({ length: 60 }, (_, i) => media(100 + i, { key: `k${i}`, medium: M(String(i)) }))];
    expect(portalPhotos(entries)).toHaveLength(60);
  });

  it("derives labels from the spelled-out ImageOf", () => {
    const labels = portalPhotos([
      media(1, { key: "a", imageOf: "LivingRoom", medium: M("a") }),
      media(2, { key: "b", imageOf: "FloorPlan", medium: M("b") }),
      media(3, { key: "c", imageOf: "Other", medium: M("c") }),
    ]).map((photo) => photo.label);
    expect(labels).toEqual(["living_room", "floor_plan", null]);
  });

  it("does not modify the media it is given", () => {
    const entries = [media(2, { key: "b", medium: M("b") }), media(1, { key: "a", medium: "http://photos.example.test/medium/a.jpg" })];
    const before = JSON.stringify(entries);
    portalPhotos(entries);
    expect(JSON.stringify(entries)).toBe(before);
  });
});

describe("spelledOut", () => {
  it.each([
    ["MaintenanceGrounds", "Maintenance grounds"],
    ["ThreeOrMore", "Three or more"],
    ["HVACSystem", "HVAC system"],
    ["ForcedAir", "Forced air"],
    ["InUnit", "In unit"],
    ["RealEstateOwned", "Real estate owned"],
    ["HUDOwned", "HUD owned"],
    ["MLSNumber", "MLS number"],
    ["Floor2Plan", "Floor2 plan"],
  ])("spells %s out as %s", (text, expected) => {
    expect(spelledOut(text)).toBe(expected);
  });

  it.each([
    ["text that is already words", "Forced Air"],
    ["lower-case words", "central air"],
    ["a single word", "Kitchen"],
    ["a single capital", "A"],
    ["a short word", "Ab"],
    ["all capitals", "HVAC"],
    ["capitals and digits", "ABC123"],
    ["text with a hyphen", "Semi-Annually"],
    ["text with punctuation", "A/C Unit"],
    ["a word that starts in lower case", "iPhone"],
    ["text that starts with a digit", "2ndFloor"],
    ["the empty string", ""],
  ])("leaves %s alone", (_name, text) => {
    expect(spelledOut(text)).toBe(text);
  });
});

describe("parseListEntry: data sheet, notices and tags", () => {
  const bare = { AssociationFee: undefined, AssociationFeeFrequency: undefined };

  it("writes a data sheet line for a list-valued field", () => {
    const listing = pickOf({ ...bare, Heating: ["Forced Air", "Natural Gas"] });
    expect(listing.dataSheet).toContain("Heating: Forced Air; Natural Gas");
  });

  it("splits a comma-separated string field", () => {
    const listing = pickOf({ ...bare, Cooling: "Central Air, Ceiling Fan(s)" });
    expect(listing.dataSheet).toContain("Cooling: Central Air; Ceiling Fan(s)");
  });

  it("leaves out placeholders and repeats", () => {
    const listing = pickOf({ ...bare, Appliances: ["Range", "none", "range", "N/A", "Dishwasher"], Flooring: ["None"] });
    expect(listing.dataSheet).toContain("Appliances: Range; Dishwasher");
    expect(listing.dataSheet?.some((line) => line.startsWith("Flooring"))).toBe(false);
  });

  it("states the tax year only next to a tax amount", () => {
    expect(pickOf({ ...bare, TaxYear: 2025, TaxAnnualAmount: 3_200 }).dataSheet).toContain("Tax year: 2025");
    expect(pickOf({ ...bare, TaxYear: 2025, TaxAnnualAmount: undefined }).dataSheet).toBeUndefined();
  });

  it("states a flood zone only when the listing says so", () => {
    expect(pickOf({ ...bare, FloodZoneYN: true, FloodZoneDesignation: "AE" }).dataSheet).toContain("Flood zone: yes, as stated on the listing (AE)");
    expect(pickOf({ ...bare, FloodZoneYN: false, FloodZoneDesignation: "AE" }).dataSheet).toBeUndefined();
  });

  it("has no dataSheet key when there is nothing to put on it", () => {
    expect(pickOf(bare)).not.toHaveProperty("dataSheet");
  });

  it("has no notices key when nothing applies", () => {
    expect(pickOf()).not.toHaveProperty("notices");
  });

  it.each([
    [{ SeniorCommunityYN: true }, ["55+ community"]],
    [{ SpecialListingConditions: ["Foreclosure"] }, ["Foreclosure"]],
    [{ SpecialListingConditions: "REO, Bank Owned" }, ["Foreclosure"]],
    [{ SpecialListingConditions: ["Short Sale"] }, ["Short sale"]],
    [{ SpecialListingConditions: ["Auction"] }, ["Auction"]],
    [{ NewConstructionYN: true }, ["New construction"]],
    [
      { SeniorCommunityYN: true, SpecialListingConditions: ["Foreclosure", "Short Sale", "Auction"], NewConstructionYN: true },
      ["55+ community", "Foreclosure", "Short sale", "Auction", "New construction"],
    ],
    [{ SeniorCommunityYN: false, NewConstructionYN: false }, undefined],
    [{ SeniorCommunityYN: "true" }, undefined],
  ])("notices for %j", (property, expected) => {
    expect(pickOf(property).notices).toEqual(expected);
  });

  it("tags central air, garage and fireplace where the record says so", () => {
    const listing = pickOf({ Cooling: ["Central Air"], GarageSpaces: 1, FireplacesTotal: 1 });
    expect(listing.features).toEqual(["central_air", "garage_1_or_more", "fireplace"]);
  });

  it("tags two or more garage spaces as garage_2_or_more only", () => {
    expect(pickOf({ GarageSpaces: 2 }).features).toEqual(["garage_2_or_more"]);
    expect(pickOf({ GarageSpaces: 3 }).features).toEqual(["garage_2_or_more"]);
  });

  it("gives no tags for a bare record", () => {
    expect(pickOf({ Cooling: undefined, GarageSpaces: 0, FireplacesTotal: 0 }).features).toEqual([]);
  });
});

describe("parseListEntry: enumeration names and other shapes of the real records", () => {
  const bare = { AssociationFee: undefined, AssociationFeeFrequency: undefined };
  const sheet = (property: Record<string, unknown>) => pickOf({ ...bare, ...property }).dataSheet;

  describe("county", () => {
    it("accepts a list of one as well as a string", () => {
      expect(pickOf({ CountyOrParish: ["Lake"] }).address.county).toBe("Lake");
      expect(pickOf({ CountyOrParish: "Lake" }).address.county).toBe("Lake");
    });

    it("takes the first of several, and nothing from an empty list or a placeholder", () => {
      expect(pickOf({ CountyOrParish: ["Lake", "Geauga"] }).address.county).toBe("Lake");
      expect(pickOf({ CountyOrParish: [] }).address.county).toBeNull();
      expect(pickOf({ CountyOrParish: ["None"] }).address.county).toBeNull();
      expect(pickOf({ CountyOrParish: [null] }).address.county).toBeNull();
    });
  });

  describe("property type", () => {
    it.each([
      ["SingleFamilyResidence", "single_family", "Single family residence"],
      ["StockCooperative", "coop", "Stock cooperative"],
      ["ManufacturedHome", "mobile", "Manufactured home"],
    ])("spells PropertySubType %s out and reads it as %s", (subType, type, raw) => {
      const listing = pickOf({ PropertySubType: subType });
      expect(listing.propertyType).toBe(type);
      expect(listing.rawPropertyType).toBe(raw);
    });

    it("shows the text of the field that settled the type, not the first field", () => {
      const listing = pickOf({ PropertySubType: "Residential", CommonInterest: "Condominium", PropertyType: "Residential" });
      expect(listing.propertyType).toBe("condo");
      expect(listing.rawPropertyType).toBe("Condominium");
    });

    it("lets StructureType settle the type, and reads a list-valued one", () => {
      const listing = pickOf({ PropertySubType: undefined, CommonInterest: undefined, StructureType: ["Townhouse"], PropertyType: "Residential" });
      expect(listing.propertyType).toBe("townhouse");
      expect(listing.rawPropertyType).toBe("Townhouse");
    });

    it("recognises a kind of home inside longer wording", () => {
      const listing = pickOf({ PropertySubType: "LowRiseCondoUnit" });
      expect(listing.propertyType).toBe("condo");
      expect(listing.rawPropertyType).toBe("Low rise condo unit");
    });

    it("for type other shows PropertySubType, then PropertyType, then CommonInterest, then StructureType", () => {
      const all = { PropertySubType: "Special", PropertyType: "Residential", CommonInterest: "Freehold", StructureType: "Stacked" };
      const listing = (overrides: Record<string, unknown>) => pickOf({ ...all, ...overrides });
      expect(listing({}).propertyType).toBe("other");
      expect(listing({}).rawPropertyType).toBe("Special");
      expect(listing({ PropertySubType: undefined }).rawPropertyType).toBe("Residential");
      expect(listing({ PropertySubType: undefined, PropertyType: undefined }).rawPropertyType).toBe("Freehold");
      expect(listing({ PropertySubType: undefined, PropertyType: undefined, CommonInterest: undefined }).rawPropertyType).toBe("Stacked");
    });

    it("has a null rawPropertyType when no type field says anything", () => {
      const listing = pickOf({ PropertySubType: undefined, PropertyType: undefined, CommonInterest: undefined, StructureType: undefined });
      expect(listing.propertyType).toBe("other");
      expect(listing.rawPropertyType).toBeNull();
    });

    it("spells out the raw text when the type is other, too", () => {
      expect(pickOf({ PropertySubType: "SpecialUse", PropertyType: undefined }).rawPropertyType).toBe("Special use");
    });
  });

  describe("data sheet: enumeration items", () => {
    it("spells out each item of a list", () => {
      expect(sheet({ AssociationFeeIncludes: ["MaintenanceGrounds", "Insurance", "ThreeOrMore"] })).toContain(
        "Association fee includes: Maintenance grounds; Insurance; Three or more",
      );
      expect(sheet({ Heating: ["ForcedAir"], Cooling: ["CentralAir"] })).toEqual(["Heating: Forced air", "Cooling: Central air"]);
    });

    it("spells out each item of a comma-separated string", () => {
      expect(sheet({ Appliances: "RangeOven, HVACSystem" })).toContain("Appliances: Range oven; HVAC system");
    });

    it("leaves items that are already words, all capitals or a single word as they are", () => {
      expect(sheet({ Heating: ["Forced Air", "HVAC", "Gas"] })).toEqual(["Heating: Forced Air; HVAC; Gas"]);
    });

    it("drops an item that repeats once spelled out", () => {
      expect(sheet({ Heating: ["ForcedAir", "Forced air", "forced AIR"] })).toEqual(["Heating: Forced air"]);
    });
  });

  describe("data sheet: entry level", () => {
    const level = (property: Record<string, unknown>) => sheet(property)?.find((line) => line.startsWith("Entry level"));

    it("is stated when the building has at least that many floors", () => {
      expect(level({ EntryLevel: 2, StoriesTotal: 3 })).toBe("Entry level: 2");
      expect(level({ EntryLevel: 3, StoriesTotal: 3 })).toBe("Entry level: 3");
      expect(level({ EntryLevel: 1, Stories: 1 })).toBe("Entry level: 1");
    });

    it("compares with the larger of Stories and StoriesTotal", () => {
      expect(level({ EntryLevel: 4, Stories: 4, StoriesTotal: 2 })).toBe("Entry level: 4");
      expect(level({ EntryLevel: 4, Stories: 2, StoriesTotal: 4 })).toBe("Entry level: 4");
      expect(level({ EntryLevel: 5, Stories: 2, StoriesTotal: 4 })).toBeUndefined();
    });

    it.each([
      ["a unit number in a two-story building", { EntryLevel: 1908, StoriesTotal: 2 }],
      ["one more than the floors", { EntryLevel: 3, StoriesTotal: 2 }],
      ["a building whose height is not stated", { EntryLevel: 2 }],
      ["zero", { EntryLevel: 0, StoriesTotal: 3 }],
      ["a negative number", { EntryLevel: -1, StoriesTotal: 3 }],
      ["a fraction", { EntryLevel: 1.5, StoriesTotal: 3 }],
      ["a word", { EntryLevel: "Ground", StoriesTotal: 3 }],
      ["a list", { EntryLevel: [2], StoriesTotal: 3 }],
    ])("is left out for %s", (_name, property) => {
      expect(level(property)).toBeUndefined();
    });

    it("reads a level quoted as a number", () => {
      expect(level({ EntryLevel: "2", StoriesTotal: 4 })).toBe("Entry level: 2");
    });

    it("comes between Levels and Laundry", () => {
      expect(sheet({ Levels: ["Two"], EntryLevel: 1, StoriesTotal: 2, LaundryFeatures: ["InUnit"] })).toEqual(["Levels: Two", "Entry level: 1", "Laundry: In unit"]);
    });
  });

  describe("data sheet: pets", () => {
    it.each([[["No"]], ["No"], [["no "]], [["NO"]]])("states %j as Pets: No", (pets) => {
      expect(sheet({ PetsAllowed: pets })).toEqual(["Pets: No"]);
    });

    it("states what is allowed", () => {
      expect(sheet({ PetsAllowed: ["Yes"] })).toEqual(["Pets: Yes"]);
      expect(sheet({ PetsAllowed: ["CatsAllowed", "DogsAllowed"] })).toEqual(["Pets: Cats allowed; Dogs allowed"]);
    });

    it.each([[[]], [["N/A"]], [["None"]], [null], [undefined]])("has no line for %j", (pets) => {
      expect(sheet({ PetsAllowed: pets })).toBeUndefined();
    });

    it("still drops No for every other field", () => {
      expect(sheet({ Heating: ["No"], PoolFeatures: ["No"] })).toBeUndefined();
    });
  });

  describe("data sheet: sale conditions", () => {
    it("leaves a standard sale out", () => {
      expect(sheet({ SpecialListingConditions: ["Standard"] })).toBeUndefined();
      expect(sheet({ SpecialListingConditions: "standard" })).toBeUndefined();
    });

    it("states anything else, spelled out", () => {
      expect(sheet({ SpecialListingConditions: ["ShortSale"] })).toEqual(["Sale conditions: Short sale"]);
      expect(sheet({ SpecialListingConditions: ["Standard", "ProbateListing", "Auction"] })).toEqual(["Sale conditions: Probate listing; Auction"]);
    });

    it("follows the fee lines and comes before the rest of the sheet", () => {
      const listing = pickOf({
        AssociationFee: 250,
        AssociationFeeFrequency: "Monthly",
        AssociationFee2: 100,
        AssociationFee2Frequency: "Quarterly",
        SpecialListingConditions: ["RealEstateOwned"],
        Heating: ["ForcedAir"],
      });
      expect(listing.dataSheet).toEqual([
        "Association fee: $250 monthly",
        "Second association fee: $100 quarterly",
        "Sale conditions: Real estate owned",
        "Heating: Forced air",
      ]);
    });
  });

  describe("association fee lines", () => {
    const fees = (property: Record<string, unknown>) => pickOf({ AssociationFee: undefined, AssociationFeeFrequency: undefined, AssociationFee2: undefined, AssociationFee2Frequency: undefined, ...property });

    it("labels the first fee actually charged as the association fee, even when it is the second field", () => {
      const listing = fees({ AssociationFee: 0, AssociationFeeFrequency: "Monthly", AssociationFee2: 120, AssociationFee2Frequency: "Monthly" });
      expect(listing.dataSheet).toEqual(["Association fee: $120 monthly"]);
      expect(listing.hoaFeeMonthly).toBe(120);
    });

    it("labels a lone second fee the association fee", () => {
      const listing = fees({ AssociationFee2: 600, AssociationFee2Frequency: "Annually" });
      expect(listing.dataSheet).toEqual(["Association fee: $600 annually"]);
      expect(listing.hoaFeeMonthly).toBe(50);
    });

    it("calls the second charged fee the second association fee", () => {
      const listing = fees({ AssociationFee: 250, AssociationFeeFrequency: "Monthly", AssociationFee2: 100, AssociationFee2Frequency: "Quarterly" });
      expect(listing.dataSheet).toEqual(["Association fee: $250 monthly", "Second association fee: $100 quarterly"]);
    });

    it("gives no monthly total when one of two charged fees does not say how often", () => {
      const listing = fees({ AssociationFee: 250, AssociationFeeFrequency: "Monthly", AssociationFee2: 100 });
      expect(listing.dataSheet).toEqual(["Association fee: $250 monthly", "Second association fee: $100 (the listing does not say how often)"]);
      // $250 a month would leave the second fee out and understate the cost.
      expect(listing.hoaFeeMonthly).toBeNull();
    });

    it("gives no monthly total either when it is the first of two fees that has no period", () => {
      const listing = fees({ AssociationFee: 400, AssociationFee2: 120, AssociationFee2Frequency: "Monthly" });
      expect(listing.dataSheet).toEqual(["Association fee: $400 (the listing does not say how often)", "Second association fee: $120 monthly"]);
      expect(listing.hoaFeeMonthly).toBeNull();
    });

    it("writes the frequency in lower case, whatever case it came in", () => {
      expect(fees({ AssociationFee: 100, AssociationFeeFrequency: "MONTHLY" }).dataSheet).toEqual(["Association fee: $100 monthly"]);
      expect(fees({ AssociationFee: 100, AssociationFeeFrequency: "Semi-Annually" }).dataSheet).toEqual(["Association fee: $100 semi-annually"]);
      expect(fees({ AssociationFee: 100, AssociationFeeFrequency: "Quarterly" }).dataSheet).toEqual(["Association fee: $100 quarterly"]);
    });

    it("quotes a second fee without a frequency as the association fee when it is the only one", () => {
      const listing = fees({ AssociationFee2: 75 });
      expect(listing.dataSheet).toEqual(["Association fee: $75 (the listing does not say how often)"]);
      expect(listing.hoaFeeMonthly).toBeNull();
    });

    it("does not make a no-fee second field a fee, nor a monthly 0", () => {
      const listing = fees({ AssociationFee2: 0, AssociationFee2Frequency: "Monthly" });
      expect(listing.dataSheet).toBeUndefined();
      expect(listing.hoaFeeMonthly).toBeNull();
    });

    it("ignores a negative fee", () => {
      const listing = fees({ AssociationFee: -50, AssociationFeeFrequency: "Monthly", AssociationFee2: 100, AssociationFee2Frequency: "Monthly" });
      expect(listing.dataSheet).toEqual(["Association fee: $100 monthly"]);
    });
  });

  describe("notices and tags", () => {
    it.each([
      [["ShortSale"], ["Short sale"]],
      [["RealEstateOwned"], ["Foreclosure"]],
      [["Auction"], ["Auction"]],
      [["HUDOwned"], ["Foreclosure"]],
      [["BankOwned"], ["Foreclosure"]],
      [["NoticeOfDefault"], ["Foreclosure"]],
      [["ShortSale", "RealEstateOwned", "Auction"], ["Foreclosure", "Short sale", "Auction"]],
      [["Standard"], undefined],
      [["ProbateListing"], undefined],
    ])("notices for SpecialListingConditions %j are %j", (conditions, expected) => {
      expect(pickOf({ SpecialListingConditions: conditions }).notices).toEqual(expected);
    });

    it("tags laundry in the unit from the enumeration name and from words", () => {
      expect(pickOf({ LaundryFeatures: ["InUnit"] }).features).toEqual(["laundry_in_unit"]);
      expect(pickOf({ LaundryFeatures: ["In Unit"] }).features).toEqual(["laundry_in_unit"]);
      expect(pickOf({ LaundryFeatures: "In-Unit" }).features).toEqual(["laundry_in_unit"]);
      expect(pickOf({ LaundryFeatures: ["WasherHookup", "InBasement"] }).features).toEqual([]);
      expect(pickOf({ LaundryFeatures: undefined }).features).toEqual([]);
    });

    it("tags central air from the enumeration name", () => {
      expect(pickOf({ Cooling: ["CentralAir"] }).features).toEqual(["central_air"]);
      expect(pickOf({ Cooling: ["WallUnits"] }).features).toEqual([]);
    });

    it("lists tags in a fixed order", () => {
      const listing = pickOf({ Cooling: ["CentralAir"], GarageSpaces: 2, FireplacesTotal: 1, LaundryFeatures: ["InUnit"], PoolFeatures: ["Community"], Basement: ["Finished"] });
      expect(listing.features).toEqual(["central_air", "garage_2_or_more", "fireplace", "laundry_in_unit", "community_swimming_pool", "basement"]);
    });

    it("tags a basement unless the field says there is none", () => {
      expect(pickOf({ Basement: ["Full"] }).features).toEqual(["basement"]);
      expect(pickOf({ Basement: ["None"] }).features).toEqual([]);
      expect(pickOf({ Basement: ["Slab"] }).features).toEqual([]);
      expect(pickOf({ Basement: ["CrawlSpace"] }).features).toEqual([]);
    });
  });
});

describe("parseListEntry: robustness", () => {
  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "Active"],
    ["a number", 42],
    ["true", true],
    ["an empty object", {}],
    ["an empty array", []],
    ["an array of rows", [portalRow("NOWTEST~1001")]],
    ["a row whose property is a string", { id: "NOWTEST~1001", property: "Active" }],
    ["a row whose property is an array", { id: "NOWTEST~1001", property: [propertyOf()] }],
    ["a row whose property is null", { id: "NOWTEST~1001", property: null }],
    ["a row whose media is an object", { id: "NOWTEST~1001", property: propertyOf(), media: {} }],
    ["a row whose media holds junk", { id: "NOWTEST~1001", property: propertyOf(), media: [null, 5, "x", [], { Image: 3 }, { Image: { Large: 4 } }] }],
  ])("does not throw on %s", (_name, row) => {
    expect(() => parseListEntry(row, CONTEXT)).not.toThrow();
    expect(["pick", "sold", "off_market", "unusable", "unknown"]).toContain(parseListEntry(row, CONTEXT).kind);
  });

  it("calls an empty object unknown", () => {
    expect(parseListEntry({}, CONTEXT)).toEqual({ kind: "unknown" });
    expect(parseListEntry(null, CONTEXT)).toEqual({ kind: "unknown" });
  });

  const WRONG_TYPES: [string, unknown][] = [
    ["null", null],
    ["a number", 5],
    ["a negative number", -7],
    ["NaN", Number.NaN],
    ["a word", "x"],
    ["an object", {}],
    ["a list of junk", [null, 3, {}, "x"]],
    ["true", true],
    ["a huge string", "x".repeat(10_000)],
  ];

  it.each(Object.keys(propertyOf()))("does not throw when %s has the wrong type", (field) => {
    for (const [, wrong] of WRONG_TYPES) {
      const row = { id: "NOWTEST~1001", property: propertyOf({ [field]: wrong }), media: [] };
      expect(() => parseListEntry(row, CONTEXT)).not.toThrow();
    }
  });

  it("does not throw when other fields the parser reads have the wrong type", () => {
    const fields = [
      "StreetDirPrefix", "StreetDirSuffix", "BuildingName", "StructureType", "CommonInterest", "BathroomsTotalInteger",
      "AboveGradeFinishedArea", "BuildingAreaTotal", "LotSizeSquareFeet", "LotSizeAcres", "Stories", "StoriesTotal", "GarageSpaces",
      "AssociationFee2", "AssociationFee2Frequency", "TaxAnnualAmount", "TaxYear", "ListingContractDate", "DaysOnMarket",
      "PreviousListPrice", "Heating", "Cooling", "Basement", "Levels", "FireplacesTotal", "SeniorCommunityYN", "NewConstructionYN",
      "SpecialListingConditions", "FloodZoneYN", "FloodZoneDesignation", "ClosePrice",
    ];
    for (const field of fields) {
      for (const [, wrong] of WRONG_TYPES) {
        const row = { id: "NOWTEST~1001", property: propertyOf({ [field]: wrong }), media: [] };
        expect(() => parseListEntry(row, CONTEXT), `${field}`).not.toThrow();
      }
    }
  });

  it("does not throw when the row id has the wrong type", () => {
    for (const id of [null, {}, [], true, Number.NaN, 1.5, "x".repeat(5_000)]) {
      expect(() => parseListEntry({ id, property: propertyOf() }, CONTEXT)).not.toThrow();
    }
  });

  it("does not mutate the row", () => {
    const row = portalRow("NOWTEST~1001", { Heating: ["Forced Air"] }, [photo(1, "http://img.example.test/large/a.jpg")]);
    const before = JSON.stringify(row);
    parseListEntry(row, CONTEXT);
    expect(JSON.stringify(row)).toBe(before);
  });
});
