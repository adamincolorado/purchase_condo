/**
 * Names, kinds and stable keys for municipalities.
 *
 * Keys look like `oh|lake|painesville-city`: state abbreviation, county slug,
 * name slug + kind. They are cache keys for safety assessments, so they must
 * stay stable and lowercase.
 */
import type { AreaKind, AreaRef } from "../types";

/** State FIPS code -> USPS abbreviation (50 states, DC and inhabited territories). */
export const STATE_FIPS: Readonly<Record<string, string>> = {
  "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT", "10": "DE",
  "11": "DC", "12": "FL", "13": "GA", "15": "HI", "16": "ID", "17": "IL", "18": "IN", "19": "IA",
  "20": "KS", "21": "KY", "22": "LA", "23": "ME", "24": "MD", "25": "MA", "26": "MI", "27": "MN",
  "28": "MS", "29": "MO", "30": "MT", "31": "NE", "32": "NV", "33": "NH", "34": "NJ", "35": "NM",
  "36": "NY", "37": "NC", "38": "ND", "39": "OH", "40": "OK", "41": "OR", "42": "PA", "44": "RI",
  "45": "SC", "46": "SD", "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA",
  "54": "WV", "55": "WI", "56": "WY", "60": "AS", "66": "GU", "69": "MP", "72": "PR", "78": "VI",
};

/** Lowercase ASCII slug: "Fairport Harbor" -> "fairport-harbor", "St. Clair" -> "st-clair". */
export function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Legal/statistical descriptor of a Census record.
 *
 * `municipal` kinds are real local governments; `statistical` ones (CDP,
 * census county division, unorganized territory) are not and never name an
 * area.
 */
export type Descriptor =
  | { type: "municipal"; kind: Exclude<AreaKind, "cdp" | "unincorporated" | "postal_city">; word: string }
  | { type: "statistical"; word: string };

/**
 * Census LSAD codes for the descriptors that matter here. From the Census
 * LSAD code table; NOT verified against live geocoder output in this
 * environment, which is why the NAME suffix wins when the two disagree.
 */
const LSAD_CODES: Readonly<Record<string, Descriptor>> = {
  "21": { type: "municipal", kind: "borough", word: "borough" },
  "25": { type: "municipal", kind: "city", word: "city" },
  "43": { type: "municipal", kind: "town", word: "town" },
  "44": { type: "municipal", kind: "township", word: "township" },
  "47": { type: "municipal", kind: "village", word: "village" },
  "49": { type: "municipal", kind: "township", word: "charter township" },
  "22": { type: "statistical", word: "CCD" },
  "46": { type: "statistical", word: "unorganized territory" },
  "57": { type: "statistical", word: "CDP" },
};

/** Descriptor words as they appear at the end of Census NAME values ("Painesville city"). */
const SUFFIXES: readonly [RegExp, Descriptor][] = [
  [/ charter township$/i, { type: "municipal", kind: "township", word: "charter township" }],
  [/ township$/i, { type: "municipal", kind: "township", word: "township" }],
  [/ city$/i, { type: "municipal", kind: "city", word: "city" }],
  [/ village$/i, { type: "municipal", kind: "village", word: "village" }],
  [/ town$/i, { type: "municipal", kind: "town", word: "town" }],
  [/ borough$/i, { type: "municipal", kind: "borough", word: "borough" }],
  [/ cdp$/i, { type: "statistical", word: "CDP" }],
  [/ ccd$/i, { type: "statistical", word: "CCD" }],
  [/ unorganized territory$/i, { type: "statistical", word: "unorganized territory" }],
];

export function descriptorFromSuffix(name: string | null): Descriptor | null {
  if (!name) return null;
  for (const [re, descriptor] of SUFFIXES) if (re.test(name)) return descriptor;
  return null;
}

/** LSADC first, NAME suffix as fallback; when both are known and disagree, trust the words in NAME. */
export function descriptorFor(lsadc: string | null, name: string | null): Descriptor | null {
  const fromCode = lsadc ? LSAD_CODES[lsadc.padStart(2, "0")] ?? null : null;
  const fromName = descriptorFromSuffix(name);
  if (fromCode && fromName && fromCode.word !== fromName.word) return fromName;
  return fromCode ?? fromName;
}

/** Base name without the descriptor: BASENAME when given, else NAME minus its suffix. */
export function baseName(basename: string | null, name: string | null, descriptor: Descriptor): string | null {
  if (basename) return basename;
  if (!name) return null;
  const stripped = name.replace(new RegExp(`\\s+${descriptor.word.replace(/ /g, "\\s+")}$`, "i"), "").trim();
  return stripped || null;
}

/** "Painesville (city)", "Fairport Harbor (village)", "Concord Township", "Canton Charter Township". */
export function displayName(base: string, descriptor: Extract<Descriptor, { type: "municipal" }>): string {
  if (descriptor.kind === "township") {
    const word = descriptor.word.replace(/\b\w/g, (c) => c.toUpperCase());
    return `${base} ${word}`;
  }
  return `${base} (${descriptor.word})`;
}

/** "Lake County" from a Counties record (NAME normally already ends with "County" / "Parish" / ...). */
export function countyDisplayName(name: string | null, basename: string | null): string | null {
  if (name && /\b(county|parish|borough|census area|municipality|city and borough|municipio|city)$/i.test(name)) return name;
  if (basename) return `${basename} County`;
  return name;
}

export function municipalArea(
  state: string,
  countyBase: string,
  countyName: string,
  base: string,
  descriptor: Extract<Descriptor, { type: "municipal" }>,
): AreaRef {
  return {
    key: `${state.toLowerCase()}|${slugify(countyBase)}|${slugify(`${base} ${descriptor.word}`)}`,
    name: displayName(base, descriptor),
    kind: descriptor.kind,
    county: countyName,
    state,
    source: "census",
  };
}

export function unincorporatedArea(state: string, countyBase: string, countyName: string): AreaRef {
  return {
    key: `${state.toLowerCase()}|${slugify(countyBase)}|unincorporated`,
    name: `Unincorporated ${countyName}`,
    kind: "unincorporated",
    county: countyName,
    state,
    source: "census",
  };
}

/**
 * Place names in the fallback come from a listings source, end up in an AI
 * prompt and in a cache key, and are shown on the page: keep letters, digits
 * and ordinary name punctuation ("St. Clair", "O'Fallon", "Winston-Salem"),
 * drop everything else and bound the length.
 */
export function cleanPlaceName(text: string, maxLength = 60): string {
  return text
    .normalize("NFKC")
    .replace(/[^\p{L}\p{M}\p{N} .'\u2019-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength)
    .trim();
}

/** Fallback when no municipality could be resolved: the listing's postal city. */
export function postalCityArea(city: string, state: string, county: string | null): AreaRef {
  const st = state.replace(/[^A-Za-z ]/g, "").replace(/\s+/g, " ").trim().slice(0, 20).trim().toUpperCase();
  const cityName = cleanPlaceName(city);
  const countyName = county ? cleanPlaceName(county) || null : null;
  return {
    key: `${slugify(st) || "us"}|${slugify(cityName) || "unknown"}-postal`,
    name: `${cityName || "Unknown city"}${st ? `, ${st}` : ""} (postal city)`,
    kind: "postal_city",
    county: countyDisplayName(countyName, countyName),
    state: st,
    source: "listing",
  };
}
