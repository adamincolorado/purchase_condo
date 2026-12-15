"use client";

import { useId } from "react";
import { LIMITS } from "../lib/defaults";
import { ROAD_CLASSES, type FilterSettings, type RoadClass } from "../lib/types";
import { feet } from "../lib/ui/format";
import { ROAD_CLASS_LABELS, STAGE_META } from "../lib/ui/theme";
import { ReasonDot } from "./ui";

export function FilterPanel({
  settings,
  defaults,
  onChange,
}: {
  settings: FilterSettings;
  defaults: FilterSettings;
  onChange: (settings: FilterSettings) => void;
}) {
  const uid = useId();
  const changed = JSON.stringify(settings) !== JSON.stringify(defaults);

  function toggleClass(cls: RoadClass, on: boolean) {
    const next = on ? ROAD_CLASSES.filter((c) => c === cls || settings.roadClasses.includes(c)) : settings.roadClasses.filter((c) => c !== cls);
    onChange({ ...settings, roadClasses: next });
  }

  return (
    <section className="panel space-y-4 p-3" aria-labelledby={`${uid}-title`}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 id={`${uid}-title`} className="panel-title">
          Filters
        </h2>
        <button type="button" className="btn btn-ghost btn-sm" disabled={!changed} onClick={() => onChange(defaults)}>
          Reset
        </button>
      </div>
      <p className="-mt-2 text-xs text-muted">Changes re-filter the results instantly; nothing is re-fetched.</p>

      <div>
        <div className="flex items-baseline justify-between">
          <label className="label mb-0 flex items-center gap-1.5" htmlFor={`${uid}-safety`}>
            <ReasonDot stage="safety" /> Minimum area safety score
          </label>
          <output htmlFor={`${uid}-safety`} className="num text-sm font-semibold">
            {settings.minSafetyScore}
          </output>
        </div>
        <input
          id={`${uid}-safety`}
          className="mt-1 w-full"
          type="range"
          min={0}
          max={100}
          step={1}
          value={settings.minSafetyScore}
          onChange={(e) => onChange({ ...settings, minSafetyScore: Number(e.target.value) })}
          aria-describedby={`${uid}-safety-help`}
        />
        <p id={`${uid}-safety-help`} className="text-xs text-muted">
          Areas scoring below this are removed. 50 is about the US average; 0 turns the safety filter off.
        </p>
      </div>

      <div>
        <div className="flex items-baseline justify-between">
          <label className="label mb-0 flex items-center gap-1.5" htmlFor={`${uid}-hwy`}>
            <ReasonDot stage="highway" /> Highway buffer
          </label>
          <output htmlFor={`${uid}-hwy`} className="num text-sm font-semibold">
            {feet(settings.highwayBufferFt)}
          </output>
        </div>
        <input
          id={`${uid}-hwy`}
          className="mt-1 w-full"
          type="range"
          min={LIMITS.bufferFt.min}
          max={LIMITS.bufferFt.max}
          step={50}
          value={settings.highwayBufferFt}
          onChange={(e) => onChange({ ...settings, highwayBufferFt: Number(e.target.value) })}
        />
        <fieldset className="mt-1.5">
          <legend className="text-xs text-muted">Roads that count</legend>
          <div className="mt-1 space-y-1">
            {ROAD_CLASSES.map((cls) => (
              <label key={cls} className="flex min-h-7 cursor-pointer items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 accent-accent"
                  checked={settings.roadClasses.includes(cls)}
                  onChange={(e) => toggleClass(cls, e.target.checked)}
                />
                <span>
                  {ROAD_CLASS_LABELS[cls].label}
                  <span className="block text-xs text-muted">{ROAD_CLASS_LABELS[cls].hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>

      <div>
        <div className="flex items-baseline justify-between">
          <label className="label mb-0 flex items-center gap-1.5" htmlFor={`${uid}-rail`}>
            <ReasonDot stage="rail" /> Rail buffer
          </label>
          <output htmlFor={`${uid}-rail`} className="num text-sm font-semibold">
            {feet(settings.railBufferFt)}
          </output>
        </div>
        <input
          id={`${uid}-rail`}
          className="mt-1 w-full"
          type="range"
          min={LIMITS.bufferFt.min}
          max={LIMITS.bufferFt.max}
          step={50}
          value={settings.railBufferFt}
          onChange={(e) => onChange({ ...settings, railBufferFt: Number(e.target.value) })}
        />
        <p className="text-xs text-muted">Listings closer than this to an in-service rail line are removed.</p>
      </div>
      <p className="sr-only">
        Reason colours: {STAGE_META.safety.label} red, {STAGE_META.highway.label} amber, {STAGE_META.rail.label} indigo.
      </p>
    </section>
  );
}
