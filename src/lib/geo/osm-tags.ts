/**
 * Classification of raw OpenStreetMap way tags (as returned by Overpass) into
 * the feature kinds the filters use. Mirrors the rules the pack builder
 * (`scripts/geo/build_pack.py`) applies to Overture data, so both sources
 * describe the same track or road the same way.
 */
import type { FeatureKind, LineAttributes } from "./lines";

export type OsmTags = Readonly<Record<string, string>>;

const ROAD_RE = /^(motorway|trunk|primary|secondary)(_link)?$/;
const RAIL_VALUES = new Set(["rail", "light_rail"]);

const USAGE_LABELS: Readonly<Record<string, string>> = {
  main: "main line",
  branch: "branch line",
  industrial: "industrial line",
  tourism: "heritage/tourist line",
  military: "military line",
};
const SERVICE_VALUES = new Set(["spur", "siding", "yard", "crossover"]);

/** "I 90;US 20" -> "I 90; US 20" (same separator the pack uses). */
export function normalizeRef(ref: string | undefined): string | null {
  if (!ref) return null;
  const parts = ref
    .split(";")
    .map((p) => p.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  return parts.length > 0 ? [...new Set(parts)].join("; ") : null;
}

/** "main line, Norfolk Southern" / "industrial spur" / "light rail" / null. */
export function railDetail(tags: OsmTags): string | null {
  const words: string[] = [];
  const { usage, service } = tags;
  if (service && SERVICE_VALUES.has(service)) {
    words.push(usage === "industrial" ? `industrial ${service}` : service);
  } else if (usage) {
    words.push(USAGE_LABELS[usage] ?? `${usage} line`);
  } else if (tags.railway === "light_rail") {
    words.push("light rail");
  }
  if (tags.operator) words.push(tags.operator);
  return words.length > 0 ? words.join(", ") : null;
}

function isOutOfService(tags: OsmTags): boolean {
  // Lifecycle values (railway=abandoned, disused:railway=rail, ...) never match
  // RAIL_VALUES; some mappers instead keep railway=rail and add these flags.
  return tags.disused === "yes" || tags.abandoned === "yes" || tags.razed === "yes";
}

/** Attributes for a way, or null when it is not a road/rail feature we report. */
export function classifyOsmWay(tags: OsmTags, osmId: string | null): LineAttributes | null {
  const highway = tags.highway;
  const roadMatch = highway ? ROAD_RE.exec(highway) : null;
  if (roadMatch) {
    const notes: string[] = [];
    if (roadMatch[2]) notes.push("ramp / link road");
    return {
      kind: roadMatch[1] as FeatureKind,
      name: tags.name ?? null,
      ref: normalizeRef(tags.ref),
      detail: notes.length > 0 ? notes.join(", ") : null,
      osmId,
    };
  }
  const railway = tags.railway;
  if (railway && RAIL_VALUES.has(railway) && !isOutOfService(tags)) {
    return { kind: "rail", name: tags.name ?? null, ref: null, detail: railDetail(tags), osmId };
  }
  return null;
}
