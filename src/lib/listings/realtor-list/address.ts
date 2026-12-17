/**
 * Decides whether a property on the realtor's shared list and a search row are
 * the same physical property (same building and same unit). The two feeds use
 * different ids and write addresses differently, so the comparison works on a
 * normalized address key plus coordinates, price and size.
 *
 * Precision comes first: a false match hides a distinct property or flags the
 * wrong one, while a missed match only shows a property twice. Whenever the
 * evidence is thin or conflicting, the answer is "not the same".
 */
import { haversineMiles, isValidLatLng } from "../geo";
import type { LatLng } from "../../types";
import type { MatchSubject } from "./types";

/** The parts of a street address that identify a property, normalized for comparison. */
export interface AddressKey {
  /** House number as written, uppercased, without spaces ("7551", "7551A", "12-14"); null when the line has none. */
  number: string | null;
  /** Street name tokens after the house number and before any unit: lowercase, punctuation removed,
   *  directionals and street-type words in their short USPS form (["n", "example", "ave"]). */
  street: string[];
  /** Unit without its designator, uppercased, letters and digits plus "-" where two numbers meet
   *  ("12", "4B", "E9", "12C", "3-12" for building 3 unit 12), leading zeros dropped; null when none. */
  unit: string | null;
  /** First five digits of the ZIP; null when unknown. */
  zip: string | null;
}

const METERS_PER_MILE = 1609.344;

/** One unit present, one absent: the records must also be this close (and equally priced). */
const ONE_SIDED_UNIT_MAX_M = 75;
/** No unit on either side: prices further apart than this fraction are different offers. */
const UNITLESS_PRICE_TOLERANCE = 0.2;
/** No unit on either side: sizes further apart than this fraction are different apartments. */
const UNITLESS_SQFT_TOLERANCE = 0.15;
/** Different known ZIPs are tolerated only for records this close (boundary or typo). */
const ZIP_MISMATCH_MAX_M = 100;
/** Identical text farther apart than this is two towns sharing a street name. */
const SAME_TEXT_MAX_M = 3000;
/** Street lists that differ only by a dropped type or directional. */
const PARTIAL_STREET_MAX_M = 150;
/** Spelling variants of the same street ("Mc Kinley" / "McKinley", "Fifth" / "5th"). */
const SPELLING_VARIANT_MAX_M = 40;
/** Hidden address: only coordinates, price and size can vouch for it. */
const HIDDEN_ADDRESS_MAX_M = 30;
/** In findSameProperty, the nearest must be at least this many times closer than the runner-up. */
const NEAREST_RATIO = 2;

const DIRECTIONALS: Record<string, string> = {
  north: "n",
  south: "s",
  east: "e",
  west: "w",
  northeast: "ne",
  northwest: "nw",
  southeast: "se",
  southwest: "sw",
  n: "n",
  s: "s",
  e: "e",
  w: "w",
  ne: "ne",
  nw: "nw",
  se: "se",
  sw: "sw",
};

const STREET_TYPES: Record<string, string> = {
  street: "st",
  st: "st",
  str: "st",
  avenue: "ave",
  ave: "ave",
  av: "ave",
  road: "rd",
  rd: "rd",
  drive: "dr",
  dr: "dr",
  lane: "ln",
  ln: "ln",
  court: "ct",
  ct: "ct",
  boulevard: "blvd",
  blvd: "blvd",
  place: "pl",
  pl: "pl",
  circle: "cir",
  cir: "cir",
  circ: "cir",
  trail: "trl",
  trl: "trl",
  parkway: "pkwy",
  pkwy: "pkwy",
  pky: "pkwy",
  terrace: "ter",
  ter: "ter",
  terr: "ter",
  highway: "hwy",
  hwy: "hwy",
  square: "sq",
  sq: "sq",
  way: "way",
  cove: "cv",
  cv: "cv",
  crossing: "xing",
  xing: "xing",
  point: "pt",
  pt: "pt",
  ridge: "rdg",
  rdg: "rdg",
  run: "run",
  path: "path",
  commons: "cmns",
  cmns: "cmns",
  heights: "hts",
  hts: "hts",
  landing: "lndg",
  lndg: "lndg",
  loop: "loop",
  pike: "pike",
  plaza: "plz",
  plz: "plz",
  alley: "aly",
  aly: "aly",
  extension: "ext",
  ext: "ext",
};

/** Words (and "#") that always introduce a unit when they follow the street name. */
const UNIT_DESIGNATORS = new Set(["#", "unit", "apt", "apartment", "suite", "ste", "bldg", "building", "trlr"]);

/**
 * Designator words that also occur in street names ("Parking Lot Rd", "Floor Ave"): they start a
 * unit only when a unit value follows. Matches the list parser's designators plus "no" and "number".
 */
const AMBIGUOUS_DESIGNATORS = new Set(["lot", "spc", "space", "no", "number", "fl", "floor"]);

function isDesignator(token: string): boolean {
  return UNIT_DESIGNATORS.has(token) || AMBIGUOUS_DESIGNATORS.has(token);
}

/** A token that can be a unit value: has a digit, is a single letter, or is "#" before one. */
function looksLikeUnitValue(token: string): boolean {
  return token === "#" || /\d/.test(token) || /^[a-z]$/.test(token);
}

/** Unit field values that mean "no unit". */
const EMPTY_UNIT = /^\s*(?:n\/a|none|-+)?\s*$/i;

/** "7551", "7551A", "7551-A", "12-14". */
const HOUSE_NUMBER = /^\d+(?:-?[a-z]|-\d+)?$/;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[.,']/g, "")
    .replace(/#/g, " # ")
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

function unitFromTokens(tokens: readonly string[]): string | null {
  const pieces = tokens.filter((t) => !isDesignator(t)).flatMap((t) => t.match(/[a-z0-9]+/g) ?? []);
  // Where a number meets a number across a space or punctuation the break is kept, so building 3
  // unit 12 ("3-12") stays apart from unit 312; "4-B" and "A-12" still fold to "4B" and "A12".
  let unit = "";
  for (const piece of pieces) {
    if (/\d$/.test(unit) && /^\d/.test(piece)) unit += "-";
    unit += piece;
  }
  // Leading zeros of a number are padding ("0502" is 502); an all-zero unit stays "0", not "none".
  unit = unit.replace(/(^|-)0+(?=\d)/g, "$1").toUpperCase();
  return unit.length > 0 ? unit : null;
}

/** Index where the line's unit tail starts, or -1. `tokens` start right after the house number. */
function unitTailStart(tokens: readonly string[]): number {
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i];
    if (t === "#") return i;
    // A designator word as the first street word is the street name itself ("No Name Rd", "Lot Ln").
    if (i === 0) continue;
    if (UNIT_DESIGNATORS.has(t)) return i;
    if (AMBIGUOUS_DESIGNATORS.has(t) && looksLikeUnitValue(tokens[i + 1])) return i;
  }
  return -1;
}

function normalizeStreetToken(token: string): string {
  const bare = token.replace(/[^a-z0-9]/g, "");
  // "Saint" is never a street type, so mapping it to "st" anywhere is safe and lines it up with "St Clair".
  if (bare === "saint") return "st";
  return DIRECTIONALS[bare] ?? STREET_TYPES[bare] ?? bare;
}

export function addressKey(address: MatchSubject["address"]): AddressKey {
  const zipMatch = /^\s*(\d{5})/.exec(address.zip ?? "");
  const zip = zipMatch ? zipMatch[1] : null;

  const tokens = tokenize(address.line ?? "");
  const hasNumber = tokens.length > 0 && HOUSE_NUMBER.test(tokens[0]);
  const rest = hasNumber ? tokens.slice(1) : tokens;
  const tailAt = unitTailStart(rest);
  const streetTokens = tailAt === -1 ? rest : rest.slice(0, tailAt);
  const lineUnit = tailAt === -1 ? null : unitFromTokens(rest.slice(tailAt));

  const rawUnit = address.unit;
  const fieldUnit = rawUnit === null || EMPTY_UNIT.test(rawUnit) ? null : unitFromTokens(tokenize(rawUnit));

  return {
    number: hasNumber ? tokens[0].toUpperCase() : null,
    // Without a house number the line is a placeholder ("Address not disclosed"), not a street.
    street: hasNumber ? streetTokens.map(normalizeStreetToken).filter((t) => t.length > 0) : [],
    // The MLS unit field is the agent's deliberate entry, so it wins over a tail in the line.
    unit: fieldUnit ?? lineUnit,
    zip,
  };
}

interface StreetParts {
  pre: string | null;
  core: string[];
  type: string | null;
  post: string | null;
}

const TYPE_VALUES = new Set(Object.values(STREET_TYPES));
const DIRECTIONAL_VALUES = new Set(Object.values(DIRECTIONALS));

/** Split off a leading and a trailing directional, never consuming the last name word. */
function directionalParts(street: readonly string[]): StreetParts {
  const tokens = [...street];
  let pre: string | null = null;
  let post: string | null = null;
  if (tokens.length > 1 && DIRECTIONAL_VALUES.has(tokens[0])) pre = tokens.shift() ?? null;
  if (tokens.length > 1 && DIRECTIONAL_VALUES.has(tokens[tokens.length - 1])) post = tokens.pop() ?? null;
  return { pre, core: tokens, type: null, post };
}

/** Split into [predirectional] name [type] [postdirectional], never consuming the last name word. */
function streetParts(street: readonly string[]): StreetParts {
  const parts = directionalParts(street);
  const tokens = parts.core;
  if (tokens.length > 1 && TYPE_VALUES.has(tokens[tokens.length - 1])) parts.type = tokens.pop() ?? null;
  return parts;
}

/**
 * One side has one more trailing street-type word than the other, all else equal ("Oak Ridge Dr" /
 * "Oak Ridge"): the shorter side's last word may be part of the name with its real type dropped.
 */
function droppedTrailingType(a: readonly string[], b: readonly string[]): boolean {
  const pa = directionalParts(a);
  const pb = directionalParts(b);
  if (!partsCompatible(pa, pb)) return false;
  const [short, long] = pa.core.length < pb.core.length ? [pa.core, pb.core] : [pb.core, pa.core];
  return (
    short.length >= 1 &&
    long.length === short.length + 1 &&
    TYPE_VALUES.has(long[long.length - 1]) &&
    sameTokens(long.slice(0, -1), short)
  );
}

function sameTokens(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

function compatible(a: string | null, b: string | null): boolean {
  return a === null || b === null || a === b;
}

/** The directionals and types do not contradict each other (N vs S, Ave vs Ct). */
function partsCompatible(a: StreetParts, b: StreetParts): boolean {
  if (!compatible(a.type, b.type)) return false;
  const singleA = a.pre === null || a.post === null;
  const singleB = b.pre === null || b.post === null;
  // With one directional per side, before the name on one and after it on the other is the same word moved.
  if (singleA && singleB) return compatible(a.pre ?? a.post, b.pre ?? b.post);
  return compatible(a.pre, b.pre) && compatible(a.post, b.post);
}

const ORDINALS: Record<string, string> = {
  first: "1st",
  second: "2nd",
  third: "3rd",
  fourth: "4th",
  fifth: "5th",
  sixth: "6th",
  seventh: "7th",
  eighth: "8th",
  ninth: "9th",
  tenth: "10th",
  eleventh: "11th",
  twelfth: "12th",
};

/**
 * Whether two different street names plausibly spell the same street: run together they are
 * equal ("Mc Kinley" / "McKinley", "Fifth" / "5th"), or they share a word ("State Route 84" / "SR 84").
 * Without this, any two streets meeting at a corner would pass the short-distance rule.
 */
function spellingVariants(a: readonly string[], b: readonly string[]): boolean {
  const ordinal = (t: string) => ORDINALS[t] ?? t;
  const ja = a.map(ordinal);
  const jb = b.map(ordinal);
  if (ja.join("") === jb.join("")) return true;
  return ja.some((t) => jb.includes(t));
}

function usableLocation(location: LatLng | null): LatLng | null {
  if (location === null) return null;
  if (!Number.isFinite(location.lat) || !Number.isFinite(location.lng)) return null;
  return isValidLatLng(location.lat, location.lng) ? location : null;
}

function metersBetween(a: LatLng | null, b: LatLng | null): number | null {
  const la = usableLocation(a);
  const lb = usableLocation(b);
  if (la === null || lb === null) return null;
  return haversineMiles(la, lb) * METERS_PER_MILE;
}

function within(meters: number | null, max: number): boolean {
  return meters !== null && meters <= max;
}

function usableAmount(value: number | null): number | null {
  return value !== null && Number.isFinite(value) && value > 0 ? value : null;
}

/** Both amounts known and within `tolerance` of the larger one. */
function amountsAgree(a: number | null, b: number | null, tolerance: number): boolean {
  const x = usableAmount(a);
  const y = usableAmount(b);
  if (x === null || y === null) return false;
  return Math.abs(x - y) <= tolerance * Math.max(x, y);
}

function sameKeyedProperty(a: MatchSubject, ka: AddressKey, b: MatchSubject, kb: AddressKey): boolean {
  const meters = metersBetween(a.location, b.location);

  if (ka.unit !== null && kb.unit !== null && ka.unit !== kb.unit) return false;

  if (ka.number === null || kb.number === null) {
    const sqftAgrees = a.sqft === null || b.sqft === null || a.sqft === b.sqft;
    return within(meters, HIDDEN_ADDRESS_MAX_M) && a.price === b.price && sqftAgrees;
  }

  if (ka.number !== kb.number) return false;

  // Neither feed names a unit: two apartments in one building would look identical, so the offer
  // must back the match. Price or size agreeing is enough; feeds lag each other on price cuts.
  if (ka.unit === null && kb.unit === null) {
    const priceAgrees = amountsAgree(a.price, b.price, UNITLESS_PRICE_TOLERANCE);
    if (!priceAgrees && !amountsAgree(a.sqft, b.sqft, UNITLESS_SQFT_TOLERANCE)) return false;
  }

  if ((ka.unit === null) !== (kb.unit === null)) {
    if (a.price !== b.price) return false;
    if (meters !== null && meters > ONE_SIDED_UNIT_MAX_M) return false;
  }

  if (ka.zip !== null && kb.zip !== null && ka.zip !== kb.zip && !within(meters, ZIP_MISMATCH_MAX_M)) return false;

  if (sameTokens(ka.street, kb.street)) {
    if (meters !== null) return meters <= SAME_TEXT_MAX_M;
    // Without a distance only an equal ZIP keeps the same street text in another town out.
    return ka.zip !== null && ka.zip === kb.zip;
  }

  if (meters === null) return false;
  if (meters <= PARTIAL_STREET_MAX_M && droppedTrailingType(ka.street, kb.street)) return true;
  const pa = streetParts(ka.street);
  const pb = streetParts(kb.street);
  // Contradicting directionals or types (N vs S Main, Example Ave vs Example Ct) are different streets
  // even when close: they can meet at a corner.
  if (!partsCompatible(pa, pb)) return false;
  if (sameTokens(pa.core, pb.core)) return meters <= PARTIAL_STREET_MAX_M;
  return meters <= SPELLING_VARIANT_MAX_M && spellingVariants(pa.core, pb.core);
}

/** True when the two records describe the same property. Symmetric. */
export function sameProperty(a: MatchSubject, b: MatchSubject): boolean {
  return sameKeyedProperty(a, addressKey(a.address), b, addressKey(b.address));
}

/**
 * The one candidate that is the same property as `subject`, or null when there is none
 * or when more than one candidate matches and they cannot be told apart.
 */
export function findSameProperty<T extends MatchSubject>(subject: MatchSubject, candidates: readonly T[]): T | null {
  const key = addressKey(subject.address);
  const matches = candidates
    .map((candidate) => ({ candidate, key: addressKey(candidate.address) }))
    .filter((m) => sameKeyedProperty(subject, key, m.candidate, m.key));
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0].candidate;

  const exact = matches.filter((m) => sameTokens(m.key.street, key.street) && m.key.unit === key.unit);
  if (exact.length === 1) return exact[0].candidate;
  const pool = exact.length > 1 ? exact : matches;

  const ranked: { candidate: T; meters: number }[] = [];
  for (const m of pool) {
    const meters = metersBetween(subject.location, m.candidate.location);
    // A candidate without coordinates could be the nearest; it cannot be ruled out.
    if (meters === null) return null;
    ranked.push({ candidate: m.candidate, meters });
  }
  ranked.sort((x, y) => x.meters - y.meters);
  const [nearest, runnerUp] = ranked;
  if (runnerUp.meters > 0 && runnerUp.meters >= NEAREST_RATIO * nearest.meters) return nearest.candidate;
  return null;
}
