import { defineConfig } from "@playwright/test";

const externalBase = process.env.E2E_BASE_URL;

/**
 * End-to-end tests drive the real page. `pipeline.spec.ts` mocks every /api/* call from the
 * fixtures; `real-backend.spec.ts` uses the real routes in demo mode (it skips itself otherwise).
 * Set E2E_BASE_URL to use a server you already run; otherwise a dev server starts on port 3100.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: /.*\.spec\.ts/,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: externalBase ?? "http://localhost:3100",
    trace: "off",
    viewport: { width: 1440, height: 900 },
  },
  webServer: externalBase
    ? undefined
    : {
        command: "npm run dev -- -p 3100",
        url: "http://localhost:3100",
        reuseExistingServer: true,
        timeout: 120_000,
        // Demo mode whatever .env.local holds: no paid calls, no password page, a throwaway cache.
        env: {
          LISTINGS_PROVIDER: "sample",
          RAPIDAPI_KEY: "",
          ANTHROPIC_API_KEY: "",
          APP_PASSWORD: "",
          STORE_DIR: ".data/e2e-cache",
        },
      },
});
