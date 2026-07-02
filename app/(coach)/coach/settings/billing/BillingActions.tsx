"use client";

import { useState } from "react";
import type { CoachSubscriptionPlan } from "@/lib/types/db";
import { COACH_PLANS, COACH_SEAT_OVERAGE_USD } from "@/lib/coach/plans";
import { logClientError } from "@/lib/log-client";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";

// Derived from the canonical COACH_PLANS — this component previously carried
// its own hardcoded $49/$99/$199 copy, which silently survived the
// 2026-06-12 repricing (caught in runtime verification). Never duplicate
// plan prices; lib/coach/plans.ts is the single source of truth.
const PLANS: Array<{ id: CoachSubscriptionPlan; name: string; price: number; cap: string; includedSeats: number; overageUsd: number }> =
  COACH_PLANS.map((p) => ({ id: p.plan, name: p.name, price: p.priceUsd, cap: p.cap, includedSeats: p.includedSponsoredSeats, overageUsd: COACH_SEAT_OVERAGE_USD }));

interface Props {
  hasActiveSub: boolean;
  currentPlan:  CoachSubscriptionPlan | null;
}

export default function BillingActions({ hasActiveSub, currentPlan }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // Inline two-step confirm before an in-place plan switch — mirrors
  // HouseholdMembersPanel's confirmLeave pattern. A switch is a prorated
  // charge between $79/$159/$299 tiers, applied immediately.
  const [confirmingPlan, setConfirmingPlan] = useState<CoachSubscriptionPlan | null>(null);

  async function parseJsonSafe(res: Response): Promise<{ ok?: boolean; url?: string; error?: string }> {
    const text = await res.text();
    if (!text) return {};
    try { return JSON.parse(text); } catch { return {}; }
  }

  async function openCheckout(plan: CoachSubscriptionPlan) {
    setBusy(plan);
    setError("");
    try {
      const res = await fetch("/api/coach/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan }),
      });
      // Already subscribed — a fresh checkout would double-bill. Subscribed
      // coaches change plans via changePlan() (in-place swap), not checkout.
      if (res.status === 409) {
        setBusy(null);
        setError("You already have an active plan — use the plan cards to switch.");
        return;
      }
      const data = await parseJsonSafe(res);
      if (!res.ok || !data.ok || !data.url) {
        throw new Error(data.error ?? (res.status === 404 ? "Coach access required" : `Checkout failed (${res.status})`));
      }
      window.location.assign(data.url);
    } catch (e) {
      logClientError("coach.billing_checkout_failed", e, { module: "coach.settings.billing" });
      setError("We couldn't start checkout. Please try again.");
      setBusy(null);
    }
  }

  // In-place plan switch (upgrade/downgrade) for an already-subscribed coach —
  // Paddle's portal can't do this. The webhook updates the row a few seconds
  // later, so we confirm + reload rather than expecting an instant change.
  async function changePlan(plan: CoachSubscriptionPlan) {
    setConfirmingPlan(null);
    setBusy(plan);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/coach/billing/change-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan }),
      });
      const data = await parseJsonSafe(res);
      if (!res.ok || !data.ok) {
        throw new Error(data.error ?? `Plan change failed (${res.status})`);
      }
      setNotice("Plan change submitted — it’ll update here in a few seconds.");
      setTimeout(() => window.location.reload(), 3000);
    } catch (e) {
      logClientError("coach.billing_change_plan_failed", e, { module: "coach.settings.billing" });
      setError("We couldn't change your plan. Please try again.");
      setBusy(null);
    }
  }

  async function openPortal() {
    setBusy("portal");
    setError("");
    try {
      const res = await fetch("/api/coach/billing/portal", { method: "POST" });
      const data = await parseJsonSafe(res);
      if (!res.ok || !data.ok || !data.url) {
        throw new Error(data.error ?? (res.status === 404 ? "Coach access required" : `Portal failed (${res.status})`));
      }
      window.location.assign(data.url);
    } catch (e) {
      logClientError("coach.billing_portal_failed", e, { module: "coach.settings.billing" });
      setError("We couldn't open billing. Please try again.");
      setBusy(null);
    }
  }

  return (
    <section className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {PLANS.map((p) => {
          const isCurrent = currentPlan === p.id;
          return (
            <div
              key={p.id}
              className={`rounded-2xl p-5 border-2 ${
                isCurrent
                  ? "border-brand-green bg-brand-green-light dark:bg-pine/10"
                  : "border-stone-200 dark:border-white/5 bg-white dark:bg-ink-800"
              }`}
            >
              <h3 className="font-bold text-lg">{p.name}</h3>
              <p className="text-2xl font-bold mt-1">${p.price}<span className="text-sm font-normal text-gray-500 dark:text-ink-50/65">/mo</span></p>
              <p className="text-sm text-gray-600 dark:text-ink-50/65">{p.cap}</p>
              <p className="text-sm text-gray-500 dark:text-ink-50/50 mb-4">
                {p.includedSeats} sponsored seats included · +${p.overageUsd}/seat beyond
              </p>
              {confirmingPlan === p.id ? (
                <div className="space-y-2">
                  <p className="text-xs text-gray-600 dark:text-ink-50/80">
                    Switch to {p.name} now? This prorates a ${p.price}/mo charge immediately.
                  </p>
                  <div className="flex gap-2">
                    <Button
                      variant="primary"
                      fullWidth
                      onClick={() => changePlan(p.id)}
                      loading={busy === p.id}
                      disabled={busy !== null}
                    >
                      {busy === p.id ? "Switching…" : "Confirm switch"}
                    </Button>
                    <Button
                      variant="neutral"
                      fullWidth
                      onClick={() => setConfirmingPlan(null)}
                      disabled={busy !== null}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  variant="primary"
                  fullWidth
                  onClick={() => (hasActiveSub && !isCurrent ? setConfirmingPlan(p.id) : openCheckout(p.id))}
                  loading={busy === p.id}
                  disabled={busy !== null || isCurrent}
                >
                  {isCurrent
                    ? "Current plan"
                    : busy === p.id
                      ? (hasActiveSub ? "Switching…" : "Opening…")
                      : hasActiveSub
                        ? `Switch to ${p.name}`
                        : "Choose"}
                </Button>
              )}
            </div>
          );
        })}
      </div>

      {hasActiveSub && (
        <div className="text-right">
          <Button
            variant="neutral"
            size="sm"
            onClick={openPortal}
            disabled={busy === "portal"}
          >
            {busy === "portal" ? "Opening portal…" : "Manage billing →"}
          </Button>
        </div>
      )}

      {notice && <Alert variant="success">{notice}</Alert>}

      {error && <Alert variant="danger">{error}</Alert>}
    </section>
  );
}
