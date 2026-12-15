import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getSigningSecret,
  hasValidSignature,
  resetSigningSecretForTests,
  SIG,
  sha256Hex,
  signPayload,
  verifyPayload,
  withSignature,
} from "./signing";

const ENV_NAMES = [
  "APP_SECRET",
  "APP_PASSWORD",
  "ANTHROPIC_API_KEY",
  "RAPIDAPI_KEY",
  "KV_REST_API_TOKEN",
  "UPSTASH_REDIS_REST_TOKEN",
] as const;
const saved: Partial<Record<(typeof ENV_NAMES)[number], string | undefined>> = {};

beforeEach(() => {
  for (const name of ENV_NAMES) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  process.env.APP_SECRET = "unit-test-secret";
  resetSigningSecretForTests();
});

afterEach(() => {
  for (const name of ENV_NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  resetSigningSecretForTests();
});

describe("sign / verify", () => {
  const payload = { id: "sample:1", price: 100, nested: { a: [1, 2, { b: null }] } };

  it("round trips", () => {
    const sig = signPayload(SIG.listing, payload);
    expect(verifyPayload(SIG.listing, payload, sig)).toBe(true);
  });

  it("is deterministic and url-safe", () => {
    const sig = signPayload("k", payload);
    expect(signPayload("k", payload)).toBe(sig);
    expect(sig).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("breaks when any field changes, at any depth", () => {
    const sig = signPayload(SIG.listing, payload);
    expect(verifyPayload(SIG.listing, { ...payload, price: 101 }, sig)).toBe(false);
    expect(verifyPayload(SIG.listing, { ...payload, extra: 1 }, sig)).toBe(false);
    expect(verifyPayload(SIG.listing, { id: payload.id, price: 100 }, sig)).toBe(false);
    expect(verifyPayload(SIG.listing, { ...payload, nested: { a: [1, 2, { b: 0 }] } }, sig)).toBe(false);
    expect(verifyPayload(SIG.listing, { ...payload, nested: { a: [2, 1, { b: null }] } }, sig)).toBe(false);
  });

  it("ignores key order", () => {
    const sig = signPayload(SIG.listing, { a: 1, b: { x: 1, y: 2 } });
    expect(verifyPayload(SIG.listing, { b: { y: 2, x: 1 }, a: 1 }, sig)).toBe(true);
  });

  it("treats an undefined property like a missing one (JSON round trip safe)", () => {
    const sig = signPayload("k", { a: 1, b: undefined });
    expect(verifyPayload("k", JSON.parse(JSON.stringify({ a: 1, b: undefined })), sig)).toBe(true);
  });

  it("separates kinds", () => {
    const sig = signPayload(SIG.geo, payload);
    expect(verifyPayload(SIG.area, payload, sig)).toBe(false);
    expect(verifyPayload(SIG.geo, payload, sig)).toBe(true);
  });

  it("depends on the secret", () => {
    const sig = signPayload("k", payload);
    process.env.APP_SECRET = "another-secret";
    resetSigningSecretForTests();
    expect(verifyPayload("k", payload, sig)).toBe(false);
  });

  it.each([undefined, null, 5, {}, [], "", "short", "x".repeat(500)])("rejects junk signature %j", (junk) => {
    expect(verifyPayload("k", payload, junk)).toBe(false);
  });
});

describe("withSignature / hasValidSignature", () => {
  it("attaches a signature that validates", () => {
    const signed = withSignature(SIG.safety, { areaKey: "oh|lake|x", score: 70 });
    expect(signed.sig).toEqual(expect.any(String));
    expect(hasValidSignature(SIG.safety, signed)).toBe(true);
  });

  it("detects tampering with any field", () => {
    const signed = withSignature(SIG.safety, { areaKey: "k", score: 70 });
    expect(hasValidSignature(SIG.safety, { ...signed, score: 99 })).toBe(false);
    expect(hasValidSignature(SIG.safety, { ...signed, added: true })).toBe(false);
  });

  it("replaces a stale sig instead of signing over it", () => {
    const stale = { id: 1, sig: "stale" };
    const signed = withSignature("k", stale);
    expect(signed.sig).not.toBe("stale");
    expect(signed.sig).toBe(withSignature("k", { id: 1 }).sig);
    expect(hasValidSignature("k", signed)).toBe(true);
  });

  it("does not mutate its input", () => {
    const input = { id: 1, sig: "old" };
    withSignature("k", input);
    expect(input).toEqual({ id: 1, sig: "old" });
  });

  it("survives a JSON round trip (what the browser does)", () => {
    const signed = withSignature("k", { a: 1, b: undefined, c: [1, { d: null }] });
    expect(hasValidSignature("k", JSON.parse(JSON.stringify(signed)))).toBe(true);
  });

  it("is kind-separated", () => {
    const signed = withSignature(SIG.geo, { a: 1 });
    expect(hasValidSignature(SIG.area, signed)).toBe(false);
  });

  it.each([null, undefined, "string", 42, true, [], {}, { sig: "" }, { sig: 5 }, { a: 1 }])(
    "rejects junk value %j",
    (junk) => {
      expect(hasValidSignature("k", junk)).toBe(false);
    },
  );
});

describe("getSigningSecret", () => {
  it("prefers APP_SECRET verbatim", () => {
    expect(getSigningSecret()).toBe("unit-test-secret");
  });

  it("derives a stable hex secret from other configured secrets", () => {
    delete process.env.APP_SECRET;
    process.env.ANTHROPIC_API_KEY = "ak";
    resetSigningSecretForTests();
    const first = getSigningSecret();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    resetSigningSecretForTests();
    expect(getSigningSecret()).toBe(first);
  });

  it("changes when the underlying secrets change", () => {
    delete process.env.APP_SECRET;
    process.env.ANTHROPIC_API_KEY = "ak";
    resetSigningSecretForTests();
    const a = getSigningSecret();
    process.env.APP_PASSWORD = "pw";
    resetSigningSecretForTests();
    expect(getSigningSecret()).not.toBe(a);
  });

  it("falls back to a fixed development key with no secrets at all", () => {
    delete process.env.APP_SECRET;
    resetSigningSecretForTests();
    const development = getSigningSecret();
    expect(development).toMatch(/^[0-9a-f]{64}$/);
    resetSigningSecretForTests();
    expect(getSigningSecret()).toBe(development);
  });

  it("does not derive the key with a single fast hash of the password", () => {
    delete process.env.APP_SECRET;
    process.env.APP_PASSWORD = "hunter2";
    resetSigningSecretForTests();
    const derived = getSigningSecret();
    expect(derived).not.toBe(sha256Hex("hunter2"));
    expect(derived).not.toBe(sha256Hex("condo-scout:signing:hunter2"));
  });

  it("memoizes until reset", () => {
    expect(getSigningSecret()).toBe("unit-test-secret");
    process.env.APP_SECRET = "changed";
    expect(getSigningSecret()).toBe("unit-test-secret");
    resetSigningSecretForTests();
    expect(getSigningSecret()).toBe("changed");
  });
});

describe("sha256Hex", () => {
  it("matches a known vector", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
