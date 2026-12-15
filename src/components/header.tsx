"use client";

import type { AppStatus } from "../lib/types";
import { AlertIcon, InfoIcon, Mark, Spinner } from "./icons";
import { Notice, Tag } from "./ui";

export function Header({
  status,
  phase,
  onSignOut,
}: {
  status: AppStatus | null;
  phase: "loading" | "ready" | "error";
  onSignOut: () => void;
}) {
  return (
    <header className="border-b border-rule-strong bg-surface">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-x-6 gap-y-2 px-3 py-2.5 sm:px-5">
        <div className="flex items-center gap-2.5">
          <Mark />
          <div className="leading-tight">
            <h1 className="text-[17px] font-bold tracking-tight">Condo Scout</h1>
            <p className="hidden text-[11px] text-muted sm:block">Field report on condos for sale</p>
          </div>
        </div>
        <dl className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs" aria-label="System status" aria-busy={phase === "loading"}>
          {status ? (
            <>
              <StatusItem label="Listings">
                <span className="font-medium">{status.provider.label}</span>
                {status.provider.isDemo && <Tag tone="dark">Demo</Tag>}
              </StatusItem>
              <StatusItem label="AI">
                {status.provider.isDemo ? (
                  <Tag title="Demo listings are scored by fixed rules and demo areas use invented figures, so no AI model is called">Not used in demo</Tag>
                ) : status.ai.blockedReason ? (
                  <Tag tone="warn" title={status.ai.blockedReason}>Switched off</Tag>
                ) : status.ai.configured ? (
                  <span className="num font-medium">{status.ai.model}</span>
                ) : (
                  <Tag tone="warn">AI not configured</Tag>
                )}
              </StatusItem>
              <StatusItem label="Cache">
                <span className="font-medium">{status.store.kind}</span>
                <span className="text-muted">{status.store.persistent ? "persistent" : "not persistent"}</span>
              </StatusItem>
              {status.auth.enabled && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={onSignOut}>
                  Sign out
                </button>
              )}
            </>
          ) : phase === "loading" ? (
            <span className="inline-flex items-center gap-1.5 text-muted">
              <Spinner /> Checking configuration
            </span>
          ) : (
            <Tag tone="warn">Status unavailable</Tag>
          )}
        </dl>
      </div>
    </header>
  );
}

function StatusItem({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      <dt className="text-[11px] tracking-[0.07em] text-muted uppercase">{label}</dt>
      <dd className="flex items-center gap-1.5">{children}</dd>
    </div>
  );
}

export function Banners({
  status,
  statusError,
  onRetryStatus,
  warnings,
  aiBlocked,
  onRecheckAi,
  staleResults,
  onSearchAgain,
}: {
  status: AppStatus | null;
  statusError: string | null;
  onRetryStatus: () => void;
  warnings: string[];
  aiBlocked: string | null;
  onRecheckAi: () => void;
  staleResults: boolean;
  onSearchAgain: () => void;
}) {
  const allWarnings = [...new Set([...(status?.warnings ?? []), ...warnings])];
  return (
    <div className="space-y-px">
      {status?.provider.isDemo && (
        <div className="bg-ink text-paper" role="note">
          <p className="mx-auto flex max-w-[1600px] items-start gap-2 px-3 py-2 text-[13px] sm:px-5">
            <InfoIcon className="mt-0.5 shrink-0" />
            <span>
              <strong className="font-semibold">Demo mode:</strong> sample listings and invented safety scores, nothing here is real.{" "}
              <span className="text-paper/75">
                To leave demo mode, add RAPIDAPI_KEY to the server environment for real listings and ANTHROPIC_API_KEY for AI analysis.
              </span>
            </span>
          </p>
        </div>
      )}
      <div className="mx-auto max-w-[1600px] space-y-2 px-3 pt-3 sm:px-5 empty:hidden">
        {statusError && (
          <Notice
            tone="error"
            role="alert"
            title="Could not load the app status"
            action={
              <button type="button" className="btn btn-secondary btn-sm" onClick={onRetryStatus}>
                Retry
              </button>
            }
          >
            {statusError} You can still search; limits fall back to cautious defaults.
          </Notice>
        )}
        {staleResults && (
          <Notice
            tone="error"
            role="alert"
            title="These search results are out of date. Search again."
            action={
              <button type="button" className="btn btn-primary btn-sm" onClick={onSearchAgain}>
                Search again
              </button>
            }
          >
            The search is more than two days old, or the server&apos;s signing key changed since it ran, so the server no longer accepts these
            listings. Work in flight was stopped; saved analyses are kept.
          </Notice>
        )}
        {aiBlocked && (
          <Notice
            tone="error"
            role="alert"
            title="AI analysis is unavailable right now"
            action={
              <button type="button" className="btn btn-secondary btn-sm" onClick={onRecheckAi}>
                Check again
              </button>
            }
          >
            {aiBlocked} Filtering, the areas table and the map keep working without analyses.
          </Notice>
        )}
        {allWarnings.length > 0 && (
          <Notice tone="warn" role="status" title={allWarnings.length === 1 ? "Heads up" : `${allWarnings.length} things to know`}>
            <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
              {allWarnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </Notice>
        )}
      </div>
    </div>
  );
}

export function AlertInline({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 text-xs text-safety">
      <AlertIcon size={14} className="mt-px shrink-0" />
      <span>{children}</span>
    </p>
  );
}
