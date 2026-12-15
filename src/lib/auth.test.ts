import { beforeEach, describe, expect, it } from "vitest";
import { safeNextPath } from "@/app/login/next-path";
import {
  clearedCookieHeader,
  clearLoginFailures,
  clientIp,
  createSessionToken,
  decideAccess,
  getAuthContext,
  getLoginThrottle,
  isPublicPath,
  isSecureRequest,
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_SECONDS,
  loginFailureKey,
  recordLoginFailure,
  safeEqual,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  sessionCookieHeader,
  verifySessionToken,
  type AuthContext,
} from "./auth";
import { getSigningSecret, resetSigningSecretForTests, signPayload } from "./signing";
import { MemoryBackend } from "./store/memory";
import { Store } from "./store";

const ctx: AuthContext = { password: "correct horse", secret: "test-secret" };
const NOW = 1_800_000_000_000;

describe("safeEqual", () => {
  it("compares equal and different strings", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
  });
  it("does not throw on different lengths or empty strings", () => {
    expect(safeEqual("a", "a much longer string")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
    expect(safeEqual("", "x")).toBe(false);
  });
  it("handles non-ASCII input", () => {
    expect(safeEqual("pässwörd", "pässwörd")).toBe(true);
    expect(safeEqual("pässwörd", "passwörd")).toBe(false);
  });
});

describe("session tokens", () => {
  it("round trips and has the documented shape", () => {
    const token = createSessionToken(ctx, NOW);
    expect(token).toMatch(/^v1\.\d+\.[A-Za-z0-9_-]{43}$/);
    expect(token.split(".")[1]).toBe(String(NOW / 1000 + SESSION_TTL_SECONDS));
    expect(verifySessionToken(token, ctx, NOW)).toBe(true);
  });

  it("is valid until just before expiry and invalid at and after it", () => {
    const token = createSessionToken(ctx, NOW, 100);
    expect(verifySessionToken(token, ctx, NOW + 99_000)).toBe(true);
    expect(verifySessionToken(token, ctx, NOW + 100_000)).toBe(false);
    expect(verifySessionToken(token, ctx, NOW + 10_000_000)).toBe(false);
  });

  it("rejects a tampered MAC", () => {
    const token = createSessionToken(ctx, NOW);
    const last = token.slice(-1);
    const forged = token.slice(0, -1) + (last === "A" ? "B" : "A");
    expect(verifySessionToken(forged, ctx, NOW)).toBe(false);
  });

  it("rejects an extended expiry with the original MAC", () => {
    const [v, exp, mac] = createSessionToken(ctx, NOW).split(".");
    const forged = [v, String(Number(exp) + 1), mac].join(".");
    expect(verifySessionToken(forged, ctx, NOW)).toBe(false);
  });

  it("rejects an unknown version", () => {
    const [, exp, mac] = createSessionToken(ctx, NOW).split(".");
    expect(verifySessionToken(`v2.${exp}.${mac}`, ctx, NOW)).toBe(false);
  });

  it("is invalidated by a password change", () => {
    const token = createSessionToken(ctx, NOW);
    expect(verifySessionToken(token, { ...ctx, password: "new password" }, NOW)).toBe(false);
  });

  it("is invalidated by a different secret", () => {
    const token = createSessionToken(ctx, NOW);
    expect(verifySessionToken(token, { ...ctx, secret: "other" }, NOW)).toBe(false);
  });

  it("rejects an expiry beyond the maximum lifetime even with a valid MAC", () => {
    const token = createSessionToken(ctx, NOW, SESSION_TTL_SECONDS * 2);
    expect(verifySessionToken(token, ctx, NOW)).toBe(false);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["empty", ""],
    ["no dots", "v1"],
    ["two parts", "v1.123"],
    ["four parts", "v1.1.2.3"],
    ["non-numeric expiry", "v1.abc.mac"],
    ["negative expiry", "v1.-5.mac"],
    ["float expiry", "v1.1.5.mac"],
    ["huge expiry digits", `v1.${"9".repeat(40)}.mac`],
    ["very long", "v1." + "1".repeat(500)],
    ["empty mac", `v1.${NOW / 1000 + 1000}.`],
  ])("rejects malformed input: %s", (_name, value) => {
    expect(verifySessionToken(value as string | null | undefined, ctx, NOW)).toBe(false);
  });

  it("does not accept a payload signature made with the same key", () => {
    resetSigningSecretForTests();
    const sameKey: AuthContext = { password: "p", secret: getSigningSecret() };
    const exp = String(NOW / 1000 + 1000);
    const token = `v1.${exp}.${signPayload("listing.v1", { exp })}`;
    expect(verifySessionToken(token, sameKey, NOW)).toBe(false);
  });
});

describe("cookie headers", () => {
  it("sets the hardened attributes", () => {
    const header = sessionCookieHeader("tok", false);
    expect(header).toBe(`${SESSION_COOKIE}=tok; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; SameSite=Lax`);
  });
  it("adds Secure when asked", () => {
    expect(sessionCookieHeader("tok", true)).toMatch(/; Secure$/);
  });
  it("clears with Max-Age=0 and matching attributes", () => {
    expect(clearedCookieHeader(true)).toBe(`${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure`);
    expect(clearedCookieHeader(false)).not.toMatch(/Secure/);
  });
});

describe("isSecureRequest", () => {
  const req = (url: string, headers: Record<string, string> = {}) => ({ url, headers: new Headers(headers) });
  it("is true for https URLs", () => {
    expect(isSecureRequest(req("https://x.test/"), {})).toBe(true);
  });
  it("is false for plain http", () => {
    expect(isSecureRequest(req("http://localhost:3000/"), {})).toBe(false);
  });
  it("trusts x-forwarded-proto", () => {
    expect(isSecureRequest(req("http://x.test/", { "x-forwarded-proto": "https" }), {})).toBe(true);
    expect(isSecureRequest(req("https://x.test/", { "x-forwarded-proto": "http" }), {})).toBe(false);
  });
  it("is always true on Vercel", () => {
    expect(isSecureRequest(req("http://x.test/"), { VERCEL: "1" })).toBe(true);
  });
  it("survives an unparsable URL", () => {
    expect(isSecureRequest(req("not a url"), {})).toBe(false);
  });
});

describe("isPublicPath", () => {
  it.each([
    "/login",
    "/login/",
    "/api/auth/login",
    "/api/auth/logout",
    "/_next/static/chunks/a.js",
    "/_next/image",
    "/favicon.ico",
    "/demo/photo-1.jpg",
    "/demo/anything",
    "/logo.svg",
    "/fonts/inter.woff2",
    "/images/PHOTO.PNG",
    "/robots.txt",
  ])("allows %s", (path) => {
    expect(isPublicPath(path)).toBe(true);
  });

  it.each([
    "/",
    "/search",
    "/listing/abc",
    "/api/status",
    "/api/search",
    "/api/analyze",
    "/api/auth",
    "/api/auth/other",
    "/api/auth/login/extra",
    "/api/auth/loginx",
    "/loginx",
    "/login/extra",
    "/api/search.png",
    "/api/x/photo.jpg",
    "/api",
    "/demo",
    "/demox/a",
    "/_next",
    "/something.php",
  ])("protects %s", (path) => {
    expect(isPublicPath(path)).toBe(false);
  });
});

describe("decideAccess", () => {
  const token = createSessionToken(ctx, NOW);
  const base = { context: ctx, nowMs: NOW } as const;

  it("allows everything when the gate is off", () => {
    expect(decideAccess({ pathname: "/api/search", sessionCookie: undefined, context: null })).toEqual({
      action: "allow",
    });
  });
  it("allows public paths without a cookie", () => {
    expect(decideAccess({ ...base, pathname: "/login", sessionCookie: undefined }).action).toBe("allow");
    expect(decideAccess({ ...base, pathname: "/api/auth/login", sessionCookie: undefined }).action).toBe("allow");
  });
  it("allows protected paths with a valid cookie", () => {
    expect(decideAccess({ ...base, pathname: "/api/search", sessionCookie: token }).action).toBe("allow");
    expect(decideAccess({ ...base, pathname: "/", sessionCookie: token }).action).toBe("allow");
  });
  it("denies pages as page and API routes as api", () => {
    expect(decideAccess({ ...base, pathname: "/", sessionCookie: undefined })).toEqual({
      action: "deny",
      kind: "page",
    });
    expect(decideAccess({ ...base, pathname: "/api/search", sessionCookie: undefined })).toEqual({
      action: "deny",
      kind: "api",
    });
  });
  it("denies an expired, forged or stale-password cookie", () => {
    expect(decideAccess({ ...base, pathname: "/", sessionCookie: token, nowMs: NOW + 2 * SESSION_TTL_SECONDS * 1000 }).action).toBe("deny");
    expect(decideAccess({ ...base, pathname: "/", sessionCookie: "v1.1.x" }).action).toBe("deny");
    expect(
      decideAccess({ ...base, pathname: "/", sessionCookie: token, context: { ...ctx, password: "changed" } }).action,
    ).toBe("deny");
  });
});

describe("getAuthContext", () => {
  const saved = { pw: process.env.APP_PASSWORD, secret: process.env.APP_SECRET };
  beforeEach(() => resetSigningSecretForTests());
  const restore = () => {
    if (saved.pw === undefined) delete process.env.APP_PASSWORD;
    else process.env.APP_PASSWORD = saved.pw;
    if (saved.secret === undefined) delete process.env.APP_SECRET;
    else process.env.APP_SECRET = saved.secret;
    resetSigningSecretForTests();
  };

  it("is null when APP_PASSWORD is unset or blank", () => {
    delete process.env.APP_PASSWORD;
    expect(getAuthContext()).toBeNull();
    process.env.APP_PASSWORD = "   ";
    expect(getAuthContext()).toBeNull();
    restore();
  });
  it("uses the password and APP_SECRET when set", () => {
    process.env.APP_PASSWORD = "pw";
    process.env.APP_SECRET = "s3cret";
    expect(getAuthContext()).toEqual({ password: "pw", secret: "s3cret" });
    restore();
  });
});

describe("clientIp", () => {
  const h = (headers: Record<string, string>) => new Headers(headers);
  it("uses the first x-forwarded-for entry", () => {
    expect(clientIp(h({ "x-forwarded-for": " 1.2.3.4 , 5.6.7.8" }))).toBe("1.2.3.4");
  });
  it("falls back to x-real-ip, then unknown", () => {
    expect(clientIp(h({ "x-real-ip": "9.9.9.9" }))).toBe("9.9.9.9");
    expect(clientIp(h({}))).toBe("unknown");
    expect(clientIp(h({ "x-forwarded-for": " " , "x-real-ip": "9.9.9.9" }))).toBe("9.9.9.9");
  });
});

describe("login throttling", () => {
  const newStore = () => new Store(new MemoryBackend());

  it("blocks after the maximum number of failures, with the window as retry time", async () => {
    const store = newStore();
    for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) {
      await recordLoginFailure(store, "1.1.1.1", NOW);
      expect((await getLoginThrottle(store, "1.1.1.1", NOW)).blocked).toBe(false);
    }
    await recordLoginFailure(store, "1.1.1.1", NOW);
    const throttle = await getLoginThrottle(store, "1.1.1.1", NOW);
    expect(throttle).toEqual({ blocked: true, retryAfterSeconds: LOGIN_WINDOW_SECONDS });
  });

  it("keeps the window fixed at the first failure", async () => {
    const store = newStore();
    await recordLoginFailure(store, "ip", NOW);
    for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) await recordLoginFailure(store, "ip", NOW + 600_000);
    const throttle = await getLoginThrottle(store, "ip", NOW + 600_000);
    expect(throttle.blocked).toBe(true);
    expect(throttle.retryAfterSeconds).toBe(LOGIN_WINDOW_SECONDS - 600);
  });

  it("unblocks once the window has passed", async () => {
    const store = newStore();
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await recordLoginFailure(store, "ip", NOW);
    expect((await getLoginThrottle(store, "ip", NOW + LOGIN_WINDOW_SECONDS * 1000)).blocked).toBe(false);
  });

  it("tracks clients independently and never stores the raw address", async () => {
    const store = newStore();
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await recordLoginFailure(store, "a", NOW);
    expect((await getLoginThrottle(store, "a", NOW)).blocked).toBe(true);
    expect((await getLoginThrottle(store, "b", NOW)).blocked).toBe(false);
    expect(loginFailureKey("a")).toMatch(/^login-fail:v1:[0-9a-f]{64}$/);
    expect(loginFailureKey("a")).not.toContain("a:");
  });

  it("clears failures", async () => {
    const store = newStore();
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await recordLoginFailure(store, "ip", NOW);
    await clearLoginFailures(store, "ip");
    expect((await getLoginThrottle(store, "ip", NOW)).blocked).toBe(false);
  });

  it("fails open when the stored state is garbage", async () => {
    const store = newStore();
    await store.set(loginFailureKey("ip"), { count: "lots" });
    expect((await getLoginThrottle(store, "ip", NOW)).blocked).toBe(false);
  });
});

describe("safeNextPath", () => {
  it.each([
    ["/", "/"],
    ["/search", "/search"],
    ["/search?zip=44077&r=10", "/search?zip=44077&r=10"],
    ["/a/b#frag", "/a/b#frag"],
    ["/%2F/evil.com", "/%2F/evil.com"],
  ])("keeps same-origin path %s", (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["empty", ""],
    ["relative", "search"],
    ["protocol-relative", "//evil.com"],
    ["protocol-relative path", "//evil.com/x"],
    ["absolute http", "http://evil.com"],
    ["absolute https", "https://evil.com/"],
    ["javascript scheme", "javascript:alert(1)"],
    ["backslash host", "/\\evil.com"],
    ["backslash later", "/a\\b"],
    ["tab smuggling", "/\t/evil.com"],
    ["newline smuggling", "/\n/evil.com"],
    ["carriage return", "/\r/evil.com"],
    ["NUL byte", "/a\u0000b"],
    ["login loop", "/login"],
    ["login loop with query", "/login?next=/x"],
    ["too long", "/" + "a".repeat(3000)],
  ])("falls back to / for %s", (_name, input) => {
    expect(safeNextPath(input as string | null | undefined)).toBe("/");
  });
});
