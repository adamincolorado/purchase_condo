"use client";

/**
 * Leaflet map. Imported only through `map-panel.tsx` (dynamic, client-only).
 * Markers are updated by diff so popups and panning survive state changes.
 */
import "leaflet/dist/leaflet.css";
import L from "leaflet";
import { useEffect, useRef } from "react";
import { nearestBlockingRoad, featureLabel } from "../lib/pipeline/filters";
import { METERS_PER_MILE } from "../lib/defaults";
import type { FilterSettings, LatLng, ListingGeo, NearbyFeature } from "../lib/types";
import type { ResultRow } from "../lib/ui/derive";
import { addressLine, feet, usd } from "../lib/ui/format";
import { ACCENT_HEX, NEUTRAL_HEX, STAGE_META } from "../lib/ui/theme";

export interface MapViewProps {
  center: LatLng;
  radiusMiles: number;
  rows: ResultRow[];
  geo: Record<string, ListingGeo | undefined>;
  settings: FilterSettings;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
}

function markerStyle(row: ResultRow, selected: boolean): L.CircleMarkerOptions {
  const base: L.CircleMarkerOptions = { radius: selected ? 10 : 7, weight: selected ? 3 : 1.5, color: "#1c1b18", fillOpacity: 0.95 };
  if (row.outcome.excluded) return { ...base, fillColor: STAGE_META[row.outcome.reasons[0].stage].hex };
  if (row.outcome.pending.length > 0) return { ...base, fillColor: "#cfc7b2", fillOpacity: 0.9, dashArray: "2 2" };
  if (row.analysis) return { ...base, fillColor: ACCENT_HEX };
  return { ...base, fillColor: "#dcebe6", color: ACCENT_HEX };
}

function stateLabel(row: ResultRow): string {
  if (row.outcome.excluded) return `Removed: ${STAGE_META[row.outcome.reasons[0].stage].label.toLowerCase()}`;
  if (row.outcome.pending.length > 0) return "Waiting on checks";
  if (row.analysis) return `Analyzed, deal score ${row.analysis.result.deal.score}`;
  return "Eligible, not analyzed yet";
}

/** The feature to draw a line to for the selected listing. */
function lineTarget(row: ResultRow, geo: ListingGeo | undefined, settings: FilterSettings): { feature: NearbyFeature; colour: string; blocking: boolean } | null {
  const reason = row.outcome.reasons.find((r) => r.stage === "highway" || r.stage === "rail");
  if (reason && (reason.stage === "highway" || reason.stage === "rail")) return { feature: reason.feature, colour: STAGE_META[reason.stage].hex, blocking: true };
  if (!geo) return null;
  const blocking = nearestBlockingRoad(geo, settings);
  if (blocking) return { feature: blocking, colour: STAGE_META.highway.hex, blocking: true };
  const candidates: NearbyFeature[] = [...Object.values(geo.roads), ...(geo.rail ? [geo.rail] : [])].filter((f): f is NearbyFeature => !!f);
  if (candidates.length === 0) return null;
  const nearest = candidates.reduce((a, b) => (a.distanceFt <= b.distanceFt ? a : b));
  return { feature: nearest, colour: NEUTRAL_HEX, blocking: false };
}

export default function MapView(props: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const circleRef = useRef<L.Circle | null>(null);
  const markersRef = useRef(new Map<string, L.CircleMarker>());
  const lineRef = useRef<L.LayerGroup | null>(null);
  const latest = useRef(props);

  useEffect(() => {
    latest.current = props;
  });

  // Create the map once.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const map = L.map(el, { scrollWheelZoom: false, zoomControl: true, attributionControl: true }).setView([latest.current.center.lat, latest.current.center.lng], 11);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    }).addTo(map);
    lineRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    const markers = markersRef.current;
    const resize = new ResizeObserver(() => map.invalidateSize());
    resize.observe(el);
    return () => {
      resize.disconnect();
      map.remove();
      mapRef.current = null;
      circleRef.current = null;
      lineRef.current = null;
      markers.clear();
    };
  }, []);

  // Search circle; refit when it changes. A realtor's pick is shown even when it lies outside
  // the circle, so the map opens wide enough for those as well.
  const { center, radiusMiles, rows, selectedId } = props;
  const reach = L.latLng(center.lat, center.lng).toBounds(2 * radiusMiles * METERS_PER_MILE);
  const beyond = rows
    .map((row) => row.item.listing.location)
    .filter((at) => !reach.contains([at.lat, at.lng]))
    .map((at) => `${at.lat.toFixed(4)},${at.lng.toFixed(4)}`)
    .sort()
    .join(";");
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    circleRef.current?.remove();
    const circle = L.circle([center.lat, center.lng], {
      radius: radiusMiles * METERS_PER_MILE,
      color: "#1c1b18",
      weight: 1.5,
      dashArray: "6 5",
      fillColor: "#0f5c55",
      fillOpacity: 0.04,
      interactive: false,
    }).addTo(map);
    circleRef.current = circle;
    const bounds = circle.getBounds();
    for (const point of beyond ? beyond.split(";") : []) {
      const [lat, lng] = point.split(",").map(Number);
      bounds.extend([lat, lng]);
    }
    map.fitBounds(bounds, { padding: [12, 12] });
  }, [center.lat, center.lng, radiusMiles, beyond]);

  // Markers, by diff.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const markers = markersRef.current;
    const seen = new Set<string>();
    for (const row of rows) {
      const id = row.item.listing.id;
      seen.add(id);
      const { lat, lng } = row.item.listing.location;
      const selected = id === selectedId;
      const style = markerStyle(row, selected);
      let marker = markers.get(id);
      if (!marker) {
        marker = L.circleMarker([lat, lng], style).addTo(map);
        marker.on("click", () => latest.current.onSelect(id));
        marker.bindPopup(() => {
          const current = latest.current.rows.find((r) => r.item.listing.id === id);
          const root = document.createElement("div");
          if (!current) return root;
          const l = current.item.listing;
          const title = document.createElement("strong");
          title.textContent = addressLine(l.address);
          const meta = document.createElement("div");
          meta.style.cssText = "margin:2px 0 6px;font-size:12px";
          meta.textContent = `${usd(l.price)} · ${stateLabel(current)}`;
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Open details";
          button.className = "btn btn-secondary btn-sm";
          button.addEventListener("click", () => latest.current.onOpen(id));
          if (l.realtorPick) {
            const pick = document.createElement("div");
            pick.style.cssText = "margin:0 0 6px;font-size:12px;font-weight:600";
            pick.textContent = "Realtor pick";
            pick.dataset.testid = "map-realtor-pick";
            root.append(title, meta, pick, button);
          } else {
            root.append(title, meta, button);
          }
          return root;
        });
        markers.set(id, marker);
      } else {
        marker.setLatLng([lat, lng]);
        marker.setStyle(style);
      }
      const label = `${l_title(row)}: ${stateLabel(row)}`;
      marker.unbindTooltip();
      marker.bindTooltip(label, { direction: "top", offset: [0, -6] });
      if (selected) marker.bringToFront();
    }
    for (const [id, marker] of markers) {
      if (!seen.has(id)) {
        marker.remove();
        markers.delete(id);
      }
    }
  }, [rows, selectedId]);

  // Line from the selected listing to the feature that matters.
  const { geo, settings } = props;
  useEffect(() => {
    const map = mapRef.current;
    const layer = lineRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    if (!selectedId) return;
    const row = rows.find((r) => r.item.listing.id === selectedId);
    if (!row) return;
    const marker = markersRef.current.get(selectedId);
    if (marker && !map.getBounds().contains(marker.getLatLng())) map.panTo(marker.getLatLng());
    const target = lineTarget(row, geo[selectedId], settings);
    if (!target) return;
    const from = row.item.listing.location;
    const to = target.feature.nearestPoint;
    L.polyline(
      [
        [from.lat, from.lng],
        [to.lat, to.lng],
      ],
      { color: target.colour, weight: 3, dashArray: target.blocking ? undefined : "5 5", opacity: 0.95 },
    )
      .bindTooltip(`${featureLabel(target.feature)}, ${feet(target.feature.distanceFt)}`, { permanent: true, direction: "center", className: "cs-line-label" })
      .addTo(layer);
    L.circleMarker([to.lat, to.lng], { radius: 4, color: target.colour, fillColor: target.colour, fillOpacity: 1, weight: 1 }).addTo(layer);
  }, [selectedId, rows, geo, settings]);

  return <div ref={containerRef} className="h-full w-full" />;
}

function l_title(row: ResultRow): string {
  const l = row.item.listing;
  return addressLine(l.address);
}
