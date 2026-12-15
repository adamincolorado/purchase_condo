#!/usr/bin/env node
/**
 * Step 2 of 2 for data/geo/demo-candidates.json: score the residential pool
 * from demo_candidate_pool.py with the app's own engine and pick a mix:
 *
 *   near_major_road  a motorway/trunk/primary road within 500 ft (but not closer than 100 ft)
 *   near_rail        rail within 2,000 ft, major roads farther than 600 ft
 *   clear            major roads farther than 1,000 ft and rail farther than 2,600 ft
 *
 * Most picks lie within 10 miles of the center, a few 10-14 miles out, and
 * picks are at least 500 m apart. Deterministic for a given pool.
 *
 *   node scripts/geo/demo_candidates.mjs <pool.json> [out.json]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIMITS, loadPack, lookup, ROOT } from "./engine.mjs";

const [poolPath, outPath = join(ROOT, "data/geo/demo-candidates.json")] = process.argv.slice(2);
if (!poolPath) {
  console.error("usage: node scripts/geo/demo_candidates.mjs <pool.json> [out.json]");
  process.exit(2);
}

const TARGETS = {
  near_major_road: { inner: 7, outer: 1 },
  near_rail: { inner: 9, outer: 1 },
  clear: { inner: 24, outer: 3 },
};
const MIN_SEPARATION_M = 500;
const MAJOR = ["motorway", "trunk", "primary"];

const pool = JSON.parse(readFileSync(poolPath, "utf8"));
const pack = loadPack();

function haversine(a, b) {
  const r = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * r) / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.sqrt(h));
}

function categorize(geo) {
  const major = Math.min(...MAJOR.map((k) => geo.roads[k]?.distanceFt ?? Infinity));
  const rail = geo.rail?.distanceFt ?? Infinity;
  if (major < 100) return null; // practically on the road: not a plausible home site
  if (major <= 500) return "near_major_road";
  if (rail <= 2000 && major > 600) return "near_rail";
  if (major > 1000 && rail > 2600) return "clear";
  return null;
}

const picked = [];
const counts = Object.fromEntries(Object.keys(TARGETS).map((k) => [k, { inner: 0, outer: 0 }]));
for (const c of pool.pool) {
  const geo = lookup(pack, c.lat, c.lng);
  if (!geo.covered) continue;
  const category = categorize(geo);
  if (!category) continue;
  const ring = c.distanceMiles <= 10 ? "inner" : "outer";
  if (counts[category][ring] >= TARGETS[category][ring]) continue;
  if (picked.some((p) => haversine(p, c) < MIN_SEPARATION_M)) continue;
  counts[category][ring]++;
  picked.push({ ...c, category, roads: geo.roads, rail: geo.rail });
}

const order = Object.keys(TARGETS);
picked.sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || a.distanceMiles - b.distanceMiles);
const out = {
  about:
    "Real residential coordinates near Painesville, OH (ZIP 44077) for FICTIONAL demo listings. Each point is 25 m to the side of the midpoint of a real residential street segment (Overture Maps). Nearest-feature distances were computed by the app's own engine on the bundled pack; only coordinates and distances are real.",
  generatedBy: "scripts/geo/demo_candidate_pool.py + scripts/geo/demo_candidates.mjs",
  overtureRelease: pack.meta.overtureRelease,
  dataDate: pack.meta.dataDate,
  attribution: pack.meta.attribution,
  center: pack.meta.center,
  searchRadiusFt: LIMITS.geoSearchRadiusFt,
  categories: {
    near_major_road: "motorway, trunk or primary road within 500 ft (not closer than 100 ft)",
    near_rail: "rail within 2,000 ft; motorway/trunk/primary farther than 600 ft",
    clear: "motorway/trunk/primary farther than 1,000 ft and rail farther than 2,600 ft",
  },
  candidates: picked.map((p, i) => ({
    id: `cand-${String(i + 1).padStart(2, "0")}`,
    category: p.category,
    lat: p.lat,
    lng: p.lng,
    distanceMiles: p.distanceMiles,
    nearStreet: p.street,
    roads: p.roads,
    rail: p.rail,
  })),
};
writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");
console.log(`${picked.length} candidates -> ${outPath}`);
console.log(JSON.stringify(counts));
