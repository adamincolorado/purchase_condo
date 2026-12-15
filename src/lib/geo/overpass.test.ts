import { afterEach, describe, expect, it, vi } from "vitest";
import {
  batchPoints,
  buildOverpassQuery,
  MirrorRotation,
  OverpassError,
  parseOverpassJson,
  runOverpassQuery,
  type OverpassClientOptions,
} from "./overpass";
import { hangingFetch, jsonResponse } from "./test-helpers";

/**
 * SYNTHETIC fixture in the documented Overpass JSON shape (`out tags geom`):
 * ids, names and coordinates are made up. It exercises the parser's edge cases.
 */
const SYNTHETIC_RESPONSE = {
  version: 0.6,
  generator: "Overpass API 0.7.62.7 (synthetic)",
  osm3s: { timestamp_osm_base: "2026-12-14T10:15:02Z", copyright: "ODbL" },
  elements: [
    {
      type: "way",
      id: 1001,
      tags: { highway: "primary", name: "Synthetic Avenue", ref: "US 20;OH 2" },
      geometry: [
        { lat: 41.7, lon: -81.2 },
        { lat: 41.7, lon: -81.19 },
        null,
        { lat: 41.701, lon: -81.18 },
        { lat: 41.702, lon: -81.17 },
      ],
    },
    { type: "way", id: 1001, tags: { highway: "primary" }, geometry: [{ lat: 0, lon: 0 }, { lat: 1, lon: 1 }] },
    {
      type: "way",
      id: 1002,
      tags: { railway: "rail", usage: "main", operator: "Example Rail" },
      geometry: [
        { lat: 41.71, lon: -81.2 },
        { lat: 41.71, lon: -81.19 },
      ],
    },
    { type: "way", id: 1003, tags: { railway: "rail", disused: "yes" }, geometry: [{ lat: 41.72, lon: -81.2 }, { lat: 41.72, lon: -81.19 }] },
    { type: "way", id: 1004, tags: { highway: "residential" }, geometry: [{ lat: 41.73, lon: -81.2 }, { lat: 41.73, lon: -81.19 }] },
    { type: "way", id: 1005, tags: { highway: "motorway" } },
    { type: "node", id: 5, lat: 41.7, lon: -81.2 },
  ],
};

function options(overrides: Partial<OverpassClientOptions> = {}): OverpassClientOptions {
  return {
    urls: ["https://a.example/api/interpreter", "https://b.example/api/interpreter", "https://c.example/api/interpreter"],
    userAgent: "condo-scout-test/1.0",
    deadline: Date.now() + 30_000,
    requestTimeoutMs: 5_000,
    backoffMs: 1,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("buildOverpassQuery", () => {
  it("unions road and rail `around` filters per point and asks for tags + geometry", () => {
    const q = buildOverpassQuery([{ lat: 41.7, lng: -81.2 }, { lat: 41.71234567, lng: -81.3 }], 1005.84, 25);
    expect(q.startsWith("[out:json][timeout:25];")).toBe(true);
    expect(q).toContain('way["highway"~"^(motorway|trunk|primary|secondary)(_link)?$"](around:1006,41.700000,-81.200000);');
    expect(q).toContain('way["railway"~"^(rail|light_rail)$"](around:1006,41.712346,-81.300000);');
    expect(q.match(/around:/g)).toHaveLength(4);
    expect(q.trim().endsWith("out tags geom;")).toBe(true);
  });
});

describe("batchPoints", () => {
  it("groups nearby points and splits far-apart ones, respecting the batch size", () => {
    const near = Array.from({ length: 5 }, (_, i) => ({ id: `n${i}`, lat: 41.7 + i * 0.001, lng: -81.2 }));
    const far = { id: "far", lat: 39.96, lng: -83.0 };
    const batches = batchPoints([...near, far], 3, 5_000);
    expect(batches.flat().map((p) => p.id).sort()).toEqual([...near.map((p) => p.id), "far"].sort());
    expect(batches.every((b) => b.length <= 3)).toBe(true);
    expect(batches.find((b) => b.some((p) => p.id === "far"))).toHaveLength(1);
  });
});

describe("parseOverpassJson", () => {
  it("classifies ways, splits geometry at null entries, skips duplicates, nodes and out-of-scope ways", () => {
    const { lines, dataDate } = parseOverpassJson(SYNTHETIC_RESPONSE);
    expect(dataDate).toBe("2026-12-14");
    expect(lines.map((l) => [l.osmId, l.kind, l.coords.length])).toEqual([
      ["1001", "primary", 2],
      ["1001", "primary", 2],
      ["1002", "rail", 2],
    ]);
    expect(lines[0]).toMatchObject({ name: "Synthetic Avenue", ref: "US 20; OH 2" });
    expect(lines[2].detail).toBe("main line, Example Rail");
  });

  it("treats a runtime-error remark as a retryable failure", () => {
    const body = { ...SYNTHETIC_RESPONSE, remark: 'runtime error: Query timed out in "query" at line 3 after 26 seconds.' };
    expect(() => parseOverpassJson(body)).toThrow(OverpassError);
    try {
      parseOverpassJson(body);
    } catch (error) {
      expect((error as OverpassError).retryable).toBe(true);
    }
  });

  it("rejects bodies that are not Overpass results", () => {
    expect(() => parseOverpassJson({ hello: "world" })).toThrow(/unexpected response/);
    expect(() => parseOverpassJson(null)).toThrow(OverpassError);
  });
});

describe("runOverpassQuery", () => {
  it("POSTs form-encoded data with the configured User-Agent", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(SYNTHETIC_RESPONSE));
    vi.stubGlobal("fetch", fetchMock);
    await runOverpassQuery("[out:json];out;", options());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://a.example/api/interpreter");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("data=%5Bout%3Ajson%5D%3Bout%3B");
    const headers = init.headers as Record<string, string>;
    expect(headers["User-Agent"]).toBe("condo-scout-test/1.0");
    expect(headers["Content-Type"]).toContain("application/x-www-form-urlencoded");
  });

  it("fails over to the next mirror on 429, 504, a remark error and an HTML busy page", async () => {
    const answers = [
      () => new Response("Too Many Requests", { status: 429 }),
      () => new Response("<html>Gateway Timeout</html>", { status: 504 }),
      () => jsonResponse({ ...SYNTHETIC_RESPONSE, elements: [], remark: "runtime error: Query run out of memory" }),
      () => new Response("<html><body>The server is probably too busy</body></html>", { status: 200 }),
      () => jsonResponse(SYNTHETIC_RESPONSE),
    ];
    const fetchMock = vi.fn(async () => answers.shift()!());
    vi.stubGlobal("fetch", fetchMock);
    const sleeps: number[] = [];
    const result = await runOverpassQuery("q", options({ sleep: async (ms) => void sleeps.push(ms) }));
    expect(result.lines).toHaveLength(3);
    const hosts = fetchMock.mock.calls.map((c) => new URL((c as unknown as [string])[0]).host);
    expect(hosts).toEqual(["a.example", "b.example", "c.example", "a.example", "b.example"]);
    // One backoff, after every mirror had failed once.
    expect(sleeps).toEqual([1]);
  });

  it("moves on from a mirror that hangs past the request timeout", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(hangingFetch)
      .mockImplementationOnce(async () => jsonResponse(SYNTHETIC_RESPONSE));
    vi.stubGlobal("fetch", fetchMock);
    const result = await runOverpassQuery("q", options({ requestTimeoutMs: 50 }));
    expect(result.lines.length).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry a 400 (bad query)", async () => {
    const fetchMock = vi.fn(async () => new Response("syntax error", { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(runOverpassQuery("q", options())).rejects.toMatchObject({ retryable: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gives up with a readable error after two rounds of failures", async () => {
    const fetchMock = vi.fn(async () => new Response("busy", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(runOverpassQuery("q", options())).rejects.toThrow(/no Overpass server answered.*HTTP 503/);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("starts no attempt once the deadline is too close", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(SYNTHETIC_RESPONSE));
    vi.stubGlobal("fetch", fetchMock);
    await expect(runOverpassQuery("q", options({ deadline: Date.now() + 1_000 }))).rejects.toThrow(/out of time/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops between rounds when the backoff would overrun the deadline", async () => {
    let clock = 0;
    const fetchMock = vi.fn(async () => {
      clock += 4_000; // each failed attempt takes 4 s of (fake) time
      return new Response("busy", { status: 503 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const opts = options({ now: () => clock, deadline: 15_000, backoffMs: 2_000, sleep: async (ms) => void (clock += ms) });
    await expect(runOverpassQuery("q", opts)).rejects.toThrow(OverpassError);
    // Three attempts use 12 s; a 2 s backoff plus a 3 s minimum attempt would pass 15 s.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("shares mirror rotation between queries so later batches skip a failing mirror", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.includes("a.example") ? new Response("busy", { status: 429 }) : jsonResponse(SYNTHETIC_RESPONSE),
    );
    vi.stubGlobal("fetch", fetchMock);
    const rotation = new MirrorRotation(3);
    await runOverpassQuery("q1", options(), rotation);
    await runOverpassQuery("q2", options(), rotation);
    const hosts = fetchMock.mock.calls.map((c) => new URL((c as unknown as [string])[0]).host);
    expect(hosts).toEqual(["a.example", "b.example", "b.example"]);
  });

  it("refuses to run without configured servers", async () => {
    await expect(runOverpassQuery("q", options({ urls: [] }))).rejects.toThrow(/no Overpass servers/);
  });
});
