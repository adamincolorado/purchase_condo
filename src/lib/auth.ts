/**
 * Optional password gate: stateless signed session cookies, request
 * classification for the proxy, and login throttling.
 *
 * Everything here is a small function with its inputs passed in (secret,
 * password, clock), so it can be unit-tested without Next. The proxy and the
 * login/logout route handlers are thin wrappers around it.
 *
 * Runs on the Node.js runtime (Next's `proxy` file convention defaults to it),
 * so `node:crypto` is available in the proxy as well. Server-only.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { getConfig } from "./config";
import { getSigningSecret, sha256Hex } from "./signing";
import type { Store } from "./store";

export const SESSION_COOKIE = "condo_session";
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

const TOKEN_VERSION = "v1";
/** Clock skew tolerated when checking that an expiry is not absurdly far ahead. */
const MAX_EXPIRY_SKEW_SECONDS = 60;
const MAX_TOKEN_LENGTH = 200;

/** What is needed to issue or check a session. `null` context = the gate is off. */
export interface AuthContext {
  password: string;
  /** MAC key; see getSigningSecret(). */
  secret: string;
}

/** The active gate configuration, or null when APP_PASSWORD is unset (gate off). */
export function getAuthContext(): AuthContext | null {
  const { appPassword } = getConfig();
  if (!appPassword) return null;
  return { password: appPassword, secret: getSigningSecret() };
}

// ---------------------------------------------------------------------------
// Constant-time comparison
// ---------------------------------------------------------------------------

/**
 * Compare two strings without leaking where they differ or how long they are:
 * both sides are hashed to a fixed length first, then compared with
 * timingSafeEqual (which throws on unequal lengths).
 */
export function safeEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a, "utf8").digest();
  const right = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(left, right);
}

// ---------------------------------------------------------------------------
// Session tokens:  v1.<expiryEpochSeconds>.<base64url HMAC-SHA256>
// ---------------------------------------------------------------------------

/**
 * The MAC covers the version, the expiry and a hash of the password, so
 * changing APP_PASSWORD invalidates every outstanding session. The "session"
 * label keeps this MAC from ever colliding with the payload signatures made
 * with the same key in signing.ts.
 */
function sessionMac(context: AuthContext, expiry: number): string {
  return createHmac("sha256", context.secret)
    .update(`session\n${TOKEN_VERSION}\n${expiry}\n${sha256Hex(context.password)}`)
    .digest("base64url");
}

export function createSessionToken(
  context: AuthContext,
  nowMs: number = Date.now(),
  ttlSeconds: number = SESSION_TTL_SECONDS,
): string {
  const expiry = Math.floor(nowMs / 1000) + ttlSeconds;
  return `${TOKEN_VERSION}.${expiry}.${sessionMac(context, expiry)}`;
}

export function verifySessionToken(
  token: string | null | undefined,
  context: AuthContext,
  nowMs: number = Date.now(),
): boolean {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [version, expiryText, mac] = parts;
  if (version !== TOKEN_VERSION || !/^\d{1,12}$/.test(expiryText)) return false;

  const expiry = Number(expiryText);
  const nowSeconds = Math.floor(nowMs / 1000);
  if (expiry <= nowSeconds) return false;
  // We never issue a token living longer than the TTL, so a later expiry is bogus.
  if (expiry > nowSeconds + SESSION_TTL_SECONDS + MAX_EXPIRY_SKEW_SECONDS) return false;

  return safeEqual(mac, sessionMac(context, expiry));
}

// ---------------------------------------------------------------------------
// Cookie headers
// ---------------------------------------------------------------------------

/**
 * Secure is required over https and always wanted on Vercel (which terminates
 * TLS in front of the function, so the request URL may still say http).
 * Plain-http localhost keeps working because Secure is omitted there.
 */
export function isSecureRequest(
  request: { url: string; headers: Headers },
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (env.VERCEL) return true;
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwarded) return forwarded === "https";
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

function cookieHeader(value: string, maxAgeSeconds: number, secure: boolean): string {
  return [
    `${SESSION_COOKIE}=${value}`,
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

/** `Set-Cookie` value that starts a session. */
export function sessionCookieHeader(token: string, secure: boolean): string {
  return cookieHeader(token, SESSION_TTL_SECONDS, secure);
}

/** `Set-Cookie` value that removes the session cookie (attributes must match to overwrite it). */
export function clearedCookieHeader(secure: boolean): string {
  return cookieHeader("", 0, secure);
}

// ---------------------------------------------------------------------------
// Which requests the gate protects
// ---------------------------------------------------------------------------

const PUBLIC_EXACT_PATHS: ReadonlySet<string> = new Set([
  "/login",
  "/api/auth/login",
  "/api/auth/logout",
  "/favicon.ico",
  "/robots.txt",
  "/manifest.webmanifest",
]);
const PUBLIC_PREFIXES = ["/_next/", "/demo/"] as const;
const STATIC_FILE = /\.(?:ico|png|jpe?g|gif|svg|webp|avif|css|js|map|txt|xml|woff2?|ttf|otf|webmanifest)$/i;

export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

/**
 * True for paths that must stay reachable without a session: the login page and
 * its two endpoints, Next internals and static public files.
 *
 * The static-file rule never applies under /api, so a route handler cannot be
 * exposed by naming it "something.png". Only the exact login/logout routes are
 * exempt, not the rest of /api/auth.
 */
export function isPublicPath(pathname: string): boolean {
  // Tolerate one trailing slash ("/login/").
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (PUBLIC_EXACT_PATHS.has(path)) return true;
  if (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true;
  if (isApiPath(pathname)) return false;
  return STATIC_FILE.test(path);
}

export type GateDecision = { action: "allow" } | { action: "deny"; kind: "api" | "page" };

/** The gate's whole policy in one pure function; the proxy only acts on its result. */
export function decideAccess(input: {
  pathname: string;
  sessionCookie: string | undefined;
  context: AuthContext | null;
  nowMs?: number;
}): GateDecision {
  const { pathname, sessionCookie, context, nowMs } = input;
  if (!context) return { action: "allow" };
  if (isPublicPath(pathname)) return { action: "allow" };
  if (verifySessionToken(sessionCookie, context, nowMs)) return { action: "allow" };
  return { action: "deny", kind: isApiPath(pathname) ? "api" : "page" };
}

// ---------------------------------------------------------------------------
// Login throttling
// ---------------------------------------------------------------------------

export const LOGIN_MAX_FAILURES = 10;
export const LOGIN_WINDOW_SECONDS = 15 * 60;
/** Fixed pause after a wrong password, so guessing cannot be run at full speed. */
export const LOGIN_FAILURE_DELAY_MS = 400;

/**
 * Client address for throttling: the first X-Forwarded-For entry, else
 * X-Real-IP. Vercel sets these itself; behind any other proxy a client could
 * spoof them, which only weakens the throttle, never the password check.
 */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const candidate = forwarded || headers.get("x-real-ip")?.trim();
  return candidate ? candidate.slice(0, 100) : "unknown";
}

interface FailureState {
  count: number;
  /** Epoch ms when the window ends; fixed at the first failure. */
  resetAt: number;
}

export function loginFailureKey(ip: string): string {
  return `login-fail:v1:${sha256Hex(ip)}`;
}

async function readFailures(store: Store, ip: string, nowMs: number): Promise<FailureState | null> {
  const state = await store.get<FailureState>(loginFailureKey(ip));
  if (!state || typeof state.count !== "number" || typeof state.resetAt !== "number") return null;
  return state.resetAt > nowMs ? state : null;
}

/**
 * Has this client used up its failed attempts? The counter lives in the shared
 * store. With the in-memory backend (Vercel without Redis) each serverless
 * instance counts separately and counts vanish on cold start, so this is
 * best-effort throttling; a store error also fails open rather than locking
 * the owner out.
 */
export async function getLoginThrottle(
  store: Store,
  ip: string,
  nowMs: number = Date.now(),
): Promise<{ blocked: boolean; retryAfterSeconds: number }> {
  const state = await readFailures(store, ip, nowMs);
  if (!state || state.count < LOGIN_MAX_FAILURES) return { blocked: false, retryAfterSeconds: 0 };
  return { blocked: true, retryAfterSeconds: Math.max(1, Math.ceil((state.resetAt - nowMs) / 1000)) };
}

/** Count one failed attempt. Read-modify-write, so concurrent failures can be undercounted. */
export async function recordLoginFailure(store: Store, ip: string, nowMs: number = Date.now()): Promise<void> {
  const existing = await readFailures(store, ip, nowMs);
  const next: FailureState = existing
    ? { count: existing.count + 1, resetAt: existing.resetAt }
    : { count: 1, resetAt: nowMs + LOGIN_WINDOW_SECONDS * 1000 };
  const ttl = Math.max(1, Math.ceil((next.resetAt - nowMs) / 1000));
  await store.set(loginFailureKey(ip), next, ttl);
}

export async function clearLoginFailures(store: Store, ip: string): Promise<void> {
  await store.delete(loginFailureKey(ip));
}
