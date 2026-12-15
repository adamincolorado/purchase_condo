"use client";

import dynamic from "next/dynamic";

/**
 * The app reads localStorage and talks to the API, so it renders in the
 * browser only. The static page shell (header, title) is prerendered.
 */
const App = dynamic(() => import("./app"), {
  ssr: false,
  loading: () => (
    <p className="mx-auto max-w-[1600px] px-5 py-8 text-sm text-muted" role="status">
      Loading Condo Scout
    </p>
  ),
});

export function AppLoader() {
  return <App />;
}
