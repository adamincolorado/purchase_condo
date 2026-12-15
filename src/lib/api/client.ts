/**
 * Typed browser client for the JSON API. Safe to import from client components.
 */
import type { ListingArea, SearchParams } from "../types";
import type {
  AnalysesResponse,
  AnalyzeRequest,
  AnalyzeResponse,
  ApiErrorBody,
  ApiErrorCode,
  AreasRequest,
  AreasResponse,
  GeoRequest,
  GeoResponse,
  LoginResponse,
  SafetyResponse,
  SearchResponse,
  StatusResponse,
} from "./contracts";

export class ApiClientError extends Error {
  constructor(
    readonly code: ApiErrorCode | "network",
    message: string,
    readonly status: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ApiClientError";
  }

  /** Worth retrying automatically after a pause. */
  get retryable(): boolean {
    return this.code === "rate_limited" || this.code === "network" || this.code === "upstream_error";
  }
}

async function request<T>(path: string, init: RequestInit & { signal?: AbortSignal } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
      cache: "no-store",
      credentials: "same-origin",
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiClientError("network", "Could not reach the server. Check your connection.", 0);
  }

  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (!response.ok) {
    const err = (body as ApiErrorBody | null)?.error;
    if (err?.code) throw new ApiClientError(err.code, err.message, response.status, err.retryAfterSeconds);
    // Platform-level failures (function timeout, payload too large) are not JSON.
    const message =
      response.status === 504 || response.status === 408
        ? "The server took too long to respond."
        : `Request failed (HTTP ${response.status}).`;
    throw new ApiClientError(response.status === 401 ? "unauthorized" : "internal", message, response.status);
  }
  return body as T;
}

function post<T>(path: string, payload: unknown, signal?: AbortSignal): Promise<T> {
  return request<T>(path, { method: "POST", body: JSON.stringify(payload), signal });
}

export const api = {
  status: (signal?: AbortSignal) => request<StatusResponse>("/api/status", { signal }),

  search: (params: SearchParams, options: { refresh?: boolean; signal?: AbortSignal } = {}) =>
    post<SearchResponse>("/api/search", { params, refresh: options.refresh }, options.signal),

  /** `items` are signed listings from a search, at most AREAS_BATCH_SIZE per call. */
  areas: (items: AreasRequest["items"], signal?: AbortSignal) => post<AreasResponse>("/api/areas", { items }, signal),

  /** `replaces` goes with `refresh`: the `assessedAt` of the assessment on screen. */
  safety: (area: ListingArea, options: { refresh?: boolean; replaces?: string; signal?: AbortSignal } = {}) =>
    post<SafetyResponse>("/api/safety", { area, refresh: options.refresh, replaces: options.replaces }, options.signal),

  geo: (points: GeoRequest["points"], signal?: AbortSignal) => post<GeoResponse>("/api/geo", { points }, signal),

  analyses: (ids: string[], signal?: AbortSignal) => post<AnalysesResponse>("/api/analyses", { ids }, signal),

  analyze: (payload: AnalyzeRequest, signal?: AbortSignal) => post<AnalyzeResponse>("/api/analyze", payload, signal),

  login: (password: string) => post<LoginResponse>("/api/auth/login", { password }),

  logout: () => post<{ ok: true }>("/api/auth/logout", {}),
};
