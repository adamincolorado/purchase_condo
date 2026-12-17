"use client";

import { describeReason } from "../lib/pipeline/filters";
import type { ResultRow } from "../lib/ui/derive";
import { addressLine, usd } from "../lib/ui/format";
import { STAGE_META, type ReasonStage } from "../lib/ui/theme";
import { ChevronIcon } from "./icons";
import { ListingPhoto, RealtorPickTag, StageChip } from "./ui";

const ORDER: ReasonStage[] = ["safety", "highway", "rail"];

export function RemovedList({ rows, onOpen }: { rows: ResultRow[]; onOpen: (id: string) => void }) {
  const groups = ORDER.map((stage) => ({ stage, rows: rows.filter((r) => r.outcome.reasons[0]?.stage === stage) })).filter((g) => g.rows.length > 0);

  return (
    <details className="group panel" data-testid="removed-list">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2.5 select-none [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2">
          <ChevronIcon size={14} className="-rotate-90 text-muted transition-transform group-open:rotate-0" />
          <span className="panel-title">Removed listings ({rows.length})</span>
        </span>
        <span className="flex gap-1.5">
          {groups.map((g) => (
            <StageChip key={g.stage} stage={g.stage}>
              {STAGE_META[g.stage].short} {g.rows.length}
            </StageChip>
          ))}
        </span>
      </summary>
      <div className="border-t border-rule">
        {rows.length === 0 ? (
          <p className="px-3 py-4 text-sm text-muted">Nothing has been removed.</p>
        ) : (
          groups.map((g) => (
            <section key={g.stage} aria-label={`Removed for ${STAGE_META[g.stage].label.toLowerCase()}`}>
              <h3 className={`flex items-center gap-2 px-3 py-1.5 text-xs font-semibold ${STAGE_META[g.stage].bg} ${STAGE_META[g.stage].text}`}>
                <span className={`h-2 w-2 ${STAGE_META[g.stage].dot}`} aria-hidden="true" />
                {STAGE_META[g.stage].label} ({g.rows.length})
              </h3>
              <ul className="divide-y divide-rule">
                {g.rows.map((row) => {
                  const l = row.item.listing;
                  const title = addressLine(l.address);
                  return (
                    <li key={l.id} className="grid grid-cols-[64px_1fr] gap-3 px-3 py-2.5 sm:grid-cols-[84px_1fr]" data-testid="removed-row">
                      <ListingPhoto url={l.photos[0]} alt="" className="aspect-[4/3] w-full" />
                      <div className="min-w-0 text-sm">
                        <p className="flex flex-wrap items-baseline gap-x-3">
                          <button type="button" className="font-semibold hover:underline" onClick={() => onOpen(l.id)}>
                            {title}
                          </button>
                          <span className="num text-xs text-ink-soft">{usd(l.price)}</span>
                          <span className="text-xs text-muted">
                            {l.address.city}, {l.address.state}
                          </span>
                        </p>
                        {l.realtorPick && (
                          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-soft">
                            <RealtorPickTag pick={l.realtorPick} /> Your realtor suggested this property. It was removed:
                          </p>
                        )}
                        <ul className="mt-1 space-y-1">
                          {row.outcome.reasons.map((reason, i) => (
                            <li key={i} className="flex items-start gap-2 text-[13px]">
                              <StageChip stage={reason.stage} />
                              <span className="text-ink-soft">{describeReason(reason)}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>
    </details>
  );
}
