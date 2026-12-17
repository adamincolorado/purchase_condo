/**
 * Folds the realtor's picks into one search's results. Pure: no I/O.
 *
 * For each property the realtor's list shows as for sale, in this order:
 *
 *   1. The search found it too          -> that result is marked; nothing is listed twice.
 *   2. The search source has it, but the search's own rules left it out
 *      - because it is under contract   -> left out here too.
 *      - because of radius, budget or
 *        type                           -> shown after all, marked: the realtor chose it knowingly.
 *   3. Only the realtor's list has it   -> added as a listing of its own, unless the copy of the
 *                                          list is too old to say it is still for sale (`markOnly`).
 *
 * Cases 2 and 3 stop at REALTOR_PICK_MAX_MILES from the search center: a
 * search around another town altogether is not the place for these picks.
 *
 * A property counts as "the same" by address, unit, price and position (see
 * ./address). A marked search result keeps its own id and data, so an analysis
 * already made of that result stays valid.
 *
 * Known limit: one property can be shown under two ids over time. Added from
 * the list alone (case 3) it has the list's id; once a search finds it (case
 * 1 or 2) it has the search source's id. An analysis is kept per id, so a
 * property that moves from one case to the other - a much wider radius, or
 * the search source picking the listing up later - is analyzed again.
 */
import type { LatLng, Listing, RealtorPick } from "../../types";
import { haversineMiles, roundMiles, type SearchCenter } from "../geo";
import type { SourceListing } from "../source";
import { findSameProperty } from "./address";

/**
 * How far from the search center a pick is still shown when the search itself
 * did not find it. Equal to the widest radius a search can have.
 */
export const REALTOR_PICK_MAX_MILES = 50;

/** A row the search source returned that the search itself did not show, with the rule that left it out. */
export interface LeftOutRow<Reason extends string = string> {
  row: SourceListing;
  reason: Reason;
}

export interface MergedPicks<Reason extends string = string> {
  /** The search's results plus the picks, nearest first. */
  results: Listing[];
  /** Picks the search had found too. */
  matched: number;
  /** Picks shown only because the realtor listed them. */
  added: number;
  /** Picks that cannot be shown: no position on the map, or under contract according to the search source. */
  dropped: number;
  /** Picks the search did not find that lie beyond REALTOR_PICK_MAX_MILES from its center. */
  outOfArea: number;
  /** `markOnly` picks the search source does not have: not shown, because nothing says they are still for sale. */
  heldBack: number;
  /** For each left-out row that is shown after all, the rule that had left it out. */
  restored: Reason[];
}

function buyable(row: Pick<SourceListing, "status">): boolean {
  return row.status === "for_sale" || row.status === "coming_soon";
}

export function mergeRealtorPicks<Reason extends string>(input: {
  results: readonly Listing[];
  leftOut: readonly LeftOutRow<Reason>[];
  picks: readonly SourceListing[];
  /**
   * Picks from a copy of a list that is too old to vouch for them. They still
   * mark what the search found and bring back what its rules left out (the
   * search source says those are for sale), but none is added on the list's
   * word alone.
   */
  markOnly?: readonly SourceListing[];
  center: SearchCenter;
}): MergedPicks<Reason> {
  const { center } = input;
  const results = [...input.results];
  const leftOut = [...input.leftOut];
  const restored: Reason[] = [];
  let matched = 0;
  let added = 0;
  let dropped = 0;
  let outOfArea = 0;
  let heldBack = 0;
  const milesFromCenter = (location: LatLng) => haversineMiles(center, location);

  const fold = (pick: SourceListing, mayAdd: boolean): void => {
    const flag: RealtorPick = pick.realtorPick ?? { list: null, mlsNumber: null };

    // The same entry twice (two lists sharing a property) is one listing.
    const sameEntry = results.findIndex((r) => r.id === pick.id);
    const shown = sameEntry >= 0 ? results[sameEntry] : findSameProperty(pick, results);
    if (shown) {
      // The first list to name a property labels it.
      if (!shown.realtorPick) results[results.indexOf(shown)] = { ...shown, realtorPick: flag };
      matched += 1;
      return;
    }

    const known =
      leftOut.find((entry) => entry.row.id === pick.id)?.row ??
      findSameProperty(
        pick,
        leftOut.map((entry) => entry.row),
      );
    if (known) {
      if (!buyable(known)) {
        dropped += 1;
        return;
      }
      const location = known.location ?? pick.location;
      if (!location) {
        dropped += 1;
        return;
      }
      const miles = milesFromCenter(location);
      if (miles > REALTOR_PICK_MAX_MILES) {
        outOfArea += 1;
        return;
      }
      const index = leftOut.findIndex((entry) => entry.row === known);
      restored.push(leftOut[index].reason);
      leftOut.splice(index, 1);
      results.push({ ...known, location, distanceMiles: roundMiles(miles), realtorPick: flag });
      added += 1;
      return;
    }

    if (!pick.location) {
      dropped += 1;
      return;
    }
    const miles = milesFromCenter(pick.location);
    if (miles > REALTOR_PICK_MAX_MILES) {
      outOfArea += 1;
      return;
    }
    if (!mayAdd) {
      heldBack += 1;
      return;
    }
    results.push({ ...pick, location: pick.location, distanceMiles: roundMiles(miles), realtorPick: flag });
    added += 1;
  };

  for (const pick of input.picks) fold(pick, true);
  for (const pick of input.markOnly ?? []) fold(pick, false);

  results.sort((a, b) => a.distanceMiles - b.distanceMiles || a.id.localeCompare(b.id));
  return { results, matched, added, dropped, outOfArea, heldBack, restored };
}
