"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PipelineActions } from "../hooks/pipeline";
import type { PipelineState } from "../hooks/pipeline-store";
import { featureLabel } from "../lib/pipeline/filters";
import { ROAD_CLASSES, type AnalysisResult, type Listing, type ListingEvent, type PropertyAnalysis, type RoomCondition, type SafetyAssessment } from "../lib/types";
import type { ResultRow } from "../lib/ui/derive";
import { displayListing, isEarlierAnalysis } from "../lib/ui/display-listing";
import { addressLine, bedsBaths, costUsd, dateShort, dateTime, EM_DASH, feet, multiple, num, plural, titleCase, usd } from "../lib/ui/format";
import { realtorPickFacts } from "../lib/ui/realtor-list";
import { GRADE_TONE, PROPERTY_TYPE_LABELS, RATING_LABELS, ROAD_CLASS_LABELS } from "../lib/ui/theme";
import { AlertIcon, CloseIcon, ExternalIcon, RetryIcon, Spinner } from "./icons";
import { Countdown, ListingPhoto, Meter, Notice, RealtorPickTag, StageChip, Tag } from "./ui";

export function PropertyDetail({
  row,
  state,
  actions,
  onClose,
}: {
  row: ResultRow | null;
  state: PipelineState;
  actions: Pick<PipelineActions, "analyzeOne">;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const isOpen = row !== null;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) dialog.showModal();
    if (!isOpen && dialog.open) dialog.close();
  }, [isOpen]);

  return (
    <dialog
      ref={ref}
      className="drawer"
      aria-labelledby="detail-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) ref.current?.close();
      }}
    >
      {row && <DetailBody key={row.item.listing.id} row={row} state={state} actions={actions} onClose={() => ref.current?.close()} />}
    </dialog>
  );
}

function DetailBody({
  row,
  state,
  actions,
  onClose,
}: {
  row: ResultRow;
  state: PipelineState;
  actions: Pick<PipelineActions, "analyzeOne">;
  onClose: () => void;
}) {
  const { listing } = row.item;
  const analysis = row.analysis;
  const result = analysis?.result ?? null;
  const title = addressLine(listing.address);
  const photos = analysis && analysis.photoUrls.length > 0 ? analysis.photoUrls : listing.photos;
  const [photoIndex, setPhotoIndex] = useState(0);
  const galleryRef = useRef<HTMLDivElement>(null);
  const geo = state.geo[listing.id] ?? null;
  const areaKey = state.areas[listing.id]?.area.key;
  const safety = areaKey ? (state.safety[areaKey] ?? null) : null;
  const aiBlocked = !!state.aiBlocked;

  function showPhoto(oneBased: number) {
    if (oneBased < 1 || oneBased > photos.length) return;
    setPhotoIndex(oneBased - 1);
    galleryRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start justify-between gap-3 border-b border-rule-strong bg-surface px-4 py-3">
        <div className="min-w-0">
          <h2 id="detail-title" className="text-lg leading-tight font-bold">
            {title}
          </h2>
          <p className="text-xs text-muted">
            {listing.address.city}, {listing.address.state} {listing.address.zip} <span aria-hidden="true">·</span>{" "}
            {PROPERTY_TYPE_LABELS[listing.propertyType]} <span aria-hidden="true">·</span> <span className="num">{listing.distanceMiles.toFixed(1)} mi</span> from the search center
          </p>
          <p className="mt-1 flex flex-wrap items-baseline gap-x-3">
            <span className="num text-2xl font-semibold">{usd(listing.price)}</span>
            {row.pricePerSqft && <span className="num text-xs text-muted">{usd(Math.round(row.pricePerSqft))}/sq ft</span>}
            {listing.priceReduction ? <Tag tone="accent">Price cut {usd(listing.priceReduction)}</Tag> : null}
            {listing.realtorPick && <RealtorPickTag pick={listing.realtorPick} />}
          </p>
        </div>
        <button type="button" className="btn btn-secondary shrink-0" onClick={onClose} aria-label="Close property details">
          <CloseIcon /> Close
        </button>
      </div>

      <div className="flex-1 space-y-6 overflow-y-auto px-4 py-4">
        {/* Photos */}
        <div ref={galleryRef} className="scroll-mt-2">
          <ListingPhoto url={photos[photoIndex]} alt={`Photo ${photoIndex + 1} of ${photos.length}: ${title}`} size="large" className="aspect-[4/3] w-full" priority />
          {photos.length > 1 && (
            <div className="mt-1.5 flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label="Photos">
              {photos.map((url, i) => (
                <button
                  key={`${url}-${i}`}
                  type="button"
                  className={`relative shrink-0 border-2 ${i === photoIndex ? "border-accent" : "border-transparent hover:border-rule-strong"}`}
                  onClick={() => setPhotoIndex(i)}
                  aria-label={`Show photo ${i + 1} of ${photos.length}`}
                  aria-current={i === photoIndex}
                >
                  <ListingPhoto url={url} alt="" className="h-14 w-[75px]" />
                  <span className="num absolute bottom-0 left-0 bg-ink/80 px-1 text-[10px] text-paper">{i + 1}</span>
                </button>
              ))}
            </div>
          )}
          <p className="num mt-1 text-xs text-muted">
            Photo {photoIndex + 1} of {photos.length}
            {analysis && analysis.photoUrls.length < listing.photoCount ? ` (the analysis used ${analysis.photoUrls.length} of ${listing.photoCount})` : ""}
          </p>
        </div>

        <AnalysisState row={row} aiBlocked={aiBlocked} actions={actions} />
        {analysis?.method === "sample" && (
          <Notice tone="warn" title="Sample analysis: generated by fixed rules, not by an AI model">
            The scores and bullet points below come from simple rules applied to the listing data. They are not a real review of this property or its photos.
          </Notice>
        )}

        {result && analysis ? (
          <>
            <section aria-labelledby="d-summary">
              <h3 id="d-summary" className="text-[17px] leading-snug font-semibold">
                {result.headline}
              </h3>
              <p className="mt-1.5 text-sm text-ink-soft">{result.summary}</p>
            </section>
            <DealSection result={result} price={listing.price} />
            <StrengthsWeaknesses result={result} />
            <PhotoReview result={result} photoCount={photos.length} onShowPhoto={showPhoto} />
            <Questions items={result.questionsToAsk} />
          </>
        ) : null}

        <Proximity geo={geo} state={state} />
        <AreaSafety safety={safety} />
        <Comps row={row} />
        <Facts row={row} />
        {analysis && <Metadata analysis={analysis} row={row} aiBlocked={aiBlocked} actions={actions} />}
      </div>
    </div>
  );
}

function Section({ title, id, children, aside }: { title: string; id: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section aria-labelledby={id} className="border-t border-rule-strong pt-3">
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={id} className="panel-title">
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function AnalysisState({ row, aiBlocked, actions }: { row: ResultRow; aiBlocked: boolean; actions: Pick<PipelineActions, "analyzeOne"> }) {
  const id = row.item.listing.id;
  if (row.changedSinceAnalysis) {
    return (
      <Notice
        tone="warn"
        title="This listing changed since it was analyzed"
        action={
          <button type="button" className="btn btn-secondary btn-sm" disabled={aiBlocked || row.status === "analyzing" || row.status === "queued"} onClick={() => actions.analyzeOne(id, { force: true })}>
            <RetryIcon size={12} /> Re-analyze
          </button>
        }
      >
        The price, photos or size differ from the snapshot the analysis was based on, so the numbers below may be out of date. Re-analyzing costs a new
        analysis and only runs when you press the button.
      </Notice>
    );
  }
  if (row.analysis) return null;
  const outcome = row.outcome;
  if (outcome.excluded)
    return (
      <Notice title="Removed by your filters">
        {row.item.listing.realtorPick ? "Your realtor suggested this property, but it was removed. " : ""}This property is not analyzed because it was removed. Facts and distances are shown below.
      </Notice>
    );
  switch (row.status) {
    case "queued":
      return <Notice title="Queued for analysis">It will start as soon as a slot is free.</Notice>;
    case "analyzing":
      return (
        <Notice title="Analysis in progress" role="status">
          <Spinner className="mr-1.5 inline text-accent" />
          {row.job?.state === "waiting" && row.job.retryAt ? (
            <>
              Rate limited, retrying in <Countdown until={row.job.retryAt} />
            </>
          ) : (
            "Reviewing the listing and its photos."
          )}
        </Notice>
      );
    case "failed":
      return (
        <Notice tone="error" role="alert" title="The analysis failed" action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => actions.analyzeOne(id)} disabled={aiBlocked}><RetryIcon size={12} /> Retry</button>}>
          {row.job?.message}
        </Notice>
      );
    case "declined":
      return <Notice tone="warn" title="The AI declined to analyze this listing">{"It will not be retried. The facts and distances below are still available."}</Notice>;
    default:
      return outcome.pending.length > 0 ? (
        <Notice title="Waiting on checks">This property is analyzed once every safety, road and rail check has a result.</Notice>
      ) : (
        <Notice
          title="Not analyzed yet"
          action={
            <button type="button" className="btn btn-primary btn-sm" disabled={aiBlocked} onClick={() => actions.analyzeOne(id)}>
              Analyze this property
            </button>
          }
        >
          Analyses cost money, so this runs only when you ask for it.
        </Notice>
      );
  }
}

// ---- deal ---------------------------------------------------------------------

function FairValueBar({ low, high, ask }: { low: number; high: number; ask: number }) {
  const lo = Math.min(low, ask) * 0.94;
  const hi = Math.max(high, ask) * 1.06;
  const pos = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  const relation =
    ask < low
      ? `${Math.round(((low - ask) / low) * 100)}% below the low end of fair value`
      : ask > high
        ? `${Math.round(((ask - high) / high) * 100)}% above the high end of fair value`
        : "inside the fair value range";
  return (
    <figure>
      <div className="relative mt-5 h-9" role="img" aria-label={`Fair value ${usd(low)} to ${usd(high)}. Asking price ${usd(ask)} is ${relation}.`}>
        <div className="meter-track absolute inset-x-0 top-5 h-3" />
        <div className="absolute top-5 h-3 bg-accent" style={{ left: pos(low), width: `calc(${pos(high)} - ${pos(low)})` }} />
        <div className="absolute top-0 flex -translate-x-1/2 flex-col items-center" style={{ left: pos(ask) }}>
          <span className="num mb-0.5 bg-ink px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap text-paper">Ask {usd(ask)}</span>
          <span className="h-5 w-0.5 bg-ink" />
        </div>
      </div>
      <figcaption className="mt-1 flex justify-between text-xs">
        <span>
          Fair value <span className="num font-semibold">{usd(low)}</span> to <span className="num font-semibold">{usd(high)}</span>
        </span>
        <span className="text-muted">Asking is {relation}</span>
      </figcaption>
    </figure>
  );
}

function DealSection({ result, price }: { result: AnalysisResult; price: number }) {
  const d = result.deal;
  return (
    <Section title="The deal" id="d-deal" aside={<Tag tone={result.confidence === "high" ? "accent" : "neutral"}>{result.confidence} confidence</Tag>}>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div>
          <p className="num text-4xl leading-none font-semibold text-accent-strong">{d.score}</p>
          <p className="mt-1 text-[11px] font-semibold tracking-[0.07em] text-ink-soft uppercase">{RATING_LABELS[d.rating]}</p>
        </div>
        <Meter value={d.score} label="Deal score" className="min-w-40 flex-1" />
      </div>
      <FairValueBar low={d.fairValueLow} high={d.fairValueHigh} ask={price} />
      <div className="mt-3 grid gap-4 text-sm md:grid-cols-2">
        <div>
          <p className="panel-title">Reasoning</p>
          <p className="mt-1">{d.reasoning}</p>
        </div>
        <div>
          <p className="panel-title">Negotiation</p>
          <p className="mt-1">{d.negotiation}</p>
        </div>
      </div>
    </Section>
  );
}

// ---- strengths / weaknesses -------------------------------------------------------

const GROUPS = [
  { id: "location", label: "Location", blurb: "Neighborhood, access, surroundings" },
  { id: "property", label: "Property", blurb: "The building, complex and association" },
  { id: "unit", label: "Unit", blurb: "The unit itself" },
] as const;

function StrengthsWeaknesses({ result }: { result: AnalysisResult }) {
  return (
    <Section
      title="Strengths and weaknesses"
      id="d-sw"
      aside={<span className="num text-xs text-muted">Overall {result.scores.overall}/100</span>}
    >
      <div className="space-y-4" data-testid="strengths-weaknesses">
        {GROUPS.map((g) => (
          <div key={g.id} className="border border-rule bg-surface" data-testid={`sw-${g.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-rule bg-paper-deep px-3 py-1.5">
              <h4 className="text-sm font-bold">
                {g.label} <span className="ml-1 text-xs font-normal text-muted">{g.blurb}</span>
              </h4>
              <Meter value={result.scores[g.id]} label={`${g.label} score`} className="w-40" />
            </div>
            <div className="grid divide-rule md:grid-cols-2 md:divide-x">
              <BulletList kind="strength" items={result.strengths[g.id]} group={g.label} />
              <BulletList kind="weakness" items={result.weaknesses[g.id]} group={g.label} />
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}

function BulletList({ kind, items, group }: { kind: "strength" | "weakness"; items: string[]; group: string }) {
  const strength = kind === "strength";
  return (
    <div className="px-3 py-2.5">
      <p className={`text-[11px] font-semibold tracking-[0.08em] uppercase ${strength ? "text-accent" : "text-ink-soft"}`}>
        {strength ? "Strengths" : "Weaknesses"}
        <span className="sr-only"> for {group}</span>
      </p>
      {items.length === 0 ? (
        <p className="mt-1 text-xs text-muted">None noted.</p>
      ) : (
        <ul className="mt-1.5 space-y-1.5 text-[13.5px]">
          {items.map((item) => (
            <li key={item} className="flex gap-2">
              <span aria-hidden="true" className={`num mt-px w-3 shrink-0 text-center font-bold ${strength ? "text-accent" : "text-ink-soft"}`}>
                {strength ? "+" : "−"}
              </span>
              <span>{item}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---- photo review ---------------------------------------------------------------------

const CONDITION_TONE: Record<RoomCondition, "accent" | "neutral" | "warn"> = { excellent: "accent", good: "accent", fair: "neutral", poor: "warn" };

function PhotoReview({ result, photoCount, onShowPhoto }: { result: AnalysisResult; photoCount: number; onShowPhoto: (n: number) => void }) {
  const r = result.photoReview;
  return (
    <Section title="Photo review" id="d-photos" aside={<Tag>{r.coverage} photo coverage</Tag>}>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        {r.conditionScore === null ? (
          <p className="min-w-48 flex-1 text-sm font-semibold">No photos to judge</p>
        ) : (
          <Meter value={r.conditionScore} label="Condition shown in photos" className="min-w-48 flex-1" />
        )}
        {r.conditionScore !== null && (
          <p className="text-sm">
            <span className="text-muted">Finish level: </span>
            <span className="font-semibold">{titleCase(r.finishLevel)}</span>
          </p>
        )}
      </div>
      <p className="mt-2 text-sm">{r.overview}</p>
      {r.rooms.length === 0 ? (
        <p className="mt-3 text-sm text-muted">No room-by-room review: the listing had no photos to review.</p>
      ) : (
      <ul className="mt-3 divide-y divide-rule border border-rule bg-surface">
        {r.rooms.map((room, i) => (
          <li key={`${room.room}-${i}`} className="grid gap-x-3 gap-y-1 px-3 py-2 text-sm sm:grid-cols-[130px_1fr]">
            <div>
              <p className="font-semibold">{room.room}</p>
              <Tag tone={CONDITION_TONE[room.condition]}>{room.condition}</Tag>
            </div>
            <div>
              <p>{room.notes}</p>
              {room.photoRefs.length > 0 && (
                <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                  Seen in
                  {room.photoRefs.map((n) => (
                    <button
                      key={n}
                      type="button"
                      className="btn btn-secondary btn-sm num"
                      onClick={() => onShowPhoto(n)}
                      disabled={n < 1 || n > photoCount}
                      aria-label={`Show photo ${n}`}
                    >
                      Photo {n}
                    </button>
                  ))}
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
      )}
      <div className="mt-3 grid gap-4 text-sm md:grid-cols-2">
        <div>
          <p className="panel-title">Red flags</p>
          {r.redFlags.length === 0 ? (
            <p className="mt-1 text-xs text-muted">None seen in the photos.</p>
          ) : (
            <ul className="mt-1 space-y-1">
              {r.redFlags.map((f) => (
                <li key={f} className="flex gap-1.5 border-l-2 border-ink bg-paper-deep px-2 py-1">
                  <AlertIcon size={14} className="mt-0.5 shrink-0" />
                  {f}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <p className="panel-title">What the photos do not show</p>
          {r.notShown.length === 0 ? (
            <p className="mt-1 text-xs text-muted">Nothing notable is missing.</p>
          ) : (
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {r.notShown.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Section>
  );
}

function Questions({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <Section title="Questions to ask" id="d-questions">
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        {items.map((q) => (
          <li key={q}>{q}</li>
        ))}
      </ol>
    </Section>
  );
}

// ---- proximity ------------------------------------------------------------------------

function Proximity({ geo, state }: { geo: PipelineState["geo"][string] | null; state: PipelineState }) {
  const { settings } = state;
  return (
    <Section title="Nearest roads and rail" id="d-geo">
      {!geo ? (
        <p className="text-sm text-muted">Road and rail distances have not been checked for this listing.</p>
      ) : (
        <>
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">Nearest road of each class and nearest rail line</caption>
            <thead>
              <tr className="border-b border-rule-strong text-left text-[11px] tracking-[0.06em] text-ink-soft uppercase">
                <th scope="col" className="py-1.5 pr-2 font-semibold">Feature</th>
                <th scope="col" className="py-1.5 pr-2 font-semibold">Nearest</th>
                <th scope="col" className="py-1.5 pr-2 text-right font-semibold">Distance</th>
                <th scope="col" className="py-1.5 font-semibold">Against your filter</th>
              </tr>
            </thead>
            <tbody>
              {ROAD_CLASSES.map((cls) => {
                const f = geo.roads[cls];
                const counts = settings.roadClasses.includes(cls);
                return (
                  <tr key={cls} className="border-b border-rule align-top">
                    <th scope="row" className="py-1.5 pr-2 text-left font-normal">{ROAD_CLASS_LABELS[cls].label}</th>
                    <td className="py-1.5 pr-2">{f ? featureLabel(f) : <span className="text-muted">None within {feet(geo.searchRadiusFt)}</span>}</td>
                    <td className="num py-1.5 pr-2 text-right">{f ? feet(f.distanceFt) : EM_DASH}</td>
                    <td className="py-1.5">
                      {!counts ? (
                        <span className="text-xs text-muted">Not counted</span>
                      ) : f && f.distanceFt <= settings.highwayBufferFt ? (
                        <StageChip stage="highway">Inside {feet(settings.highwayBufferFt)}</StageChip>
                      ) : (
                        <span className="text-xs text-accent-strong">Clear</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              <tr className="align-top">
                <th scope="row" className="py-1.5 pr-2 text-left font-normal">Rail</th>
                <td className="py-1.5 pr-2">{geo.rail ? featureLabel(geo.rail) : <span className="text-muted">None within {feet(geo.searchRadiusFt)}</span>}</td>
                <td className="num py-1.5 pr-2 text-right">{geo.rail ? feet(geo.rail.distanceFt) : EM_DASH}</td>
                <td className="py-1.5">
                  {geo.rail && geo.rail.distanceFt <= settings.railBufferFt ? (
                    <StageChip stage="rail">Inside {feet(settings.railBufferFt)}</StageChip>
                  ) : (
                    <span className="text-xs text-accent-strong">Clear</span>
                  )}
                </td>
              </tr>
            </tbody>
          </table>
          <p className="mt-1.5 text-xs text-muted">
            Map data {geo.dataDate ? `from ${dateShort(geo.dataDate)}` : "of unknown date"}, source: {geo.source}. Features beyond {feet(geo.searchRadiusFt)} were not looked for.
          </p>
        </>
      )}
    </Section>
  );
}

function AreaSafety({ safety }: { safety: SafetyAssessment | null }) {
  return (
    <Section title="Area safety" id="d-safety">
      {!safety ? (
        <p className="text-sm text-muted">This area has not been assessed yet.</p>
      ) : (
        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-semibold">{safety.area.name}</span>
            {safety.score === null ? (
              <Tag tone="warn">{safety.method === "unavailable" ? "Not researched" : "Could not be assessed"}</Tag>
            ) : (
              <>
                <span className={`num inline-flex h-6 w-6 items-center justify-center rounded-[2px] text-xs font-bold ${safety.grade ? GRADE_TONE[safety.grade] : ""}`}>{safety.grade}</span>
                <Meter value={safety.score} label="Safety score" className="w-40" />
              </>
            )}
          </div>
          {safety.method === "sample" && <p className="text-xs text-ink-soft">Demo figures: these safety numbers are invented, not real crime statistics.</p>}
          <p>{safety.summary}</p>
          {safety.score !== null && (
            <p className="text-xs text-ink-soft">
              Violent crime <span className="num">{num(safety.violentCrimePer100k)}</span>/100k ({multiple(safety.violentVsNational)} US), property crime{" "}
              <span className="num">{num(safety.propertyCrimePer100k)}</span>/100k ({multiple(safety.propertyVsNational)} US), data year{" "}
              <span className="num">{safety.dataYear ?? EM_DASH}</span>, {safety.confidence} confidence.
            </p>
          )}
        </div>
      )}
    </Section>
  );
}

function Comps({ row }: { row: ResultRow }) {
  const m = row.item.market;
  return (
    <Section
      title="Comparable listings"
      id="d-comps"
      aside={m.pricePerSqftPercentile !== null ? <span className="num text-xs text-muted">$/sq ft percentile {m.pricePerSqftPercentile} (low = cheap)</span> : null}
    >
      {m.comps.length === 0 ? (
        <p className="text-sm text-muted">No comparable listings were found.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse text-[13px]">
            <caption className="sr-only">Most similar nearby listings</caption>
            <thead>
              <tr className="border-b border-rule-strong text-left text-[11px] tracking-[0.06em] text-ink-soft uppercase">
                <th scope="col" className="py-1.5 pr-2 font-semibold">Address</th>
                <th scope="col" className="py-1.5 pr-2 font-semibold">Status</th>
                <th scope="col" className="py-1.5 pr-2 text-right font-semibold">Price</th>
                <th scope="col" className="py-1.5 pr-2 text-right font-semibold">$/sq ft</th>
                <th scope="col" className="py-1.5 pr-2 font-semibold">Bd / ba</th>
                <th scope="col" className="py-1.5 text-right font-semibold">Away</th>
              </tr>
            </thead>
            <tbody>
              {m.comps.map((c) => (
                <tr key={c.id} className="border-b border-rule">
                  <td className="py-1.5 pr-2">
                    {c.address}
                    <span className="block text-xs text-muted">{c.city}</span>
                  </td>
                  <td className="py-1.5 pr-2">{c.status === "sold" ? `Sold ${dateShort(c.soldDate)}` : "Active"}</td>
                  <td className="num py-1.5 pr-2 text-right">{usd(c.price)}</td>
                  <td className="num py-1.5 pr-2 text-right">{c.pricePerSqft ? usd(Math.round(c.pricePerSqft)) : EM_DASH}</td>
                  <td className="num py-1.5 pr-2">{bedsBaths(c.beds, c.baths)}</td>
                  <td className="num py-1.5 text-right">{c.distanceMiles.toFixed(1)} mi</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1.5 text-xs text-muted">
            Pool of <span className="num">{m.pool.sampleSize}</span> listings: median <span className="num">{usd(m.pool.medianPrice)}</span>, median{" "}
            <span className="num">{m.pool.medianPricePerSqft ? usd(Math.round(m.pool.medianPricePerSqft)) : EM_DASH}</span>/sq ft.
          </p>
        </div>
      )}
    </Section>
  );
}

const HISTORY_ROWS = 12;
/** Below this, the model was told it only had thumbnails (the same limit as in the analysis prompt). */
const SMALL_PHOTO_EDGE_PX = 500;

function lastSoldText(l: Listing): string {
  if (l.lastSoldPrice === null || l.lastSoldPrice === undefined) return l.lastSoldDate ? dateShort(l.lastSoldDate) : EM_DASH;
  return l.lastSoldDate ? `${usd(l.lastSoldPrice)}, ${dateShort(l.lastSoldDate)}` : usd(l.lastSoldPrice);
}

function valueEstimateText(e: Listing["valueEstimate"]): ReactNode {
  if (!e) return EM_DASH;
  const range = e.low !== null && e.high !== null ? `${usd(e.low)} to ${usd(e.high)}, ` : "";
  return (
    <>
      {usd(e.value)}
      <span className="block text-xs text-muted">
        {range}
        {plural(e.providers, "provider")}
      </span>
      <span className="block text-xs text-muted">Automated estimate from the listing source, not an appraisal</span>
    </>
  );
}

function PriceHistory({ history, asOf }: { history: ListingEvent[]; asOf: string | null }) {
  const shown = history.slice(0, HISTORY_ROWS);
  const more = history.length - shown.length;
  return (
    <div className="mt-3 overflow-x-auto" data-testid="price-history">
      <h4 className="mb-1 text-[11px] tracking-[0.06em] text-muted uppercase">Price history</h4>
      <table className="w-full min-w-[320px] border-collapse text-[13px]">
        <caption className="sr-only">Listing and sale events, newest first</caption>
        <thead>
          <tr className="border-b border-rule-strong text-left text-[11px] tracking-[0.06em] text-ink-soft uppercase">
            <th scope="col" className="py-1.5 pr-2 font-semibold">Date</th>
            <th scope="col" className="py-1.5 pr-2 font-semibold">Event</th>
            <th scope="col" className="py-1.5 text-right font-semibold">Price</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((e, i) => (
            <tr key={`${e.date}-${e.event}-${i}`} className="border-b border-rule">
              <td className="num py-1.5 pr-2">{dateShort(e.date)}</td>
              <td className="py-1.5 pr-2">{e.event}</td>
              <td className="num py-1.5 text-right">{usd(e.price)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {more > 0 && (
        <details className="mt-1 text-[13px]">
          <summary className="cursor-pointer text-xs text-muted">and {plural(more, "earlier event")}</summary>
          <table className="mt-1 w-full min-w-[320px] border-collapse">
            <caption className="sr-only">Earlier listing and sale events, newest first</caption>
            <tbody>
              {history.slice(HISTORY_ROWS).map((e, i) => (
                <tr key={`${e.date}-${e.event}-${i}`} className="border-b border-rule">
                  <td className="num py-1.5 pr-2">{dateShort(e.date)}</td>
                  <td className="py-1.5 pr-2">{e.event}</td>
                  <td className="num py-1.5 text-right">{usd(e.price)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {asOf && (
        <p className="mt-1 text-xs text-muted" data-testid="price-history-as-of">
          As recorded when this listing was analyzed ({dateShort(asOf)}). Later changes show up after it is analyzed again.
        </p>
      )}
    </div>
  );
}

function Facts({ row }: { row: ResultRow }) {
  const l = displayListing(row.item.listing, row.analysis);
  // The search rows carry no history, so what is shown is the record as it stood when the listing was analyzed.
  const historyAsOf = (row.item.listing.history ?? []).length === 0 ? (row.analysis?.analyzedAt ?? null) : null;
  const facts: [string, ReactNode][] = [
    ["Type", PROPERTY_TYPE_LABELS[l.propertyType]],
    ["Bedrooms / baths", bedsBaths(l.beds, l.baths)],
    ["Living area", l.sqft ? `${num(l.sqft)} sq ft` : EM_DASH],
    ["Year built", l.yearBuilt ?? EM_DASH],
    ["Stories", l.stories ?? EM_DASH],
    ["Garage spaces", l.garageSpaces ?? EM_DASH],
    ["HOA fee", l.hoaFeeMonthly !== null ? `${usd(l.hoaFeeMonthly)}/mo` : EM_DASH],
    ["Property tax", l.taxAnnual !== null ? `${usd(l.taxAnnual)}/yr` : EM_DASH],
    ["Listed", dateShort(l.listDate)],
    ["Days on market", l.daysOnMarket ?? EM_DASH],
    ["Brokerage", l.brokerage ?? EM_DASH],
    ["Status", titleCase(l.status)],
    ["Last sold", lastSoldText(l)],
    ["Value estimate", valueEstimateText(l.valueEstimate)],
  ];
  const notices = l.notices ?? [];
  const history = l.history ?? [];
  const dataSheet = l.dataSheet ?? [];
  return (
    <Section
      title="Listing facts"
      id="d-facts"
      aside={
        l.url ? (
          <a className="btn btn-secondary btn-sm" href={l.url} target="_blank" rel="noopener noreferrer">
            View original listing <ExternalIcon size={12} />
          </a>
        ) : null
      }
    >
      {l.realtorPick && (
        <div className="mb-3 border border-accent/40 bg-accent-soft px-3 py-2 text-sm text-accent-strong" data-testid="realtor-pick-facts">
          <p className="font-semibold">
            Realtor pick
            {realtorPickFacts(l.realtorPick) && <span className="font-normal">: {realtorPickFacts(l.realtorPick)}</span>}
          </p>
          {l.source === "onehome" && (
            <p className="mt-0.5 text-ink-soft">
              This property comes from the list your realtor shared. The listings search did not find it, so some details, and a link to the original listing, may be missing.
            </p>
          )}
        </div>
      )}
      {notices.length > 0 && (
        <p className="mb-3 flex flex-wrap gap-1.5" data-testid="listing-notices">
          {notices.map((n) => (
            <Tag key={n} tone="warn">
              {n}
            </Tag>
          ))}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt className="text-[11px] tracking-[0.06em] text-muted uppercase">{k}</dt>
            <dd className="num">{v}</dd>
          </div>
        ))}
      </dl>
      {history.length > 0 && <PriceHistory history={history} asOf={historyAsOf} />}
      {l.features.length > 0 && (
        <p className="mt-3 flex flex-wrap gap-1.5">
          {l.features.map((f) => (
            <Tag key={f}>{titleCase(f)}</Tag>
          ))}
        </p>
      )}
      {l.description && <p className="mt-3 text-sm text-ink-soft">{l.description}</p>}
      {dataSheet.length > 0 && (
        <details className="mt-3 text-sm" data-testid="data-sheet">
          <summary className="cursor-pointer text-ink-soft">Listing data sheet ({plural(dataSheet.length, "line")})</summary>
          <ul className="mt-1.5 space-y-1 text-ink-soft">
            {dataSheet.map((line, i) => {
              // "Category: entry; entry" as the listing source wrote it; shown as text, never as markup.
              const cut = line.indexOf(": ");
              return (
                <li key={i}>
                  {cut > 0 ? (
                    <>
                      <span className="font-semibold text-ink">{line.slice(0, cut)}</span>
                      {line.slice(cut)}
                    </>
                  ) : (
                    line
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </Section>
  );
}

/** What the stored analysis says about the photos it was given, beyond their number. */
function photoReviewNote(analysis: PropertyAnalysis): string | null {
  if (analysis.method === "sample") return null;
  const parts: string[] = [];
  const total = Math.max(analysis.listing.photoCount, analysis.listing.photos.length);
  if (total > analysis.photoUrls.length) parts.push(`of ${num(total)} in the listing`);
  if (analysis.photosFailed) parts.push(`${num(analysis.photosFailed)} could not be loaded`);
  const edge = analysis.photoLargestEdgePx;
  if (typeof edge === "number") parts.push(edge < SMALL_PHOTO_EDGE_PX ? `small thumbnails only (largest ${num(edge)} px)` : `largest ${num(edge)} px`);
  return parts.length > 0 ? parts.join("; ") : null;
}

function Metadata({
  analysis,
  row,
  aiBlocked,
  actions,
}: {
  analysis: PropertyAnalysis;
  row: ResultRow;
  aiBlocked: boolean;
  actions: Pick<PipelineActions, "analyzeOne">;
}) {
  const photoNote = photoReviewNote(analysis);
  const busy = row.status === "analyzing" || row.status === "queued";
  return (
    <Section title="About this analysis" id="d-meta" aside={analysis.method === "sample" ? <Tag tone="dark">Sample analysis</Tag> : null}>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-[11px] tracking-[0.06em] text-muted uppercase">{analysis.method === "sample" ? "Produced by" : "Model that answered"}</dt>
          <dd className="num">{analysis.method === "sample" ? "Fixed rules (no AI model)" : analysis.model}</dd>
        </div>
        <div>
          <dt className="text-[11px] tracking-[0.06em] text-muted uppercase">Analyzed</dt>
          <dd>{dateTime(analysis.analyzedAt)}</dd>
        </div>
        <div>
          <dt className="text-[11px] tracking-[0.06em] text-muted uppercase">Estimated cost</dt>
          <dd className="num">{analysis.method === "sample" ? "none" : costUsd(analysis.usage.estimatedCostUsd)}</dd>
        </div>
        <div>
          <dt className="text-[11px] tracking-[0.06em] text-muted uppercase">Tokens in / out</dt>
          <dd className="num">
            {num(analysis.usage.inputTokens)} / {num(analysis.usage.outputTokens)}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] tracking-[0.06em] text-muted uppercase">Photos reviewed</dt>
          <dd className="num" data-testid="photos-reviewed">
            {analysis.photoUrls.length}
            {photoNote && <span className="block text-xs text-muted">{photoNote}</span>}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] tracking-[0.06em] text-muted uppercase">Effort</dt>
          <dd>{analysis.effort}</dd>
        </div>
      </dl>
      <p className="mt-2 text-xs text-muted">
        Analyses are saved, so this property is never analyzed twice unless you ask. Estimates use public list prices and are rough.
        {analysis.method === "sample" ? " Sample analyses are canned demo content, not a real review." : ""}
      </p>
      {isEarlierAnalysis(analysis) && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted" data-testid="earlier-analysis-note">
          <p className="min-w-0 flex-1 basis-64">
            This analysis was made by an earlier version of the app, before it read the listing&apos;s price history and data sheet and chose photos
            from the whole set. Analyzing it again uses those and costs one new analysis.
          </p>
          {/* When the listing changed, the notice at the top already offers the same button. */}
          {!row.changedSinceAnalysis && (
            <button type="button" className="btn btn-secondary btn-sm" disabled={aiBlocked || busy} onClick={() => actions.analyzeOne(row.item.listing.id, { force: true })}>
              <RetryIcon size={12} /> Analyze again
            </button>
          )}
        </div>
      )}
    </Section>
  );
}
