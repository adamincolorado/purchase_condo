/**
 * Helpers for route handlers: consistent JSON errors and body validation.
 * Server-only.
 */
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { errorMessage, HttpError } from "../util/async";
import type { ApiErrorBody, ApiErrorCode } from "./contracts";

const STATUS_BY_CODE: Record<ApiErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  not_configured: 503,
  invalid_signature: 400,
  rate_limited: 429,
  upstream_error: 502,
  ai_refused: 422,
  ai_error: 502,
  internal: 500,
};

/** Message for `invalid_signature`: signed data that does not verify, or that has expired. */
export const STALE_DATA_MESSAGE =
  "These results are more than two days old, or were not issued by this server (its keys may have changed). Run the search again.";

/** Throw this anywhere under a route handler to produce a specific API error. */
export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function errorResponse(code: ApiErrorCode, message: string, retryAfterSeconds?: number): Response {
  const body: ApiErrorBody = { error: { code, message, ...(retryAfterSeconds ? { retryAfterSeconds } : {}) } };
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (retryAfterSeconds) headers["Retry-After"] = String(Math.ceil(retryAfterSeconds));
  return Response.json(body, { status: STATUS_BY_CODE[code], headers });
}

export function ok<T>(body: T): Response {
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}

/** Parse and validate a JSON request body, or throw a `bad_request` ApiError. */
export async function parseBody<S extends z.ZodType>(request: Request, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new ApiError("bad_request", "Request body must be JSON.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
    throw new ApiError("bad_request", `${where}${issue?.message ?? "Invalid request."}`);
  }
  return parsed.data;
}

/**
 * Wrap a route handler so every failure becomes a JSON error response instead
 * of an HTML 500 page. Upstream detail is logged, not returned to the browser.
 */
export function route<Args extends unknown[]>(
  name: string,
  handler: (...args: Args) => Promise<Response>,
): (...args: Args) => Promise<Response> {
  return async (...args: Args) => {
    try {
      return await handler(...args);
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.code !== "bad_request" && error.code !== "invalid_signature") {
          console.warn(`[api:${name}] ${error.code}: ${error.message}`);
        }
        return errorResponse(error.code, error.message, error.retryAfterSeconds);
      }
      if (error instanceof HttpError) {
        console.error(`[api:${name}] upstream ${error.status} ${error.url}: ${error.bodySnippet}`);
        if (error.status === 429) {
          return errorResponse("rate_limited", "A data source is rate limiting requests. Try again shortly.", 30);
        }
        return errorResponse("upstream_error", error.message);
      }
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        console.error(`[api:${name}] timeout: ${error.message}`);
        return errorResponse("upstream_error", "A data source took too long to respond. Try again.");
      }
      // The message may contain paths or upstream URLs: log it, and give the
      // browser only a reference that can be found in the function logs.
      const reference = randomUUID().slice(0, 8);
      console.error(`[api:${name}] unexpected error (ref ${reference}): ${errorMessage(error)}`, error);
      return errorResponse("internal", `Something went wrong on the server (ref ${reference}). Check the function logs.`);
    }
  };
}
