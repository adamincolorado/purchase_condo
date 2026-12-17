/**
 * The realtor's shared list(s) as a search needs them.
 *
 * A list is named by the link the realtor sent (REALTOR_LIST_URLS). It is
 * read from the portal at most every REALTOR_LIST_REFRESH_HOURS (two days by
 * default) and kept in the store in between, reduced to the properties still
 * for sale plus counts of what was left out. A search that asks for fresh
 * data reads it again once the copy is more than an hour old.
 *
 * Nothing here can fail a search: when the portal cannot be read, the last
 * good copy is used and the reason is passed on in words. A copy that could
 * not be renewed for twice the refresh interval no longer says on its own
 * what is for sale: it only marks properties the search itself finds.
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
/** A copy older than this is not used at all. */
const KEEP_DAYS = 14;

/**
 * How long a copy can say on its own that a property is for sale: twice the
 * refresh interval, a day at least. Past that the list has not been readable
 * for a while, and a property only the list has may have sold since; the
 * owner asked for sold properties never to show.
 */
function vouchMs(refreshMs: number): number {
  return Math.max(2 * refreshMs, DAY_MS);
}

const READ_FAILED = "The realtor's list could not be read because of an unexpected error.";
const UNREADABLE_LIST =
  "The realtor's portal (OneHome) returned the list without saying which properties are still for sale, so it is not used. The portal may have changed.";
const EARLIER_COPY = " The copy read earlier is used until the list can be read again.";
const OLD_COPY =
  " The copy read earlier is now too old to say what is still for sale: it only marks the properties the search itself finds, and properties that only the list has are held back until the list can be read again.";
const NOT_RENEWED = "The realtor's list has not been read again for a while.";

/** What is kept in the store for one link. Never the link itself. */
interface StoredList {
  v: 1;
  /** The last good read; null when none has succeeded yet. */
  data: RealtorListData | null;
  /** Set while the latest attempt to read the list failed. */
  failure: { at: string; message: string } | null;
}

/**
 * The pick with the photos it had in the last copy, when that copy knew more
 * of them. For a read whose photo index failed: such a pick arrives with the
 * one photo the list itself carries, and a listing that suddenly has one photo
 * is reported as "changed since analysis", which invites paying for the same
 * analysis again. Photo addresses name photos and never go stale, so the
 * earlier ones are as good as new ones.
 */
function withEarlierPhotos(pick: SourceListing, previous: RealtorListData | null): SourceListing {
  const earlier = previous?.picks.find((candidate) => candidate.id === pick.id);
  if (!earlier || !Array.isArray(earlier.photos) || earlier.photos.length <= pick.photos.length) return pick;
  const { photoLabels: _fewer, ...rest } = pick;
  void _fewer;
  return {
    ...rest,
    photos: earlier.photos,
    photoCount: Math.max(earlier.photos.length, typeof earlier.photoCount === "number" ? earlier.photoCount : 0),
    ...(Array.isArray(earlier.photoLabels) ? { photoLabels: earlier.photoLabels } : {}),
  };
}

/**
 * Read one list from the portal and reduce it. `previous` is the copy in use
 * until now, if any. Throws RealtorListError.
 */
export async function readRealtorList(
  link: PortalLink,
  now: Date = new Date(),
  previous: RealtorListData | null = null,
): Promise<RealtorListData> {
  const portal = await readPortalList(link, {
    // The whole photo index only for what will be shown: the properties still for sale.
    wantPhotos: (row) => parseListEntry(row, { listName: null, fetchedAt: now }).kind === "pick",
  });
  const photoIndexed = new Set(portal.photoIndexed);
  const picks: SourceListing[] = [];
  let sold = 0;
  let offMarket = 0;
  let unusable = 0;
  let unknown = 0;
  let earlierPhotos = 0;
  for (const row of portal.listings) {
    const entry = parseListEntry(row, { listName: portal.name, fetchedAt: now, linkKey: link.key });
    if (entry.kind === "pick") {
      // The same id twice would be shown twice.
      if (picks.some((pick) => pick.id === entry.listing.id)) continue;
      const pick = photoIndexed.has(entry.listing.sourceId) ? entry.listing : withEarlierPhotos(entry.listing, previous);
      if (pick !== entry.listing) earlierPhotos += 1;
      picks.push(pick);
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
  if (earlierPhotos > 0) {
    console.warn(`[listings:onehome] photos: ${earlierPhotos} ${earlierPhotos === 1 ? "property keeps" : "properties keep"} the photos known from the last read`);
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
        next = { v: 1, data: await readRealtorList(link, now, stored.data), failure: null };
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
export type RealtorListTotals = Omit<RealtorListSummary, "matched" | "added" | "dropped" | "outOfArea" | "heldBack"> & {
  /** For sale according to the list, but without an id or a price. */
  unusable: number;
};

export interface RealtorLists {
  /** Every list's for-sale properties, from copies recent enough to vouch for them. */
  picks: SourceListing[];
  /** The same from copies too old for that: they mark what a search finds, and add nothing of their own. */
  markOnly: SourceListing[];
  totals: RealtorListTotals;
  /** Changes whenever the picks or the reported problem could differ. Part of the search cache key. */
  stamp: string;
}

function isOld(list: StoredList, now: Date, vouchForMs: number): boolean {
  return list.data !== null && ageMs(list.data.fetchedAt, now) >= vouchForMs;
}

function combine(lists: readonly StoredList[], stamp: string, now: Date, vouchForMs: number): RealtorLists {
  const withData = lists.flatMap((list) => (list.data ? [list.data] : []));
  const picks: SourceListing[] = [];
  const markOnly: SourceListing[] = [];
  const problems = new Set<string>();
  for (const list of lists) {
    const old = isOld(list, now, vouchForMs);
    if (list.data) (old ? markOnly : picks).push(...list.data.picks);
    if (list.failure) problems.add(list.failure.message + (list.data ? (old ? OLD_COPY : EARLIER_COPY) : ""));
    // Cannot happen while every old copy is the result of a failed read, but an old copy is never used without saying so.
    else if (old) problems.add(NOT_RENEWED + OLD_COPY);
  }
  const sum = (pick: (data: RealtorListData) => number) => withData.reduce((total, data) => total + pick(data), 0);
  return {
    picks,
    markOnly,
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
  const links: PortalLink[] = [];
  for (const raw of getConfig().realtorListUrls) {
    const link = parsePortalLink(raw);
    // Two copies of one link that differ only in what this app does not use are one list: read once, counted once.
    if (link && !links.some((seen) => seen.key === link.key)) links.push(link);
  }
  return links;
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
  if (options.demo) return combine([{ v: 1, data: demoRealtorList(now), failure: null }], "demo", now, Infinity);

  const links = configuredLinks();
  if (links.length === 0) return null;
  const refreshMs = getConfig().realtorListRefreshHours * HOUR_MS;
  const lists = await Promise.all(links.map((link) => loadOne(link, { refreshMs, requested: options.refresh === true, now })));
  const vouchForMs = vouchMs(refreshMs);
  const stamp = sha256Hex(
    JSON.stringify(
      lists.map((list, index) => [links[index].key, list.data?.fetchedAt ?? null, list.failure?.message ?? null, isOld(list, now, vouchForMs)]),
    ),
  ).slice(0, 16);
  return combine(lists, stamp, now, vouchForMs);
}

export function summarizeRealtorLists(
  totals: RealtorListTotals,
  merged: Pick<MergedPicks, "matched" | "added" | "dropped" | "outOfArea" | "heldBack">,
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
    heldBack: merged.heldBack,
    problem: totals.problem,
  };
}
