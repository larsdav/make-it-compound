"use client";

import { useState } from "react";

export default function CheckoutButtons() {
  const [busy, setBusy] = useState<"monthly" | "annual" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function checkout(plan: "monthly" | "annual") {
    if (busy) return;
    setBusy(plan);
    setError(null);
    try {
      const res = await fetch("/api/billing/checkout", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ plan }),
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
    <div>
      <div className="flex flex-col sm:flex-row gap-3">
        <button
          type="button"
          onClick={() => checkout("monthly")}
          disabled={busy !== null}
          className="flex-1 px-4 py-3 bg-stone-100 text-brand-black rounded-xl text-sm font-semibold hover:bg-stone-200 transition-colors disabled:opacity-50"
        >
          {busy === "monthly" ? "Opening checkout…" : "Subscribe monthly · $12/mo"}
        </button>
        <button
          type="button"
          onClick={() => checkout("annual")}
          disabled={busy !== null}
          className="flex-1 px-4 py-3 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors disabled:opacity-50"
        >
          {busy === "annual" ? "Opening checkout…" : "Subscribe annual · $120/yr (save 17%)"}
        </button>
      </div>
      {error && (
        <p className="mt-2 text-xs text-rose-600" role="alert">{error}</p>
      )}
    </div>
  );
}
