import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BetaMessage, BetaStreamParams } from "../ai/client";
import { InterruptedAnswerError, RequestRejectedError } from "../ai/client";
import { ApiError } from "../api/server";
import { clearAppEnv, makeAreaRef, makeMessage, scriptedRunner, textMessage } from "../testing/factories";
import {
  buildAssessment,
  collectRankedSources,
  collectSources,
  describeJurisdiction,
  isResearchMemo,
  researchAreaSafety,
  SAFETY_PROMPT_VERSION,
  urlsInText,
  type ResearchMemo,
  type SafetyExtraction,
} from "./research";

const NOW = new Date("2026-03-10T12:00:00.000Z");
const area = makeAreaRef();

function extraction(overrides: Partial<SafetyExtraction> = {}): SafetyExtraction {
  return {
    figuresAreForThisJurisdiction: true,
    figuresAreModeledEstimates: false,
    violentCrimePer100k: 180,
    propertyCrimePer100k: 880,
    violentCrimeCount: null,
    propertyCrimeCount: null,
    population: 20_000,
    dataYear: 2024,
    summary: "  Reported crime is about half the national rate.  ",
    concerns: ["Some car break-ins"],
    positives: ["Low violent crime"],
    hotspots: [],
    confidence: "high",
    sourceNumbers: [],
    ...overrides,
  };
}

const src = (n: number) => ({ title: `Source ${n}`, url: `https://example.com/${n}` });

const searchResult = (url: string, title?: string) => ({ type: "web_search_result", url, title, encrypted_content: "x", page_age: null });
const searchToolResult = (...results: unknown[]) => ({ type: "web_search_tool_result", tool_use_id: "t1", content: results });
const fetchToolResult = (url: string, title?: string) => ({
  type: "web_fetch_tool_result",
  tool_use_id: "t2",
  content: { type: "web_fetch_result", url, content: { type: "document", title, source: { type: "text", data: "..." } }, retrieved_at: null },
});
const citedText = (text: string, ...urls: string[]) => ({
  type: "text",
  text,
  citations: urls.map((url) => ({ type: "web_search_result_location", url, title: `Cited ${url}`, cited_text: "x", encrypted_index: "i" })),
});
const toolUse = (id = "t1") => ({ type: "server_tool_use", id, name: "web_search", input: { query: "q" } });

beforeEach(() => {
  clearAppEnv();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------

describe("describeJurisdiction", () => {
  it("names the area, county and state, and the kind of government", () => {
    const text = describeJurisdiction(makeAreaRef({ name: "Concord Township", kind: "township", county: "Lake", state: "OH" }));
    expect(text).toContain("Concord Township, Lake, OH");
    expect(text).toMatch(/civil township/);
  });

  it("omits the county when unknown and adds a postal-city note for listing-sourced areas", () => {
    const text = describeJurisdiction(makeAreaRef({ county: null, source: "listing", kind: "postal_city" }));
    expect(text).not.toMatch(/null|undefined/);
    expect(text).toMatch(/postal city/i);
    expect(text).toMatch(/assumed/);
  });

  it("has no postal-city note for census areas", () => {
    expect(describeJurisdiction(makeAreaRef())).not.toMatch(/assumed/);
  });
});

// ---------------------------------------------------------------------------

describe("collectRankedSources / collectSources", () => {
  it("ranks cited pages, then fetched pages, then plain search hits", () => {
    const ranked = collectRankedSources([
      searchToolResult(searchResult("https://hit.example/a", "Hit A"), searchResult("https://both.example/b", "B")),
      fetchToolResult("https://fetched.example/f", "Fetched"),
      citedText("memo", "https://cited.example/c"),
    ]);
    expect(ranked.map((entry) => entry.source.url)).toEqual([
      "https://cited.example/c",
      "https://fetched.example/f",
      "https://hit.example/a",
      "https://both.example/b",
    ]);
    expect(ranked.map((entry) => entry.rank)).toEqual([0, 1, 2, 2]);
  });

  it("upgrades a search hit that was later fetched or cited, keeping one entry per URL", () => {
    const ranked = collectRankedSources([
      searchToolResult(searchResult("https://x.example/p", "P")),
      fetchToolResult("https://x.example/p", "P fetched"),
      citedText("memo", "https://x.example/p"),
    ]);
    expect(ranked).toHaveLength(1);
    expect(ranked[0].rank).toBe(0);
  });

  it("keeps first-seen order inside a rank", () => {
    const ranked = collectRankedSources([searchToolResult(searchResult("https://z.example/1"), searchResult("https://a.example/2"))]);
    expect(ranked.map((entry) => entry.source.url)).toEqual(["https://z.example/1", "https://a.example/2"]);
  });

  it("uses the page title, falling back to the host without www", () => {
    const [titled, untitled] = collectRankedSources([
      searchToolResult(searchResult("https://www.fbi.gov/a", "  FBI Data  "), searchResult("https://www.example.org/b", "   ")),
    ]).map((entry) => entry.source);
    expect(titled.title).toBe("FBI Data");
    expect(untitled.title).toBe("example.org");
  });

  it("replaces a host-only title when a later sighting has a real title", () => {
    const [entry] = collectRankedSources([
      searchToolResult(searchResult("https://www.example.org/b")),
      fetchToolResult("https://www.example.org/b", "Real title"),
    ]);
    expect(entry.source.title).toBe("Real title");
  });

  it("ignores non-http URLs and malformed entries", () => {
    const ranked = collectRankedSources([
      searchToolResult(
        searchResult("javascript:alert(1)", "bad"),
        searchResult("ftp://example.com/x", "ftp"),
        searchResult("not a url", "junk"),
        { type: "web_search_result", title: "no url" },
        null,
        "string",
      ),
      { type: "web_search_tool_result", tool_use_id: "t", content: { type: "web_search_tool_result_error", error_code: "unavailable" } },
    ]);
    expect(ranked).toEqual([]);
  });

  it("does not pick up URLs from the model's own text or tool inputs", () => {
    expect(
      collectRankedSources([
        { type: "text", text: "See https://typed.example/page" },
        { type: "server_tool_use", id: "1", name: "web_fetch", input: { url: "https://typed.example/input" } },
      ]),
    ).toEqual([]);
  });

  it("collectSources drops plain search hits when any page was cited or fetched", () => {
    const message = makeMessage([searchToolResult(searchResult("https://hit.example/a")), fetchToolResult("https://f.example/f", "F")]);
    expect(collectSources([message]).map((s) => s.url)).toEqual(["https://f.example/f"]);
  });

  it("collectSources keeps search hits when nothing was opened or cited", () => {
    const message = makeMessage([searchToolResult(searchResult("https://hit.example/a"), searchResult("https://hit.example/b"))]);
    expect(collectSources([message]).map((s) => s.url)).toEqual(["https://hit.example/a", "https://hit.example/b"]);
  });

  it("collectSources reads every message and caps the list at 20", () => {
    const hits = Array.from({ length: 30 }, (_, i) => searchResult(`https://h.example/${i}`));
    const out = collectSources([makeMessage([searchToolResult(...hits.slice(0, 15))]), makeMessage([searchToolResult(...hits.slice(15))])]);
    expect(out).toHaveLength(20);
    expect(out[0].url).toBe("https://h.example/0");
  });
});

describe("urlsInText", () => {
  it("finds URLs, strips trailing punctuation and de-duplicates", () => {
    const urls = urlsInText("See https://a.example/x, and (https://b.example/y). Again https://a.example/x.");
    expect(urls.map((u) => u.url)).toEqual(["https://a.example/x", "https://b.example/y"]);
    expect(urls[0].title).toBe("a.example");
  });

  it("returns nothing when there are no URLs", () => {
    expect(urlsInText("no links here")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe("buildAssessment", () => {
  const meta = { model: "claude-test", assessedAt: NOW.toISOString() };
  const national2024 = { violent: 359, property: 1760 };

  it("scores specific figures and fills in the record", () => {
    const result = buildAssessment(area, extraction({ violentCrimePer100k: national2024.violent, propertyCrimePer100k: national2024.property }), [src(1)], meta);
    expect(result).toMatchObject({
      areaKey: area.key,
      area,
      score: 50,
      grade: "C",
      violentVsNational: 1,
      propertyVsNational: 1,
      dataYear: 2024,
      method: "ai_web_research",
      model: "claude-test",
      assessedAt: NOW.toISOString(),
      confidence: "high",
      summary: "Reported crime is about half the national rate.",
    });
    expect(result.sources).toEqual([src(1)]);
    expect("sig" in result).toBe(false);
  });

  it("gives score null and no rates when the figures are not for this jurisdiction", () => {
    const result = buildAssessment(area, extraction({ figuresAreForThisJurisdiction: false }), [src(1)], meta);
    expect(result).toMatchObject({
      score: null,
      grade: null,
      violentCrimePer100k: null,
      propertyCrimePer100k: null,
      violentVsNational: null,
      propertyVsNational: null,
      dataYear: null,
      confidence: "low",
    });
    expect(result.concerns[0]).toMatch(/could not be scored/);
    // The model's own concerns stay, after the notice.
    expect(result.concerns).toContain("Some car break-ins");
  });

  it("gives score null when no figures are given at all", () => {
    const result = buildAssessment(area, extraction({ violentCrimePer100k: null, propertyCrimePer100k: null }), [], meta);
    expect(result.score).toBeNull();
    expect(result.confidence).toBe("low");
    expect(result.dataYear).toBeNull();
  });

  it("recalculates a rate that disagrees with its count and population, and says so", () => {
    // 90 offenses in 10,000 residents is 900 per 100k, but the model wrote 9 (a per-1,000 figure).
    const result = buildAssessment(
      area,
      extraction({ violentCrimePer100k: 9, violentCrimeCount: 90, population: 10_000, propertyCrimePer100k: null }),
      [],
      meta,
    );
    expect(result.violentCrimePer100k).toBe(900);
    expect(result.concerns.some((c) => /recalculated/.test(c))).toBe(true);
    expect(result.violentVsNational).toBe(Math.round((900 / 359) * 100) / 100);
  });

  it("does not flag a rate that agrees with its count", () => {
    const result = buildAssessment(area, extraction({ violentCrimePer100k: 500, violentCrimeCount: 50, population: 10_000 }), [], meta);
    expect(result.violentCrimePer100k).toBe(500);
    expect(result.concerns.some((c) => /recalculated/.test(c))).toBe(false);
  });

  it("derives a missing rate from count and population without flagging it", () => {
    const result = buildAssessment(area, extraction({ violentCrimePer100k: null, violentCrimeCount: 50, population: 10_000 }), [], meta);
    expect(result.violentCrimePer100k).toBe(500);
    expect(result.concerns.some((c) => /recalculated/.test(c))).toBe(false);
  });

  it("forces low confidence for modeled estimates", () => {
    const result = buildAssessment(area, extraction({ figuresAreModeledEstimates: true, confidence: "high" }), [], meta);
    expect(result.score).not.toBeNull();
    expect(result.confidence).toBe("low");
  });

  it("does not score an area on property crime alone, and says why", () => {
    const result = buildAssessment(area, extraction({ violentCrimePer100k: null, confidence: "high" }), [], meta);
    expect(result.score).toBeNull();
    expect(result.grade).toBeNull();
    expect(result.violentCrimePer100k).toBeNull();
    expect(result.violentVsNational).toBeNull();
    // What was found is still shown.
    expect(result.propertyCrimePer100k).toBe(880);
    expect(result.propertyVsNational).toBe(0.5);
    expect(result.dataYear).toBe(2024);
    expect(result.confidence).toBe("low");
    expect(result.concerns[0]).toMatch(/Only property-crime figures/);
  });

  it("does not use a bare rate that is too low to be per 100,000 (probably a per-1,000 figure)", () => {
    // 3.6 and 17.6 are the US averages per 1,000 residents; read as per 100,000 they would score this area near 100.
    const result = buildAssessment(area, extraction({ violentCrimePer100k: 3.6, propertyCrimePer100k: 17.6 }), [], meta);
    expect(result.score).toBeNull();
    expect(result.violentCrimePer100k).toBeNull();
    expect(result.propertyCrimePer100k).toBeNull();
    expect(result.dataYear).toBeNull();
    expect(result.confidence).toBe("low");
    expect(result.concerns.some((c) => /too low to be a per-100,000 figure/.test(c))).toBe(true);
    expect(result.concerns[0]).toMatch(/could not be scored/);
  });

  it("drops only the suspect rate: a normal violent rate still scores next to a too-low property rate", () => {
    const result = buildAssessment(area, extraction({ violentCrimePer100k: 180, propertyCrimePer100k: 17.6 }), [], meta);
    expect(result.score).not.toBeNull();
    expect(result.violentCrimePer100k).toBe(180);
    expect(result.propertyCrimePer100k).toBeNull();
    expect(result.concerns.some((c) => /too low to be a per-100,000 figure/.test(c))).toBe(true);
  });

  it("trusts a very low rate that comes with its offense count and population", () => {
    // One violent offense among 20,000 residents: 5 per 100,000, and genuinely so.
    const result = buildAssessment(area, extraction({ violentCrimePer100k: 5, violentCrimeCount: 1, population: 20_000 }), [], meta);
    expect(result.violentCrimePer100k).toBe(5);
    expect(result.score).not.toBeNull();
    expect(result.concerns.some((c) => /too low to be a per-100,000 figure/.test(c))).toBe(false);
  });

  it("warns when the source links could not be matched to pages that were actually read", () => {
    const unverified = buildAssessment(area, extraction(), [src(1)], { ...meta, sourcesUnverified: true });
    expect(unverified.concerns.some((c) => /source links .* could not be matched/.test(c))).toBe(true);
    // Nothing to warn about when the links came from the retrieved pages, or when there are none.
    expect(buildAssessment(area, extraction(), [src(1)], meta).concerns.some((c) => /source links/.test(c))).toBe(false);
    expect(buildAssessment(area, extraction(), [], { ...meta, sourcesUnverified: true }).concerns.some((c) => /source links/.test(c))).toBe(false);
  });

  it("caps confidence for small populations", () => {
    expect(buildAssessment(area, extraction({ population: 3_000, confidence: "high" }), [], meta).confidence).toBe("medium");
    expect(buildAssessment(area, extraction({ population: 600, confidence: "high" }), [], meta).confidence).toBe("low");
    expect(buildAssessment(area, extraction({ population: 600, confidence: "medium" }), [], meta).confidence).toBe("low");
    expect(buildAssessment(area, extraction({ population: 50_000, confidence: "high" }), [], meta).confidence).toBe("high");
  });

  it("treats rates outside plausible bounds as missing", () => {
    const result = buildAssessment(area, extraction({ violentCrimePer100k: 400_000, propertyCrimePer100k: 1_760 }), [], meta);
    expect(result.violentCrimePer100k).toBeNull();
    expect(result.violentVsNational).toBeNull();
    expect(result.confidence).toBe("low");
  });

  it("lists the sources the model picked first, in its order, then the rest", () => {
    const sources = [src(1), src(2), src(3), src(4)];
    const result = buildAssessment(area, extraction({ sourceNumbers: [3, 2] }), sources, meta);
    expect(result.sources.map((s) => s.url)).toEqual([
      "https://example.com/3",
      "https://example.com/2",
      "https://example.com/1",
      "https://example.com/4",
    ]);
  });

  it("ignores out-of-range, zero, negative and repeated picks", () => {
    const sources = [src(1), src(2)];
    const result = buildAssessment(area, extraction({ sourceNumbers: [0, -1, 9, 2, 2] }), sources, meta);
    expect(result.sources.map((s) => s.url)).toEqual(["https://example.com/2", "https://example.com/1"]);
  });

  it("never returns more than 6 sources", () => {
    const sources = Array.from({ length: 12 }, (_, i) => src(i + 1));
    const result = buildAssessment(area, extraction({ sourceNumbers: [12, 11] }), sources, meta);
    expect(result.sources).toHaveLength(6);
    expect(result.sources[0].url).toBe("https://example.com/12");
  });

  it("trims, drops empty items and caps the bullet lists at 6", () => {
    const result = buildAssessment(
      area,
      extraction({
        concerns: ["  a  ", "", "   ", "b", "c", "d", "e", "f", "g", "h"],
        positives: Array.from({ length: 9 }, (_, i) => `p${i}`),
        hotspots: ["  North end ", ""],
      }),
      [],
      meta,
    );
    expect(result.concerns.slice(0, 2)).toEqual(["a", "b"]);
    expect(result.concerns).toHaveLength(6);
    expect(result.positives).toHaveLength(6);
    expect(result.hotspots).toEqual(["North end"]);
  });

  it("rounds a fractional population and data year", () => {
    const result = buildAssessment(area, extraction({ population: 20_000.4, dataYear: 2023.6 }), [], meta);
    expect(result.dataYear).toBe(2024);
  });

  it("never contains null, undefined or NaN text", () => {
    const text = JSON.stringify(buildAssessment(area, extraction({ figuresAreForThisJurisdiction: false }), [], meta));
    expect(text).not.toMatch(/undefined|NaN/);
  });
});

// ---------------------------------------------------------------------------

describe("researchAreaSafety", () => {
  const memoText = "Jurisdiction: Painesville. Figures: violent 180 per 100k. Sources: https://typed.example/memo-only";
  const extractionJson = (overrides: Partial<SafetyExtraction> = {}) => textMessage(JSON.stringify(extraction(overrides)));
  const deps = (run: ReturnType<typeof scriptedRunner>["run"]) => ({ run, now: () => NOW, model: "claude-test", effort: "low" as const });

  function userText(body: BetaStreamParams): string {
    const message = body.messages[0];
    return typeof message.content === "string" ? message.content : JSON.stringify(message.content);
  }

  it("sends the research question, then an extraction call with the memo and numbered sources", async () => {
    const research = makeMessage(
      [
        { type: "text", text: "Searching now." },
        toolUse(),
        searchToolResult(searchResult("https://hit.example/h", "Hit")),
        fetchToolResult("https://fbi.example/cde", "FBI CDE"),
        citedText(memoText, "https://cited.example/c"),
      ],
      { model: "claude-served", usage: { input_tokens: 1000, output_tokens: 300, server_tool_use: { web_search_requests: 2 } } },
    );
    const { run, calls } = scriptedRunner([research, extractionJson({ sourceNumbers: [2] })]);
    const result = await researchAreaSafety(area, deps(run));

    expect(calls).toHaveLength(2);
    const [first, second] = calls;
    // Research call
    expect(first.model).toBe("claude-test");
    expect(first.output_config?.effort).toBe("low");
    expect(first.messages).toHaveLength(1);
    expect(first.messages[0].role).toBe("user");
    expect(userText(first)).toContain("Painesville (city)");
    expect(userText(first)).toContain("Today's date: 2026-03-10");
    expect((first.tools as { name: string }[] | undefined)?.map((t) => t.name)).toEqual(["web_search", "web_fetch"]);
    expect(first.fallbacks).toBe("default");
    expect(first.betas?.length).toBeGreaterThan(0);
    // Extraction call: schema-constrained, no tools, memo and sources inline.
    expect(second.tools).toBeUndefined();
    expect(second.output_config?.format).toMatchObject({ type: "json_schema" });
    const prompt = userText(second);
    expect(prompt).toContain("<memo>");
    expect(prompt).toContain(memoText);
    expect(prompt).not.toContain("Searching now.");
    expect(prompt).toContain("1. Cited https://cited.example/c - https://cited.example/c");
    expect(prompt).toContain("2. FBI CDE - https://fbi.example/cde");
    expect(prompt).not.toContain("hit.example");

    expect(result.method).toBe("ai_web_research");
    expect(result.model).toBe("claude-served");
    expect(result.assessedAt).toBe(NOW.toISOString());
    // The model's pick (#2) is listed first.
    expect(result.sources.map((s) => s.url)).toEqual(["https://fbi.example/cde", "https://cited.example/c"]);
    expect(result.score).not.toBeNull();
  });

  it("gives the extraction step the closing text of the turn, not remarks between tool calls", async () => {
    const research = makeMessage([
      { type: "text", text: "I will start by searching the FBI site." },
      toolUse("a"),
      searchToolResult(searchResult("https://x.example/1")),
      { type: "text", text: "That did not help, trying another query." },
      toolUse("b"),
      searchToolResult(searchResult("https://x.example/2")),
      { type: "text", text: "FINAL MEMO part one. " },
      { type: "text", text: "FINAL MEMO part two." },
    ]);
    const { run, calls } = scriptedRunner([research, extractionJson()]);
    await researchAreaSafety(area, deps(run));
    const prompt = userText(calls[1]);
    expect(prompt).toContain("FINAL MEMO part one. FINAL MEMO part two.");
    expect(prompt).not.toContain("I will start");
    expect(prompt).not.toContain("trying another query");
  });

  it("falls back to all the text written when the turn ends on a tool block", async () => {
    const research = makeMessage([{ type: "text", text: "Only note I wrote." }, toolUse(), searchToolResult(searchResult("https://x.example/1"))]);
    const { run, calls } = scriptedRunner([research, extractionJson()]);
    await researchAreaSafety(area, deps(run));
    expect(userText(calls[1])).toContain("Only note I wrote.");
  });

  describe("pause_turn", () => {
    const partOne = [{ type: "text", text: "part one" }, toolUse("1"), searchToolResult(searchResult("https://p.example/1"))];
    const partTwo = [{ type: "text", text: "part two" }, toolUse("2"), searchToolResult(searchResult("https://p.example/2"))];
    const pause = (content: unknown[]) => makeMessage(content, { stop_reason: "pause_turn" });

    it("resumes with the question plus ONE assistant message holding everything produced so far", async () => {
      const finish = makeMessage([{ type: "text", text: "the closing memo" }]);
      const { run, calls } = scriptedRunner([pause(partOne), pause(partTwo), finish, extractionJson()]);
      const result = await researchAreaSafety(area, deps(run));

      expect(calls).toHaveLength(4);
      expect(calls[0].messages).toHaveLength(1);
      // First resume: the question and the first part.
      expect(calls[1].messages).toHaveLength(2);
      expect(calls[1].messages[0]).toEqual(calls[0].messages[0]);
      expect(calls[1].messages[1]).toEqual({ role: "assistant", content: partOne });
      // Second resume: the same question and ONE assistant message with both parts, in order.
      expect(calls[2].messages).toHaveLength(2);
      expect(calls[2].messages[0]).toEqual(calls[0].messages[0]);
      expect(calls[2].messages[1]).toEqual({ role: "assistant", content: [...partOne, ...partTwo] });
      // Same tools and system on each resume.
      expect(calls[2].tools).toEqual(calls[0].tools);
      expect(calls[2].system).toEqual(calls[0].system);
      // The memo is the closing text only, and both pauses' pages are available as sources.
      expect(userText(calls[3])).toContain("the closing memo");
      expect(userText(calls[3])).not.toContain("part one");
      expect(result.sources.map((s) => s.url)).toEqual(["https://p.example/1", "https://p.example/2"]);
    });

    it("names the server-side tool container when it resumes, so the turn does not start over in an empty one", async () => {
      const container = (id: string) => ({ container: { id, expires_at: "2026-03-10T13:00:00Z" } });
      const first = makeMessage(partOne, { stop_reason: "pause_turn", ...container("container_1") });
      const second = makeMessage(partTwo, { stop_reason: "pause_turn", ...container("container_2") });
      const { run, calls } = scriptedRunner([first, second, makeMessage([{ type: "text", text: "memo" }]), extractionJson()]);
      await researchAreaSafety(area, deps(run));
      expect("container" in calls[0]).toBe(false);
      expect(calls[1].container).toBe("container_1");
      // The most recent id is used.
      expect(calls[2].container).toBe("container_2");
      // The follow-up extraction call uses no tools and names no container.
      expect("container" in calls[3]).toBe(false);
    });

    it("keeps the last known container when a later response does not repeat it", async () => {
      const first = makeMessage(partOne, { stop_reason: "pause_turn", container: { id: "container_1", expires_at: "2026-03-10T13:00:00Z" } });
      const second = makeMessage(partTwo, { stop_reason: "pause_turn", container: null });
      const { run, calls } = scriptedRunner([first, second, makeMessage([{ type: "text", text: "memo" }]), extractionJson()]);
      await researchAreaSafety(area, deps(run));
      expect(calls[2].container).toBe("container_1");
    });

    it("allows at most 3 resumes, then fails with ai_error (the rounds were paid for, so the browser must not repeat them)", async () => {
      const { run, calls } = scriptedRunner([pause(partOne), pause(partTwo), pause(partOne), pause(partTwo), extractionJson()]);
      const error = await researchAreaSafety(area, deps(run)).catch((e) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect(error.code).toBe("ai_error");
      // One request plus three resumes; the fifth scripted reply was never requested.
      expect(calls).toHaveLength(4);
    });

    it("accepts a turn that finishes on the third resume", async () => {
      const { run, calls } = scriptedRunner([pause(partOne), pause(partTwo), pause(partOne), makeMessage([{ type: "text", text: "memo" }]), extractionJson()]);
      const result = await researchAreaSafety(area, deps(run));
      expect(calls).toHaveLength(5);
      expect(result.method).toBe("ai_web_research");
    });

    it("adds up usage from every response for the cost log", async () => {
      const usage = { input_tokens: 10, output_tokens: 5, server_tool_use: { web_search_requests: 1 } };
      const { run } = scriptedRunner([
        makeMessage(partOne, { stop_reason: "pause_turn", usage }),
        makeMessage([{ type: "text", text: "memo" }], { usage }),
        extractionJson(),
      ]);
      await researchAreaSafety(area, deps(run));
      const info = vi.mocked(console.info).mock.calls.map((c) => String(c[0])).join("\n");
      expect(info).toMatch(/2 searches/);
    });
  });

  describe("sources", () => {
    it("uses URLs typed in the memo only when no tool result exists", async () => {
      const { run, calls } = scriptedRunner([textMessage(memoText), extractionJson()]);
      await researchAreaSafety(area, deps(run));
      expect(userText(calls[1])).toContain("1. typed.example - https://typed.example/memo-only");
    });

    it("never offers URLs the model merely typed when tool results exist", async () => {
      const research = makeMessage([toolUse(), searchToolResult(searchResult("https://real.example/r", "Real")), { type: "text", text: memoText }]);
      const { run, calls } = scriptedRunner([research, extractionJson()]);
      const result = await researchAreaSafety(area, deps(run));
      expect(userText(calls[1])).toContain("1. Real - https://real.example/r");
      expect(userText(calls[1])).not.toContain("typed.example/memo-only</sources>");
      expect(userText(calls[1]).split("<sources>")[1]).not.toContain("typed.example");
      expect(result.sources.map((s) => s.url)).toEqual(["https://real.example/r"]);
    });

    it("says so when there are no sources at all", async () => {
      const { run, calls } = scriptedRunner([textMessage("Memo without links."), extractionJson()]);
      const result = await researchAreaSafety(area, deps(run));
      expect(userText(calls[1])).toContain("(no sources recorded)");
      expect(result.sources).toEqual([]);
    });

    it("ranks cited and fetched pages ahead of search hits in the numbered list", async () => {
      const research = makeMessage([
        toolUse(),
        searchToolResult(searchResult("https://hit.example/1"), searchResult("https://hit.example/2")),
        fetchToolResult("https://opened.example/3", "Opened"),
        { type: "text", text: "memo" },
      ]);
      const { run, calls } = scriptedRunner([research, extractionJson()]);
      await researchAreaSafety(area, deps(run));
      const list = userText(calls[1]).split("<sources>")[1];
      expect(list).toContain("1. Opened - https://opened.example/3");
    });
  });

  describe("failures", () => {
    const rejects = async (script: Parameters<typeof scriptedRunner>[0]) => {
      const { run, calls } = scriptedRunner(script);
      const error = await researchAreaSafety(area, deps(run)).catch((e) => e);
      expect(error).toBeInstanceOf(ApiError);
      return { error: error as ApiError, calls };
    };

    it("maps unreadable extraction JSON to ai_error", async () => {
      const { error } = await rejects([textMessage("memo"), textMessage("this is not json")]);
      expect(error.code).toBe("ai_error");
      expect(error.message).toMatch(/unreadable/);
    });

    it("maps incomplete extraction JSON to ai_error", async () => {
      const { summary: _omit, ...partial } = extraction();
      void _omit;
      const { error } = await rejects([textMessage("memo"), textMessage(JSON.stringify(partial))]);
      expect(error.code).toBe("ai_error");
      expect(error.message).toMatch(/incomplete/);
    });

    it("rejects extraction JSON of the wrong shape (strings for numbers)", async () => {
      const { error } = await rejects([textMessage("memo"), textMessage(JSON.stringify({ ...extraction(), dataYear: "2024" }))]);
      expect(error.code).toBe("ai_error");
    });

    it("maps a refusal during research to ai_refused and stops", async () => {
      const { error, calls } = await rejects([makeMessage([], { stop_reason: "refusal", stop_details: { explanation: "policy" } })]);
      expect(error.code).toBe("ai_refused");
      expect(calls).toHaveLength(1);
    });

    it("maps a refusal during extraction to ai_refused", async () => {
      const { error } = await rejects([textMessage("memo"), makeMessage([], { stop_reason: "refusal" })]);
      expect(error.code).toBe("ai_refused");
    });

    it("maps max_tokens during research to ai_error", async () => {
      const { error } = await rejects([makeMessage([{ type: "text", text: "cut off" }], { stop_reason: "max_tokens" })]);
      expect(error.code).toBe("ai_error");
    });

    it("maps max_tokens during extraction to ai_error, not a JSON parse error", async () => {
      const { error } = await rejects([textMessage("memo"), textMessage('{"summary": "cut', { stop_reason: "max_tokens" })]);
      expect(error.code).toBe("ai_error");
      expect(error.message).toMatch(/ran out of room/);
    });

    it("maps an empty memo to ai_error without calling extraction", async () => {
      const { error, calls } = await rejects([makeMessage([])]);
      expect(error.code).toBe("ai_error");
      expect(calls).toHaveLength(1);
    });

    it("maps SDK errors from the runner (rate limit, bad key)", async () => {
      const limited = await rejects([new Anthropic.RateLimitError(429, {}, "slow", new Headers({ "retry-after": "5" }))]);
      expect(limited.error.code).toBe("rate_limited");
      expect(limited.error.retryAfterSeconds).toBe(5);
      const auth = await rejects([new Anthropic.AuthenticationError(401, {}, "bad", new Headers())]);
      expect(auth.error.code).toBe("not_configured");
    });

    it("retries a rejected fallback option once, without it", async () => {
      const bad = new Anthropic.BadRequestError(400, {}, "unsupported option", new Headers());
      const { run, calls } = scriptedRunner([bad, textMessage("memo"), extractionJson()]);
      const result = await researchAreaSafety(area, deps(run));
      expect(calls).toHaveLength(3);
      expect(calls[0].fallbacks).toBe("default");
      expect(calls[1].fallbacks).toBeUndefined();
      expect(result.method).toBe("ai_web_research");
    });
  });

  describe("saving and reusing the findings", () => {
    const memo = (overrides: Partial<ResearchMemo> = {}): ResearchMemo => ({
      areaKey: area.key,
      promptVersion: SAFETY_PROMPT_VERSION,
      memo: "SAVED MEMO: violent 150 per 100k",
      sources: [src(1), src(2)],
      sourcesUnverified: false,
      model: "claude-saved",
      usage: { inputTokens: 900, outputTokens: 400, webSearches: 3 },
      researchedAt: "2026-03-09T08:00:00.000Z",
      ...overrides,
    });

    it("hands the findings to saveMemo once, after the research call and before the extraction call", async () => {
      const research = makeMessage(
        [fetchToolResult("https://fbi.example/cde", "FBI CDE"), citedText(memoText, "https://cited.example/c")],
        { model: "claude-served", usage: { input_tokens: 1000, output_tokens: 300, server_tool_use: { web_search_requests: 2 } } },
      );
      const { run, calls } = scriptedRunner([research, extractionJson()]);
      let callsWhenSaved = -1;
      const saveMemo = vi.fn(async () => {
        callsWhenSaved = calls.length;
        return true;
      });
      await researchAreaSafety(area, { ...deps(run), saveMemo });

      expect(saveMemo).toHaveBeenCalledTimes(1);
      expect(callsWhenSaved).toBe(1);
      expect(saveMemo).toHaveBeenCalledWith({
        areaKey: area.key,
        promptVersion: SAFETY_PROMPT_VERSION,
        memo: memoText,
        sources: [
          { url: "https://cited.example/c", title: "Cited https://cited.example/c" },
          { url: "https://fbi.example/cde", title: "FBI CDE" },
        ],
        sourcesUnverified: false,
        model: "claude-served",
        usage: { inputTokens: 1000, outputTokens: 300, webSearches: 2 },
        researchedAt: NOW.toISOString(),
      });
    });

    it("marks links read out of the memo text as unverified in the saved findings", async () => {
      const { run } = scriptedRunner([textMessage(memoText), extractionJson()]);
      const saveMemo = vi.fn(async () => true);
      await researchAreaSafety(area, { ...deps(run), saveMemo });
      expect(saveMemo.mock.calls[0]).toEqual([
        expect.objectContaining({ sourcesUnverified: true, sources: [{ url: "https://typed.example/memo-only", title: "typed.example" }] }),
      ]);
    });

    it("skips the research call when findings were saved, and builds the assessment from them", async () => {
      const { run, calls } = scriptedRunner([extractionJson({ sourceNumbers: [2] })]);
      const saveMemo = vi.fn(async () => true);
      const result = await researchAreaSafety(area, { ...deps(run), savedMemo: memo(), saveMemo });

      expect(calls).toHaveLength(1);
      expect(calls[0].tools).toBeUndefined();
      expect(calls[0].output_config?.format).toMatchObject({ type: "json_schema" });
      const prompt = userText(calls[0]);
      expect(prompt).toContain("SAVED MEMO: violent 150 per 100k");
      expect(prompt).toContain("1. Source 1 - https://example.com/1");
      expect(prompt).toContain("2. Source 2 - https://example.com/2");
      expect(saveMemo).not.toHaveBeenCalled();

      expect(result.method).toBe("ai_web_research");
      expect(result.model).toBe("claude-saved");
      expect(result.sources.map((source) => source.url)).toEqual(["https://example.com/2", "https://example.com/1"]);
    });

    describe("trouble on the extraction call", () => {
      const sleeps = () => {
        const waits: number[] = [];
        const sleep = vi.fn(async (ms: number) => {
          waits.push(ms);
        });
        return { sleep, waits };
      };
      const troubles: [string, () => Error][] = [
        ["rate limiting", () => new Anthropic.RateLimitError(429, {}, "slow down", new Headers())],
        ["a dropped connection", () => new Anthropic.APIConnectionError({ message: "down" })],
        ["a provider server error", () => new Anthropic.InternalServerError(503, {}, "x", new Headers())],
        ["overload", () => new Anthropic.OverloadedError(529, {}, "busy", new Headers())],
      ];

      it.each(troubles)("is retried in the same request after %s, waiting between attempts", async (_name, make) => {
        const { run, calls } = scriptedRunner([textMessage("memo"), make(), make(), extractionJson()]);
        const { sleep, waits } = sleeps();
        const result = await researchAreaSafety(area, { ...deps(run), sleep });
        expect(calls).toHaveLength(4);
        expect(sleep).toHaveBeenCalledTimes(2);
        for (const wait of waits) {
          expect(wait).toBeGreaterThan(0);
          expect(wait).toBeLessThanOrEqual(20_000);
        }
        expect(result.method).toBe("ai_web_research");
      });

      it("waits as long as the provider asks, up to 20 seconds", async () => {
        const slow = (seconds: string) => new Anthropic.RateLimitError(429, {}, "slow", new Headers({ "retry-after": seconds }));
        const { run } = scriptedRunner([textMessage("memo"), slow("3"), slow("100"), extractionJson()]);
        const { sleep, waits } = sleeps();
        await researchAreaSafety(area, { ...deps(run), sleep });
        expect(waits).toEqual([3_000, 20_000]);
      });

      it("keeps the passing code when the trouble persists and the findings were saved with saveMemo", async () => {
        const cases: [() => Error, string][] = [
          [() => new Anthropic.RateLimitError(429, {}, "slow", new Headers()), "rate_limited"],
          [() => new Anthropic.OverloadedError(529, {}, "busy", new Headers()), "rate_limited"],
          [() => new Anthropic.APIConnectionError({ message: "down" }), "upstream_error"],
          [() => new Anthropic.InternalServerError(503, {}, "x", new Headers()), "upstream_error"],
        ];
        for (const [make, code] of cases) {
          const { run, calls } = scriptedRunner([textMessage("memo"), make(), make(), make()]);
          const { sleep } = sleeps();
          const error = await researchAreaSafety(area, { ...deps(run), sleep, saveMemo: async () => true }).catch((e) => e);
          expect(error).toBeInstanceOf(ApiError);
          expect(error.code).toBe(code);
          expect(calls).toHaveLength(4);
          expect(sleep).toHaveBeenCalledTimes(2);
        }
      });

      it("keeps the passing code when the findings were given as savedMemo", async () => {
        const make = () => new Anthropic.InternalServerError(503, {}, "x", new Headers());
        const { run, calls } = scriptedRunner([make(), make(), make()]);
        const error = await researchAreaSafety(area, { ...deps(run), sleep: sleeps().sleep, savedMemo: memo() }).catch((e) => e);
        expect(error.code).toBe("upstream_error");
        expect(calls).toHaveLength(3);
      });

      it("becomes ai_error, saying the research was paid for and not repeated, when the findings were not saved", async () => {
        const make = () => new Anthropic.RateLimitError(429, {}, "slow", new Headers());
        const variants: [string, Partial<Parameters<typeof researchAreaSafety>[1]>][] = [
          ["no saveMemo", {}],
          ["saveMemo resolving false", { saveMemo: async () => false }],
          ["saveMemo rejecting", { saveMemo: async () => Promise.reject(new Error("store down")) }],
        ];
        for (const [, extra] of variants) {
          const { run } = scriptedRunner([textMessage("memo"), make(), make(), make()]);
          const error = await researchAreaSafety(area, { ...deps(run), sleep: sleeps().sleep, ...extra }).catch((e) => e);
          expect(error).toBeInstanceOf(ApiError);
          expect(error.code).toBe("ai_error");
          expect(error.message).toMatch(/already under way/);
          expect(error.message).toMatch(/charged/);
          expect(error.message).toMatch(/not repeated automatically/);
        }
      });

      it("does not retry when waiting would leave too little time for another attempt", async () => {
        const make = () => new Anthropic.RateLimitError(429, {}, "slow", new Headers({ "retry-after": "5" }));
        const { run, calls } = scriptedRunner([make(), extractionJson()]);
        const { sleep } = sleeps();
        const error = await researchAreaSafety(area, {
          ...deps(run),
          sleep,
          savedMemo: memo(),
          deadlineAt: Date.now() + 12_000,
        }).catch((e) => e);
        expect(error.code).toBe("rate_limited");
        expect(calls).toHaveLength(1);
        expect(sleep).not.toHaveBeenCalled();
      });

      it("does not retry a timeout of the extraction call in the same request", async () => {
        const { run, calls } = scriptedRunner([textMessage("memo"), new Anthropic.APIConnectionTimeoutError(), extractionJson()]);
        const { sleep } = sleeps();
        await researchAreaSafety(area, { ...deps(run), sleep, saveMemo: async () => true }).catch((e) => e);
        expect(calls).toHaveLength(2);
        expect(sleep).not.toHaveBeenCalled();
      });

      it("reports a timeout as passing trouble when the findings are saved: a new attempt repeats only the last step", async () => {
        for (const extra of [{ saveMemo: async () => true }, { savedMemo: memo() }]) {
          const replies = "savedMemo" in extra ? [] : [textMessage("memo")];
          const { run } = scriptedRunner([...replies, new Anthropic.APIConnectionTimeoutError()]);
          const error = await researchAreaSafety(area, { ...deps(run), sleep: sleeps().sleep, ...extra }).catch((e) => e);
          expect(error).toBeInstanceOf(ApiError);
          expect(error.code).toBe("upstream_error");
          expect(error.message).toMatch(/research itself is saved/);
          expect(error.message).toContain(area.name);
        }
      });

      it("keeps a timeout an AI failure when the findings were not saved", async () => {
        const { run } = scriptedRunner([textMessage("memo"), new Anthropic.APIConnectionTimeoutError()]);
        const error = await researchAreaSafety(area, { ...deps(run), sleep: sleeps().sleep }).catch((e) => e);
        expect(error.code).toBe("ai_error");
      });

      it("reports trouble inside the streamed answer as passing when the findings are saved, never as a failed research", async () => {
        const inStream = (type: string) =>
          new Anthropic.APIError(undefined, { type: "error", error: { type, message: "x" } }, undefined, new Headers(), type as never);
        const lostConnection = () => {
          const error = new Anthropic.AnthropicError("terminated");
          (error as { cause?: unknown }).cause = new TypeError("terminated");
          return error;
        };
        const cases: [() => Error, string][] = [
          [() => inStream("overloaded_error"), "rate_limited"],
          [() => inStream("rate_limit_error"), "rate_limited"],
          [() => inStream("api_error"), "upstream_error"],
          [lostConnection, "upstream_error"],
        ];
        for (const [make, code] of cases) {
          const { run, calls } = scriptedRunner([textMessage("memo"), make(), make(), make()]);
          const { sleep } = sleeps();
          const error = await researchAreaSafety(area, { ...deps(run), sleep, saveMemo: async () => true }).catch((e) => e);
          expect(error).toBeInstanceOf(ApiError);
          expect(error.code).toBe(code);
          expect(error.message).toMatch(/research itself is saved/);
          // Waited out twice in the same request first.
          expect(calls).toHaveLength(4);
          expect(sleep).toHaveBeenCalledTimes(2);
        }
      });

      describe("an answer that broke off part-way in the last step", () => {
        const interrupted = () => new InterruptedAnswerError(new Anthropic.APIConnectionError({ message: "down" }));

        it("is not sent again in the same request when the findings are saved: it may have been charged, and a later attempt repeats only this step", async () => {
          for (const extra of [{ saveMemo: async () => true }, { savedMemo: memo() }]) {
            const replies = "savedMemo" in extra ? [] : [textMessage("memo")];
            const { run, calls } = scriptedRunner([...replies, interrupted(), extractionJson()]);
            const { sleep } = sleeps();
            const error = await researchAreaSafety(area, { ...deps(run), sleep, ...extra }).catch((e) => e);
            expect(error).toBeInstanceOf(ApiError);
            // Passing trouble, so the findings are kept and the page tries the cheap step once more.
            expect(error.code).toBe("upstream_error");
            expect(error.message).toMatch(/research itself is saved/);
            expect(calls).toHaveLength(replies.length + 1);
            expect(sleep).not.toHaveBeenCalled();
          }
        });

        it("is sent again when the findings could not be saved: giving up would cost the whole research", async () => {
          for (const extra of [{}, { saveMemo: async () => false }]) {
            const { run, calls } = scriptedRunner([textMessage("memo"), interrupted(), extractionJson()]);
            const { sleep } = sleeps();
            const result = await researchAreaSafety(area, { ...deps(run), sleep, ...extra });
            expect(result.method).toBe("ai_web_research");
            expect(calls).toHaveLength(3);
            expect(calls[2].messages).toEqual(calls[1].messages);
            expect(sleep).toHaveBeenCalledTimes(1);
          }
        });

        it("ends as an AI failure when it keeps breaking off and the findings could not be saved", async () => {
          const { run, calls } = scriptedRunner([textMessage("memo"), interrupted(), interrupted(), interrupted()]);
          const { sleep } = sleeps();
          const error = await researchAreaSafety(area, { ...deps(run), sleep }).catch((e) => e);
          expect(error).toBeInstanceOf(ApiError);
          expect(error.code).toBe("ai_error");
          expect(error.message).toMatch(/broke off part-way/);
          expect(calls).toHaveLength(4);
          expect(sleep).toHaveBeenCalledTimes(2);
        });
      });

      it("still treats an answer that cannot be used as a failure of the findings, saved or not", async () => {
        for (const extra of [{ saveMemo: async () => true }, {}]) {
          const { run } = scriptedRunner([textMessage("memo"), textMessage("not json")]);
          const error = await researchAreaSafety(area, { ...deps(run), sleep: sleeps().sleep, ...extra }).catch((e) => e);
          expect(error.code).toBe("ai_error");
          expect(error.message).toMatch(/unreadable safety record/);
        }
      });

      describe("a request the provider rejects", () => {
        // runWithFallbacks sends a rejected request once more without the fallback option, so each failure takes two replies.
        const rejected = () => [
          new Anthropic.BadRequestError(400, {}, "image too large", new Headers()),
          new Anthropic.BadRequestError(400, {}, "image too large", new Headers()),
        ];

        it("surfaces as RequestRejectedError when the findings are saved", async () => {
          const { run, calls } = scriptedRunner([textMessage("memo"), ...rejected()]);
          const { sleep } = sleeps();
          const error = await researchAreaSafety(area, { ...deps(run), sleep, saveMemo: async () => true }).catch((e) => e);
          expect(error).toBeInstanceOf(RequestRejectedError);
          expect(error.code).toBe("ai_error");
          expect(calls).toHaveLength(3);
          expect(sleep).not.toHaveBeenCalled();
        });

        it("surfaces as RequestRejectedError when the findings were given as savedMemo", async () => {
          const { run } = scriptedRunner(rejected());
          const error = await researchAreaSafety(area, { ...deps(run), savedMemo: memo() }).catch((e) => e);
          expect(error).toBeInstanceOf(RequestRejectedError);
        });

        it("is a plain ai_error, not a RequestRejectedError, when the findings were not saved", async () => {
          const { run } = scriptedRunner([textMessage("memo"), ...rejected()]);
          const error = await researchAreaSafety(area, deps(run)).catch((e) => e);
          expect(error).toBeInstanceOf(ApiError);
          expect(error).not.toBeInstanceOf(RequestRejectedError);
          expect(error.code).toBe("ai_error");
          expect(error.message).toMatch(/already under way/);
        });
      });
    });

    describe("trouble on the research call", () => {
      const sleep = () => vi.fn(async () => {});

      it("is not retried in the process when nothing has been paid for yet, and keeps its passing code", async () => {
        const { run, calls } = scriptedRunner([new Anthropic.InternalServerError(503, {}, "x", new Headers()), extractionJson()]);
        const wait = sleep();
        const error = await researchAreaSafety(area, { ...deps(run), sleep: wait }).catch((e) => e);
        expect(error.code).toBe("upstream_error");
        expect(calls).toHaveLength(1);
        expect(wait).not.toHaveBeenCalled();

        const limited = scriptedRunner([new Anthropic.RateLimitError(429, {}, "slow", new Headers()), extractionJson()]);
        const limitedError = await researchAreaSafety(area, { ...deps(limited.run), sleep: wait }).catch((e) => e);
        expect(limitedError.code).toBe("rate_limited");
        expect(limited.calls).toHaveLength(1);
      });

      describe("after a pause_turn response", () => {
        const first = () =>
          makeMessage([{ type: "text", text: "part one" }, toolUse("1"), searchToolResult(searchResult("https://p.example/1"))], {
            stop_reason: "pause_turn",
          });

        it("retries passing trouble on the resumed request with the injected sleep", async () => {
          const trouble = new Anthropic.InternalServerError(503, {}, "x", new Headers());
          const { run, calls } = scriptedRunner([first(), trouble, textMessage("the closing memo"), extractionJson()]);
          const wait = sleep();
          const result = await researchAreaSafety(area, { ...deps(run), sleep: wait });
          expect(calls).toHaveLength(4);
          expect(calls[2].messages).toEqual(calls[1].messages);
          expect(wait).toHaveBeenCalledTimes(1);
          expect(result.method).toBe("ai_web_research");
        });

        it("sends the resumed request again when its answer broke off part-way: the first part is paid for", async () => {
          const interrupted = new InterruptedAnswerError(new Anthropic.APIConnectionError({ message: "down" }));
          const { run, calls } = scriptedRunner([first(), interrupted, textMessage("the closing memo"), extractionJson()]);
          const wait = sleep();
          const result = await researchAreaSafety(area, { ...deps(run), sleep: wait });
          expect(calls).toHaveLength(4);
          expect(calls[2].messages).toEqual(calls[1].messages);
          expect(wait).toHaveBeenCalledTimes(1);
          expect(result.method).toBe("ai_web_research");
        });

        it("becomes ai_error, never a passing code, when the trouble persists", async () => {
          const make = () => new Anthropic.RateLimitError(429, {}, "slow", new Headers());
          const { run, calls } = scriptedRunner([first(), make(), make(), make()]);
          const wait = sleep();
          const error = await researchAreaSafety(area, { ...deps(run), sleep: wait }).catch((e) => e);
          expect(error).toBeInstanceOf(ApiError);
          expect(error.code).toBe("ai_error");
          expect(error.message).toMatch(/already under way/);
          expect(calls).toHaveLength(4);
          expect(wait).toHaveBeenCalledTimes(2);
        });

        it("keeps not_configured for a rejected API key", async () => {
          const { run, calls } = scriptedRunner([first(), new Anthropic.AuthenticationError(401, {}, "bad", new Headers())]);
          const wait = sleep();
          const error = await researchAreaSafety(area, { ...deps(run), sleep: wait }).catch((e) => e);
          expect(error.code).toBe("not_configured");
          expect(calls).toHaveLength(2);
          expect(wait).not.toHaveBeenCalled();
        });
      });
    });
  });

  describe("time limit", () => {
    it("gives the research call the time the caller's deadline leaves, keeping some back for the extraction call", async () => {
      const { run, options } = scriptedRunner([textMessage("memo"), extractionJson()]);
      const deadlineAt = Date.now() + 120_000;
      await researchAreaSafety(area, { ...deps(run), deadlineAt });
      const researchTimeout = options[0]?.timeoutMs ?? Number.NaN;
      // 120 s to the deadline, 45 s kept back for the second call.
      expect(researchTimeout).toBeGreaterThan(60_000);
      expect(researchTimeout).toBeLessThanOrEqual(75_000);
      expect(options[1]?.timeoutMs).toBeLessThanOrEqual(120_000);
    });

    it("never plans past its own overall limit when the caller's deadline is far away", async () => {
      const { run, options } = scriptedRunner([textMessage("memo"), extractionJson()]);
      await researchAreaSafety(area, { ...deps(run), deadlineAt: Date.now() + 3_600_000 });
      expect(options[0]?.timeoutMs).toBeLessThanOrEqual(240_000 - 45_000);
    });

    it("does not start a research call that has no time to finish", async () => {
      const { run, calls } = scriptedRunner([textMessage("memo"), extractionJson()]);
      const error = await researchAreaSafety(area, { ...deps(run), deadlineAt: Date.now() + 50_000 }).catch((e) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect(error.code).toBe("ai_error");
      expect(error.message).toMatch(/time limit/);
      expect(calls).toHaveLength(0);
    });

    it("leaves the model enough room to think, search and still write the memo", async () => {
      const { run, calls } = scriptedRunner([textMessage("memo"), extractionJson()]);
      await researchAreaSafety(area, deps(run));
      expect(calls[0].max_tokens).toBe(20_000);
    });
  });

  it("never calls the network: with no runner and no key it fails as not_configured before any request", async () => {
    // defaultRunner would need a key; without one it must refuse locally.
    const error = await researchAreaSafety(area).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("not_configured");
  });
});

describe("isResearchMemo", () => {
  const valid = (): ResearchMemo => ({
    areaKey: area.key,
    promptVersion: SAFETY_PROMPT_VERSION,
    memo: "Figures for the city.",
    sources: [src(1), { title: "Plain", url: "http://plain.example/p" }],
    sourcesUnverified: false,
    model: "claude-test",
    usage: { inputTokens: 10, outputTokens: 5, webSearches: 1 },
    researchedAt: "2026-03-09T08:00:00.000Z",
  });

  it("accepts a complete memo for the area", () => {
    expect(isResearchMemo(valid(), area)).toBe(true);
  });

  it("accepts a memo with no sources", () => {
    expect(isResearchMemo({ ...valid(), sources: [] }, area)).toBe(true);
  });

  it("rejects another area's memo", () => {
    expect(isResearchMemo(valid(), makeAreaRef({ key: "oh|lake|mentor-city" }))).toBe(false);
  });

  it("rejects a memo written with another version of the prompts", () => {
    expect(isResearchMemo({ ...valid(), promptVersion: "safety-v0" }, area)).toBe(false);
  });

  it("rejects an empty or blank memo", () => {
    expect(isResearchMemo({ ...valid(), memo: "" }, area)).toBe(false);
    expect(isResearchMemo({ ...valid(), memo: "   \n" }, area)).toBe(false);
  });

  it("rejects a source without an http(s) url", () => {
    expect(isResearchMemo({ ...valid(), sources: [{ title: "x", url: "javascript:alert(1)" }] }, area)).toBe(false);
    expect(isResearchMemo({ ...valid(), sources: [{ title: "x", url: "ftp://example.com/x" }] }, area)).toBe(false);
    expect(isResearchMemo({ ...valid(), sources: [{ title: "x", url: "not a url" }] }, area)).toBe(false);
    expect(isResearchMemo({ ...valid(), sources: [{ title: "x" }] }, area)).toBe(false);
    expect(isResearchMemo({ ...valid(), sources: "none" }, area)).toBe(false);
  });

  it("rejects missing or non-numeric usage numbers", () => {
    for (const field of ["inputTokens", "outputTokens", "webSearches"] as const) {
      const memo = valid();
      const usage: Record<string, unknown> = { ...memo.usage };
      delete usage[field];
      expect(isResearchMemo({ ...memo, usage }, area)).toBe(false);
      expect(isResearchMemo({ ...memo, usage: { ...memo.usage, [field]: "5" } }, area)).toBe(false);
      expect(isResearchMemo({ ...memo, usage: { ...memo.usage, [field]: Number.NaN } }, area)).toBe(false);
    }
    const { usage: _omit, ...withoutUsage } = valid();
    void _omit;
    expect(isResearchMemo(withoutUsage, area)).toBe(false);
  });

  it("rejects a memo missing its other fields", () => {
    for (const field of ["sourcesUnverified", "model", "researchedAt"] as const) {
      const memo: Record<string, unknown> = { ...valid() };
      delete memo[field];
      expect(isResearchMemo(memo, area)).toBe(false);
    }
  });

  it("rejects null and values that are not objects", () => {
    for (const value of [null, undefined, "memo", 42, true]) expect(isResearchMemo(value, area)).toBe(false);
  });
});

// Type-only guard: the fake messages really are BetaMessage-shaped.
const _typecheck: BetaMessage = textMessage("x");
void _typecheck;
