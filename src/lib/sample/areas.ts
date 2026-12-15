/**
 * Demo mode only: the areas the bundled sample listings belong to.
 *
 * These are deliberately FICTIONAL. Demo listings sit at real coordinates (so
 * the highway and rail filters run on real map geometry), but their safety
 * scores are invented, and an invented score must never be attached to the
 * name of a real town. Real searches resolve real municipalities instead.
 */
import type { AreaRef } from "../types";

function demoArea(slug: string, name: string, kind: AreaRef["kind"]): AreaRef {
  return {
    key: `sample|${slug}`,
    name: `${name} (demo area)`,
    kind,
    county: "Demo County",
    state: "OH",
    source: "sample",
  };
}

export const SAMPLE_AREAS = {
  harborview: demoArea("harborview", "Harborview", "village"),
  mapleRidge: demoArea("maple-ridge", "Maple Ridge", "city"),
  oldDepot: demoArea("old-depot", "Old Depot District", "city"),
  lakeshore: demoArea("lakeshore", "Lakeshore Township", "township"),
  quarryHill: demoArea("quarry-hill", "Quarry Hill Township", "township"),
  orchardPark: demoArea("orchard-park", "Orchard Park", "city"),
  millbrook: demoArea("millbrook", "Millbrook", "village"),
} as const satisfies Record<string, AreaRef>;

export type SampleAreaId = keyof typeof SAMPLE_AREAS;

/**
 * Invented scores for the demo. `null` demonstrates an area that could not be
 * assessed (it is not blocked, but flagged).
 */
export const SAMPLE_AREA_SCORES: Record<SampleAreaId, number | null> = {
  harborview: 68,
  mapleRidge: 82,
  oldDepot: 34,
  lakeshore: 74,
  quarryHill: 88,
  orchardPark: 57,
  millbrook: null,
};

export function isSampleArea(area: AreaRef): boolean {
  return area.source === "sample";
}

export function sampleAreaIdForKey(key: string): SampleAreaId | null {
  const match = (Object.keys(SAMPLE_AREAS) as SampleAreaId[]).find((id) => SAMPLE_AREAS[id].key === key);
  return match ?? null;
}
