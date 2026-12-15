import { describe, expect, it } from "vitest";
import type { PropertyAnalysis } from "../types";
import { SAMPLE_PROMPT_VERSION } from "./sample";
import { isReusableAnalysis } from "./stored";
import { FIXTURE_ANALYSES } from "../../fixtures/analyses";

const base = Object.values(FIXTURE_ANALYSES).find((a) => a.method === "claude") as PropertyAnalysis;

function analysis(overrides: Partial<PropertyAnalysis> = {}): PropertyAnalysis {
  return { ...base, listingId: "sample:x", ...overrides };
}

describe("isReusableAnalysis", () => {
  it("rejects null and undefined", () => {
    expect(isReusableAnalysis(null, "sample:x")).toBe(false);
    expect(isReusableAnalysis(undefined, "sample:x")).toBe(false);
  });

  it("rejects an analysis stored for another listing", () => {
    expect(isReusableAnalysis(analysis({ listingId: "sample:y" }), "sample:x")).toBe(false);
  });

  it("rejects an analysis without a result", () => {
    const hit = { ...analysis(), result: undefined } as unknown as PropertyAnalysis;
    expect(isReusableAnalysis(hit, "sample:x")).toBe(false);
    expect(isReusableAnalysis({ ...analysis(), result: null } as unknown as PropertyAnalysis, "sample:x")).toBe(false);
  });

  it("accepts an AI analysis whatever its prompt version", () => {
    expect(isReusableAnalysis(analysis({ method: "claude", promptVersion: "v1-ancient" }), "sample:x")).toBe(true);
    expect(isReusableAnalysis(analysis({ method: "claude", promptVersion: SAMPLE_PROMPT_VERSION }), "sample:x")).toBe(true);
  });

  it("accepts a demo analysis made with the current demo rules", () => {
    expect(isReusableAnalysis(analysis({ method: "sample", promptVersion: SAMPLE_PROMPT_VERSION }), "sample:x")).toBe(true);
  });

  it("rejects a demo analysis made with older demo rules", () => {
    expect(isReusableAnalysis(analysis({ method: "sample", promptVersion: "sample-v0" }), "sample:x")).toBe(false);
  });
});
