import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Opt-in checks against the real services: `npm run test:live`.
 *
 * They are not part of `npm test`. They need network access, and the listings
 * and AI checks need keys and use a little quota or money (see the header of
 * tests/live/services.live.test.ts). Keys are read from the environment and
 * from .env.local, the same file `next dev` uses.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/live/**/*.live.test.ts"],
    env: {
      ...loadEnv("development", process.cwd(), ""),
      // Nothing is read from or written to a real cache, so every check really calls the service.
      STORE: "memory",
    },
    testTimeout: 300_000,
    fileParallelism: false,
  },
});
