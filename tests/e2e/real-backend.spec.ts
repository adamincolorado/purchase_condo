import { test, expect, type Page } from "@playwright/test";

/**
 * No mocks: drives the real page against the real API routes in demo mode.
 * Independent of exact counts. Skips itself when the server is not in demo mode,
 * because a live run would spend real money.
 */
test.describe.configure({ mode: "serial" });

const num = async (page: Page, id: string): Promise<number> => {
  const text = (await page.getByTestId(`funnel-${id}`).innerText()).replace(/[^\d]/g, "");
  return text === "" ? 0 : Number(text);
};

async function runFinished(page: Page) {
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0, { timeout: 150_000 });
}

test("demo run against the real backend", async ({ page, request }) => {
  test.setTimeout(240_000);
  const status = await request.get("/api/status");
  test.skip(!status.ok() || !(await status.json()).provider.isDemo, "needs a demo-mode server (a live run costs money)");

  const apiCalls: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith("/api/")) apiCalls.push(path);
  });
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/tile\.openstreetmap|ERR_|Failed to load resource/.test(m.text())) consoleErrors.push(m.text());
  });

  await page.goto("/");
  await expect(page.getByText("Demo mode:")).toBeVisible();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await runFinished(page);

  // The funnel adds up: found = removed by each filter + eligible + still pending.
  const found = await num(page, "found");
  expect(found).toBeGreaterThan(0);
  const removed = (await num(page, "safety")) + (await num(page, "highway")) + (await num(page, "rail"));
  let eligible = await num(page, "eligible");
  const waitingText = await page.locator('[data-stage="eligible"]').innerText();
  const pending = Number(/(\d+) still waiting/.exec(waitingText)?.[1] ?? 0);
  expect(removed + eligible + pending).toBe(found);

  // Every eligible property ends up analyzed (the money guard may ask for a go-ahead past the cap).
  const more = page.getByRole("button", { name: /^Analyze \d+ more propert/ });
  if (await more.isVisible()) {
    await more.click();
    await runFinished(page);
  }
  eligible = await num(page, "eligible");
  expect(eligible).toBeGreaterThan(0);
  await expect(page.getByTestId("funnel-analyzed")).toHaveText(String(eligible), { timeout: 60_000 });
  await expect(page.locator('[data-testid="result-card"][data-status="analyzed"]')).toHaveCount(eligible);

  // The detail view has strengths and weaknesses under Location, Property and Unit.
  await page.getByTestId("result-card").first().getByRole("heading", { level: 3 }).getByRole("button").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  for (const group of ["location", "property", "unit"]) {
    const g = dialog.getByTestId(`sw-${group}`);
    await expect(g).toBeVisible();
    await expect(g.locator("li").first()).toBeVisible();
  }
  await expect(dialog.getByText(/Strengths/).first()).toBeVisible();
  await expect(dialog.getByText(/Weaknesses/).first()).toBeVisible();
  await page.keyboard.press("Escape");

  // Changing the rail buffer re-filters with no network call.
  const before = apiCalls.length;
  const railBefore = await num(page, "rail");
  await page.getByLabel("Rail buffer").fill("0");
  await expect.poll(() => num(page, "rail")).toBeLessThanOrEqual(railBefore);
  await expect(page.getByTestId("funnel-rail")).toHaveText("0");
  expect(apiCalls.length).toBe(before);

  // Put the filters back (a reload would otherwise restore the changed buffer), then reload.
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect.poll(() => num(page, "rail")).toBe(railBefore);
  await page.reload();
  await expect(page.getByTestId("result-card")).toHaveCount(0);

  // Searching again restores the analyses from this browser: the model is not called again.
  const analyzeBefore = apiCalls.filter((p) => p === "/api/analyze").length;
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.locator('[data-testid="result-card"][data-status="analyzed"]').first()).toBeVisible({ timeout: 30_000 });
  await runFinished(page);
  await expect(page.locator('[data-testid="result-card"][data-status="analyzed"]')).toHaveCount(eligible);
  expect(apiCalls.filter((p) => p === "/api/analyze").length).toBe(analyzeBefore);
  expect(consoleErrors).toEqual([]);
});
