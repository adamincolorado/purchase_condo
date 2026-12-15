import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveAreas } from "@/lib/areas";
import { AREAS_BATCH_SIZE, type AreasResponse } from "@/lib/api/contracts";
import { SAMPLE_AREAS } from "@/lib/sample/areas";
import { sampleListings } from "@/lib/sample/listings";
import { hasValidSignature, resetSigningSecretForTests, SIG } from "@/lib/signing";
import { clearAppEnv, makeAreaRef } from "@/lib/testing/factories";
import { POST } from "./route";

vi.mock("@/lib/areas", () => ({ resolveAreas: vi.fn() }));
const resolver = vi.mocked(resolveAreas);

const demoId = sampleListings()[0].id;

function post(body: unknown) {
  return POST(new Request("http://localhost/api/areas", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
}
const point = (id: string, extra: Record<string, unknown> = {}) => ({ id, lat: 41.72, lng: -81.24, city: "Painesville", state: "OH", zip: "44077", county: "Lake", ...extra });

beforeEach(() => {
  clearAppEnv();
  vi.stubEnv("APP_SECRET", "areas-route-test-secret");
  resetSigningSecretForTests();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  resolver.mockReset();
  resolver.mockImplementation(async (points) => ({
    results: Object.fromEntries(points.map((p) => [p.id, { area: makeAreaRef({ key: `oh|lake|${p.id}`, name: `Resolved ${p.id}` }), tractGeoid: "39085000100" }])),
    warnings: ["census was slow"],
  }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetSigningSecretForTests();
  vi.restoreAllMocks();
});

describe("POST /api/areas: demo listings", () => {
  it("gives a demo listing its fictional demo area and never calls the resolver", async () => {
    const response = await post({ points: [point(demoId)] });
    expect(response.status).toBe(200);
    const body = (await response.json()) as AreasResponse;
    const result = body.results[demoId];
    expect(result.area.source).toBe("sample");
    expect(Object.values(SAMPLE_AREAS).map((a) => a.key)).toContain(result.area.key);
    expect(result.area.name).toMatch(/demo area/);
    expect(resolver).not.toHaveBeenCalled();
    expect(body.warnings).toEqual([]);
  });

  it("signs each result, binding it to the listing and the coordinate that was resolved", async () => {
    const { results } = (await (await post({ points: [point(demoId, { lat: 41.7, lng: -81.2 })] })).json()) as AreasResponse;
    expect(hasValidSignature(SIG.area, results[demoId])).toBe(true);
    expect(results[demoId]).toMatchObject({ listingId: demoId, location: { lat: 41.7, lng: -81.2 } });
    // A signature of another kind must not validate here.
    expect(hasValidSignature(SIG.geo, results[demoId])).toBe(false);
  });

  it("does not treat an arbitrary 'sample:' id as a demo listing", async () => {
    await post({ points: [point("sample:not-in-the-demo-set")] });
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(resolver.mock.calls[0][0].map((p) => p.id)).toEqual(["sample:not-in-the-demo-set"]);
  });
});

describe("POST /api/areas: real listings", () => {
  it("sends non-demo listings to the area resolver, with their postal-city fields", async () => {
    const response = await post({ points: [point("realtor:123", { county: null })] });
    const body = (await response.json()) as AreasResponse;
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(resolver.mock.calls[0][0]).toEqual([{ id: "realtor:123", lat: 41.72, lng: -81.24, city: "Painesville", state: "OH", zip: "44077", county: null }]);
    expect(body.results["realtor:123"].area.name).toBe("Resolved realtor:123");
    expect(body.results["realtor:123"].tractGeoid).toBe("39085000100");
    expect(hasValidSignature(SIG.area, body.results["realtor:123"])).toBe(true);
    expect(body.warnings).toEqual(["census was slow"]);
  });

  it("handles a mixed batch: only the real listings reach the resolver", async () => {
    const body = (await (await post({ points: [point(demoId), point("realtor:1"), point("realtor:2")] })).json()) as AreasResponse;
    expect(resolver.mock.calls[0][0].map((p) => p.id)).toEqual(["realtor:1", "realtor:2"]);
    expect(Object.keys(body.results).sort()).toEqual([demoId, "realtor:1", "realtor:2"].sort());
    expect(body.results[demoId].area.source).toBe("sample");
    expect(body.results["realtor:1"].area.source).toBe("census");
  });

  it("leaves out an id the resolver did not answer instead of failing", async () => {
    resolver.mockResolvedValueOnce({ results: {}, warnings: ["nothing resolved"] });
    const response = await post({ points: [point("realtor:9")] });
    expect(response.status).toBe(200);
    expect(((await response.json()) as AreasResponse).results).toEqual({});
  });

  it("turns a resolver failure into a JSON error, not an HTML 500", async () => {
    resolver.mockRejectedValueOnce(new Error("boom with /secret/path"));
    const response = await post({ points: [point("realtor:9")] });
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error.code).toBe("internal");
    expect(body.error.message).not.toContain("/secret/path");
  });
});

describe("POST /api/areas: bad requests", () => {
  it.each([
    ["not JSON", "not json"],
    ["empty body", ""],
    ["null", "null"],
    ["no points", {}],
    ["empty points", { points: [] }],
    ["points not an array", { points: "x" }],
    ["too many points", { points: Array.from({ length: AREAS_BATCH_SIZE + 1 }, (_, i) => point(`realtor:${i}`)) }],
    ["bad id", { points: [point("__proto__")] }],
    ["id with a slash", { points: [point("a/b")] }],
    ["latitude out of range", { points: [point("realtor:1", { lat: 91 })] }],
    ["longitude out of range", { points: [point("realtor:1", { lng: -181 })] }],
    ["latitude as a string", { points: [point("realtor:1", { lat: "41.7" })] }],
    ["missing city", { points: [{ id: "realtor:1", lat: 1, lng: 1, state: "OH", zip: "44077" }] }],
    ["overlong city", { points: [point("realtor:1", { city: "x".repeat(500) })] }],
  ])("rejects %s with 400 bad_request and a message", async (_name, body) => {
    const response = await post(body);
    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.error.code).toBe("bad_request");
    expect(json.error.message.length).toBeGreaterThan(5);
    expect(resolver).not.toHaveBeenCalled();
  });

  it("names the offending field", async () => {
    const json = await (await post({ points: [point("realtor:1", { lat: 200 })] })).json();
    expect(json.error.message).toMatch(/points\.0\.lat/);
  });

  it("accepts exactly the batch limit", async () => {
    const response = await post({ points: Array.from({ length: AREAS_BATCH_SIZE }, (_, i) => point(`realtor:${i}`)) });
    expect(response.status).toBe(200);
  });
});
