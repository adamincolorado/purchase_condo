"use client";

import { Fragment, useId, useState } from "react";
import type { PipelineActions } from "../hooks/pipeline";
import type { AreaRow } from "../lib/ui/derive";
import type { SafetyOverride } from "../lib/types";
import { dateShort, EM_DASH, multiple, num, plural } from "../lib/ui/format";
import { GRADE_TONE } from "../lib/ui/theme";
import { ChevronIcon, RetryIcon, Spinner } from "./icons";
import { EmptyState, Meter, SectionHeading, Tag, Elapsed } from "./ui";

export function AreasTable({
  rows,
  loading,
  minScore,
  canResearch,
  actions,
}: {
  rows: AreaRow[];
  /** Areas are still being resolved. */
  loading: boolean;
  minScore: number;
  /** Live AI research is available, so an area can be researched again on request. */
  canResearch: boolean;
  actions: Pick<PipelineActions, "setOverride" | "retrySafety">;
}) {
  const [open, setOpen] = useState<string | null>(null);

  return (
    <section aria-labelledby="areas-title" className="space-y-2">
      <SectionHeading id="areas-title" aside={rows.length > 0 ? `${plural(rows.length, "area")} in use, minimum score ${minScore}` : null}>
        Areas
      </SectionHeading>
      {rows.length === 0 ? (
        <EmptyState title={loading ? "Resolving municipalities" : "No areas yet"}>
          {loading
            ? "Each listing is placed in its municipality; every distinct area is then researched once."
            : "Run a search to see the municipalities in use with their crime-based safety scores."}
        </EmptyState>
      ) : (
        // A size container, so an opened row's detail can match the visible width while the table scrolls sideways.
        <div className="panel @container overflow-x-auto">
          <table className="w-full min-w-[860px] border-collapse text-left text-[13px]">
            <caption className="sr-only">Municipalities of the found listings with crime statistics and a safety override.</caption>
            <thead>
              <tr className="border-b border-rule-strong bg-paper-deep text-[11px] tracking-[0.06em] text-ink-soft uppercase">
                <th scope="col" className="px-3 py-2 font-semibold">Area</th>
                <th scope="col" className="px-2 py-2 font-semibold">Safety</th>
                <th scope="col" className="px-2 py-2 font-semibold">Violent crime</th>
                <th scope="col" className="px-2 py-2 font-semibold">Property crime</th>
                <th scope="col" className="px-2 py-2 font-semibold">Data</th>
                <th scope="col" className="px-2 py-2 text-right font-semibold">Listings</th>
                <th scope="col" className="px-2 py-2 font-semibold">Research</th>
                <th scope="col" className="bg-paper-deep px-3 py-2 font-semibold md:sticky md:right-0">Decision</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <AreaTableRow
                  key={row.key}
                  row={row}
                  expanded={open === row.key}
                  onToggle={() => setOpen(open === row.key ? null : row.key)}
                  canResearch={canResearch}
                  actions={actions}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Rate({ per100k, ratio }: { per100k: number | null; ratio: number | null }) {
  if (per100k === null) return <span className="text-muted">{EM_DASH}</span>;
  const high = ratio !== null && ratio > 1.15;
  return (
    <span className="block whitespace-nowrap">
      <span className="num">{num(per100k)}</span>
      <span className="text-muted"> /100k</span>
      <span className={`num block text-xs ${high ? "font-semibold text-safety" : "text-ink-soft"}`}>{multiple(ratio)} national</span>
    </span>
  );
}

function AreaTableRow({
  row,
  expanded,
  onToggle,
  canResearch,
  actions,
}: {
  row: AreaRow;
  expanded: boolean;
  onToggle: () => void;
  canResearch: boolean;
  actions: Pick<PipelineActions, "setOverride" | "retrySafety">;
}) {
  const uid = useId();
  const a = row.assessment;
  const unassessed = a !== null && a.score === null;
  const area = row.listingArea.area;
  const busy = row.run?.state === "queued" || row.run?.state === "running";
  // Demo areas are invented, so there is nothing to research.
  const mayResearchAgain = canResearch && a !== null && a.method !== "sample" && !busy;
  const researchAgain = () => actions.retrySafety(row.key, { refresh: true });
  return (
    <Fragment>
      <tr className={`border-b border-rule align-top ${row.blocked ? "bg-safety-soft/50" : ""}`} data-testid="area-row" data-area={row.key}>
        <th scope="row" className="px-3 py-2.5 font-normal">
          <button
            type="button"
            className="group flex items-start gap-1 text-left"
            aria-expanded={expanded}
            aria-controls={`${uid}-detail`}
            onClick={onToggle}
          >
            <ChevronIcon size={14} className={`mt-1 shrink-0 text-muted transition-transform ${expanded ? "" : "-rotate-90"}`} />
            <span>
              <span className="block font-semibold group-hover:underline">{area.name}</span>
              <span className="block text-xs text-muted">
                {area.county ? `${area.county}, ` : ""}
                {area.state}
              </span>
            </span>
          </button>
          {row.blocked && (
            <span className="mt-1 ml-5 inline-block">
              <Tag tone="dark">{row.override === "block" ? "Blocked by you" : "Below your minimum"}</Tag>
            </span>
          )}
        </th>
        <td className="px-2 py-2.5">
          {a === null ? (
            <span className="text-muted">{row.run?.state === "failed" ? "Not assessed" : "Pending"}</span>
          ) : unassessed ? (
            <Tag tone="warn" title="It is not blocked, only flagged. Decide it with Allow or Block.">
              {a.method === "unavailable" ? "Not researched" : "Could not be assessed"}
            </Tag>
          ) : (
            <div className="flex w-32 items-center gap-2">
              <span className={`num inline-flex h-6 w-6 items-center justify-center rounded-[2px] text-xs font-bold ${a.grade ? GRADE_TONE[a.grade] : ""}`} title={`Grade ${a.grade}`}>
                {a.grade}
              </span>
              <Meter value={a.score} label={`Safety score for ${area.name}`} showLabel={false} className="flex-1" />
            </div>
          )}
          {a && !unassessed && <span className="sr-only">Grade {a.grade}</span>}
        </td>
        <td className="px-2 py-2.5">{a ? <Rate per100k={a.violentCrimePer100k} ratio={a.violentVsNational} /> : <span className="text-muted">{EM_DASH}</span>}</td>
        <td className="px-2 py-2.5">{a ? <Rate per100k={a.propertyCrimePer100k} ratio={a.propertyVsNational} /> : <span className="text-muted">{EM_DASH}</span>}</td>
        <td className="px-2 py-2.5">
          {a ? (
            <span className="block">
              <span className="num">{a.dataYear ?? EM_DASH}</span>
              <span className="block text-xs text-muted">{a.confidence} confidence</span>
            </span>
          ) : (
            <span className="text-muted">{EM_DASH}</span>
          )}
        </td>
        <td className="num px-2 py-2.5 text-right">{row.listingCount}</td>
        <td className="px-2 py-2.5">
          <ResearchState
            row={row}
            onRetry={() => actions.retrySafety(row.key)}
            onResearchAgain={mayResearchAgain && unassessed ? researchAgain : null}
          />
        </td>
        <td className={`px-3 py-2.5 md:sticky md:right-0 ${row.blocked ? "bg-[#f8ebe6]" : "bg-surface"}`}>
          <OverrideControl areaKey={row.key} areaName={area.name} value={row.override} onChange={(v) => actions.setOverride(row.key, v)} />
        </td>
      </tr>
      {expanded && (
        <tr id={`${uid}-detail`} className="border-b border-rule bg-paper">
          <td colSpan={8} className="px-3 py-3">
            {/* Pinned to the visible part of the table: on a narrow screen the text wraps instead of running off the edge. */}
            <div className="sticky left-3 w-[calc(100cqw-1.5rem)]">
              {a ? (
                <div className="grid gap-4 text-sm md:grid-cols-[1.4fr_1fr_1fr]">
                  <div>
                    <p>{a.summary}</p>
                    {a.hotspots.length > 0 && (
                      <p className="mt-2 text-xs text-ink-soft">
                        <span className="font-semibold">Hotspots:</span> {a.hotspots.join("; ")}
                      </p>
                    )}
                    <p className="mt-2 text-xs text-muted">
                      {a.method === "sample"
                        ? "Demo figures: invented for the sample data, not real crime statistics."
                        : a.method === "unavailable"
                          ? "No crime figures were collected for this area, so it has no score."
                          : `Built from reported crime statistics, researched ${dateShort(a.assessedAt)}.`}
                    </p>
                    {mayResearchAgain && (
                      <p className="mt-2 text-xs text-ink-soft">
                        <button type="button" className="btn btn-secondary btn-sm" onClick={researchAgain}>
                          <RetryIcon size={12} /> Research again
                        </button>
                        <span className="ml-2">Runs the web research anew; it counts toward the daily AI budget.</span>
                      </p>
                    )}
                  </div>
                  <BulletBlock title="Concerns" items={a.concerns} empty="None noted." />
                  <BulletBlock title="Positives" items={a.positives} empty="None noted." />
                  <div className="md:col-span-3">
                    <p className="panel-title">Sources</p>
                    {a.sources.length === 0 ? (
                      <p className="mt-1 text-xs text-muted">No sources.</p>
                    ) : (
                      <ul className="mt-1 space-y-0.5 text-[13px]">
                        {a.sources.map((s) => (
                          <li key={s.url} className="[overflow-wrap:anywhere]">
                            <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
                              {s.title}
                            </a>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-sm text-muted">No assessment yet.</p>
              )}
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function BulletBlock({ title, items, empty }: { title: string; items: string[]; empty: string }) {
  return (
    <div>
      <p className="panel-title">{title}</p>
      {items.length === 0 ? (
        <p className="mt-1 text-xs text-muted">{empty}</p>
      ) : (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[13px]">
          {items.map((i) => (
            <li key={i}>{i}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function doneLabel(row: AreaRow): string {
  const m = row.assessment?.method;
  return m === "unavailable" ? "Not researched" : m === "sample" ? "Done (demo figures)" : "Done";
}

function ResearchState({
  row,
  onRetry,
  onResearchAgain,
}: {
  row: AreaRow;
  onRetry: () => void;
  /** Offered for areas that ended without a score; null hides the button. */
  onResearchAgain: (() => void) | null;
}) {
  const run = row.run;
  const finished = (
    <span className="block text-xs">
      <span className="block text-ink-soft">{doneLabel(row)}</span>
      {onResearchAgain && (
        <button type="button" className="btn btn-secondary btn-sm mt-1" onClick={onResearchAgain}>
          <RetryIcon size={12} /> Research again
        </button>
      )}
    </span>
  );
  if (!run) return row.assessment ? finished : <span className="text-xs text-muted">Not started</span>;
  switch (run.state) {
    case "queued":
      return <span className="text-xs text-muted">Queued</span>;
    case "running":
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-accent-strong" role="status">
          <Spinner size={12} /> Researching {run.startedAt ? <Elapsed since={run.startedAt} /> : null}
        </span>
      );
    case "done":
      return finished;
    case "stopped":
    case "failed":
      return (
        <span className="block text-xs">
          <span className="block text-safety">{run.state === "stopped" ? "Stopped" : (run.message ?? "Failed")}</span>
          <button type="button" className="btn btn-secondary btn-sm mt-1" onClick={onRetry}>
            <RetryIcon size={12} /> Retry
          </button>
        </span>
      );
  }
}

const OVERRIDE_OPTIONS: { value: SafetyOverride | "auto"; label: string }[] = [
  { value: "auto", label: "Automatic" },
  { value: "allow", label: "Allow" },
  { value: "block", label: "Block" },
];

function OverrideControl({
  areaKey,
  areaName,
  value,
  onChange,
}: {
  areaKey: string;
  areaName: string;
  value: SafetyOverride | null;
  onChange: (value: SafetyOverride | null) => void;
}) {
  const current = value ?? "auto";
  return (
    <div role="radiogroup" aria-label={`Safety decision for ${areaName}`} className="inline-flex overflow-hidden rounded-[3px] border border-rule-strong">
      {OVERRIDE_OPTIONS.map((o) => {
        const checked = current === o.value;
        const tone = checked ? (o.value === "block" ? "bg-ink text-paper" : o.value === "allow" ? "bg-accent text-white" : "bg-paper-deep text-ink") : "bg-surface text-ink-soft hover:bg-paper-deep";
        return (
          <label
            key={o.value}
            className={`relative cursor-pointer border-r border-rule-strong px-2.5 py-1.5 text-xs font-medium last:border-r-0 focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-accent ${tone}`}
          >
            <input
              type="radio"
              className="sr-only"
              name={`override-${areaKey}`}
              value={o.value}
              checked={checked}
              onChange={() => onChange(o.value === "auto" ? null : o.value)}
            />
            {o.label}
          </label>
        );
      })}
    </div>
  );
}
