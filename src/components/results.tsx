"use client";

import type { PipelineActions } from "../hooks/pipeline";
import type { Derived, PipelineState } from "../hooks/pipeline-store";
import { displayListing } from "../lib/ui/display-listing";
import { SORT_OPTIONS, type ResultRow, type SortKey } from "../lib/ui/derive";
import { addressLine, bedsBaths, num, plural, usd } from "../lib/ui/format";
import { PROPERTY_TYPE_LABELS, RATING_LABELS } from "../lib/ui/theme";
import { AlertIcon, RetryIcon, SearchIcon, Spinner, StopIcon } from "./icons";
import { Countdown, EmptyState, ListingPhoto, Meter, Notice, RealtorPickTag, SectionHeading, Tag } from "./ui";

export function ResultsSection({
  state,
  derived,
  ranked,
  sort,
  onSort,
  realtorOnly,
  onRealtorOnly,
  realtorPickCount,
  selectedId,
  onSelect,
  onOpen,
  actions,
}: {
  state: PipelineState;
  derived: Derived;
  /** Eligible rows in display order. */
  ranked: ResultRow[];
  sort: SortKey;
  onSort: (key: SortKey) => void;
  /** Show only the realtor's picks among the ranked rows. */
  realtorOnly: boolean;
  onRealtorOnly: (on: boolean) => void;
  /** Realtor picks among the ranked rows, before the toggle narrows them. */
  realtorPickCount: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  actions: PipelineActions;
}) {
  const { search } = state;
  const waiting = derived.keptRows.filter((r) => r.outcome.pending.length > 0);
  const limit = derived.limits.maxAnalysesPerRun;
  const guardVisible = derived.unapproved.length > 0 && (!state.autoOpen || state.autoUsed >= limit);
  // The toggle stays while it is on, so it can always be turned off again.
  const showToggle = realtorPickCount > 0 || realtorOnly;
  const autoCapped = state.autoUsed >= limit && state.search.response !== null;

  return (
    <section aria-labelledby="results-title" className="space-y-3">
      <SectionHeading
        id="results-title"
        aside={
          search.response
            ? `${plural(ranked.length, "property", "properties")}${realtorOnly ? " from your realtor's list" : ""} passed every check${waiting.length ? `, ${waiting.length} still being checked` : ""}`
            : null
        }
      >
        Ranked results
      </SectionHeading>

      {search.phase === "failed" && (
        <Notice
          tone="error"
          role="alert"
          title="The search failed"
          action={
            <button type="button" className="btn btn-secondary btn-sm" onClick={actions.search}>
              <RetryIcon size={12} /> Try again
            </button>
          }
        >
          {search.error}
        </Notice>
      )}

      {(ranked.length > 0 || guardVisible || realtorOnly) && (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <label className="label" htmlFor="sort-select">
              Sort by
            </label>
            <select id="sort-select" className="field w-auto min-w-56" value={sort} onChange={(e) => onSort(e.target.value as SortKey)}>
              {SORT_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          {showToggle && (
            <label className="flex items-center gap-2 pb-2 text-sm">
              <input type="checkbox" checked={realtorOnly} onChange={(e) => onRealtorOnly(e.target.checked)} data-testid="realtor-only-toggle" />
              Realtor picks only ({realtorPickCount})
            </label>
          )}
          {guardVisible && (
            <div className="flex flex-wrap items-center gap-3 border border-accent/40 bg-accent-soft px-3 py-2" data-testid="money-guard">
              <p className="max-w-sm text-xs text-ink-soft">
                {autoCapped
                  ? `Automatic analysis stops after ${plural(limit, "property", "properties")} per run, because each analysis costs money.`
                  : state.aiBlocked
                    ? "AI analysis is unavailable right now. Once it is back, these properties are analyzed only when you ask."
                    : "These properties have not been analyzed. Each analysis costs money, so the rest start only when you ask."}
              </p>
              <button type="button" className="btn btn-primary" onClick={actions.analyzeMore} disabled={!!state.aiBlocked}>
                <SearchIcon size={14} />
                Analyze {derived.unapproved.length} more {derived.unapproved.length === 1 ? "property" : "properties"}
              </button>
            </div>
          )}
        </div>
      )}

      {search.phase === "idle" && !search.response && (
        <EmptyState title="No search yet">
          Set a ZIP code and budget, then press Search. Listings are checked for unsafe areas, highway frontage and rail lines before
          anything is analyzed.
        </EmptyState>
      )}
      {search.phase === "running" && (
        <div className="flex items-center gap-2 border border-rule bg-surface px-3 py-6 text-sm text-ink-soft" role="status">
          <Spinner className="text-accent" /> Searching listings
        </div>
      )}
      {search.phase === "done" && derived.listings.length === 0 && (
        <EmptyState title="No listings matched">
          Nothing in the source fits this ZIP, radius, budget and property types. Widen the radius or the price range and search again.
        </EmptyState>
      )}
      {search.phase === "done" && realtorOnly && ranked.length === 0 && (
        <EmptyState title="No realtor picks to show">
          None of the properties your realtor suggested has passed every check so far. Turn off &ldquo;Realtor picks only&rdquo; to see the others, or look in the
          removed list below.
        </EmptyState>
      )}
      {search.phase === "done" && !realtorOnly && derived.listings.length > 0 && ranked.length === 0 && waiting.length === 0 && (
        <EmptyState title="Every listing was removed">
          {derived.removedRows.length} {derived.removedRows.length === 1 ? "listing was" : "listings were"} removed by your filters. Loosen a buffer or the
          minimum safety score, or review the removed list below.
        </EmptyState>
      )}

      {ranked.length > 0 && (
        <ol className="space-y-3" data-testid="results-list">
          {ranked.map((row, i) => (
            <li key={row.item.listing.id}>
              <ResultCard
                row={row}
                rank={i + 1}
                selected={selectedId === row.item.listing.id}
                aiBlocked={!!state.aiBlocked}
                onSelect={() => onSelect(row.item.listing.id)}
                onOpen={() => onOpen(row.item.listing.id)}
                actions={actions}
              />
            </li>
          ))}
        </ol>
      )}

      {waiting.length > 0 && (
        <div className="panel">
          <p className="rule-b px-3 py-2 text-xs font-semibold text-ink-soft">
            Waiting on checks ({waiting.length}). These are not removed; they cannot be analyzed until every check has a result.
          </p>
          <ul className="divide-y divide-rule">
            {waiting.map((row) => (
              <li key={row.item.listing.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm" data-testid="waiting-row">
                <span className="min-w-0">
                  <button type="button" className="text-left font-medium hover:underline" onClick={() => onOpen(row.item.listing.id)}>
                    {addressLine(row.item.listing.address)}
                  </button>
                  <span className="num ml-2 text-xs text-muted">{usd(row.item.listing.price)}</span>
                  {row.item.listing.realtorPick && (
                    <span className="ml-2 inline-block align-middle">
                      <RealtorPickTag pick={row.item.listing.realtorPick} />
                    </span>
                  )}
                  <span className="block text-xs text-muted">{pendingText(row, state)}</span>
                </span>
                {derived.geoMissingIds.includes(row.item.listing.id) && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={actions.retryGeo}>
                    <RetryIcon size={12} /> Retry road and rail check
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function pendingText(row: ResultRow, state: PipelineState): string {
  const parts = row.outcome.pending.map((p) => {
    if (p === "area") return "municipality";
    if (p === "safety") {
      const area = state.areas[row.item.listing.id]?.area;
      const run = area ? state.safetyRuns[area.key] : undefined;
      const name = area ? ` for ${area.name}` : "";
      return run?.state === "failed" ? `safety research${name} failed` : `safety research${name}`;
    }
    return state.geoStage.state === "done" ? "road and rail check could not be completed" : "road and rail check";
  });
  return `Waiting on: ${parts.join(", ")}`;
}

export function ResultCard({
  row,
  rank,
  selected,
  aiBlocked,
  onSelect,
  onOpen,
  actions,
}: {
  row: ResultRow;
  rank: number;
  selected: boolean;
  aiBlocked: boolean;
  onSelect: () => void;
  onOpen: () => void;
  actions: Pick<PipelineActions, "analyzeOne">;
}) {
  const a = row.analysis;
  const listing = displayListing(row.item.listing, a);
  const title = addressLine(listing.address);
  const stats = [bedsBaths(listing.beds, listing.baths), listing.sqft ? `${num(listing.sqft)} sq ft` : null, listing.yearBuilt ? `Built ${listing.yearBuilt}` : null].filter(Boolean);

  return (
    <article
      className={`relative grid grid-cols-[112px_1fr] gap-3 border bg-surface p-2.5 transition-colors hover:border-rule-strong sm:grid-cols-[184px_1fr] sm:gap-4 sm:p-3 ${
        selected ? "border-accent shadow-[inset_3px_0_0_var(--color-accent)]" : "border-rule"
      }`}
      data-testid="result-card"
      data-listing={listing.id}
      data-status={row.status}
      aria-label={title}
    >
      <div className="relative self-start">
        <ListingPhoto url={listing.photos[0]} alt={`Primary photo of ${title}`} className="aspect-[4/3] w-full" />
        <span className="num absolute top-0 left-0 bg-ink px-1.5 py-0.5 text-[11px] font-semibold text-paper">#{rank}</span>
        {listing.photoCount > 0 && <span className="num absolute right-0 bottom-0 bg-ink/80 px-1.5 py-0.5 text-[10px] text-paper">{listing.photoCount} photos</span>}
      </div>

      <div className="min-w-0">
        {/* Phones: the score sits beside the price and the address gets the full width. */}
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 [grid-template-areas:'price_score''title_title''place_place'] sm:[grid-template-areas:'price_score''title_score''place_score']">
          <p className="flex flex-wrap items-baseline gap-x-2 [grid-area:price]">
            <span className="num text-[22px] leading-tight font-semibold" data-testid="card-price">
              {usd(listing.price)}
            </span>
            {row.pricePerSqft && <span className="num text-xs text-muted">{usd(Math.round(row.pricePerSqft))}/sq ft</span>}
          </p>
          <h3 className="text-[15px] leading-snug font-semibold [grid-area:title] [overflow-wrap:anywhere]">
            <button
              type="button"
              className="text-left after:absolute after:inset-0 hover:underline focus-visible:after:outline-2 focus-visible:after:outline-accent"
              onClick={() => {
                onSelect();
                onOpen();
              }}
            >
              {title}
            </button>
          </h3>
          <p className="text-xs text-muted [grid-area:place]">
            {listing.address.city}, {listing.address.state} {listing.address.zip} <span aria-hidden="true">·</span>{" "}
            <span className="num">{listing.distanceMiles.toFixed(1)} mi</span>
          </p>
          {a && !row.changedSinceAnalysis && (
            <div className="text-right [grid-area:score] sm:w-32" data-testid="card-deal">
              <p className="num text-[24px] leading-none font-semibold text-accent-strong sm:text-[28px]">{a.result.deal.score}</p>
              <p className="mt-0.5 text-[11px] font-semibold tracking-[0.06em] text-ink-soft uppercase">{RATING_LABELS[a.result.deal.rating]}</p>
              <Meter value={a.result.deal.score} label={`Deal score for ${title}`} showLabel={false} className="mt-1 hidden sm:block" />
            </div>
          )}
        </div>

        <p className="mt-1.5 text-[13px] text-ink-soft">
          {stats.join("  /  ")}
          {listing.hoaFeeMonthly !== null && (
            <>
              {"  /  "}HOA <span className="num">{usd(listing.hoaFeeMonthly)}</span>/mo
            </>
          )}
        </p>

        {a ? (
          <div className="mt-1.5 space-y-2">
            <p className="text-[13px] font-medium">{a.result.headline}</p>
            <div className="grid max-w-md grid-cols-2 gap-3">
              {a.result.photoReview.conditionScore === null ? (
                <p className="text-[11px] leading-none text-muted">
                  Photo condition
                  <span className="mt-1 block text-xs text-ink-soft">No photos to judge</span>
                </p>
              ) : (
                <Meter value={a.result.photoReview.conditionScore} label="Photo condition" />
              )}
              <Meter value={a.result.scores.overall} label="Overall" />
            </div>
          </div>
        ) : null}

        <div className="relative z-10 mt-2 flex flex-wrap items-center gap-1.5">
          {listing.realtorPick && <RealtorPickTag pick={listing.realtorPick} />}
          <Tag>{PROPERTY_TYPE_LABELS[listing.propertyType]}</Tag>
          {listing.priceReduction ? <Tag tone="accent">Price cut {usd(listing.priceReduction)}</Tag> : null}
          {(listing.notices ?? []).map((n) => (
            <Tag key={n} tone="warn">
              {n}
            </Tag>
          ))}
          {a?.method === "sample" && <Tag>Sample analysis</Tag>}
          {row.outcome.warnings.map((w) => (
            <Tag key={w} tone="warn" title={w}>
              <AlertIcon size={11} /> {w.startsWith("Safety could not") ? "Safety not assessed" : "Check note"}
            </Tag>
          ))}
          <StatusLine row={row} aiBlocked={aiBlocked} actions={actions} />
        </div>
      </div>
    </article>
  );
}

function StatusLine({ row, aiBlocked, actions }: { row: ResultRow; aiBlocked: boolean; actions: Pick<PipelineActions, "analyzeOne"> }) {
  const id = row.item.listing.id;
  if (row.changedSinceAnalysis) {
    return (
      <>
        <Tag tone="warn">Listing changed since this analysis</Tag>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => actions.analyzeOne(id, { force: true })} disabled={aiBlocked || row.status === "analyzing" || row.status === "queued"}>
          <RetryIcon size={12} /> Re-analyze
        </button>
      </>
    );
  }
  switch (row.status) {
    case "queued":
      return <span className="chip border-rule-strong bg-paper-deep text-ink-soft">Queued for analysis</span>;
    case "analyzing":
      return (
        <span className="chip border-accent/40 bg-accent-soft text-accent-strong" role="status">
          <Spinner size={11} />
          {row.job?.state === "waiting" && row.job.retryAt ? (
            <>
              Rate limited, retrying in <Countdown until={row.job.retryAt} />
            </>
          ) : (
            "Analyzing"
          )}
        </span>
      );
    case "failed":
      return (
        <>
          {/* A failure reason can be a full sentence: it wraps inside the card instead of running out of it. */}
          <span className="chip max-w-full whitespace-normal border-safety/40 bg-surface text-ink" role="status">
            <AlertIcon size={11} className="shrink-0 text-safety" /> {row.job?.message ?? "Analysis failed"}
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => actions.analyzeOne(id)} disabled={aiBlocked}>
            <RetryIcon size={12} /> Retry
          </button>
        </>
      );
    case "declined":
      return <Tag tone="warn">The AI declined to analyze this listing</Tag>;
    case "not_analyzed":
      return (
        <>
          <span className="chip border-rule-strong bg-surface text-muted">Not analyzed yet</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => actions.analyzeOne(id)} disabled={aiBlocked}>
            Analyze
          </button>
        </>
      );
    default:
      return null;
  }
}

export function StopInline({ onStop }: { onStop: () => void }) {
  return (
    <button type="button" className="btn btn-danger btn-sm" onClick={onStop}>
      <StopIcon size={12} /> Stop
    </button>
  );
}
