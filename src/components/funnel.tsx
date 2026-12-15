"use client";

import type { PipelineActions } from "../hooks/pipeline";
import type { Derived, PipelineState, StageInfo } from "../hooks/pipeline-store";
import { needsSafetyRetry } from "../lib/ui/derive";
import { num, plural } from "../lib/ui/format";
import { STAGE_META, type ReasonStage } from "../lib/ui/theme";
import { CheckIcon, AlertIcon, Spinner, StopIcon } from "./icons";
import { SectionHeading } from "./ui";

type CellState = "idle" | "running" | "done" | "failed";

interface Cell {
  id: string;
  label: string;
  count: number | null;
  /** Prefix for counts that are removals. */
  prefix?: string;
  tone: ReasonStage | "accent" | "ink";
  state: CellState;
  detail: string;
  retry?: { label: string; run: () => void };
  pending?: string;
  /** Extra line under the detail (e.g. session spend). */
  extra?: string;
}

function stageToCell(stage: StageInfo): CellState {
  if (stage.state === "running") return "running";
  if (stage.state === "failed" || stage.state === "stopped") return "failed";
  return stage.state === "done" ? "done" : "idle";
}

function costLine(c: PipelineState["sessionCost"]): string | undefined {
  if (c.analyses === 0 || (c.usd === 0 && c.unknown === 0)) return undefined;
  const amount = c.usd > 0 ? `about $${c.usd.toFixed(2)}` : "unknown cost";
  const unknown = c.unknown > 0 && c.usd > 0 ? `, ${c.unknown} unpriced` : "";
  return `Spent this session: ${amount} (estimate, ${c.analyses} ${c.analyses === 1 ? "analysis" : "analyses"}${unknown})`;
}

export function buildFunnelCells(state: PipelineState, d: Derived, actions: Pick<PipelineActions, "retryAreas" | "retryGeo" | "resume" | "analyzeMore">): Cell[] {
  const { search, areasStage, geoStage } = state;
  const f = d.filter.funnel;
  const started = search.phase !== "idle";
  const runs = Object.values(state.safetyRuns);
  const safetyActive = runs.filter((r) => r.state === "queued" || r.state === "running").length;
  const safetyFailed = runs.filter(needsSafetyRetry).length;
  // An area whose fresh look failed still has its earlier assessment.
  const safetyDone = runs.filter((r) => r.state === "done" || (r.state === "failed" && r.ownRetry)).length;
  const unassessable = Object.values(state.safety).filter((a) => a.score === null).length;

  // Found
  const found: Cell = {
    id: "found",
    label: "Found",
    count: search.response ? f.found : null,
    tone: "ink",
    state: search.phase === "running" ? "running" : search.phase === "failed" ? "failed" : search.phase === "done" ? "done" : "idle",
    detail:
      search.phase === "running"
        ? "Searching listings"
        : search.phase === "failed"
          ? "Search failed"
          : search.response
            ? `in ${search.response.provider.label}`
            : "Waiting for a search",
  };

  // Safety
  let safetyState: CellState = "idle";
  let safetyDetail = started ? "Waiting for listings" : "Not started";
  let safetyRetry: Cell["retry"];
  if (search.response) {
    if (areasStage.state === "running") {
      safetyState = "running";
      safetyDetail = "Placing listings in municipalities";
    } else if (areasStage.state === "failed" || areasStage.state === "stopped") {
      safetyState = "failed";
      safetyDetail = areasStage.state === "stopped" ? "Stopped before areas were resolved" : (areasStage.message ?? "Could not resolve areas");
      safetyRetry = { label: "Retry", run: actions.retryAreas };
    } else if (safetyActive > 0) {
      safetyState = "running";
      safetyDetail = `Researching ${safetyDone + safetyActive} areas: ${safetyDone} done`;
    } else if (safetyFailed > 0) {
      safetyState = "failed";
      safetyDetail = `${plural(safetyFailed, "area")} not researched`;
      safetyRetry = { label: "Retry", run: actions.resume };
    } else if (areasStage.state === "done") {
      safetyState = "done";
      safetyDetail = unassessable > 0 ? `${plural(safetyDone, "area")} assessed, ${unassessable} not assessable` : `${plural(safetyDone, "area")} assessed`;
    }
  }
  const safety: Cell = {
    id: "safety",
    label: "Unsafe area",
    count: search.response ? f.removedBySafety : null,
    prefix: "−",
    tone: "safety",
    state: safetyState,
    detail: safetyDetail,
    retry: safetyRetry,
  };

  // Highway + rail share one geo stage
  const missing = d.geoMissingIds.length;
  const geoCell = (id: "highway" | "rail", label: string, count: number): Cell => {
    let st: CellState = "idle";
    let detail = started ? "Waiting for listings" : "Not started";
    let retry: Cell["retry"];
    if (search.response) {
      st = stageToCell(geoStage);
      if (geoStage.state === "running") detail = id === "highway" ? "Checking nearby roads" : "Checking nearby rail";
      else if (geoStage.state === "failed" || geoStage.state === "stopped") {
        detail = geoStage.state === "stopped" ? "Stopped before the check finished" : (geoStage.message ?? "Check failed");
        retry = { label: "Retry", run: actions.retryGeo };
      } else if (geoStage.state === "done") {
        if (missing > 0) {
          st = "failed";
          detail = `${plural(missing, "listing")} could not be checked`;
          retry = { label: "Retry", run: actions.retryGeo };
        } else detail = "All listings checked";
      }
    }
    return { id, label, count: search.response ? count : null, prefix: "−", tone: id, state: st, detail, retry };
  };

  // Eligible
  const eligible: Cell = {
    id: "eligible",
    label: "Eligible",
    count: search.response ? f.eligible : null,
    tone: "accent",
    state: search.response ? (f.pending > 0 ? "running" : "done") : "idle",
    detail: !search.response ? "" : f.pending > 0 ? `${f.pending} still waiting on checks` : "Passed every check",
  };

  // Analyzed
  const jobs = Object.values(state.jobs);
  const active = jobs.filter((j) => j.state === "queued" || j.state === "running" || j.state === "waiting").length;
  const failedJobs = jobs.filter((j) => j.state === "failed").length;
  const declined = jobs.filter((j) => j.state === "declined").length;
  let analyzedDetail = "";
  let analyzedState: CellState = "idle";
  let analyzedRetry: Cell["retry"];
  if (search.response) {
    if (active > 0) {
      analyzedState = "running";
      analyzedDetail = `${plural(active, "property", "properties")} queued or running`;
    } else if (failedJobs > 0) {
      analyzedState = "failed";
      analyzedDetail = `${failedJobs} failed. Retry from the cards`;
    } else if (d.unapproved.length > 0) {
      analyzedDetail = `${d.unapproved.length} waiting for your go-ahead`;
      analyzedRetry = { label: "Analyze", run: actions.analyzeMore };
    } else if (f.eligible > 0 && d.analyzedCount === f.eligible) {
      analyzedState = "done";
      analyzedDetail = declined > 0 ? `${declined} declined by the AI` : "All eligible properties analyzed";
    } else {
      analyzedDetail = state.lookupStage.state === "running" ? "Looking up saved analyses" : "Nothing queued";
    }
  }
  const analyzed: Cell = {
    id: "analyzed",
    label: "Analyzed",
    count: search.response ? d.analyzedCount : null,
    tone: "accent",
    state: analyzedState,
    detail: analyzedDetail,
    retry: analyzedRetry,
    pending: search.response && f.eligible > 0 ? `of ${f.eligible}` : undefined,
    extra: costLine(state.sessionCost),
  };

  return [found, safety, geoCell("highway", "Highway", f.removedByHighway), geoCell("rail", "Rail", f.removedByRail), eligible, analyzed];
}

const TONE_BAR: Record<Cell["tone"], string> = {
  safety: STAGE_META.safety.dot,
  highway: STAGE_META.highway.dot,
  rail: STAGE_META.rail.dot,
  accent: "bg-accent",
  ink: "bg-ink",
};

export function Funnel({
  state,
  derived,
  actions,
}: {
  state: PipelineState;
  derived: Derived;
  actions: PipelineActions;
}) {
  const cells = buildFunnelCells(state, derived, actions);
  const skipped = state.search.response?.skipped;
  const summary = cells
    .map((c) => `${c.label} ${c.count === null ? "not started" : c.count}${c.state === "running" ? ", running" : c.state === "failed" ? ", needs attention" : ""}`)
    .join("; ");

  return (
    <section aria-labelledby="funnel-title" className="space-y-2">
      <SectionHeading
        id="funnel-title"
        aside={
          derived.busy ? (
            <button type="button" className="btn btn-danger btn-sm" onClick={actions.stop}>
              <StopIcon size={12} /> Stop run
            </button>
          ) : null
        }
      >
        Funnel
      </SectionHeading>
      <p className="sr-only" role="status" aria-live="polite">
        {summary}
      </p>
      <ol className="grid grid-cols-2 border-t border-l border-rule-strong bg-surface sm:grid-cols-3 xl:grid-cols-6" data-testid="funnel">
        {cells.map((c) => (
          <li key={c.id} className="relative border-r border-b border-rule-strong p-3 pt-3.5" data-stage={c.id} data-state={c.state}>
            <span aria-hidden="true" className={`absolute inset-x-0 top-0 h-[3px] ${TONE_BAR[c.tone]}`} />
            <p className="text-[11px] font-semibold tracking-[0.08em] text-muted uppercase">{c.label}</p>
            <p className="mt-0.5 flex items-baseline gap-1.5">
              <span className="num text-[28px] leading-none font-semibold" data-testid={`funnel-${c.id}`}>
                {c.count === null ? "–" : `${c.count > 0 ? (c.prefix ?? "") : ""}${num(c.count)}`}
              </span>
              {c.pending && <span className="num text-xs text-muted">{c.pending}</span>}
            </p>
            <p className="mt-1.5 flex min-h-8 items-start gap-1 text-xs text-ink-soft">
              {c.state === "running" && <Spinner size={12} className="mt-0.5 shrink-0 text-accent" />}
              {c.state === "done" && <CheckIcon size={12} className="mt-0.5 shrink-0 text-accent" />}
              {c.state === "failed" && <AlertIcon size={12} className="mt-0.5 shrink-0 text-safety" />}
              <span>{c.detail}</span>
            </p>
            {c.extra && (
              <p className="num mt-1 text-[11px] text-ink-soft" data-testid={`funnel-${c.id}-extra`}>
                {c.extra}
              </p>
            )}
            {c.retry && (
              <button type="button" className="btn btn-secondary btn-sm mt-1" onClick={c.retry.run}>
                {c.retry.label}
              </button>
            )}
          </li>
        ))}
      </ol>
      {skipped && (
        <p className="text-xs text-muted">
          The source also returned listings that were skipped before the funnel: {num(skipped.outsideRadius)} outside the radius,{" "}
          {num(skipped.outsideBudget)} outside the budget, {num(skipped.wrongType)} of another type, {num(skipped.underContract)} under
          contract, {num(skipped.noCoordinates)} without coordinates.
        </p>
      )}
    </section>
  );
}
