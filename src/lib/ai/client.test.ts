import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/server";
import { makeMessage, scriptedRunner, textMessage } from "../testing/factories";
import {
  addUsage,
  assertCompleted,
  emptyUsage,
  estimateCostUsd,
  finalText,
  messageText,
  REFUSAL_FALLBACK,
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

  it("maps a connection timeout to upstream_error 'took too long' (not the generic connection message)", () => {
    const mapped = toApiError(new Anthropic.APIConnectionTimeoutError(), "analyze it");
    expect(mapped.code).toBe("upstream_error");
    expect(mapped.message).toMatch(/too long/);
    expect(mapped.message).toContain("analyze it");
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

  it("maps other API errors to ai_error with the status", () => {
    const mapped = toApiError(new Anthropic.InternalServerError(500, {}, "kaboom", headers()), "w");
    expect(mapped.code).toBe("ai_error");
    expect(mapped.message).toContain("500");
    expect(toApiError(badRequest("bad body"), "w").code).toBe("ai_error");
    expect(toApiError(new Anthropic.APIError(undefined, undefined, "odd", undefined), "w").message).toContain("HTTP ?");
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

  // Low severity: the price table is a plain object, so an inherited property name looks like a known model.
  it.fails("estimateCostUsd is null for model names that collide with Object.prototype", () => {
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
