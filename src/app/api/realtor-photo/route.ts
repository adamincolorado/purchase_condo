import { connection } from "next/server";
import { route } from "@/lib/api/server";
import { getProviderInfo } from "@/lib/listings";
import { parsePickPhotoAddress, PICK_PHOTO_PATH } from "@/lib/listings/realtor-list/photo-address";
import { freshPickPhotoLink } from "@/lib/listings/realtor-list/photos";

/** A sign-in and one read at the realtor's portal when no working link is remembered. */
export const maxDuration = 60;

/** How long a browser may take "no such photo" for an answer. */
const NOT_FOUND_SECONDS = 120;
/** How long a browser may reuse a redirect, at most. */
const MAX_REDIRECT_SECONDS = 600;

function notFound(): Response {
  // Not asked again on every render: a page of photos that cannot be had would otherwise repeat the question dozens of times.
  return new Response(null, { status: 404, headers: { "Cache-Control": `private, max-age=${NOT_FOUND_SECONDS}` } });
}

const photo = route("realtor-photo", async (request: Request) => {
  const ref = parsePickPhotoAddress(`${PICK_PHOTO_PATH}${new URL(request.url).search}`);
  // Demo mode shows sample data only and never contacts the portal.
  if (!ref || getProviderInfo().isDemo) return notFound();
  const link = await freshPickPhotoLink(ref, ref.size ?? "thumb");
  if (!link) return notFound();
  const seconds = Math.min(MAX_REDIRECT_SECONDS, Math.floor((link.until - Date.now()) / 1000));
  return new Response(null, {
    status: 302,
    headers: {
      Location: link.url,
      // The link works only for a while: this browser may reuse the answer until then, and no shared cache may keep it.
      "Cache-Control": seconds > 0 ? `private, max-age=${seconds}` : "no-store",
      // The photo server has no need to learn which page asked.
      "Referrer-Policy": "no-referrer",
    },
  });
});

/**
 * One photo of a property on the realtor's list: a redirect to a link that
 * works right now. The portal's photo links die within the hour, so listings
 * carry this route's addresses instead (see lib/listings/realtor-list/photo-address.ts).
 */
export async function GET(request: Request): Promise<Response> {
  // Awaited outside the error wrapper: during a build this is how Next learns the route answers per request.
  await connection();
  return photo(request);
}
