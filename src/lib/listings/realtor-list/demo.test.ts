import { describe, expect, it } from "vitest";
import { isSampleListingId, sampleListings } from "../../sample/listings";
import { findSameProperty, sameProperty } from "./address";
import { DEMO_LIST_NAME, demoRealtorList } from "./demo";
import { NOW } from "./test-fixtures";

const APP_ID_RULE = /^[A-Za-z0-9][A-Za-z0-9:._~-]*$/;

describe("demoRealtorList", () => {
  const demo = demoRealtorList(NOW);
  const samples = sampleListings(NOW);

  it("has for-sale picks", () => {
    expect(demo.picks.length).toBeGreaterThanOrEqual(3);
    for (const pick of demo.picks) expect(["for_sale", "coming_soon"]).toContain(pick.status);
  });

  it("matches each demo pick to exactly one sample listing through findSameProperty", () => {
    for (const pick of demo.picks) {
      const found = findSameProperty(pick, samples);
      expect(found, pick.address.line).not.toBeNull();
      expect(found?.sourceId).toBe(pick.sourceId);
      expect(samples.filter((sample) => sameProperty(pick, sample))).toHaveLength(1);
    }
  });

  it("matches no two picks to the same sample listing", () => {
    const matched = demo.picks.map((pick) => findSameProperty(pick, samples)?.id);
    expect(new Set(matched).size).toBe(matched.length);
  });

  it("spells at least some picks differently from the sample data, as a second source would", () => {
    const differing = demo.picks.filter((pick) => {
      const sample = findSameProperty(pick, samples);
      return pick.address.line !== sample?.address.line || pick.address.unit !== sample?.address.unit;
    });
    expect(differing.length).toBeGreaterThanOrEqual(2);
  });

  it("adds the totals up: total = picks + sold + off the market", () => {
    expect(demo.total).toBe(demo.picks.length + demo.sold + demo.offMarket);
    expect(demo.sold).toBeGreaterThan(0);
    expect(demo.offMarket).toBeGreaterThan(0);
    expect(demo.unusable).toBe(0);
  });

  it("is labelled as a demo", () => {
    expect(demo.name).toBe(DEMO_LIST_NAME);
    expect(demo.name?.toLowerCase()).toContain("demo");
    for (const pick of demo.picks) {
      expect(pick.realtorPick?.list?.toLowerCase()).toContain("demo");
      expect(pick.realtorPick?.mlsNumber).toMatch(/^DEMO-/);
    }
  });

  it("keeps the id and source of the sample listing each pick stands for, so it can only take the free sample path", () => {
    const ids = demo.picks.map((pick) => pick.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const pick of demo.picks) {
      expect(pick.id).toMatch(APP_ID_RULE);
      expect(pick.source).toBe("sample");
      expect(isSampleListingId(pick.id)).toBe(true);
      const sample = samples.find((candidate) => candidate.id === pick.id);
      expect(sample?.sourceId).toBe(pick.sourceId);
    }
  });

  it("keeps the sample's price and position, so the match is by address", () => {
    for (const pick of demo.picks) {
      const sample = findSameProperty(pick, samples);
      expect(pick.price).toBe(sample?.price);
      expect(pick.location).toEqual(sample?.location);
    }
  });

  it("stamps fetchedAt with the given time", () => {
    expect(demo.fetchedAt).toBe(NOW.toISOString());
  });

  it("works without a time argument", () => {
    expect(demoRealtorList().picks.length).toBe(demo.picks.length);
  });
});
