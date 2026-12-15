#!/usr/bin/env node
/**
 * Print the nearest roads and rail line from the bundled pack.
 *
 *   node scripts/geo/probe.mjs 41.7245,-81.2457 [41.70,-81.30 ...] [--json] [--radius-ft=3300]
 *
 * Requires Node >= 22.18 (built-in TypeScript type stripping); no npm packages.
 */
import { LIMITS, loadPack, lookup } from "./engine.mjs";

const args = process.argv.slice(2);
const json = args.includes("--json");
const radiusArg = args.find((a) => a.startsWith("--radius-ft="));
const radiusFt = radiusArg ? Number(radiusArg.split("=")[1]) : LIMITS.geoSearchRadiusFt;
const points = args
  .filter((a) => !a.startsWith("--"))
  .map((a) => {
    const [lat, lng] = a.split(",").map(Number);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      console.error(`Not a "lat,lng" pair: ${a}`);
      process.exit(2);
    }
    return { lat, lng };
  });
if (points.length === 0 || !Number.isFinite(radiusFt) || radiusFt <= 0) {
  console.error("usage: node scripts/geo/probe.mjs <lat,lng> [<lat,lng> ...] [--json] [--radius-ft=N]");
  process.exit(2);
}

const t0 = performance.now();
const pack = loadPack();
const loadMs = performance.now() - t0;
const results = points.map((p) => ({ ...p, ...lookup(pack, p.lat, p.lng, radiusFt) }));

if (json) {
  console.log(JSON.stringify({ pack: pack.meta, radiusFt, results }, null, 2));
} else {
  const m = pack.meta;
  console.log(
    `pack: Overture ${m.overtureRelease}, OSM ${m.osmSnapshot}, ${m.radiusMiles} mi around ${m.center.lat},${m.center.lng}; ` +
      `${pack.lines.count} lines, loaded in ${loadMs.toFixed(0)} ms; search radius ${radiusFt} ft`,
  );
  const describe = (f) =>
    `${String(f.distanceFt).padStart(5)} ft  ${[f.name, f.ref && `(${f.ref})`].filter(Boolean).join(" ") || "(unnamed)"}` +
    `${f.detail ? `  [${f.detail}]` : ""}${f.osmId ? `  osm way ${f.osmId}` : ""}  at ${f.nearestPoint.lat},${f.nearestPoint.lng}`;
  for (const r of results) {
    console.log(`\n${r.lat},${r.lng}${r.covered ? "" : "  ** NOT COVERED: the app would use Overpass here; pack data near the edge may be incomplete **"}`);
    for (const kind of ["motorway", "trunk", "primary", "secondary"]) {
      console.log(`  ${kind.padEnd(10)}${r.roads[kind] ? describe(r.roads[kind]) : "  none in range"}`);
    }
    console.log(`  ${"rail".padEnd(10)}${r.rail ? describe(r.rail) : "  none in range"}`);
  }
}
