import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // The road and rail map pack is read from disk at run time, which file
  // tracing cannot see; without this it would be missing from the deployed functions.
  outputFileTracingIncludes: {
    "/api/geo": ["./data/geo/pack.json.gz"],
    "/api/status": ["./data/geo/pack.json.gz"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
