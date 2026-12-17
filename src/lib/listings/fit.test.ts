import { describe, expect, it } from "vitest";
import type { ListingSearchResult, UnsignedSearchListing } from "../modules";
import { makeListing, makeMarketContext } from "../testing/factories";
import { fitSearchResult, MAX_SEARCH_RESPONSE_BYTES } from "./fit";

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

function item(n: number, overrides: Parameters<typeof makeListing>[0] = {}): UnsignedSearchListing {
  return {
    listing: makeListing({ id: `sample:${n}`, sourceId: String(n), distanceMiles: n, ...overrides }),
    market: makeMarketContext(),
    fingerprint: `fp-${n}`,
  };
}

function resultOf(listings: UnsignedSearchListing[], warnings: string[] = []): ListingSearchResult {
  return {
    params: { zip: "44077", radiusMiles: 10, minPrice: 0, maxPrice: 500_000, propertyTypes: ["condo"] },
    center: { lat: 41.7, lng: -81.2, label: "Painesville, OH 44077" },
    provider: { id: "sample", label: "Sample data", isDemo: true },
    listings,
    poolSize: listings.length,
    skipped: { noCoordinates: 0, outsideRadius: 0, wrongType: 0, outsideBudget: 0, underContract: 0 },
    warnings,
    cached: false,
    fetchedAt: "2026-02-14T12:00:00.000Z",
  };
}

const photos = (n: number) => Array.from({ length: n }, (_, i) => `https://example.com/p/${i}.jpg`);
const longText = (n: number) => "word ".repeat(n).slice(0, n);

describe("fitSearchResult", () => {
  it("returns a result under the limit unchanged, as the same object", () => {
    const result = resultOf([item(1, { description: longText(2000), photos: photos(10), photoCount: 10 })]);
    expect(fitSearchResult(result, size(result))).toBe(result);
    expect(fitSearchResult(result)).toBe(result);
    expect(MAX_SEARCH_RESPONSE_BYTES).toBeGreaterThan(size(result));
  });

  describe("when trimming is enough", () => {
    const heavy = () =>
      item(1, { description: longText(3000), photos: photos(12), photoCount: 12, detailsComplete: true });
    const light = () => item(2, { description: "Short.", photos: photos(2), photoCount: 2 });
    const noText = () => item(3, { description: null, photos: [], photoCount: 0 });

    function trimmed() {
      const result = resultOf([heavy(), light(), noText()]);
      const limit = size(result) - 1500;
      return { result, limit, fitted: fitSearchResult(result, limit) };
    }

    it("shortens long descriptions to 500 characters plus an ellipsis", () => {
      const { fitted } = trimmed();
      const description = fitted.listings[0].listing.description as string;
      expect(description.endsWith("…")).toBe(true);
      expect(description.length).toBeLessThanOrEqual(501);
      expect(description.length).toBeGreaterThan(400);
    });

    it("cuts photo lists to 4 and never lowers photoCount", () => {
      const { fitted } = trimmed();
      const first = fitted.listings[0].listing;
      expect(first.photos).toEqual(photos(12).slice(0, 4));
      expect(first.photoCount).toBe(12);
    });

    it("keeps a photoCount that is larger than the photo list", () => {
      const result = resultOf([item(1, { description: longText(3000), photos: photos(6), photoCount: 40 })]);
      const fitted = fitSearchResult(result, size(result) - 500);
      expect(fitted.listings[0].listing.photoCount).toBe(40);
    });

    it("marks trimmed listings as having incomplete details", () => {
      const { fitted } = trimmed();
      expect(fitted.listings[0].listing.detailsComplete).toBe(false);
    });

    it("flags trimmed listings with trimmed: true and leaves the flag off listings it did not change", () => {
      const { result, fitted } = trimmed();
      expect(fitted.listings[0].listing.trimmed).toBe(true);
      expect(fitted.listings[1].listing.trimmed).toBeUndefined();
      expect(fitted.listings[2].listing.trimmed).toBeUndefined();
      expect("trimmed" in fitted.listings[1].listing).toBe(false);
      // The input is not flagged.
      expect(result.listings[0].listing.trimmed).toBeUndefined();
    });

    it("flags a listing that only lost photos", () => {
      const result = resultOf([item(1, { description: "Short.", photos: photos(9), photoCount: 9 })]);
      const fitted = fitSearchResult(result, size(result) - 100);
      expect(fitted.listings[0].listing).toMatchObject({ trimmed: true, detailsComplete: false });
    });

    it("keeps untouched listings as the same objects", () => {
      const { result, fitted } = trimmed();
      expect(fitted.listings[1]).toBe(result.listings[1]);
      expect(fitted.listings[2]).toBe(result.listings[2]);
      expect(fitted.listings[1].listing.detailsComplete).toBe(true);
    });

    it("drops no listing and adds no warning, and fits the limit", () => {
      const { result, limit, fitted } = trimmed();
      expect(fitted.listings.map((l) => l.listing.id)).toEqual(result.listings.map((l) => l.listing.id));
      expect(fitted.warnings).toEqual([]);
      expect(size(fitted)).toBeLessThanOrEqual(limit);
    });

    it("trims only the photos when the description is short", () => {
      const result = resultOf([item(1, { description: "Short.", photos: photos(9), photoCount: 9 })]);
      const fitted = fitSearchResult(result, size(result) - 100);
      const listing = fitted.listings[0].listing;
      expect(listing.description).toBe("Short.");
      expect(listing.photos).toHaveLength(4);
      expect(listing.detailsComplete).toBe(false);
    });
  });

  describe("when trimming is not enough", () => {
    const many = () =>
      Array.from({ length: 30 }, (_, i) => {
        // Distances are deliberately not in list order.
        const distance = ((i * 7) % 30) + 1;
        return item(i + 1, { distanceMiles: distance, description: longText(900), photos: photos(8), photoCount: 8 });
      });

    function cut(extraWarnings: string[] = []) {
      const result = resultOf(many(), extraWarnings);
      const limit = Math.floor(size(result) / 3);
      return { result, limit, fitted: fitSearchResult(result, limit) };
    }

    it("keeps only the listings closest to the center", () => {
      const { result, fitted } = cut();
      const keptIds = new Set(fitted.listings.map((l) => l.listing.id));
      expect(keptIds.size).toBeGreaterThan(0);
      expect(keptIds.size).toBeLessThan(result.listings.length);
      const farthestKept = Math.max(...fitted.listings.map((l) => l.listing.distanceMiles));
      for (const dropped of result.listings.filter((l) => !keptIds.has(l.listing.id))) {
        expect(dropped.listing.distanceMiles).toBeGreaterThanOrEqual(farthestKept);
      }
    });

    it("keeps the survivors in their original relative order", () => {
      const { result, fitted } = cut();
      const original = result.listings.map((l) => l.listing.id);
      const kept = fitted.listings.map((l) => l.listing.id);
      expect(kept).toEqual(original.filter((id) => kept.includes(id)));
    });

    it("appends a warning naming the total and the kept count, keeping existing warnings", () => {
      const { result, fitted } = cut(["Existing warning."]);
      expect(fitted.warnings).toHaveLength(2);
      expect(fitted.warnings[0]).toBe("Existing warning.");
      expect(fitted.warnings[1]).toContain(`${result.listings.length} listings`);
      expect(fitted.warnings[1]).toContain(`the ${fitted.listings.length} closest`);
    });

    it("stays within the byte limit", () => {
      const { limit, fitted } = cut();
      expect(size(fitted)).toBeLessThanOrEqual(limit);
    });

    it("returns the survivors in their trimmed form", () => {
      const { fitted } = cut();
      for (const { listing } of fitted.listings) {
        expect(listing.trimmed).toBe(true);
        expect(listing.detailsComplete).toBe(false);
        expect(listing.photos.length).toBeLessThanOrEqual(4);
        expect((listing.description as string).length).toBeLessThanOrEqual(501);
      }
    });
  });

  describe("when the list must be cut and some listings are the realtor's picks", () => {
    const pick = (n: number) => ({ list: "Test shared list", mlsNumber: `T50000${n}` });
    /** 30 listings at 1..30 miles, in a scrambled list order; the ones named in `picks` carry a realtorPick. */
    const many = (picks: number[] = []) =>
      Array.from({ length: 30 }, (_, i) => {
        const distance = ((i * 7) % 30) + 1;
        return item(i + 1, { distanceMiles: distance, description: longText(900), photos: photos(8), photoCount: 8, ...(picks.includes(distance) ? { realtorPick: pick(distance) } : {}) });
      });
    const sentence = (total: number, shown: string) => `The search matched ${total} listings, too many to show at once, so ${shown}. Narrow the radius or the price range to see the rest.`;

    function cut(picks: number[], divisor = 3) {
      const result = resultOf(many(picks));
      const limit = Math.floor(size(result) / divisor);
      return { result, limit, fitted: fitSearchResult(result, limit) };
    }
    const isPick = (entry: UnsignedSearchListing) => entry.listing.realtorPick !== undefined;

    it("keeps a pick that is the farthest listing, though nearer listings that are not picks are dropped", () => {
      const { result, fitted } = cut([30]);
      expect(fitted.listings.length).toBeLessThan(result.listings.length);
      const kept = fitted.listings.map((l) => l.listing.distanceMiles);
      expect(kept).toContain(30);
      // Something nearer than the pick was dropped for the pick.
      expect(Math.max(...kept.filter((d) => d !== 30))).toBeLessThan(29);
      expect(fitted.listings.find((l) => l.listing.distanceMiles === 30)?.listing.realtorPick).toEqual(pick(30));
    });

    it("keeps the picks first, then the closest of the others, in the original order", () => {
      const picks = [30, 28, 25];
      const { result, fitted } = cut(picks);
      const kept = fitted.listings.map((l) => l.listing.distanceMiles);
      for (const distance of picks) expect(kept).toContain(distance);
      const others = kept.filter((d) => !picks.includes(d)).sort((a, b) => a - b);
      expect(others.length).toBeGreaterThan(0);
      // The others are exactly the closest ones.
      expect(others).toEqual(Array.from({ length: others.length }, (_, i) => i + 1));
      const original = result.listings.map((l) => l.listing.id);
      const ids = fitted.listings.map((l) => l.listing.id);
      expect(ids).toEqual(original.filter((id) => ids.includes(id)));
    });

    it("says how many picks and how many others are shown when both are", () => {
      const { result, fitted } = cut([30, 28, 25]);
      const picksKept = fitted.listings.filter(isPick).length;
      const othersKept = fitted.listings.length - picksKept;
      expect(picksKept).toBe(3);
      expect(othersKept).toBeGreaterThan(0);
      expect(fitted.warnings).toEqual([sentence(result.listings.length, `${fitted.listings.length} are shown: the 3 on your realtor's list and the ${othersKept} others closest to the center`)]);
    });

    it("says only the picks are shown when only picks fit", () => {
      const all = Array.from({ length: 25 }, (_, i) => i + 1);
      const { result, fitted } = cut(all);
      expect(fitted.listings.length).toBeGreaterThan(0);
      expect(fitted.listings.length).toBeLessThan(25);
      expect(fitted.listings.every(isPick)).toBe(true);
      // The closest picks, since they are all picks.
      expect(fitted.listings.map((l) => l.listing.distanceMiles).sort((a, b) => a - b)).toEqual(Array.from({ length: fitted.listings.length }, (_, i) => i + 1));
      expect(fitted.warnings).toEqual([sentence(result.listings.length, `only the ${fitted.listings.length} on your realtor's list are shown`)]);
    });

    it("uses the old sentence, word for word, when no pick is among the kept listings", () => {
      const { result, fitted } = cut([]);
      expect(fitted.warnings).toEqual([sentence(result.listings.length, `the ${fitted.listings.length} closest to the center are shown`)]);
      expect(fitted.warnings[0]).toBe(`The search matched 30 listings, too many to show at once, so the ${fitted.listings.length} closest to the center are shown. Narrow the radius or the price range to see the rest.`);
    });

    it("still fits maxBytes, with picks and warnings, for several limits", () => {
      for (const divisor of [2, 3, 5, 8]) {
        const { limit, fitted } = cut([30, 29, 28], divisor);
        expect(size(fitted), `divisor=${divisor}`).toBeLessThanOrEqual(limit);
      }
    });

    it("keeps the existing warnings in front of the new one", () => {
      const result = resultOf(many([30]), ["Existing warning."]);
      const fitted = fitSearchResult(result, Math.floor(size(result) / 3));
      expect(fitted.warnings).toHaveLength(2);
      expect(fitted.warnings[0]).toBe("Existing warning.");
    });
  });

  it("does not mutate its input", () => {
    const result = resultOf(
      Array.from({ length: 12 }, (_, i) => item(i + 1, { description: longText(1500), photos: photos(9), photoCount: 9 })),
      ["w"],
    );
    const before = structuredClone(result);
    fitSearchResult(result, Math.floor(size(result) / 4));
    expect(result).toEqual(before);
  });

  it("never exceeds maxBytes for a range of result sizes and limits", () => {
    for (const count of [0, 1, 2, 5, 17, 40]) {
      const listings = Array.from({ length: count }, (_, i) =>
        item(i + 1, {
          distanceMiles: ((i * 13) % 17) + 0.5,
          description: i % 3 === 0 ? null : longText(200 + i * 120),
          photos: photos(i % 11),
          photoCount: i % 11,
        }),
      );
      const result = resultOf(listings);
      const full = size(result);
      const empty = size(resultOf([], ["x".repeat(400)]));
      for (const limit of [Math.floor(full * 0.9), Math.floor(full / 2), Math.floor(full / 5), empty + 200, full + 10]) {
        if (limit < empty + 100) continue;
        expect(size(fitSearchResult(result, limit)), `count=${count} limit=${limit}`).toBeLessThanOrEqual(limit);
      }
    }
  });
});
