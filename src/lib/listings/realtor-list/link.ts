/**
 * A link to a realtor's shared list on the OneHome client portal, taken apart.
 *
 * The link a realtor's email carries looks like
 *
 *   https://portal.onehome.com/en-US/properties/list?token=<token>&SMS=0&searchId=<id>
 *
 * The token is the recipient's personal pass to the portal (it also encodes
 * who they are), so it is treated as a secret throughout: it comes from an
 * environment variable, travels only to the portal's own service, and is
 * never logged, stored or put into anything the browser receives. Whatever
 * needs to name a link (cache keys, log lines) uses `key`, a hash.
 */
import { ONEHOME_PORTAL_HOST } from "../../config";
import { sha256Hex } from "../../signing";

export interface PortalLink {
  /** The access token from the link. A secret. */
  token: string;
  /** The saved search (the list) the link opens, when the link names one. */
  searchId: string | null;
  /** Short stable name for this link that gives nothing of the token away. */
  key: string;
}

/** Saved-search ids are UUID-like; anything else in that position is ignored rather than sent on. */
const SEARCH_ID = /^[A-Za-z0-9-]{8,64}$/;

/** Null for anything that is not an https link to the portal with a token. */
export function parsePortalLink(raw: string): PortalLink | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname.toLowerCase() !== ONEHOME_PORTAL_HOST) return null;
  const token = url.searchParams.get("token")?.trim();
  if (!token) return null;
  const searchId = url.searchParams.get("searchId")?.trim() ?? "";
  return {
    token,
    searchId: SEARCH_ID.test(searchId) ? searchId : null,
    key: sha256Hex(`onehome-link\n${token}\n${searchId}`).slice(0, 16),
  };
}
