/**
 * Addresses for the photos of a property that only the realtor's list has.
 *
 * The portal hands out photo links that stop working after about half an
 * hour, so a listing cannot carry them: they would be dead long before the
 * list is read again. A listing carries addresses on this app instead,
 *
 *   /api/realtor-photo?l=<list>&p=<property>&m=<photo>
 *
 * which name the photo and never go stale. The app answers each one with a
 * redirect to a link that works right now (see realtor-list/photos.ts).
 *
 * Client-safe: no server imports.
 */

export const PICK_PHOTO_PATH = "/api/realtor-photo";

/** `thumb` is the portal's small rendition (about 300 px wide), `large` its full-size one. */
export type PickPhotoSize = "thumb" | "large";

export interface PickPhotoRef {
  /** Names the realtor's link by its hash; the link itself is a credential and never appears in an address. */
  list: string;
  /** The portal's id of the property. */
  property: string;
  /** The portal's key of the photo, or `#<n>` for the n-th photo when the portal gives no key. */
  photo: string;
}

const LIST = /^[0-9a-f]{16}$/;
const PROPERTY = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,119}$/;
const PHOTO = /^(?:#\d{1,3}|[A-Za-z0-9][A-Za-z0-9._~-]{0,79})$/;

/** True for an id the portal's photos can be asked for by. */
export function isPortalPropertyId(value: string): boolean {
  return PROPERTY.test(value);
}

/** True for a photo key an address can carry. */
export function isPickPhotoKey(value: string): boolean {
  return PHOTO.test(value);
}

/** The address of one photo, without a size: the page adds the size it wants to show. */
export function pickPhotoAddress(ref: PickPhotoRef): string {
  return `${PICK_PHOTO_PATH}?l=${encodeURIComponent(ref.list)}&p=${encodeURIComponent(ref.property)}&m=${encodeURIComponent(ref.photo)}`;
}

export function isPickPhotoAddress(address: string): boolean {
  return address.startsWith(`${PICK_PHOTO_PATH}?`);
}

/** The same address asking for one size. */
export function sizedPickPhotoAddress(address: string, size: PickPhotoSize): string {
  return `${address.replace(/&s=[a-z]*$/, "")}&s=${size}`;
}

/** Null for anything that is not a well-formed photo address of this app. */
export function parsePickPhotoAddress(address: string): (PickPhotoRef & { size: PickPhotoSize | null }) | null {
  if (!isPickPhotoAddress(address)) return null;
  const params = new URLSearchParams(address.slice(PICK_PHOTO_PATH.length + 1));
  const list = params.get("l") ?? "";
  const property = params.get("p") ?? "";
  const photo = params.get("m") ?? "";
  if (!LIST.test(list) || !PROPERTY.test(property) || !PHOTO.test(photo)) return null;
  const size = params.get("s");
  return { list, property, photo, size: size === "thumb" || size === "large" ? size : null };
}
