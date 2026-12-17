"use client";

import { useEffect, useState, type ReactNode } from "react";
import { photoUrlCandidates, type PhotoSize } from "../lib/listings/photo-urls";
import { isPickPhotoAddress } from "../lib/listings/realtor-list/photo-address";
import { elapsed } from "../lib/ui/format";
import { scoreTone, STAGE_META, type ReasonStage } from "../lib/ui/theme";
import type { ExclusionReason } from "../lib/types";
import { REALTOR_PICK_LABEL, realtorPickTitle } from "../lib/ui/realtor-list";
import type { RealtorPick } from "../lib/types";
import { CheckIcon, ImageIcon } from "./icons";

/** Compact labelled meter. The number is always visible. */
export function Meter({
  value,
  label,
  max = 100,
  className = "",
  showLabel = true,
}: {
  value: number | null;
  label: string;
  max?: number;
  className?: string;
  showLabel?: boolean;
}) {
  const pct = value === null ? 0 : Math.max(0, Math.min(100, (value / max) * 100));
  const tone = value === null ? "mid" : scoreTone(pct);
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="flex items-baseline justify-between gap-2 text-[11px] leading-none">
        {showLabel && <span className="truncate text-muted">{label}</span>}
        <span className="num font-semibold text-ink">{value === null ? "—" : Math.round(value)}</span>
      </div>
      <div
        className="meter-track mt-1 h-1.5 w-full"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value ?? undefined}
        aria-valuetext={value === null ? "not available" : `${Math.round(value)} out of ${max}`}
      >
        <div className={`h-full meter-fill-${tone}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function ReasonDot({ stage, className = "" }: { stage: ReasonStage; className?: string }) {
  return <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 rounded-[1px] ${STAGE_META[stage].dot} ${className}`} />;
}

/** A coloured chip naming why a listing was removed. */
export function StageChip({ stage, children }: { stage: ReasonStage; children?: ReactNode }) {
  const m = STAGE_META[stage];
  return (
    <span className={`chip ${m.bg} ${m.text} ${m.border}`}>
      <ReasonDot stage={stage} />
      {children ?? m.short}
    </span>
  );
}

/** Marks a property the buyer's realtor put on the list they shared. The words carry the meaning, the colour only helps. */
export function RealtorPickTag({ pick }: { pick: RealtorPick }) {
  return (
    <Tag tone="pick" title={realtorPickTitle(pick)} testId="realtor-pick-tag">
      <CheckIcon size={11} /> {REALTOR_PICK_LABEL}
    </Tag>
  );
}

export function ReasonChip({ reason }: { reason: ExclusionReason }) {
  return <StageChip stage={reason.stage} />;
}

export function Tag({ children, tone = "neutral", title, testId }: { children: ReactNode; tone?: "neutral" | "accent" | "warn" | "dark" | "pick"; title?: string; testId?: string }) {
  const cls =
    tone === "pick"
      ? "border-accent bg-accent text-paper"
      : tone === "accent"
      ? "border-accent/40 bg-accent-soft text-accent-strong"
      : tone === "warn"
        ? "border-highway/40 bg-highway-soft text-highway"
        : tone === "dark"
          ? "border-ink bg-ink text-paper"
          : "border-rule-strong bg-paper-deep text-ink-soft";
  return (
    <span className={`chip ${cls}`} title={title} data-testid={testId}>
      {children}
    </span>
  );
}

/**
 * Listing photo that walks the candidate URL list on error and shows a
 * neutral placeholder when none load.
 */
export function ListingPhoto({
  url,
  alt,
  size = "thumb",
  className = "",
  priority = false,
}: {
  url: string | null | undefined;
  alt: string;
  size?: PhotoSize;
  className?: string;
  priority?: boolean;
}) {
  const candidates = url ? photoUrlCandidates(url, size) : [];
  const [state, setState] = useState<{ url: string | undefined; index: number }>({ url: url ?? undefined, index: 0 });
  // Restart the walk when the source URL changes.
  if (state.url !== (url ?? undefined)) setState({ url: url ?? undefined, index: 0 });
  const src = candidates[state.index];

  if (!src) {
    return (
      <div className={`flex items-center justify-center bg-paper-deep text-muted ${className}`} role="img" aria-label={`${alt} (photo unavailable)`}>
        <ImageIcon size={22} />
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- remote listing photos walk a candidate list on error, which next/image cannot do
    <img
      key={src}
      src={src}
      alt={alt}
      loading={priority ? "eager" : "lazy"}
      decoding="async"
      className={`bg-paper-deep object-cover ${className}`}
      // A photo from the realtor's list arrives by redirect; the photo server has no need to learn which page asked.
      referrerPolicy={isPickPhotoAddress(src) ? "no-referrer" : undefined}
      onError={() => setState((s) => ({ ...s, index: s.index + 1 }))}
    />
  );
}

/** Ticks once a second while mounted; shows time since `since`. */
export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return <span className="num">{elapsed(now - since)}</span>;
}

/** Countdown to an epoch-ms instant. */
export function Countdown({ until }: { until: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);
  return <span className="num">{Math.max(0, Math.ceil((until - now) / 1000))}s</span>;
}

export function SectionHeading({ children, aside, id }: { children: ReactNode; aside?: ReactNode; id?: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h2 id={id} className="panel-title">
        {children}
      </h2>
      {aside && <div className="text-xs text-muted">{aside}</div>}
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="border border-dashed border-rule-strong px-4 py-8 text-center">
      <p className="text-[15px] font-semibold">{title}</p>
      {children && <p className="mx-auto mt-1 max-w-md text-sm text-muted">{children}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Notice({
  tone = "info",
  title,
  children,
  action,
  role,
}: {
  tone?: "info" | "warn" | "error";
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
  role?: "alert" | "status";
}) {
  const cls =
    tone === "error"
      ? "border-safety/50 bg-safety-soft"
      : tone === "warn"
        ? "border-highway/50 bg-highway-soft"
        : "border-rule-strong bg-paper-deep";
  return (
    <div className={`flex flex-wrap items-start justify-between gap-3 border px-3 py-2 text-sm ${cls}`} role={role}>
      <div className="min-w-0">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className={title ? "mt-0.5 text-ink-soft" : ""}>{children}</div>}
      </div>
      {action}
    </div>
  );
}
