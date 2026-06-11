"use client";

import { useState } from "react";
import type { CoachSubscriptionPlan } from "@/lib/types/db";

const PLANS: Array<{ id: CoachSubscriptionPlan; name: string; price: number; cap: string }> = [
  { id: "starter", name: "Starter", price: 49,  cap: "up to 10 clients" },
  { id: "growth",  name: "Growth",  price: 99,  cap: "up to 30 clients" },
  { id: "pro",     name: "Pro",     price: 199, cap: "Unlimited Clients" },
];

interface Props {
  hasActiveSub: boolean;
  currentPlan:  CoachSubscriptionPlan | null;
}

export default function BillingActions({ hasActiveSub, currentPlan }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function parseJsonSafe(res: Response): Promise<{ ok?: boolean; url?: string; error?: string }> {
    const text = await res.text();
    if (!text) return {};
    try { return JSON.parse(text); } catch { return {}; }
  }

  async function openCheckout(plan: CoachSubscriptionPlan) {
    setBusy(plan);
    setError("");
    try {
      const res = await fetch("/api/coach/stripe/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan }),
      });
      const data = await parseJsonSafe(res);
      if (!res.ok || !data.ok || !data.url) {
        throw new Error(data.error ?? (res.status === 404 ? "Coach access required" : `Checkout failed (${res.status})`));
      }
      window.location.assign(data.url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Checkout failed");
      setBusy(null);
    }
  }

  async function openPortal() {
    setBusy("portal");
    setError("");
    try {
      const res = await fetch("/api/coach/stripe/portal", { method: "POST" });
      const data = await parseJsonSafe(res);
      if (!res.ok || !data.ok || !data.url) {
        throw new Error(data.error ?? (res.status === 404 ? "Coach access required" : `Portal failed (${res.status})`));
      }
      window.location.assign(data.url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Portal failed");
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
              <p className="text-sm text-gray-600 mb-4">{p.cap}</p>
              <button
                onClick={() => openCheckout(p.id)}
                disabled={busy === p.id || isCurrent}
                className="w-full px-4 py-2 rounded-lg bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:bg-brand-green/85 disabled:opacity-60"
              >
                {isCurrent ? "Current plan" : busy === p.id ? "Opening…" : "Choose"}
              </button>
            </div>
          );
        })}
      </div>

      {hasActiveSub && (
        <div className="text-right">
          <button
            onClick={openPortal}
            disabled={busy === "portal"}
            className="px-5 py-2.5 rounded-lg bg-stone-100 dark:bg-ink-750 text-brand-black dark:text-ink-50 font-semibold text-sm hover:bg-stone-200 dark:hover:bg-ink-700 disabled:opacity-60"
          >
            {busy === "portal" ? "Opening portal…" : "Manage billing on Stripe →"}
          </button>
        </div>
      )}

      {error && (
        <p className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
