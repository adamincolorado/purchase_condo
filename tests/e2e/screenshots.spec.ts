import { test, type Page } from "@playwright/test";
import { FIXTURE_STATUS_DEMO, FIXTURE_STATUS_LIVE } from "../../src/fixtures";
import { mockApi } from "./mock-api";

/** Writes review screenshots when E2E_SHOTS_DIR is set; otherwise skipped. */
const dir = process.env.E2E_SHOTS_DIR;

test.describe("screenshots", () => {
  test.skip(!dir, "set E2E_SHOTS_DIR to write screenshots");
  test.use({ deviceScaleFactor: 2 });

  for (const [name, viewport] of [
    ["desktop", { width: 1440, height: 1000 }],
    ["phone", { width: 390, height: 844 }],
  ] as const) {
    test(`completed run and detail, ${name}`, async ({ page }: { page: Page }) => {
      await page.setViewportSize(viewport);
      await mockApi(page, { delays: { safety: 150, analyze: 80 } });
      await page.goto("/");
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await page.getByTestId("money-guard").waitFor();
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${dir}/${name}-run.png`, fullPage: true });
      await page.getByRole("button", { name: /^1450 Maple Ridge Blvd #208|Lake Breeze/ }).first().click();
      await page.getByRole("dialog").waitFor();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${dir}/${name}-detail.png` });
      const scroller = page.getByRole("dialog").locator("div.overflow-y-auto");
      await scroller.evaluate((el: HTMLElement) => (el.scrollTop = 700));
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${dir}/${name}-detail-2.png` });
    });

    test(`areas table on a real source, ${name}`, async ({ page }: { page: Page }) => {
      await page.setViewportSize(viewport);
      await mockApi(page, {
        status: { ...FIXTURE_STATUS_LIVE, limits: FIXTURE_STATUS_DEMO.limits, auth: { enabled: false } },
        delays: { safety: 150, analyze: 80 },
      });
      await page.goto("/");
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await page.getByTestId("money-guard").waitFor();
      const areas = page.locator("section[aria-labelledby='areas-title']");
      // Open the area that has no score, where researching again is offered.
      await areas.getByRole("button", { name: /Millbrook/ }).click();
      await areas.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await areas.screenshot({ path: `${dir}/${name}-areas.png` });
    });
  }
});
