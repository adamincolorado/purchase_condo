/**
 * Thin layer over the Anthropic SDK shared by the safety research and the
 * property analysis: client construction, one place that decides how a request
 * is sent, error mapping and cost estimates.
 *
 * Server-only.
 */
import Anthropic from "@anthropic-ai/sdk";
import { ApiError } from "../api/server";
import { getConfig } from "../config";
import type { AnalysisUsage } from "../types";

export type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
export type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type BetaContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
export type BetaContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;
export type BetaMessageContentParam = Anthropic.Beta.Messages.BetaMessageContentParam;
/** Request body for a streamed message (the SDK's streaming helper adds `stream` itself). */
export type BetaStreamParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

export interface RunOptions {
  signal?: AbortSignal;
  /** Hard limit for the whole request, including the SDK's own retry. */
  timeoutMs?: number;
}

/**
 * Sends one request and resolves with the complete message. Production uses
 * the SDK's streaming helper (long requests would otherwise hit HTTP
 * timeouts); tests substitute a fake.
 */
export type MessageRunner = (body: BetaStreamParams, options?: RunOptions) => Promise<BetaMessage>;

/** Leave headroom under the 300 s serverless limit for our own work around the call. */
const DEFAULT_TIMEOUT_MS = 270_000;

let cachedClient: { key: string; client: Anthropic } | undefined;

function getClient(): Anthropic {
  const { anthropicApiKey } = getConfig();
  if (!anthropicApiKey) {
    throw new ApiError(
      "not_configured",
      "AI analysis is not configured. Add an ANTHROPIC_API_KEY environment variable and redeploy.",
    );
  }
  if (!cachedClient || cachedClient.key !== anthropicApiKey) {
    cachedClient = {
      key: anthropicApiKey,
      // One retry: the browser also retries, and two layers of long retries
      // would overrun the function time limit.
      client: new Anthropic({ apiKey: anthropicApiKey, maxRetries: 1, timeout: DEFAULT_TIMEOUT_MS }),
    };
  }
  return cachedClient.client;
}

export const defaultRunner: MessageRunner = async (body, options = {}) => {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // The SDK's own `timeout` only covers the wait for the response to start and
  // applies per attempt. This deadline bounds everything: both attempts and
  // the whole stream, so a slow request cannot outlive the serverless function.
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  try {
    return await getClient().beta.messages.stream(body, { signal, timeout: timeoutMs }).finalMessage();
  } catch (error) {
    if (deadline.aborted && !options.signal?.aborted) {
      throw new Anthropic.APIConnectionTimeoutError({ message: "The request exceeded its time limit." });
    }
    throw error;
  }
};

/**
 * If a model declines a request on policy grounds, let the API re-run it on
 * the fallback model it picks for that refusal category instead of failing
 * the property outright.
 */
export const REFUSAL_FALLBACK = {
  betas: ["server-side-fallback-2026-07-01"],
  fallbacks: "default",
} as const satisfies Pick<BetaStreamParams, "betas" | "fallbacks">;

/**
 * Run a request with refusal fallbacks enabled. Should the API reject the
 * request as invalid (for example because the configured model does not accept
 * the fallback option), send it once more without that option, so an optional
 * feature can never take the whole pipeline down.
 */
export async function runWithFallbacks(
  run: MessageRunner,
  body: BetaStreamParams,
  options?: RunOptions,
): Promise<BetaMessage> {
  try {
    return await run({ ...body, ...REFUSAL_FALLBACK, betas: [...(body.betas ?? []), ...REFUSAL_FALLBACK.betas] }, options);
  } catch (error) {
    if (!(error instanceof Anthropic.BadRequestError)) throw error;
    console.warn(`[ai] request rejected with refusal fallbacks enabled (${error.message}); retrying without them`);
    return run(body, options);
  }
}

/** Text of every text block, in order. */
export function messageText(message: BetaMessage): string {
  return message.content
    .filter((block): block is Anthropic.Beta.Messages.BetaTextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");
}

/**
 * The answer at the end of a tool-using turn: the text blocks after the last
 * non-text block. Leaves out remarks the model made between tool calls. (An
 * answer with citations arrives as many consecutive text blocks, so they are
 * joined without a separator.)
 */
export function finalText(content: readonly BetaContentBlock[]): string {
  let start = content.length;
  while (start > 0 && content[start - 1].type === "text") start--;
  return content
    .slice(start)
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
}

/** Throw the right ApiError when a message did not end normally. */
export function assertCompleted(message: BetaMessage, what: string): void {
  switch (message.stop_reason) {
    case "refusal": {
      const explanation = message.stop_details?.explanation;
      throw new ApiError("ai_refused", `The AI model declined to ${what}.${explanation ? ` ${explanation}` : ""}`);
    }
    case "max_tokens":
    case "model_context_window_exceeded":
      throw new ApiError("ai_error", `The AI model ran out of room before it finished (${what}). Try again.`);
    default:
      return;
  }
}

function retryAfterSeconds(headers: Headers | undefined): number | undefined {
  const raw = headers?.get("retry-after");
  const seconds = raw ? Number.parseFloat(raw) : Number.NaN;
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(Math.ceil(seconds), 300) : undefined;
}

/** The provider's own explanation, shortened and ending in a full stop, for showing on the page. */
function providerMessage(error: InstanceType<typeof Anthropic.APIError>): string {
  // `apiMessage` is the message from the response body; `message` also carries the status and request id.
  const text = (error.apiMessage || error.message || "").replace(/\s+/g, " ").trim().slice(0, 300).trim();
  if (!text) return "no reason given.";
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/**
 * Translate SDK and transport failures into the API's error vocabulary.
 * `timeoutHint` is appended when the model ran out of time (what the user can change).
 */
export function toApiError(error: unknown, what: string, timeoutHint = ""): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof Anthropic.RateLimitError) {
    return new ApiError(
      "rate_limited",
      "The AI provider is rate limiting requests. Waiting a moment before retrying.",
      retryAfterSeconds(error.headers) ?? 30,
    );
  }
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new ApiError(
      "not_configured",
      `The AI provider rejected the API key (HTTP ${error.status}). Check ANTHROPIC_API_KEY and that the key may use the configured model.`,
    );
  }
  if (error instanceof Anthropic.NotFoundError) {
    return new ApiError(
      "not_configured",
      "The AI provider does not recognize the configured model. Check ANALYSIS_MODEL / SAFETY_MODEL.",
    );
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    // Not a retryable code: whatever the model generated before the limit is
    // billed, so the browser must not repeat the call on its own.
    return new ApiError(
      "ai_error",
      `The AI model did not finish in time to ${what}, so nothing was saved.${timeoutHint ? ` ${timeoutHint}` : ""}`,
    );
  }
  if (error instanceof Anthropic.APIUserAbortError) {
    return new ApiError("upstream_error", `The request to ${what} was cancelled.`);
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new ApiError("upstream_error", "Could not reach the AI provider. Try again.");
  }
  if (error instanceof Anthropic.OverloadedError) {
    return new ApiError("rate_limited", "The AI provider is overloaded. Waiting a moment before retrying.", 30);
  }
  if (error instanceof Anthropic.APIError && typeof error.status === "number" && error.status >= 500) {
    // A failure on the provider's side: nothing was generated, and trying again is reasonable.
    return new ApiError("upstream_error", `The AI provider had a temporary problem (HTTP ${error.status}). Try again.`);
  }
  if (
    error instanceof Anthropic.APIError &&
    (error.status === 400 || error.status === 402 || error.status === 422 || error.type === "billing_error")
  ) {
    // Rejected before anything ran (an option the configured model does not
    // accept, or no credit left): every further call would fail the same way,
    // so this stops the queue instead of failing each property in turn.
    return new ApiError(
      "not_configured",
      `The AI provider rejected the request to ${what} (HTTP ${error.status ?? "?"}): ${providerMessage(error)} Nothing was charged for it. Check the account's credit and the model settings (ANALYSIS_MODEL, SAFETY_MODEL, ANALYSIS_EFFORT).`,
    );
  }
  if (error instanceof Anthropic.APIError) {
    return new ApiError("ai_error", `The AI provider returned an error (HTTP ${error.status ?? "?"}): ${providerMessage(error)}`);
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return new ApiError("upstream_error", `Timed out trying to ${what}. Try again.`);
  }
  return new ApiError("ai_error", `Could not ${what}: ${error instanceof Error ? error.message : "unknown error"}`);
}

// ---------------------------------------------------------------------------
// Cost estimates
// ---------------------------------------------------------------------------

/** Public list prices in USD per million tokens: [input, output]. */
const PRICE_PER_MTOK: Record<string, [number, number]> = {
  "claude-opus-5-5": [4, 20],
  "claude-opus-5": [5, 25],
  "claude-opus-4-8": [5, 25],
  "claude-opus-4-7": [5, 25],
  "claude-sonnet-5-5": [2, 10],
  "claude-sonnet-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
  "claude-fable-5-2": [8, 40],
};

const WEB_SEARCH_USD = 0.01;

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  webSearches: number;
}

export function emptyUsage(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, webSearches: 0 };
}

/** Add one response's usage to a running total. Cached input counts as input. */
export function addUsage(total: UsageTotals, message: BetaMessage): UsageTotals {
  const usage = message.usage;
  return {
    inputTokens:
      total.inputTokens +
      (usage.input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0),
    outputTokens: total.outputTokens + (usage.output_tokens ?? 0),
    webSearches: total.webSearches + (usage.server_tool_use?.web_search_requests ?? 0),
  };
}

/** Rough cost from list prices; null when the model's price is not known here. */
export function estimateCostUsd(model: string, usage: UsageTotals): number | null {
  // Own keys only, so a name like "constructor" is unknown rather than a prototype member.
  const price = Object.hasOwn(PRICE_PER_MTOK, model) ? PRICE_PER_MTOK[model] : undefined;
  if (!price) return null;
  const dollars =
    (usage.inputTokens * price[0] + usage.outputTokens * price[1]) / 1_000_000 + usage.webSearches * WEB_SEARCH_USD;
  return Math.round(dollars * 10_000) / 10_000;
}

export function toAnalysisUsage(model: string, usage: UsageTotals): AnalysisUsage {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    estimatedCostUsd: estimateCostUsd(model, usage),
  };
}
