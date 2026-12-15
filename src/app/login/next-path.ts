/**
 * Validation of the post-login redirect target. Pure and free of server-only
 * imports so the (client) login form can use it.
 */

const MAX_LENGTH = 2000;

/**
 * Return `raw` only if it is a same-origin path, else "/". Rejected: anything
 * not starting with a single "/", backslashes (browsers treat "/\host" like
 * "//host"), control characters (browsers strip tabs and newlines, so
 * "/\t/host" becomes "//host"), and the login page itself (redirect loop).
 */
export function safeNextPath(raw: string | null | undefined): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LENGTH) return "/";
  if (!raw.startsWith("/") || raw.startsWith("//")) return "/";
  if (raw.includes("\\") || /[\u0000-\u001f\u007f]/.test(raw)) return "/";
  try {
    const parsed = new URL(raw, "http://localhost");
    if (parsed.origin !== "http://localhost") return "/";
    if (parsed.pathname === "/login" || parsed.pathname === "/login/") return "/";
  } catch {
    return "/";
  }
  return raw;
}
