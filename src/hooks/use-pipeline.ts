"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPipeline, type Pipeline, type PipelineActions } from "./pipeline";
import { selectDerived, type Derived, type PipelineState } from "./pipeline-store";

export interface UsePipeline {
  state: PipelineState;
  derived: Derived;
  actions: PipelineActions;
}

/** The whole browser-side pipeline: state, derived outcomes and actions. */
export function usePipeline(): UsePipeline {
  const [pipeline] = useState<Pipeline>(() => createPipeline());
  const { store, actions } = pipeline;
  const state = useSyncExternalStore(store.subscribe, store.get, store.get);

  const router = useRouter();

  useEffect(() => actions.start(), [actions]);
  useEffect(() => {
    if (state.loginRedirect) router.push(state.loginRedirect);
  }, [state.loginRedirect, router]);

  return { state, derived: selectDerived(state), actions };
}
