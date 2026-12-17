"use client";

import type { RealtorListSummary } from "../lib/api/contracts";
import { realtorListNote } from "../lib/ui/realtor-list";
import { Notice } from "./ui";

/** What became of the list the realtor shared: how many are marked, added or left out, and any trouble reading it. */
export function RealtorListNote({ list }: { list: RealtorListSummary }) {
  const { problem, summary } = realtorListNote(list);
  if (!problem && !summary) return null;
  return (
    <div className="space-y-2" data-testid="realtor-list-note">
      {problem && (
        <Notice tone="warn" role="status" title="The realtor's list">
          <span data-testid="realtor-list-problem">{problem}</span>
        </Notice>
      )}
      {summary && (
        <p className="border border-rule bg-surface px-3 py-2 text-[13px] text-ink-soft" data-testid="realtor-list-summary">
          {summary}
        </p>
      )}
    </div>
  );
}
