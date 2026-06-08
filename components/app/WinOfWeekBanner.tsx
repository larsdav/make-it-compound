"use client";

/**
 * Friday/Saturday celebration banner. Initial state arrives as props from
 * the server render, so the banner is either visible from first paint or
 * not in the DOM at all — no client fetch, no layout shift.
 *
 * The only client interaction is the dismiss button: it hides the banner
 * locally and fires `DELETE /api/wins/latest` to persist the dismiss in
 * KV so the banner doesn't return on the next nav.
 */

import { useState } from "react";

interface Win {
  winType:      string;
  winTitle:     string;
  winNarrative: string;
  weekStart:    string;
}

interface Props {
  initialWin:       Win | null;
  initialDismissed: boolean;
}

export function WinOfWeekBanner({ initialWin, initialDismissed }: Props) {
  const [dismissed, setDismissed] = useState(initialDismissed);

  if (!initialWin || dismissed) return null;
  const w = initialWin;

  async function dismiss() {
    setDismissed(true);
    await fetch("/api/wins/latest", { method: "DELETE" }).catch(() => undefined);
  }

  return (
    <div className="rounded-2xl bg-gradient-to-br from-brand-green to-brand-green/90 text-white p-5 shadow-sm">
      <div className="flex items-start gap-3">
        <span className="text-3xl shrink-0" aria-hidden="true">🎉</span>
        <div className="flex-1 min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider opacity-80 mb-1">Win of the Week</p>
          <h3 className="text-base font-bold mb-1">{w.winTitle}</h3>
          <p className="text-sm leading-relaxed opacity-95">{w.winNarrative}</p>
        </div>
        <button
          onClick={dismiss}
          aria-label="Dismiss this week's win"
          className="shrink-0 -mr-2 -mt-2 w-11 h-11 grid place-items-center text-base opacity-70 hover:opacity-100 focus:outline-none focus:opacity-100 focus:ring-2 focus:ring-white/40 rounded-lg transition-opacity"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
