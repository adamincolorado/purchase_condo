/**
 * The three exclusion filters, as pure functions.
 *
 * Order matters only for how removals are attributed in the funnel:
 *   1. safety   - the listing's municipality scores below the minimum (or is manually blocked)
 *   2. highway  - within the buffer of a selected major-road class
 *   3. rail     - within the buffer of an in-service rail line
 *
 * A listing can fail several checks; every reason is kept so the "excluded"
 * view can show all of them. Runs in the browser (instant re-filtering when a
 * slider moves) and on the server.
 */
import type {
  ExclusionReason,
  FilterOutcome,
  FilterSettings,
  Funnel,
  ListingArea,
  ListingGeo,
  NearbyFeature,
  PendingCheck,
  SafetyAssessment,
  SafetyOverride,
  SearchListing,
} from "../types";

export interface FilterInputs {
  listings: readonly SearchListing[];
  /** Municipality per listing id; missing = not resolved yet. */
  areas: Readonly<Record<string, ListingArea | undefined>>;
  /** Safety assessment per area key; missing = not assessed yet. */
  safety: Readonly<Record<string, SafetyAssessment | undefined>>;
  /** Manual allow/block per area key. */
  overrides: Readonly<Record<string, SafetyOverride | undefined>>;
  /** Road/rail proximity per listing id; missing = not checked yet. */
  geo: Readonly<Record<string, ListingGeo | undefined>>;
  settings: FilterSettings;
}

export interface FilterResults {
  outcomes: Record<string, FilterOutcome>;
  funnel: Funnel;
}

/** Closest road among the selected classes that sits inside the buffer, if any. */
export function nearestBlockingRoad(geo: ListingGeo, settings: FilterSettings): NearbyFeature | null {
  let nearest: NearbyFeature | null = null;
  for (const roadClass of settings.roadClasses) {
    const feature = geo.roads[roadClass];
    if (!feature || feature.distanceFt > settings.highwayBufferFt) continue;
    if (!nearest || feature.distanceFt < nearest.distanceFt) nearest = feature;
  }
  return nearest;
}

export function evaluateListing(item: SearchListing, inputs: FilterInputs): FilterOutcome {
  const listingId = item.listing.id;
  const reasons: ExclusionReason[] = [];
  const pending: PendingCheck[] = [];
  const warnings: string[] = [];
  const { settings } = inputs;

  // 1. Safety
  const listingArea = inputs.areas[listingId];
  if (!listingArea) {
    pending.push("area", "safety");
  } else {
    const { area } = listingArea;
    const override = inputs.overrides[area.key];
    const assessment = inputs.safety[area.key];
    if (override === "block") {
      reasons.push({
        stage: "safety",
        areaKey: area.key,
        areaName: area.name,
        score: assessment?.score ?? null,
        grade: assessment?.grade ?? null,
        manual: true,
      });
    } else if (override === "allow") {
      // Manually allowed: nothing to check.
    } else if (!assessment) {
      pending.push("safety");
    } else if (assessment.score === null) {
      warnings.push(`Safety could not be assessed for ${area.name}; not filtered on safety.`);
    } else if (assessment.score < settings.minSafetyScore) {
      reasons.push({
        stage: "safety",
        areaKey: area.key,
        areaName: area.name,
        score: assessment.score,
        grade: assessment.grade,
        manual: false,
      });
    }
  }

  // 2 + 3. Road and rail proximity
  const geo = inputs.geo[listingId];
  if (!geo) {
    pending.push("geo");
  } else {
    const road = nearestBlockingRoad(geo, settings);
    if (road) reasons.push({ stage: "highway", feature: road, bufferFt: settings.highwayBufferFt });
    if (geo.rail && geo.rail.distanceFt <= settings.railBufferFt) {
      reasons.push({ stage: "rail", feature: geo.rail, bufferFt: settings.railBufferFt });
    }
    const highwayBufferInUse = settings.roadClasses.length > 0 ? settings.highwayBufferFt : 0;
    const widestBuffer = Math.max(highwayBufferInUse, settings.railBufferFt);
    if (widestBuffer > geo.searchRadiusFt) {
      warnings.push(
        `Road and rail data was only checked out to ${Math.round(geo.searchRadiusFt).toLocaleString("en-US")} ft.`,
      );
    }
  }

  return { listingId, excluded: reasons.length > 0, reasons, pending, warnings };
}

export function evaluateAll(inputs: FilterInputs): FilterResults {
  const outcomes: Record<string, FilterOutcome> = {};
  const funnel: Funnel = {
    found: inputs.listings.length,
    removedBySafety: 0,
    removedByHighway: 0,
    removedByRail: 0,
    eligible: 0,
    pending: 0,
  };

  for (const item of inputs.listings) {
    const outcome = evaluateListing(item, inputs);
    outcomes[outcome.listingId] = outcome;
    if (outcome.excluded) {
      // Attribute each removed listing to the first stage that removes it.
      const first = outcome.reasons[0].stage;
      if (first === "safety") funnel.removedBySafety++;
      else if (first === "highway") funnel.removedByHighway++;
      else funnel.removedByRail++;
    } else if (outcome.pending.length > 0) {
      funnel.pending++;
    } else {
      funnel.eligible++;
    }
  }
  return { outcomes, funnel };
}

/** Distinct municipalities among the listings, with how many listings sit in each. */
export function areasInUse(
  listings: readonly SearchListing[],
  areas: Readonly<Record<string, ListingArea | undefined>>,
): { area: ListingArea; listingCount: number }[] {
  const byKey = new Map<string, { area: ListingArea; listingCount: number }>();
  for (const item of listings) {
    const listingArea = areas[item.listing.id];
    if (!listingArea) continue;
    const existing = byKey.get(listingArea.area.key);
    if (existing) existing.listingCount++;
    else byKey.set(listingArea.area.key, { area: listingArea, listingCount: 1 });
  }
  return [...byKey.values()].sort((a, b) => b.listingCount - a.listingCount || a.area.area.name.localeCompare(b.area.area.name));
}

function feet(value: number): string {
  return `${Math.round(value).toLocaleString("en-US")} ft`;
}

/** "I 90", "Mentor Avenue (US 20)", or a generic label when the map has no name. */
export function featureLabel(feature: NearbyFeature): string {
  if (feature.kind === "rail") {
    const name = feature.name ?? "a rail line";
    return feature.detail ? `${name} (${feature.detail})` : name;
  }
  if (feature.name && feature.ref) return `${feature.name} (${feature.ref})`;
  return feature.ref ?? feature.name ?? `an unnamed ${feature.kind} road`;
}

/** One human-readable sentence per exclusion reason. */
export function describeReason(reason: ExclusionReason): string {
  switch (reason.stage) {
    case "safety":
      if (reason.manual) return `${reason.areaName} is on your blocked-areas list.`;
      return `${reason.areaName} has a safety score of ${reason.score ?? "?"}${
        reason.grade ? ` (grade ${reason.grade})` : ""
      }, below your minimum.`;
    case "highway":
      return `${feet(reason.feature.distanceFt)} from ${featureLabel(reason.feature)} - inside the ${feet(
        reason.bufferFt,
      )} highway buffer.`;
    case "rail":
      return `${feet(reason.feature.distanceFt)} from ${featureLabel(reason.feature)} - inside the ${feet(
        reason.bufferFt,
      )} rail buffer.`;
  }
}
