"use client";

/**
 * One-shot banner for monthly subscribers on /app/settings/billing.
 * Renders if `plan === 'monthly'` and the dismissed flag isn't set in KV.
 * Both clicking through to billing AND clicking ✕ permanently dismiss
 * — nothing's more annoying than a recurring upsell.
 *
 * "Upgrade now" switches the plan IN PLACE via POST /api/billing/change-plan
 * (monthly→annual). Paddle's customer portal can't self-serve plan switches
 * (it only offers cancel), so we drive the change through the provider API; the
 * `subscription.updated` webhook writes the new plan a few seconds later, then
 * we reload to reflect it.
 */

import { useState } from "react";
import {
  PRICE_MONTHLY_USD,
  PRICE_ANNUAL_USD,
  PRICE_PLUS_MONTHLY_USD,
  PRICE_PLUS_ANNUAL_USD,
} from "@/app/(main)/_home/pricing-constants";

interface Props {
  initialDismissed: boolean;
  /** The subscriber's tier — drives the right monthly/annual figures (a Plus
   *  monthly user saves more than a base one). */
  tier?: "base" | "plus";
}

export function AnnualUpsellBanner({ initialDismissed, tier = "base" }: Props) {
  const [dismissed, setDismissed] = useState(initialDismissed);

  // Numbers from the shared pricing source of truth, tier-aware. "Annualized
  // monthly" = 12× the monthly price (what they'd pay staying monthly), and the
  // savings is that minus the annual price.
  const monthlyUsd = tier === "plus" ? PRICE_PLUS_MONTHLY_USD : PRICE_MONTHLY_USD;
  const annualUsd  = tier === "plus" ? PRICE_PLUS_ANNUAL_USD  : PRICE_ANNUAL_USD;
  const annualizedMonthly = Math.round(monthlyUsd * 12);
  const savingsUsd        = Math.round(monthlyUsd * 12 - annualUsd);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (dismissed) return null;

  function dismissForever() {
    void fetch("/api/billing/annual-upsell/dismiss", { method: "POST" }).catch(() => undefined);
  }

  function dismiss() {
    setDismissed(true);
    dismissForever();
  }

  async function upgrade() {
    if (busy) return;
    setBusy(true);
    setError(null);
    // Switching to annual retires the banner (fire-and-forget); on success the
    // reload re-renders the page where `plan === 'annual'` hides it anyway.
    dismissForever();
    try {
      const res = await fetch("/api/billing/change-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: "annual" }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error ?? "Could not switch to annual.");
        setBusy(false);
        return;
      }
      // The subscription.updated webhook writes the new plan a few seconds
      // later — reload then to reflect it (button stays disabled meanwhile).
      setTimeout(() => window.location.reload(), 2500);
    } catch {
      setError("Something went wrong. Please try again.");
      setBusy(false);
    }
  }

  return (
    <div className="relative bg-brand-green dark:bg-pine-deep text-white rounded-2xl p-5 shadow-sm">
      <button
        onClick={dismiss}
        aria-label="Dismiss annual upgrade suggestion"
        className="absolute top-1 right-1 w-11 h-11 grid place-items-center text-base text-white/70 hover:text-white focus:outline-none focus:text-white focus:ring-2 focus:ring-white/40 rounded-lg transition-colors"
      >
        ✕
      </button>
      <div className="flex items-start gap-4 pr-6">
        <span className="text-3xl shrink-0" aria-hidden="true">💰</span>
        <div className="flex-1 min-w-0">
          <h3 className="text-base font-bold mb-1">Switch to Annual and Save ${savingsUsd} This Year</h3>
          <p className="text-sm text-white/90 leading-relaxed mb-3">
            Same Compound, billed once a year at ${annualUsd} instead of ${annualizedMonthly}. Locks in today&apos;s price.
          </p>
          <button
            type="button"
            onClick={upgrade}
            disabled={busy}
            className="inline-block px-4 py-2 bg-white text-brand-green rounded-xl text-sm font-semibold hover:bg-white/90 transition-colors disabled:opacity-50"
          >
            {busy ? "Switching…" : "Upgrade now →"}
          </button>
          {error && (
            <p className="mt-2 text-xs text-white/90" role="alert">{error}</p>
          )}
        </div>
      </div>
    </div>
  );
}
