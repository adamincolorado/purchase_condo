import { describe, expect, it } from "vitest";
import type { RealtorListSummary } from "../api/contracts";
import { realtorListNote, realtorPickFacts, realtorPickTitle } from "./realtor-list";

const base: RealtorListSummary = {
  fetchedAt: "2026-12-16T09:30:00.000Z",
  total: 24,
  forSale: 15,
  sold: 7,
  offMarket: 2,
  matched: 11,
  added: 4,
  dropped: 0,
  outOfArea: 0,
  problem: null,
};
const note = (over: Partial<RealtorListSummary> = {}) => realtorListNote({ ...base, ...over });

describe("realtorListNote", () => {
  it("writes the whole story in plain words", () => {
    expect(note()).toEqual({
      problem: null,
      summary:
        "Realtor's list: 24 properties. 15 are for sale: 11 were also found by the search and are marked, 4 were added. Left out: 7 sold, 2 under contract or off the market. Read Dec 16, 2026.",
    });
  });

  it("uses the singular", () => {
    expect(note({ total: 1, forSale: 1, sold: 0, offMarket: 0, matched: 1, added: 0 }).summary).toBe(
      "Realtor's list: 1 property. 1 is for sale: 1 was also found by the search and is marked. Read Dec 16, 2026.",
    );
    expect(note({ total: 3, forSale: 1, sold: 1, offMarket: 1, matched: 0, added: 1 }).summary).toBe(
      "Realtor's list: 3 properties. 1 is for sale: 1 was added. Left out: 1 sold, 1 under contract or off the market. Read Dec 16, 2026.",
    );
  });

  it("leaves out clauses that are zero", () => {
    expect(note({ sold: 0, offMarket: 2, matched: 0 }).summary).toBe(
      "Realtor's list: 24 properties. 15 are for sale: 4 were added. Left out: 2 under contract or off the market. Read Dec 16, 2026.",
    );
    expect(note({ sold: 3, offMarket: 0, added: 0 }).summary).toContain("Left out: 3 sold. Read");
    expect(note({ sold: 0, offMarket: 0 }).summary).not.toContain("Left out");
    expect(note({ matched: 0, added: 0, dropped: 0 }).summary).toContain("15 are for sale. Left out");
  });

  it("says what could not be shown", () => {
    expect(note({ dropped: 1, forSale: 16 }).summary).toContain("4 were added, 1 could not be shown.");
    expect(note({ dropped: 3, forSale: 18 }).summary).toContain("3 could not be shown.");
  });

  it("adds nothing for a heldBack of 0 or none at all", () => {
    const plain = note().summary;
    expect(note({ heldBack: 0 }).summary).toBe(plain);
    expect(note({ heldBack: undefined }).summary).toBe(plain);
    expect(plain).not.toContain("held back");
  });

  it("says how many are held back until the list can be read again", () => {
    expect(note({ heldBack: 1, forSale: 16 }).summary).toContain("4 were added, 1 is held back until the list can be read again.");
    expect(note({ heldBack: 3, forSale: 18 }).summary).toContain("4 were added, 3 are held back until the list can be read again.");
  });

  it("puts the held-back clause after the too-far clause", () => {
    expect(note({ outOfArea: 2, heldBack: 3, forSale: 20 }).summary).toContain(
      "4 were added, 2 are too far from this search's center to include, 3 are held back until the list can be read again.",
    );
    expect(note({ dropped: 1, outOfArea: 1, heldBack: 1, forSale: 18 }).summary).toContain(
      "1 could not be shown, 1 is too far from this search's center to include, 1 is held back until the list can be read again. Left out",
    );
  });

  it("says when nothing on the list is for sale", () => {
    expect(note({ total: 5, forSale: 0, sold: 5, offMarket: 0, matched: 0, added: 0 }).summary).toBe(
      "Realtor's list: 5 properties. None are for sale. Left out: 5 sold. Read Dec 16, 2026.",
    );
  });

  it("copes with a list that is empty", () => {
    expect(note({ total: 0, forSale: 0, sold: 0, offMarket: 0, matched: 0, added: 0 }).summary).toBe("Realtor's list: 0 properties. Read Dec 16, 2026.");
  });

  it("leaves out the read date when there is none or it is unreadable", () => {
    expect(note({ fetchedAt: null }).summary).not.toContain("Read");
    expect(note({ fetchedAt: "not a date" }).summary).not.toContain("Read");
  });

  it("gives only the problem when the list was never read", () => {
    expect(note({ fetchedAt: null, total: 0, forSale: 0, sold: 0, offMarket: 0, matched: 0, added: 0, problem: "The realtor's portal could not be reached." })).toEqual({
      problem: "The realtor's portal could not be reached.",
      summary: null,
    });
  });

  it("gives both the problem and the summary when older data is in use", () => {
    const n = note({ problem: "The list could not be refreshed. Showing the copy from Dec 14." });
    expect(n.problem).toBe("The list could not be refreshed. Showing the copy from Dec 14.");
    expect(n.summary).toContain("24 properties");
  });

  it("ignores a blank problem", () => {
    expect(note({ problem: "  " }).problem).toBeNull();
  });
});

describe("realtorPickTitle and realtorPickFacts", () => {
  it("names the list when known", () => {
    expect(realtorPickTitle({ list: null, mlsNumber: null })).toBe("On the list your realtor shared");
    expect(realtorPickTitle({ list: "Spring condos", mlsNumber: null })).toBe("On the list your realtor shared: Spring condos");
  });

  it("joins what is known", () => {
    expect(realtorPickFacts({ list: "Spring condos", mlsNumber: "5123456" })).toBe("Spring condos, MLS # 5123456");
    expect(realtorPickFacts({ list: null, mlsNumber: "5123456" })).toBe("MLS # 5123456");
    expect(realtorPickFacts({ list: "Spring condos", mlsNumber: null })).toBe("Spring condos");
    expect(realtorPickFacts({ list: null, mlsNumber: null })).toBeNull();
  });
});
