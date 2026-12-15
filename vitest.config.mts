import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "tests/unit/**/*.test.ts"],
    // Tests must never touch a real cache or real credentials.
    env: {
      NODE_ENV: "test",
      STORE: "memory",
    },
    testTimeout: 20_000,
  },
});
