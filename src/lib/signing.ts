/**
 * HMAC signatures for data the server hands to the browser and later gets back
 * (listings, proximity results, municipalities, safety assessments).
 *
 * The pipeline is driven from the browser one stage at a time, so later stages
 * receive earlier results in the request body. Signing lets a later stage trust
 * that the data was produced by this server and was not edited in between -
 * which matters because listing fields end up in an AI prompt and photo URLs
 * are fetched server-side.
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

export function signPayload(kind: string, payload: unknown): string {
  return createHmac("sha256", getSigningSecret()).update(`${kind}\n${stableStringify(payload)}`).digest("base64url");
}

export function verifyPayload(kind: string, payload: unknown, signature: unknown): boolean {
  if (typeof signature !== "string" || signature.length === 0) return false;
  const expected = Buffer.from(signPayload(kind, payload));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** Attach a `sig` covering every other property of `value`. */
export function withSignature<T extends object>(kind: string, value: T): T & { sig: string } {
  const { sig: _ignored, ...rest } = value as T & { sig?: string };
  void _ignored;
  return { ...(rest as T), sig: signPayload(kind, rest) };
}

/** True when `value.sig` matches the rest of `value`. */
export function hasValidSignature(kind: string, value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const { sig, ...rest } = value as Record<string, unknown>;
  return verifyPayload(kind, rest, sig);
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
