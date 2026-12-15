"use client";

import dynamic from "next/dynamic";
import { Component, useState, type ReactNode } from "react";
import type { ResultRow } from "../lib/ui/derive";
import { STAGE_META } from "../lib/ui/theme";
import { Spinner } from "./icons";
import type { MapViewProps } from "./map-view";
import { SectionHeading } from "./ui";

const MapView = dynamic(() => import("./map-view"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center gap-2 text-sm text-muted">
      <Spinner /> Loading map
    </div>
  ),
});

class MapBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed) {
      return (
        <div className="flex h-full items-center justify-center px-4 text-center text-sm text-muted">
          The map could not be loaded. Everything else on the page keeps working.
        </div>
      );
    }
    return this.props.children;
  }
}

function Legend() {
  const items: { label: string; style: React.CSSProperties }[] = [
    { label: "Analyzed", style: { background: "#0f5c55", borderColor: "#1c1b18" } },
    { label: "Eligible", style: { background: "#dcebe6", borderColor: "#0f5c55" } },
    { label: "Checking", style: { background: "#cfc7b2", borderColor: "#1c1b18", borderStyle: "dashed" } },
    { label: STAGE_META.safety.label, style: { background: STAGE_META.safety.hex, borderColor: "#1c1b18" } },
    { label: STAGE_META.highway.label, style: { background: STAGE_META.highway.hex, borderColor: "#1c1b18" } },
    { label: STAGE_META.rail.label, style: { background: STAGE_META.rail.hex, borderColor: "#1c1b18" } },
  ];
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-soft" aria-label="Map legend">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1">
          <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-full border-[1.5px]" style={i.style} />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

export function MapPanel({ rows, className = "", ...props }: Omit<MapViewProps, "rows"> & { rows: ResultRow[]; className?: string }) {
  const [shown, setShown] = useState(true);
  return (
    <section aria-labelledby="map-title" className={`space-y-2 ${className}`}>
      <SectionHeading
        id="map-title"
        aside={
          <button type="button" className="btn btn-ghost btn-sm" aria-expanded={shown} aria-controls="map-box" onClick={() => setShown(!shown)}>
            {shown ? "Hide map" : "Show map"}
          </button>
        }
      >
        Map
      </SectionHeading>
      {shown && (
        <>
          <div
            id="map-box"
            role="region"
            aria-label="Map of the listings. The ranked list and removed list hold the same information."
            className="panel h-[300px] overflow-hidden sm:h-[380px] xl:h-[min(560px,calc(100dvh-8rem))]"
            data-testid="map"
          >
            {rows.length > 0 ? (
              <MapBoundary>
                <MapView rows={rows} {...props} />
              </MapBoundary>
            ) : (
              <div className="flex h-full items-center justify-center px-4 text-center text-sm text-muted">Listings appear on the map once a search has run.</div>
            )}
          </div>
          <Legend />
        </>
      )}
    </section>
  );
}
