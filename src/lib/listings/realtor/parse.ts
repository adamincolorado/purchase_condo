/**
 * Normalize "Realty in US" (Realtor.com data via RapidAPI) JSON into our types.
 *
 * The field paths were checked against live responses of `properties/v3/list`
 * (for sale and sold) and `properties/v3/detail` in December 2026; alternates
 * seen in third-party code are kept as fallbacks. Each value is still read
 * through guarded accessors: one that is missing or not clearly the right
 * type becomes null, and numbers are never estimated.
 *
 * What the live responses showed, and the code relies on:
 *   - search rows carry no year built, HOA fee, description, list date or
 *     full photo set; those come with the detail response
 *   - `description.baths` counts a half bath as a whole one
 *   - a pending or contingent sale has status "for_sale" plus a flag
 */
import type { LatLng, ListingEvent, ListingStatus, PropertyType, ValueEstimate } from "../../types";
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

const MAX_BATHS_LEFT_OUT = 3;

/**
 * Bathrooms the way listings quote them, a half bath counting 0.5, and
 * whether the source stated that figure (`exact`) or only its plain count.
 *
 * The source's plain `baths` counts every bathroom as one (1 full + 1 half
 * is 2 there, while the same listing's `baths_consolidated` says "1.5"), so
 * on its own it is only the last resort. Next to a full/half split it still
 * says how many bathrooms there are: one the split leaves out (a
 * three-quarter bath, say: `baths` 4 with 3 full and no half) counts as one.
 * A plain count far above the split is taken for a data error, not for rooms.
 */
export function readBaths(description: unknown): { baths: number | null; exact: boolean } {
  // "1.5", or "3.5+" for "at least".
  const quoted = at(description, "baths_consolidated");
  const consolidated = asNumber(typeof quoted === "string" ? quoted.trim().replace(/\+$/, "") : quoted);
  if (consolidated !== null && consolidated >= 0) return { baths: consolidated, exact: true };
  const direct = asNumber(at(description, "baths"));
  const plain = direct !== null && direct >= 0 ? direct : null;
  const full = asNumber(firstAt(description, [["baths_full"], ["baths_full_calc"]]));
  const half = asNumber(firstAt(description, [["baths_half"], ["baths_partial_calc"]]));
  if ((full !== null || half !== null) && (full ?? 0) >= 0 && (half ?? 0) >= 0) {
    const counted = (full ?? 0) + (half ?? 0);
    const leftOut = plain !== null && plain > counted && plain - counted <= MAX_BATHS_LEFT_OUT ? plain - counted : 0;
    return { baths: (full ?? 0) + (half ?? 0) * 0.5 + leftOut, exact: true };
  }
  return { baths: plain, exact: false };
}

export function parseBaths(description: unknown): number | null {
  return readBaths(description).baths;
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

/** A label is only trusted when the source is at least this sure of it. */
const MIN_LABEL_PROBABILITY = 0.6;

/**
 * What the source says a photo shows: the likeliest of its `tags[]`
 * ({ label, probability }), or null when it has none, is not sure enough or
 * only says "unknown".
 */
function photoLabel(photo: unknown): string | null {
  let best: { label: string; probability: number } | null = null;
  for (const tag of asArray(at(photo, "tags"))) {
    const label = asString(at(tag, "label"))?.toLowerCase();
    const probability = asNumber(at(tag, "probability"));
    if (!label || label === "unknown" || !/^[a-z][a-z0-9_]{1,29}$/.test(label)) continue;
    if (probability === null || probability < MIN_LABEL_PROBABILITY || probability > 1) continue;
    if (!best || probability > best.probability) best = { label, probability };
  }
  return best ? best.label : null;
}

/**
 * Photos in listing order: https URLs, deduplicated, each with the source's
 * label for it. Accepts `{href, tags}` objects or bare strings.
 */
export function parsePhotos(list: unknown): { urls: string[]; labels: (string | null)[] } {
  const urls: string[] = [];
  const labels: (string | null)[] = [];
  for (const item of asArray(list)) {
    const url = httpsUrl(isRecord(item) ? item.href : item);
    if (!url || urls.includes(url)) continue;
    urls.push(url);
    labels.push(photoLabel(item));
  }
  return { urls, labels };
}

/** Photo URLs in listing order, https, deduplicated. Accepts `{href}` objects or bare strings. */
export function photoUrls(list: unknown): string[] {
  return parsePhotos(list).urls;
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
// Sale history, value estimates and the data sheet
// ---------------------------------------------------------------------------

/** Text typed into the listing by an agent, on one line and bounded. */
function shortText(value: unknown, maxChars: number): string | null {
  const text = asString(value)?.replace(/\s+/g, " ");
  if (!text) return null;
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The source's automated value estimate. A search row has one figure
 * (`estimate.estimate`); a detail response quotes several providers, each
 * with a range (`estimates.current_values[]`), summarized here as the middle
 * estimate and the widest range.
 */
export function parseValueEstimate(row: unknown): ValueEstimate | null {
  const quotes = asArray(at(row, "estimates", "current_values"));
  const values: number[] = [];
  const lows: number[] = [];
  const highs: number[] = [];
  for (const quote of quotes) {
    const value = asPositive(at(quote, "estimate"));
    if (value === null) continue;
    values.push(value);
    const low = asPositive(at(quote, "estimate_low"));
    const high = asPositive(at(quote, "estimate_high"));
    if (low !== null) lows.push(low);
    if (high !== null) highs.push(high);
  }
  if (values.length > 0) {
    return {
      value: Math.round(median(values)),
      low: lows.length > 0 ? Math.round(Math.min(...lows)) : null,
      high: highs.length > 0 ? Math.round(Math.max(...highs)) : null,
      providers: values.length,
    };
  }
  const single = asPositive(at(row, "estimate", "estimate"));
  return single === null ? null : { value: Math.round(single), low: null, high: null, providers: 1 };
}

/** The sale before this listing: `last_sold_price` with `last_sold_date`. */
function lastSale(row: unknown): { lastSoldDate: string | null; lastSoldPrice: number | null } {
  const price = asPositive(at(row, "last_sold_price"));
  return { lastSoldDate: price === null ? null : isoDate(at(row, "last_sold_date")), lastSoldPrice: price === null ? null : Math.round(price) };
}

/** History events kept with a listing. The live sample had 23 for one condo, going back 28 years. */
const MAX_HISTORY_EVENTS = 40;

/** All of `property_history[]` as dated events, newest first. Entries without a date or a name are dropped. */
function readHistory(home: unknown): ListingEvent[] {
  const events: ListingEvent[] = [];
  for (const entry of asArray(at(home, "property_history"))) {
    const date = isoDate(at(entry, "date"));
    const event = shortText(at(entry, "event_name"), 40);
    if (!date || !event) continue;
    const price = asPositive(at(entry, "price"));
    events.push({ date, event, price: price === null ? null : Math.round(price) });
  }
  // Stable for equal dates, so the source's order within one day is kept.
  return events.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** A gap this long between two events means the older one belongs to an earlier attempt to sell. */
const SAME_LISTING_GAP_DAYS = 365;
/** Off the market for longer than this after a removal, and coming back is a new listing (the usual MLS rule of thumb). */
const OFF_MARKET_RESET_DAYS = 90;

const SOLD_EVENT = /^sold$/i;
const LISTED_EVENT = /^(re)?listed$/i;
const REMOVED_EVENT = /remov|expire|cancel|withdr|delist/i;
const RENTAL_EVENT = /\brent/i;

/**
 * Where the current listing starts in a newest-first history: the index of
 * the oldest "Listed" / "Relisted" event in the unbroken run of events that
 * leads up to today, or -1. The run ends at a sale, at anything to do with
 * renting the place out, where the listing was taken down and stayed off the
 * market for three months, or where nothing happened for a year. Price cuts
 * and a brief removal do not restart the clock, because how long a seller
 * has really been trying is what matters to a buyer.
 */
export function listingStartIndex(history: readonly ListingEvent[]): number {
  let listed = -1;
  let newer: string | null = null;
  for (let i = 0; i < history.length; i++) {
    const entry = history[i];
    if (SOLD_EVENT.test(entry.event) || RENTAL_EVENT.test(entry.event)) break;
    if (newer !== null) {
      const gapDays = (Date.parse(`${newer}T00:00:00Z`) - Date.parse(`${entry.date}T00:00:00Z`)) / DAY_MS;
      if (gapDays > SAME_LISTING_GAP_DAYS) break;
      if (gapDays > OFF_MARKET_RESET_DAYS && REMOVED_EVENT.test(entry.event)) break;
    }
    if (LISTED_EVENT.test(entry.event)) listed = i;
    newer = entry.date;
  }
  return listed;
}

/** When the current listing went on the market, from its history (see `listingStartIndex`). */
export function listDateFromHistory(history: readonly ListingEvent[]): string | null {
  return history[listingStartIndex(history)]?.date ?? null;
}

/** The newest events, always including the one the current listing starts with. */
function boundHistory(all: ListingEvent[]): ListingEvent[] {
  if (all.length <= MAX_HISTORY_EVENTS) return all;
  const start = listingStartIndex(all);
  if (start < MAX_HISTORY_EVENTS) return all.slice(0, MAX_HISTORY_EVENTS);
  return [...all.slice(0, MAX_HISTORY_EVENTS - 1), all[start]];
}

/** `property_history[]` as dated events, newest first, bounded (see `boundHistory`). */
export function parseHistory(home: unknown): ListingEvent[] {
  return boundHistory(readHistory(home));
}

const MAX_SHEET_LINES = 24;
const MAX_SHEET_ITEMS = 30;
const MAX_SHEET_LINE_CHARS = 700;

/**
 * The listing's data sheet (`details[]`: a category with a list of entries)
 * as one "Category: entry; entry" line each, followed by the flood and noise
 * ratings when the source has them. Bounded, because it goes into a prompt.
 */
export function parseDataSheet(home: unknown): string[] {
  const lines: string[] = [];
  for (const section of asArray(at(home, "details"))) {
    if (lines.length >= MAX_SHEET_LINES) break;
    const category = shortText(at(section, "category"), 60);
    const items = asArray(at(section, "text"))
      .map((item) => shortText(item, 240))
      .filter((item): item is string => item !== null)
      .slice(0, MAX_SHEET_ITEMS);
    if (!category || items.length === 0) continue;
    const line = `${category}: ${[...new Set(items)].join("; ")}`;
    lines.push(line.length > MAX_SHEET_LINE_CHARS ? `${line.slice(0, MAX_SHEET_LINE_CHARS - 1).trimEnd()}…` : line);
  }

  const floodFactor = integer(at(home, "local", "flood", "flood_factor_score"), 1, 10);
  const femaZones = asArray(at(home, "local", "flood", "fema_zone"))
    .map((zone) => shortText(zone, 40))
    .filter((zone): zone is string => zone !== null)
    .slice(0, 3);
  const flood = [
    floodFactor === null ? null : `Flood Factor ${floodFactor} of 10 (1 is the lowest risk)`,
    femaZones.length > 0 ? `FEMA zone ${femaZones.join(", ")}` : null,
  ].filter((part): part is string => part !== null);
  if (flood.length > 0) lines.push(`Flood risk (as rated on the listing site): ${flood.join("; ")}`);

  const noiseScore = integer(at(home, "local", "noise", "score"), 0, 100);
  const noise = asArray(at(home, "local", "noise", "noise_categories"))
    .map((entry) => {
      const type = shortText(at(entry, "type"), 20);
      const text = shortText(at(entry, "text"), 40);
      return type && text && type !== "score" ? `${type}: ${text}` : null;
    })
    .filter((part): part is string => part !== null)
    .slice(0, 4);
  if (noiseScore !== null) noise.unshift(`score ${noiseScore} of 100`);
  if (noise.length > 0) lines.push(`Noise (as rated on the listing site): ${noise.join("; ")}`);
  return lines;
}

const NOTICE_FLAGS: readonly (readonly [flag: string, notice: string])[] = [
  ["is_senior_community", "55+ community"],
  ["is_foreclosure", "Foreclosure"],
  ["is_short_sale", "Short sale"],
  ["is_new_construction", "New construction"],
];

/** Flags a buyer should see before anything else. */
export function parseNotices(row: unknown): string[] {
  return NOTICE_FLAGS.filter(([flag]) => asBoolean(at(row, "flags", flag)) === true).map(([, notice]) => notice);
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
    ...lastSale(row),
    valueEstimate: parseValueEstimate(row),
    notices: parseNotices(row),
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
  /** The source's label for each of `photos`, or empty when it gave none. */
  photoLabels: (string | null)[];
  hoaFeeMonthly: number | null;
  taxAnnual: number | null;
  features: string[];
  lotSqft: number | null;
  stories: number | null;
  garageSpaces: number | null;
  yearBuilt: number | null;
  baths: number | null;
  /** False when `baths` is only the source's plain count, which takes a half bath for a whole one. */
  bathsExact: boolean;
  /** When the current listing went on the market (see `listingStartIndex`). */
  listDate: string | null;
  neighborhood: string | null;
  lastSoldDate: string | null;
  lastSoldPrice: number | null;
  valueEstimate: ValueEstimate | null;
  history: ListingEvent[];
  dataSheet: string[];
  notices: string[];
}

export function parseDetailHome(home: JsonRecord, fetchedAt: Date = new Date()): DetailPatch {
  const description = at(home, "description");
  // The list date is read from the whole history, before it is cut to size.
  const history = readHistory(home);
  const photos = parsePhotos(at(home, "photos"));
  const baths = readBaths(description);
  return {
    description: asString(at(description, "text")),
    photos: photos.urls,
    photoLabels: photos.labels.some((label) => label !== null) ? photos.labels : [],
    hoaFeeMonthly: hoaFee(home),
    taxAnnual: latestTax(home),
    features: featureTags(home),
    lotSqft: asPositive(at(description, "lot_sqft")),
    stories: integer(at(description, "stories"), 1, 200),
    garageSpaces: integer(at(description, "garage"), 0, 50),
    yearBuilt: yearBuilt(at(description, "year_built"), fetchedAt),
    baths: baths.baths,
    bathsExact: baths.exact,
    // The detail response's own `list_date` was null in every live response seen.
    listDate: isoDate(at(home, "list_date")) ?? listDateFromHistory(history),
    neighborhood: shortText(at(home, "location", "neighborhoods", 0, "name"), 80),
    ...lastSale(home),
    valueEstimate: parseValueEstimate(home),
    history: boundHistory(history),
    dataSheet: parseDataSheet(home),
    notices: parseNotices(home),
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
