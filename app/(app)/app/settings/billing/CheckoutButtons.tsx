"use client";

import { useState } from "react";
import Alert from "@/components/ui/Alert";
import {
  PRICE_MONTHLY_USD,
  PRICE_ANNUAL_USD,
  PRICE_ANNUAL_SAVINGS_PCT,
  PRICE_PLUS_MONTHLY_USD,
  PRICE_PLUS_ANNUAL_USD,
  PRICE_PLUS_ANNUAL_SAVINGS_PCT,
} from "@/app/(main)/_home/pricing-constants";

/**
 * Subscribe / reactivation checkout (charges immediately — Paddle Prices
 * carry no trial since 2026-07-07; the 14-day free trial is card-free and
 * local, so users typically land here when it ends). Offers BOTH tiers —
 * Base and Plus — so a user can subscribe to Plus directly (the in-app
 * UpgradeToPlus paywall is the OTHER entry point, for a base user hitting a
 * Plus feature). Posts { plan, tier } to /api/billing/checkout →
 * provider-hosted checkout. Display prices come from the shared
 * pricing-constants (single source of truth, mirrored to the Paddle products).
 */
type Tier = "base" | "plus";
type Plan = "monthly" | "annual";

export default function CheckoutButtons() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function checkout(plan: Plan, tier: Tier) {
    const key = `${tier}-${plan}`;
    if (busy) return;
    setBusy(key);
    setError(null);
    try {
      const res = await fetch("/api/billing/checkout", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        // Base omits tier (server defaults to base); Plus sends tier explicitly.
        body:    JSON.stringify(tier === "plus" ? { plan, tier } : { plan }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError((data as { error?: string }).error ?? "Could not start checkout.");
        setBusy(null);
        return;
      }
      const { url } = (await res.json()) as { url?: string };
      if (url) window.location.href = url;
      else setBusy(null);
    } catch {
      setError("Something went wrong. Please try again.");
      setBusy(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* Base */}
      <div>
        <div className="flex items-baseline justify-between mb-2">
          <span className="text-sm font-bold text-brand-black dark:text-ink-50">Base</span>
          <span className="text-xs text-gray-500 dark:text-ink-50/65">Core budgeting + accounts</span>
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={() => checkout("monthly", "base")}
            disabled={busy !== null}
            className="flex-1 px-4 py-3 bg-stone-100 dark:bg-ink-700 text-brand-black dark:text-ink-50 rounded-xl text-sm font-semibold hover:bg-stone-200 transition-colors disabled:opacity-50"
          >
            {busy === "base-monthly" ? "Opening checkout…" : `Monthly · $${PRICE_MONTHLY_USD}/mo`}
          </button>
          <button
            type="button"
            onClick={() => checkout("annual", "base")}
            disabled={busy !== null}
            className="flex-1 px-4 py-3 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors disabled:opacity-50"
          >
            {busy === "base-annual" ? "Opening checkout…" : `Annual · $${PRICE_ANNUAL_USD}/yr (save ${PRICE_ANNUAL_SAVINGS_PCT}%)`}
          </button>
        </div>
      </div>

      {/* Plus */}
      <div className="rounded-2xl border border-gold/30 dark:border-gold-light/20 bg-gold/5 dark:bg-gold-light/5 p-4">
        <div className="flex items-baseline justify-between mb-2">
          <span className="inline-flex items-center rounded-full bg-gradient-gold px-2.5 py-0.5 text-xs font-semibold text-white">
            Plus
          </span>
          <span className="text-xs text-gray-500 dark:text-ink-50/65">+ Ask AI, investing, tax export</span>
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={() => checkout("monthly", "plus")}
            disabled={busy !== null}
            className="flex-1 px-4 py-3 bg-white dark:bg-ink-700 text-brand-black dark:text-ink-50 border border-gold/40 rounded-xl text-sm font-semibold hover:bg-gold/10 transition-colors disabled:opacity-50"
          >
            {busy === "plus-monthly" ? "Opening checkout…" : `Monthly · $${PRICE_PLUS_MONTHLY_USD}/mo`}
          </button>
          <button
            type="button"
            onClick={() => checkout("annual", "plus")}
            disabled={busy !== null}
            className="flex-1 px-4 py-3 bg-gold text-white rounded-xl text-sm font-semibold hover:bg-gold-light hover:text-ink transition-colors disabled:opacity-50"
          >
            {busy === "plus-annual" ? "Opening checkout…" : `Annual · $${PRICE_PLUS_ANNUAL_USD}/yr (save ${PRICE_PLUS_ANNUAL_SAVINGS_PCT}%)`}
          </button>
        </div>
      </div>

      {error && <Alert variant="danger">{error}</Alert>}
    </div>
  );
}
