"use client";

import { useState } from "react";
import Button from "@/components/ui/Button";
import {
  PRICE_MONTHLY_USD,
  PRICE_ANNUAL_USD,
  PRICE_PLUS_MONTHLY_USD,
  PRICE_PLUS_ANNUAL_USD,
} from "@/app/(main)/_home/pricing-constants";

/**
 * In-place feature-tier switch (Base ↔ Plus) for a subscribed consumer. Keeps
 * the billing cycle; swaps only the tier via POST /api/billing/change-plan
 * ({ tier }) — NOT a fresh checkout (that would create a duplicate Paddle
 * subscription + double-bill). The `subscription.updated` webhook writes the new
 * tier, so we confirm + reload. Upgrade (→Plus) prorates immediately; downgrade
 * (→Base) takes effect the same way the provider handles a cheaper plan swap.
 * Mirrors ChangePlanButton.
 */
export default function ChangeTierButton({
  currentTier,
  currentPlan,
}: {
  currentTier: "base" | "plus";
  currentPlan: "monthly" | "annual";
}) {
  const target: "base" | "plus" = currentTier === "plus" ? "base" : "plus";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const price =
    target === "plus"
      ? currentPlan === "annual" ? `$${PRICE_PLUS_ANNUAL_USD}/yr` : `$${PRICE_PLUS_MONTHLY_USD}/mo`
      : currentPlan === "annual" ? `$${PRICE_ANNUAL_USD}/yr`      : `$${PRICE_MONTHLY_USD}/mo`;

  async function switchTier() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/billing/change-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tier: target }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error ?? `Tier change failed (${res.status})`);
      }
      setNotice("Plan updated — it’ll refresh here in a few seconds.");
      setTimeout(() => window.location.reload(), 3000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Tier change failed");
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 pt-4 border-t border-stone-100 dark:border-white/8">
      {target === "plus" ? (
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-3 leading-relaxed">
          <span className="font-semibold text-brand-black dark:text-ink-50">Compound Plus</span> adds Ask AI,
          investment & retirement projections, automatic home valuation, and CSV tax exports.
        </p>
      ) : (
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-3 leading-relaxed">
          Switch to <span className="font-semibold text-brand-black dark:text-ink-50">Base</span> and keep
          everything except the Plus-only tools (Ask AI, investing projections, auto home valuation, tax export).
        </p>
      )}
      <Button
        type="button"
        onClick={switchTier}
        disabled={busy}
        loading={busy}
        variant={target === "plus" ? "primary" : "neutral"}
        size="sm"
      >
        {busy
          ? "Updating…"
          : target === "plus"
            ? `Upgrade to Plus · ${price}`
            : `Switch to Base · ${price}`}
      </Button>
      {notice && (
        <p className="mt-2 text-sm text-emerald-800 dark:text-emerald-400" role="status">{notice}</p>
      )}
      {error && (
        <p className="mt-2 text-sm text-rose-700 dark:text-rose-400" role="alert">{error}</p>
      )}
    </div>
  );
}
