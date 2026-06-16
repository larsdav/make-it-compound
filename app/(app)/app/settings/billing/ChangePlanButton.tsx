"use client";

import { useState } from "react";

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

  const label = target === "annual"
    ? "Switch to annual · $120/yr (save $24)"
    : "Switch to monthly · $12/mo";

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
      setError(e instanceof Error ? e.message : "Plan change failed");
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 pt-4 border-t border-stone-100 dark:border-white/8">
      <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-3 leading-relaxed">
        {target === "annual"
          ? "Prefer to pay once a year? Switch to annual and save $24 — the change is prorated automatically."
          : "Prefer to pay monthly? Switch to monthly billing — the change applies at your next renewal."}
      </p>
      <button
        type="button"
        onClick={switchPlan}
        disabled={busy}
        className="px-4 py-2.5 rounded-lg bg-brand-green dark:bg-pine-deep text-white font-semibold text-sm hover:bg-brand-green/90 disabled:opacity-60"
      >
        {busy ? "Switching…" : label}
      </button>
      {notice && (
        <p className="mt-2 text-sm text-emerald-800 dark:text-emerald-400" role="status">{notice}</p>
      )}
      {error && (
        <p className="mt-2 text-sm text-rose-700 dark:text-rose-400" role="alert">{error}</p>
      )}
    </div>
  );
}
