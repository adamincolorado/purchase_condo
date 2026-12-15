import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { HttpError } from "../util/async";
import type { ApiErrorBody, ApiErrorCode } from "./contracts";
import { ApiError, errorResponse, ok, parseBody, route } from "./server";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const body = async (response: Response) => (await response.json()) as ApiErrorBody;
const req = (raw: string) => new Request("http://localhost/api/x", { method: "POST", body: raw });

describe("errorResponse", () => {
  const cases: [ApiErrorCode, number][] = [
    ["bad_request", 400],
    ["unauthorized", 401],
    ["not_configured", 503],
    ["invalid_signature", 400],
    ["rate_limited", 429],
    ["upstream_error", 502],
    ["ai_refused", 422],
    ["ai_error", 502],
    ["internal", 500],
  ];
  it.each(cases)("maps %s to HTTP %i with the documented JSON shape", async (code, status) => {
    const response = errorResponse(code, "msg");
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Content-Type")).toMatch(/application\/json/);
    expect(await body(response)).toEqual({ error: { code, message: "msg" } });
  });

  it("adds retryAfterSeconds and a rounded-up Retry-After header", async () => {
    const response = errorResponse("rate_limited", "slow down", 12.3);
    expect(response.headers.get("Retry-After")).toBe("13");
    expect((await body(response)).error.retryAfterSeconds).toBe(12.3);
  });

  it("omits retry info when none or zero", async () => {
    const response = errorResponse("rate_limited", "slow down", 0);
    expect(response.headers.has("Retry-After")).toBe(false);
    expect((await body(response)).error).not.toHaveProperty("retryAfterSeconds");
  });
});

describe("ok", () => {
  it("returns JSON with no-store", async () => {
    const response = ok({ a: 1 });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ a: 1 });
  });
});

describe("parseBody", () => {
  const schema = z.object({ name: z.string().min(1), nested: z.object({ n: z.number() }).optional() });

  it("returns parsed data", async () => {
    expect(await parseBody(req('{"name":"x"}'), schema)).toEqual({ name: "x" });
  });

  it("throws bad_request for non-JSON bodies", async () => {
    await expect(parseBody(req("not json"), schema)).rejects.toMatchObject({
      name: "ApiError",
      code: "bad_request",
      message: "Request body must be JSON.",
    });
    await expect(parseBody(req(""), schema)).rejects.toMatchObject({ code: "bad_request" });
  });

  it("throws bad_request with the first issue and its path", async () => {
    await expect(parseBody(req('{"name":""}'), schema)).rejects.toSatisfy(
      (e: ApiError) => e instanceof ApiError && e.code === "bad_request" && e.message.startsWith("name: "),
    );
    await expect(parseBody(req('{"name":"x","nested":{"n":"s"}}'), schema)).rejects.toSatisfy(
      (e: ApiError) => e.message.startsWith("nested.n: "),
    );
  });

  it("omits the path prefix for root-level issues", async () => {
    const error = (await parseBody(req("5"), schema).catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe("bad_request");
    expect(error.message).not.toMatch(/^: /);
    expect(error.message).not.toContain("undefined");
  });

  it("rejects null and arrays", async () => {
    await expect(parseBody(req("null"), schema)).rejects.toMatchObject({ code: "bad_request" });
    await expect(parseBody(req("[]"), schema)).rejects.toMatchObject({ code: "bad_request" });
  });
});

describe("route", () => {
  it("passes through a handler's response and arguments", async () => {
    const handler = route("t", async (a: number, b: number) => ok({ sum: a + b }));
    expect(await (await handler(2, 3)).json()).toEqual({ sum: 5 });
  });

  it("maps ApiError to its status and body, keeping retryAfterSeconds", async () => {
    const response = await route("t", async () => {
      throw new ApiError("rate_limited", "wait", 42);
    })();
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("42");
    expect(await body(response)).toEqual({ error: { code: "rate_limited", message: "wait", retryAfterSeconds: 42 } });
  });

  it("logs ApiErrors except the client-fault ones", async () => {
    await route("t", async () => { throw new ApiError("bad_request", "x"); })();
    await route("t", async () => { throw new ApiError("invalid_signature", "x"); })();
    expect(console.warn).not.toHaveBeenCalled();
    await route("t", async () => { throw new ApiError("unauthorized", "x"); })();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("maps upstream HttpError 429 to rate_limited with a 30 second hint", async () => {
    const response = await route("t", async () => {
      throw new HttpError("HTTP 429 from api", 429, "https://api.test/x", "slow");
    })();
    expect(response.status).toBe(429);
    expect(await body(response)).toMatchObject({ error: { code: "rate_limited", retryAfterSeconds: 30 } });
    expect(response.headers.get("Retry-After")).toBe("30");
  });

  it.each([400, 401, 403, 404, 500, 503])("maps upstream HttpError %i to a 502 upstream_error", async (status) => {
    const response = await route("t", async () => {
      throw new HttpError(`HTTP ${status} from api`, status, "https://api.test/x", "snippet");
    })();
    expect(response.status).toBe(502);
    expect((await body(response)).error).toEqual({ code: "upstream_error", message: `HTTP ${status} from api` });
  });

  it("does not return the upstream body snippet or URL query to the browser", async () => {
    const response = await route("t", async () => {
      throw new HttpError("HTTP 500 from api.test", 500, "https://api.test/x?key=SECRET", "internal detail");
    })();
    const text = JSON.stringify(await body(response));
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("internal detail");
  });

  it.each(["TimeoutError", "AbortError"])("maps %s to upstream_error with a friendly message", async (name) => {
    const response = await route("t", async () => {
      const error = new Error("The operation was aborted");
      error.name = name;
      throw error;
    })();
    expect(response.status).toBe(502);
    expect((await body(response)).error).toEqual({
      code: "upstream_error",
      message: "A data source took too long to respond. Try again.",
    });
  });

  it("maps a DOMException timeout the same way", async () => {
    const response = await route("t", async () => {
      throw new DOMException("timed out", "TimeoutError");
    })();
    expect((await body(response)).error.code).toBe("upstream_error");
  });

  it("maps unknown errors to 500 internal", async () => {
    const response = await route("t", async () => {
      throw new Error("kaboom");
    })();
    expect(response.status).toBe(500);
    const payload = await body(response);
    expect(payload.error.code).toBe("internal");
    // The browser gets a log reference, never the internal message.
    expect(payload.error.message).toMatch(/ref [0-9a-f]{8}/);
    expect(payload.error.message).not.toContain("kaboom");
    expect(console.error).toHaveBeenCalled();
  });

  it("maps thrown non-Error values to 500 internal", async () => {
    const response = await route("t", async () => {
      throw "just a string";
    })();
    expect(response.status).toBe(500);
    expect((await body(response)).error.message).not.toContain("just a string");
    const nothing = await route("t", async () => {
      throw undefined;
    })();
    expect(nothing.status).toBe(500);
    expect((await body(nothing)).error.code).toBe("internal");
  });

  it("converts parseBody failures into 400 responses", async () => {
    const handler = route("t", async (request: Request) => ok(await parseBody(request, z.object({ a: z.number() }))));
    const response = await handler(req('{"a":"x"}'));
    expect(response.status).toBe(400);
    expect((await body(response)).error.code).toBe("bad_request");
  });

  // Doubtful: the unexpected-error branch echoes the raw exception message to the
  // browser, which can leak internals (file paths, SQL, upstream URLs with keys).
  it("does not echo the internal message of unexpected errors to the client", async () => {
    const response = await route("t", async () => {
      throw new Error("ENOENT: /srv/app/.data/secret.json");
    })();
    expect(JSON.stringify(await body(response))).not.toContain("/srv/app");
  });
});
