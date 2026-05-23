"use client";

/**
 * Friday/Saturday celebration banner. Rendered above <BudgetHealthScore />
 * on the dashboard. Pulls /api/wins/latest, shows the one detected win, and
 * lets the user dismiss it for this week.
 *
 * Auto-hides on other weekdays so the dashboard doesn't carry last week's
 * win into Tuesday.
 */

import { useEffect, useState } from "react";

interface Win {
  winType:      string;
  winTitle:     string;
  winNarrative: string;
  weekStart:    string;
}

interface Payload {
  win:       Win | null;
  dismissed: boolean;
}

function isFridayOrSaturday(): boolean {
  const day = new Date().getUTCDay();
  return day === 5 || day === 6;
}

export function WinOfWeekBanner() {
  const [data, setData] = useState<Payload | null>(null);
  const [hidden, setHidden] = useState(!isFridayOrSaturday());

  useEffect(() => {
    if (hidden) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/wins/latest");
        if (!res.ok) return;
        const json = (await res.json()) as Payload;
        if (!cancelled) setData(json);
      } catch { /* swallow — banner is optional UI */ }
    })();
    return () => { cancelled = true; };
  }, [hidden]);

  async function dismiss() {
    setHidden(true);
    await fetch("/api/wins/latest", { method: "DELETE" }).catch(() => undefined);
  }

  if (hidden || data?.dismissed) return null;

  // While the Fri/Sat fetch is in flight, reserve the banner's final
  // height so the dashboard doesn't shift when the data arrives. Once
  // we know there's no win, return null and the space collapses on the
  // next render — but by then the rest of the page is fully painted.
  if (!data) {
    return <div aria-hidden="true" className="h-[108px] rounded-2xl" />;
  }
  if (!data.win) return null;

  const w = data.win;

  return (
    <div className="rounded-2xl bg-gradient-to-br from-brand-green to-brand-green/90 text-white p-5 shadow-sm">
      <div className="flex items-start gap-3">
        <span className="text-3xl shrink-0" aria-hidden="true">🎉</span>
        <div className="flex-1 min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider opacity-80 mb-1">Win of the week</p>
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
