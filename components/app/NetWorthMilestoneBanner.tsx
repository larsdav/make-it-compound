"use client";

/**
 * Net-worth milestone celebration banner. Mirrors WinOfWeekBanner: initial
 * state arrives from the server render (the dashboard computes the milestone
 * from data it already loads), so the banner is either present from first
 * paint or absent from the DOM entirely — no client fetch, no layout shift.
 *
 * The only client interaction is dismiss: it hides the banner locally and
 * fires `DELETE /api/milestones/net-worth?key=<key>` to persist the dismiss
 * in KV, keyed by the milestone so a *different* future milestone still shows.
 */

import { useState } from "react";

interface Props {
  /** null = no milestone this month (banner renders nothing). */
  milestone: { key: string; title: string; narrative: string } | null;
  initialDismissed: boolean;
}

export function NetWorthMilestoneBanner({ milestone, initialDismissed }: Props) {
  const [dismissed, setDismissed] = useState(initialDismissed);

  if (!milestone || dismissed) return null;
  const m = milestone;

  async function dismiss() {
    setDismissed(true);
    await fetch(`/api/milestones/net-worth?key=${encodeURIComponent(m.key)}`, {
      method: "DELETE",
    }).catch(() => undefined);
  }

  return (
    <div className="rounded-2xl bg-gradient-to-br from-amber-400 to-amber-500 text-amber-950 p-5 shadow-sm">
      <div className="flex items-start gap-3">
        <span className="text-3xl shrink-0" aria-hidden="true">🏆</span>
        <div className="flex-1 min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider opacity-80 mb-1">Milestone</p>
          <h3 className="text-base font-bold mb-1">{m.title}</h3>
          <p className="text-sm leading-relaxed opacity-95">{m.narrative}</p>
        </div>
        <button
          onClick={dismiss}
          aria-label="Dismiss this milestone"
          className="shrink-0 -mr-2 -mt-2 w-11 h-11 grid place-items-center text-base opacity-70 hover:opacity-100 focus:outline-none focus:opacity-100 focus:ring-2 focus:ring-amber-950/40 rounded-lg transition-opacity"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
