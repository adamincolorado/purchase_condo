"use client";

import { useMemo, useState } from "react";
import type { PipelineActions } from "../hooks/pipeline";
import type { Derived, PipelineState } from "../hooks/pipeline-store";
import { DEFAULT_FILTERS } from "../lib/defaults";
import { sortRows, type SortKey } from "../lib/ui/derive";
import { AreasTable } from "./areas-table";
import { FilterPanel } from "./filter-panel";
import { Funnel } from "./funnel";
import { Banners, Header } from "./header";
import { MapPanel } from "./map-panel";
import { PropertyDetail } from "./property-detail";
import { RealtorListNote } from "./realtor-list-note";
import { RemovedList } from "./removed-list";
import { ResultsSection } from "./results";
import { SearchForm } from "./search-form";

/** The whole page, driven by pipeline state. Pure of network: the preview renders it from fixtures. */
export function AppView({ state, derived, actions }: { state: PipelineState; derived: Derived; actions: PipelineActions }) {
  const [sort, setSort] = useState<SortKey>("deal");
  const [realtorOnly, setRealtorOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const eligibleRows = useMemo(() => derived.keptRows.filter((r) => r.outcome.pending.length === 0), [derived.keptRows]);
  const sorted = useMemo(() => sortRows(eligibleRows, sort), [eligibleRows, sort]);
  const realtorPickCount = useMemo(() => sorted.filter((r) => r.item.listing.realtorPick).length, [sorted]);
  const ranked = useMemo(() => (realtorOnly ? sorted.filter((r) => r.item.listing.realtorPick) : sorted), [sorted, realtorOnly]);
  const detailRow = detailId ? (derived.rows.find((r) => r.item.listing.id === detailId) ?? null) : null;
  const response = state.search.response;
  const statusData = state.status.data;
  const defaults = statusData?.defaults.filters ?? DEFAULT_FILTERS;
  const searching = state.search.phase === "running";

  function open(id: string) {
    setSelectedId(id);
    setDetailId(id);
  }

  return (
    <div className="min-h-dvh">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-ink focus:px-3 focus:py-2 focus:text-paper">
        Skip to results
      </a>
      <Header status={statusData} phase={state.status.phase} onSignOut={actions.signOut} />
      <Banners
        status={statusData}
        statusError={state.status.error}
        onRetryStatus={actions.loadStatus}
        warnings={state.warnings}
        aiBlocked={state.aiBlocked}
        onRecheckAi={actions.loadStatus}
        staleResults={state.staleResults}
        onSearchAgain={actions.search}
      />
      <div className="mx-auto grid max-w-[1600px] gap-5 px-3 py-4 sm:px-5 lg:grid-cols-[320px_minmax(0,1fr)]">
        <aside className="space-y-4 self-start [@media(min-height:1100px)]:lg:sticky [@media(min-height:1100px)]:lg:top-3" aria-label="Search and filters">
          <SearchForm
            key={`${state.status.phase}-${state.restored.params}`}
            params={state.params}
            busy={derived.busy}
            searching={searching}
            onChange={actions.setParams}
            onSearch={actions.search}
            onStop={actions.stop}
            costHint={
              // Demo runs never call the AI, so they cost nothing.
              statusData?.ai.configured && !statusData.ai.blockedReason && !statusData.provider.isDemo && state.sessionCost.analyses === 0
                ? { maxProperties: derived.limits.maxAnalysesPerRun }
                : null
            }
          />
          <FilterPanel settings={state.settings} defaults={defaults} onChange={actions.setSettings} />
        </aside>

        <main id="main" className="min-w-0 space-y-6">
          <Funnel state={state} derived={derived} actions={actions} />

          {response?.realtorList && <RealtorListNote list={response.realtorList} />}

          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(360px,0.72fr)]">
            {response && (
              <MapPanel
                className="order-first xl:order-last xl:sticky xl:top-3 xl:self-start"
                center={response.center}
                radiusMiles={response.params.radiusMiles}
                rows={derived.rows}
                geo={state.geo}
                settings={state.settings}
                selectedId={selectedId}
                onSelect={setSelectedId}
                onOpen={open}
              />
            )}
            <ResultsSection
              state={state}
              derived={derived}
              ranked={ranked}
              sort={sort}
              onSort={setSort}
              realtorOnly={realtorOnly}
              onRealtorOnly={setRealtorOnly}
              realtorPickCount={realtorPickCount}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onOpen={open}
              actions={actions}
            />
          </div>

          <AreasTable
            rows={derived.areaRows}
            loading={state.areasStage.state === "running"}
            minScore={state.settings.minSafetyScore}
            canResearch={statusData?.ai.configured === true && !statusData.provider.isDemo && !state.aiBlocked}
            actions={actions}
          />

          {response && <RemovedList rows={derived.removedRows} onOpen={open} />}
        </main>
      </div>

      <PropertyDetail row={detailRow} state={state} actions={actions} onClose={() => setDetailId(null)} />
    </div>
  );
}
