"use client";

import { useState } from "react";
import Button from "@/components/ui/Button";
import { logClientError } from "@/lib/log-client";
import { PRICE_ANNUAL_SAVINGS_PCT } from "@/app/(main)/_home/pricing-constants";

/**
 * In-place plan switch (monthly↔annual) for a subscribed consumer — Paddle's
 * customer portal can't self-serve plan switches, so we drive it through
 * POST /api/billing/change-plan. The `subscription.updated` webhook updates the
 * row a few seconds later, so we confirm + reload rather than expect an instant
 * change. Mirrors the coach BillingActions.changePlan UX.
 */
export default function ChangePlanButton({ currentPlan }: { currentPlan: "monthly" | "annual" }) {
  const target: "monthly" | "annual" = currentPlan === "monthly" ? "annual" : "monthly";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Tier-agnostic copy (this component only knows the billing cycle, not
  // base-vs-Plus) — both tiers save ~17% on annual, so we show the percentage
  // rather than a tier-specific dollar amount that could be wrong for Plus.
  const label = target === "annual"
    ? `Switch to annual billing (save ${PRICE_ANNUAL_SAVINGS_PCT}%)`
    : "Switch to monthly billing";

  async function switchPlan() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/billing/change-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: target }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error ?? `Plan change failed (${res.status})`);
      }
      setNotice("Plan change submitted — it’ll update here in a few seconds.");
      setTimeout(() => window.location.reload(), 3000);
    } catch (e) {
      logClientError("billing.change_plan_failed", e, { module: "settings.billing" });
      setError("We couldn't change your plan. Please try again.");
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 pt-4 border-t border-stone-100 dark:border-white/8">
      <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-3 leading-relaxed">
        {target === "annual"
          ? `Prefer to pay once a year? Switch to annual and save ${PRICE_ANNUAL_SAVINGS_PCT}% — the change is prorated automatically.`
          : "Prefer to pay monthly? Switch to monthly billing — the change applies at your next renewal."}
      </p>
      <Button
        type="button"
        onClick={switchPlan}
        disabled={busy}
        variant="primary"
        size="sm"
        loading={busy}
      >
        {busy ? "Switching…" : label}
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
