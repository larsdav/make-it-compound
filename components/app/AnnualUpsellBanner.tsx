"use client";

/**
 * One-shot banner for monthly subscribers on /app/settings/billing.
 * Renders if `plan === 'monthly'` and the dismissed flag isn't set in KV.
 * Both clicking through to billing AND clicking ✕ permanently dismiss
 * — nothing's more annoying than a recurring upsell.
 *
 * "Upgrade now" opens the provider-neutral billing portal via POST
 * /api/billing/portal — it routes through getBillingProvider() and opens the
 * Paddle portal. The customer switches monthly→annual there, where the
 * proration is confirmed. We POST + redirect rather than linking (the portal
 * route is POST-only — a GET 405s).
 */

import { useState } from "react";

interface Props {
  initialDismissed: boolean;
}

export function AnnualUpsellBanner({ initialDismissed }: Props) {
  const [dismissed, setDismissed] = useState(initialDismissed);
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
    // Clicking through retires the banner too (fire-and-forget — we're leaving).
    dismissForever();
    try {
      const res = await fetch("/api/billing/portal", { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError((data as { error?: string }).error ?? "Could not open billing.");
        setBusy(false);
        return;
      }
      const { url } = (await res.json()) as { url?: string };
      if (url) window.location.href = url;
      else setBusy(false);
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
          <h3 className="text-base font-bold mb-1">Switch to Annual and Save $24 This Year</h3>
          <p className="text-sm text-white/90 leading-relaxed mb-3">
            Same Compound, billed once a year at $120 instead of $144. Locks in today&apos;s price.
          </p>
          <button
            type="button"
            onClick={upgrade}
            disabled={busy}
            className="inline-block px-4 py-2 bg-white text-brand-green rounded-xl text-sm font-semibold hover:bg-white/90 transition-colors disabled:opacity-50"
          >
            {busy ? "Opening…" : "Upgrade now →"}
          </button>
          {error && (
            <p className="mt-2 text-xs text-white/90" role="alert">{error}</p>
          )}
        </div>
      </div>
    </div>
  );
}
