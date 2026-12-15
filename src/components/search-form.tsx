"use client";

import { useId, useState } from "react";
import { LIMITS } from "../lib/defaults";
import type { PropertyType, SearchParams } from "../lib/types";
import { PROPERTY_TYPE_OPTIONS } from "../lib/ui/theme";
import { SearchIcon, Spinner, StopIcon } from "./icons";
import { AlertInline } from "./header";

interface Draft {
  zip: string;
  radius: string;
  min: string;
  max: string;
  types: PropertyType[];
}

const toDraft = (p: SearchParams): Draft => ({
  zip: p.zip,
  radius: String(p.radiusMiles),
  min: String(p.minPrice),
  max: String(p.maxPrice),
  types: p.propertyTypes,
});

function parse(d: Draft): { params: SearchParams | null; errors: Partial<Record<"zip" | "radius" | "min" | "max" | "types", string>> } {
  const errors: Partial<Record<"zip" | "radius" | "min" | "max" | "types", string>> = {};
  if (!/^\d{5}$/.test(d.zip)) errors.zip = "Enter a 5-digit ZIP code.";
  const radius = Number(d.radius);
  if (d.radius.trim() === "" || !Number.isFinite(radius) || radius < LIMITS.radiusMiles.min || radius > LIMITS.radiusMiles.max)
    errors.radius = `Radius must be ${LIMITS.radiusMiles.min} to ${LIMITS.radiusMiles.max} miles.`;
  const min = Number(d.min);
  const max = Number(d.max);
  if (d.min.trim() === "" || !Number.isFinite(min) || min < LIMITS.price.min) errors.min = "Enter a minimum price.";
  if (d.max.trim() === "" || !Number.isFinite(max) || max > LIMITS.price.max) errors.max = "Enter a maximum price.";
  if (!errors.min && !errors.max && max < min) errors.max = "Maximum must be at least the minimum.";
  if (d.types.length === 0) errors.types = "Pick at least one property type.";
  if (Object.keys(errors).length > 0) return { params: null, errors };
  return {
    params: { zip: d.zip, radiusMiles: radius, minPrice: Math.round(min), maxPrice: Math.round(max), propertyTypes: d.types },
    errors,
  };
}

export function SearchForm({
  params,
  busy,
  searching,
  onChange,
  onSearch,
  onStop,
  costHint,
}: {
  params: SearchParams;
  busy: boolean;
  searching: boolean;
  onChange: (params: SearchParams) => void;
  onSearch: () => void;
  onStop: () => void;
  /** Set when analyses cost real money. */
  costHint: { maxProperties: number } | null;
}) {
  const uid = useId();
  const [draft, setDraft] = useState<Draft>(() => toDraft(params));
  const [touched, setTouched] = useState(false);
  const { params: valid, errors } = parse(draft);

  function update(patch: Partial<Draft>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    const parsed = parse(next);
    if (parsed.params) onChange(parsed.params);
  }

  function toggleType(type: PropertyType, on: boolean) {
    update({ types: on ? [...draft.types, type] : draft.types.filter((t) => t !== type) });
  }

  return (
    <form
      className="panel space-y-3 p-3"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (valid && !busy) {
          onChange(valid);
          onSearch();
        }
      }}
      aria-labelledby={`${uid}-title`}
    >
      <h2 id={`${uid}-title`} className="panel-title">
        Search
      </h2>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor={`${uid}-zip`}>
            ZIP code
          </label>
          <input
            id={`${uid}-zip`}
            className="field num"
            inputMode="numeric"
            autoComplete="postal-code"
            maxLength={5}
            value={draft.zip}
            aria-invalid={!!errors.zip}
            aria-describedby={errors.zip ? `${uid}-zip-err` : undefined}
            onChange={(e) => update({ zip: e.target.value.replace(/\D/g, "").slice(0, 5) })}
          />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-radius`}>
            Radius (miles)
          </label>
          <input
            id={`${uid}-radius`}
            className="field num"
            type="number"
            inputMode="decimal"
            min={LIMITS.radiusMiles.min}
            max={LIMITS.radiusMiles.max}
            value={draft.radius}
            aria-invalid={!!errors.radius}
            aria-describedby={errors.radius ? `${uid}-radius-err` : undefined}
            onChange={(e) => update({ radius: e.target.value })}
          />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-min`}>
            Min price ($)
          </label>
          <input
            id={`${uid}-min`}
            className="field num"
            type="number"
            inputMode="numeric"
            step={5000}
            min={0}
            value={draft.min}
            aria-invalid={!!errors.min}
            onChange={(e) => update({ min: e.target.value })}
          />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-max`}>
            Max price ($)
          </label>
          <input
            id={`${uid}-max`}
            className="field num"
            type="number"
            inputMode="numeric"
            step={5000}
            min={0}
            value={draft.max}
            aria-invalid={!!errors.max}
            aria-describedby={errors.max ? `${uid}-max-err` : undefined}
            onChange={(e) => update({ max: e.target.value })}
          />
        </div>
      </div>
      <div className="space-y-1" aria-live="polite">
        {errors.zip && (
          <div id={`${uid}-zip-err`}>
            <AlertInline>{errors.zip}</AlertInline>
          </div>
        )}
        {errors.radius && (
          <div id={`${uid}-radius-err`}>
            <AlertInline>{errors.radius}</AlertInline>
          </div>
        )}
        {(errors.min || errors.max) && (
          <div id={`${uid}-max-err`}>
            <AlertInline>{errors.min ?? errors.max}</AlertInline>
          </div>
        )}
      </div>

      <fieldset>
        <legend className="label">Property types</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {PROPERTY_TYPE_OPTIONS.map((opt) => (
            <label key={opt.id} className="flex min-h-7 cursor-pointer items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                className="h-4 w-4 accent-accent"
                checked={draft.types.includes(opt.id)}
                onChange={(e) => toggleType(opt.id, e.target.checked)}
              />
              {opt.label}
            </label>
          ))}
        </div>
        {errors.types && <AlertInline>{errors.types}</AlertInline>}
      </fieldset>

      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary flex-1" disabled={busy || !valid}>
          {searching ? <Spinner /> : <SearchIcon />}
          {searching ? "Searching" : busy ? "Working" : "Search"}
        </button>
        {busy && (
          <button type="button" className="btn btn-danger" onClick={onStop}>
            <StopIcon /> Stop
          </button>
        )}
      </div>
      {touched && !valid && <p className="text-xs text-safety">Fix the highlighted fields to search.</p>}
      <p className="text-xs text-muted">
        Pressing Search also starts analyzing the best-value properties that pass every filter. Stop cancels everything in flight.
      </p>
      {costHint && (
        <p className="border-l-2 border-highway pl-2 text-xs text-ink-soft" data-testid="cost-hint">
          Estimate: about $0.25 to $0.50 per analyzed property, so a run of up to {costHint.maxProperties} properties costs roughly{" "}
          <span className="num">${(costHint.maxProperties * 0.25).toFixed(2)}</span> to <span className="num">${(costHint.maxProperties * 0.5).toFixed(2)}</span>.
          Saved analyses are never paid for twice.
        </p>
      )}
    </form>
  );
}
