/**
 * HTTP access to the "Realty in US" API on RapidAPI.
 *
 * Maps transport failures onto the app's ApiError codes, and separates one
 * case the search strategy needs to react to: the API understood the call but
 * refused the query (HTTP 400/422 or a GraphQL-style `errors` body). That is
 * what an unsupported parameter looks like, so the caller retries with fewer
 * parameters instead of failing the search.
 */
import { ApiError } from "../../api/server";
import { DEFAULT_RAPIDAPI_HOST, getConfig } from "../../config";
import { errorMessage, fetchWithTimeout } from "../../util/async";
import { at, describeKeys } from "../json";
import { rejectionMessage } from "./parse";

const TIMEOUT_MS = 25_000;
const DEFAULT_RETRY_AFTER_SECONDS = 60;

/** The API refused this particular query; a simpler query may work. */
export class RealtorRejectedError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "RealtorRejectedError";
  }
}

export interface RealtorRequest {
  method: "GET" | "POST";
  path: string;
  query?: Record<string, string>;
  body?: unknown;
}

function retryAfterSeconds(response: Response): number {
  const header = response.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds, 86_400);
    const date = Date.parse(header);
    if (!Number.isNaN(date)) return Math.max(1, Math.ceil((date - Date.now()) / 1000));
  }
  return DEFAULT_RETRY_AFTER_SECONDS;
}

function snippet(text: string): string {
  return text.replace(/\s+/g, " ").slice(0, 200);
}

/** JSON body of one call. Throws ApiError, or RealtorRejectedError for a refused query. */
export async function realtorFetch(apiKey: string, request: RealtorRequest): Promise<unknown> {
  // The listing lives at whichever RapidAPI host the deployment names (see RAPIDAPI_HOST).
  const host = getConfig().rapidApiHost;
  const url = new URL(request.path, `https://${host}`);
  for (const [k, v] of Object.entries(request.query ?? {})) url.searchParams.set(k, v);

  const headers: Record<string, string> = {
    "x-rapidapi-key": apiKey,
    "x-rapidapi-host": host,
    accept: "application/json",
  };
  if (request.body !== undefined) headers["content-type"] = "application/json";

  let response: Response;
  try {
    response = await fetchWithTimeout(url.toString(), {
      method: request.method,
      headers,
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      timeoutMs: TIMEOUT_MS,
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new ApiError(
      "upstream_error",
      timedOut
        ? `The listings source (Realty in US) did not respond within ${TIMEOUT_MS / 1000} seconds.`
        : `Could not reach the listings source (Realty in US): ${errorMessage(error)}`,
    );
  }

  const text = await response.text();

  if (response.status === 401 || response.status === 403) {
    // RapidAPI's own reply (seen live) when the account behind the key has no plan for this API:
    // HTTP 403 {"message":"You are not subscribed to this API."}
    if (/not subscribed/i.test(text)) {
      const listing = host === DEFAULT_RAPIDAPI_HOST ? '"Realty in US" by Api Dojo' : "the listing RAPIDAPI_HOST names";
      throw new ApiError(
        "not_configured",
        `RapidAPI says this account is not subscribed to the API at ${host} (HTTP ${response.status}). ` +
          `On RapidAPI, open ${listing} and subscribe on its Pricing tab (the free Basic plan is enough), ` +
          `and check that RAPIDAPI_KEY comes from the same RapidAPI account.`,
      );
    }
    throw new ApiError(
      "not_configured",
      `The listings source refused the API key (HTTP ${response.status}). Check that RAPIDAPI_KEY is correct ` +
        `and that this RapidAPI account is subscribed to the "Realty in US" API at ${host} (a free Basic plan is enough).`,
    );
  }
  if (response.status === 404 && /does not exist/i.test(text)) {
    // RapidAPI's own answer for a path the listing does not have: the host names a different kind of API.
    throw new ApiError(
      "not_configured",
      `The API at ${host} has no ${request.path} endpoint, so it is not one this app can read. ` +
        `Set RAPIDAPI_HOST to the host of a "Realty in US" listing that offers properties/v3/list.`,
    );
  }
  if (response.status === 429) {
    throw new ApiError(
      "rate_limited",
      "The listings source is rate limiting requests or the monthly RapidAPI quota for Realty in US is used up.",
      retryAfterSeconds(response),
    );
  }

  let body: unknown = null;
  let parsed = false;
  try {
    body = JSON.parse(text);
    parsed = true;
  } catch {
    // Handled below with the status code.
  }

  if (response.status === 400 || response.status === 422) {
    throw new RealtorRejectedError(
      `Realty in US rejected ${request.path} (HTTP ${response.status}): ${(parsed && rejectionMessage(body)) || snippet(text)}`,
      response.status,
    );
  }
  if (!response.ok) {
    console.warn(`[listings:realtor] HTTP ${response.status} from ${request.path}: ${snippet(text)}`);
    throw new ApiError("upstream_error", `The listings source (Realty in US) failed with HTTP ${response.status}.`);
  }
  if (!parsed) {
    console.warn(`[listings:realtor] non-JSON response from ${request.path}: ${snippet(text)}`);
    throw new ApiError("upstream_error", "The listings source (Realty in US) returned an unreadable response.");
  }
  return body;
}

/** One compact log line for a response that does not have the shape we expect. */
export function logUnexpectedShape(path: string, body: unknown): void {
  const data = at(body, "data");
  const dataKeys = data === undefined ? "" : ` data keys: [${describeKeys(data)}]`;
  console.warn(`[listings:realtor] unexpected response shape from ${path}; top-level keys: [${describeKeys(body)}]${dataKeys}`);
}
