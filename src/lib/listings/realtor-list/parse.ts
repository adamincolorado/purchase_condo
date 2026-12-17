/**
 * Turns one record of a OneHome shared list into what the app works with: a
 * listing like any other source's when the property is still for sale, or
 * just the reason it is left out (sold, off the market, not usable).
 *
 * The records follow the real-estate industry's RESO field names
 * (StandardStatus, ListPrice, PublicRemarks ...). Every field is read through
 * the guarded accessors, so a missing or renamed one becomes "unknown"
 * rather than a wrong value. Pure: no I/O.
 */
import { sha256Hex } from "../../signing";
import type { ListingStatus, PropertyType } from "../../types";
import { isValidLatLng } from "../geo";
import { asArray, asBoolean, asId, asNumber, asPositive, asString, at } from "../json";
import { classifyPropertyType } from "../property-types";
import { daysSince, httpsUrl, isoDate } from "../realtor/parse";
import type { SourceListing } from "../source";
import { isPickPhotoKey, isPortalPropertyId, pickPhotoAddress } from "./photo-address";

export type ListEntry =
  /** Still for sale: shown, and analyzed like any other listing. */
  | { kind: "pick"; listing: SourceListing }
  | { kind: "sold" }
  /** Under contract, withdrawn, expired, a rental: not something to buy today. */
  | { kind: "off_market" }
  /** For sale, but without an id or an asking price it cannot be shown. */
  | { kind: "unusable" }
  /** The record does not say what state the listing is in. */
  | { kind: "unknown" };

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

type Availability = "for_sale" | "coming_soon" | "sold" | "off_market" | "unknown";

function letters(value: string | null): string {
  return (value ?? "").toLowerCase().replace(/[^a-z]/g, "");
}

/** "Closed" is the industry's word for sold; some boards write "Sold", and a leased home is as gone as a sold one. */
const SOLD = /sold|closed|leased|rented/;
/**
 * Any of these means a buyer cannot simply make an offer today. Boards word
 * "a seller has already said yes to someone" in many ways: under agreement,
 * accepted offer, active with offer, deposit taken, bumpable, first right of
 * refusal, application received.
 */
const NOT_AVAILABLE =
  /pend|conting|contract|expir|withdr|cancel|hold|terminat|offmarket|delet|incomplete|kickout|backup|option|agree|accept|offer|deposit|bump|refus|applic/;
/** Ways of saying "on the market". */
const AVAILABLE: ReadonlySet<string> = new Set([
  "active",
  "new",
  "newlisting",
  "firstlook",
  "backonmarket",
  "pricechange",
  "pricereduced",
  "priceincrease",
  "extended",
  "reactivated",
]);

/**
 * The standard status decides; the board's own status can only veto it. A
 * listing counts as for sale when nothing about it says otherwise - the
 * owner asked for sold properties never to show, so doubt means "left out".
 */
export function availabilityOf(standardStatus: string | null, mlsStatus: string | null): Availability {
  const standard = letters(standardStatus);
  const local = letters(mlsStatus);
  if (standard === "" && local === "") return "unknown";
  if (SOLD.test(standard) || SOLD.test(local)) return "sold";
  if (NOT_AVAILABLE.test(standard) || NOT_AVAILABLE.test(local)) return "off_market";
  const main = standard || local;
  if (main === "comingsoon") return "coming_soon";
  if (AVAILABLE.has(main) || main.startsWith("active")) return "for_sale";
  return "unknown";
}

// ---------------------------------------------------------------------------
// Small readers
// ---------------------------------------------------------------------------

function oneLine(value: unknown, maxChars: number): string | null {
  const text = asString(value)?.replace(/\s+/g, " ");
  if (!text) return null;
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text;
}

/** What boards type when a field does not apply. */
const PLACEHOLDER = /^(none|n\/?a|na|no|other|unknown|not applicable|see remarks|tbd|0)$/i;

function meaningful(value: unknown, maxChars: number): string | null {
  const text = oneLine(value, maxChars);
  return text && !PLACEHOLDER.test(text) ? text : null;
}

/**
 * Boards that follow the industry's data dictionary to the letter send its
 * enumeration names: "MaintenanceGrounds", "ForcedAir", "ThreeOrMore". Those
 * are spelled out; anything that is already words is left alone.
 */
export function spelledOut(text: string): string {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(text) || !/[a-z]/.test(text) || !/.[A-Z]/.test(text)) return text;
  const words = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(" ");
  // Sentence case, except words that are all capitals ("HVAC").
  return words.map((word, index) => (index === 0 || /^[A-Z0-9]+$/.test(word) ? word : word.toLowerCase())).join(" ");
}

/** A multi-select field arrives as a list of strings, or as one comma-separated string. */
function items(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : (asString(value)?.split(",") ?? []);
  const out: string[] = [];
  for (const item of raw) {
    const plain = meaningful(item, 80);
    const text = plain === null ? null : spelledOut(plain);
    if (text && !out.some((seen) => seen.toLowerCase() === text.toLowerCase())) out.push(text);
  }
  return out.slice(0, 20);
}

/** Some boards send a single value as a list of one. */
function single(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

function wholeNumber(value: unknown, min: number, max: number): number | null {
  const n = asNumber(value);
  return n !== null && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function dollars(amount: number): string {
  return `$${Math.round(amount).toLocaleString("en-US")}`;
}

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

const ID_OK = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,119}$/;

/** The app's id for a list entry. Portal ids that would not fit the app's id rules are hashed. */
export function pickId(portalId: string): string {
  return `onehome:${ID_OK.test(portalId) ? portalId : `x${sha256Hex(portalId).slice(0, 24)}`}`;
}

const UNIT_HAS_DESIGNATOR = /^(#|unit|apt|apartment|suite|ste|bldg|building|lot|spc|space|fl|floor)\b/i;

function addressOf(property: unknown): SourceListing["address"] {
  const street = ["StreetNumber", "StreetDirPrefix", "StreetName", "StreetSuffix", "StreetDirSuffix"]
    .map((field) => oneLine(at(property, field), 60))
    .filter((part): part is string => part !== null);
  // Without a street name there is no address to show: the seller has asked for it to be withheld.
  const line = oneLine(at(property, "StreetName"), 60) ? street.join(" ") : "Address not disclosed";
  const unit = meaningful(at(property, "UnitNumber"), 30);
  const zip = /^\s*(\d{5})/.exec(asString(at(property, "PostalCode")) ?? "")?.[1] ?? "";
  return {
    line,
    unit: unit === null ? null : UNIT_HAS_DESIGNATOR.test(unit) ? unit : `Unit ${unit}`,
    city: oneLine(at(property, "PostalCity"), 60) ?? oneLine(at(property, "City"), 60) ?? "",
    state: (oneLine(at(property, "StateOrProvince"), 20) ?? "").toUpperCase(),
    zip,
    county: meaningful(single(at(property, "CountyOrParish")), 60),
    neighborhood: meaningful(at(property, "SubdivisionName"), 80) ?? meaningful(at(property, "BuildingName"), 80),
  };
}

const TYPE_WORDS: readonly (readonly [RegExp, PropertyType])[] = [
  [/condo/, "condo"],
  [/co-?op|cooperative/, "coop"],
  [/town ?(house|home)|row ?(house|home)/, "townhouse"],
  [/apartment/, "apartment"],
  [/single family|detached/, "single_family"],
  [/duplex|triplex|quadruplex|multi|residential income/, "multi_family"],
  [/manufactured|mobile/, "mobile"],
  [/\b(land|lots?|farm|acreage)\b/, "land"],
];

/** The most specific of the record's type fields that names a kind of home this app knows. */
function propertyTypeOf(property: unknown): { type: PropertyType; raw: string | null } {
  const fields = ["PropertySubType", "CommonInterest", "StructureType", "PropertyType"].map((field) => {
    const value = at(property, field);
    if (Array.isArray(value)) return items(value).join(", ") || null;
    const text = oneLine(value, 60);
    return text === null ? null : spelledOut(text);
  });
  for (const text of fields) {
    if (!text) continue;
    const exact = classifyPropertyType(text);
    // The field that settles the type is also the one shown as the listing's own wording.
    if (exact !== "other") return { type: exact, raw: text };
    const lower = text.toLowerCase();
    const worded = TYPE_WORDS.find(([pattern]) => pattern.test(lower));
    if (worded) return { type: worded[1], raw: text };
  }
  return { type: "other", raw: fields[0] ?? fields[3] ?? fields[1] ?? fields[2] };
}

/** How many months one payment of an association fee covers; null when it is not a recurring fee. */
function monthsPerPayment(frequency: string | null): number | null {
  const f = letters(frequency);
  if (f === "monthly") return 1;
  if (f === "quarterly") return 3;
  if (f === "semiannually" || f === "semiannual" || f === "biannually") return 6;
  if (f === "annually" || f === "annual" || f === "yearly") return 12;
  if (f === "bimonthly") return 2;
  if (f === "weekly") return 12 / 52;
  if (f === "biweekly") return 12 / 26;
  return null;
}

interface AssociationFees {
  /** All recurring fees as one monthly figure; null when there is none, or when one of them cannot be put per month. */
  monthly: number | null;
  /** The fees as the record states them, for the data sheet. */
  lines: string[];
}

function associationFees(property: unknown): AssociationFees {
  let monthly: number | null = null;
  let periodUnknown = false;
  const lines: string[] = [];
  for (const [amountField, frequencyField, label] of [
    ["AssociationFee", "AssociationFeeFrequency", "Association fee"],
    ["AssociationFee2", "AssociationFee2Frequency", "Second association fee"],
  ] as const) {
    const amount = asNumber(at(property, amountField));
    if (amount === null || amount < 0) continue;
    const frequency = oneLine(at(property, frequencyField), 30);
    const months = monthsPerPayment(frequency);
    if (amount === 0) {
      // "No fee" is real information for a condo, but only for the main fee.
      if (amountField === "AssociationFee" && monthly === null) monthly = 0;
      continue;
    }
    if (months !== null) monthly = (monthly ?? 0) + amount / months;
    else periodUnknown = true;
    // A fee without a stated period is not guessed at: it is quoted, not added up.
    // Boards often fill only the second fee field; alone, it is simply the association fee.
    const shown = lines.length === 0 ? "Association fee" : label;
    lines.push(`${shown}: ${dollars(amount)} ${frequency ? spelledOut(frequency).toLowerCase() : "(the listing does not say how often)"}`);
  }
  // A total that leaves one of the fees out would understate what the home costs each month.
  return { monthly: monthly === null || periodUnknown ? null : Math.round(monthly), lines };
}

function baths(property: unknown): number | null {
  const full = wholeNumber(at(property, "BathroomsFull"), 0, 50);
  const half = wholeNumber(at(property, "BathroomsHalf"), 0, 50);
  if (full !== null) return full + (half ?? 0) * 0.5;
  return wholeNumber(at(property, "BathroomsTotalInteger"), 0, 50);
}

const ROOM_WORDS: readonly (readonly [RegExp, string])[] = [
  [/kitchen/, "kitchen"],
  [/bath/, "bathroom"],
  [/bed/, "bedroom"],
  [/living|family|great room/, "living_room"],
  [/dining/, "dining_room"],
  [/front|exterior|structure|building/, "exterior"],
];

function photoLabel(media: unknown): string | null {
  const said = meaningful(at(media, "ImageOf"), 40);
  if (!said) return null;
  const shows = spelledOut(said).toLowerCase();
  const known = ROOM_WORDS.find(([pattern]) => pattern.test(shows));
  if (known) return known[1];
  const snake = shows.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30);
  return /^[a-z][a-z0-9_]{1,29}$/.test(snake) ? snake : null;
}

/** More than an analysis looks at; bounded so a whole list fits in one stored value. */
const MAX_PHOTOS = 60;

/** One photo as the portal describes it at the moment it is asked. */
export interface PortalPhoto {
  /**
   * Names the photo from one read to the next: the portal's own key, or
   * `#<n>` (its place among the record's media) when the portal gives none.
   */
  key: string;
  /** What it shows, in the words the analysis uses ("kitchen", "bathroom", ...); null when not said. */
  label: string | null;
  /** Links to the small and the full-size rendition. They stop working after about half an hour; null where the portal gave none. */
  medium: string | null;
  large: string | null;
}

function photoLink(value: unknown): string | null {
  const url = httpsUrl(value);
  return url !== null && url.length <= 2000 ? url : null;
}

/** The photos among a record's media, in the portal's order. Used for the stored index and for every fresh read. */
export function portalPhotos(media: unknown): PortalPhoto[] {
  const sorted = asArray(media)
    .map((entry, index) => ({ entry, index, order: asNumber(at(entry, "Order")) }))
    // The portal's own order field first; entries without one keep their place after the rest.
    .sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.index - b.index);
  const photos: PortalPhoto[] = [];
  const keys = new Set<string>();
  sorted.forEach(({ entry }, place) => {
    if (photos.length >= MAX_PHOTOS) return;
    if (/video|pdf|document|tour/i.test(asString(at(entry, "MediaType")) ?? "")) return;
    const medium = photoLink(at(entry, "Image", "Medium", "mediaUrl"));
    const large = photoLink(at(entry, "Image", "Large", "mediaUrl"));
    if (medium === null && large === null) return;
    const own = asId(at(entry, "MediaKey"));
    const key = own !== null && !own.startsWith("#") && isPickPhotoKey(own) ? own : `#${place}`;
    if (!isPickPhotoKey(key) || keys.has(key)) return;
    keys.add(key);
    photos.push({ key, label: photoLabel(entry), medium, large });
  });
  return photos;
}

/** Data sheet lines in the order a buyer would ask about them. */
const SHEET_FIELDS: readonly (readonly [field: string, label: string])[] = [
  ["AssociationFeeIncludes", "Association fee includes"],
  ["AssociationAmenities", "Association amenities"],
  ["Heating", "Heating"],
  ["Cooling", "Cooling"],
  ["ParkingFeatures", "Parking"],
  ["Basement", "Basement"],
  ["Levels", "Levels"],
  ["EntryLevel", "Entry level"],
  ["LaundryFeatures", "Laundry"],
  ["Appliances", "Appliances"],
  ["InteriorFeatures", "Interior features"],
  ["Flooring", "Flooring"],
  ["PatioAndPorchFeatures", "Patio and porch"],
  ["ExteriorFeatures", "Exterior features"],
  ["CommunityFeatures", "Community features"],
  ["PoolFeatures", "Pool"],
  ["ConstructionMaterials", "Construction"],
  ["Roof", "Roof"],
  ["Sewer", "Sewer"],
  ["WaterSource", "Water"],
  ["PetsAllowed", "Pets"],
  ["PropertyCondition", "Condition as listed"],
];

/**
 * The floor the front door is on. Boards also put unit and house numbers in
 * this field ("1908" in a two-story building), so it is believed only when
 * the building is at least that tall.
 */
function entryLevelOf(property: unknown): number | null {
  const level = wholeNumber(at(property, "EntryLevel"), 1, 200);
  const floors = Math.max(wholeNumber(at(property, "StoriesTotal"), 1, 200) ?? 0, wholeNumber(at(property, "Stories"), 1, 200) ?? 0);
  return level !== null && level <= floors ? level : null;
}

function dataSheetOf(property: unknown, fees: AssociationFees): string[] {
  const lines = [...fees.lines];
  // An ordinary sale is not worth a line; an estate, a foreclosure or a short sale is.
  const conditions = items(at(property, "SpecialListingConditions")).filter((item) => !/^standard$/i.test(item));
  if (conditions.length > 0) lines.push(`Sale conditions: ${conditions.join("; ")}`);
  for (const [field, label] of SHEET_FIELDS) {
    const value = at(property, field);
    if (field === "EntryLevel") {
      const level = entryLevelOf(property);
      if (level !== null) lines.push(`${label}: ${level}`);
      continue;
    }
    const list = Array.isArray(value) || typeof value === "string" ? items(value) : [];
    const number = typeof value === "number" && Number.isFinite(value) ? String(value) : null;
    let text = list.length > 0 ? list.join("; ") : number;
    // "No" is dropped everywhere else as a blank; about pets it is the answer.
    if (!text && field === "PetsAllowed") {
      const said = (Array.isArray(value) ? value : [value]).map((item) => asString(item)?.trim().toLowerCase());
      if (said.includes("no")) text = "No";
    }
    if (text) lines.push(`${label}: ${text}`);
  }
  const taxYear = wholeNumber(at(property, "TaxYear"), 1990, 2200);
  if (taxYear !== null && asPositive(at(property, "TaxAnnualAmount")) !== null) lines.push(`Tax year: ${taxYear}`);
  if (asBoolean(at(property, "FloodZoneYN")) === true) {
    const zone = meaningful(at(property, "FloodZoneDesignation"), 40);
    lines.push(`Flood zone: yes, as stated on the listing${zone ? ` (${zone})` : ""}`);
  }
  return lines.slice(0, 26);
}

function noticesOf(property: unknown): string[] {
  const notices: string[] = [];
  if (asBoolean(at(property, "SeniorCommunityYN")) === true) notices.push("55+ community");
  const conditions = items(at(property, "SpecialListingConditions")).join(" ").toLowerCase();
  if (/foreclos|real estate owned|\breo\b|bank owned|hud owned|notice of default/.test(conditions)) notices.push("Foreclosure");
  if (/short sale/.test(conditions)) notices.push("Short sale");
  if (/auction/.test(conditions)) notices.push("Auction");
  if (asBoolean(at(property, "NewConstructionYN")) === true) notices.push("New construction");
  return notices;
}

/** A few of the tags the search source uses, where the record plainly supports them. */
function featureTags(property: unknown, garageSpaces: number | null): string[] {
  const tags: string[] = [];
  const has = (field: string, pattern: RegExp) => items(at(property, field)).some((item) => pattern.test(item.toLowerCase()));
  if (has("Cooling", /central/)) tags.push("central_air");
  if (garageSpaces !== null && garageSpaces >= 2) tags.push("garage_2_or_more");
  else if (garageSpaces !== null && garageSpaces >= 1) tags.push("garage_1_or_more");
  if ((wholeNumber(at(property, "FireplacesTotal"), 0, 20) ?? 0) > 0) tags.push("fireplace");
  if (has("LaundryFeatures", /in unit|in-unit/)) tags.push("laundry_in_unit");
  if (has("PoolFeatures", /community|association|in ground|inground|indoor|outdoor/)) tags.push("community_swimming_pool");
  if (items(at(property, "Basement")).some((item) => !/^(no|none|slab|crawl)/i.test(item))) tags.push("basement");
  return tags;
}

// ---------------------------------------------------------------------------
// One record
// ---------------------------------------------------------------------------

/** Property types that are for rent, whatever their status says. */
const FOR_RENT = /lease|rental/i;

export interface ParseContext {
  listName: string | null;
  fetchedAt: Date;
  /**
   * Names the realtor's link in photo addresses (its hash, see link.ts).
   * Without it the listing carries no photos: the portal's own photo links
   * die within the hour and are never kept on a listing.
   */
  linkKey?: string;
}

export function parseListEntry(row: unknown, context: ParseContext): ListEntry {
  const property = at(row, "property");
  const availability = availabilityOf(asString(at(property, "StandardStatus")), asString(at(property, "MlsStatus")));
  if (availability === "sold") return { kind: "sold" };
  if (availability === "off_market") return { kind: "off_market" };
  if (availability === "unknown") {
    // A sale price on the record settles it even when the status is missing.
    return asPositive(at(property, "ClosePrice")) !== null ? { kind: "sold" } : { kind: "unknown" };
  }
  if (FOR_RENT.test(asString(at(property, "PropertyType")) ?? "")) return { kind: "off_market" };

  const portalId = asId(at(row, "id"));
  const price = asPositive(at(property, "ListPrice"));
  if (!portalId || price === null) return { kind: "unusable" };

  const { fetchedAt } = context;
  const status: ListingStatus = availability === "coming_soon" ? "coming_soon" : "for_sale";
  const lat = asNumber(at(property, "Latitude"));
  const lng = asNumber(at(property, "Longitude"));
  const { type, raw } = propertyTypeOf(property);
  const fees = associationFees(property);
  const garageSpaces = wholeNumber(at(property, "GarageSpaces"), 0, 50);
  const photos = context.linkKey && isPortalPropertyId(portalId) ? portalPhotos(at(row, "media")) : [];
  const photoAddresses = photos.map((photo) =>
    pickPhotoAddress({ list: context.linkKey ?? "", property: portalId, photo: photo.key }),
  );
  const listDate = isoDate(at(property, "ListingContractDate"));
  const previousPrice = asPositive(at(property, "PreviousListPrice"));
  const lotSqft = asPositive(at(property, "LotSizeSquareFeet"));
  const lotAcres = asPositive(at(property, "LotSizeAcres"));
  const dataSheet = dataSheetOf(property, fees);
  const notices = noticesOf(property);
  const description = asString(at(property, "PublicRemarks"));

  const listing: SourceListing = {
    id: pickId(portalId),
    source: "onehome",
    sourceId: portalId,
    // The portal's page for a property opens only with the client's personal link, which is not kept with listings.
    url: null,
    status,
    address: addressOf(property),
    location: lat !== null && lng !== null && isValidLatLng(lat, lng) ? { lat, lng } : null,
    price: Math.round(price),
    propertyType: type,
    rawPropertyType: raw,
    beds: wholeNumber(at(property, "BedroomsTotal"), 0, 50),
    baths: baths(property),
    sqft:
      asPositive(at(property, "LivingArea")) ??
      asPositive(at(property, "AboveGradeFinishedArea")) ??
      asPositive(at(property, "BuildingAreaTotal")),
    lotSqft: lotSqft !== null ? Math.round(lotSqft) : lotAcres !== null ? Math.round(lotAcres * 43_560) : null,
    yearBuilt: wholeNumber(at(property, "YearBuilt"), 1700, fetchedAt.getUTCFullYear() + 2),
    stories: wholeNumber(at(property, "Stories"), 1, 200) ?? wholeNumber(at(property, "StoriesTotal"), 1, 200),
    garageSpaces,
    hoaFeeMonthly: fees.monthly,
    taxAnnual: (() => {
      const tax = asPositive(at(property, "TaxAnnualAmount"));
      return tax === null ? null : Math.round(tax);
    })(),
    listDate,
    daysOnMarket: wholeNumber(at(property, "DaysOnMarket"), 0, 100_000) ?? daysSince(listDate, fetchedAt),
    priceReduction: previousPrice !== null && previousPrice > price ? Math.round(previousPrice - price) : null,
    description,
    features: featureTags(property, garageSpaces),
    // Addresses on this app, which stay good; the portal's own links are fetched when a photo is shown or analyzed.
    photos: photoAddresses,
    photoCount: photoAddresses.length,
    // The list carries every fact the portal shows: no later request adds to the text.
    detailsComplete: true,
    brokerage: oneLine(at(property, "ListOfficeName"), 120),
    fetchedAt: fetchedAt.toISOString(),
    realtorPick: { list: context.listName, mlsNumber: oneLine(asId(at(property, "ListingId")), 40) },
  };
  if (dataSheet.length > 0) listing.dataSheet = dataSheet;
  if (notices.length > 0) listing.notices = notices;
  if (photos.some((photo) => photo.label !== null)) listing.photoLabels = photos.map((photo) => photo.label);
  return { kind: "pick", listing };
}
