import { notFound } from "next/navigation";
import { PreviewClient } from "./preview-client";

/**
 * Development aid: the real page rendered from fixtures, with no network.
 * It shows made-up data, so it does not exist in a production build.
 */
export default function PreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PreviewClient />;
}
