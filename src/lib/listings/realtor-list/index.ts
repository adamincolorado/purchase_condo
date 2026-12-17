/**
 * The realtor's shared list(s) as a search needs them.
 *
 * A list is named by the link the realtor sent (REALTOR_LIST_URLS). It is
 * read from the portal at most every REALTOR_LIST_REFRESH_HOURS (two days by
 * default) and kept in the store in between, reduced to the properties still
 * for sale plus counts of what was left out. Pressing "refresh" on a search
 * reads it again once the copy is more than an hour old.
 *
 * Nothing here can fail a search: when the portal cannot be read, the last
 * good copy is used and the reason is passed on in words.
 *
 * Server-only.
 */
import type { RealtorListSummary } from "../../api/contracts";
import { getConfig } from "../../config";
import { sha256Hex } from "../../signing";
import { getStore, keys, TTL } from "../../store";
import { shareInflight } from "../../util/inflight";
import type { SourceListing } from "../source";
import { demoRealtorList } from "./demo";
import { parsePortalLink, type PortalLink } from "./link";
import type { MergedPicks } from "./merge";
import { readPortalList, RealtorListError } from "./onehome";
import { parseListEntry } from "./parse";
import type { RealtorListData } from "./types";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** After a failed read the portal is left alone for this long. */
const RETRY_AFTER_FAILURE_MS = HOUR_MS;
/** A requested refresh reads the list again only when the copy is older than this... */
const REQUESTED_REFRESH_MIN_AGE_MS = HOUR_MS;
/** ...and tries again this soon after a failure. */
const REQUESTED_RETRY_AFTER_FAILURE_MS = 5 * 60_000;
/** A copy older than this is no longer trusted to say what is for sale. */
const KEEP_DAYS = 14;

const READ_FAILED = "The realtor's list could not be read because of an unexpected error.";
const UNREADABLE_LIST =
  "The realtor's portal (OneHome) returned the list without saying which properties are still for sale, so it is not used. The portal may have changed.";
const EARLIER_COPY = " The copy read earlier is used until the list can be read again.";

/** What is kept in the store for one link. Never the link itself. */
interface StoredList {
  v: 1;
  /** The last good read; null when none has succeeded yet. */
  data: RealtorListData | null;
  /** Set while the latest attempt to read the list failed. */
  failure: { at: string; message: string } | null;
}

/** Read one list from the portal and reduce it. Throws RealtorListError. */
export async function readRealtorList(link: PortalLink, now: Date = new Date()): Promise<RealtorListData> {
  const portal = await readPortalList(link, {
    // The whole photo index only for what will be shown: the properties still for sale.
    wantPhotos: (row) => parseListEntry(row, { listName: null, fetchedAt: now }).kind === "pick",
  });
  const picks: SourceListing[] = [];
  let sold = 0;
  let offMarket = 0;
  let unusable = 0;
  let unknown = 0;
  for (const row of portal.listings) {
    const entry = parseListEntry(row, { listName: portal.name, fetchedAt: now, linkKey: link.key });
    if (entry.kind === "pick") {
      // The same id twice would be shown twice.
      if (!picks.some((pick) => pick.id === entry.listing.id)) picks.push(entry.listing);
    } else if (entry.kind === "sold") sold += 1;
    else if (entry.kind === "off_market") offMarket += 1;
    else if (entry.kind === "unusable") unusable += 1;
    else unknown += 1;
  }
  // Not one status understood: the answer has a shape this reader does not know. Showing nothing
  // and calling everything "off the market" would be a guess presented as a fact.
  if (portal.listings.length > 0 && unknown === portal.listings.length) {
    console.warn(`[listings:onehome] none of ${unknown} list entries has a status this reader understands`);
    throw new RealtorListError("unexpected", UNREADABLE_LIST);
  }
  return {
    name: portal.name,
    fetchedAt: now.toISOString(),
    total: portal.total,
    sold,
    // An entry whose state is not stated is left out rather than shown as for sale.
    offMarket: offMarket + unknown,
    unusable,
    picks,
  };
}

function ageMs(iso: string, now: Date): number {
  const then = Date.parse(iso);
  return Number.isNaN(then) ? Infinity : now.getTime() - then;
}

function isStoredList(value: unknown): value is StoredList {
  return value !== null && typeof value === "object" && (value as StoredList).v === 1;
}

/** Whatever is in the store is only used when it has the shape this module wrote. */
function isListData(value: unknown): value is RealtorListData {
  if (value === null || typeof value !== "object") return false;
  const data = value as RealtorListData;
  return (
    typeof data.fetchedAt === "string" &&
    Array.isArray(data.picks) &&
    data.picks.every((pick: unknown) => pick !== null && typeof pick === "object" && typeof (pick as SourceListing).id === "string")
  );
}

async function readStored(link: PortalLink, now: Date): Promise<StoredList> {
  const stored = await getStore().get<unknown>(keys.realtorList(link.key));
  if (!isStoredList(stored)) return { v: 1, data: null, failure: null };
  const data = isListData(stored.data) && ageMs(stored.data.fetchedAt, now) < KEEP_DAYS * DAY_MS ? stored.data : null;
  return { v: 1, data, failure: stored.failure ?? null };
}

async function loadOne(link: PortalLink, options: { refreshMs: number; requested: boolean; now: Date }): Promise<StoredList> {
  const { now, requested } = options;
  try {
    const stored = await readStored(link, now);
    const maxAgeMs = requested ? Math.min(options.refreshMs, REQUESTED_REFRESH_MIN_AGE_MS) : options.refreshMs;
    if (stored.data && ageMs(stored.data.fetchedAt, now) < maxAgeMs) return { v: 1, data: stored.data, failure: null };
    const retryMs = requested ? REQUESTED_RETRY_AFTER_FAILURE_MS : RETRY_AFTER_FAILURE_MS;
    if (stored.failure && ageMs(stored.failure.at, now) < retryMs) return stored;

    return await shareInflight(`realtor-list:${link.key}`, async () => {
      let next: StoredList;
      try {
        next = { v: 1, data: await readRealtorList(link, now), failure: null };
      } catch (error) {
        if (!(error instanceof RealtorListError)) {
          const text = error instanceof Error ? `${error.name}: ${error.message}` : "unknown error";
          console.warn(`[listings:onehome] reading the list failed: ${text.split(link.token).join("[hidden]").slice(0, 300)}`);
        }
        const message = error instanceof RealtorListError ? error.message : READ_FAILED;
        next = { v: 1, data: stored.data, failure: { at: now.toISOString(), message } };
      }
      const saved = await getStore().set(keys.realtorList(link.key), next, KEEP_DAYS * TTL.day);
      if (!saved) console.warn("[listings:onehome] the list could not be saved; it will be read from the portal again on the next search");
      return next;
    });
  } catch {
    // The store and the reader both fail soft; this only guards the promise that a search never fails here.
    return { v: 1, data: null, failure: { at: now.toISOString(), message: READ_FAILED } };
  }
}

/** The lists' own totals; a search adds what became of the for-sale ones. */
export type RealtorListTotals = Omit<RealtorListSummary, "matched" | "added" | "dropped" | "outOfArea"> & {
  /** For sale according to the list, but without an id or a price. */
  unusable: number;
};

export interface RealtorLists {
  /** Every list's for-sale properties. */
  picks: SourceListing[];
  totals: RealtorListTotals;
  /** Changes whenever the picks or the reported problem could differ. Part of the search cache key. */
  stamp: string;
}

function combine(lists: readonly StoredList[], stamp: string): RealtorLists {
  const withData = lists.flatMap((list) => (list.data ? [list.data] : []));
  const problems = new Set<string>();
  for (const list of lists) {
    if (list.failure) problems.add(list.failure.message + (list.data ? EARLIER_COPY : ""));
  }
  const sum = (pick: (data: RealtorListData) => number) => withData.reduce((total, data) => total + pick(data), 0);
  return {
    picks: withData.flatMap((data) => data.picks),
    totals: {
      // The oldest copy in use: the honest answer to "how current is this?"
      fetchedAt: withData.length > 0 ? withData.map((data) => data.fetchedAt).sort()[0] : null,
      total: sum((data) => data.total),
      forSale: sum((data) => data.picks.length + data.unusable),
      sold: sum((data) => data.sold),
      offMarket: sum((data) => data.offMarket),
      unusable: sum((data) => data.unusable),
      problem: problems.size > 0 ? [...problems].join(" ") : null,
    },
    stamp,
  };
}

/** The realtor's links from the configuration, taken apart. */
export function configuredLinks(): PortalLink[] {
  return getConfig()
    .realtorListUrls.map(parsePortalLink)
    .filter((link): link is PortalLink => link !== null);
}

/** The copy of one list kept from its last good read; null when there is none in date. Never contacts the portal. */
export async function storedRealtorList(link: PortalLink, now: Date = new Date()): Promise<RealtorListData | null> {
  return (await readStored(link, now)).data;
}

/**
 * The realtor's lists for one search; null when none is set up. Never throws.
 * In demo mode the bundled fictional list is used and no portal is contacted.
 */
export async function loadRealtorLists(options: { demo: boolean; refresh?: boolean; now?: Date }): Promise<RealtorLists | null> {
  const now = options.now ?? new Date();
  if (options.demo) return combine([{ v: 1, data: demoRealtorList(now), failure: null }], "demo");

  const links = configuredLinks();
  if (links.length === 0) return null;
  const refreshMs = getConfig().realtorListRefreshHours * HOUR_MS;
  const lists = await Promise.all(links.map((link) => loadOne(link, { refreshMs, requested: options.refresh === true, now })));
  const stamp = sha256Hex(
    JSON.stringify(lists.map((list, index) => [links[index].key, list.data?.fetchedAt ?? null, list.failure?.message ?? null])),
  ).slice(0, 16);
  return combine(lists, stamp);
}

export function summarizeRealtorLists(
  totals: RealtorListTotals,
  merged: Pick<MergedPicks, "matched" | "added" | "dropped" | "outOfArea">,
): RealtorListSummary {
  return {
    fetchedAt: totals.fetchedAt,
    total: totals.total,
    forSale: totals.forSale,
    sold: totals.sold,
    offMarket: totals.offMarket,
    matched: merged.matched,
    added: merged.added,
    dropped: merged.dropped + totals.unusable,
    outOfArea: merged.outOfArea,
    problem: totals.problem,
  };
}
