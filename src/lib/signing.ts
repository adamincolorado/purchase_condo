/**
 * HMAC signatures for data the server hands to the browser and later gets back
 * (listings, proximity results, municipalities, safety assessments).
 *
 * The pipeline is driven from the browser one stage at a time, so later stages
 * receive earlier results in the request body. Signing lets a later stage trust
 * that the data was produced by this server and was not edited in between -
 * which matters because listing fields end up in an AI prompt and photo URLs
 * are fetched server-side. Signatures carry their issue time and expire, so a
 * stale copy cannot be replayed indefinitely.
 *
 * Server-only.
 */
import { createHash, createHmac, scryptSync, timingSafeEqual } from "node:crypto";
import { getConfig } from "./config";
import { stableStringify } from "./util/stable";

let cachedSecret: string | undefined;

/** Fixed, public salt: it only has to make the derived key specific to this app. */
const DERIVATION_SALT = "condo-scout:signing:v2";

/**
 * Signing key. Prefer APP_SECRET; otherwise derive one from the configured
 * secrets so signatures stay valid across serverless instances without any
 * extra setup. With no secrets at all (pure demo mode) a fixed development key
 * is used - nothing of value is protected in that mode.
 *
 * The derivation is deliberately slow (scrypt, once per process): when the
 * only configured secret is a human-chosen APP_PASSWORD, a fast hash would let
 * anyone holding a signed value or session cookie guess the password offline
 * at billions of tries per second.
 */
export function getSigningSecret(): string {
  if (cachedSecret) return cachedSecret;
  const config = getConfig();
  if (config.appSecret) {
    cachedSecret = config.appSecret;
  } else {
    const material = [config.anthropicApiKey, config.rapidApiKey, config.appPassword, config.redisToken]
      .filter(Boolean)
      .join("|");
    cachedSecret = scryptSync(material || "development-only", DERIVATION_SALT, 32).toString("hex");
  }
  return cachedSecret;
}

/** Test hook: forget the memoized secret after changing environment variables. */
export function resetSigningSecretForTests(): void {
  cachedSecret = undefined;
}

/**
 * Signed values are accepted for this long. Listings change (price, photos),
 * so an old copy held by a browser must not be analyzed as if it were current;
 * the page then asks for a new search.
 */
export const SIGNATURE_MAX_AGE_SECONDS = 48 * 3600;
/** Tolerated clock difference between server instances. */
const CLOCK_SKEW_SECONDS = 300;

function mac(kind: string, issuedAt: number, payload: unknown): string {
  return createHmac("sha256", getSigningSecret())
    .update(`${kind}\n${issuedAt}\n${stableStringify(payload)}`)
    .digest("base64url");
}

/** `<issue time, seconds, base 36>.<HMAC over kind, issue time and the canonical JSON>`. */
export function signPayload(kind: string, payload: unknown, now: number = Date.now()): string {
  const issuedAt = Math.floor(now / 1000);
  return `${issuedAt.toString(36)}.${mac(kind, issuedAt, payload)}`;
}

export function verifyPayload(kind: string, payload: unknown, signature: unknown, now: number = Date.now()): boolean {
  if (typeof signature !== "string") return false;
  const dot = signature.indexOf(".");
  if (dot < 1 || dot > 11) return false;
  const stamp = signature.slice(0, dot);
  if (!/^[0-9a-z]+$/.test(stamp)) return false;
  const issuedAt = Number.parseInt(stamp, 36);
  if (!Number.isSafeInteger(issuedAt) || issuedAt.toString(36) !== stamp) return false;
  const age = Math.floor(now / 1000) - issuedAt;
  if (age > SIGNATURE_MAX_AGE_SECONDS || age < -CLOCK_SKEW_SECONDS) return false;
  const expected = Buffer.from(mac(kind, issuedAt, payload));
  const actual = Buffer.from(signature.slice(dot + 1));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** Attach a `sig` covering every other property of `value`. */
export function withSignature<T extends object>(kind: string, value: T, now?: number): T & { sig: string } {
  const { sig: _ignored, ...rest } = value as T & { sig?: string };
  void _ignored;
  return { ...(rest as T), sig: signPayload(kind, rest, now) };
}

/** True when `value.sig` matches the rest of `value` and has not expired. */
export function hasValidSignature(kind: string, value: unknown, now?: number): boolean {
  if (value === null || typeof value !== "object") return false;
  const { sig, ...rest } = value as Record<string, unknown>;
  return verifyPayload(kind, rest, sig, now);
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Kinds of signed payloads; kept in one place so signer and verifier agree. */
export const SIG = {
  listing: "listing.v1",
  geo: "geo.v1",
  area: "area.v1",
  safety: "safety.v1",
} as const;
