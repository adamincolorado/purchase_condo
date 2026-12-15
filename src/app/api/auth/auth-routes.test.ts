import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOGIN_MAX_FAILURES, SESSION_COOKIE, verifySessionToken, getAuthContext } from "@/lib/auth";
import { resetSigningSecretForTests } from "@/lib/signing";
import { MemoryBackend } from "@/lib/store/memory";
import { setStoreForTests, Store } from "@/lib/store";
import { POST as login } from "./login/route";
import { POST as logout } from "./logout/route";

const saved = { pw: process.env.APP_PASSWORD, secret: process.env.APP_SECRET, vercel: process.env.VERCEL };

function post(password: unknown, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: { "x-forwarded-for": "203.0.113.7", ...headers },
    body: JSON.stringify({ password }),
  });
}

beforeEach(() => {
  process.env.APP_PASSWORD = "hunter2";
  process.env.APP_SECRET = "route-test-secret";
  delete process.env.VERCEL;
  resetSigningSecretForTests();
  setStoreForTests(new Store(new MemoryBackend()));
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const [name, value] of Object.entries({ APP_PASSWORD: saved.pw, APP_SECRET: saved.secret, VERCEL: saved.vercel })) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  resetSigningSecretForTests();
  setStoreForTests(undefined);
});

/** Run a login that sleeps on failure, advancing the fake timer. */
async function attempt(password: unknown, headers?: Record<string, string>) {
  const pending = login(post(password, headers));
  await vi.runAllTimersAsync();
  return pending;
}

describe("POST /api/auth/login", () => {
  it("sets a verifiable HttpOnly cookie on the right password", async () => {
    const response = await attempt("hunter2");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).not.toContain("Secure");
    const token = cookie.split(";")[0].slice(`${SESSION_COOKIE}=`.length);
    expect(verifySessionToken(token, getAuthContext()!)).toBe(true);
  });

  it("marks the cookie Secure on Vercel", async () => {
    process.env.VERCEL = "1";
    expect((await attempt("hunter2")).headers.get("set-cookie")).toContain("Secure");
  });

  it("returns 401 unauthorized without a cookie on a wrong password", async () => {
    const response = await attempt("nope");
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("unauthorized");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("does not delay a success but pauses on failure", async () => {
    const wrong = login(post("nope"));
    let settled = false;
    void wrong.then(() => (settled = true));
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toBe(false);
    await vi.runAllTimersAsync();
    expect((await wrong).status).toBe(401);
  });

  it("returns 429 rate_limited after too many failures, even for the right password", async () => {
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) expect((await attempt("nope")).status).toBe(401);
    const blocked = await attempt("hunter2");
    expect(blocked.status).toBe(429);
    const body = await blocked.json();
    expect(body.error.code).toBe("rate_limited");
    expect(body.error.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.headers.get("set-cookie")).toBeNull();
  });

  it("throttles per client address", async () => {
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await attempt("nope");
    expect((await attempt("hunter2", { "x-forwarded-for": "198.51.100.9" })).status).toBe(200);
  });

  it("rejects malformed bodies with 400", async () => {
    expect((await attempt(undefined)).status).toBe(400);
    expect((await attempt("")).status).toBe(400);
    const response = await login(new Request("http://localhost/api/auth/login", { method: "POST", body: "nope" }));
    expect(response.status).toBe(400);
  });

  it("is a no-op success when the gate is off", async () => {
    delete process.env.APP_PASSWORD;
    resetSigningSecretForTests();
    const response = await attempt("anything");
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});

describe("POST /api/auth/logout", () => {
  it("clears the cookie", async () => {
    const response = await logout(new Request("http://localhost/api/auth/logout", { method: "POST" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBe(`${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
  });
});
