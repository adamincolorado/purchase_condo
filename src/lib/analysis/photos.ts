/**
 * Downloads listing photos and prepares them for the AI model: each photo is
 * fetched (trying larger renditions first), resized so its long edge fits the
 * configured limit, and re-encoded as JPEG.
 *
 * Photo URLs come from signed listing data, but they are still fetched
 * defensively: https only, public hostnames that resolve to public addresses
 * only (checked again on every redirect), raster images only, bounded size
 * and time.
 *
 * Server-only.
 */
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import sharp from "sharp";
import { getConfig } from "../config";
import { photoUrlCandidates } from "../listings/photo-urls";
import { errorMessage, fetchWithTimeout, mapLimit } from "../util/async";

export interface PreparedPhoto {
  /** The URL that was actually downloaded. */
  url: string;
  /** Base64 JPEG. */
  data: string;
  mediaType: "image/jpeg";
  width: number;
  height: number;
}

export interface PhotoBatch {
  photos: PreparedPhoto[];
  /** How many listing photos were attempted. */
  attempted: number;
  failed: number;
  /** How many distinct photo addresses there were to choose from. Absent from older callers' stand-ins. */
  available?: number;
}

const FETCH_CONCURRENCY = 6;
const PER_PHOTO_TIMEOUT_MS = 12_000;
/** All photo downloads together must not eat the time budget of the analysis. */
const TOTAL_TIMEOUT_MS = 45_000;
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
/** Anything smaller is an icon or tracking pixel, not a photo. */
const MIN_EDGE_PX = 64;
const JPEG_QUALITY = 80;
const MAX_REDIRECTS = 3;
/** What a listing photo can be. Notably not SVG, which is a document rather than a picture. */
const PHOTO_FORMATS: ReadonlySet<string> = new Set(["jpeg", "png", "webp", "avif", "heif", "gif"]);

/** Resolves a hostname to its IP addresses; replaced in tests. */
export type HostResolver = (hostname: string) => Promise<string[]>;

const systemResolver: HostResolver = async (hostname) =>
  (await lookup(hostname, { all: true })).map((entry) => entry.address);

const NON_PUBLIC = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 96], // unspecified, loopback and the old "IPv4-compatible" form (::10.0.0.1)
  ["64:ff9b::", 96], // NAT64: an IPv4 address in IPv6 clothing
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64],
  ["2001::", 23], // protocol assignments, including Teredo tunnels (2001::/32)
  ["2001:db8::", 32],
  ["2002::", 16], // 6to4: embeds an IPv4 address
  ["3fff::", 20], // documentation
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, "ipv6");
}

/** False for loopback, private, link-local (cloud metadata), reserved and multicast addresses. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !NON_PUBLIC.check(address, "ipv4");
  // The IPv6 check also applies the IPv4 rules to IPv4-mapped addresses (::ffff:10.0.0.1).
  if (family === 6) return !NON_PUBLIC.check(address, "ipv6");
  return false;
}

/**
 * Refuse hostnames that resolve to anything but public addresses. Fails
 * closed: a name that cannot be resolved is not fetched. (The connection
 * itself resolves the name again, so this narrows rather than eliminates a
 * DNS-rebinding race; together with signed inputs that is enough here.)
 */
async function assertPublicHost(hostname: string, resolveHost: HostResolver): Promise<void> {
  let addresses: string[];
  try {
    addresses = await resolveHost(hostname);
  } catch {
    throw new Error("host could not be resolved");
  }
  if (addresses.length === 0 || addresses.some((address) => !isPublicAddress(address))) {
    throw new Error("host resolves to a non-public address");
  }
}

async function readCapped(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("image is too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

const PRIVATE_HOST_SUFFIXES = [".local", ".localhost", ".internal", ".lan", ".home", ".corp", ".test", ".invalid"];

/**
 * Only public https URLs are fetched. IP literals and internal-looking names
 * are refused so a crafted listing can never point the server at its own
 * network or a cloud metadata endpoint.
 */
export function isFetchablePhotoUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  if (!host.includes(".") || host.startsWith("[") || host.endsWith(".")) return false;
  if (/^\d+(\.\d+){3}$/.test(host) || /^[0-9a-f:]+$/.test(host)) return false;
  if (host === "localhost" || PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;
  return true;
}

async function download(url: string, signal: AbortSignal, userAgent: string, resolveHost: HostResolver): Promise<Buffer> {
  let current = url;
  // Redirects are followed by hand so every hop gets the same checks as the first URL.
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isFetchablePhotoUrl(current)) throw new Error("redirected to a disallowed address");
    await assertPublicHost(new URL(current).hostname, resolveHost);
    const response = await fetchWithTimeout(current, {
      timeoutMs: PER_PHOTO_TIMEOUT_MS,
      signal,
      headers: { Accept: "image/avif,image/webp,image/jpeg,image/png,image/*;q=0.8", "User-Agent": userAgent },
      redirect: "manual",
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location) throw new Error(`HTTP ${response.status} without a location`);
      try {
        current = new URL(location, current).toString();
      } catch {
        throw new Error("redirected to an invalid address");
      }
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`HTTP ${response.status}`);
    }
    // Media types are case-insensitive.
    const type = (response.headers.get("content-type") ?? "").trim().toLowerCase();
    if (type && !type.startsWith("image/") && !type.startsWith("application/octet-stream")) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`not an image (${type.split(";")[0]})`);
    }
    const declared = Number.parseInt(response.headers.get("content-length") ?? "", 10);
    if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("image is too large");
    }
    const bytes = await readCapped(response, MAX_DOWNLOAD_BYTES);
    if (bytes.length === 0) throw new Error("empty response");
    return bytes;
  }
  throw new Error("too many redirects");
}

async function toJpeg(bytes: Buffer, maxEdgePx: number): Promise<{ data: Buffer; width: number; height: number }> {
  const { format } = await sharp(bytes, { failOn: "none", limitInputPixels: 60_000_000 }).metadata();
  if (!format || !PHOTO_FORMATS.has(format)) throw new Error(`unsupported image format (${format ?? "unknown"})`);
  const { data, info } = await sharp(bytes, { failOn: "none", limitInputPixels: 60_000_000 })
    .rotate() // honor EXIF orientation before the metadata is dropped
    .resize({ width: maxEdgePx, height: maxEdgePx, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
  if (Math.max(info.width, info.height) < MIN_EDGE_PX) throw new Error("image is too small to be a photo");
  return { data, width: info.width, height: info.height };
}

async function prepareOne(
  originalUrl: string,
  maxEdgePx: number,
  signal: AbortSignal,
  userAgent: string,
  resolveHost: HostResolver,
): Promise<{ photo: PreparedPhoto; candidateIndex: number } | { error: string }> {
  const candidates = photoUrlCandidates(originalUrl, "large").filter(isFetchablePhotoUrl);
  if (candidates.length === 0) return { error: "URL is not a public https address" };
  let lastError = "no candidate worked";
  for (let index = 0; index < candidates.length; index++) {
    if (signal.aborted) return { error: "ran out of time" };
    try {
      const bytes = await download(candidates[index], signal, userAgent, resolveHost);
      const jpeg = await toJpeg(bytes, maxEdgePx);
      return {
        photo: {
          url: candidates[index],
          data: jpeg.data.toString("base64"),
          mediaType: "image/jpeg",
          width: jpeg.width,
          height: jpeg.height,
        },
        candidateIndex: index,
      };
    } catch (error) {
      lastError = errorMessage(error);
    }
  }
  return { error: lastError };
}

/**
 * At most `max` of `items`, in their order. With more than that, the picks
 * are spread evenly from the first to the last: listings order their photos
 * room by room, so the first N of 45 would show the front rooms three times
 * each and never reach the baths, the basement or the grounds.
 */
export function pickSpread<T>(items: readonly T[], max: number): T[] {
  if (max <= 0) return [];
  if (items.length <= max) return [...items];
  if (max === 1) return [items[0]];
  const picked: T[] = [];
  const step = (items.length - 1) / (max - 1);
  for (let i = 0; i < max; i += 1) picked.push(items[Math.round(i * step)]);
  return picked;
}

/** Rooms whose condition decides most of what a buyer will have to spend; their photos are kept first. */
const KEY_ROOMS: ReadonlySet<string> = new Set(["kitchen", "bathroom"]);

/**
 * Which photos to look at when a listing has more than `max`: positions in
 * listing order, given what the listing source says each photo shows (null
 * where it does not say).
 *
 * With no labels at all the picks are simply spread evenly. With labels, the
 * lead photo is kept, then the kitchen and bathroom photos (each kind up to a
 * third of the places), and the places that are left are dealt out one at a
 * time to every other kind of room in turn. So every kind of room is seen,
 * and the rooms photographed from six angles are the ones that give up
 * photos. Within one kind of room the picks are spread evenly.
 */
export function pickPhotoIndexes(labels: readonly (string | null | undefined)[], max: number): number[] {
  const all = labels.map((_, index) => index);
  if (max <= 0) return [];
  if (all.length <= max) return all;
  if (!labels.some((label) => label)) return pickSpread(all, max);

  // Every photo but the lead one, grouped by what it shows, in order of first appearance.
  const groups = new Map<string, number[]>();
  for (const index of all.slice(1)) {
    const kind = labels[index] || "";
    const group = groups.get(kind);
    if (group) group.push(index);
    else groups.set(kind, [index]);
  }

  const places = new Map<string, number>();
  let left = max - 1;
  const give = (kind: string, group: number[], limit: number): boolean => {
    const has = places.get(kind) ?? 0;
    if (left === 0 || has >= Math.min(group.length, limit)) return false;
    places.set(kind, has + 1);
    left -= 1;
    return true;
  };
  const dealRounds = (kinds: [string, number[]][], limit: number) => {
    for (let gave = true; gave && left > 0; ) {
      gave = false;
      for (const [kind, group] of kinds) gave = give(kind, group, limit) || gave;
    }
  };
  const keyRooms = [...groups].filter(([kind]) => KEY_ROOMS.has(kind));
  dealRounds(keyRooms, Math.max(1, Math.floor(max / 3)));
  dealRounds([...groups].filter(([kind]) => !KEY_ROOMS.has(kind)), Infinity);
  // Only when the other rooms ran out first: the key rooms beyond their third.
  dealRounds(keyRooms, Infinity);

  const picked = [0];
  for (const [kind, group] of groups) picked.push(...pickSpread(group, places.get(kind) ?? 0));
  return picked.sort((a, b) => a - b);
}

/**
 * Prepare up to `maxPhotos` photos in listing order. When the listing has
 * more, the ones looked at are chosen from across the whole set (see
 * `pickPhotoIndexes`). Photos that cannot be loaded are skipped; the caller
 * decides what a short batch means.
 */
export async function preparePhotos(
  photoUrls: readonly string[],
  options: {
    listingId: string;
    maxPhotos?: number;
    maxEdgePx?: number;
    /** What the source says each of `photoUrls` shows, in the same order. */
    labels?: readonly (string | null)[];
    resolveHost?: HostResolver;
    /** Shorter overall time limit than the default, in milliseconds. */
    timeoutMs?: number;
  },
): Promise<PhotoBatch> {
  const config = getConfig();
  const maxPhotos = options.maxPhotos ?? config.maxPhotosPerListing;
  const maxEdgePx = options.maxEdgePx ?? config.photoMaxEdgePx;
  // Distinct addresses in listing order, each with its label when the labels line up with the list.
  const labels = options.labels && options.labels.length === photoUrls.length ? options.labels : null;
  const unique: string[] = [];
  const uniqueLabels: (string | null)[] = [];
  photoUrls.forEach((url, index) => {
    if (unique.includes(url)) return;
    unique.push(url);
    uniqueLabels.push(labels ? labels[index] : null);
  });
  const wanted = pickPhotoIndexes(uniqueLabels, maxPhotos).map((index) => unique[index]);
  if (wanted.length === 0) return { photos: [], attempted: 0, failed: 0, available: unique.length };

  const deadline = AbortSignal.timeout(Math.max(1_000, Math.min(TOTAL_TIMEOUT_MS, options.timeoutMs ?? TOTAL_TIMEOUT_MS)));
  const results = await mapLimit(wanted, FETCH_CONCURRENCY, (url) =>
    prepareOne(url, maxEdgePx, deadline, config.userAgent, options.resolveHost ?? systemResolver),
  );

  const photos: PreparedPhoto[] = [];
  const candidateUse = new Map<number, number>();
  const errors = new Map<string, number>();
  for (const result of results) {
    if ("photo" in result) {
      photos.push(result.photo);
      candidateUse.set(result.candidateIndex, (candidateUse.get(result.candidateIndex) ?? 0) + 1);
    } else {
      errors.set(result.error, (errors.get(result.error) ?? 0) + 1);
    }
  }

  // One compact line per listing: enough to see from the logs which URL
  // rendition works in production and why photos were dropped.
  const used = [...candidateUse.entries()].map(([index, count]) => `#${index}x${count}`).join(" ");
  const failed = [...errors.entries()].map(([reason, count]) => `${reason} x${count}`).join("; ");
  const largest = photos.reduce((max, photo) => Math.max(max, photo.width, photo.height), 0);
  console.info(
    `[photos] ${options.listingId}: ${photos.length}/${wanted.length} ready, renditions ${used || "none"}, largest edge ${largest}px` +
      (failed ? `, failed: ${failed}` : ""),
  );

  return { photos, attempted: wanted.length, failed: wanted.length - photos.length, available: unique.length };
}
