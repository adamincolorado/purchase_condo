import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/server";
import { makeMessage, scriptedRunner, textMessage } from "../testing/factories";
import {
  addUsage,
  assertCompleted,
  emptyUsage,
  estimateCostUsd,
  defaultRunner,
  finalText,
  InterruptedAnswerError,
  messageText,
  isPassingTrouble,
  isTimeout,
  REFUSAL_FALLBACK,
  RequestRejectedError,
  runWithFallbacks,
  toAnalysisUsage,
  toApiError,
  type BetaContentBlock,
  type BetaStreamParams,
} from "./client";

const body = { model: "m", max_tokens: 10, messages: [{ role: "user", content: "hi" }] } as BetaStreamParams;

function badRequest(message = "nope") {
  return new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message } }, message, new Headers());
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("runWithFallbacks", () => {
  it("adds the refusal-fallback beta and option on the first attempt", async () => {
    const { run, calls } = scriptedRunner([textMessage("ok")]);
    await runWithFallbacks(run, body);
    expect(calls).toHaveLength(1);
    expect(calls[0].betas).toEqual([...REFUSAL_FALLBACK.betas]);
    expect(calls[0].fallbacks).toBe("default");
    expect(calls[0].model).toBe("m");
  });

  it("keeps betas the caller already asked for", async () => {
    const { run, calls } = scriptedRunner([textMessage("ok")]);
    await runWithFallbacks(run, { ...body, betas: ["other-beta"] });
    expect(calls[0].betas).toEqual(["other-beta", ...REFUSAL_FALLBACK.betas]);
  });

  it("does not mutate the caller's body", async () => {
    const { run } = scriptedRunner([textMessage("ok")]);
    const original = { ...body };
    await runWithFallbacks(run, original);
    expect(original).toEqual(body);
    expect("fallbacks" in original).toBe(false);
  });

  it("passes the options through", async () => {
    const { run, options } = scriptedRunner([textMessage("ok")]);
    await runWithFallbacks(run, body, { timeoutMs: 1234 });
    expect(options[0]).toEqual({ timeoutMs: 1234 });
  });

  it("retries once without the beta and option after a BadRequestError", async () => {
    const { run, calls, options } = scriptedRunner([badRequest(), textMessage("second")]);
    const result = await runWithFallbacks(run, { ...body, betas: ["other-beta"] }, { timeoutMs: 99 });
    expect(messageText(result)).toBe("second");
    expect(calls).toHaveLength(2);
    expect(calls[1].betas).toEqual(["other-beta"]);
    expect("fallbacks" in calls[1]).toBe(false);
    expect(options[1]).toEqual({ timeoutMs: 99 });
  });

  it("the retry body carries no betas at all when the caller sent none", async () => {
    const { run, calls } = scriptedRunner([badRequest(), textMessage("second")]);
    await runWithFallbacks(run, body);
    expect(calls[1].betas ?? []).toEqual([]);
    expect("fallbacks" in calls[1]).toBe(false);
  });

  it("retries only once: a second BadRequestError propagates", async () => {
    const { run, calls } = scriptedRunner([badRequest("first"), badRequest("second")]);
    await expect(runWithFallbacks(run, body)).rejects.toMatchObject({ message: expect.stringContaining("second") });
    expect(calls).toHaveLength(2);
  });

  it.each([
    ["RateLimitError", () => new Anthropic.RateLimitError(429, {}, "slow down", new Headers())],
    ["AuthenticationError", () => new Anthropic.AuthenticationError(401, {}, "bad key", new Headers())],
    ["plain Error", () => new Error("boom")],
  ])("propagates %s without retrying", async (_name, make) => {
    const error = make();
    const { run, calls } = scriptedRunner([error, textMessage("never")]);
    await expect(runWithFallbacks(run, body)).rejects.toBe(error);
    expect(calls).toHaveLength(1);
  });
});

describe("messageText / finalText", () => {
  it("messageText joins every text block and skips other blocks", () => {
    const message = makeMessage([
      { type: "text", text: "a" },
      { type: "server_tool_use", id: "x", name: "web_search", input: {} },
      { type: "text", text: "b" },
    ]);
    expect(messageText(message)).toBe("ab");
  });

  it("messageText of a message with no text is empty", () => {
    expect(messageText(makeMessage([]))).toBe("");
  });

  it("finalText returns only the text after the last non-text block", () => {
    const content = [
      { type: "text", text: "Let me search. " },
      { type: "server_tool_use", id: "1", name: "web_search", input: {} },
      { type: "web_search_tool_result", tool_use_id: "1", content: [] },
      { type: "text", text: "Now the " },
      { type: "text", text: "memo." },
    ] as unknown as BetaContentBlock[];
    expect(finalText(content)).toBe("Now the memo.");
  });

  it("finalText is everything when there are only text blocks", () => {
    expect(finalText([{ type: "text", text: "a" }, { type: "text", text: "b" }] as unknown as BetaContentBlock[])).toBe("ab");
  });

  it("finalText is empty when the turn ends on a non-text block", () => {
    const content = [{ type: "text", text: "hi" }, { type: "server_tool_use", id: "1", name: "x", input: {} }] as unknown as BetaContentBlock[];
    expect(finalText(content)).toBe("");
    expect(finalText([])).toBe("");
  });
});

describe("assertCompleted", () => {
  it("does nothing for end_turn, tool_use, pause_turn and stop_sequence", () => {
    for (const stop_reason of ["end_turn", "tool_use", "pause_turn", "stop_sequence"]) {
      expect(() => assertCompleted(textMessage("x", { stop_reason }), "do it")).not.toThrow();
    }
  });

  it("throws ai_refused on refusal, with the explanation when given", () => {
    try {
      assertCompleted(textMessage("", { stop_reason: "refusal", stop_details: { explanation: "because" } }), "do it");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("ai_refused");
      expect((error as ApiError).message).toContain("because");
      expect((error as ApiError).message).toContain("do it");
    }
  });

  it("refusal without explanation has no 'undefined' in the message", () => {
    try {
      assertCompleted(textMessage("", { stop_reason: "refusal" }), "do it");
      expect.unreachable();
    } catch (error) {
      expect((error as ApiError).message).not.toMatch(/undefined|null/);
    }
  });

  it.each(["max_tokens", "model_context_window_exceeded"])("throws ai_error on %s", (stop_reason) => {
    try {
      assertCompleted(textMessage("x", { stop_reason }), "do it");
      expect.unreachable();
    } catch (error) {
      expect((error as ApiError).code).toBe("ai_error");
    }
  });
});

describe("toApiError", () => {
  const headers = (init: Record<string, string> = {}) => new Headers(init);

  it("returns an ApiError unchanged", () => {
    const original = new ApiError("bad_request", "x");
    expect(toApiError(original, "do it")).toBe(original);
  });

  it("maps RateLimitError to rate_limited and honors retry-after", () => {
    const mapped = toApiError(new Anthropic.RateLimitError(429, {}, "x", headers({ "retry-after": "12" })), "do it");
    expect(mapped.code).toBe("rate_limited");
    expect(mapped.retryAfterSeconds).toBe(12);
  });

  it("rounds fractional retry-after up and caps it at 300 seconds", () => {
    expect(toApiError(new Anthropic.RateLimitError(429, {}, "x", headers({ "retry-after": "7.2" })), "w").retryAfterSeconds).toBe(8);
    expect(toApiError(new Anthropic.RateLimitError(429, {}, "x", headers({ "retry-after": "9999" })), "w").retryAfterSeconds).toBe(300);
  });

  it.each(["", "0", "-5", "soon", "Wed, 21 Oct 2026 07:28:00 GMT"])("defaults retry-after of %j to 30 seconds", (value) => {
    const mapped = toApiError(new Anthropic.RateLimitError(429, {}, "x", headers(value ? { "retry-after": value } : {})), "w");
    expect(mapped.code).toBe("rate_limited");
    expect(mapped.retryAfterSeconds).toBe(30);
  });

  it("maps AuthenticationError and PermissionDeniedError to not_configured", () => {
    expect(toApiError(new Anthropic.AuthenticationError(401, {}, "x", headers()), "w").code).toBe("not_configured");
    const denied = toApiError(new Anthropic.PermissionDeniedError(403, {}, "x", headers()), "w");
    expect(denied.code).toBe("not_configured");
    expect(denied.message).toContain("403");
  });

  it("maps NotFoundError to not_configured and names the model settings", () => {
    const mapped = toApiError(new Anthropic.NotFoundError(404, {}, "x", headers()), "w");
    expect(mapped.code).toBe("not_configured");
    expect(mapped.message).toMatch(/MODEL/);
  });

  it("maps a model timeout to ai_error: the tokens generated before the limit are billed, so the browser must not repeat it", () => {
    const mapped = toApiError(new Anthropic.APIConnectionTimeoutError(), "analyze it");
    expect(mapped.code).toBe("ai_error");
    expect(mapped.message).toMatch(/did not finish in time/);
    expect(mapped.message).toContain("analyze it");
    expect(mapped.message).toMatch(/nothing was saved/);
  });

  it("appends the caller's advice to a timeout, and only to a timeout", () => {
    const hint = "Lower ANALYSIS_EFFORT.";
    expect(toApiError(new Anthropic.APIConnectionTimeoutError(), "analyze it", hint).message).toMatch(/nothing was saved\. Lower ANALYSIS_EFFORT\.$/);
    expect(toApiError(new Anthropic.APIConnectionError({ message: "down" }), "analyze it", hint).message).not.toContain(hint);
    expect(toApiError(new Error("weird"), "analyze it", hint).message).not.toContain(hint);
  });

  it("maps a user abort to upstream_error 'cancelled'", () => {
    const mapped = toApiError(new Anthropic.APIUserAbortError(), "analyze it");
    expect(mapped.code).toBe("upstream_error");
    expect(mapped.message).toMatch(/cancelled/);
  });

  it("maps a plain connection error to upstream_error", () => {
    const mapped = toApiError(new Anthropic.APIConnectionError({ message: "down" }), "w");
    expect(mapped.code).toBe("upstream_error");
    expect(mapped.message).toMatch(/Could not reach/);
  });

  it("maps OverloadedError to rate_limited with a 30 second wait", () => {
    const mapped = toApiError(new Anthropic.OverloadedError(529, {}, "busy", headers()), "w");
    expect(mapped.code).toBe("rate_limited");
    expect(mapped.retryAfterSeconds).toBe(30);
  });

  it("maps a failure on the provider's side (5xx) to upstream_error: nothing was generated and trying again is reasonable", () => {
    for (const status of [500, 502, 503]) {
      const mapped = toApiError(new Anthropic.InternalServerError(status, {}, "kaboom", headers()), "w");
      expect(mapped.code).toBe("upstream_error");
      expect(mapped.message).toContain(String(status));
      // The provider's internal detail is not passed on.
      expect(mapped.message).not.toContain("kaboom");
    }
  });

  it("maps an account that cannot pay (no credit left, 402) to not_configured, so the queue stops instead of failing every property", () => {
    const noCredit = toApiError(badRequest("Your credit balance is too low to access the API"), "analyze it");
    expect(noCredit).not.toBeInstanceOf(RequestRejectedError);
    expect(noCredit.code).toBe("not_configured");
    expect(noCredit.message).toContain("400");
    // The provider's reason is shown, ending in a full stop, followed by what to do.
    expect(noCredit.message).toContain("Your credit balance is too low to access the API.");
    expect(noCredit.message).toMatch(/Nothing was charged/);
    expect(noCredit.message).toMatch(/Add credit/);
    expect(toApiError(new Anthropic.APIError(402, {}, "payment required", headers()), "w").code).toBe("not_configured");
  });

  it("maps any other request the provider turns down (400, 413, 422) to a per-request AI failure that says nothing was charged", () => {
    const rejected = toApiError(badRequest("Could not process image"), "analyze it");
    // One listing's bad photo must not stop the whole queue.
    expect(rejected).toBeInstanceOf(RequestRejectedError);
    expect(rejected).toBeInstanceOf(ApiError);
    expect(rejected.code).toBe("ai_error");
    expect(rejected.message).toContain("(HTTP 400): Could not process image.");
    expect(rejected.message).toContain("analyze it");
    expect(rejected.message).toMatch(/not charged/);
    expect(rejected.message).toMatch(/ANALYSIS_MODEL/);
    for (const status of [413, 422]) {
      const mapped = toApiError(new Anthropic.APIError(status, {}, "no", headers()), "w");
      expect(mapped).toBeInstanceOf(RequestRejectedError);
      expect(mapped.code).toBe("ai_error");
      expect(mapped.message).toContain(String(status));
    }
  });

  it("shortens a very long provider message and copes with an empty one", () => {
    const long = toApiError(badRequest(`${"x".repeat(2_000)} tail`), "w");
    expect(long.message.length).toBeLessThan(700);
    expect(long.message).not.toContain("tail");
    const empty = toApiError(new Anthropic.APIError(400, {}, "   ", headers()), "w");
    expect(empty.message).not.toMatch(/undefined|null/);
    // Either the SDK's own wording or "no reason given": a reason is always shown.
    expect(empty.message).toMatch(/\(HTTP 400\): \S/);
  });

  it("shows the provider's message from the response body, not the SDK's bracketed status line", () => {
    const body = { type: "error", error: { type: "invalid_request_error", message: "effort is not supported by this model" }, request_id: "req_123" };
    const mapped = toApiError(new Anthropic.BadRequestError(400, body, undefined, headers({ "request-id": "req_123" })), "analyze it");
    expect(mapped.message).toContain("(HTTP 400): effort is not supported by this model.");
    expect(mapped.message).not.toContain("req_123");
    expect(mapped.message).not.toContain("{");
  });

  it("treats a billing error as not_configured whatever its status", () => {
    const body = { type: "error", error: { type: "billing_error", message: "Billing is not set up" } };
    const mapped = toApiError(new Anthropic.APIError(403 as number, body, undefined, headers()), "w");
    expect(mapped.code).toBe("not_configured");
    expect(mapped.message).toContain("Billing is not set up.");
  });

  it("maps other API errors to ai_error with the status", () => {
    const gone = toApiError(new Anthropic.APIError(410, {}, "gone", headers()), "w");
    expect(gone).not.toBeInstanceOf(RequestRejectedError);
    expect(gone.code).toBe("ai_error");
    expect(gone.message).toContain("410");
    const noStatus = toApiError(new Anthropic.APIError(undefined, undefined, "odd", undefined), "w");
    expect(noStatus.code).toBe("ai_error");
    expect(noStatus.message).not.toMatch(/HTTP|undefined/);
  });

  it("maps a request timeout (408) and a conflict (409) at the provider to upstream_error: nothing ran", () => {
    for (const status of [408, 409]) {
      const mapped = toApiError(new Anthropic.APIError(status, {}, "x", headers()), "w");
      expect(mapped.code).toBe("upstream_error");
      expect(mapped.message).toContain(String(status));
    }
  });

  describe("an error event inside a streamed answer (no HTTP status of its own)", () => {
    const streamError = (type: string, status?: number) =>
      new Anthropic.APIError(status, { type: "error", error: { type, message: "x" } }, undefined, headers(), type as never);

    it("maps overload to rate_limited with a 30 second wait, like HTTP 529", () => {
      const mapped = toApiError(streamError("overloaded_error"), "w");
      expect(mapped.code).toBe("rate_limited");
      expect(mapped.retryAfterSeconds).toBe(30);
    });

    it("maps rate limiting to rate_limited, like HTTP 429", () => {
      const mapped = toApiError(streamError("rate_limit_error"), "w");
      expect(mapped.code).toBe("rate_limited");
      expect(mapped.retryAfterSeconds).toBe(30);
    });

    it("maps a server error to upstream_error, like HTTP 500", () => {
      expect(toApiError(streamError("api_error"), "w").code).toBe("upstream_error");
    });

    it("treats status 200 (the stream's own status) the same as no status", () => {
      expect(toApiError(streamError("overloaded_error", 200), "w").code).toBe("rate_limited");
      expect(isPassingTrouble(streamError("overloaded_error", 200))).toBe(true);
      expect(isPassingTrouble(streamError("invalid_request_error", 200))).toBe(false);
    });

    it("keeps any other type an AI failure", () => {
      expect(toApiError(streamError("invalid_request_error"), "w").code).toBe("ai_error");
    });
  });

  it("maps an answer that broke off part-way to ai_error: it may be charged, so nothing repeats it automatically", () => {
    const reasons = [
      new Anthropic.APIError(undefined, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, undefined, headers(), "overloaded_error"),
      new Anthropic.APIConnectionError({ message: "down" }),
    ];
    for (const reason of reasons) {
      const mapped = toApiError(new InterruptedAnswerError(reason), "analyze this listing");
      expect(mapped.code).toBe("ai_error");
      expect(mapped.message).toMatch(/broke off part-way/);
      expect(mapped.message).toMatch(/may be charged/);
      expect(mapped.message).toContain("analyze this listing");
      expect(mapped.retryAfterSeconds).toBeUndefined();
    }
  });

  it("maps a connection lost before the answer began to upstream_error", () => {
    const lost = new Anthropic.AnthropicError("terminated");
    (lost as { cause?: unknown }).cause = new TypeError("terminated");
    expect(toApiError(lost, "w").code).toBe("upstream_error");
    // An SDK error without a network cause is not that.
    expect(toApiError(new Anthropic.AnthropicError("stream has ended, this shouldn't happen"), "w").code).toBe("ai_error");
  });

  it("maps TimeoutError and AbortError by name to upstream_error", () => {
    for (const name of ["TimeoutError", "AbortError"]) {
      const error = new Error("t");
      error.name = name;
      expect(toApiError(error, "do it").code).toBe("upstream_error");
    }
  });

  it("maps anything else to ai_error and never prints 'undefined'", () => {
    const generic = toApiError(new Error("weird"), "do it");
    expect(generic.code).toBe("ai_error");
    expect(generic.message).toContain("weird");
    const unknown = toApiError("a string", "do it");
    expect(unknown.code).toBe("ai_error");
    expect(unknown.message).not.toMatch(/undefined/);
  });
});

describe("isPassingTrouble", () => {
  const streamError = (type: "overloaded_error" | "api_error" | "rate_limit_error" | "invalid_request_error") =>
    new Anthropic.APIError(undefined, { type: "error", error: { type, message: "x" } }, undefined, new Headers(), type);

  it("is true for a dropped connection, rate limiting, overload and server errors", () => {
    expect(isPassingTrouble(new Anthropic.APIConnectionError({ message: "down" }))).toBe(true);
    expect(isPassingTrouble(new Anthropic.RateLimitError(429, {}, "slow down", new Headers()))).toBe(true);
    expect(isPassingTrouble(new Anthropic.APIError(529, {}, "overloaded", new Headers()))).toBe(true);
    expect(isPassingTrouble(new Anthropic.InternalServerError(500, {}, "x", new Headers()))).toBe(true);
    expect(isPassingTrouble(new Anthropic.InternalServerError(503, {}, "x", new Headers()))).toBe(true);
  });

  it("is true for a request timeout (408) and a conflict (409) reported by the provider", () => {
    expect(isPassingTrouble(new Anthropic.APIError(408, {}, "timeout", new Headers()))).toBe(true);
    expect(isPassingTrouble(new Anthropic.APIError(409, {}, "conflict", new Headers()))).toBe(true);
  });

  it("is true for an error event inside a stream that had started, when its type is a passing one", () => {
    expect(isPassingTrouble(streamError("overloaded_error"))).toBe(true);
    expect(isPassingTrouble(streamError("api_error"))).toBe(true);
    expect(isPassingTrouble(streamError("rate_limit_error"))).toBe(true);
  });

  it("is false when we ran out of time or the caller cancelled", () => {
    expect(isPassingTrouble(new Anthropic.APIConnectionTimeoutError())).toBe(false);
    expect(isPassingTrouble(new Anthropic.APIUserAbortError())).toBe(false);
  });

  it("is false for failures that would repeat", () => {
    expect(isPassingTrouble(badRequest())).toBe(false);
    expect(isPassingTrouble(new Anthropic.AuthenticationError(401, {}, "bad key", new Headers()))).toBe(false);
    expect(isPassingTrouble(streamError("invalid_request_error"))).toBe(false);
  });

  it("is false for anything that is not a provider error", () => {
    expect(isPassingTrouble(new Error("weird"))).toBe(false);
    expect(isPassingTrouble(new ApiError("upstream_error", "x"))).toBe(false);
    expect(isPassingTrouble("a string")).toBe(false);
    expect(isPassingTrouble(null)).toBe(false);
  });

  it("is true for a connection that dropped while the answer was streaming", () => {
    const wrap = (cause: unknown) => {
      const error = new Anthropic.AnthropicError("x");
      (error as { cause?: unknown }).cause = cause;
      return error;
    };
    expect(isPassingTrouble(wrap(new TypeError("terminated")))).toBe(true);
    expect(isPassingTrouble(wrap(new TypeError("fetch failed")))).toBe(true);
    expect(isPassingTrouble(wrap(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" })))).toBe(true);
    // undici nests the socket error one level down.
    expect(isPassingTrouble(wrap(Object.assign(new TypeError("x"), { cause: { code: "UND_ERR_SOCKET" } })))).toBe(true);
    expect(isPassingTrouble(wrap(new Error("Unexpected event order")))).toBe(false);
    expect(isPassingTrouble(new Anthropic.AnthropicError("no cause"))).toBe(false);
  });

  it("is true for an answer that broke off part-way, so paid work that depends on it is not given up", () => {
    expect(isPassingTrouble(new InterruptedAnswerError(new Anthropic.APIConnectionError({ message: "down" })))).toBe(true);
  });
});

describe("isTimeout", () => {
  it("is true only when the request ran into its time limit", () => {
    expect(isTimeout(new Anthropic.APIConnectionTimeoutError())).toBe(true);
    expect(isTimeout(new Anthropic.APIConnectionError({ message: "down" }))).toBe(false);
    expect(isTimeout(new Anthropic.APIError(408, {}, "x", new Headers()))).toBe(false);
    expect(isTimeout(new Error("TimeoutError"))).toBe(false);
  });
});

// These run the real SDK stream helper against a canned HTTP response, so they
// also pin down how the SDK reports trouble inside a stream. Nothing leaves the process.
describe("defaultRunner: trouble before and after the answer began", () => {
  const encoder = new TextEncoder();
  const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const messageStart = sse("message_start", {
    type: "message_start",
    message: {
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-test",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 0 },
    },
  });
  const answerBegins =
    sse("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) +
    sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Partial" } });
  const answerEnds =
    sse("content_block_stop", { type: "content_block_stop", index: 0 }) +
    sse("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 3 } }) +
    sse("message_stop", { type: "message_stop" });
  const overloaded = sse("error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" } });

  let requests = 0;
  /** Answer every request with these stream chunks, then end the stream (or break it with `breakWith`). */
  function respondWith(chunks: string[], breakWith?: Error) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        requests++;
        const pending = [...chunks];
        // One chunk per read; the break comes only after every chunk was delivered
        // (a stream that errors drops whatever is still queued).
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            const next = pending.shift();
            if (next !== undefined) controller.enqueue(encoder.encode(next));
            else if (breakWith) controller.error(breakWith);
            else controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
      }),
    );
  }

  beforeEach(() => {
    requests = 0;
    // A key of its own, so the client is built here, with the canned `fetch`.
    vi.stubEnv("ANTHROPIC_API_KEY", `test-dummy-key-${Math.random()}`);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("returns the complete message of a stream that ends normally", async () => {
    respondWith([messageStart, answerBegins, answerEnds]);
    const message = await defaultRunner(body);
    expect(message.content).toEqual([expect.objectContaining({ type: "text", text: "Partial" })]);
    expect(message.stop_reason).toBe("end_turn");
    expect(requests).toBe(1);
  });

  it("reports an overload before the answer began as it is: safe to wait out and repeat", async () => {
    respondWith([messageStart, overloaded]);
    const error = await defaultRunner(body).catch((e) => e);
    expect(error).toBeInstanceOf(Anthropic.APIError);
    expect(error).not.toBeInstanceOf(InterruptedAnswerError);
    expect(isPassingTrouble(error)).toBe(true);
    expect(toApiError(error, "w").code).toBe("rate_limited");
    // The SDK does not repeat a request whose stream had opened.
    expect(requests).toBe(1);
  });

  it("reports an overload after the answer began as an interrupted answer", async () => {
    respondWith([messageStart, answerBegins, overloaded]);
    const error = await defaultRunner(body).catch((e) => e);
    expect(error).toBeInstanceOf(InterruptedAnswerError);
    expect(error.reason).toBeInstanceOf(Anthropic.APIError);
    expect(isPassingTrouble(error)).toBe(true);
    expect(toApiError(error, "w").code).toBe("ai_error");
    expect(requests).toBe(1);
  });

  it("reports a connection lost before the answer began as passing trouble", async () => {
    respondWith([messageStart], new TypeError("terminated"));
    const error = await defaultRunner(body).catch((e) => e);
    expect(error).not.toBeInstanceOf(InterruptedAnswerError);
    expect(isPassingTrouble(error)).toBe(true);
    expect(toApiError(error, "w").code).toBe("upstream_error");
  });

  it("reports a connection lost after the answer began as an interrupted answer", async () => {
    respondWith([messageStart, answerBegins], new TypeError("terminated"));
    const error = await defaultRunner(body).catch((e) => e);
    expect(error).toBeInstanceOf(InterruptedAnswerError);
    expect(toApiError(error, "w").code).toBe("ai_error");
  });

  it("leaves a failure that would repeat alone, even after the answer began", async () => {
    const invalid = sse("error", { type: "error", error: { type: "invalid_request_error", message: "bad" } });
    respondWith([messageStart, answerBegins, invalid]);
    const error = await defaultRunner(body).catch((e) => e);
    expect(error).toBeInstanceOf(Anthropic.APIError);
    expect(isPassingTrouble(error)).toBe(false);
    expect(toApiError(error, "w").code).toBe("ai_error");
  });
});

describe("usage and cost", () => {
  const usage = (over: Record<string, unknown> = {}) =>
    textMessage("x", {
      usage: {
        input_tokens: 1000,
        output_tokens: 200,
        cache_read_input_tokens: 300,
        cache_creation_input_tokens: 40,
        server_tool_use: { web_search_requests: 2 },
        ...over,
      },
    });

  it("emptyUsage starts at zero", () => {
    expect(emptyUsage()).toEqual({ inputTokens: 0, outputTokens: 0, webSearches: 0 });
  });

  it("addUsage counts cached input as input and adds web searches", () => {
    expect(addUsage(emptyUsage(), usage())).toEqual({ inputTokens: 1340, outputTokens: 200, webSearches: 2 });
  });

  it("addUsage accumulates and does not mutate the running total", () => {
    const first = addUsage(emptyUsage(), usage());
    const second = addUsage(first, usage());
    expect(second).toEqual({ inputTokens: 2680, outputTokens: 400, webSearches: 4 });
    expect(first.inputTokens).toBe(1340);
  });

  it("addUsage tolerates missing and null fields", () => {
    const message = textMessage("x", { usage: { input_tokens: 5, output_tokens: 6, cache_read_input_tokens: null, cache_creation_input_tokens: null, server_tool_use: null } });
    expect(addUsage(emptyUsage(), message)).toEqual({ inputTokens: 5, outputTokens: 6, webSearches: 0 });
  });

  it("estimateCostUsd uses list prices per million tokens plus a cent per search", () => {
    // claude-sonnet-5-5: $2 in / $10 out per million.
    expect(estimateCostUsd("claude-sonnet-5-5", { inputTokens: 1_000_000, outputTokens: 100_000, webSearches: 3 })).toBeCloseTo(2 + 1 + 0.03, 4);
    expect(estimateCostUsd("claude-opus-5-5", { inputTokens: 500_000, outputTokens: 0, webSearches: 0 })).toBeCloseTo(2, 4);
  });

  it("estimateCostUsd rounds to four decimals", () => {
    expect(estimateCostUsd("claude-sonnet-5-5", { inputTokens: 33_333, outputTokens: 0, webSearches: 0 })).toBe(0.0667);
  });

  it("estimateCostUsd is null for an unknown model, never NaN", () => {
    expect(estimateCostUsd("some-future-model", { inputTokens: 10, outputTokens: 10, webSearches: 0 })).toBeNull();
  });

  it("estimateCostUsd is null for model names that collide with Object.prototype", () => {
    expect(estimateCostUsd("constructor", { inputTokens: 10, outputTokens: 10, webSearches: 0 })).toBeNull();
    expect(estimateCostUsd("toString", { inputTokens: 10, outputTokens: 10, webSearches: 0 })).toBeNull();
  });

  it("toAnalysisUsage maps the totals and drops the search count", () => {
    expect(toAnalysisUsage("claude-sonnet-5-5", { inputTokens: 1_000_000, outputTokens: 0, webSearches: 0 })).toEqual({
      inputTokens: 1_000_000,
      outputTokens: 0,
      estimatedCostUsd: 2,
    });
    expect(toAnalysisUsage("unknown", { inputTokens: 1, outputTokens: 2, webSearches: 9 })).toEqual({
      inputTokens: 1,
      outputTokens: 2,
      estimatedCostUsd: null,
    });
  });
});
