/**
 * Listing photo URL variants. Client-safe: no server imports.
 *
 * Listing sources hand out small thumbnails by default. Their CDNs usually
 * serve larger renditions under predictable URL variants, but those patterns
 * are not documented, so callers get an ordered list of candidates and fall
 * back to the next one when a candidate fails to load. The last candidate is
 * always the URL exactly as the source gave it.
 */

import { isPickPhotoAddress, sizedPickPhotoAddress } from "./realtor-list/photo-address";

export type PhotoSize = "thumb" | "large";

/**
 * Realtor.com CDN file names look like `<hash>l-m<digits><size>.jpg`, where
 * `<size>` is a rendition code such as `s` (small thumbnail), `od` (original
 * dimensions) or a resize recipe like `od-w480_h360_x2`. Rewriting the size
 * code selects another rendition of the same photo.
 */
const RDCPIX_NAME = /^(.*-m\d+)([a-z]{1,2})?(-w\d+_h\d+(?:_x\d+)?)?\.(jpe?g|webp|png)$/i;

/**
 * Size codes to try, best guess first. None is documented; they come from
 * open-source clients that use them today:
 *   - `od.jpg`: the original upload; largest, size varies.
 *   - `od-w480_h360_x2.webp?w=1080&q=75`: the rendition a widely used scraper
 *     ships (960x720 WebP, resized by the CDN to 1080 wide).
 *   - `od-w480_h360.jpg`: the same recipe at 1x, plausible from the pattern.
 */
const RDCPIX_SUFFIXES: Record<PhotoSize, readonly string[]> = {
  large: ["od.jpg", "od-w480_h360_x2.webp?w=1080&q=75"],
  thumb: ["od-w480_h360.jpg", "od-w480_h360_x2.webp?w=1080&q=75"],
};

function isRdcpixHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "rdcpix.com" || host.endsWith(".rdcpix.com");
}

/**
 * Candidate URLs for one photo, best first.
 *   - `thumb`: card-sized (roughly 480 px wide)
 *   - `large`: gallery / AI-analysis sized (roughly 1000-1300 px on the long edge)
 */
export function photoUrlCandidates(url: string, size: PhotoSize): string[] {
  // A photo from the realtor's list is served by this app, which takes the size as a parameter.
  if (isPickPhotoAddress(url)) return [sizedPickPhotoAddress(url, size)];
  let parsed: URL;
  try {
    // No base URL on purpose: relative URLs (bundled demo photos) throw here
    // and are returned untouched.
    parsed = new URL(url);
  } catch {
    return [url];
  }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || !isRdcpixHost(parsed.hostname)) return [url];

  const slash = parsed.pathname.lastIndexOf("/");
  const dir = parsed.pathname.slice(0, slash + 1);
  const match = RDCPIX_NAME.exec(parsed.pathname.slice(slash + 1));
  if (!match) return [url];

  const prefix = `https://${parsed.host}${dir}${match[1]}`;
  const guesses = RDCPIX_SUFFIXES[size].map((suffix) => prefix + suffix).filter((candidate) => candidate !== url);
  return [...guesses, url];
}
