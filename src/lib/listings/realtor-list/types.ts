/**
 * The realtor's shared list: shapes shared by the portal reader, the address
 * matcher and the merge into a search. Types only.
 */
import type { LatLng, ListingAddress } from "../../types";
import type { SourceListing } from "../source";

/**
 * One realtor's list as read from the portal, reduced to what a search needs.
 * Only the properties still for sale are kept as listings; the rest are
 * counted, so the page can say what was left out and why.
 */
export interface RealtorListData {
  /** The realtor's name for the list, when the portal gives one. */
  name: string | null;
  /** ISO time the list was read from the portal. */
  fetchedAt: string;
  /** Properties on the list in total. */
  total: number;
  /** Left out because the list shows them as sold. */
  sold: number;
  /** Left out: under contract, withdrawn, expired and the like. */
  offMarket: number;
  /** Left out: no id or no asking price, so they cannot be shown. */
  unusable: number;
  /**
   * The ones still for sale, normalized like any source's listings, each
   * carrying `realtorPick`. Their `id` is what they are shown under when the
   * search itself does not have the property.
   */
  picks: SourceListing[];
}

/** What the address matcher looks at. Search rows and list entries both fit. */
export interface MatchSubject {
  address: Pick<ListingAddress, "line" | "unit" | "zip">;
  /** Null when the source hides or lacks the coordinates. */
  location: LatLng | null;
  /** Asking price in dollars. */
  price: number;
  sqft: number | null;
}
