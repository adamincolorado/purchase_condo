/**
 * Loads the app's bundled-pack engine (src/lib/geo/*.ts) into plain Node, so
 * the scripts here compute exactly what the app computes.
 *
 * Node >= 22.18 strips TypeScript types natively. The app's modules import
 * each other without file extensions (bundler style), which Node's ESM
 * resolver rejects, so a tiny resolve hook retries relative specifiers with
 * ".ts" appended. No dependencies.
 */
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const hook = `
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
    const relative = specifier.startsWith("./") || specifier.startsWith("../");
    if (relative && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + ".ts", context);
    throw error;
  }
}
// Tell Node these are ES modules up front (the project has no "type": "module"),
// which avoids a reparse warning per file.
export async function load(url, context, next) {
  if (url.endsWith(".ts")) return next(url, { ...context, format: "module-typescript" });
  return next(url, context);
}`;
register("data:text/javascript," + encodeURIComponent(hook));

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

const [pack, proximity, defaults] = await Promise.all([
  load("src/lib/geo/pack.ts"),
  load("src/lib/geo/proximity.ts"),
  load("src/lib/defaults.ts"),
]);

export const { LIMITS, FEET_PER_METER } = defaults;

/** Load the committed pack (or another pack file). */
export function loadPack(path = join(ROOT, pack.PACK_RELATIVE_PATH)) {
  return pack.loadPackFile(path);
}

/** Same lookup the app runs: nearest feature per class within the search radius, plus coverage. */
export function lookup(loaded, lat, lng, radiusFt = LIMITS.geoSearchRadiusFt) {
  const covered = pack.isCoveredByPack(loaded, lat, lng, radiusFt / FEET_PER_METER);
  return { covered, ...proximity.nearestFeatures(loaded.index, loaded.lines, lat, lng, radiusFt) };
}
