/**
 * Normalize "Realty in US" (Realtor.com data via RapidAPI) JSON into our types.
 *
 * Every field path here comes from third-party code and Realtor.com's GraphQL
 * field names, not from a verified response, so each value is read through
 * guarded accessors with the known alternates. A value that is missing or not
 * clearly the right type becomes null; numbers are never estimated.
 */
import type { LatLng, ListingStatus, PropertyType } from "../../types";
import { isValidLatLng } from "../geo";
import {
  asArray,
  asBoolean,
  asId,
  asNumber,
  asPositive,
  asString,
  at,
  firstAt,
  isRecord,
  type JsonRecord,
} from "../json";
import { classifyPropertyType } from "../property-types";
import type { SoldComp, SourceListing } from "../source";

export const REALTOR_DETAIL_BASE = "https://www.realtor.com/realestateandhomes-detail/";

const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Small field helpers
// ---------------------------------------------------------------------------

/** "2026-11-02T14:10:00Z" or "2026-11-02" -> "2026-11-02"; null when unparseable. */
export function isoDate(value: unknown): string | null {
  const s = asString(value);
  if (!s) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (match && !Number.isNaN(Date.parse(`${match[1]}T00:00:00Z`))) return match[1];
  const parsed = Date.parse(s);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString().slice(0, 10);
}

/** Whole days from an ISO date to `now`; null for missing or future dates. */
export function daysSince(date: string | null, now: Date): number | null {
  if (!date) return null;
  const start = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(start)) return null;
  const days = Math.floor((now.getTime() - start) / DAY_MS);
  return days >= 0 ? days : null;
}

/** Realtor's CDN serves the same files over https; mixed content breaks the UI. */
export function httpsUrl(value: unknown): string | null {
  const s = asString(value);
  if (!s) return null;
  if (s.startsWith("//")) return `https:${s}`;
  if (s.startsWith("http://")) return `https://${s.slice("http://".length)}`;
  return s.startsWith("https://") ? s : null;
}

function integer(value: unknown, min: number, max: number): number | null {
  const n = asNumber(value);
  if (n === null || !Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

function yearBuilt(value: unknown, now: Date): number | null {
  return integer(value, 1700, now.getUTCFullYear() + 2);
}

/** Baths come as `baths`, as `baths_consolidated` ("1.5"), or as full + half counts. */
export function parseBaths(description: unknown): number | null {
  const direct = asNumber(at(description, "baths"));
  if (direct !== null && direct >= 0) return direct;
  const consolidated = asNumber(at(description, "baths_consolidated"));
  if (consolidated !== null && consolidated >= 0) return consolidated;
  const full = asNumber(at(description, "baths_full"));
  const half = asNumber(at(description, "baths_half"));
  if (full === null && half === null) return null;
  return (full ?? 0) + (half ?? 0) * 0.5;
}

function parseLocation(row: unknown): LatLng | null {
  const coordinate = firstAt(row, [
    ["location", "address", "coordinate"],
    ["address", "coordinate"],
    ["coordinate"],
  ]);
  const lat = asNumber(at(coordinate, "lat"));
  const lng = asNumber(firstAt(coordinate, [["lon"], ["lng"]]));
  return isValidLatLng(lat, lng) ? { lat: lat as number, lng: lng as number } : null;
}

function addressOf(row: unknown): unknown {
  return firstAt(row, [["location", "address"], ["address"]]);
}

function streetLine(address: unknown): string | null {
  const line = asString(at(address, "line"));
  if (line) return line;
  const parts = ["street_number", "street_direction", "street_name", "street_suffix"]
    .map((k) => asString(at(address, k)))
    .filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(" ") : null;
}

export function listingUrl(row: unknown): string | null {
  const href = httpsUrl(at(row, "href"));
  if (href && /^https:\/\/(www\.)?realtor\.com\//.test(href)) return href;
  const permalink = asString(at(row, "permalink"));
  if (permalink && /^[A-Za-z0-9_\-.]+$/.test(permalink)) return REALTOR_DETAIL_BASE + permalink;
  return href;
}

/**
 * Status, combining the `status` string with the pending / contingent flags:
 * Realtor.com reports pending sales as status "for_sale" plus a flag.
 * Returns null for rows that are not for sale at all (sold, rentals, ...).
 */
export function parseStatus(row: unknown): ListingStatus | null {
  const raw = asString(at(row, "status"))?.toLowerCase() ?? null;
  if (raw === "sold" || raw === "off_market" || raw === "for_rent" || raw === "recently_sold") return null;
  if (raw === "pending" || asBoolean(at(row, "flags", "is_pending")) === true) return "pending";
  if (raw === "contingent" || asBoolean(at(row, "flags", "is_contingent")) === true) return "contingent";
  if (raw === "coming_soon" || asBoolean(at(row, "flags", "is_coming_soon")) === true) return "coming_soon";
  // A missing status is read as for-sale: the search only asks for for-sale rows.
  if (raw === "for_sale" || raw === "active" || raw === "ready_to_build" || raw === null) return "for_sale";
  return "other";
}

/** Most recent annual tax amount from `tax_history[]` (detail responses only). */
export function latestTax(row: unknown): number | null {
  let best: { year: number; tax: number } | null = null;
  for (const entry of asArray(firstAt(row, [["tax_history"], ["taxHistory"]]))) {
    const tax = asPositive(at(entry, "tax"));
    const year = asNumber(at(entry, "year")) ?? 0;
    if (tax !== null && (!best || year > best.year)) best = { year, tax };
  }
  return best ? Math.round(best.tax) : null;
}

/** Photo URLs in listing order, https, deduplicated. Accepts `{href}` objects or bare strings. */
export function photoUrls(list: unknown): string[] {
  const out: string[] = [];
  for (const item of asArray(list)) {
    const url = httpsUrl(isRecord(item) ? item.href : item);
    if (url && !out.includes(url)) out.push(url);
  }
  return out;
}

function featureTags(row: unknown): string[] {
  const tags = asArray(firstAt(row, [["tags"], ["description", "tags"]]))
    .map(asString)
    .filter((t): t is string => t !== null && /^[a-z0-9_]{2,40}$/i.test(t));
  return [...new Set(tags)].slice(0, 40);
}

function brokerage(row: unknown): string | null {
  for (const branding of asArray(at(row, "branding"))) {
    const name = asString(at(branding, "name"));
    if (name) return name;
  }
  for (const advertiser of asArray(at(row, "advertisers"))) {
    const name = asString(at(advertiser, "office", "name"));
    if (name) return name;
  }
  return asString(at(row, "source", "agents", 0, "office_name"));
}

/**
 * Monthly HOA fee. `hoa` is often null or `{}`; 0 is kept because "no HOA
 * fee" is real information for a condo search.
 */
function hoaFee(row: unknown): number | null {
  const fee = asNumber(at(row, "hoa", "fee"));
  return fee !== null && fee >= 0 ? fee : null;
}

/** Text that a source cut short ("... Read more", trailing ellipsis). */
export function looksTruncated(text: string): boolean {
  return /(\.\.\.|…)\s*$/.test(text) || /read more\s*$/i.test(text);
}

/** Price cut amount: Realtor reports cuts as a negative change. Increases are not cuts. */
function priceReduction(row: unknown): number | null {
  const reduced = asPositive(at(row, "price_reduced_amount"));
  if (reduced !== null) return Math.round(reduced);
  const change = asNumber(at(row, "last_price_change_amount"));
  return change !== null && change < 0 ? Math.round(-change) : null;
}

// ---------------------------------------------------------------------------
// Search rows
// ---------------------------------------------------------------------------

export type RowSkipReason = "no_id" | "no_price" | "not_for_sale";
export type ParsedRow = { ok: true; listing: SourceListing } | { ok: false; reason: RowSkipReason };

/** One `data.home_search.results[]` entry -> a source listing. */
export function parseSearchRow(row: unknown, fetchedAt: Date): ParsedRow {
  const propertyId = asId(at(row, "property_id"));
  if (!propertyId) return { ok: false, reason: "no_id" };
  const status = parseStatus(row);
  if (status === null) return { ok: false, reason: "not_for_sale" };
  const price = asPositive(at(row, "list_price")) ?? asPositive(at(row, "list_price_min"));
  if (price === null) return { ok: false, reason: "no_price" };

  const description = at(row, "description");
  const address = addressOf(row);
  const rawType = asString(at(description, "type")) ?? asString(at(row, "prop_type"));
  const listDate = isoDate(at(row, "list_date"));
  const text = asString(at(description, "text"));

  const searchPhotos = photoUrls(at(row, "photos"));
  const primary = httpsUrl(firstAt(row, [["primary_photo", "href"], ["primary_photo"]]));
  const photos = searchPhotos.length > 0 ? searchPhotos : primary ? [primary] : [];
  const reportedCount = integer(at(row, "photo_count"), 0, 10_000);
  const photoCount = Math.max(reportedCount ?? 0, photos.length);

  const listing: SourceListing = {
    id: `realtor:${propertyId}`,
    source: "realtor",
    sourceId: propertyId,
    url: listingUrl(row),
    status,
    address: {
      line: streetLine(address) ?? "Address not disclosed",
      unit: asString(at(address, "unit")),
      city: asString(at(address, "city")) ?? "",
      state: asString(at(address, "state_code")) ?? asString(at(address, "state")) ?? "",
      zip: asString(at(address, "postal_code")) ?? "",
      county: asString(firstAt(row, [["location", "county", "name"], ["county", "name"]])),
      neighborhood: asString(at(row, "location", "neighborhoods", 0, "name")),
    },
    location: parseLocation(row),
    price: Math.round(price),
    propertyType: classifyPropertyType(rawType),
    rawPropertyType: rawType,
    beds: integer(at(description, "beds"), 0, 50),
    baths: parseBaths(description),
    sqft: asPositive(at(description, "sqft")),
    lotSqft: asPositive(at(description, "lot_sqft")),
    yearBuilt: yearBuilt(at(description, "year_built"), fetchedAt),
    stories: integer(at(description, "stories"), 1, 200),
    garageSpaces: integer(at(description, "garage"), 0, 50),
    hoaFeeMonthly: hoaFee(row),
    taxAnnual: latestTax(row),
    listDate,
    daysOnMarket: daysSince(listDate, fetchedAt),
    priceReduction: priceReduction(row),
    description: text,
    features: featureTags(row),
    photos,
    photoCount,
    detailsComplete: text !== null && !looksTruncated(text) && photos.length >= photoCount,
    brokerage: brokerage(row),
    fetchedAt: fetchedAt.toISOString(),
  };
  return { ok: true, listing };
}

/** One sold row -> a comp, or null when it lacks what a comp needs (place, price). */
export function parseSoldRow(row: unknown, fetchedAt: Date): SoldComp | null {
  const propertyId = asId(at(row, "property_id"));
  const location = parseLocation(row);
  const description = at(row, "description");
  const price =
    asPositive(at(description, "sold_price")) ?? asPositive(at(row, "last_sold_price")) ?? asPositive(at(row, "sold_price"));
  if (!propertyId || !location || price === null) return null;
  const address = addressOf(row);
  const line = streetLine(address) ?? "Address not disclosed";
  const unit = asString(at(address, "unit"));
  const rawType = asString(at(description, "type"));
  return {
    id: `realtor:${propertyId}`,
    address: unit && !line.includes(unit) ? `${line} ${unit}` : line,
    city: asString(at(address, "city")) ?? "",
    price: Math.round(price),
    sqft: asPositive(at(description, "sqft")),
    beds: integer(at(description, "beds"), 0, 50),
    baths: parseBaths(description),
    yearBuilt: yearBuilt(at(description, "year_built"), fetchedAt),
    hoaFeeMonthly: hoaFee(row),
    propertyType: classifyPropertyType(rawType),
    location,
    soldDate: isoDate(firstAt(row, [["description", "sold_date"], ["last_sold_date"], ["sold_date"]])),
  };
}

// ---------------------------------------------------------------------------
// Response envelopes
// ---------------------------------------------------------------------------

export type SearchEnvelope =
  | { kind: "results"; rows: unknown[]; total: number | null }
  /** The API answered but refused the query (GraphQL errors, message-only body). */
  | { kind: "rejected"; message: string }
  | { kind: "unexpected" };

/** `{ data: { home_search: { total, count, results } } }`; results may be null. */
export function readSearchEnvelope(body: unknown): SearchEnvelope {
  const homeSearch = at(body, "data", "home_search");
  if (isRecord(homeSearch)) {
    const results = homeSearch.results;
    if (Array.isArray(results) || results === null || results === undefined) {
      return { kind: "results", rows: asArray(results), total: asNumber(homeSearch.total) };
    }
    return { kind: "unexpected" };
  }
  const rejection = rejectionMessage(body);
  if (rejection) return { kind: "rejected", message: rejection };
  // `data.home_search: null` is how GraphQL reports "no such search".
  if (isRecord(at(body, "data")) && at(body, "data", "home_search") === null) return { kind: "results", rows: [], total: 0 };
  return { kind: "unexpected" };
}

/** Message of a GraphQL-style `errors` array or a bare `{ message }` body. */
export function rejectionMessage(body: unknown): string | null {
  const errors = at(body, "errors");
  if (Array.isArray(errors) && errors.length > 0) {
    return asString(at(errors, 0, "message")) ?? "the request was rejected";
  }
  if (isRecord(body) && body.data === undefined) {
    return asString(body.message) ?? asString(body.error) ?? null;
  }
  return null;
}

/** `/properties/v3/detail` wraps the home as `data.home`. */
export function readDetailHome(body: unknown): JsonRecord | null {
  const home = firstAt(body, [["data", "home"], ["data", "home_search", "results", 0], ["home"]]);
  return isRecord(home) ? home : null;
}

/**
 * `/properties/v3/get-photos` has been seen in two shapes; accept both plus
 * a bare `data.home.photos` for good measure. Null when none matched.
 */
export function readPhotoList(body: unknown): string[] | null {
  for (const path of [
    ["data", "home_photos"],
    ["data", "home_search", "results", 0, "photos"],
    ["data", "home", "photos"],
  ]) {
    const list = at(body, ...path);
    if (Array.isArray(list)) return photoUrls(list);
  }
  return null;
}

/** Fields a detail response can add to a listing. All optional. */
export interface DetailPatch {
  description: string | null;
  photos: string[];
  hoaFeeMonthly: number | null;
  taxAnnual: number | null;
  features: string[];
  lotSqft: number | null;
  stories: number | null;
  garageSpaces: number | null;
}

export function parseDetailHome(home: JsonRecord): DetailPatch {
  const description = at(home, "description");
  return {
    description: asString(at(description, "text")),
    photos: photoUrls(at(home, "photos")),
    hoaFeeMonthly: hoaFee(home),
    taxAnnual: latestTax(home),
    features: featureTags(home),
    lotSqft: asPositive(at(description, "lot_sqft")),
    stories: integer(at(description, "stories"), 1, 200),
    garageSpaces: integer(at(description, "garage"), 0, 50),
  };
}

/** Requested types -> the source's `type` filter values; null means "do not filter". */
export function realtorTypeFilter(types: readonly PropertyType[]): string[] | null {
  const values = new Set<string>();
  for (const t of types) {
    switch (t) {
      case "condo":
        values.add("condos");
        values.add("condo_townhome_rowhome_coop");
        break;
      case "coop":
        // No standalone co-op filter value is known; the combined category includes them.
        values.add("condo_townhome_rowhome_coop");
        break;
      case "apartment":
        values.add("apartment");
        break;
      case "townhouse":
        values.add("townhomes");
        break;
      case "single_family":
        values.add("single_family");
        break;
      case "multi_family":
        values.add("multi_family");
        values.add("duplex_triplex");
        break;
      case "mobile":
        values.add("mobile");
        break;
      case "land":
        values.add("land");
        break;
      case "other":
        // Nothing to filter by: "other" can be anything the source has.
        return null;
    }
  }
  return values.size > 0 ? [...values].sort() : null;
}
