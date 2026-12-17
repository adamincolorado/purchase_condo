/** Plain-words summary of the list the buyer's realtor shared, for the note under the funnel. */
import type { RealtorListSummary } from "../api/contracts";
import type { RealtorPick } from "../types";
import { dateShort, EM_DASH, plural } from "./format";

export const REALTOR_PICK_LABEL = "Realtor pick";

/** Hover text for the tag: what it means, plus the realtor's name for the list when known. */
export function realtorPickTitle(pick: RealtorPick): string {
  return pick.list ? `On the list your realtor shared: ${pick.list}` : "On the list your realtor shared";
}

/** "Spring condos, MLS # 5123456", or whichever of the two is known; null when neither is. */
export function realtorPickFacts(pick: RealtorPick): string | null {
  const parts = [pick.list, pick.mlsNumber ? `MLS # ${pick.mlsNumber}` : null].filter((p): p is string => !!p);
  return parts.length > 0 ? parts.join(", ") : null;
}

const count = (n: number) => n.toLocaleString("en-US");

export interface RealtorListNote {
  /** Why the list could not be read or refreshed; shown as a warning. */
  problem: string | null;
  /** What is known about the list; null when nothing has been read from it. */
  summary: string | null;
}

/**
 * The note for one search. `problem` and `summary` can both be set: the list
 * could not be refreshed, and the earlier copy is in use.
 */
export function realtorListNote(list: RealtorListSummary): RealtorListNote {
  const problem = list.problem?.trim() ? list.problem.trim() : null;
  const nothingRead = list.fetchedAt === null && list.total === 0;
  if (nothingRead) return { problem, summary: null };

  const sentences: string[] = [`Realtor's list: ${plural(list.total, "property", "properties")}.`];

  if (list.forSale === 0) {
    if (list.total > 0) sentences.push("None are for sale.");
  } else {
    const clauses: string[] = [];
    if (list.matched > 0) clauses.push(`${count(list.matched)} ${list.matched === 1 ? "was" : "were"} also found by the search and ${list.matched === 1 ? "is" : "are"} marked`);
    if (list.added > 0) clauses.push(`${count(list.added)} ${list.added === 1 ? "was" : "were"} added`);
    if (list.dropped > 0) clauses.push(`${count(list.dropped)} could not be shown`);
    if (list.outOfArea > 0) clauses.push(`${count(list.outOfArea)} ${list.outOfArea === 1 ? "is" : "are"} too far from this search's center to include`);
    const heldBack = list.heldBack ?? 0;
    if (heldBack > 0) clauses.push(`${count(heldBack)} ${heldBack === 1 ? "is" : "are"} held back until the list can be read again`);
    const head = `${count(list.forSale)} ${list.forSale === 1 ? "is" : "are"} for sale`;
    sentences.push(clauses.length > 0 ? `${head}: ${clauses.join(", ")}.` : `${head}.`);
  }

  const leftOut: string[] = [];
  if (list.sold > 0) leftOut.push(`${count(list.sold)} sold`);
  if (list.offMarket > 0) leftOut.push(`${count(list.offMarket)} under contract or off the market`);
  if (leftOut.length > 0) sentences.push(`Left out: ${leftOut.join(", ")}.`);

  if (list.fetchedAt) {
    const read = dateShort(list.fetchedAt);
    if (read !== EM_DASH) sentences.push(`Read ${read}.`);
  }
  return { problem, summary: sentences.join(" ") };
}
