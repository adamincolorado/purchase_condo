#!/usr/bin/env python3
"""
Build the bundled road/rail data pack used by src/lib/geo (source A).

What it does
  1. Picks an Overture Maps release (newest by default) from the public bucket
     `overturemaps-us-west-2` and reads only the GeoParquet row groups of
     `theme=transportation/type=segment` whose bbox statistics overlap the
     coverage area (HTTP range requests, anonymous, no AWS SDK needed).
  2. Keeps major roads (motorway/trunk/primary/secondary and their `link`
     ramps) and in-service rail (`standard_gauge` = OSM railway=rail,
     `light_rail`). Overture segments are linearly referenced: one segment can
     be built from several OSM ways and carry flags (abandoned, disused, ...)
     on parts of its length. Each segment is split at every relevant `between`
     boundary so every stored piece has exactly one OSM way id, one name and
     one set of route refs.
  3. Enriches rail pieces with the original OSM tags (usage, service,
     operator) from the OpenStreetMap public dataset on AWS
     (`osm-pds/planet/planet-latest.orc`), because Overture does not carry
     whether a track is a main line, a spur or a yard. Skip with
     --skip-osm-tags; rail detail then falls back to Overture's freight /
     passenger flags.
  4. Simplifies each polyline (Douglas-Peucker, 0.5 m tolerance in local
     metres), quantizes to 1e-6 degrees (<= 0.11 m) and writes a gzipped JSON
     pack plus a stats file. No feature is dropped by simplification.

Usage
  pip install pyarrow
  python3 scripts/geo/build_pack.py                     # newest release, 30 mi
  python3 scripts/geo/build_pack.py --release 2026-11-18.0 --radius-miles 30

Downloads are cached in --cache-dir (default ~/.cache/condo-scout-geo), so a
re-run with the same release does not download again. The pack documents the
Overture release, the OSM snapshot date and the ORC file used.

Data licences: OpenStreetMap data is (c) OpenStreetMap contributors, ODbL 1.0.
Overture transportation data is distributed by the Overture Maps Foundation
under ODbL 1.0.
"""
from __future__ import annotations

import argparse
import bisect
import concurrent.futures as cf
import datetime as dt
import gzip
import hashlib
import io
import json
import math
import os
import re
import ssl
import struct
import sys
import threading
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass, field

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.orc as orc
import pyarrow.parquet as pq

OVERTURE_BASE = "https://overturemaps-us-west-2.s3.amazonaws.com/"
OSM_ORC_URL = "https://osm-pds.s3.amazonaws.com/planet/planet-latest.orc"

DEFAULT_CENTER = (41.7079, -81.199)  # ZIP 44077, Painesville OH
EARTH_RADIUS_M = 6_371_008.8
METERS_PER_MILE = 1609.344
SIMPLIFY_TOLERANCE_M = 0.5
SCALE = 1_000_000  # 1e-6 degree quantization

ROAD_CLASSES = ("motorway", "trunk", "primary", "secondary")
# Overture rail classes that correspond to OSM railway=rail / railway=light_rail.
RAIL_CLASSES = {"standard_gauge": "rail", "light_rail": "light_rail"}
RAIL_OUT_OF_SERVICE_FLAGS = {"is_abandoned", "is_disused", "is_under_construction"}
# Roads flagged as under construction are KEPT (marked in `detail`): in this
# area they are mostly open roads being rebuilt (e.g. the Cleveland Innerbelt),
# and a road being built next to a home matters to a buyer. Abandoned ones go.
ROAD_OUT_OF_SERVICE_FLAGS = {"is_abandoned"}

ATTRIBUTION = "© OpenStreetMap contributors (ODbL) and Overture Maps Foundation"

SEGMENT_COLUMNS = [
    "id", "names", "subtype", "class", "subclass", "subclass_rules",
    "routes", "road_flags", "rail_flags", "sources", "geometry", "bbox",
]

_SSL = ssl.create_default_context()  # honours SSL_CERT_FILE


# ---------------------------------------------------------------------------
# HTTP helpers (stdlib only; urllib honours HTTPS_PROXY)
# ---------------------------------------------------------------------------

def http_get(url: str, headers: dict[str, str] | None = None, timeout: int = 120) -> bytes:
    last: Exception | None = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers=headers or {})
            with urllib.request.urlopen(req, context=_SSL, timeout=timeout) as resp:
                return resp.read()
        except Exception as exc:  # network hiccups: retry with backoff
            last = exc
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"GET {url} failed: {last}")


def http_head(url: str) -> dict[str, str]:
    req = urllib.request.Request(url, method="HEAD")
    with urllib.request.urlopen(req, context=_SSL, timeout=60) as resp:
        return {k.lower(): v for k, v in resp.headers.items()}


class HttpRangeFile(io.RawIOBase):
    """Seekable read-only file over HTTP range requests, for pyarrow readers."""

    def __init__(self, url: str, size: int):
        super().__init__()
        self.url, self.size, self.pos = url, size, 0

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.pos

    def seek(self, offset: int, whence: int = 0) -> int:
        base = {0: 0, 1: self.pos, 2: self.size}[whence]
        self.pos = base + offset
        return self.pos

    def read(self, n: int = -1) -> bytes:
        if n is None or n < 0:
            n = self.size - self.pos
        if n == 0 or self.pos >= self.size:
            return b""
        end = min(self.size, self.pos + n) - 1
        data = http_get(self.url, {"Range": f"bytes={self.pos}-{end}"})
        self.pos += len(data)
        return data

    def readinto(self, buf) -> int:  # type: ignore[override]
        data = self.read(len(buf))
        buf[: len(data)] = data
        return len(data)


def s3_list(base: str, prefix: str, delimiter: str | None = None) -> tuple[list[tuple[str, int]], list[str]]:
    """ListObjectsV2 over plain HTTPS. Returns ([(key, size)], [common prefixes])."""
    objects: list[tuple[str, int]] = []
    prefixes: list[str] = []
    token: str | None = None
    while True:
        q = {"list-type": "2", "prefix": prefix}
        if delimiter:
            q["delimiter"] = delimiter
        if token:
            q["continuation-token"] = token
        body = http_get(base + "?" + urllib.parse.urlencode(q)).decode()
        for m in re.finditer(r"<Contents>.*?<Key>([^<]+)</Key>.*?<Size>(\d+)</Size>.*?</Contents>", body, re.S):
            objects.append((m.group(1), int(m.group(2))))
        prefixes += re.findall(r"<CommonPrefixes><Prefix>([^<]+)</Prefix></CommonPrefixes>", body)
        tok = re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", body)
        if not tok:
            return objects, prefixes
        token = tok.group(1)



# ---------------------------------------------------------------------------
# Geometry
# ---------------------------------------------------------------------------

def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(a)))


def parse_wkb_linestring(blob: bytes) -> list[tuple[float, float]]:
    """Returns [(lng, lat), ...]. Only (2D) LineString is expected for segments."""
    order = "<" if blob[0] == 1 else ">"
    (gtype,) = struct.unpack_from(order + "I", blob, 1)
    if gtype != 2:  # Overture writes plain ISO WKB LineStrings for segments
        raise ValueError(f"unexpected WKB geometry type {gtype}")
    (n,) = struct.unpack_from(order + "I", blob, 5)
    vals = struct.unpack_from(order + f"{2 * n}d", blob, 9)
    return [(vals[2 * i], vals[2 * i + 1]) for i in range(n)]


def cumulative_lengths(coords: list[tuple[float, float]]) -> list[float]:
    out = [0.0]
    for (x1, y1), (x2, y2) in zip(coords, coords[1:]):
        out.append(out[-1] + haversine_m(y1, x1, y2, x2))
    return out


def sub_line(coords, cum, a: float, b: float) -> list[tuple[float, float]]:
    """Part of the polyline between length fractions a < b (Overture linear referencing)."""
    total = cum[-1]
    if total <= 0:
        return [coords[0], coords[-1]]

    def at(frac: float) -> tuple[int, tuple[float, float]]:
        d = frac * total
        i = max(0, min(len(cum) - 2, bisect.bisect_right(cum, d) - 1))
        seg = cum[i + 1] - cum[i]
        t = 0.0 if seg <= 0 else (d - cum[i]) / seg
        t = min(1.0, max(0.0, t))
        (x1, y1), (x2, y2) = coords[i], coords[i + 1]
        return i, (x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)

    ia, pa_ = at(a)
    ib, pb = at(b)
    return [pa_] + coords[ia + 1 : ib + 1] + [pb]


def simplify(coords: list[tuple[float, float]], tol_m: float) -> list[tuple[float, float]]:
    """Douglas-Peucker in a local equirectangular metre frame (error < tol_m)."""
    if len(coords) <= 2:
        return coords
    lat0 = math.radians(coords[0][1])
    kx = math.radians(1) * EARTH_RADIUS_M * math.cos(lat0)
    ky = math.radians(1) * EARTH_RADIUS_M
    pts = [(x * kx, y * ky) for x, y in coords]
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        s, e = stack.pop()
        (ax, ay), (bx, by) = pts[s], pts[e]
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy
        best, idx = -1.0, -1
        for i in range(s + 1, e):
            px, py = pts[i]
            if L2 == 0:
                d = math.hypot(px - ax, py - ay)
            else:
                t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2))
                d = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
            if d > best:
                best, idx = d, i
        if best > tol_m:
            keep[idx] = True
            stack += [(s, idx), (idx, e)]
    return [c for c, k in zip(coords, keep) if k]


def min_dist_to_center_m(coords, center) -> float:
    """Approximate (local projection at the center) minimum distance; used with a margin."""
    lat0, lng0 = center
    kx = math.radians(1) * EARTH_RADIUS_M * math.cos(math.radians(lat0))
    ky = math.radians(1) * EARTH_RADIUS_M
    pts = [((x - lng0) * kx, (y - lat0) * ky) for x, y in coords]
    best = math.inf
    for (ax, ay), (bx, by) in zip(pts, pts[1:] or pts):
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy
        t = 0.0 if L2 == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / L2))
        best = min(best, math.hypot(ax + t * dx, ay + t * dy))
    return best


# ---------------------------------------------------------------------------
# Overture download
# ---------------------------------------------------------------------------

def newest_release() -> str:
    _, prefixes = s3_list(OVERTURE_BASE, "release/", "/")
    releases = sorted(p.split("/")[1] for p in prefixes)
    if not releases:
        raise RuntimeError("no Overture releases listed")
    return releases[-1]


def fetch_segments(release: str, bbox: tuple[float, float, float, float], cache_dir: str, workers: int) -> pa.Table:
    west, south, east, north = bbox
    tag = hashlib.sha1(f"{release}|{bbox}|{SEGMENT_COLUMNS}".encode()).hexdigest()[:10]
    cache = os.path.join(cache_dir, f"overture-{release}-segments-{tag}.parquet")
    if os.path.exists(cache):
        print(f"[overture] using cached {cache}", file=sys.stderr)
        return pq.read_table(cache)

    prefix = f"release/{release}/theme=transportation/type=segment/"
    files, _ = s3_list(OVERTURE_BASE, prefix)
    files = [(k, s) for k, s in files if k.endswith(".parquet")]
    if not files:
        raise RuntimeError(f"no segment files under {prefix}")
    print(f"[overture] {len(files)} segment files in {release}; scanning row-group bbox statistics", file=sys.stderr)

    def overlapping_row_groups(item):
        key, size = item
        md = pq.ParquetFile(HttpRangeFile(OVERTURE_BASE + key, size)).metadata
        hits = []
        for rg in range(md.num_row_groups):
            r = md.row_group(rg)
            st = {}
            for i in range(r.num_columns):
                col = r.column(i)
                if col.path_in_schema.startswith("bbox.") and col.statistics is not None:
                    st[col.path_in_schema] = (col.statistics.min, col.statistics.max)
            if len(st) < 4:
                hits.append(rg)  # no stats: must read it to be safe
            elif (st["bbox.xmin"][0] <= east and st["bbox.xmax"][1] >= west
                  and st["bbox.ymin"][0] <= north and st["bbox.ymax"][1] >= south):
                hits.append(rg)
        return key, size, hits

    with cf.ThreadPoolExecutor(workers) as ex:
        plan = [p for p in ex.map(overlapping_row_groups, files) if p[2]]
    print(f"[overture] {sum(len(p[2]) for p in plan)} row groups in {len(plan)} files overlap", file=sys.stderr)

    def read_rg(job):
        key, size, rg = job
        t = pq.ParquetFile(HttpRangeFile(OVERTURE_BASE + key, size)).read_row_group(rg, columns=SEGMENT_COLUMNS)
        b = t.column("bbox")
        mask = pc.and_(
            pc.and_(pc.less_equal(pc.struct_field(b, "xmin"), east), pc.greater_equal(pc.struct_field(b, "xmax"), west)),
            pc.and_(pc.less_equal(pc.struct_field(b, "ymin"), north), pc.greater_equal(pc.struct_field(b, "ymax"), south)),
        )
        return t.filter(mask)

    jobs = [(k, s, rg) for k, s, rgs in plan for rg in rgs]
    with cf.ThreadPoolExecutor(min(workers, 8)) as ex:
        tables = list(ex.map(read_rg, jobs))
    table = pa.concat_tables(tables)
    os.makedirs(cache_dir, exist_ok=True)
    pq.write_table(table, cache)
    print(f"[overture] {table.num_rows} segments in bbox, cached to {cache}", file=sys.stderr)
    return table


# ---------------------------------------------------------------------------
# OSM tags for rail ways (OSM public dataset ORC on AWS)
# ---------------------------------------------------------------------------

OSM_KEEP_TAGS = ("railway", "usage", "service", "operator", "name", "disused", "abandoned")


class OrcReader:
    """One ORCFile per thread (the reader is not thread-safe)."""

    def __init__(self, url: str, size: int):
        self.url, self.size = url, size
        self.local = threading.local()

    def get(self) -> orc.ORCFile:
        if not hasattr(self.local, "f"):
            self.local.f = orc.ORCFile(HttpRangeFile(self.url, self.size))
        return self.local.f


def osm_way_tags(way_ids: set[int], cache_dir: str, workers: int) -> tuple[dict[int, dict[str, str]], dict]:
    head = http_head(OSM_ORC_URL)
    size = int(head["content-length"])
    last_modified = head.get("last-modified", "")
    meta = {"url": OSM_ORC_URL, "lastModified": last_modified}
    key = hashlib.sha1(f"{OSM_ORC_URL}|{last_modified}".encode()).hexdigest()[:10]
    index_path = os.path.join(cache_dir, f"osm-orc-way-stripes-{key}.json")
    tags_path = os.path.join(cache_dir, f"osm-orc-rail-tags-{key}.json")
    cached: dict[int, dict[str, str]] = {}
    if os.path.exists(tags_path):
        cached = {int(k): v for k, v in json.load(open(tags_path)).items()}
    missing = {w for w in way_ids if w not in cached}
    if not missing:
        return {w: cached[w] for w in way_ids if cached.get(w)}, meta

    reader = OrcReader(OSM_ORC_URL, size)
    nstripes = reader.get().nstripes

    # The planet ORC is sorted by (type, id): nodes, then ways, then relations.
    if os.path.exists(index_path):
        stripes = [tuple(x) for x in json.load(open(index_path))]
    else:
        type_cache: dict[int, tuple[str, str]] = {}

        def types(i: int) -> tuple[str, str]:
            if i not in type_cache:
                col = reader.get().read_stripe(i, columns=["type"]).column("type")
                type_cache[i] = (col[0].as_py(), col[len(col) - 1].as_py())
            return type_cache[i]

        def first_stripe_where(pred) -> int:
            lo, hi = 0, nstripes
            while lo < hi:
                mid = (lo + hi) // 2
                if pred(types(mid)):
                    hi = mid
                else:
                    lo = mid + 1
            return lo

        first = first_stripe_where(lambda t: t[1] in ("way", "relation"))
        end = first_stripe_where(lambda t: t[0] == "relation")
        print(f"[osm] way stripes {first}..{end - 1} of {nstripes}; indexing id ranges", file=sys.stderr)

        def id_range(i: int):
            t = reader.get().read_stripe(i, columns=["id", "type"])
            ways = t.filter(pc.equal(t.column("type"), "way")).column("id")
            if len(ways) == 0:
                return None
            return (i, pc.min(ways).as_py(), pc.max(ways).as_py())

        with cf.ThreadPoolExecutor(workers) as ex:
            stripes = [r for r in ex.map(id_range, range(first, end)) if r]
        os.makedirs(cache_dir, exist_ok=True)
        json.dump(stripes, open(index_path, "w"))

    mins = [s[1] for s in stripes]
    wanted: dict[int, set[int]] = {}
    for w in missing:
        i = bisect.bisect_right(mins, w) - 1
        if i >= 0 and stripes[i][1] <= w <= stripes[i][2]:
            wanted.setdefault(stripes[i][0], set()).add(w)
    print(f"[osm] reading tags for {len(missing)} ways from {len(wanted)} stripes", file=sys.stderr)

    def read_tags(job):
        stripe, ids = job
        t = reader.get().read_stripe(stripe, columns=["id", "type", "tags"])
        t = t.filter(pc.and_(pc.equal(t.column("type"), "way"), pc.is_in(t.column("id"), pa.array(sorted(ids), pa.int64()))))
        out = {}
        for wid, tags in zip(t.column("id").to_pylist(), t.column("tags").to_pylist()):
            d = dict(tags or [])
            out[wid] = {k: d[k] for k in OSM_KEEP_TAGS if k in d}
        return out

    found: dict[int, dict[str, str]] = {}
    with cf.ThreadPoolExecutor(workers) as ex:
        for part in ex.map(read_tags, sorted(wanted.items())):
            found.update(part)
    for w in missing:
        cached[w] = found.get(w, {})
    json.dump({str(k): v for k, v in cached.items()}, open(tags_path, "w"))
    return {w: cached[w] for w in way_ids if cached.get(w)}, meta


# ---------------------------------------------------------------------------
# Attribute helpers
# ---------------------------------------------------------------------------

STATE_CODES = set(
    "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND "
    "OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR".split()
)


def route_ref(network: str | None, ref: str | None) -> tuple[int, str] | None:
    """Overture route -> (sort rank, OSM-style ref) or None for non-numbered routes."""
    if not ref or not network:
        return None
    parts = network.split(":")
    if parts[0] != "US" or len(parts) < 2:
        return None
    if parts[1] == "I":
        return (0, f"I {ref}") if len(parts) == 2 else None
    if parts[1] == "US":
        if len(parts) == 2:
            return (1, f"US {ref}")
        if parts[2] in ("Alternate", "Business", "Bypass", "Truck"):
            return (1, f"US {ref} {parts[2][:3] if parts[2] != 'Business' else 'Bus'}")
        return None
    if parts[1] in STATE_CODES:
        if len(parts) == 2:
            return (2, f"{parts[1]} {ref}")
        if len(parts) == 3 and re.fullmatch(r"[A-Z]{3}", parts[2]):
            return (3, f"CR {ref}")  # county route, e.g. US:OH:LAK
    return None


def ref_sort_key(item: tuple[int, str]) -> tuple:
    """Interstates, then US, state and county routes; numerically within a network."""
    rank, text = item
    num = re.search(r"\d+", text)
    return (rank, int(num.group()) if num else 0, text)


def rail_detail(osm: dict[str, str] | None, overture_flags: set[str], kind: str) -> str | None:
    words: list[str] = []
    if osm:
        usage, service = osm.get("usage"), osm.get("service")
        if service in ("spur", "siding", "yard", "crossover"):
            words.append(f"industrial {service}" if usage == "industrial" else service)
        elif usage:
            words.append({
                "main": "main line", "branch": "branch line", "industrial": "industrial line",
                "tourism": "heritage/tourist line", "military": "military line",
            }.get(usage, f"{usage} line"))
        elif kind == "light_rail":
            words.append("light rail")
        if osm.get("operator"):
            words.append(osm["operator"])
    else:
        if kind == "light_rail":
            words.append("light rail")
        if "is_freight" in overture_flags and "is_passenger" in overture_flags:
            words.append("freight and passenger")
        elif "is_freight" in overture_flags:
            words.append("freight")
        elif "is_passenger" in overture_flags:
            words.append("passenger")
    return ", ".join(words) or None


def covers(between, m: float) -> bool:
    return between is None or (between[0] <= m <= between[1])


def osm_way_id(record_id: str | None) -> int | None:
    m = re.fullmatch(r"w(\d+)(@\d+)?", record_id or "")
    return int(m.group(1)) if m else None


@dataclass
class Piece:
    kind: str  # motorway|trunk|primary|secondary|rail
    rail_kind: str | None
    name: str | None
    ref: str | None
    osm_id: int | None
    link: bool
    flags: set[str]
    coords: list[tuple[float, float]]  # (lng, lat)
    detail: str | None = None
    overture_id: str = ""
    osm_tags: dict[str, str] = field(default_factory=dict)


def split_segment(row: dict, stats: dict) -> list[Piece]:
    subtype, cls = row["subtype"], row["class"]
    if subtype == "road" and cls in ROAD_CLASSES:
        kind, rail_kind, flag_rows = cls, None, row["road_flags"] or []
        bad_flags = ROAD_OUT_OF_SERVICE_FLAGS
    elif subtype == "rail" and cls in RAIL_CLASSES:
        kind, rail_kind, flag_rows = "rail", RAIL_CLASSES[cls], row["rail_flags"] or []
        bad_flags = RAIL_OUT_OF_SERVICE_FLAGS
    else:
        if subtype == "rail":
            stats["skipped_rail_classes"][cls] = stats["skipped_rail_classes"].get(cls, 0) + 1
        return []

    coords = parse_wkb_linestring(row["geometry"])
    cum = cumulative_lengths(coords)
    osm_sources = [s for s in row["sources"] or [] if s["dataset"] == "OpenStreetMap" and s["property"] == ""]
    name_rules = [r for r in ((row["names"] or {}).get("rules") or []) if r["variant"] == "common" and r["between"]]
    routes = row["routes"] or []
    sub_rules = row["subclass_rules"] or []

    cuts = {0.0, 1.0}
    for coll in (osm_sources, flag_rows, name_rules, routes, sub_rules):
        for item in coll:
            if item.get("between"):
                cuts.update(min(1.0, max(0.0, x)) for x in item["between"])
    cuts_sorted = sorted(cuts)

    pieces: list[Piece] = []
    for a, b in zip(cuts_sorted, cuts_sorted[1:]):
        if b - a < 1e-9:
            continue
        m = (a + b) / 2
        flags = {v for f in flag_rows if covers(f["between"], m) for v in f["values"]}
        if flags & bad_flags:
            stats["dropped_out_of_service"][kind] = stats["dropped_out_of_service"].get(kind, 0) + 1
            continue
        src = next((s for s in osm_sources if covers(s["between"], m)), None)
        name = next((r["value"] for r in name_rules if covers(r["between"], m)), None) or (row["names"] or {}).get("primary")
        refs = sorted(
            {rr for ro in routes if covers(ro["between"], m) for rr in [route_ref(ro["network"], ro["ref"])] if rr},
            key=ref_sort_key,
        )
        subclass = next((r["value"] for r in sub_rules if covers(r["between"], m)), row["subclass"])
        link = subclass == "link" or "is_link" in flags
        ref_text = "; ".join(dict.fromkeys(r[1] for r in refs)) or None
        piece = Piece(
            kind=kind, rail_kind=rail_kind, name=name, ref=ref_text,
            osm_id=osm_way_id(src["record_id"]) if src else None, link=link, flags=flags,
            coords=sub_line(coords, cum, a, b) if (a, b) != (0.0, 1.0) else coords,
            overture_id=row["id"],
        )
        prev = pieces[-1] if pieces else None
        if prev and (prev.name, prev.ref, prev.osm_id, prev.link, prev.flags) == (piece.name, piece.ref, piece.osm_id, piece.link, piece.flags):
            prev.coords = prev.coords + piece.coords[1:]
        else:
            pieces.append(piece)
    return pieces


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--release", help="Overture release, e.g. 2026-11-18.0 (default: newest)")
    ap.add_argument("--center", default=f"{DEFAULT_CENTER[0]},{DEFAULT_CENTER[1]}", help="lat,lng")
    ap.add_argument("--radius-miles", type=float, default=30.0)
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "..", "data", "geo", "pack.json.gz"))
    ap.add_argument("--cache-dir", default=os.path.expanduser("~/.cache/condo-scout-geo"))
    ap.add_argument("--skip-osm-tags", action="store_true", help="do not enrich rail from the OSM planet ORC")
    ap.add_argument("--workers", type=int, default=12)
    args = ap.parse_args()

    lat0, lng0 = (float(x) for x in args.center.split(","))
    radius_m = args.radius_miles * METERS_PER_MILE
    # Generous bbox around the circle (1.5 km margin) for row-group pruning.
    dlat = math.degrees((radius_m + 1500) / EARTH_RADIUS_M)
    dlng = dlat / math.cos(math.radians(lat0 + math.copysign(dlat, lat0)))
    bbox = (lng0 - dlng, lat0 - dlat, lng0 + dlng, lat0 + dlat)

    release = args.release or newest_release()
    print(f"[build] release {release}, center {lat0},{lng0}, radius {args.radius_miles} mi", file=sys.stderr)
    table = fetch_segments(release, bbox, args.cache_dir, args.workers)

    stats: dict = {"dropped_out_of_service": {}, "dropped_by_osm_lifecycle": 0, "skipped_rail_classes": {}}
    osm_versions: set[str] = set()
    pieces: list[Piece] = []
    for batch in table.to_batches(20_000):
        for row in batch.to_pylist():
            if row["subtype"] not in ("road", "rail"):
                continue
            new = split_segment(row, stats)
            if not new:
                continue
            for s in row["sources"] or []:
                if s["dataset"] == "OpenStreetMap" and s.get("version"):
                    osm_versions.add(s["version"])
            for p in new:
                # Keep anything that reaches the coverage circle (1 km margin
                # covers the approximate distance used here).
                if min_dist_to_center_m(p.coords, (lat0, lng0)) <= radius_m + 1000:
                    pieces.append(p)

    osm_meta = None
    if not args.skip_osm_tags:
        rail_ids = {p.osm_id for p in pieces if p.kind == "rail" and p.osm_id}
        tags, osm_meta = osm_way_tags(rail_ids, args.cache_dir, args.workers)
        osm_meta["waysRequested"] = len(rail_ids)
        osm_meta["waysFound"] = len(tags)
        kept = []
        for p in pieces:
            if p.kind == "rail" and p.osm_id in tags:
                t = tags[p.osm_id]
                p.osm_tags = t
                # The planet snapshot is newer than Overture's: honour lifecycle
                # tags that say the track is no longer in service.
                if t.get("disused") == "yes" or t.get("abandoned") == "yes" or (
                    t.get("railway") and t["railway"] not in ("rail", "light_rail")
                ):
                    stats["dropped_by_osm_lifecycle"] += 1
                    continue
                if not p.name and t.get("name"):
                    p.name = t["name"]
            kept.append(p)
        pieces = kept

    for p in pieces:
        if p.kind == "rail":
            p.detail = rail_detail(p.osm_tags or None, p.flags, p.rail_kind or "rail")
        else:
            notes = (["ramp / link road"] if p.link else []) + (
                ["under construction"] if "is_under_construction" in p.flags else []
            )
            p.detail = ", ".join(notes) or None

    # Encode
    strings: list[str] = []
    string_ix: dict[str, int] = {}

    def sid(s: str | None) -> int:
        if s is None:
            return -1
        if s not in string_ix:
            string_ix[s] = len(strings)
            strings.append(s)
        return string_ix[s]

    kinds = list(ROAD_CLASSES) + ["rail"]
    cols: dict[str, list] = {"kind": [], "name": [], "ref": [], "detail": [], "osmId": [], "coords": []}
    vertices = 0
    pieces.sort(key=lambda p: (kinds.index(p.kind), p.coords[0][1], p.coords[0][0]))
    for p in pieces:
        simp = simplify(p.coords, SIMPLIFY_TOLERANCE_M)
        q: list[tuple[int, int]] = []
        for x, y in simp:
            qp = (round(y * SCALE), round(x * SCALE))
            if not q or q[-1] != qp:
                q.append(qp)
        if len(q) == 1:
            q.append(q[0])  # very short piece: keep it as a degenerate segment rather than drop it
        flat: list[int] = [q[0][0], q[0][1]]
        for (la, lo), (pla, plo) in zip(q[1:], q):
            flat += [la - pla, lo - plo]
        vertices += len(q)
        cols["kind"].append(kinds.index(p.kind))
        cols["name"].append(sid(p.name))
        cols["ref"].append(sid(p.ref))
        cols["detail"].append(sid(p.detail))
        cols["osmId"].append(p.osm_id or 0)
        cols["coords"].append(flat)

    osm_snapshot = max(osm_versions) if osm_versions else None
    counts = {k: sum(1 for p in pieces if p.kind == k) for k in kinds}
    pack = {
        "format": "condo-scout-geo-pack",
        "version": 1,
        "dataDate": osm_snapshot,
        "overtureRelease": release,
        "osmSnapshot": osm_snapshot,
        "osmTags": osm_meta,
        "builtAt": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat(),
        "center": {"lat": lat0, "lng": lng0},
        "radiusMiles": args.radius_miles,
        "attribution": ATTRIBUTION,
        "scale": SCALE,
        "kinds": kinds,
        "strings": strings,
        "features": cols,
    }
    raw = json.dumps(pack, separators=(",", ":")).encode()
    out = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "wb") as fh:
        # mtime=0: no timestamp in the gzip header (the pack records builtAt itself).
        fh.write(gzip.compress(raw, compresslevel=9, mtime=0))

    summary = {
        "overtureRelease": release,
        "osmSnapshot": osm_snapshot,
        "osmTags": osm_meta,
        "center": {"lat": lat0, "lng": lng0},
        "radiusMiles": args.radius_miles,
        "features": counts,
        "links": {k: sum(1 for p in pieces if p.kind == k and p.link) for k in ROAD_CLASSES},
        "railByType": {k: sum(1 for p in pieces if p.kind == "rail" and p.rail_kind == k) for k in ("rail", "light_rail")},
        "railWithOsmTags": sum(1 for p in pieces if p.kind == "rail" and p.osm_tags),
        "vertices": vertices,
        "droppedOutOfService": stats["dropped_out_of_service"],
        "droppedByOsmLifecycle": stats["dropped_by_osm_lifecycle"],
        # Overture rail classes outside scope (subway, tram, ...) or of unknown
        # status ("unknown" = abandoned / disused / razed / proposed lines), in the bbox.
        "skippedRailClassesInBbox": stats["skipped_rail_classes"],
        "jsonBytes": len(raw),
        "gzipBytes": os.path.getsize(out),
    }
    with open(os.path.join(os.path.dirname(out), "pack.stats.json"), "w") as fh:
        json.dump(summary, fh, indent=2)
        fh.write("\n")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
