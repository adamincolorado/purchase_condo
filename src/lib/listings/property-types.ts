/**
 * Map a source's free-form property type string onto our PropertyType.
 *
 * Sources disagree on spelling ("condos", "condo", "CONDO_TOWNHOME", "Co-op"),
 * and the type is the main filter, so classification happens here, in our
 * code, for every listing regardless of what the request asked the source for.
 */
import type { PropertyType } from "../types";

const EXACT: Record<string, PropertyType> = {
  condo: "condo",
  condos: "condo",
  condominium: "condo",
  condop: "condo",
  // Combined source categories: a buyer asking for condos expects these, and
  // they cannot be split without a detail call. The townhome share of them is
  // a known imprecision, preferable to dropping every condo in the category.
  condo_townhome: "condo",
  condo_townhome_rowhome_coop: "condo",
  coop: "coop",
  co_op: "coop",
  cooperative: "coop",
  apartment: "apartment",
  apartments: "apartment",
  townhome: "townhouse",
  townhomes: "townhouse",
  townhouse: "townhouse",
  townhouses: "townhouse",
  rowhome: "townhouse",
  row_house: "townhouse",
  single_family: "single_family",
  single_family_residence: "single_family",
  multi_family: "multi_family",
  duplex_triplex: "multi_family",
  duplex: "multi_family",
  triplex: "multi_family",
  mobile: "mobile",
  manufactured: "mobile",
  mobile_home: "mobile",
  land: "land",
  lot: "land",
  lots_land: "land",
};

/** Normalize "Co-op", "CONDO TOWNHOME", "condo-townhome" to snake case. */
function normalizeKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function classifyPropertyType(raw: string | null | undefined): PropertyType {
  if (!raw) return "other";
  const key = normalizeKey(raw);
  if (key === "") return "other";
  return EXACT[key] ?? "other";
}
