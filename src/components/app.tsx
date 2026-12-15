"use client";

import { usePipeline } from "../hooks/use-pipeline";
import { AppView } from "./app-view";

export default function App() {
  const { state, derived, actions } = usePipeline();
  return <AppView state={state} derived={derived} actions={actions} />;
}
