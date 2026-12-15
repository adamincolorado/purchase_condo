#!/usr/bin/env python3
"""
Step 1 of 2 for data/geo/demo-candidates.json: a pool of plausible
residential coordinates taken from real Overture street geometry.

Each candidate sits 25 m to the side of the midpoint of a residential street
segment (roughly where a house or small building would stand), on the side
facing away from Lake Erie (south-ish), so no point lands in the lake. Points
closer than 15 m to any other mapped road, path or track are discarded.

Uses the same cached Overture download as build_pack.py (run that first).

  python3 scripts/geo/demo_candidate_pool.py --out /tmp/pool.json
  node scripts/geo/demo_candidates.mjs /tmp/pool.json          # step 2
"""
from __future__ import annotations

import argparse
import json
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_pack as bp  # noqa: E402  (same directory)

OFFSET_M = 25.0
MIN_CLEARANCE_M = 15.0
GRID_DEG = 0.002


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--release", default="2026-11-18.0")
    ap.add_argument("--max-miles", type=float, default=14.0)
    ap.add_argument("--samples", type=int, default=4000)
    ap.add_argument("--seed", type=int, default=44077)
    ap.add_argument("--cache-dir", default=os.path.expanduser("~/.cache/condo-scout-geo"))
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    lat0, lng0 = bp.DEFAULT_CENTER
    radius_m = 30 * bp.METERS_PER_MILE
    dlat = math.degrees((radius_m + 1500) / bp.EARTH_RADIUS_M)
    dlng = dlat / math.cos(math.radians(lat0 + dlat))
    table = bp.fetch_segments(args.release, (lng0 - dlng, lat0 - dlat, lng0 + dlng, lat0 + dlat), args.cache_dir, 12)
    max_m = args.max_miles * bp.METERS_PER_MILE

    residential = []
    grid: dict[tuple[int, int], list[list[tuple[float, float]]]] = {}
    for batch in table.to_batches(20_000):
        for row in batch.to_pylist():
            if row["subtype"] not in ("road", "rail"):
                continue
            coords = bp.parse_wkb_linestring(row["geometry"])
            if bp.haversine_m(lat0, lng0, coords[0][1], coords[0][0]) > max_m + 3000:
                continue
            for x, y in coords:
                grid.setdefault((int(y // GRID_DEG), int(x // GRID_DEG)), []).append(coords)
            name = (row["names"] or {}).get("primary")
            if row["subtype"] == "road" and row["class"] == "residential" and row["subclass"] is None and name:
                residential.append((row["id"], name, coords))

    rng = random.Random(args.seed)
    rng.shuffle(residential)
    pool = []
    for seg_id, name, coords in residential:
        if len(pool) >= args.samples:
            break
        cum = bp.cumulative_lengths(coords)
        if cum[-1] < 80:
            continue  # too short to have a meaningful midpoint lot
        mid = bp.sub_line(coords, cum, 0.5, 0.5 + 1e-6)
        (mx, my), (nx, ny) = mid[0], mid[-1]
        kx = math.radians(1) * bp.EARTH_RADIUS_M * math.cos(math.radians(my))
        ky = math.radians(1) * bp.EARTH_RADIUS_M
        dx, dy = (nx - mx) * kx, (ny - my) * ky
        norm = math.hypot(dx, dy)
        if norm == 0:
            continue
        px, py = dy / norm, -dx / norm  # unit perpendicular
        if py > 0 or (py == 0 and px > 0):
            px, py = -px, -py  # face south, away from the lake
        lng = mx + px * OFFSET_M / kx
        lat = my + py * OFFSET_M / ky
        if bp.haversine_m(lat0, lng0, lat, lng) > max_m:
            continue
        # Clearance from every mapped way except the street itself (checked at 15 m < 25 m offset anyway).
        too_close = False
        gy, gx = int(lat // GRID_DEG), int(lng // GRID_DEG)
        for cy in (gy - 1, gy, gy + 1):
            for cx in (gx - 1, gx, gx + 1):
                for line in grid.get((cy, cx), []):
                    if bp.min_dist_to_center_m(line, (lat, lng)) < MIN_CLEARANCE_M:
                        too_close = True
                        break
                if too_close:
                    break
            if too_close:
                break
        if too_close:
            continue
        pool.append({
            "lat": round(lat, 6),
            "lng": round(lng, 6),
            "street": name,
            "overtureSegment": seg_id,
            "distanceMiles": round(bp.haversine_m(lat0, lng0, lat, lng) / bp.METERS_PER_MILE, 2),
        })

    with open(args.out, "w") as fh:
        json.dump({"release": args.release, "center": {"lat": lat0, "lng": lng0}, "offsetM": OFFSET_M, "pool": pool}, fh)
    print(f"{len(pool)} candidates written to {args.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
