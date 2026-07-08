"use client";

import { useState } from "react";
import Button from "@/components/ui/Button";

/**
 * Share-card controls for /app/wrapped (WS-14). Amounts are OFF by default —
 * the privacy-safe card shows counts/percentages only; the toggle is the
 * explicit per-render opt-in (load-bearing default, see /api/wrapped/card).
 * Uses the Web Share API with a fetched PNG when available; otherwise a
 * plain download.
 */
export default function ShareCardActions({ year }: { year: number }) {
  const [showAmounts, setShowAmounts] = useState(false);
  const [busy, setBusy] = useState(false);
  const cardUrl = `/api/wrapped/card?year=${year}${showAmounts ? "&amounts=1" : ""}`;

  async function share() {
    setBusy(true);
    try {
      const blob = await (await fetch(cardUrl)).blob();
      const file = new File([blob], `compound-wrapped-${year}.png`, { type: "image/png" });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: `My ${year}, Compounded` });
        return;
      }
      // No share sheet (desktop) — download instead.
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `compound-wrapped-${year}.png`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch {
      // User cancelled the share sheet, or fetch failed — nothing to clean up.
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* keyed so toggling amounts refetches the preview */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        key={cardUrl}
        src={cardUrl}
        alt={`Your ${year} Compound Wrapped share card`}
        className="w-full rounded-2xl border border-stone-200 dark:border-white/8"
      />
      <label className="flex items-start gap-2.5 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={showAmounts}
          onChange={(e) => setShowAmounts(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 rounded border-stone-300 text-brand-green focus:ring-brand-green"
        />
        <span className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed">
          Show dollar amounts on the card. Off by default — without this, the card
          shares your milestones (counts and percentages) but never your balances.
        </span>
      </label>
      <Button type="button" variant="primary" onClick={share} loading={busy}>
        {busy ? "Preparing…" : "Share my Wrapped"}
      </Button>
    </div>
  );
}
