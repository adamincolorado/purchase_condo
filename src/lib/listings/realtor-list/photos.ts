/**
 * Photo links for the properties that only the realtor's list has.
 *
 * The portal signs every photo link and lets it die after about half an hour,
 * so links cannot be kept with a listing. A listing carries lasting addresses
 * on this app instead (see photo-address.ts), and the portal's links are
 * fetched when photos are actually shown or analyzed:
 *
 *   - the small renditions of a whole list, in one request  (cards, thumbnails)
 *   - one property's full-size photos, in one request       (the gallery, the analysis)
 *
 * Each of those is a sign-in plus one read-only request to the portal, and
 * the answer is remembered for as long as its links work. A failed fetch is
 * remembered for a few minutes too, so a page of photos that cannot be had
 * does not turn into a stream of requests.
 *
 * Server-only.
 */
import { getStore, keys } from "../../store";
import type { Listing } from "../../types";
import { shareInflight } from "../../util/inflight";
import { asNumber, at } from "../json";
import { configuredLinks, storedRealtorList } from "./index";
import type { PortalLink } from "./link";
import { readPortalPhotos, readPortalPhotoSets, RealtorListError } from "./onehome";
import { portalPhotos, type PortalPhoto } from "./parse";
import { isPortalPropertyId, pickPhotoAddress, type PickPhotoRef, type PickPhotoSize } from "./photo-address";

const MINUTE_MS = 60_000;
/** A link is handed out only while it has at least this long left to work. */
const MARGIN_MS = 5 * MINUTE_MS;
/** Links are remembered at most this long, whatever they say about themselves. */
const MAX_KEEP_MS = 25 * MINUTE_MS;
/** For links that do not say when they stop working. */
const DEFAULT_KEEP_MS = 10 * MINUTE_MS;
/** After a failed fetch the portal is left alone for this long. */
const RETRY_AFTER_FAILURE_MS = 3 * MINUTE_MS;
/** How long this instance trusts its note of which properties are on a list... */
const ON_LIST_KEEP_MS = MINUTE_MS;
/** ...and how soon a "not on it" is checked against the stored list again (a property may just have joined). */
const ON_LIST_RECHECK_MS = 5_000;

/**
 * When a signed link says it stops working (epoch ms); null when it does not
 * say. The portal's links carry a signed token with an expiry claim.
 */
export function linkExpiry(url: string): number | null {
  let values: string[];
  try {
    values = [...new URL(url).searchParams.values()];
  } catch {
    return null;
  }
  for (const value of values) {
    const parts = value.split(".");
    if (parts.length !== 3) continue;
    try {
      const claims: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
      const expires = asNumber(at(claims, "exp"));
      // Seconds since 1970, within this century.
      if (expires !== null && expires > 1e9 && expires < 5e9) return expires * 1000;
    } catch {
      // Not a token.
    }
  }
  return null;
}

/** Until when a set of links can be handed out. */
function keepUntil(links: readonly string[], now: number): number {
  const expiries = links.map(linkExpiry).filter((expiry): expiry is number => expiry !== null);
  if (expiries.length === 0) return now + DEFAULT_KEEP_MS;
  const life = Math.min(...expiries) - now;
  // Normally up to a margin before the end. Links that live only minutes are kept for half of what
  // is left, and for a minute at least: otherwise every photo on a page would be a request to the
  // portal. (That minute also covers links that claim to be dead on arrival; this server's clock or
  // the portal's may be off, so they are still handed out and the browser finds out.)
  const keep = life > 2 * MARGIN_MS ? life - MARGIN_MS : Math.max(life / 2, MINUTE_MS);
  return now + Math.min(keep, MAX_KEEP_MS);
}

/** What is remembered under one key. `value` null: the last fetch failed, and `until` says when to try again. */
interface Remembered<T> {
  v: 1;
  until: number;
  value: T | null;
}

function isRemembered(value: unknown): value is Remembered<unknown> {
  return value !== null && typeof value === "object" && (value as Remembered<unknown>).v === 1 && typeof (value as Remembered<unknown>).until === "number";
}

/** This instance's copy, so a page of thumbnails costs one store read rather than one each. */
const memory = new Map<string, Remembered<unknown>>();

function remember(key: string, entry: Remembered<unknown>, now: number): void {
  if (memory.size >= 100) {
    for (const [name, held] of memory) if (held.until <= now) memory.delete(name);
    if (memory.size >= 100) memory.clear();
  }
  memory.set(key, entry);
}

/** Which properties are on each list's stored copy, by link key: a gallery asks about one property dozens of times. */
const onListNotes = new Map<string, { readAt: number; ids: Set<string> }>();

/** Test hook: forget this instance's copies. */
export function forgetPickPhotosForTests(): void {
  memory.clear();
  onListNotes.clear();
}

/** The portal ids of the for-sale properties on the list as last read. Never throws. */
async function idsOnList(link: PortalLink, fresh: boolean): Promise<Set<string>> {
  const note = onListNotes.get(link.key);
  if (note && !fresh && Date.now() - note.readAt < ON_LIST_KEEP_MS) return note.ids;
  return shareInflight(`realtor-photos:on-list:${link.key}`, async () => {
    let ids = new Set<string>();
    try {
      const list = await storedRealtorList(link);
      ids = new Set((list?.picks ?? []).map((pick) => pick.sourceId).filter(isPortalPropertyId));
    } catch (error) {
      // By kind only: a message could quote what was stored.
      console.warn(`[listings:onehome] photos: the stored list could not be read (${error instanceof Error ? error.name : "error"})`);
    }
    onListNotes.set(link.key, { readAt: Date.now(), ids });
    return ids;
  });
}

/**
 * Whether a property is on the list as last read. A photo address is not a
 * way to ask the portal about any other property, nor a way to fill this
 * app's memory: for an id that is not on the list nothing is fetched and
 * nothing is kept.
 */
async function onList(link: PortalLink, propertyId: string): Promise<boolean> {
  if ((await idsOnList(link, false)).has(propertyId)) return true;
  const note = onListNotes.get(link.key);
  if (note && Date.now() - note.readAt < ON_LIST_RECHECK_MS) return false;
  return (await idsOnList(link, true)).has(propertyId);
}

interface Fetched<T> {
  value: T;
  /** Every link in `value`, to work out how long it can be kept. */
  links: string[];
}

/**
 * The value under `key` while it is good, else a fresh one. `fetchFresh`
 * answers null when there is nothing to be had; that, like a failure, is
 * remembered for a few minutes and reported as null.
 */
async function remembered<T>(key: string, fetchFresh: () => Promise<Fetched<T> | null>): Promise<{ value: T; until: number } | null> {
  // A stored entry without a value (damaged, or written by other code) counts as a remembered failure.
  const answer = (entry: Remembered<unknown>) => (entry.value == null ? null : { value: entry.value as T, until: entry.until });
  const local = memory.get(key);
  if (local && local.until > Date.now()) return answer(local);

  return shareInflight(`realtor-photos:${key}`, async () => {
    const store = getStore();
    const stored = await store.get<unknown>(key);
    if (isRemembered(stored) && stored.until > Date.now()) {
      remember(key, stored, Date.now());
      return answer(stored);
    }
    let fetched: Fetched<T> | null = null;
    try {
      fetched = await fetchFresh();
    } catch (error) {
      // The reader has already logged why; anything else is logged by kind only, since messages can quote requests.
      if (!(error instanceof RealtorListError)) {
        console.warn(`[listings:onehome] photos: reading failed (${error instanceof Error ? error.name : "error"})`);
      }
    }
    // The clock is read again here: the portal may have taken seconds to answer.
    const now = Date.now();
    const next: Remembered<T> = fetched
      ? { v: 1, until: keepUntil(fetched.links, now), value: fetched.value }
      : { v: 1, until: now + RETRY_AFTER_FAILURE_MS, value: null };
    const seconds = Math.floor((next.until - now) / 1000);
    if (seconds > 0) {
      remember(key, next, now);
      await store.set(key, next, seconds);
    }
    return answer(next);
  });
}

/** Photos by the portal's property id. */
type PhotoSets = Record<string, PortalPhoto[]>;

/** The small photos of every for-sale property on one list. */
function listPhotos(link: PortalLink) {
  return remembered<PhotoSets>(keys.realtorPhotos(link.key, "all"), async () => {
    const ids = [...(await idsOnList(link, true))];
    if (ids.length === 0) return null;
    const value: PhotoSets = {};
    const links: string[] = [];
    for (const [id, media] of await readPortalPhotoSets(link, ids)) {
      value[id] = portalPhotos(media);
      for (const photo of value[id]) if (photo.medium) links.push(photo.medium);
    }
    return { value, links };
  });
}

/** One property's photos with full-size links. Only for a property on the list as last read. */
async function propertyPhotos(link: PortalLink, propertyId: string) {
  // Checked before anything is looked up or remembered under the id: see onList.
  if (!(await onList(link, propertyId))) return null;
  return remembered<PortalPhoto[]>(keys.realtorPhotos(link.key, propertyId), async () => {
    const value = portalPhotos(await readPortalPhotos(link, propertyId));
    return { value, links: value.flatMap((photo) => [photo.large, photo.medium].filter((url): url is string => url !== null)) };
  });
}

/**
 * The configured link a photo address belongs to. An address made under an
 * earlier link (the realtor shared the list again, so the link changed) still
 * names its property: the list that has that property now answers for it.
 */
async function linkFor(ref: PickPhotoRef): Promise<PortalLink | null> {
  const links = configuredLinks();
  const named = links.find((candidate) => candidate.key === ref.list);
  if (named) return named;
  for (const candidate of links) {
    if (await onList(candidate, ref.property)) return candidate;
  }
  return null;
}

/**
 * The links of the photo an address names, among one property's photos. What
 * was remembered comes from the store and may not have the shape expected, so
 * only an https link is ever passed on.
 */
function photoIn(photos: unknown, key: string): { medium: string | null; large: string | null } | null {
  if (!Array.isArray(photos)) return null;
  const found: unknown = photos.find((candidate: unknown) => candidate !== null && typeof candidate === "object" && (candidate as PortalPhoto).key === key);
  if (!found) return null;
  const https = (value: unknown) => (typeof value === "string" && value.startsWith("https://") ? value : null);
  return { medium: https((found as PortalPhoto).medium), large: https((found as PortalPhoto).large) };
}

export interface PickPhotoLink {
  url: string;
  /** Epoch ms until which the link can be relied on. */
  until: number;
}

/**
 * A link that works right now for the photo an address names; null when the
 * address names nothing this app knows, or the portal cannot be asked.
 */
export async function freshPickPhotoLink(ref: PickPhotoRef, size: PickPhotoSize): Promise<PickPhotoLink | null> {
  if (!isPortalPropertyId(ref.property)) return null;
  const link = await linkFor(ref);
  if (!link) return null;
  if (size === "thumb") {
    const sets = await listPhotos(link);
    if (!sets) return null;
    // An id is looked up among the set's own entries only: it comes from the address, and "constructor" is a valid id.
    if (Object.hasOwn(sets.value, ref.property)) {
      const photo = photoIn(sets.value[ref.property], ref.photo);
      const url = photo?.medium ?? photo?.large ?? null;
      return url ? { url, until: sets.until } : null;
    }
    // The list's photos were read, but before this property was on it: its own photos are asked for instead.
  }
  const photos = await propertyPhotos(link, ref.property);
  const photo = photoIn(photos?.value, ref.photo);
  const url = size === "thumb" ? (photo?.medium ?? photo?.large ?? null) : (photo?.large ?? photo?.medium ?? null);
  return photos && url ? { url, until: photos.until } : null;
}

/**
 * A list-only listing made ready for an analysis:
 *   - the description and photos a search response had to cut for size are put
 *     back, from a stored copy that still describes the same offer;
 *   - `photoSources` gets a full-size download link for every photo, fetched
 *     from the portal now, because such links cannot be kept.
 * Returned unchanged where neither can be done. Never throws.
 */
export async function loadPickDetails(listing: Listing): Promise<Listing> {
  const { photoSources: _never, ...clean } = listing;
  void _never;
  if (listing.source !== "onehome") return clean;
  try {
    return await pickDetails(clean);
  } catch (error) {
    // By kind only: a message could quote what was stored or asked for.
    console.warn(`[listings:onehome] details: reading failed (${error instanceof Error ? error.name : "error"})`);
    return clean;
  }
}

async function pickDetails(clean: Listing): Promise<Listing> {
  for (const link of configuredLinks()) {
    const list = await storedRealtorList(link);
    const pick = list?.picks.find((candidate) => candidate.id === clean.id);
    if (!pick) continue;

    let next: Listing = clean;
    if (!clean.detailsComplete && pick.price === clean.price && pick.status === clean.status) {
      const { photoLabels: _cut, trimmed: _was, ...rest } = clean;
      void _cut;
      void _was;
      next = {
        ...rest,
        description: pick.description,
        photos: pick.photos,
        photoCount: pick.photoCount,
        ...(pick.photoLabels ? { photoLabels: pick.photoLabels } : {}),
        detailsComplete: true,
      };
    }

    const propertyId = pick.sourceId;
    const fresh = isPortalPropertyId(propertyId) ? await propertyPhotos(link, propertyId) : null;
    const photos = (fresh?.value ?? []).flatMap((photo) => {
      const source = photo.large ?? photo.medium;
      return source === null ? [] : [{ ...photo, source }];
    });
    // Without fresh links the listing keeps its addresses; nothing can be downloaded from those, and the analysis says so.
    if (photos.length === 0) return next;
    const { photoLabels: _old, ...rest } = next;
    void _old;
    return {
      ...rest,
      photos: photos.map((photo) => pickPhotoAddress({ list: link.key, property: propertyId, photo: photo.key })),
      photoSources: photos.map((photo) => photo.source),
      photoCount: photos.length,
      ...(photos.some((photo) => photo.label !== null) ? { photoLabels: photos.map((photo) => photo.label) } : {}),
    };
  }
  return clean;
}
