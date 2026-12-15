"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import type { PipelineActions } from "../../hooks/pipeline";
import { buildScenario, SCENARIOS, type ScenarioId } from "../../fixtures/scenarios";

const AppView = dynamic(() => import("../../components/app-view").then((m) => m.AppView), { ssr: false });

const noop = () => {};
const actions: PipelineActions = {
  start: () => noop,
  loadStatus: async () => {},
  setParams: noop,
  setSettings: noop,
  setOverride: noop,
  search: async () => {},
  stop: noop,
  retryAreas: noop,
  retryGeo: noop,
  retrySafety: noop,
  resume: noop,
  analyzeMore: noop,
  analyzeOne: noop,
  signOut: async () => {},
};

export function PreviewClient() {
  const [scenario, setScenario] = useState<ScenarioId>("completed");
  const [built, setBuilt] = useState(() => buildScenario("completed"));

  return (
    <div>
      <nav className="border-b border-rule-strong bg-paper-deep px-3 py-2 sm:px-5" aria-label="Preview scenarios">
        <p className="mb-1 text-[11px] font-semibold tracking-[0.08em] text-ink-soft uppercase">Preview, fixtures only (controls are inert)</p>
        <div className="flex flex-wrap gap-2">
          {SCENARIOS.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={scenario === s.id}
              className={`btn btn-sm ${scenario === s.id ? "btn-primary" : "btn-secondary"}`}
              onClick={() => {
                setScenario(s.id);
                setBuilt(buildScenario(s.id));
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
      </nav>
      <AppView key={scenario} state={built.state} derived={built.derived} actions={actions} />
    </div>
  );
}
