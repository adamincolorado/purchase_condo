/** Pure view-model derivations shared by the page and the fixture preview. */
import { areasInUse } from "../pipeline/filters";
import type {
  FilterOutcome,
  ListingArea,
  PropertyAnalysis,
  SafetyAssessment,
  SafetyOverride,
  SearchListing,
} from "../types";

export type SortKey = "deal" | "overall" | "price" | "ppsf" | "distance";

export const SORT_OPTIONS: { id: SortKey; label: string }[] = [
  { id: "deal", label: "Deal score, best first" },
  { id: "overall", label: "Overall score, best first" },
  { id: "price", label: "Price, lowest first" },
  { id: "ppsf", label: "Price per sq ft, lowest first" },
  { id: "distance", label: "Distance, nearest first" },
];

export type JobState = "queued" | "running" | "waiting" | "failed" | "declined";

export interface AnalysisJob {
  state: JobState;
  /** Message to show for `failed`, `declined` and `waiting`. */
  message?: string;
  code?: string;
  /** Epoch ms when a `waiting` job will retry. */
  retryAt?: number;
  /** True when the user asked for a re-run of an existing analysis. */
  force?: boolean;
}

export type RowStatus = "analyzed" | "queued" | "analyzing" | "failed" | "declined" | "not_analyzed";

export interface ResultRow {
  item: SearchListing;
  outcome: FilterOutcome;
  analysis: PropertyAnalysis | null;
  job: AnalysisJob | null;
  status: RowStatus;
  /** The analysis was made for an older snapshot of this listing. */
  changedSinceAnalysis: boolean;
  pricePerSqft: number | null;
}

export function rowStatus(analysis: PropertyAnalysis | null, job: AnalysisJob | null): RowStatus {
  if (job?.state === "running" || job?.state === "waiting") return "analyzing";
  if (job?.state === "queued") return "queued";
  if (job?.state === "failed") return analysis ? "analyzed" : "failed";
  if (job?.state === "declined") return "declined";
  return analysis ? "analyzed" : "not_analyzed";
}

export function buildRows(
  listings: readonly SearchListing[],
  outcomes: Readonly<Record<string, FilterOutcome>>,
  analyses: Readonly<Record<string, PropertyAnalysis | undefined>>,
  jobs: Readonly<Record<string, AnalysisJob | undefined>>,
): ResultRow[] {
  const rows: ResultRow[] = [];
  for (const item of listings) {
    const outcome = outcomes[item.listing.id];
    if (!outcome) continue;
    const analysis = analyses[item.listing.id] ?? null;
    const job = jobs[item.listing.id] ?? null;
    rows.push({
      item,
      outcome,
      analysis,
      job,
      status: rowStatus(analysis, job),
      changedSinceAnalysis: !!analysis && analysis.fingerprint !== item.fingerprint,
      pricePerSqft: item.market.pricePerSqft ?? (item.listing.sqft ? item.listing.price / item.listing.sqft : null),
    });
  }
  return rows;
}

/** Listings that are not excluded and have nothing pending. */
export const isEligible = (o: FilterOutcome | undefined): boolean => !!o && !o.excluded && o.pending.length === 0;

function nullsLast(a: number | null, b: number | null, dir: 1 | -1): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return (a - b) * dir;
}

export function sortRows(rows: readonly ResultRow[], key: SortKey): ResultRow[] {
  const out = [...rows];
  const byId = (a: ResultRow, b: ResultRow) => a.item.listing.id.localeCompare(b.item.listing.id);
  out.sort((a, b) => {
    let c = 0;
    switch (key) {
      case "deal":
        c = nullsLast(a.analysis?.result.deal.score ?? null, b.analysis?.result.deal.score ?? null, -1);
        break;
      case "overall":
        c = nullsLast(a.analysis?.result.scores.overall ?? null, b.analysis?.result.scores.overall ?? null, -1);
        break;
      case "price":
        c = a.item.listing.price - b.item.listing.price;
        break;
      case "ppsf":
        c = nullsLast(a.pricePerSqft, b.pricePerSqft, 1);
        break;
      case "distance":
        c = a.item.listing.distanceMiles - b.item.listing.distanceMiles;
        break;
    }
    return c || a.item.listing.price - b.item.listing.price || byId(a, b);
  });
  return out;
}

/**
 * Order for the analysis queue, which is capped per run because each analysis
 * costs money: the realtor's picks first, then within each group the cheapest
 * price-per-sqft percentile first.
 */
export function byAnalysisPriority(a: SearchListing, b: SearchListing): number {
  const picks = Number(!!b.listing.realtorPick) - Number(!!a.listing.realtorPick);
  if (picks) return picks;
  const pa = a.market.pricePerSqftPercentile;
  const pb = b.market.pricePerSqftPercentile;
  return nullsLast(pa, pb, 1) || a.listing.price - b.listing.price || a.listing.id.localeCompare(b.listing.id);
}

// ---- areas ------------------------------------------------------------------

export type SafetyRunState = "queued" | "running" | "done" | "failed" | "stopped";
export interface SafetyRun {
  state: SafetyRunState;
  startedAt?: number;
  message?: string;
  /**
   * A "Research again" that failed after it may already have been charged.
   * The area still has its earlier assessment, so it does not count as
   * unresearched, and only its own Retry button repeats the research.
   */
  ownRetry?: boolean;
}

/** A safety run that did not complete and that "retry everything" should pick up. */
export function needsSafetyRetry(run: SafetyRun): boolean {
  return run.state === "stopped" || (run.state === "failed" && !run.ownRetry);
}

export interface AreaRow {
  key: string;
  listingArea: ListingArea;
  listingCount: number;
  assessment: SafetyAssessment | null;
  run: SafetyRun | null;
  override: SafetyOverride | null;
  /** Listings in this area that the area (not the road checks) removed. */
  blocked: boolean;
}

export function buildAreaRows(
  listings: readonly SearchListing[],
  areas: Readonly<Record<string, ListingArea | undefined>>,
  safety: Readonly<Record<string, SafetyAssessment | undefined>>,
  runs: Readonly<Record<string, SafetyRun | undefined>>,
  overrides: Readonly<Record<string, SafetyOverride | undefined>>,
  minScore: number,
): AreaRow[] {
  return areasInUse(listings, areas).map(({ area, listingCount }) => {
    const key = area.area.key;
    const assessment = safety[key] ?? null;
    const override = overrides[key] ?? null;
    const blocked = override === "block" || (override === null && assessment?.score !== null && assessment?.score !== undefined && assessment.score < minScore);
    return { key, listingArea: area, listingCount, assessment, run: runs[key] ?? null, override, blocked };
  });
}
