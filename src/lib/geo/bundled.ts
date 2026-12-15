/**
 * Process-wide, lazily loaded bundled pack (source A).
 *
 * The pack is read with fs from `data/geo/pack.json.gz` relative to the
 * project root (process.cwd(), which is also the root inside a Vercel
 * function). next.config.ts also lists the file in
 * `outputFileTracingIncludes` for the routes that use this module, so it is
 * deployed with them; if it were ever missing, every point would fall
 * through to Overpass (with a logged error), which is slow but still correct.
 */
import { join } from "node:path";
import { errorMessage } from "../util/async";
import { loadPackFile, type BundledPack } from "./pack";

export type PackState = { ok: true; pack: BundledPack } | { ok: false; error: string };

const globalForPack = globalThis as unknown as { __condoScoutGeoPack?: PackState };

/** Load once per process; a failure is remembered too (and logged once) so it is not retried per request. */
export function getBundledPack(): PackState {
  if (!globalForPack.__condoScoutGeoPack) {
    // Keep these path segments as literals (same file as PACK_RELATIVE_PATH): the
    // bundler then traces exactly this file instead of the whole project.
    const path = join(process.cwd(), "data", "geo", "pack.json.gz");
    try {
      globalForPack.__condoScoutGeoPack = { ok: true, pack: loadPackFile(path) };
    } catch (error) {
      const message = errorMessage(error);
      console.error(`[geo] bundled map pack unavailable (${path}): ${message}`);
      globalForPack.__condoScoutGeoPack = { ok: false, error: message };
    }
  }
  return globalForPack.__condoScoutGeoPack;
}

/** Test hook: inject a pack (or a failure), or clear to reload from disk. */
export function setBundledPackForTests(state: PackState | undefined): void {
  globalForPack.__condoScoutGeoPack = state;
}
