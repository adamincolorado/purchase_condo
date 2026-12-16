import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeProperty } from "@/lib/analysis";
import type { AnalysisInput } from "@/lib/modules";
import type { AnalyzeResponse } from "@/lib/api/contracts";
import { loadListingDetails } from "@/lib/listings";
import { resetSigningSecretForTests, SIG, withSignature } from "@/lib/signing";
import { reserveDailyBudget } from "@/lib/budget";
import { getStore, keys, setStoreForTests, Store } from "@/lib/store";
import { MemoryBackend } from "@/lib/store/memory";
import { clearAppEnv, makeListing, makeMarketContext } from "@/lib/testing/factories";
import type { Listing, PropertyAnalysis, SearchListing } from "@/lib/types";
import { POST } from "./route";

// The model step is faked; the free pre-check (`assertAnalysisCanStart`) is the real one.
vi.mock("@/lib/analysis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analysis")>()),
  analyzeProperty: vi.fn(),
}));
vi.mock("@/lib/listings", () => ({ loadListingDetails: vi.fn() }));
const analyze = vi.mocked(analyzeProperty);
const loadDetails = vi.mocked(loadListingDetails);

const LISTING_ID = "realtor:77";

let analyses = 0;

/** What the model step returns: complete enough to be served from the store again. */
function fakeAnalysis(input: AnalysisInput): PropertyAnalysis {
  analyses++;
  return {
    listingId: input.item.listing.id,
    fingerprint: input.item.fingerprint,
    listing: input.item.listing,
    result: { headline: `Analysis ${analyses}` },
    photoUrls: [],
    model: "claude-test",
    effort: "high",
    promptVersion: "test",
    usage: { inputTokens: 1, outputTokens: 1, estimatedCostUsd: null },
    analyzedAt: new Date(Date.UTC(2026, 2, 10, 12, 0, analyses)).toISOString(),
    method: "claude",
  } as unknown as PropertyAnalysis;
}

/** A listing as /api/search would hand it out: signed by this server. */
function signed(overrides: Partial<Listing> = {}): SearchListing {
  const listing = makeListing({ id: LISTING_ID, source: "realtor", sourceId: "77", location: { lat: 41.72, lng: -81.24 }, ...overrides });
  return withSignature(SIG.listing, { listing, market: makeMarketContext(), fingerprint: "fp-77" });
}

function post(item: SearchListing, extra: Record<string, unknown> = {}) {
  const body = { item, geo: null, area: null, safety: null, ...extra };
  return POST(new Request("http://localhost/api/analyze", { method: "POST", body: JSON.stringify(body) }));
}

const trimmedListing = () => signed({ trimmed: true, detailsComplete: false, description: "Short." });

beforeEach(() => {
  clearAppEnv();
  vi.stubEnv("APP_SECRET", "analyze-route-test-secret");
  vi.stubEnv("ANTHROPIC_API_KEY", "test-dummy-key");
  resetSigningSecretForTests();
  setStoreForTests(new Store(new MemoryBackend()));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  analyses = 0;
  analyze.mockReset();
  analyze.mockImplementation(async (input) => fakeAnalysis(input));
  loadDetails.mockReset();
  loadDetails.mockImplementation(async (listing) => listing);
});
afterEach(() => {
  setStoreForTests(undefined);
  vi.unstubAllEnvs();
  resetSigningSecretForTests();
  vi.restoreAllMocks();
});

describe("POST /api/analyze: a listing the size guard cut down", () => {
  it("is refused as upstream_error, without an analysis, when its full details cannot be loaded", async () => {
    const response = await post(trimmedListing());
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("upstream_error");
    expect(body.error.message).toMatch(/full description and photos/);
    expect(body.error.message).toMatch(/could not be loaded/);
    expect(loadDetails).toHaveBeenCalledTimes(1);
    expect(analyze).not.toHaveBeenCalled();
  });

  it("stores nothing when it is refused, so a later request tries again", async () => {
    await post(trimmedListing());
    expect(await getStore().get(keys.analysis(LISTING_ID))).toBeNull();
    loadDetails.mockImplementation(async (listing) => ({ ...listing, description: "The whole text.", detailsComplete: true }));
    expect((await post(trimmedListing())).status).toBe(200);
    expect(analyze).toHaveBeenCalledTimes(1);
  });

  it("is analyzed, with the completed listing, once the details come back complete", async () => {
    const completed = { description: "The whole description.", photos: ["https://p.example.com/1.jpg", "https://p.example.com/2.jpg"], detailsComplete: true };
    loadDetails.mockImplementation(async (listing) => ({ ...listing, ...completed }));
    const response = await post(trimmedListing());
    expect(response.status).toBe(200);
    const body = (await response.json()) as AnalyzeResponse;
    expect(body.cached).toBe(false);
    expect(analyze).toHaveBeenCalledTimes(1);
    const [input] = analyze.mock.calls[0];
    expect(input.item.listing).toMatchObject(completed);
    expect(input.item.listing.id).toBe(LISTING_ID);
    expect(body.analysis.listingId).toBe(LISTING_ID);
  });
});

describe("POST /api/analyze: a listing that was not cut down", () => {
  it("is analyzed with the description it already has when its extra details could not be loaded", async () => {
    const item = signed({ detailsComplete: false, description: "A two-bedroom condo with a new roof." });
    const response = await post(item);
    expect(response.status).toBe(200);
    expect(loadDetails).toHaveBeenCalledTimes(1);
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(analyze.mock.calls[0][0].item.listing.detailsComplete).toBe(false);
  });
});

// The live source's search rows carry one photo and no description; everything
// else arrives with the detail request.
describe("POST /api/analyze: a bare search row", () => {
  const bareRow = () => signed({ detailsComplete: false, description: null, photos: ["https://p.example.com/1.jpg"], photoCount: 31 });

  it("is refused, unpaid, when the detail request fails (the listing comes back unchanged)", async () => {
    const response = await post(bareRow());
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("upstream_error");
    expect(body.error.message).toMatch(/could not be loaded/);
    expect(body.error.message).toMatch(/nothing was charged/);
    expect(body.error.message).toMatch(/monthly request limit/);
    expect(analyze).not.toHaveBeenCalled();
    expect(await getStore().get(keys.analysis(LISTING_ID))).toBeNull();
  });

  it("is refused when the detail request does not answer in time", async () => {
    vi.useFakeTimers();
    try {
      loadDetails.mockImplementation(() => new Promise<Listing>(() => {}));
      const pending = post(bareRow());
      await vi.advanceTimersByTimeAsync(30_000);
      const response = await pending;
      expect(response.status).toBe(502);
      expect(analyze).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is analyzed once the detail request filled it in", async () => {
    const filled = { description: "The whole description.", photos: ["https://p.example.com/1.jpg", "https://p.example.com/2.jpg"], detailsComplete: true };
    loadDetails.mockImplementation(async (listing) => ({ ...listing, ...filled }));
    const response = await post(bareRow());
    expect(response.status).toBe(200);
    expect(analyze.mock.calls[0][0].item.listing).toMatchObject(filled);
  });

  it("is analyzed when the description arrived and only the photo list is incomplete", async () => {
    loadDetails.mockImplementation(async (listing) => ({ ...listing, description: "The whole description.", detailsComplete: false }));
    const response = await post(bareRow());
    expect(response.status).toBe(200);
    expect(analyze).toHaveBeenCalledTimes(1);
  });

  it("is analyzed when the listing truly has no description (the detail request completed)", async () => {
    loadDetails.mockImplementation(async (listing) => ({ ...listing, detailsComplete: true }));
    const response = await post(bareRow());
    expect(response.status).toBe(200);
    expect(analyze).toHaveBeenCalledTimes(1);
  });

  it("does not apply to the bundled sample listings", async () => {
    const item = signed({ source: "sample", detailsComplete: false, description: null });
    expect((await post(item)).status).toBe(200);
    expect(analyze).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/analyze: the stored analysis", () => {
  it("serves a second identical request from the store without analyzing again", async () => {
    const item = signed();
    const first = (await (await post(item)).json()) as AnalyzeResponse;
    expect(first.cached).toBe(false);
    const second = (await (await post(item)).json()) as AnalyzeResponse;
    expect(second.cached).toBe(true);
    expect(second.analysis).toEqual(first.analysis);
    expect(analyze).toHaveBeenCalledTimes(1);
  });

  it("runs again for a forced request that replaces the stored analysis, and keeps the new one", async () => {
    const item = signed();
    const first = (await (await post(item)).json()) as AnalyzeResponse;
    const forced = (await (await post(item, { force: true, replaces: first.analysis.analyzedAt })).json()) as AnalyzeResponse;
    expect(forced.cached).toBe(false);
    expect(forced.analysis.analyzedAt).not.toBe(first.analysis.analyzedAt);
    expect(analyze).toHaveBeenCalledTimes(2);
    const later = (await (await post(item)).json()) as AnalyzeResponse;
    expect(later.cached).toBe(true);
    expect(later.analysis.analyzedAt).toBe(forced.analysis.analyzedAt);
  });

  it("returns the newer stored analysis, unpaid, when a forced request replaces one that is already replaced", async () => {
    const item = signed();
    const first = (await (await post(item)).json()) as AnalyzeResponse;
    await post(item, { force: true, replaces: first.analysis.analyzedAt });
    const stale = (await (await post(item, { force: true, replaces: first.analysis.analyzedAt })).json()) as AnalyzeResponse;
    expect(stale.cached).toBe(true);
    expect(analyze).toHaveBeenCalledTimes(2);
  });
});

describe("POST /api/analyze: an analysis that would be refused anyway", () => {
  it("is refused before the listing source is asked for details when the day's allowance is used up", async () => {
    vi.stubEnv("MAX_ANALYSES_PER_DAY", "1");
    await reserveDailyBudget("analysis");
    const response = await post(trimmedListing());
    expect(response.status).toBeGreaterThanOrEqual(400);
    const body = (await response.json()) as { error: { code: string; message: string; retryAfterSeconds?: number } };
    expect(body.error.code).toBe("not_configured");
    expect(body.error.message).toMatch(/Today's limit/);
    // The page is told when the allowance resets, so it can look again by itself.
    expect(body.error.retryAfterSeconds).toBeGreaterThan(0);
    expect(loadDetails).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
  });

  it("is refused before the listing source is asked for details when no AI key is configured", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const response = await post(signed());
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("not_configured");
    expect(loadDetails).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
  });
});
