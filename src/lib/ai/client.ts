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

/**
 * The provider turned a request down before running it (an option the model
 * does not accept, an image it cannot read, a prompt that is too long). Nothing
 * was generated and nothing was charged for that request. To the page it is an
 * AI failure like any other: shown, and not repeated automatically.
 */
export class RequestRejectedError extends ApiError {
  constructor(message: string) {
    super("ai_error", message);
    this.name = "RequestRejectedError";
  }
}

/**
 * The answer broke off after the model had started writing it (a dropped
 * connection, an overload reported part-way through). What was written may be
 * charged, so unlike the same trouble before the answer began this is an AI
 * failure: shown, counted, and never repeated automatically.
 */
export class InterruptedAnswerError extends Error {
  constructor(readonly reason: unknown) {
    super("The answer was interrupted part-way through.");
    this.name = "InterruptedAnswerError";
  }
}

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
  const stream = getClient().beta.messages.stream(body, { signal, timeout: timeoutMs });
  try {
    return await stream.finalMessage();
  } catch (error) {
    if (deadline.aborted && !options.signal?.aborted) {
      throw new Anthropic.APIConnectionTimeoutError({ message: "The request exceeded its time limit." });
    }
    // The same trouble before the answer began is safe to repeat; after it began, it may have been charged.
    if (isPassingTrouble(error) && (stream.currentMessage?.content.length ?? 0) > 0) {
      throw new InterruptedAnswerError(error);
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
  if (error instanceof InterruptedAnswerError) {
    return new ApiError(
      "ai_error",
      `The AI provider's answer broke off part-way through (${what}). What it had written may be charged, so the request was not repeated automatically. Try again.`,
    );
  }
  // An error event inside a streamed answer carries no HTTP status; its type says what it is.
  const inStream = streamErrorType(error);
  if (error instanceof Anthropic.RateLimitError || inStream === "rate_limit_error") {
    return new ApiError(
      "rate_limited",
      "The AI provider is rate limiting requests. Waiting a moment before retrying.",
      retryAfterSeconds((error as InstanceType<typeof Anthropic.APIError>).headers) ?? 30,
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
  if (error instanceof Anthropic.OverloadedError || inStream === "overloaded_error") {
    return new ApiError("rate_limited", "The AI provider is overloaded. Waiting a moment before retrying.", 30);
  }
  if (
    error instanceof Anthropic.APIError &&
    typeof error.status === "number" &&
    (error.status >= 500 || error.status === 408 || error.status === 409)
  ) {
    // A failure on the provider's side: nothing was generated, and trying again is reasonable.
    return new ApiError("upstream_error", `The AI provider had a temporary problem (HTTP ${error.status}). Try again.`);
  }
  if (inStream === "api_error") {
    return new ApiError("upstream_error", "The AI provider had a temporary problem. Try again.");
  }
  if (
    error instanceof Anthropic.APIError &&
    (error.status === 402 || error.type === "billing_error" || /credit balance/i.test(error.apiMessage || error.message || ""))
  ) {
    // The account cannot pay: every further call would fail the same way, so
    // this stops the queue instead of failing each property in turn.
    return new ApiError(
      "not_configured",
      `The AI provider's account cannot pay for requests (HTTP ${error.status ?? "?"}): ${providerMessage(error)} Nothing was charged for this one. Add credit in the provider's console, then try again.`,
    );
  }
  if (
    error instanceof Anthropic.APIError &&
    (error.status === 400 || error.status === 413 || error.status === 422)
  ) {
    // Rejected before anything ran. The cause can be this one request (a photo
    // the provider cannot read, too much text) or a setting every request
    // shares; repeated failures pause the queue (see budget.ts).
    return new RequestRejectedError(
      `The AI provider rejected the request to ${what} (HTTP ${error.status}): ${providerMessage(error)} That request was not charged. If every request fails this way, check the model settings (ANALYSIS_MODEL, SAFETY_MODEL, ANALYSIS_EFFORT).`,
    );
  }
  if (error instanceof Anthropic.APIError) {
    const status = typeof error.status === "number" ? ` (HTTP ${error.status})` : "";
    return new ApiError("ai_error", `The AI provider returned an error${status}: ${providerMessage(error)}`);
  }
  if (isBrokenStream(error)) {
    // Before the answer began (see InterruptedAnswerError for the other case): nothing was generated.
    return new ApiError("upstream_error", "The connection to the AI provider was lost. Try again.");
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return new ApiError("upstream_error", `Timed out trying to ${what}. Try again.`);
  }
  return new ApiError("ai_error", `Could not ${what}: ${error instanceof Error ? error.message : "unknown error"}`);
}

/**
 * The type of an error event that arrived inside a streamed answer, when
 * `error` is one. The SDK reports these as a plain `APIError` whose HTTP
 * status is missing (or 200, the status of the stream itself).
 */
function streamErrorType(error: unknown): string | undefined {
  if (!(error instanceof Anthropic.APIError)) return undefined;
  if (typeof error.status === "number" && error.status !== 200) return undefined;
  return error.type ?? undefined;
}

/**
 * A connection that dropped while the answer was streaming. The SDK's stream
 * helper reports it as a bare `AnthropicError` wrapping the network error.
 */
function isBrokenStream(error: unknown): boolean {
  if (!(error instanceof Anthropic.AnthropicError)) return false;
  const cause: unknown = (error as { cause?: unknown }).cause;
  if (!(cause instanceof Error)) return false;
  const code = (cause as NodeJS.ErrnoException).code ?? ((cause as { cause?: unknown }).cause as NodeJS.ErrnoException | undefined)?.code;
  const networkCode = typeof code === "string" && /^(ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|EAI_AGAIN|UND_ERR_)/.test(code);
  // fetch reports a cut-off body as TypeError("terminated") and a failed request as TypeError("fetch failed").
  return networkCode || (cause.name === "TypeError" && /terminated|fetch failed|network/i.test(cause.message));
}

/**
 * Trouble at the provider that usually passes within seconds (rate limiting,
 * overload, a server error, a dropped connection), as opposed to a failure
 * that would repeat. Worth waiting out when paid work would otherwise be lost.
 */
export function isPassingTrouble(error: unknown): boolean {
  // Only passing trouble is ever wrapped this way.
  if (error instanceof InterruptedAnswerError) return true;
  // Out of time, or cancelled: waiting longer is not an option.
  if (error instanceof Anthropic.APIConnectionTimeoutError || error instanceof Anthropic.APIUserAbortError) return false;
  if (error instanceof Anthropic.APIConnectionError) return true;
  if (!(error instanceof Anthropic.APIError)) return isBrokenStream(error);
  // An error event inside a streamed answer.
  const inStream = streamErrorType(error);
  if (inStream !== undefined) return inStream === "overloaded_error" || inStream === "api_error" || inStream === "rate_limit_error";
  if (typeof error.status === "number") return error.status === 408 || error.status === 409 || error.status === 429 || error.status >= 500;
  return false;
}

/** The request ran into its time limit: the model was still working when it was cut off. */
export function isTimeout(error: unknown): boolean {
  return error instanceof Anthropic.APIConnectionTimeoutError;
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
