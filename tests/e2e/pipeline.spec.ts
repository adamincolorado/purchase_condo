import { test, expect, type Page } from "@playwright/test";
import { FIXTURE_SAFETY, FIXTURE_SEARCH, FIXTURE_STATUS_DEMO, FIXTURE_STATUS_LIVE, fixtureAnalysisFor } from "../../src/fixtures";
import type { RealtorListSummary } from "../../src/lib/api/contracts";
import type { AppStatus, SafetyAssessment } from "../../src/lib/types";
import { mockApi, type MockOptions } from "./mock-api";

/** A real listings source with an AI key, keeping the demo fixture's limits and no password. */
const LIVE_STATUS: AppStatus = { ...FIXTURE_STATUS_LIVE, limits: FIXTURE_STATUS_DEMO.limits, auth: { enabled: false } };

const FAST: MockOptions["delays"] = { safety: 60, analyze: 40, geo: 20, areas: 20, search: 20 };

async function run(page: Page, options: MockOptions = {}) {
  const api = await mockApi(page, { delays: FAST, ...options });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Search", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  return api;
}

const funnel = (page: Page, id: string) => page.getByTestId(`funnel-${id}`);
const cards = (page: Page) => page.getByTestId("result-card");

async function settle(page: Page) {
  // The run is over when Stop disappears from the search form.
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0, { timeout: 30_000 });
}

test("demo banner and status are shown", async ({ page }: { page: Page }) => {
  await mockApi(page);
  await page.goto("/");
  await expect(page.getByText("Demo mode:")).toBeVisible();
  await expect(page.getByText("sample listings and invented safety scores, nothing here is real")).toBeVisible();
  await expect(page.getByLabel("System status")).toContainText("Sample data");
  // Demo listings are scored by fixed rules, so the header must not suggest a model is in use.
  await expect(page.getByLabel("System status")).toContainText("Not used in demo");
  await expect(page.getByTestId("cost-hint")).toHaveCount(0);
});

test("a real source shows the model in use and no demo banner", async ({ page }: { page: Page }) => {
  await mockApi(page, { status: LIVE_STATUS });
  await page.goto("/");
  await expect(page.getByLabel("System status")).toContainText("Realtor listings");
  await expect(page.getByLabel("System status")).toContainText("fixture-model");
  await expect(page.getByText("Demo mode:")).toHaveCount(0);
});

test("full run reaches ranked results with the funnel counts", async ({ page }: { page: Page }) => {
  const api = await run(page);
  await settle(page);

  await expect(funnel(page, "found")).toHaveText("14");
  await expect(funnel(page, "safety")).toHaveText("−2");
  await expect(funnel(page, "highway")).toHaveText("−1");
  await expect(funnel(page, "rail")).toHaveText("−2");
  await expect(funnel(page, "eligible")).toHaveText("8");
  await expect(funnel(page, "analyzed")).toHaveText("5");

  // 7 areas researched once each, 5 automatic analyses.
  expect(new Set(api.safetyRequests).size).toBe(7);
  expect(api.safetyRequests).toHaveLength(7);
  expect(api.analyzeRequests).toHaveLength(5);

  // Ranked by deal score, best first.
  const scores = await page.getByTestId("card-deal").locator("p.num").allTextContents();
  const numbers = scores.map(Number);
  expect(numbers).toHaveLength(5);
  expect([...numbers].sort((a, b) => b - a)).toEqual(numbers);

  // Eligible but not analyzed cards are visible with their state.
  await expect(page.locator('[data-status="not_analyzed"]')).toHaveCount(3);
  // A listing waiting on a missing geo result is not removed, and can be retried.
  await expect(page.getByTestId("waiting-row")).toContainText("could not be completed");
});

test("changing a buffer re-filters without a network call", async ({ page }: { page: Page }) => {
  const api = await run(page);
  await settle(page);
  const before = api.total();
  await expect(funnel(page, "highway")).toHaveText("−1");

  await page.getByLabel("Highway buffer").fill("1500");
  await expect(funnel(page, "highway")).toHaveText("−3");
  await expect(funnel(page, "eligible")).toHaveText("6");

  await page.getByRole("checkbox", { name: /Major arterials/ }).uncheck();
  await expect(funnel(page, "highway")).toHaveText("−1");

  await page.getByLabel("Rail buffer").fill("3000");
  await expect(funnel(page, "rail")).not.toHaveText("−2");
  expect(api.total()).toBe(before);
});

test("overriding an area re-filters instantly", async ({ page }: { page: Page }) => {
  const api = await run(page);
  await settle(page);
  const before = api.total();

  const maple = page.getByRole("radiogroup", { name: /Safety decision for Maple Ridge/ });
  await maple.getByText("Block", { exact: true }).click();
  await expect(funnel(page, "safety")).toHaveText("\u22125");
  await expect(page.getByTestId("area-row").filter({ hasText: "Maple Ridge" })).toContainText("Blocked by you");

  const depot = page.getByRole("radiogroup", { name: /Safety decision for Old Depot/ });
  await depot.getByText("Allow", { exact: true }).click();
  // Maple Ridge now removes 3 (one was already on rail); Old Depot removes none.
  await expect(funnel(page, "safety")).toHaveText("\u22123");
  expect(api.total()).toBe(before);
});

test("an area that could not be assessed is flagged, not blocked", async ({ page }: { page: Page }) => {
  await run(page);
  await settle(page);
  const row = page.getByTestId("area-row").filter({ hasText: "Millbrook" });
  await expect(row).toContainText("Not researched");
  await expect(row).not.toContainText("Below your minimum");
  // Demo areas are invented: there is nothing to research, so no button offers it.
  await expect(page.getByRole("button", { name: "Research again" })).toHaveCount(0);
});

test("an unscored area can be researched again on a real source, naming the result it replaces", async ({ page }: { page: Page }) => {
  const unscored = Object.values(FIXTURE_SAFETY).find((a) => a.score === null) as SafetyAssessment;
  const scored: SafetyAssessment = {
    ...unscored,
    score: 71,
    grade: "B",
    violentCrimePer100k: 210,
    propertyCrimePer100k: 1_400,
    violentVsNational: 0.55,
    propertyVsNational: 0.72,
    dataYear: 2024,
    summary: "Reported crime is below the national rate.",
    confidence: "medium",
    method: "ai_web_research",
    model: "fixture-model",
    assessedAt: "2026-12-15T16:30:00.000Z",
  };
  const api = await run(page, { status: LIVE_STATUS, refreshedSafety: { [unscored.areaKey]: scored } });
  await settle(page);

  const row = page.getByTestId("area-row").filter({ hasText: "Millbrook" });
  await expect(row).toContainText("Not researched");
  // Only the area without a score offers it in the table itself.
  await expect(page.getByTestId("area-row").getByRole("button", { name: "Research again" })).toHaveCount(1);
  await row.getByRole("button", { name: "Research again" }).click();

  await expect(row.getByTitle("Grade B")).toBeVisible();
  await expect(row).not.toContainText("Not researched");
  await expect(row.getByRole("button", { name: "Research again" })).toHaveCount(0);

  const calls = api.safetyCalls.filter((c) => c.key === unscored.areaKey);
  expect(calls).toEqual([
    { key: unscored.areaKey, refresh: false, replaces: null },
    { key: unscored.areaKey, refresh: true, replaces: unscored.assessedAt },
  ]);
  // Every other area was still researched exactly once.
  expect(api.safetyCalls.filter((c) => c.key !== unscored.areaKey && c.refresh)).toHaveLength(0);
});

test("a failed research again keeps the earlier score, and Retry researches again", async ({ page }: { page: Page }) => {
  const unscored = Object.values(FIXTURE_SAFETY).find((a) => a.score === null) as SafetyAssessment;
  const scored: SafetyAssessment = { ...unscored, score: 71, grade: "B", method: "ai_web_research", assessedAt: "2026-12-15T16:30:00.000Z" };
  const api = await run(page, {
    status: LIVE_STATUS,
    refreshedSafety: { [unscored.areaKey]: scored },
    refreshError: { status: 502, code: "ai_error", message: "The research failed." },
  });
  await settle(page);

  const row = page.getByTestId("area-row").filter({ hasText: "Millbrook" });
  await expect(row).toContainText("Not researched");
  await row.getByRole("button", { name: "Research again" }).click();

  // The assessment from before stays, next to the failure and its Retry button.
  await expect(row).toContainText("The research failed.");
  await expect(row).toContainText("Not researched");
  // The failed attempt may have been charged: the summary strip does not offer to repeat it in bulk.
  const safetyCell = page.locator('[data-stage="safety"]');
  await expect(safetyCell).toHaveAttribute("data-state", "done");
  await expect(safetyCell.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await row.getByRole("button", { name: "Retry" }).click();

  await expect(row.getByTitle("Grade B")).toBeVisible();
  const calls = api.safetyCalls.filter((c) => c.key === unscored.areaKey);
  expect(calls).toEqual([
    { key: unscored.areaKey, refresh: false, replaces: null },
    { key: unscored.areaKey, refresh: true, replaces: unscored.assessedAt },
    { key: unscored.areaKey, refresh: true, replaces: unscored.assessedAt },
  ]);
});

test("analyze error shows a retry that works; transient errors retry once automatically", async ({ page }: { page: Page }) => {
  const api = await run(page, {
    analyzeErrors: { "sample:fx-1": [{ status: 502, code: "upstream_error" }, { status: 502, code: "upstream_error" }] },
  });
  await settle(page);
  const card = page.locator('[data-listing="sample:fx-1"]');
  await expect(card).toHaveAttribute("data-status", "failed");
  expect(api.analyzeRequests.filter((r) => r.id === "sample:fx-1")).toHaveLength(2);

  await card.getByRole("button", { name: "Retry" }).click();
  await expect(card).toHaveAttribute("data-status", "analyzed");
  expect(api.analyzeRequests.filter((r) => r.id === "sample:fx-1")).toHaveLength(3);
});

test("rate limits wait and retry; refusals do not retry", async ({ page }: { page: Page }) => {
  const api = await run(page, {
    analyzeErrors: {
      "sample:fx-8": [{ status: 429, code: "rate_limited", retryAfterSeconds: 1 }],
      "sample:fx-1": [{ status: 422, code: "ai_refused" }],
    },
  });
  await settle(page);
  await expect(page.locator('[data-listing="sample:fx-8"]')).toHaveAttribute("data-status", "analyzed");
  expect(api.analyzeRequests.filter((r) => r.id === "sample:fx-8")).toHaveLength(2);
  const refused = page.locator('[data-listing="sample:fx-1"]');
  await expect(refused).toHaveAttribute("data-status", "declined");
  await expect(refused).toContainText("The AI declined to analyze this listing");
  expect(api.analyzeRequests.filter((r) => r.id === "sample:fx-1")).toHaveLength(1);
});

test("missing AI key stops the queue and explains the setup", async ({ page }: { page: Page }) => {
  const notConfigured = Object.fromEntries(
    ["1", "3", "4", "8", "9", "11", "12", "13"].map((n) => [`sample:fx-${n}`, [{ status: 400, code: "not_configured" as const, message: "No analysis key is configured." }]]),
  );
  const api = await run(page, { analyzeErrors: notConfigured });
  await expect(page.getByRole("alert").filter({ hasText: "AI analysis is unavailable right now" })).toBeVisible();
  await settle(page);
  // Concurrency is 2, so at most two calls were in flight when the first one failed.
  expect(api.analyzeRequests.length).toBeLessThanOrEqual(2);
  await expect(funnel(page, "analyzed")).toHaveText("0");
});

test("money guard: five automatic analyses, then an explicit button", async ({ page }: { page: Page }) => {
  const api = await run(page);
  await settle(page);
  expect(api.analyzeRequests).toHaveLength(5);

  const guard = page.getByTestId("money-guard");
  await expect(guard).toContainText("stops after 5 properties");
  const button = guard.getByRole("button", { name: "Analyze 3 more properties" });
  await expect(button).toBeVisible();
  await button.click();
  await expect(funnel(page, "analyzed")).toHaveText("8");
  expect(api.analyzeRequests).toHaveLength(8);
  await expect(page.getByTestId("money-guard")).toHaveCount(0);
});

test("a filter change after the run never analyzes automatically", async ({ page }: { page: Page }) => {
  const api = await run(page);
  await settle(page);
  await page.getByLabel("Highway buffer").fill("100");
  await page.waitForTimeout(500);
  expect(api.analyzeRequests).toHaveLength(5);
});

test("retrying the road and rail check makes the pending listing eligible", async ({ page }: { page: Page }) => {
  const api = await run(page);
  await settle(page);
  await page.getByTestId("waiting-row").getByRole("button", { name: /Retry road and rail check/ }).click();
  await expect(funnel(page, "eligible")).toHaveText("9");
  await expect(page.getByTestId("waiting-row")).toHaveCount(0);
  expect(api.calls.geo).toBe(2);
  // Listing became eligible after the cap was used: waits for the user.
  await expect(page.getByTestId("money-guard")).toContainText("Analyze 4 more properties");
});

test("Stop cancels work in flight", async ({ page }: { page: Page }) => {
  const api = await run(page, { delays: { ...FAST, safety: 800 } });
  // Wait until area research is in flight; on a fast server Stop could otherwise land before any area exists.
  await expect(page.getByTestId("area-row").first()).toContainText("Researching");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  const count = api.analyzeRequests.length;
  await page.waitForTimeout(1200);
  expect(api.analyzeRequests.length).toBe(count);
  await expect(page.getByTestId("area-row").first().getByRole("button", { name: "Retry" })).toBeVisible();
});

test("settings, overrides and analyses persist across a reload; no search runs by itself", async ({ page }: { page: Page }) => {
  const api = await run(page);
  await settle(page);
  expect(api.analyzeRequests).toHaveLength(5);

  await page.getByLabel("ZIP code").fill("44060");
  await page.getByLabel("Minimum area safety score").fill("70");
  await page.getByRole("radiogroup", { name: /Safety decision for Orchard Park/ }).getByText("Block", { exact: true }).click();

  await page.reload();
  await expect(page.getByLabel("ZIP code")).toHaveValue("44060");
  await expect(page.getByLabel("Minimum area safety score")).toHaveValue("70");
  await page.waitForTimeout(500);
  expect(api.calls.search).toBe(1); // restored, not re-run
  await expect(cards(page)).toHaveCount(0);

  // Searching again: the five analyses come from localStorage, never the model.
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.locator('[data-status="analyzed"]').first()).toBeVisible();
  await settle(page);
  const secondRunIds = api.analyzeRequests.slice(5).map((r) => r.id);
  const firstRunIds = api.analyzeRequests.slice(0, 5).map((r) => r.id);
  for (const id of secondRunIds) expect(firstRunIds).not.toContain(id);
  await expect(page.getByTestId("area-row").filter({ hasText: "Orchard Park" })).toContainText("Blocked by you");
});

test("a changed listing is flagged and re-analyzed only on request", async ({ page }: { page: Page }) => {
  const api = await run(page, { cachedAnalyses: ["sample:fx-8"] });
  await settle(page);
  const card = page.locator('[data-listing="sample:fx-8"]');
  await expect(card).toContainText("Listing changed since this analysis");
  expect(api.analyzeRequests.filter((r) => r.id === "sample:fx-8")).toHaveLength(0);
  await card.getByRole("button", { name: "Re-analyze" }).click();
  await expect.poll(() => api.analyzeRequests.filter((r) => r.id === "sample:fx-8" && r.force).length).toBe(1);
});

test("removed listings are grouped by first reason and list every reason in words", async ({ page }: { page: Page }) => {
  await run(page);
  await settle(page);
  const list = page.getByTestId("removed-list");
  await expect(list).not.toHaveAttribute("open", "");
  await list.locator("summary").click();
  await expect(list.getByTestId("removed-row")).toHaveCount(5);
  await expect(list.getByRole("region", { name: /unsafe area/i })).toHaveCount(1);
  await expect(list).toContainText("412 ft from I 90");
  await expect(list).toContainText("inside the 500 ft highway buffer");
  // Rail at 1,380 ft against a 2,000 ft buffer.
  await expect(list).toContainText("1,380 ft from Lakeshore rail line (main line)");
  // A listing removed for safety also shows its road and rail reasons.
  const multi = list.getByTestId("removed-row").filter({ hasText: "301 Rail Yard Ln" });
  await expect(multi.locator("ul li")).toHaveCount(3);
  await expect(multi).toContainText("below your minimum");
});

test("property detail shows the labelled strengths and weaknesses and photo references", async ({ page }: { page: Page }) => {
  await run(page);
  await settle(page);
  await page.locator('[data-listing="sample:fx-8"]').getByRole("button", { name: /7720 Gulf Stream Way #B6/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  for (const group of ["location", "property", "unit"]) {
    const g = dialog.getByTestId(`sw-${group}`);
    await expect(g.getByText("Strengths", { exact: false }).first()).toBeVisible();
    await expect(g.getByText("Weaknesses", { exact: false }).first()).toBeVisible();
  }
  await expect(dialog.getByRole("heading", { name: /Location/ })).toBeVisible();
  await expect(dialog.getByText(/Photo 1 of/)).toBeVisible();
  await dialog.getByRole("button", { name: "Show photo 3" }).first().click();
  await expect(dialog.getByText(/Photo 3 of/)).toBeVisible();
  await expect(dialog.getByText("About this analysis")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
});

test("facts missing from the search copy come from the analysis's listing", async ({ page }: { page: Page }) => {
  const id = "sample:fx-8";
  const full = FIXTURE_SEARCH.listings.find((i) => i.listing.id === id)!;
  const thin = { ...full, listing: { ...full.listing, yearBuilt: null, hoaFeeMonthly: null, taxAnnual: null, description: null } };
  const listings = FIXTURE_SEARCH.listings.map((i) => (i.listing.id === id ? thin : i));
  const enriched = {
    ...fixtureAnalysisFor(thin),
    listing: {
      ...full.listing,
      yearBuilt: 1987,
      hoaFeeMonthly: 412,
      taxAnnual: 2900,
      description: "Detail description from the full listing record.",
      lastSoldDate: "2017-02-22",
      lastSoldPrice: 112_000,
      valueEstimate: { value: 173_000, low: 157_400, high: 188_600, providers: 3 },
      history: [
        { date: "2026-11-02", event: "Listed", price: 214_000 },
        { date: "2017-02-22", event: "Sold", price: 112_000 },
      ],
      notices: ["55+ community"],
      dataSheet: ["Heating: gas; forced air", "HOA covers: water; <b>trash</b>"],
    },
  };
  const api = await mockApi(page, { delays: FAST, listings });
  await page.route("**/api/analyze", async (route) => {
    const body = route.request().postDataJSON() as { item: { listing: { id: string } } };
    if (body.item.listing.id !== id) return route.fallback();
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ analysis: enriched, cached: false }) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await settle(page);
  expect(api.calls.search).toBeGreaterThan(0);

  const card = page.locator(`[data-listing="${id}"]`);
  await expect(card.getByText("Built 1987")).toBeVisible();
  await expect(card.getByText("$412")).toBeVisible();
  await expect(card.getByText("55+ community")).toBeVisible();

  await card.getByRole("button", { name: /7720 Gulf Stream Way #B6/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("1987")).toBeVisible();
  await expect(dialog.getByText("$412/mo")).toBeVisible();
  await expect(dialog.getByText("$2,900/yr")).toBeVisible();
  await expect(dialog.getByText("Detail description from the full listing record.")).toBeVisible();
  await expect(dialog.getByText("$112,000, Feb 22, 2017")).toBeVisible();
  await expect(dialog.getByText("$173,000")).toBeVisible();
  await expect(dialog.getByText("$157,400 to $188,600, 3 providers")).toBeVisible();
  await expect(dialog.getByTestId("listing-notices").getByText("55+ community")).toBeVisible();
  const history = dialog.getByTestId("price-history");
  await expect(history.getByRole("row")).toHaveCount(3);
  await expect(history.getByText("Nov 2, 2026")).toBeVisible();
  // The search copy has no history, so the table says which day's record it is.
  await expect(dialog.getByTestId("price-history-as-of")).toContainText("As recorded when this listing was analyzed");
  const sheet = dialog.getByTestId("data-sheet");
  await expect(sheet.getByText("Listing data sheet (2 lines)")).toBeVisible();
  await sheet.getByText("Listing data sheet").click();
  await expect(sheet.getByText("HOA covers: water; <b>trash</b>")).toBeVisible();
  await expect(dialog.getByTestId("earlier-analysis-note")).toHaveCount(0);
});

test("an analysis from the earlier version says so, shows its photo figures and can be redone", async ({ page }: { page: Page }) => {
  const id = "sample:fx-8";
  const item = FIXTURE_SEARCH.listings.find((i) => i.listing.id === id)!;
  const earlier = {
    ...fixtureAnalysisFor(item),
    listing: { ...item.listing, photoCount: 31 },
    method: "claude",
    model: "claude-opus-5-5",
    promptVersion: "analysis-v1",
    photosFailed: 2,
    photoLargestEdgePx: 1536,
  };
  const redone = { ...earlier, promptVersion: "analysis-v2", analyzedAt: new Date(Date.parse(earlier.analyzedAt) + 60_000).toISOString() };
  await mockApi(page, { delays: FAST });
  const forced: boolean[] = [];
  await page.route("**/api/analyze", async (route) => {
    const body = route.request().postDataJSON() as { item: { listing: { id: string } }; force?: boolean };
    if (body.item.listing.id !== id) return route.fallback();
    forced.push(body.force === true);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ analysis: body.force ? redone : earlier, cached: false }) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await settle(page);

  await page.locator(`[data-listing="${id}"]`).getByRole("button", { name: /7720 Gulf Stream Way #B6/ }).click();
  const dialog = page.getByRole("dialog");
  const photos = dialog.getByTestId("photos-reviewed");
  await expect(photos).toContainText(`of 31 in the listing; 2 could not be loaded; largest 1,536 px`);
  const note = dialog.getByTestId("earlier-analysis-note");
  await expect(note).toContainText("earlier version of the app");
  await note.getByRole("button", { name: "Analyze again" }).click();
  await expect(note).toHaveCount(0);
  expect(forced).toEqual([false, true]);
});

test("search failure shows an error with a retry", async ({ page }: { page: Page }) => {
  await mockApi(page, { searchError: { status: 502, code: "upstream_error", message: "The listings source is unavailable." } });
  await page.goto("/");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The search failed" })).toContainText("The listings source is unavailable.");
  await expect(page.getByRole("button", { name: /Try again/ })).toBeVisible();
});

test("search form validates input", async ({ page }: { page: Page }) => {
  await mockApi(page);
  await page.goto("/");
  await page.getByLabel("ZIP code").fill("12");
  await expect(page.getByText("Enter a 5-digit ZIP code.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Search", exact: true })).toBeDisabled();
});

test("an invalid signature is not retried and asks the user to search again", async ({ page }: { page: Page }) => {
  const sig = Object.fromEntries(
    ["1", "3", "4", "8", "9", "11", "12", "13"].map((n) => [`sample:fx-${n}`, [{ status: 400, code: "invalid_signature" as const }, { status: 400, code: "invalid_signature" as const }]]),
  );
  const api = await run(page, { analyzeErrors: sig });
  await expect(page.getByRole("alert").filter({ hasText: "These search results are out of date. Search again." })).toBeVisible();
  await settle(page);
  expect(api.analyzeRequests.length).toBeLessThanOrEqual(2);
  await page.getByRole("button", { name: "Search again" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "out of date" })).toHaveCount(0);
  await expect.poll(() => api.calls.search).toBe(2);
});

test("cost estimate before a run and a running total after", async ({ page }: { page: Page }) => {
  await mockApi(page, { delays: FAST, status: LIVE_STATUS });
  await page.goto("/");
  await expect(page.getByTestId("cost-hint")).toContainText("Estimate");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await settle(page);
  await expect(page.getByTestId("funnel-analyzed-extra")).toContainText("Spent this session: about $0.70");
  await expect(page.getByTestId("cost-hint")).toHaveCount(0);
});

test("the AI-not-configured banner shows the server's own message", async ({ page }: { page: Page }) => {
  await run(page, {
    analyzeErrors: Object.fromEntries(
      ["1", "3", "4", "8", "9", "11", "12", "13"].map((n) => [`sample:fx-${n}`, [{ status: 400, code: "not_configured" as const, message: "The daily analysis limit is reached." }]]),
    ),
  });
  await expect(page.getByRole("alert").filter({ hasText: "The daily analysis limit is reached." })).toBeVisible();
});

test("a search while analyses are paused starts nothing when the pause ends, until asked", async ({ page }: { page: Page }) => {
  const paused: AppStatus = {
    ...LIVE_STATUS,
    ai: { ...LIVE_STATUS.ai, blockedReason: "Property analysis is paused for about 9 more minutes because 3 attempts in a row failed.", recheckAfterSeconds: null },
  };
  let status = paused;
  const api = await run(page, { status: () => status });
  const banner = page.getByRole("alert").filter({ hasText: "AI analysis is unavailable right now" });
  await expect(banner).toContainText("paused for about 9 more minutes");
  await settle(page);
  await expect(funnel(page, "eligible")).toHaveText("8");
  expect(api.analyzeRequests).toHaveLength(0);

  const guard = page.getByTestId("money-guard");
  await expect(guard).toContainText("AI analysis is unavailable right now");
  const button = guard.getByRole("button", { name: "Analyze 8 more properties" });
  await expect(button).toBeDisabled();

  // The pause has ended: the page learns it, and still waits to be asked.
  status = LIVE_STATUS;
  await banner.getByRole("button", { name: "Check again" }).click();
  await expect(banner).toHaveCount(0);
  await expect(button).toBeEnabled();
  await expect(guard).toContainText("start only when you ask");
  await page.waitForTimeout(500);
  expect(api.analyzeRequests).toHaveLength(0);

  await button.click();
  await expect(funnel(page, "analyzed")).toHaveText("8");
  expect(api.analyzeRequests).toHaveLength(8);
});

test("every filter control is reachable at a short viewport", async ({ page }: { page: Page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await mockApi(page);
  await page.goto("/");
  await page.getByLabel("Rail buffer").scrollIntoViewIfNeeded();
  await expect(page.getByLabel("Rail buffer")).toBeInViewport();
});

test("the decision control stays visible in the areas table", async ({ page }: { page: Page }) => {
  await run(page);
  await settle(page);
  const group = page.getByRole("radiogroup", { name: /Safety decision for Maple Ridge/ });
  await group.scrollIntoViewIfNeeded();
  await expect(group).toBeInViewport({ ratio: 1 });
});

// ---- the realtor's list -------------------------------------------------------

test("a property on the realtor's list carries the Realtor pick tag, and others do not", async ({ page }: { page: Page }) => {
  await run(page);
  await settle(page);
  const pick = page.locator('[data-listing="sample:fx-3"]');
  const tag = pick.getByTestId("realtor-pick-tag");
  await expect(tag).toHaveText("Realtor pick");
  await expect(tag).toHaveAttribute("title", "On the list your realtor shared: Lakeshore condos");
  // It is the first tag in the row.
  await expect(pick.getByTestId("realtor-pick-tag").locator("xpath=following-sibling::span").first()).toContainText("Condo");
  await expect(page.locator('[data-listing="sample:fx-8"]').getByTestId("realtor-pick-tag")).toHaveCount(0);
  // Picks are analyzed first, so the one that passes every check has its analysis.
  await expect(pick.getByTestId("card-deal")).toBeVisible();
});

test("a listing waiting on checks keeps its Realtor pick tag", async ({ page }: { page: Page }) => {
  await run(page);
  await settle(page);
  const row = page.getByTestId("waiting-row");
  await expect(row).toContainText("45 Granite Rd");
  await expect(row.getByTestId("realtor-pick-tag")).toHaveText("Realtor pick");
});

test("a realtor pick removed by a filter says so and why", async ({ page }: { page: Page }) => {
  await run(page);
  await settle(page);
  const list = page.getByTestId("removed-list");
  await list.locator("summary").click();
  const row = list.getByTestId("removed-row").filter({ hasText: "14 Foundry St" });
  await expect(row.getByTestId("realtor-pick-tag")).toBeVisible();
  await expect(row).toContainText("Your realtor suggested this property. It was removed:");
  await expect(row).toContainText("below your minimum");
  await expect(list.getByTestId("removed-row").filter({ hasText: "88 Shoreline Ct" }).getByTestId("realtor-pick-tag")).toHaveCount(0);

  // Opened from the removed list, the detail panel still says it.
  await row.getByRole("button", { name: /14 Foundry St/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("realtor-pick-facts")).toContainText("MLS # 5123478");
  await expect(dialog).toContainText("Your realtor suggested this property, but it was removed.");
});

test("the detail panel names the list and the MLS number", async ({ page }: { page: Page }) => {
  await run(page);
  await settle(page);
  await page.locator('[data-listing="sample:fx-3"]').getByRole("button", { name: /1450 Maple Ridge Blvd #208/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("realtor-pick-tag").first()).toBeVisible();
  await expect(dialog.getByTestId("realtor-pick-facts")).toContainText("Lakeshore condos, MLS # 5123456");
  // Found by the search too: nothing about a missing original listing.
  await expect(dialog.getByTestId("realtor-pick-facts")).not.toContainText("did not find it");
});

test("a property only the realtor's list has says so, and opens without a link to the original", async ({ page }: { page: Page }) => {
  const listings = FIXTURE_SEARCH.listings.map((item) =>
    item.listing.id === "sample:fx-4"
      ? { ...item, listing: { ...item.listing, source: "onehome" as const, url: null, realtorPick: { list: "Lakeshore condos", mlsNumber: "5123499" } } }
      : item,
  );
  await run(page, { listings });
  await settle(page);
  await page.locator('[data-listing="sample:fx-4"]').getByRole("button", { name: /1450 Maple Ridge Blvd #114/ }).click();
  const dialog = page.getByRole("dialog");
  const facts = dialog.getByTestId("realtor-pick-facts");
  await expect(facts).toContainText("MLS # 5123499");
  await expect(facts).toContainText("comes from the list your realtor shared");
  await expect(facts).toContainText("did not find it");
  await expect(dialog.getByRole("link", { name: /View original listing/ })).toHaveCount(0);
});

test("the realtor picks toggle narrows the ranked list and renumbers it", async ({ page }: { page: Page }) => {
  await run(page);
  await settle(page);
  const toggle = page.getByRole("checkbox", { name: "Realtor picks only (1)" });
  await expect(toggle).toBeVisible();
  await expect(page.getByTestId("realtor-only-toggle")).toBeVisible();
  await expect(cards(page)).toHaveCount(8);

  await toggle.check();
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first()).toContainText("1450 Maple Ridge Blvd");
  await expect(cards(page).first()).toContainText("#1");
  // The count of picks stays the same while the list is narrowed.
  await expect(page.getByRole("checkbox", { name: "Realtor picks only (1)" })).toBeChecked();

  await toggle.uncheck();
  await expect(cards(page)).toHaveCount(8);
});

test("the toggle is not offered when no listing is a realtor pick", async ({ page }: { page: Page }) => {
  const plain = FIXTURE_SEARCH.listings.map((item) => ({ ...item, listing: { ...item.listing, realtorPick: undefined } }));
  await run(page, { listings: plain });
  await settle(page);
  await expect(cards(page).first()).toBeVisible();
  await expect(page.getByTestId("realtor-only-toggle")).toHaveCount(0);
});

test("a short note says what became of the realtor's list", async ({ page }: { page: Page }) => {
  await run(page);
  await settle(page);
  const note = page.getByTestId("realtor-list-note");
  await expect(note).toContainText(
    "Realtor's list: 8 properties. 3 are for sale: 3 were also found by the search and are marked. Left out: 4 sold, 1 under contract or off the market. Read Dec 15, 2026.",
  );
});

test("a problem with the realtor's list is shown as a warning next to the older data in use", async ({ page }: { page: Page }) => {
  const list = { ...(FIXTURE_SEARCH.realtorList as RealtorListSummary), problem: "The realtor's portal could not be reached. Showing the copy read earlier." };
  await run(page, { realtorList: list });
  await settle(page);
  await expect(page.getByTestId("realtor-list-problem")).toContainText("could not be reached");
  await expect(page.getByTestId("realtor-list-summary")).toContainText("8 properties");
});

test("a list that could never be read shows only the problem", async ({ page }: { page: Page }) => {
  const list: RealtorListSummary = { fetchedAt: null, total: 0, forSale: 0, sold: 0, offMarket: 0, matched: 0, added: 0, dropped: 0, outOfArea: 0, problem: "The realtor's portal could not be reached." };
  await run(page, { realtorList: list });
  await settle(page);
  await expect(page.getByTestId("realtor-list-problem")).toBeVisible();
  await expect(page.getByTestId("realtor-list-summary")).toHaveCount(0);
});

test("no note appears when no realtor's list is set up", async ({ page }: { page: Page }) => {
  await run(page, { realtorList: null });
  await settle(page);
  await expect(cards(page).first()).toBeVisible();
  await expect(page.getByTestId("realtor-list-note")).toHaveCount(0);
});
