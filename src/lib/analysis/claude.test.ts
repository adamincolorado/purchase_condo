import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/server";
import type { AnalysisInput } from "../modules";
import { clearAppEnv, makeAreaRef, makeAssessment, makeGeo, makeListing, makeMarketContext, makeMessage, scriptedRunner, textMessage } from "../testing/factories";
import { analyzeWithClaude, buildUserContent } from "./claude";
import type { PhotoBatch, PreparedPhoto } from "./photos";
import { ANALYSIS_PROMPT_VERSION, ANALYSIS_REQUEST, ANALYSIS_SYSTEM } from "./prompt";
import { normalizeAnalysis, type ModelAnalysis } from "./schema";

const NOW = new Date("2026-03-10T12:00:00.000Z");

function modelAnswer(overrides: Partial<ModelAnalysis> = {}): ModelAnalysis {
  return {
    headline: "Solid condo, priced about right",
    summary: "A clean unit at a fair price.",
    deal: { score: 70, fairValueLow: 185_000, fairValueHigh: 200_000, reasoning: "Near the median.", negotiation: "Offer 5% under." },
    photoReview: {
      conditionScore: 72,
      finishLevel: "updated",
      overview: "Well kept.",
      rooms: [{ room: "Kitchen", condition: "good", notes: "Quartz counters.", photoRefs: [1, 2, 9] }],
      redFlags: [],
      notShown: ["Furnace"],
      coverage: "adequate",
    },
    strengths: { location: ["Quiet"], property: ["New roof"], unit: ["Bright"] },
    weaknesses: { location: [], property: ["High fee"], unit: [] },
    scores: { location: 60, property: 65, unit: 70 },
    questionsToAsk: ["What does the fee cover?"],
    confidence: "medium",
    ...overrides,
  };
}

const answer = (overrides: Partial<ModelAnalysis> = {}, message: Record<string, unknown> = {}) =>
  textMessage(JSON.stringify(modelAnswer(overrides)), { usage: { input_tokens: 4_000, output_tokens: 1_000 }, ...message });

function input(): AnalysisInput {
  return {
    item: {
      listing: makeListing({ id: "realtor:99", source: "realtor", photos: ["https://p.example.com/1.jpg", "https://p.example.com/2.jpg", "https://p.example.com/3.jpg"], photoCount: 20 }),
      market: makeMarketContext(),
      fingerprint: "fp-from-search",
    },
    geo: (({ sig: _sig, ...rest }) => (void _sig, rest))(makeGeo({ listingId: "realtor:99" })),
    area: makeAreaRef(),
    safety: (({ sig: _sig, ...rest }) => (void _sig, rest))(makeAssessment()),
  };
}

function photo(n: number, edge = 1280): PreparedPhoto {
  return { url: `https://p.example.com/${n}.jpg`, data: `BASE64-${n}`, mediaType: "image/jpeg", width: edge, height: Math.round(edge * 0.75) };
}

const batchOf = (photos: PreparedPhoto[], attempted = photos.length): PhotoBatch => ({ photos, attempted, failed: attempted - photos.length });
const loader = (batch: PhotoBatch) => vi.fn(async () => batch);

beforeEach(() => {
  clearAppEnv();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const baseDeps = (run: ReturnType<typeof scriptedRunner>["run"], loadPhotos = loader(batchOf([photo(1), photo(2)]))) => ({
  run,
  loadPhotos,
  now: () => NOW,
  model: "claude-opus-5-5",
  effort: "high" as const,
});

describe("buildUserContent", () => {
  it("puts the fact sheet first, then each photo preceded by its number, then the request", () => {
    const content = buildUserContent("FACTS", [photo(1), photo(2)]);
    expect(content).toEqual([
      { type: "text", text: "FACTS" },
      { type: "text", text: "Photo 1:" },
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "BASE64-1" } },
      { type: "text", text: "Photo 2:" },
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "BASE64-2" } },
      { type: "text", text: ANALYSIS_REQUEST },
    ]);
  });

  it("is just the fact sheet and the request without photos", () => {
    expect(buildUserContent("FACTS", [])).toEqual([
      { type: "text", text: "FACTS" },
      { type: "text", text: ANALYSIS_REQUEST },
    ]);
  });
});

describe("analyzeWithClaude: request", () => {
  it("sends model, effort, structured output, system prompt and one user message", async () => {
    const { run, calls, options } = scriptedRunner([answer()]);
    const loadPhotos = loader(batchOf([photo(1), photo(2)]));
    await analyzeWithClaude(input(), baseDeps(run, loadPhotos));

    expect(calls).toHaveLength(1);
    const body = calls[0];
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.output_config?.effort).toBe("high");
    expect(body.output_config?.format).toMatchObject({ type: "json_schema" });
    const schema = (body.output_config?.format as { schema: { properties?: Record<string, unknown> } }).schema;
    expect(Object.keys(schema.properties ?? {})).toEqual(expect.arrayContaining(["headline", "deal", "photoReview", "scores"]));
    expect(body.system).toBe(ANALYSIS_SYSTEM);
    expect(body.max_tokens).toBeGreaterThan(8_000);
    expect(body.tools).toBeUndefined();
    expect(body.fallbacks).toBe("default");
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].role).toBe("user");
    expect(options[0]?.timeoutMs).toBeGreaterThan(60_000);
    expect(options[0]?.timeoutMs).toBeLessThan(300_000);
  });

  it("asks the photo loader for the listing's photos", async () => {
    const { run } = scriptedRunner([answer()]);
    const loadPhotos = loader(batchOf([photo(1)]));
    await analyzeWithClaude(input(), baseDeps(run, loadPhotos));
    expect(loadPhotos).toHaveBeenCalledWith(["https://p.example.com/1.jpg", "https://p.example.com/2.jpg", "https://p.example.com/3.jpg"], { listingId: "realtor:99" });
  });

  it("hands the loader the listing's photo labels when it has them", async () => {
    const { run } = scriptedRunner([answer()]);
    const loadPhotos = loader(batchOf([photo(1)]));
    const labelled = input();
    labelled.item.listing = { ...labelled.item.listing, photoLabels: ["house_view", "kitchen", null] };
    await analyzeWithClaude(labelled, baseDeps(run, loadPhotos));
    expect(loadPhotos).toHaveBeenCalledWith(expect.any(Array), { listingId: "realtor:99", labels: ["house_view", "kitchen", null] });

    const unlabelled = input();
    unlabelled.item.listing = { ...unlabelled.item.listing, photoLabels: [] };
    const second = loader(batchOf([photo(1)]));
    await analyzeWithClaude(unlabelled, baseDeps(scriptedRunner([answer()]).run, second));
    expect(second).toHaveBeenCalledWith(expect.any(Array), { listingId: "realtor:99" });
  });

  it("tells the model when the photos were chosen from a larger set, and when they are simply the first ones", async () => {
    const chosen = scriptedRunner([answer()]);
    await analyzeWithClaude(input(), baseDeps(chosen.run, loader({ ...batchOf([photo(1), photo(2)]), available: 20 })));
    const chosenText = (chosen.calls[0].messages[0].content as { text: string }[])[0].text;
    expect(chosenText).toContain("the listing has 20; these 2 were chosen from across the whole set");

    // Everything the loader had was tried: the listing source simply gave fewer addresses than it counts.
    const first = scriptedRunner([answer()]);
    await analyzeWithClaude(input(), baseDeps(first.run, loader({ ...batchOf([photo(1), photo(2)]), available: 2 })));
    const firstText = (first.calls[0].messages[0].content as { text: string }[])[0].text;
    expect(firstText).toContain("the listing has 20; these are the first 2");
  });

  it("builds the user turn as fact sheet, numbered photos, then the request", async () => {
    const { run, calls } = scriptedRunner([answer()]);
    await analyzeWithClaude(input(), baseDeps(run));
    const content = calls[0].messages[0].content as { type: string; text?: string; source?: { data: string } }[];
    expect(content.map((block) => block.type)).toEqual(["text", "text", "image", "text", "image", "text"]);
    expect(content[0].text).toContain("Today's date: 2026-03-10");
    expect(content[0].text).toContain("123 Main St");
    expect(content[0].text).toContain("2 photos follow");
    expect(content[0].text).toContain("the listing has 20");
    expect(content[1].text).toBe("Photo 1:");
    expect(content[2].source?.data).toBe("BASE64-1");
    expect(content[3].text).toBe("Photo 2:");
    expect(content[4].source?.data).toBe("BASE64-2");
    expect(content[5].text).toBe(ANALYSIS_REQUEST);
  });

  it("tells the model the photos were not reviewed when none were tried (photos switched off), and sends no images", async () => {
    const { run, calls } = scriptedRunner([answer()]);
    await analyzeWithClaude(input(), baseDeps(run, loader({ ...batchOf([]), available: 3 })));
    const content = calls[0].messages[0].content as { type: string; text?: string }[];
    expect(content.map((block) => block.type)).toEqual(["text", "text"]);
    expect(content[0].text).toContain("The listing has 20 photos, but none are attached to this request");
    expect(content[0].text).not.toContain("could be loaded");
  });

  it("warns about small thumbnails using the largest photo's long edge", async () => {
    const { run, calls } = scriptedRunner([answer()]);
    await analyzeWithClaude(input(), baseDeps(run, loader(batchOf([photo(1, 300), photo(2, 360)]))));
    const text = (calls[0].messages[0].content as { text: string }[])[0].text;
    expect(text).toContain("small thumbnails");
    expect(text).toContain("360 px");
  });

  it("uses the configured model and effort when none are injected", async () => {
    vi.stubEnv("ANALYSIS_MODEL", "claude-sonnet-5-5");
    vi.stubEnv("ANALYSIS_EFFORT", "low");
    const { run, calls } = scriptedRunner([answer()]);
    await analyzeWithClaude(input(), { run, loadPhotos: loader(batchOf([])), now: () => NOW });
    expect(calls[0].model).toBe("claude-sonnet-5-5");
    expect(calls[0].output_config?.effort).toBe("low");
  });

  it("retries once without the fallback option when the API rejects it", async () => {
    const bad = new Anthropic.BadRequestError(400, {}, "unsupported", new Headers());
    const { run, calls } = scriptedRunner([bad, answer()]);
    const result = await analyzeWithClaude(input(), baseDeps(run));
    expect(calls).toHaveLength(2);
    expect(calls[1].fallbacks).toBeUndefined();
    expect(result.method).toBe("claude");
  });
});

describe("analyzeWithClaude: result", () => {
  it("assembles the analysis record", async () => {
    const { run } = scriptedRunner([answer({}, { model: "claude-opus-5-5" })]);
    const item = input();
    const result = await analyzeWithClaude(item, baseDeps(run));
    expect(result).toMatchObject({
      listingId: "realtor:99",
      fingerprint: "fp-from-search",
      model: "claude-opus-5-5",
      effort: "high",
      promptVersion: ANALYSIS_PROMPT_VERSION,
      analyzedAt: NOW.toISOString(),
      method: "claude",
    });
    expect(result.listing).toBe(item.item.listing);
    expect(result.photoUrls).toEqual(["https://p.example.com/1.jpg", "https://p.example.com/2.jpg"]);
    expect(result.photosFailed).toBe(0);
    expect(result.photoLargestEdgePx).toBe(1280);
  });

  it("records how many chosen photos failed to load and how large the largest one sent was", async () => {
    const { run } = scriptedRunner([answer()]);
    const result = await analyzeWithClaude(input(), baseDeps(run, loader(batchOf([photo(1, 640), photo(3, 480)], 3))));
    expect(result.photosFailed).toBe(1);
    expect(result.photoLargestEdgePx).toBe(640);
  });

  it("lists the photo URLs that were actually sent, not the listing's full list", async () => {
    const { run } = scriptedRunner([answer()]);
    // Photo 2 failed to load, so only 1 and 3 were sent.
    const result = await analyzeWithClaude(input(), baseDeps(run, loader(batchOf([photo(1), photo(3)], 3))));
    expect(result.photoUrls).toEqual(["https://p.example.com/1.jpg", "https://p.example.com/3.jpg"]);
  });

  it("normalizes the model's answer against the number of photos sent", async () => {
    const { run } = scriptedRunner([answer()]);
    const result = await analyzeWithClaude(input(), baseDeps(run));
    // Photo 9 does not exist when 2 photos were sent.
    expect(result.result.photoReview.rooms[0].photoRefs).toEqual([1, 2]);
    expect(result.result).toEqual(normalizeAnalysis(modelAnswer(), 2));
    expect(result.result.deal.rating).toBe("good");
  });

  it("records the model that actually served the request when a refusal fallback was used", async () => {
    const { run } = scriptedRunner([answer({}, { model: "claude-sonnet-5-5", usage: { input_tokens: 1_000_000, output_tokens: 0 } })]);
    const result = await analyzeWithClaude(input(), baseDeps(run));
    expect(result.model).toBe("claude-sonnet-5-5");
    // Priced as the model that served it (sonnet $2 per million input), not the one requested (opus-5-5 $4).
    expect(result.usage.estimatedCostUsd).toBe(2);
  });

  it("falls back to the requested model when the response names none", async () => {
    const { run } = scriptedRunner([answer({}, { model: "" })]);
    expect((await analyzeWithClaude(input(), baseDeps(run))).model).toBe("claude-opus-5-5");
  });

  it("reports token usage including cached input, and null cost for an unpriced model", async () => {
    const { run } = scriptedRunner([answer({}, { model: "claude-mystery-9", usage: { input_tokens: 100, cache_read_input_tokens: 50, cache_creation_input_tokens: 10, output_tokens: 20 } })]);
    const result = await analyzeWithClaude(input(), baseDeps(run));
    expect(result.usage).toEqual({ inputTokens: 160, outputTokens: 20, estimatedCostUsd: null });
  });

  it("works for a listing with no photos at all", async () => {
    const item = input();
    item.item.listing = makeListing({ id: "realtor:99", source: "realtor", photos: [], photoCount: 0 });
    const { run } = scriptedRunner([answer()]);
    const result = await analyzeWithClaude(item, baseDeps(run, loader(batchOf([]))));
    expect(result.photoUrls).toEqual([]);
    expect(result.photoLargestEdgePx).toBeNull();
    expect(result.result.photoReview).toMatchObject({ conditionScore: null, rooms: [], coverage: "none" });
  });

  it("works with no geo, area or safety input", async () => {
    const item = { ...input(), geo: null, area: null, safety: null };
    const { run, calls } = scriptedRunner([answer()]);
    await analyzeWithClaude(item, baseDeps(run));
    const text = (calls[0].messages[0].content as { text: string }[])[0].text;
    expect(text).toContain("not available");
    expect(text).not.toMatch(/\bnull\b|undefined|NaN/);
  });
});

describe("analyzeWithClaude: failures", () => {
  const fails = async (reply: Parameters<typeof scriptedRunner>[0][number]) => {
    const { run } = scriptedRunner([reply]);
    const error = await analyzeWithClaude(input(), baseDeps(run)).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  };

  it("maps a refusal to ai_refused", async () => {
    const error = await fails(makeMessage([], { stop_reason: "refusal", stop_details: { explanation: "cannot help" } }));
    expect(error.code).toBe("ai_refused");
    expect(error.message).toContain("cannot help");
  });

  it("maps max_tokens (a cut-off answer) to ai_error, not a JSON error", async () => {
    const error = await fails(textMessage('{"headline": "cut off', { stop_reason: "max_tokens" }));
    expect(error.code).toBe("ai_error");
    expect(error.message).toMatch(/ran out of room/);
  });

  it("maps unreadable JSON to ai_error", async () => {
    const error = await fails(textMessage("Sorry, here is some prose instead."));
    expect(error.code).toBe("ai_error");
    expect(error.message).toMatch(/unreadable/);
  });

  it("maps an empty response to ai_error", async () => {
    expect((await fails(makeMessage([]))).code).toBe("ai_error");
  });

  it("maps JSON that does not match the schema to ai_error", async () => {
    const { deal: _deal, ...missing } = modelAnswer();
    void _deal;
    const error = await fails(textMessage(JSON.stringify(missing)));
    expect(error.code).toBe("ai_error");
    expect(error.message).toMatch(/incomplete/);
    expect((await fails(textMessage(JSON.stringify({ ...modelAnswer(), confidence: "very" })))).code).toBe("ai_error");
    expect((await fails(textMessage(JSON.stringify({ ...modelAnswer(), scores: { location: "high", property: 1, unit: 1 } })))).code).toBe("ai_error");
  });

  it("maps JSON that is not an object to ai_error", async () => {
    expect((await fails(textMessage("null"))).code).toBe("ai_error");
    expect((await fails(textMessage("[]"))).code).toBe("ai_error");
  });

  it("maps an unusable fair value to ai_error", async () => {
    const error = await fails(answer({ deal: { ...modelAnswer().deal, fairValueLow: 0, fairValueHigh: 0 } }));
    expect(error.code).toBe("ai_error");
    expect(error.message).toMatch(/unusable/);
    expect((await fails(answer({ deal: { ...modelAnswer().deal, fairValueLow: -1, fairValueHigh: 100_000 } }))).code).toBe("ai_error");
  });

  it("maps an empty headline to ai_error", async () => {
    expect((await fails(answer({ headline: "  " }))).code).toBe("ai_error");
  });

  it("maps SDK errors to the API vocabulary", async () => {
    expect((await fails(new Anthropic.RateLimitError(429, {}, "slow", new Headers({ "retry-after": "9" })))).retryAfterSeconds).toBe(9);
    expect((await fails(new Anthropic.AuthenticationError(401, {}, "bad", new Headers()))).code).toBe("not_configured");
    expect((await fails(new Anthropic.APIConnectionTimeoutError())).code).toBe("ai_error");
    expect((await fails(new Anthropic.APIConnectionError({ message: "reset" }))).code).toBe("upstream_error");
    expect((await fails(new Error("socket hang up"))).code).toBe("ai_error");
  });

  it("maps a photo loader that throws, and does not call the model", async () => {
    const { run, calls } = scriptedRunner([answer()]);
    const error = await analyzeWithClaude(input(), { ...baseDeps(run), loadPhotos: vi.fn(async () => Promise.reject(new Error("disk full"))) }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("ai_error");
    expect(calls).toHaveLength(0);
  });

  it("refuses, before the model is called, when the listing has photos and every download failed", async () => {
    const beforeModelCall = vi.fn(async () => {});
    const { run, calls } = scriptedRunner([answer()]);
    const error = await analyzeWithClaude(input(), { ...baseDeps(run, loader(batchOf([], 3))), beforeModelCall }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("upstream_error");
    expect(error.message).toMatch(/None of this listing's photos could be downloaded \(3 tried\)/);
    expect(error.message).toMatch(/nothing was charged/);
    expect(error.message).toMatch(/MAX_PHOTOS_PER_LISTING=0/);
    expect(beforeModelCall).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it("goes ahead when only some of the photos failed", async () => {
    const { run, calls } = scriptedRunner([answer()]);
    const result = await analyzeWithClaude(input(), baseDeps(run, loader(batchOf([photo(2)], 3))));
    expect(calls).toHaveLength(1);
    expect(result.photoUrls).toEqual(["https://p.example.com/2.jpg"]);
  });

  it("never returns a partial analysis on failure", async () => {
    const { run } = scriptedRunner([textMessage("{}")]);
    await expect(analyzeWithClaude(input(), baseDeps(run))).rejects.toBeInstanceOf(ApiError);
  });
});

describe("analyzeWithClaude: beforeModelCall", () => {
  it("runs once, after the photos were loaded and before the model request", async () => {
    const order: string[] = [];
    const loadPhotos = vi.fn(async () => {
      order.push("photos");
      return batchOf([photo(1)]);
    });
    const beforeModelCall = vi.fn(async () => {
      order.push("hook");
    });
    const { run } = scriptedRunner([
      () => {
        order.push("model");
        return answer();
      },
    ]);
    await analyzeWithClaude(input(), { ...baseDeps(run, loadPhotos), beforeModelCall });
    expect(beforeModelCall).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["photos", "hook", "model"]);
  });

  it("is awaited: the model request does not start until it has finished", async () => {
    let finishHook!: () => void;
    const beforeModelCall = vi.fn(() => new Promise<void>((resolve) => (finishHook = resolve)));
    const { run, calls } = scriptedRunner([answer()]);
    const pending = analyzeWithClaude(input(), { ...baseDeps(run), beforeModelCall });
    await vi.waitFor(() => expect(beforeModelCall).toHaveBeenCalled());
    expect(calls).toHaveLength(0);
    finishHook();
    await pending;
    expect(calls).toHaveLength(1);
  });

  it("stops the request when it rejects, and that same error reaches the caller", async () => {
    const refusal = new ApiError("not_configured", "Today's limit has been reached.");
    const { run, calls } = scriptedRunner([answer()]);
    const error = await analyzeWithClaude(input(), {
      ...baseDeps(run),
      beforeModelCall: async () => {
        throw refusal;
      },
    }).catch((e) => e);
    expect(error).toBe(refusal);
    expect(calls).toHaveLength(0);
  });

  it("is not called when there is too little time left for the model", async () => {
    const beforeModelCall = vi.fn(async () => {});
    const { run, calls } = scriptedRunner([answer()]);
    const error = await analyzeWithClaude(input(), {
      ...baseDeps(run),
      deadlineAt: Date.now() + 30_000,
      beforeModelCall,
    }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("upstream_error");
    expect(error.message).toMatch(/took too long/);
    expect(beforeModelCall).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it("is not called when the photo loader fails", async () => {
    const beforeModelCall = vi.fn(async () => {});
    const { run } = scriptedRunner([answer()]);
    await analyzeWithClaude(input(), {
      ...baseDeps(run, vi.fn(async () => Promise.reject(new Error("disk full")))),
      beforeModelCall,
    }).catch(() => {});
    expect(beforeModelCall).not.toHaveBeenCalled();
  });
});

describe("analyzeWithClaude: photos that come with short-lived download links", () => {
  const ADDRESSES = [
    "/api/realtor-photo?l=0123456789abcdef&p=NOWTEST~1001&m=k1",
    "/api/realtor-photo?l=0123456789abcdef&p=NOWTEST~1001&m=k2",
    "/api/realtor-photo?l=0123456789abcdef&p=NOWTEST~1001&m=k3",
  ];
  const SOURCES = [
    "https://photos.example.test/large/1.jpg?sig=aaa",
    "https://photos.example.test/large/2.jpg?sig=bbb",
    "https://photos.example.test/large/3.jpg?sig=ccc",
  ];
  const sourced = (n: number, edge = 1280): PreparedPhoto => ({ ...photo(n, edge), url: SOURCES[n - 1] });

  function pickInput(overrides: Record<string, unknown> = {}): AnalysisInput {
    const item = input();
    item.item.listing = makeListing({
      id: "onehome:NOWTEST~1001",
      source: "onehome",
      photos: ADDRESSES,
      photoSources: SOURCES,
      photoCount: 3,
      ...overrides,
    });
    return item;
  }

  it("downloads from photoSources, not from the addresses", async () => {
    const { run } = scriptedRunner([answer()]);
    const loadPhotos = loader(batchOf([sourced(1), sourced(2), sourced(3)]));
    await analyzeWithClaude(pickInput(), baseDeps(run, loadPhotos));
    expect(loadPhotos).toHaveBeenCalledTimes(1);
    const [urls, options] = loadPhotos.mock.calls[0] as unknown as [string[], { listingId: string }];
    expect(urls).toEqual(SOURCES);
    expect(options.listingId).toBe("onehome:NOWTEST~1001");
  });

  it("records the addresses of the photos that were sent, in the order they were sent", async () => {
    const { run } = scriptedRunner([answer()]);
    // The second photo failed to download.
    const result = await analyzeWithClaude(pickInput(), baseDeps(run, loader(batchOf([sourced(1), sourced(3)], 3))));
    expect(result.photoUrls).toEqual([ADDRESSES[0], ADDRESSES[2]]);
    expect(result.photosFailed).toBe(1);
    expect(JSON.stringify(result)).not.toContain("sig=");
  });

  it("keeps a downloaded url that is not one of the sources as it is", async () => {
    const { run } = scriptedRunner([answer()]);
    const stray: PreparedPhoto = { ...photo(7), url: "https://photos.example.test/other.jpg" };
    const result = await analyzeWithClaude(pickInput(), baseDeps(run, loader(batchOf([sourced(2), stray], 2))));
    expect(result.photoUrls).toEqual([ADDRESSES[1], "https://photos.example.test/other.jpg"]);
  });

  it("stores a listing without photoSources, and leaves the one it was given untouched", async () => {
    const { run } = scriptedRunner([answer()]);
    const item = pickInput();
    const before = JSON.stringify(item.item.listing);
    const result = await analyzeWithClaude(item, baseDeps(run, loader(batchOf([sourced(1)], 1))));
    expect(result.listing).not.toHaveProperty("photoSources");
    expect(result.listing).toEqual({ ...item.item.listing, photoSources: undefined });
    expect(result.listing.photos).toEqual(ADDRESSES);
    expect(item.item.listing.photoSources).toEqual(SOURCES);
    expect(JSON.stringify(item.item.listing)).toBe(before);
  });

  it("passes the photo labels along with the sources", async () => {
    const { run } = scriptedRunner([answer()]);
    const loadPhotos = loader(batchOf([sourced(1)], 1));
    await analyzeWithClaude(pickInput({ photoLabels: ["kitchen", null, "bathroom"] }), baseDeps(run, loadPhotos));
    const [, options] = loadPhotos.mock.calls[0] as unknown as [string[], { labels?: (string | null)[] }];
    expect(options.labels).toEqual(["kitchen", null, "bathroom"]);
  });

  it.each([
    ["fewer", SOURCES.slice(0, 2)],
    ["more", [...SOURCES, "https://photos.example.test/large/4.jpg?sig=ddd"]],
    ["no", []],
  ])("ignores %s photoSources than photos: downloads the addresses and still stores no photoSources", async (_name, sources) => {
    const { run } = scriptedRunner([answer()]);
    const loadPhotos = loader(batchOf([{ ...photo(1), url: ADDRESSES[0] }], 1));
    const result = await analyzeWithClaude(pickInput({ photoSources: sources }), baseDeps(run, loadPhotos));
    expect((loadPhotos.mock.calls[0] as unknown as [string[]])[0]).toEqual(ADDRESSES);
    expect(result.photoUrls).toEqual([ADDRESSES[0]]);
    expect(result.listing).not.toHaveProperty("photoSources");
  });

  it("downloads from photos as before when there are no photoSources", async () => {
    const { run } = scriptedRunner([answer()]);
    const loadPhotos = loader(batchOf([photo(1)], 1));
    const item = input();
    const result = await analyzeWithClaude(item, baseDeps(run, loadPhotos));
    expect((loadPhotos.mock.calls[0] as unknown as [string[]])[0]).toEqual(item.item.listing.photos);
    expect(result.listing).toBe(item.item.listing);
  });

  it("does not show the download links to the model", async () => {
    const { run, calls } = scriptedRunner([answer()]);
    await analyzeWithClaude(pickInput(), baseDeps(run, loader(batchOf([sourced(1), sourced(2)]))));
    expect(JSON.stringify(calls[0].messages)).not.toContain("sig=");
  });
});
